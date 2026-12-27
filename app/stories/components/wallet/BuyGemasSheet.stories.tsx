import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { BuyGemasView, type BuyViewProps } from "@/components/wallet/BuyGemasSheet";
import { Sheet } from "@/components/ui";
import { demoWallet } from "@/lib/chain/fixture";
import { buyPlan } from "@/lib/wallet/plan";

const config = demoWallet().config!;
const M = 1_000_000n;

const view = (over: Partial<BuyViewProps> & { gemas?: bigint; usdc?: bigint; usdo?: bigint } = {}): BuyViewProps => {
  const { gemas = 10n, usdc = 40n * M, usdo = 0n, ...rest } = over;
  const payWith = rest.payWith ?? "usdc";
  return {
    step: "form",
    gemasText: String(gemas),
    onGemasText: () => {},
    payWith,
    onPayWith: () => {},
    hasUsdo: usdo > 0n,
    plan: buyPlan(config, { usdc, usdo }, { gemas, payWith }),
    error: null,
    bought: 0n,
    canSign: true,
    buying: { kind: "open", n: 7n, end: 1_800_000_000 },
    back: null,
    onSubmit: () => {},
    onRetry: () => {},
    onReload: () => {},
    onClose: () => {},
    ...rest,
  };
};

const meta = {
  title: "Components/wallet/BuyGemasSheet",
  component: BuyGemasView,
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <Sheet open onClose={() => {}} title="Buy Gemas" className="pw-buy">
      <BuyGemasView {...args} />
    </Sheet>
  ),
} satisfies Meta<typeof BuyGemasView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 10 Gemas at the 15% Purchase Fee: $1.50 fee, $8.50 into the Pool. */
export const Form: Story = { args: view() };
export const PayWithUsdo: Story = { args: view({ usdo: 25n * M, payWith: "usdo" }) };
export const NotEnoughUsdc: Story = { args: view({ usdc: 4n * M }) };
export const NoAmount: Story = { args: view({ gemas: 0n }) };
export const Working: Story = { args: view({ step: "working" }) };
/** Opened again while the last purchase has no outcome yet, and after it landed. */
export const LastStillGoing: Story = { args: view({ step: "earlier" }) };
export const LastWentThrough: Story = { args: view({ step: "done", bought: 20n, earlier: true }) };
export const Done: Story = { args: view({ step: "done", bought: 10n }) };
export const DoneBackToTheGame: Story = { args: view({ step: "done", bought: 5n, back: { href: "/play/block-puzzle", label: "Play Block Burst" } }) };
export const Failed: Story = { args: view({ step: "error", error: "The fee changed while you were looking. Check the new fee and try again." }) };
/** Set up with no Tournament running: the purchase opens one. */
export const StartsATournament: Story = { args: view({ buying: { kind: "opens-next", ended: 7n, opens: [8n] } }) };
/** No Config on this network yet: setup is pending and the button is off. */
export const NotSetUp: Story = { args: { ...view(), plan: buyPlan(null, { usdc: 40n * M, usdo: 0n }, { gemas: 10n, payWith: "usdc" }), buying: { kind: "not-set-up" } } };
export const WalletLoading: Story = { args: { ...view(), plan: buyPlan(null, { usdc: 0n, usdo: 0n }, { gemas: 10n, payWith: "usdc" }), buying: { kind: "loading" } } };
export const WalletUnread: Story = { args: { ...view(), plan: buyPlan(null, { usdc: 0n, usdo: 0n }, { gemas: 10n, payWith: "usdc" }), buying: { kind: "unread" } } };
/** Tournaments 8 and 9 passed unsold: this purchase opens 8, 9 and 10 and buys into 10. */
export const OpensThreeTournaments: Story = { args: view({ buying: { kind: "opens-next", ended: 7n, opens: [8n, 9n, 10n] } }) };
/** More Tournaments are due than one purchase opens: off until the keeper opens them. */
export const BehindOnTournaments: Story = { args: view({ buying: { kind: "behind", missed: 4 } }) };
/** Buying is stopped on the server (`TESORO_PURCHASES_CLOSED=1`): seen on opening, and after a press it stopped. */
export const BuyingPaused: Story = { args: view({ buying: { kind: "paused" } }) };
export const StoppedAfterPress: Story = { args: view({ buying: { kind: "paused" }, stopped: true }) };
/** The answer moved between showing and pressing Buy: shown again, not sent. */
export const ChangedWhileOpen: Story = { args: view({ buying: { kind: "opens-next", ended: 7n, opens: [8n] }, changed: true }) };
