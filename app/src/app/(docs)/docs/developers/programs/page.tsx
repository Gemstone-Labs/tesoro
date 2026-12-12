import type { Metadata } from "next";
import { DocPage, H2 } from "@/components/docs/prose";
import { PROGRAMS } from "@/components/docs/StartCards";

export const metadata: Metadata = { title: "Programs and addresses", alternates: { canonical: "/docs/developers/programs" } };

export default function Page() {
  return (
    <DocPage href="/docs/developers/programs">
      <H2 id="programs">Solana programs</H2>
      <p>The game programs settle through tesoro_core. The explorer links below use Solana devnet. Test funds have no real value.</p>
      <ul>{PROGRAMS.map(([name, id]) => <li key={name}><a href={`https://explorer.solana.com/address/${id}?cluster=devnet`}>{name}</a> <code>{id}</code></li>)}</ul>
    </DocPage>
  );
}
