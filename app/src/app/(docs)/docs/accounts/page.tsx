import { UserRound, Wallet } from "lucide-react";
import { Pipeline } from "@/components/docs/visual";
import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";

export const metadata: Metadata = { title: "Accounts and sign-in", alternates: { canonical: "/docs/accounts" } };

export default function Page() {
  return (
    <DocPage href="/docs/accounts" hero={<Pipeline label="Sign in then Check your address" items={[
      { icon: UserRound, title: "Sign in", body: "Use the same method each time.", tone: "sapphire" },
      { icon: Wallet, title: "Check your address", body: "Open Wallet before sending funds.", tone: "violet" },
    ]} />}>
      <H2 id="sign-in">Sign in</H2>
      <p>Use the same sign-in method each time. Your Account has a Solana wallet. Open Wallet to check your address before sending funds. Only use test funds in test mode.</p>
      <H2 id="public-page">Your public profile</H2>
      <p>Other Players can see your name, picture and Match history. Edit your profile to choose a name and avatar or link a wallet to show your .sol name.</p>
      <H2 id="limits">Control your play</H2>
      <p>Set an Entry Limit to cap what you spend on Matches in seven days. A Break or Self-Exclusion stops purchases and play. You can still cash out USDO.</p>
    </DocPage>
  );
}
