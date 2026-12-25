import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BRAND } from "@/lib/brand";
import { GAME_LIST, isGameId } from "@/lib/games";
import { GAME_NAMES } from "@/lib/mock/data";
import { GamePage } from "./GamePage";

export async function generateMetadata({ params }: PageProps<"/play/[game]">): Promise<Metadata> {
  const { game } = await params;
  return isGameId(game) ? { title: `${GAME_NAMES[game]} · ${BRAND.name}` } : {};
}

/** A Game's detail page: hero with entry picker, your recent Matches, top scores, how to play. */
export default async function GameRoute({ params }: PageProps<"/play/[game]">) {
  const { game } = await params;
  if (!isGameId(game)) notFound();
  return <GamePage game={game} />;
}

export function generateStaticParams() {
  return GAME_LIST.map((game) => ({ game }));
}
