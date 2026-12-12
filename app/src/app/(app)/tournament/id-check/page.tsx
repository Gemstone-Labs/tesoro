import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TestIdCheck } from "@/components/tournament/ClaimScreen";
import { BRAND } from "@/lib/brand";

export const metadata: Metadata = { title: `Test ID check · ${BRAND.name}`, robots: { index: false } };

/** The test double's ID check: only when the server runs the test provider. */
export default async function IdCheck({ searchParams }: { searchParams: Promise<{ session?: string; return?: string }> }) {
  if (process.env.KYC_PROVIDER !== "test") notFound();
  const { session, return: back } = await searchParams;
  return <TestIdCheck session={session ?? null} back={back ?? null} />;
}
