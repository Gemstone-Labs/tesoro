import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { EnterMatch } from "@/components/match/EnterMatch";
import { PublicKey } from "@solana/web3.js";
import { demoSnapshot } from "@/lib/chain/fixture";
import type { ChainMatch } from "@/lib/chain/read";
import type { GameId } from "@/lib/mock";
import { withSpectated } from "../support/spectated";

type Props = { kind: "queue" | "challenge-new" | "challenge-join"; entry: number; game?: GameId; id?: string };
const Enter = (p: Props) => <EnterMatch {...(p.kind === "challenge-join" ? { kind: p.kind, id: p.id ?? "" } : (p as Props & { kind: "queue" }))} />;

const ANA = "3CypGMXD3iWa4DX9RTnuGH967GBSeL46NaM3CFU9NhJU";
/** Ana's open $5 Challenge, as the Player she sent the link to reads it. */
const anasChallenge = (o: Partial<ChainMatch> = {}): ChainMatch =>
  ({ id: `${ANA}-3`, opener: ANA, n: 3n, game: "block-puzzle", address: PublicKey.default, status: "open", running: null, entry: 5, seat: null, opponent: null, deadline: 0, openedAt: 0, challenge: true, ...o }) as ChainMatch;

const meta = {
  title: "Components/match/EnterMatch",
  component: Enter,
  args: { kind: "queue", entry: 5, game: "block-puzzle" },
  argTypes: { kind: { control: "inline-radio", options: ["queue", "challenge-new"] }, game: { control: "inline-radio", options: ["block-puzzle", "holdem", "trading-duel"] } },
  parameters: { layout: "fullscreen", shell: "app", nextjs: { navigation: { pathname: "/play/queue" } } },
  decorators: [(Story) => <div style={{ maxWidth: 820, margin: "0 auto" }}><Story /></div>, withSpectated],
} satisfies Meta<typeof Enter>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The page Play now opens: a public $5 Match, whose win earns 500 TXP. With no wallet to sign, it waits at the first step. */
export const Queue: Story = {};
export const TradingDuel: Story = { args: { kind: "queue", entry: 5, game: "trading-duel" } };
/** A Block Burst Challenge is private: the winner takes both entries, no TXP. */
export const NewChallenge: Story = { args: { kind: "challenge-new", entry: 5, game: "block-puzzle" } };
export const HoldemChallenge: Story = { args: { kind: "challenge-new", entry: 10, game: "holdem" } };
export const SignedOut: Story = { parameters: { auth: "signed-out" } };
export const NotEnoughGemas: Story = {
  args: { entry: 10 },
  parameters: { data: { snapshot: (a: string) => ({ ...demoSnapshot(a), holdings: [], positions: [], ownTotal: 0n, wonTotal: 0n }) } },
};
/** A Challenge link: it shows the entry and who sent it, and spends nothing until Accept Challenge. */
export const ChallengeLink: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { spectated: anasChallenge() } };
/** A Challenge someone else already joined. */
export const ChallengeLinkTaken: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { spectated: anasChallenge({ status: "active", opponent: ANA }) } };
/** The same link signed out: who sent it, the Game, the entry and what the winner takes, before any sign-in. */
export const ChallengeLinkSignedOut: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { auth: "signed-out", spectated: anasChallenge() } };
/** A link to no Challenge at all, and to one that is over: said plainly, with no sign-in. */
export const ChallengeLinkMissingSignedOut: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { auth: "signed-out", spectated: null } };
export const ChallengeLinkEndedSignedOut: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { auth: "signed-out", spectated: anasChallenge({ status: "refunded" }) } };
export const ChallengeLinkTakenSignedOut: Story = { args: { kind: "challenge-join", id: `${ANA}-3` }, parameters: { auth: "signed-out", spectated: anasChallenge({ status: "active", opponent: ANA }) } };
