"use client";

import { useState } from "react";
import { HowToPlay } from "@/components/how-to-play";
import { RailcarScreen } from "@/games/railcar/RailcarScreen";
import { useRailcar } from "@/games/railcar/useRailcar";
import { useAccount } from "@/lib/account";
import { practiceHref } from "@/lib/game-params";
import { NO_CAR } from "@/games/railcar/view";

/** Before any car exists (or while the first read runs): an empty car to board. Boarding opens one. */

export function RailcarRoute() {
  const r = useRailcar();
  const { auth } = useAccount();
  const [how, setHow] = useState(false);
  const share = () => {
    const url = window.location.href;
    if (navigator.share) void navigator.share({ title: "Railcar", url }).catch(() => undefined);
    else void navigator.clipboard?.writeText(url).catch(() => undefined);
  };
  return (
    <>
      <RailcarScreen
        view={r.view ?? NO_CAR}
        busy={r.busy}
        error={r.error}
        brake={r.brake}
        watch={r.watch}
        age={r.age}
        actions={{ onBoard: r.signedIn ? () => void r.board() : undefined, boardDisabled: r.readsFailing, onSignIn: () => auth.openSignIn(), onStepOff: () => void r.stepOff(), onJump: () => void r.jump(), onPlayAgain: r.playAgain, onShare: share, onHowTo: () => setHow(true) }}
      />
      <HowToPlay game="railcar" open={how} onClose={() => setHow(false)} end="game-page" practiceHref={practiceHref("railcar")} />
    </>
  );
}
