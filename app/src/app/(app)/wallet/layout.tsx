import type { Metadata } from "next";
import { BRAND } from "@/lib/brand";

/** Wallet's page is a client component, so its title sits here. */
export const metadata: Metadata = { title: `Wallet · ${BRAND.name}` };

export default function WalletLayout({ children }: LayoutProps<"/wallet">) {
  return children;
}
