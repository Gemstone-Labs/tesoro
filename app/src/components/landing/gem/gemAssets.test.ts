import { BufferGeometry, EdgesGeometry, Texture } from "three";
import { expect, it, vi } from "vitest";
import { createGemAssetCache } from "./gemAssets";

function tracked<T extends BufferGeometry | Texture>(asset: T) {
  asset.dispose = vi.fn(asset.dispose.bind(asset));
  return asset;
}

function setup() {
  const cut = vi.fn(() => ({
    geometry: tracked(new BufferGeometry()),
    edges: tracked(new EdgesGeometry()),
  }));
  const environment = vi.fn(() => tracked(new Texture()));
  return { acquire: createGemAssetCache(cut, environment), cut, environment };
}

it("shares one cut and environment until the last gem leaves, then rebuilds on remount", () => {
  const { acquire, cut, environment } = setup();
  const hero = acquire("emerald");
  const orbit = Array.from({ length: 3 }, () => acquire("emerald"));
  expect(cut).toHaveBeenCalledTimes(1);
  expect(environment).toHaveBeenCalledTimes(1);
  for (const gem of orbit) {
    expect(gem.geometry).toBe(hero.geometry);
    expect(gem.edges).toBe(hero.edges);
    expect(gem.env).toBe(hero.env);
    gem.release();
  }
  const assets = [hero.geometry, hero.edges, hero.env];
  for (const asset of assets) expect(asset.dispose).not.toHaveBeenCalled();
  hero.release();
  for (const asset of assets) expect(asset.dispose).toHaveBeenCalledTimes(1);

  const next = acquire("emerald");
  expect(cut).toHaveBeenCalledTimes(2);
  expect(environment).toHaveBeenCalledTimes(2);
  for (const asset of [next.geometry, next.edges, next.env]) expect(asset.dispose).not.toHaveBeenCalled();
  next.release();
});

it("releases each tone independently while sharing the cut across tones", () => {
  const { acquire, environment } = setup();
  const emerald = acquire("emerald");
  const neutral = acquire("neutral");
  expect(environment).toHaveBeenCalledWith("neutral");
  expect(neutral.env).not.toBe(emerald.env);
  expect(neutral.geometry).toBe(emerald.geometry);
  expect(neutral.edges).toBe(emerald.edges);
  emerald.release();
  expect(emerald.env.dispose).toHaveBeenCalledTimes(1);
  expect(neutral.env.dispose).not.toHaveBeenCalled();
  expect(neutral.geometry.dispose).not.toHaveBeenCalled();
  expect(neutral.edges.dispose).not.toHaveBeenCalled();
  neutral.release();
  for (const asset of [neutral.geometry, neutral.edges, neutral.env]) expect(asset.dispose).toHaveBeenCalledTimes(1);
});
