import type { Metadata } from "next";
import { ClaimScreen } from "@/components/tournament/ClaimScreen";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Claim a prize · ${BRAND.name}` };

export default function Claim() {
  return <ClaimScreen />;
}
