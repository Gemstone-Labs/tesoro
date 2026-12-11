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
    back: null,
    onSubmit: () => {},
    onRetry: () => {},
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
export const Done: Story = { args: view({ step: "done", bought: 10n }) };
export const DoneBackToTheGame: Story = { args: view({ step: "done", bought: 5n, back: { href: "/play/block-puzzle", label: "Play Block Burst" } }) };
export const Failed: Story = { args: view({ step: "error", error: "The fee changed while you were looking. Check the new fee and try again." }) };
