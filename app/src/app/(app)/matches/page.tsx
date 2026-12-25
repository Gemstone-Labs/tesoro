import { Suspense } from "react";
import { AllMatches } from "./AllMatches";
import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Matches · ${BRAND.name}` };

/** Match history per Account: every finished Match, both games, paginated. */
export default function MatchesPage() {
  return (
    <Suspense>
      <AllMatches />
    </Suspense>
  );
}
