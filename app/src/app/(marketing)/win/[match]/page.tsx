import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui";
import { fmtGemas } from "@/lib/format";
import { practiceHref } from "@/lib/game-params";
import { RAILCAR_SHOWN } from "@/lib/games";
import { appHref } from "@/lib/landing/config";
import "@/components/win/win.css";
import { historyGameName } from "@/lib/chain/history";
import { parseWinKey, winShareText } from "@/lib/win-card";
import { loadWin } from "@/server/win-card";
import { CARD } from "@/server/spot-card";
import { BRAND } from "@/lib/brand";

type Props = { params: Promise<{ match: string }> };

const cardUrl = (id: string) => `/win/${id}/card`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const raw = (await params).match;
  const id = parseWinKey(raw);
  const win = id === null ? null : await loadWin(id);
  if (!win) return {};
  const title = win.ride ? `${win.name} was last off a Railcar ride on ${BRAND.name}` : `${win.name} won a ${historyGameName(win.game)} Match on ${BRAND.name}`;
  const description = `Play casual games now with yield you haven't earned yet. Try ${BRAND.name} in test mode.`;
  const alt = winShareText(win);
  const images = [{ url: cardUrl(win.id), width: CARD.width, height: CARD.height, alt }];
  return {
    title,
    description,
    openGraph: { title, description, siteName: BRAND.name, type: "website", images },
    twitter: { card: "summary_large_image", title, description, images },
    alternates: { canonical: `/win/${win.id}` },
    robots: { index: false },
  };
}

export const revalidate = 60;

/** A shared win: the card, and the way into Tesoro. Only a settled Match with a winner has one. */
export default async function WinPage({ params }: Props) {
  const id = parseWinKey((await params).match);
  const win = id === null ? null : await loadWin(id);
  if (!win) notFound();
  const game = historyGameName(win.game);
  return (
    <main className="win-page">
      <h1>{win.gemas > 0 ? `${win.name} won ${fmtGemas(win.gemas)} Gemas playing ${game}` : win.txp > 0 ? `${win.name} won ${fmtGemas(win.txp)} TXP playing ${game}` : `${win.name} won a ${game} ${win.ride ? "ride" : "Match"}`}</h1>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="win-card" src={cardUrl(win.id)} width={CARD.width} height={CARD.height} alt={winShareText(win)} />
      <p className="win-explain">Gemas are {BRAND.name}&apos;s in-game currency, advanced from staking yield. Practice is free, no account needed.</p>
      <div className="win-actions">
        <Button variant="money" size="lg" href={appHref(`/play/${win.game}`)}>Play {game}</Button>
        {(win.game !== "railcar" || RAILCAR_SHOWN) && <Button size="lg" href={appHref(practiceHref(win.game))}>Practice free</Button>}
        <Button size="lg" href="/welcome">How it works</Button>
      </div>
    </main>
  );
}
