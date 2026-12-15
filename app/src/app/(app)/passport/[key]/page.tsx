import type { Metadata } from "next";
import { PassportView } from "@/components/passport/PassportView";
import { BRAND } from "@/lib/brand";

export async function generateMetadata({ params }: PageProps<"/passport/[key]">): Promise<Metadata> {
  const { key } = await params;
  return { title: `Passport ${key.slice(0, 4)}…${key.slice(-4)} · ${BRAND.name}` };
}

/** A Player's Passport as anyone may see it: completed Matches, results per Game and the first-win achievement. */
export default async function PassportPage({ params }: PageProps<"/passport/[key]">) {
  const { key } = await params;
  return <PassportView address={key} />;
}
