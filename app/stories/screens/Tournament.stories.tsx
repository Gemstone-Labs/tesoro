import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, userEvent, within } from "storybook/test";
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

/** Tournament 7 running: the prizes, your 500 TXP and estimated chances, and what you won in Tournament 6. */
export const Running: Story = { parameters: { screen: { tournament: "live" } } };

export const RunningPhone: Story = {
  globals: { viewport: { value: "phone390", isRotated: false } },
  parameters: { screen: { tournament: "live" } },
};

/** Every winner of Tournament 6, with your own row opened onto its prizes. */
export const WinnersOpen: Story = {
  parameters: { screen: { tournament: "live" } },
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: /^All winners/ }));
    await userEvent.click(await within(canvasElement.ownerDocument.body).findByText("You"));
  },
};

/** Watch the draw, from the winners: the sheet gives way to the full-screen replay. */
export const WatchTheDraw: Story = {
  parameters: { screen: { tournament: "live" } },
  play: async ({ canvasElement }) => {
    const body = within(canvasElement.ownerDocument.body);
    await userEvent.click(await within(canvasElement).findByRole("button", { name: /^All winners/ }));
    await userEvent.click(await body.findByRole("button", { name: "Watch the draw" }));
    // The sheet's close event arrives after the click: the replay must outlive it.
    await new Promise((r) => setTimeout(r, 400));
    await expect(body.getByRole("dialog", { name: "The draw of Tournament 6" })).toBeVisible();
  },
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

/** Nobody has won TXP yet, but the last Tournament rolled money over: what waits in the Pool, and what starts the prizes. */
export const WaitingInThePool: Story = { parameters: { screen: { tournament: "waiting" }, auth: "signed-out" } };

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
