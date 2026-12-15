"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AssetPicker, Button, EntryPicker, GamePicker, Sheet } from "@/components/ui";
import { useAccount } from "@/lib/account";
import { BRAND } from "@/lib/brand";
import { fmtEntryUsd } from "@/lib/format";
import { ENTRY_SIZES } from "@/lib/cluster-settings";
import { PRIVATE_WIN_LINE } from "@/lib/tournament/win";
import { freeHref } from "@/lib/friends/free";
import { useFriends } from "@/lib/friends/FriendsProvider";
import { gameQuery } from "@/lib/game-params";
import { GAME_LIST } from "@/lib/games";
import type { EntrySize, GameId } from "@/lib/mock";

/**
 * Game and entry for a Challenge to one Player, then the New Challenge page with them in the other seat.
 * A Friend sees it on their Friends page; anyone else only through the link. A Friend can also get a Free Challenge
 * (Block Burst only): no entry, sent straight to their Friends page.
 */
export function ChallengeSheet({ open, onClose, player, name }: { open: boolean; onClose: () => void; player: string; name: string }) {
  const { auth } = useAccount();
  const friends = useFriends();
  const friend = friends.relation(player) === "friend";
  const router = useRouter();
  // One id per send, kept across a retry, so a repeated tap opens one Free Challenge.
  const freeId = useRef<string | null>(null);
  const [sending, setSending] = useState(false);
  const [freeError, setFreeError] = useState("");
  const sendFree = async () => {
    const id = (freeId.current ??= crypto.randomUUID());
    setSending(true);
    setFreeError("");
    try {
      await friends.act("free-invite", { id, to: player });
      freeId.current = null;
      onClose();
      router.push(freeHref(id));
    } catch (e) {
      setFreeError(e instanceof Error ? e.message : "That didn’t go through. Try again.");
    } finally {
      setSending(false);
    }
  };
  const [game, setGame] = useState<GameId>("block-puzzle");
  const [entry, setEntry] = useState<EntrySize>(ENTRY_SIZES[1]);
  const [asset, setAsset] = useState<0 | 1 | 2>(0);
  return (
    <Sheet open={open} onClose={onClose} title={`Challenge ${name}`}>
      <div className="stack-lg">
        <GamePicker games={GAME_LIST} value={game} onChange={setGame} name="cs-game" />
        {game === "trading-duel" && <AssetPicker value={asset} onChange={setAsset} name="cs-asset" />}
        {friend && game === "block-puzzle" && (
          <div className="stack">
            <Button block disabled={sending} onClick={() => void sendFree()}>
              {sending ? "Sending…" : "Send free Challenge"}
            </Button>
            <p className="meta">Free: no Gemas, no TXP, no prize chances. Only {name} can accept, and your 90 seconds start together.</p>
            {freeError && <p className="status err" role="alert">{freeError}</p>}
          </div>
        )}
        <EntryPicker value={entry} onChange={setEntry} name="cs-entry" />
        <p className="meta">
          {friend
            ? `${name} sees your Challenge on their Friends page. You also get a link to send, and whoever accepts it first joins. `
            : `${BRAND.name} cannot tell this Player about your Challenge. You get a link to send them yourself, and whoever accepts it first joins. `}
          Your entry is taken when you open it; if nobody joins, it is refunded.
        </p>
        <p className="meta"><b>{PRIVATE_WIN_LINE}.</b></p>
        <Button
          variant="money"
          block
          onClick={() => auth.gate("Challenge a Player", () => router.push(`/play/challenge?${gameQuery(game, asset)}entry=${entry}&opponent=${player}`))}
        >
          Continue · {fmtEntryUsd(entry)}
        </Button>
      </div>
    </Sheet>
  );
}
