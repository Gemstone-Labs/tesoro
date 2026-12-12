import type { Metadata } from "next";
import { TournamentPage } from "@/components/tournament/TournamentPage";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Tournament · ${BRAND.name}` };

export default function Tournament() {
  return <TournamentPage />;
}
