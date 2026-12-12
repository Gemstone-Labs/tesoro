// The Railcar numbers Players read in Help, Docs, Risks and Terms (rules round 2, decisions Q40).
// Every figure comes from the engine, so a page can never drift from the rules.
import { RAILCAR_SHARES_BPS, railcarTxp, TXP_PER_GEMA_BURNED } from "../../lib/tournament/rules";
import { BOLT_LEAD, BOLT_SHOWS, BRAKE_MS, MAX_CRASH_MS, MEDIAN_MS, MIN_CRASH_MS, SCREW_LEAD, SPARK_LEAD, SPARK_SHOWS } from "./engine";

export const ENTRY_GEMAS = 1n;
export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 100;
export const COUNTDOWN_SECONDS = 30;

const s = (ms: number) => ms / 1000;
const median = s(Number(MEDIAN_MS));

/** The share of rides still running `sec` seconds in: a Weibull of shape 2 after the safe part (the engine's curve). */
const survives = (sec: number) => (sec <= s(MIN_CRASH_MS) ? 1 : Math.pow(2, -(((sec - s(MIN_CRASH_MS)) / median) ** 2)));
/** The second by which `share` of rides are over. */
const secondsBy = (share: number) => s(MIN_CRASH_MS) + median * Math.sqrt(-Math.log2(1 - share));

/**
 * The odds a Player can count on: no Bomb in the safe part, half of rides over by the median, 9 in 10 by `nineInTenSeconds`,
 * one ride in `pastMinuteOneIn` past a minute, none past the cap at full speed.
 */
export function crashOdds() {
  return {
    safeSeconds: s(MIN_CRASH_MS),
    medianSeconds: s(MIN_CRASH_MS) + median,
    nineInTenSeconds: Math.round(secondsBy(0.9)),
    pastMinuteOneIn: Math.round(1 / survives(60)),
    certainSeconds: s(MAX_CRASH_MS),
    brakeSeconds: s(BRAKE_MS),
  };
}

/** The chance, in 100, that the Bomb goes off in the next whole second for a car `sec` seconds in: it rises in a straight line. */
export const chanceInNextSecond = (sec: number): number => Math.round(1000 * (1 - survives(sec + 1) / survives(sec))) / 10;

/** Rows of [seconds in, chance in the next second] at the seconds the docs quote. */
export function chanceRows(): [string, string][] {
  return [10, 25, 45].map((sec) => [`${sec} s`, `${chanceInNextSecond(sec)} in 100`]);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
/** "3 rides in 4" for a chance of `n` in `of`, in lowest terms. */
const ridesIn = (n: number, of: number) => {
  const d = gcd(n, of);
  return `${n / d} ride${n / d === 1 ? "" : "s"} in ${of / d}`;
};

/** The Tells: how often a ride shows each (later Tells are not promised, decisions Q39) and how far ahead of the Bomb. */
export function tellRows() {
  const range = ([lo, hi]: readonly [number, number]) => `${s(lo)} to ${s(hi)} seconds`;
  return [
    { name: "Glow", sound: "screws pop", shows: "Every ride", range: range(SCREW_LEAD) },
    { name: "Hot seams", sound: "a bolt and a panel rattle", shows: ridesIn(...BOLT_SHOWS), range: range(BOLT_LEAD) },
    { name: "White-hot", sound: "sparks and a creak", shows: ridesIn(...SPARK_SHOWS), range: range(SPARK_LEAD) },
  ];
}

/** What a Player can count on from the Tells: the sparks' floor when they show, and how often the screws are the only Tell. */
export function tellOdds() {
  const [bolt, boltOf] = BOLT_SHOWS;
  const [spark, sparkOf] = SPARK_SHOWS;
  return { sparksFloorSeconds: s(SPARK_LEAD[0]), screwsOnly: ridesIn((boltOf - bolt) * (sparkOf - spark), boltOf * sparkOf) };
}

/** TXP each place earns in a car of `seats` Players (50 per Gema aboard, split 60/25/15; 70/30 with two Jumpers, all with one). */
export const placeTxp = (seats: number, placed = 3): bigint[] => railcarTxp(seats, ENTRY_GEMAS, placed) ?? [];

export function payoutRows(): [string, string][] {
  const fmt = (placed: number) =>
    RAILCAR_SHARES_BPS[placed - 1]
      .filter((b) => b > 0)
      .map((b) => `${Number(b) / 100}%`)
      .join(" / ");
  return [
    ["Three or more", fmt(3)],
    ["Two", fmt(2)],
    ["One", "All of it"],
  ];
}

/** Ana, Ben, Cy, Dee and Eve each enter 1 Gema; Ana Jumps at 8 s; Dee, Ben, Cy are the last three off and share the TXP. */
export function workedExample() {
  const aboard = 5;
  const [first, second, third] = placeTxp(aboard);
  return {
    entry: ENTRY_GEMAS,
    aboard,
    /** 50 TXP per Gema burned: all the car's entries. */
    txpBudget: BigInt(aboard) * ENTRY_GEMAS * TXP_PER_GEMA_BURNED,
    txp: { Dee: first, Ben: second, Cy: third, Ana: 0n, Eve: 0n },
  };
}
