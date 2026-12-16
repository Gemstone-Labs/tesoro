import { fmtUsd, gemasToUsd } from "@/lib/format";
import { CountUp } from "./CountUp";
import { GemaMark } from "./gema";

/** The balance as a banknote: the card is the money fill, figure and Gema mark in ink. The only place the glint runs. */
export function BalanceCard({ total, title = "Your Gemas" }: { total: number; title?: string }) {
  return (
    <section className="cut cut-card balance" aria-label={title}>
      <div className="balance-top">
        <span className="balance-label">{title}</span>
        <span className="balance-usd">≈ {fmtUsd(gemasToUsd(total))}</span>
      </div>
      <div className="balance-fig">
        <GemaMark size={38} glint />
        <span>
          <CountUp value={total} />
          <span className="sr-only"> Gemas</span>
        </span>
      </div>
      <div className="balance-foot">
        <span>Purchase price</span>
      </div>
    </section>
  );
}
