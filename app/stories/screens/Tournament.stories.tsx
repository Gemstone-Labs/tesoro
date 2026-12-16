import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import Tournament from "@/app/(app)/tournament/page";
import Claim from "@/app/(app)/tournament/claim/page";
import { demoSnapshot, demoWallet } from "@/lib/chain/fixture";
import { withScreen } from "./support/screen";

const meta = {
  title: "Screens/Tournament",
  component: Tournament,
  decorators: [withScreen],
  parameters: { layout: "fullscreen", shell: "app", nextjs: { navigation: { pathname: "/tournament" } } },
} satisfies Meta<typeof Tournament>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Tournament 7 running: prizes at the live TXP total, the Pool and what carries, your 500 TXP and estimated chances; Tournament 6 drawn below. */
export const Running: Story = { parameters: { screen: { tournament: "live" } } };

export const RunningPhone: Story = {
  globals: { viewport: { value: "phone390", isRotated: false } },
  parameters: { screen: { tournament: "live" } },
};

export const RunningSignedOut: Story = { parameters: { screen: { tournament: "live" }, auth: "signed-out" } };

/** Ana drew the grand prize of Tournament 6: the claim banner sits on top. */
export const GrandPrizeToClaim: Story = { parameters: { screen: { tournament: "claim" } } };

export const GrandPrizeToClaimPhone: Story = {
  globals: { viewport: { value: "phone390", isRotated: false } },
  parameters: { screen: { tournament: "claim" } },
};

/** Sealed: the review before the draw, counting down to it. */
export const ReviewBeforeTheDraw: Story = { parameters: { screen: { tournament: "review" } } };

/** The first Tournament, with no TXP yet and nothing drawn. */
export const FirstTournament: Story = { parameters: { screen: { tournament: "first" } } };

/** Set up, but nothing bought yet: the first purchase opens Tournament 1. */
export const NoTournamentYet: Story = {
  parameters: {
    screen: { tournament: "none" },
    data: { snapshot: (a: string) => ({ ...demoSnapshot(a), wallet: demoWallet({ tournament: null, txp: 0n }) }) },
  },
};

/** No Config on this network yet: setup is pending and no purchase is promised. */
export const NotSetUp: Story = { parameters: { screen: { tournament: "not-set-up" } } };

export const Loading: Story = { parameters: { screen: { tournament: "loading" } } };

export const LoadFailed: Story = { parameters: { screen: { tournament: "error" } } };

/** The claim screen for Ana's grand prize: the ID check first, then the claim. */
export const ClaimScreen: Story = {
  render: () => <Claim />,
  parameters: { screen: { tournament: "claim" }, nextjs: { navigation: { pathname: "/tournament/claim" } } },
};

export const ClaimScreenPhone: Story = {
  render: () => <Claim />,
  globals: { viewport: { value: "phone390", isRotated: false } },
  parameters: { screen: { tournament: "claim" }, nextjs: { navigation: { pathname: "/tournament/claim" } } },
};
