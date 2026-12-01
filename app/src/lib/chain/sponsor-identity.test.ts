import { describe, expect, it, vi } from "vitest";
import { freshIdentity } from "./sponsor-identity";

const identityUntil = (ms: number) =>
  [Buffer.from('{"alg":"ES256"}').toString("base64url"), Buffer.from(JSON.stringify({ exp: Math.floor(ms / 1000) })).toString("base64url"), "sig"].join(".");

describe("the identity a sponsored entry shows", () => {
  it("is the one Privy already holds while it has more than 30 s left, however long the entry takes", async () => {
    const now = Date.now();
    const held = identityUntil(now + 3_600_000);
    const refresh = vi.fn(async () => "refreshed");
    const read = freshIdentity(() => held, refresh);
    expect(await read()).toBe(held);
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
    try {
      expect(await read()).toBe(held);
    } finally {
      clock.mockRestore();
    }
    expect(refresh).not.toHaveBeenCalled();
  });

  it("is asked of Privy when none is held, it is near expiry or unreadable, and steps waiting together share one lookup", async () => {
    for (const held of [null, identityUntil(Date.now() + 20_000), "not-a-jwt"]) {
      const fresh = identityUntil(Date.now() + 3_600_000);
      const refresh = vi.fn(async () => fresh);
      const read = freshIdentity(() => held, refresh);
      expect(await Promise.all([read(), read()])).toEqual([fresh, fresh]);
      expect(refresh).toHaveBeenCalledTimes(1);
    }
  });
});
