"use client";

import { MeshRefractionMaterial } from "@react-three/drei";
import { useCallback, useState } from "react";
import * as THREE from "three";
import { buildEmeraldCut } from "./emeraldCut";
import { studioEnvironment } from "./envTexture";
import { createGemAssetCache } from "./gemAssets";

const acquireGem = createGemAssetCache(() => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(buildEmeraldCut(), 3));
  geometry.computeVertexNormals();
  return { geometry, edges: new THREE.EdgesGeometry(geometry, 1) };
}, studioEnvironment);

/** The cut Gema: refraction over the studio environment plus faint facet edges. Long axis x, table +y, width 1. */
export function GemMesh({ color = "#62f9d4" }: { color?: string }) {
  const [assets, setAssets] = useState<ReturnType<typeof acquireGem> | null>(null);
  // React 19 runs the ref cleanup on detach, including StrictMode's mount replay.
  const mount = useCallback((group: THREE.Group | null) => {
    if (!group) return;
    const gem = acquireGem("emerald");
    setAssets(gem);
    return gem.release;
  }, []);

  return (
    <group ref={mount}>
      {assets && (
        <>
          <mesh geometry={assets.geometry}>
            <MeshRefractionMaterial envMap={assets.env} color={color} ior={2.0} bounces={3} fresnel={0.9} aberrationStrength={0} toneMapped={false} />
          </mesh>
          <lineSegments geometry={assets.edges} scale={1.003}>
            <lineBasicMaterial color="#c8fdee" transparent opacity={0.35} depthWrite={false} toneMapped={false} />
          </lineSegments>
        </>
      )}
    </group>
  );
}

/** A soft radial glow texture for light pools and halos. `rgb` as "r,g,b"; fades to the same colour at zero alpha (no grey fringe). */
export function glowTexture(rgb: string, alpha: number): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, `rgba(${rgb},${alpha})`);
  r.addColorStop(0.5, `rgba(${rgb},${alpha * 0.35})`);
  r.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
