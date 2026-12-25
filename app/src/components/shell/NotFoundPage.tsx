"use client";

import "@/components/ui/ui.css";
import "@/components/ui/page.css";
import "@/components/shell/shell.css";
import "@/components/lobby/lobby.css";
import { AccountProvider } from "@/lib/auth/AccountProvider";
import { ChainDataProvider } from "@/lib/chain/ChainDataProvider";
import { AppShell } from "./AppShell";
import { PageNotFound } from "./PageNotFound";

/** An address with no page, inside the app shell. */
export function NotFoundPage() {
  return (
    <AccountProvider>
      <ChainDataProvider>
        <AppShell>
          <PageNotFound />
        </AppShell>
      </ChainDataProvider>
    </AccountProvider>
  );
}
