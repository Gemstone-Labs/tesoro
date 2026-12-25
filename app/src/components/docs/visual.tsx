import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ChevronRight } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { art } from "@/lib/art";
import { isHiddenGame } from "@/lib/games";

/* Visual building blocks for the Docs: icon tiles, framed screenshots, art, step grids and the diagrams. All server components,
   all themed through the docs tokens, motion only under (prefers-reduced-motion: no-preference) in docs-visual.css. */

export type Tone = "emerald" | "sapphire" | "amber" | "violet" | "rose" | "steel";

/** A small cut square with a jewel-tone facet gradient and one icon. Emerald is only for pages where Gemas move. */
export function IconTile({ icon: Icon, tone = "steel", size = "md" }: { icon: LucideIcon; tone?: Tone; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={`dx-tile dx-${size}`} data-tone={tone} aria-hidden>
      <Icon strokeWidth={1.9} />
    </span>
  );
}

/** A real screenshot in a browser frame. `name` is the file in public/docs (shot-<name>.webp, 1280x800). */
export function Shot({ name, alt, caption, url, priority = false, ratio = "1280 / 800" }: { name: string; alt: string; caption?: ReactNode; url: string; priority?: boolean; ratio?: string }) {
  return (
    <figure className="dx-fig">
      <div className="dx-browser cut cut-frame">
        <div className="dx-browser-bar" aria-hidden>
          <i />
          <i />
          <i />
          <span>{url}</span>
        </div>
        <div className="dx-browser-body" style={{ aspectRatio: ratio }}>
          <Image src={`/docs/shot-${name}.webp`} alt={alt} fill sizes="(max-width: 899px) 100vw, (max-width: 1239px) 760px, 760px" priority={priority} />
        </div>
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/** Art from public/art in a cut frame. `ratio` is width / height. */
export function Art({ src, alt, ratio, caption, sizes = "(max-width: 899px) 100vw, 760px", position, priority = false, plain = false }: { src: string; alt: string; ratio: string; caption?: ReactNode; sizes?: string; position?: string; priority?: boolean; plain?: boolean }) {
  return (
    <figure className="dx-fig">
      <div className={plain ? "dx-art" : "dx-art cut cut-frame"} style={{ aspectRatio: ratio }}>
        <Image src={src} alt={alt} fill sizes={sizes} priority={priority} style={{ objectFit: "cover", objectPosition: position ?? "center" }} />
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/** Dark and light variants of the same art, swapped by the docs theme. */
export function ThemedArt({ dark, light, alt, ratio, caption, sizes = "(max-width: 899px) 100vw, 760px", priority = false }: { dark: string; light: string; alt: string; ratio: string; caption?: ReactNode; sizes?: string; priority?: boolean }) {
  return (
    <figure className="dx-fig">
      <div className="dx-art cut cut-frame" style={{ aspectRatio: ratio }}>
        <Image className="on-dark" src={dark} alt={alt} fill sizes={sizes} priority={priority} style={{ objectFit: "cover" }} />
        <Image className="on-light" src={light} alt={alt} fill sizes={sizes} priority={priority} style={{ objectFit: "cover" }} />
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/** A framed diagram: any markup, a caption under it. */
export function Diagram({ label, children, caption, wide = false }: { label: string; children: ReactNode; caption?: ReactNode; wide?: boolean }) {
  return (
    <figure className={`dx-fig dx-diagram${wide ? " is-wide" : ""}`}>
      <div className="dx-diagram-in cut cut-card" role="group" aria-label={label}>
        {children}
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/** Row of key figures. */
export function Stats({ items }: { items: { value: string; label: string; sim?: boolean }[] }) {
  return (
    <dl className="dx-stats">
      {items.map((s) => (
        <div key={s.label}>
          <dd>{s.value}</dd>
          <dt>{s.label}</dt>
        </div>
      ))}
    </dl>
  );
}

/** Two-column numbered step grid. Numbers mean the order is real. `result` is the highlighted last cell: what you end up with. */
export function StepGrid({ items, result }: { items: { title: string; body: ReactNode; icon?: LucideIcon; tone?: Tone }[]; result?: { title: string; body: ReactNode } }) {
  return (
    <ol className="dx-grid">
      {items.map((s, i) => (
        <li key={s.title}>
          <span className="dx-grid-n" aria-hidden>
            {String(i + 1).padStart(2, "0")}
          </span>
          <div className="dx-grid-b">
            <div className="dx-grid-t">
              {s.icon && <IconTile icon={s.icon} tone={s.tone} size="sm" />}
              <b>{s.title}</b>
            </div>
            <p>{s.body}</p>
          </div>
        </li>
      ))}
      {result && (
        <li className="is-result">
          <span className="dx-grid-n" aria-hidden>
            ✦
          </span>
          <div className="dx-grid-b">
            <div className="dx-grid-t">
              <b>{result.title}</b>
            </div>
            <p>{result.body}</p>
          </div>
        </li>
      )}
    </ol>
  );
}

/** A row of short cards with an icon: for lifecycles that are not strictly ordered. */
export function Cards({ items, cols = 3 }: { items: { title: string; body: ReactNode; icon: LucideIcon; tone?: Tone; tag?: string }[]; cols?: 2 | 3 | 4 }) {
  return (
    <ul className={`dx-cards c${cols}`}>
      {items.map((c) => (
        <li key={c.title} className="cut cut-card">
          <IconTile icon={c.icon} tone={c.tone} />
          {c.tag && <span className="dx-tag">{c.tag}</span>}
          <b>{c.title}</b>
          <p>{c.body}</p>
        </li>
      ))}
    </ul>
  );
}

/** Horizontal pipeline of numbered stages with a chevron between them; stacks on a phone. */
export function Pipeline({ items, label }: { items: { title: string; body: ReactNode; icon: LucideIcon; tone?: Tone }[]; label: string }) {
  return (
    <Diagram label={label}>
      <ol className="dx-pipe">
        {items.map((s, i) => (
          <li key={s.title}>
            <IconTile icon={s.icon} tone={s.tone} />
            <b>{s.title}</b>
            <p>{s.body}</p>
            {i < items.length - 1 && <ChevronRight className="dx-pipe-arrow" aria-hidden />}
          </li>
        ))}
      </ol>
    </Diagram>
  );
}

/** Two cards side by side, each with a tone and a list. */
export function Compare({ left, right }: { left: { title: string; icon: LucideIcon; tone?: Tone; items: ReactNode[] }; right: { title: string; icon: LucideIcon; tone?: Tone; items: ReactNode[] } }) {
  return (
    <div className="dx-compare">
      {[left, right].map((c) => (
        <section key={c.title} className="cut cut-card">
          <header>
            <IconTile icon={c.icon} tone={c.tone} size="sm" />
            <b>{c.title}</b>
          </header>
          <ul>
            {c.items.map((it, i) => (
              <li key={i}>{it}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/* ——— Diagrams ——— */

export function Sequence({ steps, label, caption }: { steps: { from: string; to: string; call: ReactNode; note?: ReactNode }[]; label: string; caption?: ReactNode }) {
  return (
    <Diagram label={label} caption={caption}>
      <ol className="dx-seq">
        {steps.map((s, i) => (
          <li key={i}>
            <span className="dx-seq-n" aria-hidden>
              {i + 1}
            </span>
            <span className="dx-seq-who">
              <i>{s.from}</i>
              <ArrowRight aria-hidden />
              <i>{s.to}</i>
            </span>
            <span className="dx-seq-what">
              <b>{s.call}</b>
              {s.note && <small>{s.note}</small>}
            </span>
          </li>
        ))}
      </ol>
    </Diagram>
  );
}

/** Lock timeline: what is left to pay back falls as yield lands, then Unlock. Illustrative shape, not a measured series. */
export function Row({ href, icon, tone, tag, title, body }: { href: string; icon: LucideIcon; tone: Tone; tag: string; title: string; body: string }) {
  return (
    <Link href={href} className="dx-row">
      <IconTile icon={icon} tone={tone} />
      <span className="dx-row-t">
        <span className="dx-tag">{tag}</span>
        <b>{title}</b>
        <span>{body}</span>
      </span>
      <ArrowRight aria-hidden />
    </Link>
  );
}

/** The twelve gemstone animal pictures a Player can pick. */
export function AvatarStrip() {
  return (
    <Diagram label="The gemstone animal pictures" caption="Twelve gemstone animals. No photos of people, so nobody is asked to upload one.">
      <ul className="dx-avatars">
        {Array.from({ length: 12 }, (_, i) => (
          <li key={i}>
            <Image src={`/art/final/avatars/avatar-${i + 1}.webp`} alt="" width={96} height={96} sizes="96px" />
          </li>
        ))}
      </ul>
    </Diagram>
  );
}

/** A Gema, and the Source that decides what it redeems for. */
export function GameCards() {
  const all: { slug: keyof typeof art.thumb; name: string; facts: string[] }[] = [
    { slug: "block-puzzle", name: "Block Burst", facts: ["Same pieces for both", "90 second run", "Live, at the same time"] },
    { slug: "holdem", name: "Buckshot Hold'em", facts: ["Heads-up, real time", "1,500 Chips each", "30 s per action"] },
    { slug: "trading-duel", name: "Trading Duel", facts: ["2.5 minutes, live price", "12 columns, 100 points a hit", "Live market prices"] },
    { slug: "vanguard", name: "Vanguard", facts: ["Blitz Stratego, hidden ranks", "10 seconds a move", "Capture the Supply Truck"] },
  ];
  const games = all.filter((g) => g.slug !== "vanguard" || !isHiddenGame("vanguard"));
  return (
    <ul className="dx-games">
      {games.map((g) => (
        <li key={g.slug} className="cut cut-card">
          <span className="dx-games-art">
            <Image src={art.thumb[g.slug]} alt="" width={384} height={384} sizes="(max-width: 599px) 90vw, 240px" />
          </span>
          <b>{g.name}</b>
          <ul>
            {g.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
