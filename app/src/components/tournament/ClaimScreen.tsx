"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { plainError } from "@/lib/errors";
import { useAccount } from "@/lib/account";
import { accountKeyOf } from "@/lib/chain/account-key";
import { claimBigPrize, idCheckStatus, startIdCheck, type IdCheckStatus } from "@/lib/tournament/claim-client";
import { ID_CHECK } from "@/lib/tournament/id-check";
import { useTournament } from "@/lib/tournament/useTournament";
import type { PastPrize, PastTournament } from "@/lib/tournament/view";
import { txLink } from "@/lib/tournament/links";
import { prizeName, usd, when } from "@/lib/tournament/words";
import "./tournament.css";
import { fetchInTime } from "@/lib/time-limit";

const POLL_MS = 5_000;

/** The big-prize claim: an ID check with the provider, then one transaction the ID-check key co-signs and the wallet signs. */
export function ClaimScreen({ idCheck = ID_CHECK }: { idCheck?: boolean } = {}) {
  const { auth, snapshot, refresh } = useAccount();
  const wallet = auth.addresses.solana ?? null;
  const me = snapshot?.accountKey.toBase58() ?? (wallet ? accountKeyOf(wallet) : null);
  const { data, retry } = useTournament();
  const [status, setStatus] = useState<IdCheckStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState<Record<string, string | null>>({});

  const readStatus = useCallback(async () => {
    if (!wallet || !idCheck) return;
    setStatus(await idCheckStatus(wallet).catch(() => "none" as const));
  }, [wallet, idCheck]);

  useEffect(() => {
    const first = setTimeout(() => void readStatus(), 0);
    return () => clearTimeout(first);
  }, [readStatus]);
  useEffect(() => {
    if (status !== "pending") return;
    const t = setInterval(() => void readStatus(), POLL_MS);
    return () => clearInterval(t);
  }, [status, readStatus]);

  if (auth.status !== "signed-in") {
    return (
      <div className="tn-claim-page">
        <h1 className="page-title">Claim a prize</h1>
        <div className="cut cut-card tn-claim-card">
          <p>Sign in with the wallet that won to claim its prize.</p>
          <Button block onClick={() => auth.openSignIn()}>Sign in</Button>
        </div>
      </div>
    );
  }

  const mine: { t: PastTournament; p: PastPrize }[] = data && me ? data.past.flatMap((t) => t.prizes.filter((p) => p.account === me && p.kind !== "small" && (p.state === "to-claim" || `${t.n}:${p.arg}` in paid)).map((p) => ({ t, p }))) : [];

  const startCheck = async () => {
    if (!auth.signer) return;
    setError(null);
    setBusy("check");
    try {
      await startIdCheck(auth.signer, auth.getAccessToken);
    } catch (e) {
      setError(plainError(e));
      setBusy(null);
    }
  };

  const claim = async (t: PastTournament, p: PastPrize) => {
    if (!auth.signer) return;
    const key = `${t.n}:${p.arg}`;
    setError(null);
    setBusy(key);
    try {
      const sig = await claimBigPrize(auth.signer, auth.getAccessToken, BigInt(t.n), p.arg);
      setPaid((x) => ({ ...x, [key]: sig }));
      void refresh();
      retry();
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "not-verified") setStatus("none");
      setError(plainError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="tn-claim-page">
      <h1 className="page-title">Claim a prize</h1>
      {!data ? (
        <p className="meta" role="status">Loading your prizes…</p>
      ) : mine.length === 0 ? (
        <div className="cut cut-card tn-claim-card">
          <p>This wallet has no grand or big prize waiting to be claimed.</p>
          <Button href="/tournament">See the Tournament</Button>
        </div>
      ) : (
        <>
          {idCheck && <div className="cut cut-card tn-claim-card">
            <ol>
              <li className={status === "verified" ? "done" : undefined}>Prove who you are with a quick ID check. It’s needed once, only for the grand and big prizes.</li>
              <li>Claim: your wallet signs one transaction and the USDO lands in it. One person can claim one big prize per Tournament.</li>
            </ol>
            {status === "verified" ? (
              <p className="meta">Your ID check passed.</p>
            ) : status === "pending" || status === null ? (
              <p className="meta" role="status">Waiting for the ID check result…</p>
            ) : (
              <>
                {status === "rejected" && <p role="alert">The ID check didn’t pass. You can try again.</p>}
                <Button variant="money" onClick={startCheck} disabled={!auth.signer || busy !== null}>{busy === "check" ? "Opening the ID check…" : "Start the ID check"}</Button>
              </>
            )}
          </div>}
          {mine.map(({ t, p }) => {
            const key = `${t.n}:${p.arg}`;
            const sig = paid[key];
            return (
              <div key={key} data-prize={key} className="cut cut-card tn-claim-card">
                <p>
                  <b>{prizeName(p)}, Tournament {t.n}: {usd(p.amount)}</b>
                </p>
                {sig !== undefined ? (
                  <p role="status">
                    Claimed.{sig && <> <a href={txLink(sig)} target="_blank" rel="noreferrer">See the transaction</a>.</>}
                  </p>
                ) : (
                  <>
                    <p className="meta">Claim before {when(t.claimUntil)}. After that it rolls into the next Tournament.</p>
                    <Button variant="money" onClick={() => claim(t, p)} disabled={(idCheck && status !== "verified") || !auth.signer || busy !== null}>{busy === key ? "Claiming…" : `Claim ${usd(p.amount)}`}</Button>
                  </>
                )}
              </div>
            );
          })}
          {error && <p className="meta" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

/** The test double's ID check page (test cluster only): approve or reject the check as a named test person. */
export function TestIdCheck({ session, back }: { session: string | null; back: string | null }) {
  const [person, setPerson] = useState("ana");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finish = async (approve: boolean) => {
    if (!session) return;
    setBusy(true);
    setError(null);
    const res = await fetchInTime("/api/kyc/test-complete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session, approve, person }) }).catch(() => null);
    if (!res?.ok) {
      setError("That didn’t go through. Try again.");
      setBusy(false);
      return;
    }
    const target = back && back.startsWith(`${window.location.origin}/`) ? back : "/tournament/claim";
    window.location.assign(target);
  };
  return (
    <div className="tn-claim-page">
      <h1 className="page-title">Test ID check</h1>
      <div className="cut cut-card tn-claim-card">
        <p>This stands in for the real ID check on the test network. One test person can claim one big prize per Tournament, whatever wallet they use.</p>
        {!session ? (
          <p role="alert">This page needs an ID check session. Start one from the claim screen.</p>
        ) : (
          <>
            <label className="stack">
              <span className="meta">Test person</span>
              <input className="input" value={person} onChange={(e) => setPerson(e.target.value.replace(/[^\w-]/g, "").slice(0, 64))} />
            </label>
            <div className="tn-pager">
              <Button onClick={() => finish(false)} disabled={busy}>Reject</Button>
              <Button variant="money" onClick={() => finish(true)} disabled={busy || !person}>Approve</Button>
            </div>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
