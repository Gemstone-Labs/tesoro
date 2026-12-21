"use client";

import Image from "next/image";
import { useState } from "react";
import { Check, Copy, Pencil, Swords } from "lucide-react";
import { PlayerAvatar, PlayerName, VerifiedMark } from "@/components/account/Player";
import { Button } from "@/components/ui";
import { AddFriendButton } from "@/components/friends/AddFriendButton";
import { FriendLinkButton } from "@/components/friends/FriendLinkButton";
import { art } from "@/lib/art";
import { ago } from "@/lib/catalogue";
import type { PlayerSummary } from "@/lib/chain/player-account";
import type { NameSuffix } from "@/lib/identity/display";
import { setEditProfileOpen } from "@/lib/identity/edit-profile";

interface Props {
  address: string;
  own: boolean;
  visitor: boolean;
  s: PlayerSummary;
  now: number;
  /** Registry names the title does not already show. */
  otherNames: { suffix: NameSuffix; name: string }[];
  onChallenge: () => void;
}

/**
 * Who this Player is, as one tall card: the cave banner behind the avatar, name and key, the wins
 * as the big figure, then the buttons: Edit profile and Friend link
 * on your own Account, Challenge and Add friend on anyone else's.
 */
export function AccountHero({ address, own, visitor, s, now, otherNames, onChallenge }: Props) {
  const [copied, setCopied] = useState(false);
  const copyKey = () => {
    void navigator.clipboard?.writeText(address).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <header className="cut cut-frame pa-hero">
      <div className="pa-top">
        <Image className="pa-banner-img" src={art.profileBanner} alt="" fill sizes="(max-width: 1144px) 100vw, 1080px" priority />
        {s.latest !== null && (
          <span className={`pa-seen${now - s.latest < 60 * 60 * 1000 ? " fresh" : ""}`}>
            <i aria-hidden="true" />
            Played {ago(s.latest, now)}
          </span>
        )}
        <div className="pa-id">
          <span className="cut cut-btn avatar pa-avatar">
            <PlayerAvatar account={address} size={140} />
          </span>
          <div className="pa-who">
            <h1 className="page-title">
              <PlayerName account={address} />
            </h1>
            <div className="pa-sub">
              {otherNames.map((n) => (
                <span key={n.suffix} className="pn pa-name">
                  <span className="pn-label">{n.name}</span>
                  <VerifiedMark suffix={n.suffix} />
                </span>
              ))}
              <button type="button" className="cut cut-chip pa-key" title={address} onClick={copyKey}>
                <span className="mono">
                  {address.slice(0, 6)}…{address.slice(-4)}
                </span>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                <span className="sr-only">Copy Account key {address}</span>
              </button>
              <span className="sr-only" role="status">
                {copied ? "Account key copied" : ""}
              </span>
            </div>
          </div>
        </div>
      </div>

      {s.record.matches > 0 && (
        <p className="pa-wins">
          <b>{s.record.wins}</b>
          <span>
            <b>{s.record.wins === 1 ? "win" : "wins"}</b>
            <span className="meta">
              of {s.record.matches.toLocaleString("en-US")} {s.record.matches === 1 ? "Match" : "Matches"} · {Math.round((s.record.wins / s.record.matches) * 100)}%
            </span>
          </span>
        </p>
      )}

      <div className="pa-actions">
        {own ? (
          <>
            <Button onClick={() => setEditProfileOpen(true)} icon={<Pencil aria-hidden="true" />}>
              Edit profile
            </Button>
            <FriendLinkButton />
          </>
        ) : (
          <>
            {visitor && (
              <Button variant="light" onClick={onChallenge} icon={<Swords aria-hidden="true" />}>
                Challenge
              </Button>
            )}
            {visitor && <AddFriendButton account={address} />}
          </>
        )}
      </div>
    </header>
  );
}
