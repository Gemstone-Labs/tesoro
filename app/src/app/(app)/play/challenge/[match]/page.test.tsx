import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/match/EnterMatch", () => ({ EnterMatch: () => null }));
vi.mock("@/components/match/FreeChallenge", () => ({ FreeChallenge: () => null }));

import JoinChallengePage from "./page";

const open = async (match: string, search: Record<string, string> = {}) =>
  (await JoinChallengePage({ params: Promise.resolve({ match }), searchParams: Promise.resolve(search) } as never)).props;

describe("Challenge link page", () => {
  it("passes a `<opener>-<n>` Match key through to the join", async () => {
    // The link MatchView shares for a Challenge; the page once kept only all-digit ids and joined Match "0" instead.
    const key = "3CypGMXD3iWa4DX9RTnuGH967GBSeL46NaM3CFU9NhJU-3";
    expect(await open(key)).toMatchObject({ kind: "challenge-join", id: key });
  });

  it("ignores an old link's Backing key: a paid entry is the Player's own Gemas", async () => {
    expect(await open("x-1", { backing: "6qPLGMP5pY9KXQ8PVr8V8cjiWNdy3tzfKnf85e5wQmoZ" })).not.toHaveProperty("backing");
  });

  it("opens a free- link as a Free Challenge, never as a paid join", async () => {
    const id = "23456789-3210-4321-abcd-123456789abc";
    expect(await open(`free-${id}`)).toEqual({ id });
  });
});
