import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { MatchResult, type MatchResultProps } from "@/components/match/MatchResult";
import { matchResult } from "@/lib/chain/core/result";
import type { GameId } from "@/lib/mock";

const OPPONENT = "6qPLGMP5pY9KXQ8PVr8V8cjiWNdy3tzfKnf85e5wQmoZ";

/**
 * One Match result the way the result page builds it, from the core's result table: a public win burns the entry for TXP
 * (100 per Gema), a private win (a Challenge) takes both entries, a draw or a refund moves nothing.
 */
function props(game: GameId, end: "won" | "lost" | "draw" | "refunded", o: { private?: boolean; entry?: number } = {}): MatchResultProps {
  const entry = o.entry ?? 5;
  const kind = end === "draw" ? { Draw: {} } : end === "refunded" ? { NoShow: {} } : { Win: { winner: end === "won" ? 0 : 1 } };
  const r = matchResult({ kind, private: !!o.private, entry, seat: 0 });
  return {
    game,
    outcome: end,
    delta: r.delta,
    entry,
    role: "player",
    backed: false,
    isPrivate: !!o.private,
    txp: r.txp,
    playAgainHref: `/play/queue?entry=${entry}`,
    opponent: OPPONENT,
    matchId: `story-${game}-${end}-${o.private ? "private" : "public"}`,
    momentKey: `story-${game}-${end}-${o.private ? "private" : "public"}`,
  };
}

const meta = {
  title: "Components/match/MatchResult",
  component: MatchResult,
  parameters: { layout: "fullscreen", shell: "app", nextjs: { navigation: { pathname: "/play/match/1" } } },
  args: props("block-puzzle", "won"),
  argTypes: {
    game: { control: "inline-radio", options: ["block-puzzle", "holdem", "trading-duel"] },
    outcome: { control: "inline-radio", options: ["won", "lost", "draw", "refunded"] },
    split: { control: false },
    children: { control: false },
  },
} satisfies Meta<typeof MatchResult>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A public $5 win: both entries burned, 500 TXP in this Tournament's draw. The win overlay shows once per tab; reload to see it again. */
export const PublicWon: Story = {};
export const PublicWonTenDollars: Story = { args: props("block-puzzle", "won", { entry: 10 }) };
export const PublicLost: Story = { args: props("block-puzzle", "lost") };
/** A private $5 Challenge: the winner takes both entries, no TXP. */
export const PrivateWon: Story = { args: props("block-puzzle", "won", { private: true }) };
export const PrivateLost: Story = { args: props("block-puzzle", "lost", { private: true }) };
export const Draw: Story = { args: props("block-puzzle", "draw") };
export const Refunded: Story = { args: props("block-puzzle", "refunded") };
export const HoldemWon: Story = { args: props("holdem", "won") };
export const TradingDuelWon: Story = { args: props("trading-duel", "won") };
export const NoOpponentKnown: Story = { args: { ...props("block-puzzle", "won"), opponent: null } };
