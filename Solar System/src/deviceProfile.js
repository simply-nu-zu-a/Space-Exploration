/**
 * Multi-signal WebGL device capability profiler (memory, CPU cores,
 * connection hints, pointer coarseness, and GPU maxTextureSize).
 */
export function getPreInitDeviceHints() {
  const mem = typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null;
  const cores = typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : null;
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const saveData = Boolean(conn && conn.saveData);
  const effectiveType = conn?.effectiveType || "";
  const slowNetwork = saveData || effectiveType === "2g" || effectiveType === "slow-2g" || effectiveType === "3g";
  const isCoarsePointer = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  const minDim = Math.min(window.innerWidth || 1024, window.innerHeight || 768);
  const smallScreen = minDim <= 768;

  const isLow =
    (mem !== null && mem <= 2) ||
    (cores !== null && cores <= 2) ||
    saveData ||
    effectiveType === "2g" ||
    effectiveType === "slow-2g" ||
    (isCoarsePointer && smallScreen && (mem === null || mem <= 4));

  const isMedium =
    !isLow &&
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
    initialTier: isLow ? "low" : isMedium ? "medium" : "high"
  };
}

export function buildDeviceQualityProfile(renderer, hints) {
  const gpuMaxTex = renderer?.capabilities?.maxTextureSize || 4096;
  const gpuMaxAniso = renderer?.capabilities?.getMaxAnisotropy?.() || 1;

  let tier = hints.initialTier;
  if (gpuMaxTex <= 2048 || (gpuMaxTex <= 4096 && hints.isCoarsePointer && tier === "high")) {
    tier = tier === "high" ? "medium" : "low";
  }

  const dpr = window.devicePixelRatio || 1;
  if (tier === "low") {
    return {
      tier,
      pixelRatio: Math.min(dpr, 1.2),
      anisotropy: 1,
      starCount: 4000,
      sphereSegments: 40,
      textureTierSubdir: "orrery/mobile"
    };
  }

  if (tier === "medium") {
    return {
      tier,
      pixelRatio: Math.min(dpr, 1.5),
      anisotropy: Math.min(4, gpuMaxAniso),
      starCount: 8500,
      sphereSegments: 48,
      textureTierSubdir: hints.isCoarsePointer || hints.slowNetwork ? "orrery/desktop" : null
    };
  }

  return {
    tier,
    pixelRatio: Math.min(dpr, 2),
    anisotropy: Math.min(8, gpuMaxAniso),
    starCount: 16000,
    sphereSegments: 64,
    textureTierSubdir: null
  };
}

/**
 * Rewrites `../texture/...` or `./Solar System/texture/...` paths to a
 * lighter tiered subdirectory on constrained mobile / low-memory devices.
 */
export function resolveAdaptiveTexturePath(rawPath, quality) {
  if (!rawPath || !quality?.textureTierSubdir) return rawPath;
  return rawPath.replace(/(texture)\/(stars|planets|moons)\//, `$1/${quality.textureTierSubdir}/$2/`);
}

/**
 * Resolves the safe High-Quality target URL given GPU maxTextureSize.
 */
export function resolveHighQualityTexturePath(rawPath, renderer) {
  if (!rawPath) return rawPath;
  const maxTex = renderer?.capabilities?.maxTextureSize || 4096;
  if (maxTex < 4096) {
    return rawPath.replace(/(texture)\/(stars|planets|moons)\//, "$1/orrery/desktop/$2/");
  }
  return rawPath;
}

/**
 * Loads a high-quality texture in the background after the initial texture is ready,
 * swaps it into the material cleanly, and disposes the old lower-res texture.
 */
export function scheduleHighQualityUpgrade({
  loader,
  initialTexture,
  hqUrl,
  maxAnisotropy = 8,
  preserveWrap = false,
  isCancelled = () => false,
  onUpgrade
}) {
  if (!loader || !initialTexture || !hqUrl || isCancelled()) return;

  const startUpgrade = () => {
    if (isCancelled()) return;
    loader.load(
      hqUrl,
      (hqTex) => {
        if (isCancelled()) {
          hqTex.dispose();
          return;
        }
        hqTex.colorSpace = initialTexture.colorSpace;
        hqTex.generateMipmaps = true;
        hqTex.minFilter = initialTexture.minFilter;
        hqTex.magFilter = initialTexture.magFilter;
        hqTex.anisotropy = maxAnisotropy;
        if (preserveWrap) {
          hqTex.wrapS = initialTexture.wrapS;
          hqTex.wrapT = initialTexture.wrapT;
        }
        hqTex.needsUpdate = true;
        onUpgrade?.(hqTex, initialTexture);
        initialTexture.dispose();
      },
      undefined,
      () => {
        // Silently keep initial loaded texture on network error
      }
    );
  };

  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(startUpgrade, { timeout: 1200 });
  } else {
    window.setTimeout(startUpgrade, 150);
  }
}
