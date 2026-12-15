import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PlayerSummary } from "@/lib/chain/player-account";
import { AccountHero } from "./AccountHero";

vi.mock("@/components/account/Player", () => ({ PlayerAvatar: () => <i />, PlayerName: () => <b />, VerifiedMark: () => null }));
vi.mock("@/components/friends/AddFriendButton", () => ({ AddFriendButton: () => null }));
vi.mock("@/components/friends/FriendLinkButton", () => ({ FriendLinkButton: () => null }));
vi.mock("./AccountFacts", () => ({ AccountFacts: () => null }));
vi.mock("next/image", () => ({ default: () => <span /> }));

const KEY = "11111111111111111111111111111111";
const hero = (own: boolean) =>
  renderToStaticMarkup(<AccountHero address={KEY} own={own} visitor={!own} s={{ latest: null } as PlayerSummary} games={[]} now={0} otherNames={[]} onChallenge={() => {}} />);

describe("Account hero", () => {
  it.each([true, false])("links to the Passport (own Account: %s)", (own) => {
    expect(hero(own)).toContain(`href="/passport/${KEY}"`);
  });
});
