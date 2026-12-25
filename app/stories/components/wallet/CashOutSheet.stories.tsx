import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { CashOutView, type CashOutViewProps } from "@/components/wallet/CashOutSheet";
import { Sheet } from "@/components/ui";
import { demoWallet } from "@/lib/chain/fixture";
import { cashOutPlan, usdoField } from "@/lib/wallet/plan";

const config = demoWallet().config!;
const M = 1_000_000n;

const view = (over: Partial<CashOutViewProps> & { amount?: bigint; usdo?: bigint } = {}): CashOutViewProps => {
  const { usdo = 100n * M, amount = usdo, ...rest } = over;
  return {
    step: "form",
    amountText: usdoField(amount),
    onAmountText: () => {},
    onAll: () => {},
    usdo,
    feeBps: config.cashoutFeeBps,
    plan: cashOutPlan(config, amount, usdo),
    error: null,
    received: 0n,
    canSign: true,
    read: "ok",
    onReload: () => {},
    onSubmit: () => {},
    onRetry: () => {},
    onClose: () => {},
    ...rest,
  };
};

const meta = {
  title: "Components/wallet/CashOutSheet",
  component: CashOutView,
  parameters: { layout: "fullscreen" },
  render: (args) => (
    <Sheet open onClose={() => {}} title="Cash out" className="pw-cash">
      <CashOutView {...args} />
    </Sheet>
  ),
} satisfies Meta<typeof CashOutView>;
export default meta;
type Story = StoryObj<typeof meta>;

/** 100 USDO at the 5% Cash-out Fee: $5.00 fee, $95.00 USDC received. */
export const Form: Story = { args: view() };
export const PartOfIt: Story = { args: view({ usdo: 100n * M, amount: 40n * M }) };
export const UnderOneUsdo: Story = { args: view({ usdo: 100n * M, amount: 500_000n }) };
export const MoreThanYouHave: Story = { args: view({ usdo: 20n * M, amount: 50n * M }) };
export const Working: Story = { args: view({ step: "working" }) };
/** Opened again while the last cash-out has no outcome yet, and after it landed. */
export const LastStillGoing: Story = { args: view({ step: "earlier" }) };
export const LastWentThrough: Story = { args: view({ step: "done", received: 95n * M, earlier: true }) };
export const Done: Story = { args: view({ step: "done", received: 95n * M }) };
export const Failed: Story = { args: view({ step: "error", error: "The fee changed while you were looking. Check the new fee and try again." }) };
/** The Wallet read failed while the sheet was open: no balance, Try again. */
export const WalletUnread: Story = { args: view({ read: "unread" }) };
export const WalletLoading: Story = { args: view({ read: "loading" }) };
