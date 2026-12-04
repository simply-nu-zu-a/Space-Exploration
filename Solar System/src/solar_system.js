import * as THREE from "three";
import { OrbitControls } from "orbitalControls";
import WebGL from "webgl";
import { resolveHighQualityTexturePath } from "./deviceProfile.js";
import { hardenOrbitControls } from "./orbitGuard.js";

const canvas = document.querySelector("#solarSystemCanvas");
const loadingOverlay = document.querySelector("#solarLoadingOverlay");
const loadingStatusEl = document.querySelector("#solarLoadingStatus");
const loadingProgressEl = document.querySelector("#solarLoadingProgressBar");

function setLoadingProgress(percent, message) {
	if (loadingProgressEl) {
		const clamped = Math.max(0, Math.min(100, Math.round(percent)));
		loadingProgressEl.style.width = `${clamped}%`;
	}
	if (loadingStatusEl && message) {
		loadingStatusEl.textContent = message;
	}
}

function hideLoadingOverlay() {
	if (loadingOverlay && !loadingOverlay.classList.contains("hidden")) {
		loadingOverlay.classList.add("hidden");
	}
}

if (!canvas || !WebGL.isWebGL2Available()) {
	setLoadingProgress(100, "WebGL is unavailable on this device or browser.");
	throw new Error("WebGL unavailable for Solar System Orrery.");
}

// =========================================================
// 1. MULTI-SIGNAL DEVICE CAPABILITY PROFILING
// =========================================================
function getPreInitDeviceHints() {
	const mem = typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null;
	const cores = typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : null;
	const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
	const saveData = Boolean(conn && conn.saveData);
	const effectiveType = conn?.effectiveType || "";
	const slowNetwork = saveData || effectiveType === "2g" || effectiveType === "slow-2g" || effectiveType === "3g";
	const isCoarsePointer = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
	const minDim = Math.min(window.innerWidth || 1024, window.innerHeight || 768);
	const smallScreen = minDim <= 768;

	const isLowPre =
		(mem !== null && mem <= 2) ||
		(cores !== null && cores <= 2) ||
		saveData ||
		effectiveType === "2g" ||
		effectiveType === "slow-2g" ||
		(isCoarsePointer && smallScreen && (mem === null || mem <= 4));

	const isMediumPre =
		!isLowPre &&
		((mem !== null && mem <= 4) ||
			(cores !== null && cores <= 4) ||
			slowNetwork ||
			isCoarsePointer);

	return {
		mem,
		cores,
		saveData,
		slowNetwork,
		isCoarsePointer,
		initialTier: isLowPre ? "low" : isMediumPre ? "medium" : "high"
	};
}

const preHints = getPreInitDeviceHints();

const getViewportDimensions = () => ({
	width: Math.max(canvas.clientWidth || window.innerWidth, 1),
	height: Math.max(canvas.clientHeight || window.innerHeight, 1)
});
const initialDims = getViewportDimensions();

const renderer = new THREE.WebGLRenderer({
	canvas,
	antialias: preHints.initialTier !== "low",
	powerPreference: "high-performance"
});

const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
const maxTextureSize = renderer.capabilities.maxTextureSize || 4096;

function buildQualityProfile(hints, gpuMaxTex, gpuMaxAniso) {
	let tier = hints.initialTier;
	if (gpuMaxTex <= 2048 || (gpuMaxTex <= 4096 && hints.isCoarsePointer && tier === "high")) {
		tier = tier === "high" ? "medium" : "low";
	}

	const dpr = window.devicePixelRatio || 1;
	if (tier === "low") {
		return {
			tier,
			textureBase: "../texture/orrery/mobile",
			pixelRatio: Math.min(dpr, 1.15),
			anisotropy: 1,
			sunSegments: 32,
			planetSegments: 24,
			cloudSegments: 24,
			atmosphereSegments: 20,
			moonSegments: 14,
			ringSegments: 64,
			orbitSegments: 128,
			starCount: 3200,
			mainBeltCount: 700,
			outerBeltCount: 500
		};
	}

	if (tier === "medium") {
		const useMobileTextures = hints.isCoarsePointer || hints.slowNetwork || gpuMaxTex <= 2048;
		return {
			tier,
			textureBase: useMobileTextures ? "../texture/orrery/mobile" : "../texture/orrery/desktop",
			pixelRatio: Math.min(dpr, 1.5),
			anisotropy: Math.min(4, gpuMaxAniso),
			sunSegments: 48,
			planetSegments: 32,
			cloudSegments: 32,
			atmosphereSegments: 24,
			moonSegments: 18,
			ringSegments: 96,
			orbitSegments: 192,
			starCount: 7500,
			mainBeltCount: 1400,
			outerBeltCount: 950
		};
	}

	return {
		tier,
		textureBase: "../texture/orrery/desktop",
		pixelRatio: Math.min(dpr, 2),
		anisotropy: Math.min(8, gpuMaxAniso),
		sunSegments: 64,
		planetSegments: 48,
		cloudSegments: 48,
		atmosphereSegments: 32,
		moonSegments: 24,
		ringSegments: 128,
		orbitSegments: 256,
		starCount: 14000,
		mainBeltCount: 2600,
		outerBeltCount: 1800
	};
}

const quality = buildQualityProfile(preHints, maxTextureSize, maxAnisotropy);

renderer.setPixelRatio(quality.pixelRatio);
renderer.setSize(initialDims.width, initialDims.height, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;

// =========================================================
// 2. SCENE, CAMERA & CONTROLS
// =========================================================
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x01030a);
const solarSystem = new THREE.Group();
scene.add(solarSystem);

const camera = new THREE.PerspectiveCamera(
	45,
	initialDims.width / initialDims.height,
	0.1,
	220
);
camera.position.set(0, 15, 45);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;
controls.minDistance = 6;
controls.maxDistance = 60;
controls.target.set(0, 0, 0);
hardenOrbitControls(controls);

scene.add(new THREE.AmbientLight(0x30466b, 0.45));

// =========================================================
// 3. TEXTURE CACHE, DEDUPLICATION & PROGRESSIVE LOADING
// =========================================================
const textureCache = new Map();
const trackedTextures = new Set();
const trackedGeometries = new Set();
const trackedMaterials = new Set();

function trackGeo(geo) {
	trackedGeometries.add(geo);
	return geo;
}

function trackMat(mat) {
	trackedMaterials.add(mat);
	return mat;
}

function resolveTierTexturePath(rawPath) {
	if (!rawPath) return rawPath;
	return rawPath.replace("../texture/", `${quality.textureBase}/`);
}

function configureTexture(tex, anisotropyLimit = quality.anisotropy) {
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.generateMipmaps = true;
	tex.minFilter = THREE.LinearMipmapLinearFilter;
	tex.magFilter = THREE.LinearFilter;
	tex.anisotropy = Math.min(anisotropyLimit, maxAnisotropy);
	tex.needsUpdate = true;
	return tex;
}

const essentialManager = new THREE.LoadingManager();
const essentialLoader = new THREE.TextureLoader(essentialManager);
const deferredLoader = new THREE.TextureLoader();

let stage1Settled = false;
function finishStage1(reason) {
	if (stage1Settled) return;
	stage1Settled = true;
	setLoadingProgress(100, reason || "Solar System telemetry online");
	hideLoadingOverlay();
	scheduleProgressiveQueue();
	maybeScheduleHqUpgrades();
}

essentialManager.onProgress = (_url, itemsLoaded, itemsTotal) => {
	const pct = itemsTotal > 0 ? Math.round((itemsLoaded / itemsTotal) * 100) : 100;
	setLoadingProgress(pct, `Loading central star & inner worlds... ${pct}%`);
};

essentialManager.onLoad = () => {
	finishStage1("Solar System telemetry online");
};

essentialManager.onError = (url) => {
	console.warn("Orrery essential texture failed:", url);
};

// Safety guard: never block UI indefinitely on poor connections
const overlayFallbackTimer = window.setTimeout(() => {
	finishStage1("Launching Solar System Orrery...");
}, 8000);

let pendingInitialLoads = 0;
const hqUpgradeQueue = [];
let isHqUpgradeScheduled = false;

function scheduleIdleTask(fn, timeout = 1000, fallbackDelay = 150) {
	if (typeof window.requestIdleCallback === "function") {
		window.requestIdleCallback(fn, { timeout });
	} else {
		window.setTimeout(fn, fallbackDelay);
	}
}

function maybeScheduleHqUpgrades() {
	if (isDisposed || isContextLost || isPaused || isHqUpgradeScheduled) return;
	if (!stage1Settled || deferredTasks.length > 0 || pendingInitialLoads > 0 || hqUpgradeQueue.length === 0) {
		return;
	}
	isHqUpgradeScheduled = true;
	scheduleIdleTask(runNextHqUpgrade, 1200, 150);
}

function runNextHqUpgrade() {
	if (isDisposed || isContextLost || isPaused) {
		isHqUpgradeScheduled = false;
		return;
	}
	const entry = hqUpgradeQueue.shift();
	if (!entry) {
		isHqUpgradeScheduled = false;
		return;
	}
	if (entry.upgraded || !entry.hqUrl || entry.loadedUrl === entry.hqUrl) {
		if (hqUpgradeQueue.length > 0) {
			scheduleIdleTask(runNextHqUpgrade, 800, 60);
		} else {
			isHqUpgradeScheduled = false;
		}
		return;
	}

	deferredLoader.load(
		entry.hqUrl,
		(hqTex) => {
			if (isDisposed || isContextLost) {
				hqTex.dispose();
				isHqUpgradeScheduled = false;
				return;
			}
			configureTexture(hqTex, entry.anisotropy);
			const oldTex = entry.texture;
			trackedTextures.add(hqTex);
			entry.texture = hqTex;
			entry.loadedUrl = entry.hqUrl;
			entry.upgraded = true;
			for (const applyFn of entry.applyHandlers) {
				applyFn?.(hqTex);
			}
			if (oldTex && oldTex !== hqTex) {
				trackedTextures.delete(oldTex);
				oldTex.dispose();
			}
			if (hqUpgradeQueue.length > 0) {
				scheduleIdleTask(runNextHqUpgrade, 1200, 120);
			} else {
				isHqUpgradeScheduled = false;
			}
		},
		undefined,
		() => {
			if (hqUpgradeQueue.length > 0 && !isDisposed && !isContextLost && !isPaused) {
				scheduleIdleTask(runNextHqUpgrade, 1200, 120);
			} else {
				isHqUpgradeScheduled = false;
			}
		}
	);
}

function loadTextureWithFallback(rawPath, { loader = deferredLoader, anisotropy = quality.anisotropy, onReady, onFail } = {}) {
	const primaryUrl = resolveTierTexturePath(rawPath);
	const cached = textureCache.get(primaryUrl);
	if (cached) {
		if (onReady) cached.applyHandlers.push(onReady);
		if (cached.status === "loaded") {
			onReady?.(cached.texture);
		} else if (cached.status === "pending") {
			cached.callbacks.push({ onReady, onFail });
		} else {
			onFail?.();
		}
		return cached.texture;
	}

	const hqUrl = resolveHighQualityTexturePath(rawPath, renderer);
	const entry = {
		rawPath,
		loadedUrl: primaryUrl,
		hqUrl,
		anisotropy,
		upgraded: false,
		status: "pending",
		texture: null,
		callbacks: [{ onReady, onFail }],
		applyHandlers: onReady ? [onReady] : []
	};
	textureCache.set(primaryUrl, entry);
	pendingInitialLoads++;

	const handleSuccess = (tex, sourceUrl) => {
		pendingInitialLoads = Math.max(0, pendingInitialLoads - 1);
		configureTexture(tex, anisotropy);
		trackedTextures.add(tex);
		entry.status = "loaded";
		entry.texture = tex;
		entry.loadedUrl = sourceUrl;
		const cbs = entry.callbacks.splice(0);
		for (const cb of cbs) cb.onReady?.(tex);

		if (!preHints.saveData && entry.hqUrl && entry.loadedUrl !== entry.hqUrl) {
			hqUpgradeQueue.push(entry);
		} else {
			entry.upgraded = true;
		}
		maybeScheduleHqUpgrades();
	};

	const handleError = () => {
		// Fallback once to master texture path if tiered path fails
		if (primaryUrl !== rawPath) {
			loader.load(
				rawPath,
				(fallbackTex) => handleSuccess(fallbackTex, rawPath),
				undefined,
				() => {
					pendingInitialLoads = Math.max(0, pendingInitialLoads - 1);
					entry.status = "error";
					const cbs = entry.callbacks.splice(0);
					for (const cb of cbs) cb.onFail?.();
					maybeScheduleHqUpgrades();
				}
			);
			return;
		}
		pendingInitialLoads = Math.max(0, pendingInitialLoads - 1);
		entry.status = "error";
		const cbs = entry.callbacks.splice(0);
		for (const cb of cbs) cb.onFail?.();
		maybeScheduleHqUpgrades();
	};

	const tex = loader.load(primaryUrl, (loadedTex) => handleSuccess(loadedTex, primaryUrl), undefined, handleError);
	entry.texture = tex;
	return tex;
}

// Deferred queue processed gently after initial interactive frame
const deferredTasks = [];
let isQueueScheduled = false;

function scheduleProgressiveQueue() {
	if (isQueueScheduled || isDisposed) return;
	if (deferredTasks.length === 0) {
		maybeScheduleHqUpgrades();
		return;
	}
	isQueueScheduled = true;

	const runNextBatch = () => {
		if (isDisposed || deferredTasks.length === 0) {
			isQueueScheduled = false;
			maybeScheduleHqUpgrades();
			return;
		}
		const batchSize = quality.tier === "low" ? 1 : 2;
		for (let i = 0; i < batchSize && deferredTasks.length > 0; i++) {
			const task = deferredTasks.shift();
			task();
		}
		if (deferredTasks.length > 0) {
			if (typeof window.requestIdleCallback === "function") {
				window.requestIdleCallback(runNextBatch, { timeout: 600 });
			} else {
				window.setTimeout(runNextBatch, 120);
			}
		} else {
			isQueueScheduled = false;
			maybeScheduleHqUpgrades();
		}
	};

	if (typeof window.requestIdleCallback === "function") {
		window.requestIdleCallback(runNextBatch, { timeout: 400 });
	} else {
		window.setTimeout(runNextBatch, 80);
	}
}

// =========================================================
// 4. ATMOSPHERE GLSL SHADERS & CENTRAL STAR (THE SUN)
// =========================================================
const atmosphereVertexShader = `
varying vec3 vNormalWorld;
varying vec3 vWorldPosition;

void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vNormalWorld = normalize(vec3(modelMatrix * vec4(normal, 0.0)));
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const atmosphereFragmentShader = `
uniform vec3 atmosphereDayColor;
uniform vec3 atmosphereTwilightColor;
uniform vec3 uLightDirection;

varying vec3 vNormalWorld;
varying vec3 vWorldPosition;

void main() {
    vec3 viewDirection = normalize(vWorldPosition - cameraPosition);
    vec3 normalWorld = normalize(vNormalWorld);
    float fresnel = 1.0 - abs(dot(viewDirection, normalWorld));
    float sunOrientation = dot(normalWorld, uLightDirection);
    float dayMix = smoothstep(-0.35, 0.65, sunOrientation);
    vec3 atmosphereColor = mix(atmosphereTwilightColor, atmosphereDayColor, dayMix);

    float intensity = pow(fresnel, 2.2) * 1.65;
    float sunFactor = smoothstep(-0.45, 0.85, sunOrientation);
    float alpha = intensity * sunFactor;
    gl_FragColor = vec4(atmosphereColor, clamp(alpha, 0.0, 1.0));
}
`;

const sunMaterial = trackMat(new THREE.MeshBasicMaterial({ color: 0xffb703 }));
loadTextureWithFallback("../texture/stars/sun.jpg", {
	loader: essentialLoader,
	onReady: (tex) => {
		sunMaterial.map = tex;
		sunMaterial.color.setHex(0xffffff);
		sunMaterial.needsUpdate = true;
	}
});

const sun = new THREE.Mesh(
	trackGeo(new THREE.SphereGeometry(1.15, quality.sunSegments, quality.sunSegments)),
	sunMaterial
);
solarSystem.add(sun);

const sunCoronaMaterial = trackMat(new THREE.ShaderMaterial({
	uniforms: {
		coronaInnerColor: { value: new THREE.Color("#ffe066") },
		coronaOuterColor: { value: new THREE.Color("#fb8500") }
	},
	vertexShader: atmosphereVertexShader,
	fragmentShader: `
		uniform vec3 coronaInnerColor;
		uniform vec3 coronaOuterColor;

		varying vec3 vNormalWorld;
		varying vec3 vWorldPosition;

		void main() {
			vec3 viewDirection = normalize(vWorldPosition - cameraPosition);
			vec3 normalWorld = normalize(vNormalWorld);
			float fresnel = 1.0 - abs(dot(viewDirection, normalWorld));
			float remappedFresnel = clamp((fresnel - 0.73) / (1.0 - 0.73), 0.0, 1.0);
			float alpha = pow(1.0 - remappedFresnel, 2.0);
			vec3 coronaColor = mix(coronaInnerColor, coronaOuterColor, remappedFresnel);
			gl_FragColor = vec4(coronaColor, alpha * 0.95);
		}
	`,
	blending: THREE.AdditiveBlending,
	side: THREE.BackSide,
	transparent: true,
	depthWrite: false
}));

const sunGlow = new THREE.Mesh(
	trackGeo(new THREE.SphereGeometry(1.15 * 1.08, quality.sunSegments, quality.sunSegments)),
	sunCoronaMaterial
);
solarSystem.add(sunGlow);

const sunLight = new THREE.PointLight(0xfffaed, 280, 0, 1.8);
solarSystem.add(sunLight);

const animationSpeed = 0.22;

// =========================================================
// 5. PLANETARY CATALOGUE & SHARED GEOMETRIES / MATERIALS
// =========================================================
const planetData = [
	{
		name: "Mercury",
		radius: 0.16,
		distance: 2.0,
		eccentricity: 0.12,
		inclination: 0.07,
		color: 0xaaa39a,
		speed: 0.020,
		texture: "../texture/planets/mercury.jpg",
		essential: true,
		hasAtmosphere: true,
		atmosphereDayColor: "#fcd34d",
		atmosphereTwilightColor: "#f59e0b",
		atmosphereScale: 1.035
	},
	{
		name: "Venus",
		radius: 0.25,
		distance: 3.0,
		eccentricity: 0.05,
		inclination: 0.03,
		color: 0xd99a55,
		speed: 0.015,
		texture: "../texture/planets/venus.jpg",
		cloudsTexture: "../texture/planets/venus_clouds.jpg",
		essential: true,
		hasAtmosphere: true,
		atmosphereDayColor: "#fef08a",
		atmosphereTwilightColor: "#d97706",
		atmosphereScale: 1.055
	},
	{
		name: "Earth",
		radius: 0.28,
		distance: 4.1,
		eccentricity: 0.03,
		inclination: 0.02,
		color: 0x3f8edb,
		speed: 0.012,
		texture: "../texture/planets/earth_day.jpg",
		nightTexture: "../texture/planets/earth_night.jpg",
		cloudsTexture: "../texture/planets/earth_clouds.jpg",
		essential: true,
		hasAtmosphere: true,
		atmosphereDayColor: "#38bdf8",
		atmosphereTwilightColor: "#0284c7",
		atmosphereScale: 1.068,
		moons: [{ name: "Moon", distance: 2.4, radius: 0.25, speed: 0.045, color: 0xbfc6ce, texture: "../texture/moons/luna.jpg" }]
	},
	{
		name: "Mars",
		radius: 0.21,
		distance: 5.2,
		eccentricity: 0.09,
		inclination: 0.04,
		color: 0xc9573e,
		speed: 0.010,
		texture: "../texture/planets/mars.jpg",
		essential: true,
		hasAtmosphere: true,
		atmosphereDayColor: "#f97316",
		atmosphereTwilightColor: "#9a3412",
		atmosphereScale: 1.035,
		moons: [
			{ name: "Phobos", distance: 2.1, radius: 0.14, speed: 0.065, color: 0x9b8c7b },
			{ name: "Deimos", distance: 2.8, radius: 0.10, speed: 0.045, color: 0x85786d }
		]
	},
	{
		name: "Jupiter",
		radius: 0.66,
		distance: 7.2,
		eccentricity: 0.05,
		inclination: 0.02,
		color: 0xd5a678,
		speed: 0.006,
		texture: "../texture/planets/jupiter.jpg",
		hasAtmosphere: true,
		atmosphereDayColor: "#fde047",
		atmosphereTwilightColor: "#ca8a04",
		atmosphereScale: 1.040,
		moons: [
			{ name: "Io", distance: 2.2, radius: 0.13, speed: 0.050, color: 0xd1b38e },
			{ name: "Europa", distance: 2.8, radius: 0.11, speed: 0.040, color: 0xc8d0d1 },
			{ name: "Ganymede", distance: 3.4, radius: 0.15, speed: 0.030, color: 0xd1a16b },
			{ name: "Callisto", distance: 4.0, radius: 0.10, speed: 0.022, color: 0xbfc5c9 }
		]
	},
	{
		name: "Saturn",
		radius: 0.56,
		distance: 9.4,
		eccentricity: 0.06,
		inclination: 0.03,
		color: 0xd8c18f,
		speed: 0.004,
		texture: "../texture/planets/saturn.jpg",
		rings: true,
		ringTexture: "../texture/planets/saturn_ring.png",
		hasAtmosphere: true,
		atmosphereDayColor: "#fef08a",
		atmosphereTwilightColor: "#b45309",
		atmosphereScale: 1.042,
		moons: [
			{ name: "Titan", distance: 3.4, radius: 0.14, speed: 0.035, color: 0xd1c2a5 },
			{ name: "Enceladus", distance: 4.1, radius: 0.09, speed: 0.025, color: 0xaeb6bd },
			{ name: "Mimas", distance: 4.7, radius: 0.07, speed: 0.018, color: 0xaea18b }
		]
	},
	{
		name: "Uranus",
		radius: 0.40,
		distance: 11.4,
		eccentricity: 0.05,
		inclination: 0.06,
		color: 0x78c8d2,
		speed: 0.003,
		texture: "../texture/planets/uranus.jpg",
		rings: true,
		hasAtmosphere: true,
		atmosphereDayColor: "#67e8f9",
		atmosphereTwilightColor: "#0284c7",
		atmosphereScale: 1.050,
		moons: [
			{ name: "Miranda", distance: 2.2, radius: 0.11, speed: 0.028, color: 0xbfc6c4 },
			{ name: "Ariel", distance: 2.9, radius: 0.09, speed: 0.020, color: 0x9faeae }
		]
	},
	{
		name: "Neptune",
		radius: 0.39,
		distance: 13.3,
		eccentricity: 0.01,
		inclination: 0.05,
		color: 0x4169c1,
		speed: 0.002,
		texture: "../texture/planets/neptune.jpg",
		hasAtmosphere: true,
		atmosphereDayColor: "#38bdf8",
		atmosphereTwilightColor: "#1d4ed8",
		atmosphereScale: 1.048,
		moons: [
			{ name: "Triton", distance: 2.4, radius: 0.15, speed: 0.022, color: 0xb6b7b5, texture: "../texture/moons/triton.jpg" }
		]
	}
];

const sharedPlanetGeometry = trackGeo(new THREE.SphereGeometry(1, quality.planetSegments, quality.planetSegments));
const sharedAtmosphereGeometry = trackGeo(new THREE.SphereGeometry(1, quality.atmosphereSegments, quality.atmosphereSegments));
const sharedCloudsGeometry = trackGeo(new THREE.SphereGeometry(1, quality.cloudSegments, quality.cloudSegments));
const sharedMoonGeometry = trackGeo(new THREE.SphereGeometry(1, quality.moonSegments, quality.moonSegments));
const untexturedMoonMaterials = new Map();

const planets = [];

function getUntexturedMoonMaterial(colorHex) {
	if (untexturedMoonMaterials.has(colorHex)) {
		return untexturedMoonMaterials.get(colorHex);
	}
	const mat = trackMat(new THREE.MeshStandardMaterial({
		color: colorHex,
		roughness: 0.90
	}));
	untexturedMoonMaterials.set(colorHex, mat);
	return mat;
}

function addPlanetRings(planet, radius, ringTexturePath, planetName) {
	const isSaturn = planetName === "Saturn" || (ringTexturePath && ringTexturePath.includes("saturn"));
	const innerR = radius * (isSaturn ? 1.25 : 1.35);
	const outerR = radius * (isSaturn ? 3.10 : 2.25);

	let ringMaterial;
	if (ringTexturePath) {
		ringMaterial = trackMat(new THREE.MeshStandardMaterial({
			color: 0xd4b483,
			side: THREE.DoubleSide,
			transparent: true,
			opacity: 0.35,
			roughness: 0.45,
			metalness: 0.05
		}));
		deferredTasks.push(() => {
			loadTextureWithFallback(ringTexturePath, {
				onReady: (ringTex) => {
					ringMaterial.map = ringTex;
					ringMaterial.color.setHex(0xffffff);
					ringMaterial.opacity = 0.95;
					ringMaterial.needsUpdate = true;
				}
			});
		});
	} else {
		ringMaterial = trackMat(new THREE.MeshBasicMaterial({
			color: 0xa0c0d0,
			side: THREE.DoubleSide,
			transparent: true,
			opacity: 0.55
		}));
	}

	const ringGeo = trackGeo(new THREE.RingGeometry(innerR, outerR, quality.ringSegments));
	const pos = ringGeo.attributes.position;
	const uvs = ringGeo.attributes.uv;
	const invSpan = 1 / (outerR - innerR);
	for (let i = 0; i < pos.count; i++) {
		const x = pos.getX(i);
		const y = pos.getY(i);
		const z = pos.getZ(i);
		const dist = Math.hypot(x, y, z);
		uvs.setXY(i, (dist - innerR) * invSpan, 0.5);
	}
	uvs.needsUpdate = true;

	const ring = new THREE.Mesh(ringGeo, ringMaterial);
	ring.rotation.x = Math.PI / 2;
	planet.add(ring);
}

function addPlanetAtmosphere(planet, radius, data) {
	if (!data.hasAtmosphere) return null;

	const dayColorObj = new THREE.Color(data.atmosphereDayColor || 0x38bdf8);
	const twilightColorObj = new THREE.Color(data.atmosphereTwilightColor || 0x0284c7);
	const scale = data.atmosphereScale || 1.045;

	const atmosphereMaterial = trackMat(new THREE.ShaderMaterial({
		uniforms: {
			atmosphereDayColor: { value: dayColorObj },
			atmosphereTwilightColor: { value: twilightColorObj },
			uLightDirection: { value: new THREE.Vector3(1, 0, 0) }
		},
		vertexShader: atmosphereVertexShader,
		fragmentShader: atmosphereFragmentShader,
		blending: THREE.AdditiveBlending,
		side: THREE.BackSide,
		transparent: true,
		depthWrite: false
	}));

	const atmosphereMesh = new THREE.Mesh(sharedAtmosphereGeometry, atmosphereMaterial);
	atmosphereMesh.scale.setScalar(radius * scale);
	planet.add(atmosphereMesh);
	return atmosphereMesh;
}

function addPlanetClouds(planet, radius, cloudsPath, planetName) {
	if (!cloudsPath) return null;
	const scale = planetName === "Venus" ? 1.025 : 1.015;
	const opacity = planetName === "Venus" ? 0.65 : 0.85;

	const cloudsMat = trackMat(new THREE.MeshStandardMaterial({
		color: 0xffffff,
		transparent: true,
		opacity,
		blending: THREE.AdditiveBlending
	}));
	const cloudsMesh = new THREE.Mesh(sharedCloudsGeometry, cloudsMat);
	cloudsMesh.scale.setScalar(radius * scale);
	cloudsMesh.visible = false;
	planet.add(cloudsMesh);

	deferredTasks.push(() => {
		loadTextureWithFallback(cloudsPath, {
			onReady: (cloudsTex) => {
				cloudsMat.map = cloudsTex;
				cloudsMat.needsUpdate = true;
				cloudsMesh.visible = true;
			}
		});
	});

	return cloudsMesh;
}

function addMoons(planetDataItem, planet) {
	if (!planetDataItem.moons) return;
	for (const moonData of planetDataItem.moons) {
		let moonMaterial;
		if (moonData.texture) {
			moonMaterial = trackMat(new THREE.MeshStandardMaterial({
				color: moonData.color,
				roughness: 0.85
			}));
			deferredTasks.push(() => {
				loadTextureWithFallback(moonData.texture, {
					anisotropy: Math.min(4, quality.anisotropy),
					onReady: (moonTex) => {
						moonMaterial.map = moonTex;
						moonMaterial.color.setHex(0xffffff);
						moonMaterial.needsUpdate = true;
					}
				});
			});
		} else {
			moonMaterial = getUntexturedMoonMaterial(moonData.color);
		}

		const moon = new THREE.Mesh(sharedMoonGeometry, moonMaterial);
		moon.scale.setScalar(moonData.radius);
		planet.add(moon);
		moonData.angle = Math.random() * Math.PI * 2;
		moonData.mesh = moon;
	}
}

function createOrbitLine(data) {
	const segments = quality.orbitSegments;
	const positions = new Float32Array((segments + 1) * 3);
	const a = data.distance;
	const e = data.eccentricity;
	const inc = data.inclination;
	const sinInc = Math.sin(inc);

	for (let i = 0; i <= segments; i++) {
		const angle = (i / segments) * Math.PI * 2;
		const cosA = Math.cos(angle);
		const sinA = Math.sin(angle);
		const r = (a * (1 - e * e)) / (1 + e * cosA);
		positions[i * 3] = cosA * r;
		positions[i * 3 + 1] = sinInc * sinA * r;
		positions[i * 3 + 2] = sinA * r;
	}

	const geometry = trackGeo(new THREE.BufferGeometry());
	geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	const orbitColor = data.atmosphereDayColor || data.color || 0x38bdf8;
	const material = trackMat(new THREE.LineDashedMaterial({
		color: new THREE.Color(orbitColor),
		dashSize: Math.max(0.12, a * 0.035),
		gapSize: Math.max(0.08, a * 0.022),
		scale: 1,
		transparent: true,
		opacity: 0.14,
		depthWrite: false
	}));

	const orbitLine = new THREE.LineLoop(geometry, material);
	orbitLine.computeLineDistances();
	solarSystem.add(orbitLine);
	return orbitLine;
}

for (const data of planetData) {
	const planetMaterial = trackMat(new THREE.MeshStandardMaterial({
		color: data.color,
		roughness: 0.72,
		metalness: 0.05
	}));

	if (data.texture) {
		const attachMainTexture = () => {
			loadTextureWithFallback(data.texture, {
				loader: data.essential ? essentialLoader : deferredLoader,
				onReady: (planetTex) => {
					planetMaterial.map = planetTex;
					planetMaterial.color.setHex(0xffffff);
					planetMaterial.needsUpdate = true;
				}
			});
		};
		if (data.essential) {
			attachMainTexture();
		} else {
			deferredTasks.push(attachMainTexture);
		}
	}

	if (data.nightTexture) {
		deferredTasks.push(() => {
			loadTextureWithFallback(data.nightTexture, {
				onReady: (nightTex) => {
					planetMaterial.emissiveMap = nightTex;
					planetMaterial.emissive.setHex(0xffffff);
					planetMaterial.emissiveIntensity = 0.85;
					planetMaterial.needsUpdate = true;
				}
			});
		});
	}

	const planet = new THREE.Mesh(sharedPlanetGeometry, planetMaterial);
	planet.scale.setScalar(data.radius);
	solarSystem.add(planet);

	if (data.rings) addPlanetRings(planet, data.radius, data.ringTexture, data.name);
	const atmosphereMesh = addPlanetAtmosphere(planet, data.radius, data);
	const cloudsMesh = addPlanetClouds(planet, data.radius, data.cloudsTexture, data.name);
	const orbitLine = createOrbitLine(data);
	addMoons(data, planet);

	planets.push({
		...data,
		mesh: planet,
		atmosphereMesh,
		cloudsMesh,
		orbitLine,
		angle: Math.random() * Math.PI * 2
	});
}

function addAsteroidBelt(innerRadius, outerRadius, count, color, verticalSpread) {
	const positions = new Float32Array(count * 3);
	for (let index = 0; index < count; index += 1) {
		const angle = Math.random() * Math.PI * 2;
		const radius = innerRadius + Math.random() * (outerRadius - innerRadius);
		positions[index * 3] = Math.cos(angle) * radius;
		positions[index * 3 + 1] = (Math.random() - 0.5) * verticalSpread;
		positions[index * 3 + 2] = Math.sin(angle) * radius;
	}
	const geometry = trackGeo(new THREE.BufferGeometry());
	geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
	const material = trackMat(new THREE.PointsMaterial({
		color,
		size: 0.035,
		transparent: true,
		opacity: 0.82
	}));
	solarSystem.add(new THREE.Points(geometry, material));
}

addAsteroidBelt(5.65, 6.65, quality.mainBeltCount, 0xa99478, 0.30);
addAsteroidBelt(15.2, 18.5, quality.outerBeltCount, 0x718397, 0.75);

// =========================================================
// 6. ADAPTIVE TWINKLING STARFIELD
// =========================================================
function createRoundStarTexture() {
	const c = document.createElement("canvas");
	c.width = 32;
	c.height = 32;
	const ctx = c.getContext("2d");
	const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
	grad.addColorStop(0.0, "rgba(255, 255, 255, 1)");
	grad.addColorStop(0.25, "rgba(224, 242, 254, 0.95)");
	grad.addColorStop(0.6, "rgba(56, 189, 248, 0.4)");
	grad.addColorStop(1.0, "rgba(0, 0, 0, 0)");
	ctx.fillStyle = grad;
	ctx.fillRect(0, 0, 32, 32);
	const tex = new THREE.CanvasTexture(c);
	trackedTextures.add(tex);
	return tex;
}

const starTexture = createRoundStarTexture();

const starVertexShader = `
attribute float aSize;
attribute float aTwinkleSpeed;
attribute float aTwinklePhase;
attribute vec3 aColor;

uniform float uTime;

varying vec3 vColor;
varying float vAlpha;

void main() {
    vColor = aColor;
    float twinkle = sin(uTime * aTwinkleSpeed + aTwinklePhase) * 0.45 + 0.55;
    vAlpha = twinkle;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (150.0 / -mvPosition.z) * (0.7 + 0.6 * twinkle);
    gl_Position = projectionMatrix * mvPosition;
}
`;

const starFragmentShader = `
uniform sampler2D uTexture;
varying vec3 vColor;
varying float vAlpha;

void main() {
    vec4 texColor = texture2D(uTexture, gl_PointCoord);
    if (texColor.a < 0.02) discard;
    gl_FragColor = vec4(vColor, texColor.a * vAlpha * 0.98);
}
`;

const starCount = quality.starCount;
const starPositions = new Float32Array(starCount * 3);
const starSizes = new Float32Array(starCount);
const starTwinkleSpeeds = new Float32Array(starCount);
const starTwinklePhases = new Float32Array(starCount);
const starColors = new Float32Array(starCount * 3);

const starPalette = [
	new THREE.Color("#ffffff"),
	new THREE.Color("#f0f9ff"),
	new THREE.Color("#bae6fd"),
	new THREE.Color("#7dd3fc"),
	new THREE.Color("#38bdf8"),
	new THREE.Color("#fef08a")
];

for (let i = 0; i < starCount; i++) {
	const theta = Math.random() * Math.PI * 2;
	const phi = Math.acos(Math.random() * 2 - 1);
	const distance = 40 + Math.random() * 95;

	starPositions[i * 3] = distance * Math.sin(phi) * Math.cos(theta);
	starPositions[i * 3 + 1] = distance * Math.sin(phi) * Math.sin(theta);
	starPositions[i * 3 + 2] = distance * Math.cos(phi);

	starSizes[i] = 0.22 + Math.random() * 0.38;
	starTwinkleSpeeds[i] = 1.2 + Math.random() * 3.5;
	starTwinklePhases[i] = Math.random() * Math.PI * 2;

	const color = starPalette[Math.floor(Math.random() * starPalette.length)];
	starColors[i * 3] = color.r;
	starColors[i * 3 + 1] = color.g;
	starColors[i * 3 + 2] = color.b;
}

const starGeometry = trackGeo(new THREE.BufferGeometry());
starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
starGeometry.setAttribute("aSize", new THREE.BufferAttribute(starSizes, 1));
starGeometry.setAttribute("aTwinkleSpeed", new THREE.BufferAttribute(starTwinkleSpeeds, 1));
starGeometry.setAttribute("aTwinklePhase", new THREE.BufferAttribute(starTwinklePhases, 1));
starGeometry.setAttribute("aColor", new THREE.BufferAttribute(starColors, 3));

const starMaterial = trackMat(new THREE.ShaderMaterial({
	uniforms: {
		uTexture: { value: starTexture },
		uTime: { value: 0 }
	},
	vertexShader: starVertexShader,
	fragmentShader: starFragmentShader,
	transparent: true,
	blending: THREE.AdditiveBlending,
	depthWrite: false
}));

const stars = new THREE.Points(starGeometry, starMaterial);
scene.add(stars);

// =========================================================
// 7. RAYCASTER & INTERACTIVE CELESTIAL TARGETS
// =========================================================
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2(-1000, -1000);

const tagMap = {
	Mercury: ["01 · MERCURY", "#fcd34d"],
	Venus: ["02 · VENUS", "#fef08a"],
	Earth: ["03 · EARTH", "#38bdf8"],
	Mars: ["04 · MARS", "#f97316"],
	Jupiter: ["05 · JUPITER", "#fde047"],
	Saturn: ["06 · SATURN", "#fef08a"],
	Uranus: ["07 · URANUS", "#67e8f9"],
	Neptune: ["08 · NEPTUNE", "#38bdf8"]
};

const interactiveTargets = [
	{
		mesh: sun,
		name: "00 · SUN",
		tag: "00 · SUN",
		url: "./index_sun.html",
		accentColor: "#ffb703",
		glowScale: 1.15 * 1.55,
		orbitLine: null
	}
];

for (const p of planets) {
	const [tagLabel, accentHex] = tagMap[p.name] || [p.name.toUpperCase(), "#38bdf8"];
	interactiveTargets.push({
		mesh: p.mesh,
		name: p.name.toUpperCase(),
		tag: tagLabel,
		url: `./index_${p.name.toLowerCase()}.html`,
		accentColor: accentHex,
		glowScale: p.radius * 1.50,
		orbitLine: p.orbitLine || null
	});
}

// Precompute mesh list and map for zero-allocation raycasting
const interactiveMeshes = interactiveTargets.map((t) => t.mesh);
const targetByMesh = new Map(interactiveTargets.map((t) => [t.mesh, t]));
const _tmpWorldPos = new THREE.Vector3();
const _tmpLightDir = new THREE.Vector3();

// Hover Glow Shell Mesh
const hoverGlowMaterial = trackMat(new THREE.ShaderMaterial({
	uniforms: {
		uColor: { value: new THREE.Color("#38bdf8") },
		uTime: { value: 0.0 }
	},
	vertexShader: `
		varying vec3 vNormalWorld;
		varying vec3 vWorldPosition;
		void main() {
			vec4 worldPosition = modelMatrix * vec4(position, 1.0);
			vWorldPosition = worldPosition.xyz;
			vNormalWorld = normalize(vec3(modelMatrix * vec4(normal, 0.0)));
			gl_Position = projectionMatrix * viewMatrix * worldPosition;
		}
	`,
	fragmentShader: `
		uniform vec3 uColor;
		uniform float uTime;
		varying vec3 vNormalWorld;
		varying vec3 vWorldPosition;
		void main() {
			vec3 viewDirection = normalize(vWorldPosition - cameraPosition);
			vec3 normalWorld = normalize(vNormalWorld);
			float fresnel = 1.0 - abs(dot(viewDirection, normalWorld));
			float remappedFresnel = clamp((fresnel - 0.65) / (1.0 - 0.65), 0.0, 1.0);
			float alpha = pow(1.0 - remappedFresnel, 1.6);
			float pulse = 0.85 + 0.15 * sin(uTime * 5.0);
			gl_FragColor = vec4(uColor, alpha * pulse * 0.95);
		}
	`,
	blending: THREE.AdditiveBlending,
	side: THREE.BackSide,
	transparent: true,
	depthWrite: false
}));

const hoverGlowMesh = new THREE.Mesh(sharedPlanetGeometry, hoverGlowMaterial);
hoverGlowMesh.visible = false;
solarSystem.add(hoverGlowMesh);

let tooltipEl = document.getElementById("planetHoverTooltip");
if (!tooltipEl) {
	tooltipEl = document.createElement("div");
	tooltipEl.id = "planetHoverTooltip";
	tooltipEl.className = "planet-hover-tooltip";
	tooltipEl.innerHTML = `<span class="tooltip-badge" id="tooltipBadge">03 · EARTH</span>`;
	document.body.appendChild(tooltipEl);
}
const tooltipBadge = document.getElementById("tooltipBadge");

let currentCandidateTarget = null;
let activeHoverTarget = null;
let hoverTimer = null;
let pointerDownTime = 0;
let pointerDownPos = { x: 0, y: 0 };
let pointerMoveRaf = null;
let pendingPointer = { x: 0, y: 0 };

function hideHoverEffects() {
	if (hoverTimer) {
		clearTimeout(hoverTimer);
		hoverTimer = null;
	}
	if (activeHoverTarget && activeHoverTarget.orbitLine) {
		activeHoverTarget.orbitLine.material.opacity = 0.14;
	}
	currentCandidateTarget = null;
	activeHoverTarget = null;
	hoverGlowMesh.visible = false;
	tooltipEl.classList.remove("visible");
	document.body.style.cursor = "default";
}

function updateTooltipPosition(target) {
	if (!target) return;
	target.mesh.getWorldPosition(_tmpWorldPos);
	_tmpWorldPos.project(camera);

	const { width, height } = getViewportDimensions();
	const x = (_tmpWorldPos.x * 0.5 + 0.5) * width;
	const y = (-_tmpWorldPos.y * 0.5 + 0.5) * height;

	tooltipEl.style.left = `${x}px`;
	tooltipEl.style.top = `${y - 18}px`;
}

function showHoverEffects(target) {
	if (activeHoverTarget && activeHoverTarget !== target && activeHoverTarget.orbitLine) {
		activeHoverTarget.orbitLine.material.opacity = 0.14;
	}

	activeHoverTarget = target;
	hoverGlowMaterial.uniforms.uColor.value.set(target.accentColor);
	hoverGlowMesh.scale.setScalar(target.glowScale);
	hoverGlowMesh.position.copy(target.mesh.position);
	hoverGlowMesh.visible = true;

	if (target.orbitLine) {
		target.orbitLine.material.opacity = 0.45;
	}

	tooltipBadge.textContent = target.tag;
	tooltipEl.style.setProperty("--hover-accent-color", target.accentColor);
	tooltipEl.style.setProperty("--hover-glow-color", target.accentColor + "44");

	updateTooltipPosition(target);
	tooltipEl.classList.add("visible");
	document.body.style.cursor = "pointer";
}

function getIntersectedTarget(clientX, clientY) {
	const { width, height } = getViewportDimensions();
	mouse.x = (clientX / width) * 2 - 1;
	mouse.y = -(clientY / height) * 2 + 1;

	raycaster.setFromCamera(mouse, camera);
	const intersects = raycaster.intersectObjects(interactiveMeshes, false);

	if (intersects.length > 0) {
		return targetByMesh.get(intersects[0].object) || null;
	}
	return null;
}

const onPointerMove = (e) => {
	if (e.pointerType === "touch") return;
	pendingPointer.x = e.clientX;
	pendingPointer.y = e.clientY;
	if (pointerMoveRaf !== null) return;

	pointerMoveRaf = requestAnimationFrame(() => {
		pointerMoveRaf = null;
		const target = getIntersectedTarget(pendingPointer.x, pendingPointer.y);

		if (target) {
			if (currentCandidateTarget !== target) {
				if (hoverTimer) clearTimeout(hoverTimer);
				currentCandidateTarget = target;

				hoverTimer = setTimeout(() => {
					showHoverEffects(target);
				}, 250);
			} else if (activeHoverTarget === target) {
				updateTooltipPosition(target);
			}
		} else {
			hideHoverEffects();
		}
	});
};

const onPointerDown = (e) => {
	pointerDownTime = performance.now();
	pointerDownPos.x = e.clientX;
	pointerDownPos.y = e.clientY;
};

const onPointerUp = (e) => {
	const dt = performance.now() - pointerDownTime;
	const dx = Math.abs(e.clientX - pointerDownPos.x);
	const dy = Math.abs(e.clientY - pointerDownPos.y);

	if (dt < 400 && dx < 8 && dy < 8) {
		const target = getIntersectedTarget(e.clientX, e.clientY);
		if (target && target.url) {
			document.body.classList.add("solar-page-fadeout");
			window.setTimeout(() => {
				window.location.href = target.url;
			}, 320);
		}
	}
};

window.addEventListener("pointermove", onPointerMove);
window.addEventListener("pointerdown", onPointerDown);
window.addEventListener("pointerup", onPointerUp);

// =========================================================
// 8. ANIMATION LOOP, VISIBILITY PAUSE & CONTEXT RECOVERY
// =========================================================
let animFrameId = null;
let isPaused = document.hidden;
let isContextLost = false;
let isDisposed = false;
let simTimeMs = 0;
let lastFrameMs = performance.now();

function animate(nowMs) {
	if (isDisposed || isPaused || isContextLost) {
		animFrameId = null;
		return;
	}
	animFrameId = requestAnimationFrame(animate);

	const rawDeltaMs = nowMs - lastFrameMs;
	lastFrameMs = nowMs;
	const clampedDeltaMs = Math.min(Math.max(rawDeltaMs, 0), 100);
	simTimeMs += clampedDeltaMs;

	const elapsedTime = simTimeMs * 0.001;
	starMaterial.uniforms.uTime.value = elapsedTime;

	const galacticTime = simTimeMs * 0.00002 * animationSpeed;
	solarSystem.position.set(
		Math.sin(galacticTime) * 3.8,
		Math.sin(galacticTime * 0.7) * 1.2,
		Math.cos(galacticTime) * 3.8
	);
	solarSystem.rotation.y = galacticTime * 0.45;
	solarSystem.rotation.z = Math.sin(galacticTime * 0.8) * 0.045;
	sun.rotation.y += 0.002 * animationSpeed;
	sunGlow.rotation.y -= 0.001 * animationSpeed;

	for (const planet of planets) {
		planet.angle += planet.speed * animationSpeed;
		const cosA = Math.cos(planet.angle);
		const sinA = Math.sin(planet.angle);
		const orbitalRadius =
			(planet.distance * (1 - planet.eccentricity * planet.eccentricity)) /
			(1 + planet.eccentricity * cosA);

		planet.mesh.position.set(
			cosA * orbitalRadius,
			Math.sin(planet.inclination) * sinA * orbitalRadius,
			sinA * orbitalRadius
		);
		planet.mesh.rotation.y += planet.speed * 1.8 * animationSpeed;

		if (planet.cloudsMesh && planet.cloudsMesh.visible) {
			const cloudRotMultiplier = planet.name === "Venus" ? -1.6 : 2.2;
			planet.cloudsMesh.rotation.y += planet.speed * cloudRotMultiplier * animationSpeed;
		}

		if (planet.atmosphereMesh && planet.atmosphereMesh.material.uniforms) {
			_tmpLightDir.copy(planet.mesh.position).negate().normalize();
			planet.atmosphereMesh.material.uniforms.uLightDirection.value.copy(_tmpLightDir);
		}

		if (planet.moons) {
			for (const moon of planet.moons) {
				moon.angle += moon.speed * animationSpeed;
				moon.mesh.position.set(
					Math.cos(moon.angle) * moon.distance,
					Math.sin(moon.angle * 0.7) * moon.distance * 0.08,
					Math.sin(moon.angle) * moon.distance
				);
				moon.mesh.rotation.y += moon.speed * 0.8 * animationSpeed;
			}
		}
	}

	if (hoverGlowMesh.visible && activeHoverTarget) {
		hoverGlowMesh.position.copy(activeHoverTarget.mesh.position);
		hoverGlowMaterial.uniforms.uTime.value = elapsedTime;
		updateTooltipPosition(activeHoverTarget);
	}

	controls.update();
	renderer.render(scene, camera);
}

function startRenderLoop() {
	if (isDisposed || isPaused || isContextLost || animFrameId !== null) return;
	lastFrameMs = performance.now();
	animFrameId = requestAnimationFrame(animate);
}

function stopRenderLoop() {
	if (animFrameId !== null) {
		cancelAnimationFrame(animFrameId);
		animFrameId = null;
	}
}

function syncViewportSize() {
	if (isDisposed) return;
	const { width, height } = getViewportDimensions();
	camera.aspect = width / height;
	camera.updateProjectionMatrix();
	renderer.setPixelRatio(quality.pixelRatio);
	renderer.setSize(width, height, false);
}

const onVisibilityChange = () => {
	isPaused = document.hidden;
	if (isPaused) {
		stopRenderLoop();
	} else {
		startRenderLoop();
		maybeScheduleHqUpgrades();
	}
};

const onContextLost = (e) => {
	e.preventDefault();
	isContextLost = true;
	stopRenderLoop();
	if (loadingOverlay && loadingStatusEl) {
		setLoadingProgress(100, "WebGL context paused — waiting for GPU recovery...");
		loadingOverlay.classList.remove("hidden");
	}
};

const onContextRestored = () => {
	isContextLost = false;
	syncViewportSize();
	hideLoadingOverlay();
	startRenderLoop();
	maybeScheduleHqUpgrades();
};

const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncViewportSize) : null;
if (resizeObserver) {
	resizeObserver.observe(canvas);
}

window.addEventListener("resize", syncViewportSize);
if (window.visualViewport) {
	window.visualViewport.addEventListener("resize", syncViewportSize);
}
document.addEventListener("visibilitychange", onVisibilityChange);
canvas.addEventListener("webglcontextlost", onContextLost, false);
canvas.addEventListener("webglcontextrestored", onContextRestored, false);

// =========================================================
// 9. COMPLETE RESOURCE CLEANUP ON EXIT
// =========================================================
function disposeSolarSystem() {
	if (isDisposed) return;
	isDisposed = true;
	window.clearTimeout(overlayFallbackTimer);
	stopRenderLoop();
	if (pointerMoveRaf !== null) {
		cancelAnimationFrame(pointerMoveRaf);
		pointerMoveRaf = null;
	}
	if (hoverTimer) {
		clearTimeout(hoverTimer);
		hoverTimer = null;
	}

	window.removeEventListener("pointermove", onPointerMove);
	window.removeEventListener("pointerdown", onPointerDown);
	window.removeEventListener("pointerup", onPointerUp);
	window.removeEventListener("resize", syncViewportSize);
	if (window.visualViewport) {
		window.visualViewport.removeEventListener("resize", syncViewportSize);
	}
	document.removeEventListener("visibilitychange", onVisibilityChange);
	canvas.removeEventListener("webglcontextlost", onContextLost);
	canvas.removeEventListener("webglcontextrestored", onContextRestored);
	if (resizeObserver) resizeObserver.disconnect();

	controls.dispose();
	for (const geo of trackedGeometries) geo.dispose();
	for (const mat of trackedMaterials) mat.dispose();
	for (const tex of trackedTextures) tex.dispose();
	trackedGeometries.clear();
	trackedMaterials.clear();
	trackedTextures.clear();
	hqUpgradeQueue.length = 0;
	textureCache.clear();
	untexturedMoonMaterials.clear();
	renderer.dispose();
}

window.addEventListener("pagehide", disposeSolarSystem);

if (!isPaused) {
	startRenderLoop();
}
