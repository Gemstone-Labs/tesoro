import { act, type Ctx } from "./act.ts";
import { refundMatchIx } from "./core-ix.ts";
import { matchAddress, matchRefOf } from "./kit.ts";
import { sendIxs } from "./send.ts";

/** Refunds a Match whose deadline passed (core lets anyone): one instruction gives both entries back. `m` is the decoded `MatchState.inner`. */
export const refund = (ctx: Ctx, m: any, subject: string, why: string) =>
  act(ctx, "match", subject, `refund_match (${why})`, async () => {
    const ix = await refundMatchIx(ctx.conn, { caller: ctx.payer.publicKey, payer: ctx.payer.publicKey, matchState: matchAddress(matchRefOf(m.id)) });
    return ix ? sendIxs(ctx.conn, ctx.payer, [ix], { units: 300_000 }) : "";
  });
