import * as THREE from "three";

const STATE_NONE = -1;

/**
 * Guards Three.js OrbitControls against orphaned pointers or undefined
 * _pointerPositions entries on touch and mobile-emulated viewports.
 */
export function hardenOrbitControls(controls) {
  if (!controls || !controls.domElement || controls.__orbitGuardAttached) return;
  controls.__orbitGuardAttached = true;

  const dom = controls.domElement;
  const doc = dom.ownerDocument || document;
  const pointerTypes = new Map();

  const clearOrphanedPointers = (incomingType) => {
    for (let i = controls._pointers.length - 1; i >= 0; i--) {
      const id = controls._pointers[i];
      const missingPos = !controls._pointerPositions[id];
      const mismatchedTouch =
        incomingType === "touch" &&
        pointerTypes.get(id) &&
        pointerTypes.get(id) !== "touch";
      if (missingPos || mismatchedTouch) {
        delete controls._pointerPositions[id];
        pointerTypes.delete(id);
        controls._pointers.splice(i, 1);
      }
    }
    if (controls._pointers.length === 0) {
      controls.state = STATE_NONE;
    }
  };

  const resetAllPointers = () => {
    controls._pointers.length = 0;
    for (const key of Object.keys(controls._pointerPositions)) {
      delete controls._pointerPositions[key];
    }
    pointerTypes.clear();
    controls.state = STATE_NONE;
    doc.removeEventListener("pointermove", controls._onPointerMove);
    doc.removeEventListener("pointerup", controls._onPointerUp);
    if (controls._cursorStyle === "grab") {
      dom.style.cursor = "grab";
    }
  };

  const origAddPointer = controls._addPointer.bind(controls);
  controls._addPointer = (event) => {
    if (!controls._isTrackingPointer(event)) {
      origAddPointer(event);
    }
    pointerTypes.set(event.pointerId, event.pointerType);
    const x = event.pageX ?? (event.clientX + (window.scrollX || 0));
    const y = event.pageY ?? (event.clientY + (window.scrollY || 0));
    if (!controls._pointerPositions[event.pointerId]) {
      controls._pointerPositions[event.pointerId] = new THREE.Vector2(x, y);
    } else {
      controls._pointerPositions[event.pointerId].set(x, y);
    }
  };

  const origRemovePointer = controls._removePointer.bind(controls);
  controls._removePointer = (event) => {
    pointerTypes.delete(event.pointerId);
    origRemovePointer(event);
  };

  const origGetSecond = controls._getSecondPointerPosition.bind(controls);
  controls._getSecondPointerPosition = (event) => {
    const pos = origGetSecond(event);
    if (pos) return pos;
    const x = event.pageX ?? (event.clientX + (window.scrollX || 0));
    const y = event.pageY ?? (event.clientY + (window.scrollY || 0));
    return new THREE.Vector2(x, y);
  };

  dom.addEventListener(
    "pointerdown",
    (e) => {
      clearOrphanedPointers(e.pointerType);
    },
    { capture: true }
  );

  doc.addEventListener(
    "pointerup",
    (e) => {
      for (let i = controls._pointers.length - 1; i >= 0; i--) {
        const id = controls._pointers[i];
        if (id !== e.pointerId && !controls._pointerPositions[id]) {
          controls._pointers.splice(i, 1);
          pointerTypes.delete(id);
        }
      }
    },
    { capture: true }
  );

  dom.addEventListener("lostpointercapture", resetAllPointers);
  window.addEventListener("blur", resetAllPointers);
}
