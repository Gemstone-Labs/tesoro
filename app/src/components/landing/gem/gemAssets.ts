import type { BufferGeometry, EdgesGeometry, Texture } from "three";
import type { EnvironmentTone } from "./envTexture";

type Cut = { geometry: BufferGeometry; edges: EdgesGeometry };

export function createGemAssetCache(buildCut: () => Cut, environment: (tone: EnvironmentTone) => Texture) {
  let cut: Cut | undefined;
  const textures = new Map<EnvironmentTone, { env: Texture; refs: number }>();

  return function acquire(tone: EnvironmentTone) {
    cut ??= buildCut();
    const shared = cut;
    const texture = textures.get(tone) ?? { env: environment(tone), refs: 0 };
    textures.set(tone, texture);
    texture.refs++;
    return {
      ...shared,
      env: texture.env,
      release() {
        if (--texture.refs > 0) return;
        textures.delete(tone);
        texture.env.dispose();
        if (textures.size === 0) {
          shared.edges.dispose();
          shared.geometry.dispose();
          cut = undefined;
        }
      },
    };
  };
}
