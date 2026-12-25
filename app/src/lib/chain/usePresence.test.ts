import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/account", () => ({ useAccount: () => ({ auth: {} }) }));
vi.mock("@/lib/seat/useMatchSigner", () => ({ useMatchSigner: () => ({ signer: null }) }));

import { CORE_WINDOW_SECS, TABLE_WAIT_SECS } from "./match-status";
import { presenceMs } from "./usePresence";

describe("how long the opener's page says it is here", () => {
  const joinedAt = 1_800_000_000;
  const joined = { status: "active" as const, seat: 0 as const, deadline: joinedAt + CORE_WINDOW_SECS };
  it("for good while the Match is open, and for the opener alone", () => {
    expect(presenceMs({ status: "open", seat: 0, deadline: 0 }, joinedAt * 1000)).toBe(Infinity);
    expect(presenceMs({ status: "open", seat: 1, deadline: 0 }, joinedAt * 1000)).toBe(0);
    expect(presenceMs({ status: "open", seat: null, deadline: 0 }, joinedAt * 1000)).toBe(0);
    expect(presenceMs(null, 0)).toBe(0);
  });
  it("after the join, until the Match has a table or its entries go back", () => {
    expect(presenceMs(joined, joinedAt * 1000)).toBe(TABLE_WAIT_SECS * 1000);
    expect(presenceMs(joined, (joinedAt + TABLE_WAIT_SECS + 1) * 1000)).toBe(0);
    // an Assignment pushes the deadline a day out
    expect(presenceMs({ ...joined, deadline: joinedAt + 86_400 }, joinedAt * 1000)).toBe(0);
    expect(presenceMs({ ...joined, status: "settled" }, joinedAt * 1000)).toBe(0);
  });
});
