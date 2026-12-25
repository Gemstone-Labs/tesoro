import { MatchRoute } from "@/components/match/MatchRoute";
import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Match · ${BRAND.name}` };

export default async function MatchPage({ params }: PageProps<"/play/match/[id]">) {
  const { id } = await params;
  return <MatchRoute matchId={id} />;
}
