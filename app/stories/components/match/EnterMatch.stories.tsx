import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { EnterMatch } from "@/components/match/EnterMatch";
import { demoSnapshot } from "@/lib/chain/fixture";
import type { GameId } from "@/lib/mock";

type Props = { kind: "queue" | "challenge-new"; entry: number; game?: GameId; asset?: 0 | 1 | 2 };
const Enter = (p: Props) => <EnterMatch {...p} />;

const meta = {
  title: "Components/match/EnterMatch",
  component: Enter,
  args: { kind: "queue", entry: 5, game: "block-puzzle" },
  argTypes: { kind: { control: "inline-radio", options: ["queue", "challenge-new"] }, game: { control: "inline-radio", options: ["block-puzzle", "holdem", "trading-duel"] } },
  parameters: { layout: "fullscreen", shell: "app", nextjs: { navigation: { pathname: "/play/queue" } } },
  decorators: [(Story) => <div style={{ maxWidth: 820, margin: "0 auto" }}><Story /></div>],
} satisfies Meta<typeof Enter>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The page Play now opens: a public $5 Match, whose win earns 500 TXP. With no wallet to sign, it waits at the first step. */
export const Queue: Story = {};
export const TradingDuel: Story = { args: { kind: "queue", entry: 5, game: "trading-duel", asset: 1 } };
/** A Block Burst Challenge is private: the winner takes both entries, no TXP. */
export const NewChallenge: Story = { args: { kind: "challenge-new", entry: 5, game: "block-puzzle" } };
export const HoldemChallenge: Story = { args: { kind: "challenge-new", entry: 10, game: "holdem" } };
export const SignedOut: Story = { parameters: { auth: "signed-out" } };
export const NotEnoughGemas: Story = {
  args: { entry: 10 },
  parameters: { data: { snapshot: (a: string) => ({ ...demoSnapshot(a), holdings: [], positions: [], ownTotal: 0n, wonTotal: 0n }) } },
};
