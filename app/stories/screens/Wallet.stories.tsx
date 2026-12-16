import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import WalletPage from "@/app/(app)/wallet/page";
import { demoSnapshot, demoWallet } from "@/lib/chain/fixture";
import { withScreen } from "./support/screen";
import { withSigner } from "./support/signer";

const meta = {
  title: "Screens/Wallet",
  component: WalletPage,
  decorators: [withSigner, withScreen],
  parameters: { layout: "fullscreen", shell: "app", nextjs: { navigation: { pathname: "/wallet" } } },
} satisfies Meta<typeof WalletPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const wallet = (over: Parameters<typeof demoWallet>[0]) => (a: string) => ({ ...demoSnapshot(a), wallet: demoWallet(over) });

/** 20 Gemas, 12.50 USDO and 500 TXP in the running Tournament: both actions are on. */
export const WithGemasUsdoAndTxp: Story = {};

/** A new Player: no Account yet, nothing to cash out (the button says why). */
export const NewPlayer: Story = {
  parameters: { data: { snapshot: wallet({ account: null, txp: 0n, usdo: 0n, usdc: 0n }) } },
};

/** Under 1 USDO: Cash out is off with its reason. */
export const UnderOneUsdo: Story = {
  parameters: { data: { snapshot: wallet({ usdo: 400_000n }) } },
};

export const BetweenTournaments: Story = {
  parameters: { data: { snapshot: wallet({ tournament: null, txp: 0n }) } },
};

/** Tournament 7 ended and 8 isn't open yet: the next purchase starts it. */
export const TournamentEnded: Story = {
  parameters: { data: { snapshot: wallet({ tournament: { n: 7n, start: 0, end: 1, sealGraceSecs: 3_600, pool: 0n } }) } },
};

/** No Config on this network yet: setup is pending, both actions are off and no Tournament is promised. */
export const NotSetUp: Story = {
  parameters: { data: { snapshot: wallet({ config: null, tournament: null, account: null, txp: 0n, usdo: 0n, usdc: 0n }) }, screen: { tournament: "not-set-up" } },
};

/** The first read failed: no balances, both actions off, Try again. */
export const LoadFailed: Story = {
  parameters: { data: { snapshotError: "The network didn't answer." }, screen: { tournament: "error" } },
};

export const Loading: Story = {
  parameters: { data: { snapshot: null } },
};

export const SignedOut: Story = { parameters: { auth: "signed-out" } };
