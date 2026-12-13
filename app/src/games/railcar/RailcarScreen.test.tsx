import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PLAYERS, DELAYED_REFUND_AT, boardingCountdown, boardingNotAboard, boardingWaiting, nobodyJumped, rideDelayed, rideStarting, riding, workedResult, ANA, EVE } from "./fixtures";
import { brakeState, type BrakeFacts } from "./brake";
import { RailcarScreen, type RailcarBrake } from "./RailcarScreen";
import type { RailcarView } from "./view";
import { refundByText } from "@/lib/chain/match-status";
// The rehearsal driver runs under plain node, so its button patterns live in scripts/.
import { RAILCAR } from "../../../scripts/paid-controls.mjs";

const html = (view: RailcarView, brake: RailcarBrake | null = null) => renderToStaticMarkup(<RailcarScreen view={view} brake={brake} />);
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Boarding", () => {
  it("below 5: waiting, how many aboard, my seat, Step off with the entry back, and what the places earn", () => {
    const t = text(html(boardingWaiting()));
    expect(t).toContain("Waiting for 5 Players");
    expect(t).toContain("3 aboard of 100 seats");
    expect(t).toContain("Your seat 3");
    expect(t).toContain("Step off");
    expect(t).toMatch(/Your .*1 back/);
    // five seats at the 1 Gema entry: 250 TXP split 60 / 25 / 15
    expect(t).toMatch(/Last three off earn.*Last off 151 TXP.*Second-last off 62 TXP.*Third-last off 37 TXP/);
    expect(t).not.toContain("Jump");
  });

  it("from the 5th: the countdown", () => {
    const t = text(html(boardingCountdown()));
    expect(t).toContain("Leaves in");
    expect(t).toContain("0:21");
    expect(t).toContain("Your seat 14");
  });

  it("a Player who has not boarded gets Board instead of Step off", () => {
    const t = text(html(boardingNotAboard()));
    expect(t).toContain("Board");
    expect(t).not.toContain("Step off");
  });
});

describe("the Ride, in the same screen", () => {
  it("Boarding and the Ride share one stage: the layout turns into the Ride without another page", () => {
    // Same section, same stage element in the same place: only the panels around it change.
    for (const v of [boardingCountdown(PLAYERS[0]), rideStarting()]) {
      const h = html(v);
      expect(h.match(/<section class="rc (boarding|riding)"/g)).toHaveLength(1);
      expect(h.match(/class="rc-stage[ "]/g)).toHaveLength(1);
    }
    expect(html(rideStarting())).toContain('class="rc-stage moving"');
    expect(html(boardingCountdown())).not.toContain("rc-stage moving");
  });

  it("shows the clock, the Tells, who is aboard, the TXP of the places and the pile, and Jump; never speed, distance or a refund percentage", () => {
    const t = text(html(riding()));
    expect(t).toContain("1:12");
    expect(t).toMatch(/Glow.*Hot seams.*White-hot/);
    expect(t).toContain("Aboard 29");
    // 40 Players at 1 Gema: 2,000 TXP, 1,200 / 500 / 300 for the last three off, fixed when the car left.
    expect(t).toMatch(/Last off 1,?200 TXP.*Second-last off 500 TXP.*Third-last off 300 TXP/);
    expect(t).toContain("11 on the pile");
    expect(t).toContain("Jump");
    expect(t).toContain("last three off paid");
    expect(t).not.toMatch(/%|km|speed|distance|refund/i);
  });

  it("the pile never suggests the TXP grow: they are the same before and after a Jump, and no +1 shows", () => {
    const before = html(riding());
    const after = html(riding(PLAYERS[0], { jumpedMe: true }));
    const txp = (h: string) => text(h).match(/Last off ([\d,]+) TXP/)?.[1];
    expect(txp(before)).toBe(txp(after));
    expect(text(after)).toContain("12 on the pile");
    expect(text(before + after)).not.toMatch(/\+\s*1\b|grows|growing/i);
    expect(before).toContain("Fixed when the car left");
  });

  it("after my Jump: my place so far, never a refund, and I keep watching", () => {
    const t = text(html(riding(PLAYERS[0], { jumpedMe: true })));
    expect(t).toContain("You jumped at 0:25 · Last off so far");
    expect(t).not.toMatch(/back|refund/i);
    expect(t).not.toMatch(/>\s*Jump\s*</);
  });

  it("the Brake tag shows only while I am aboard", () => {
    expect(text(html(riding(), { left: 0, activeMs: 3_200 }))).toContain("only you see this");
    expect(text(html(riding(PLAYERS[0], { jumpedMe: true }), { left: 0, activeMs: 3_200 }))).not.toContain("only you see this");
    expect(text(html(riding(null), { left: 0, activeMs: 3_200 }))).not.toContain("only you see this");
  });
});

describe("staging round 1: what the screen no longer says", () => {
  it("Boarding has no countdown hint, no ABOARD label above the riders and no step-off line before boarding", () => {
    const t = text(html(boardingWaiting(null)));
    expect(t).toContain("Waiting for 5 Players");
    expect(t).not.toContain("The countdown starts");
    expect(t).not.toMatch(/\bAboard\b/);
    expect(t).not.toContain("Until it leaves you can step off");
    expect(text(html(boardingNotAboard()))).not.toContain("Until it leaves you can step off");
    expect(text(html(boardingNotAboard()))).not.toMatch(/\bAboard\b/);
    expect(text(html(boardingWaiting()))).not.toMatch(/\bAboard\b[^a-z]/);
  });

  it("the ride keeps its count and the TXP of the places, but not 'Names leave when they Jump' or 'At stake'", () => {
    const t = text(html(riding()));
    expect(t).toContain("Aboard 29");
    expect(t).toContain("TXP");
    expect(t).not.toContain("Prize");
    expect(t).not.toContain("At stake");
    expect(t).not.toContain("Names leave");
  });

  it("the Result rows are all the same width: no indent on places 2 and 3", () => {
    const css = readFileSync(new URL("./railcar.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.rc-plate\.p[23][^}]*margin/);
  });

  it("every avatar frame (riders, places, Jumped rows) is a regular octagon: the cut is 29% of the side", () => {
    const css = readFileSync(new URL("./railcar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.rc-av \{ --c: 14px;/);
    expect(css).toMatch(/\.rc-av\.sm \{ --c: 9px;/);
    expect(css).toMatch(/\.rc-leap img \{[^}]*clip-path: polygon\(29% 0, 71% 0, 100% 29%/);
  });
});

describe("the active Brake outline", () => {
  it("is the cut edge (--edge), not a rectangular shadow the clip-path would cut off", () => {
    const css = readFileSync(new URL("./railcar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.rc-brake\.on \.btn \{ --edge: var\(--edge-em\)/);
    expect(css).not.toMatch(/\.rc-brake[^{]*\{[^}]*box-shadow/);
  });
});

const facts: BrakeFacts = { aboard: true, allBound: true, myBound: true, canSign: true, walletCopied: true, pressMs: null, pending: false, rideMs: 72_000 };

describe("my secret Brake", () => {
  const button = (h: string) => text(h.match(/<div class="rc-brake[^"]*">.*?<\/div>/)?.[0] ?? "");
  const disabled = (h: string) => /<div class="rc-brake[^"]*"><button[^>]*disabled/.test(h);

  it("the button reads my Brake: ready, riding on the next tick, my 5 s, used, or waiting for the seats", () => {
    const at = (o: Partial<BrakeFacts>) => html(riding(), brakeState({ ...facts, ...o }));
    expect(button(at({}))).toContain("Brake 5s");
    expect(disabled(at({}))).toBe(false);
    expect(button(at({ pending: true }))).toContain("Brake sending");
    expect(button(at({ pressMs: 69_000 }))).toContain("Brake 2s");
    expect(button(at({ pressMs: 60_000 }))).toContain("Brake used");
    expect(button(at({ allBound: false }))).toContain("Brake soon");
    for (const o of [{ pending: true }, { pressMs: 69_000 }, { pressMs: 60_000 }, { allBound: false }]) expect(disabled(at(o))).toBe(true);
  });

  it("on the wallet route, until my wallet signed once this ride, the button asks for that and says why in plain words", () => {
    const h = html(riding(), brakeState({ ...facts, walletCopied: false }));
    expect(button(h)).toContain("Brake sign first");
    expect(disabled(h)).toBe(false);
    expect(text(h)).toContain("Sign once so your Brake stays secret on this device");
    expect(text(html(riding(), brakeState(facts)))).not.toContain("Sign once");
  });

  it("while my Brake runs, only my screen slows the stage and shows the tag; another Player's screen is the same as before", () => {
    const mine = html(riding(PLAYERS[0]), brakeState({ ...facts, pressMs: 69_000 }));
    expect(mine).toContain("rc-stage moving slow");
    expect(text(mine)).toContain("only you see this");
    // Ben's page: his own Brake untouched, the same public Table, before and after Ana's Brake
    const ben = () => html(riding(PLAYERS[1]), brakeState(facts));
    expect(ben()).toBe(ben());
    expect(ben()).not.toContain("only you see this");
    expect(ben()).not.toContain("slow");
  });

  it("a spectator and a Player who Jumped get no Brake", () => {
    expect(brakeState({ ...facts, aboard: false })).toBeNull();
    expect(html(riding(null), null)).not.toContain("rc-brake");
  });

  it("after my Jump: second and third so far, then out of the last three with 0", () => {
    const v = riding(PLAYERS[0], { jumpedMe: true });
    if (v.phase !== "ride" || !v.me || v.me.aboard) throw new Error("not jumped");
    const at = (after: number) => text(html({ ...v, me: { ...v.me, aboard: false, jumpMs: 25_000, after } }));
    expect(at(1)).toContain("You jumped at 0:25 · Second-last off so far");
    expect(at(2)).toContain("You jumped at 0:25 · Third-last off so far");
    expect(at(3)).toMatch(/You jumped at 0:25 · 3 jumped after you: no TXP/);
  });
});

describe("the Result", () => {
  it("the worked example: 151 / 62 / 37 TXP, then the early Jumper and the Player aboard with none, the bomb at 0:30", () => {
    const t = text(html(workedResult()));
    expect(t).toContain("Last off");
    expect(t).toMatch(/You earn .*151 TXP/);
    expect(t.indexOf("151 TXP")).toBeLessThan(t.indexOf("62 TXP"));
    expect(t.indexOf("62 TXP")).toBeLessThan(t.indexOf("37 TXP"));
    expect(t).toMatch(/jumped early/i);
    expect(t).toMatch(/aboard/i);
    expect(t).toContain("5 Players");
    expect(t).toMatch(/Entry 1 Gemas burned/);
    expect(t).not.toMatch(/Fees|Prize|You get/);
    expect(t).toContain("Bomb 0:30");
    expect(t).toContain("Play again");
    expect(t).toContain("Share");
  });

  it("the early jumper and the Player left aboard read their own headline and earn 0 TXP", () => {
    const ana = text(html(workedResult(ANA)));
    expect(ana).toContain("Jumped early");
    expect(ana).toMatch(/You earn .*0 TXP/);
    expect(text(html(workedResult(EVE)))).toContain("Aboard at the blast");
  });

  it("nobody jumped: every entry back and no TXP", () => {
    const t = text(html(nobodyJumped()));
    expect(t).toContain("Nobody jumped");
    expect(t).not.toContain("Fees");
    // The local-stack proof saw "1 burned" on a refunded car: nothing is burned when nobody Jumps.
    expect(t).toMatch(/Entry 1 Gemas returned/);
    expect(t).not.toMatch(/burned|You earn/);
  });
});

describe("Spectators", () => {
  const watch = (signedIn: boolean, nextSeated: number | null = 12) => renderToStaticMarkup(<RailcarScreen view={riding(null)} watch={{ signedIn, nextSeated }} actions={{ onBoard: () => undefined, onSignIn: () => undefined }} />);

  it("watch the live ride as a Player who has not Braked: clock, Tells, aboard, the TXP of the places; no Jump, no Brake", () => {
    const h = watch(false);
    const t = text(h);
    expect(t).toContain("Live");
    expect(t).toContain("1:12");
    expect(t).toContain("Aboard 29");
    expect(t).toMatch(/Last off .*TXP/);
    expect(h).not.toMatch(/<button[^>]*>(Jump|Brake)/);
  });

  it("are offered the next ride, with how many have boarded it", () => {
    const t = text(watch(true));
    expect(t).toContain("Play the next ride");
    expect(t).toContain("Boarding next: 12 aboard");
    expect(text(watch(true, null))).toContain("Boarding next: no car yet, you open it");
  });

  it("signed out: the same button signs in first", () => {
    const t = text(watch(false));
    expect(t).toContain("Play the next ride");
    expect(t).toContain("Sign in to board");
  });

  it("the Result of the ride they watched: the ride's headline and the next ride", () => {
    const t = text(renderToStaticMarkup(<RailcarScreen view={workedResult(null)} watch={{ signedIn: true, nextSeated: 3 }} actions={{ onBoard: () => undefined }} />));
    expect(t).toContain("Ride over");
    expect(t).toContain("Play the next ride");
    expect(t).not.toContain("Play again");
  });
});

describe("a ride that never started: Delayed instead of a clock stuck at 0:00", () => {
  it("a Player aboard: Delayed, the car stands still, no Jump or Brake, the refund time from the chain", () => {
    const h = html(rideDelayed(), { left: 1, activeMs: 0 });
    const t = text(h);
    expect(t).toContain("Delayed");
    expect(t).toContain(`Your entry is safe: if it has not started by ${refundByText(DELAYED_REFUND_AT, Date.now())}, it is refunded.`);
    expect(t).not.toMatch(/Jump|Brake/);
    expect(h).not.toContain('role="timer"');
    expect(h).toContain('class="rc-stage"');
  });

  it("a Spectator: no Live chip and no Play the next ride, which would wait behind this car", () => {
    const t = text(renderToStaticMarkup(<RailcarScreen view={rideDelayed(null)} watch={{ signedIn: true, nextSeated: 3 }} actions={{ onBoard: () => undefined }} />));
    expect(t).toContain("every entry is refunded");
    expect(t).not.toMatch(/Live|Play the next ride/);
  });

  it("once the refund time passed: the refund is open", () => {
    expect(text(html(rideDelayed(PLAYERS[0], true)))).toContain("Delayed, refund is open");
  });
});

describe("Board while the page cannot read the chain", () => {
  const board = (actions: object, view = boardingNotAboard()) => renderToStaticMarkup(<RailcarScreen view={view} actions={{ onBoard: () => undefined, ...actions }} />);
  const boardDisabled = (h: string) => /<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Board/s.test(h);
  it("is disabled while reads fail, and enabled again once they work", () => {
    expect(boardDisabled(board({ boardDisabled: true }))).toBe(true);
    expect(boardDisabled(board({}))).toBe(false);
  });
  it("the next-ride button of a Spectator is held too", () => {
    const watching = (boardDisabled: boolean) => renderToStaticMarkup(<RailcarScreen view={riding(null)} watch={{ signedIn: true, nextSeated: 12 }} actions={{ onBoard: () => undefined, boardDisabled }} />);
    expect(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Play the next ride/s.test(watching(true))).toBe(true);
    expect(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Play the next ride/s.test(watching(false))).toBe(false);
  });
  it("Jump and Step off keep their own rules", () => {
    const h = renderToStaticMarkup(<RailcarScreen view={boardingCountdown()} actions={{ onStepOff: () => undefined, boardDisabled: true }} />);
    expect(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Step off/s.test(h)).toBe(false);
  });
});

describe("the rehearsal bots find the same buttons a Player taps", () => {
  // Each button's name as a screen reader reads it with no stylesheet: its text, tags dropped, spaces collapsed.
  const buttonNames = (h: string) => [...h.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
  const matching = (h: string, name: RegExp) => buttonNames(h).filter((n) => name.test(n));
  const board = renderToStaticMarkup(<RailcarScreen view={boardingNotAboard()} actions={{ onBoard: () => undefined }} />);
  const seated = html(boardingWaiting());
  const ridingWithBrake = html(riding(), brakeState(facts));

  it("Board is the one Board button, never Practice free", () => {
    expect(matching(board, RAILCAR.board)).toEqual(["Board · 1"]);
    expect(matching(board, RAILCAR.stepOff)).toEqual([]);
  });

  it("a boarded Player's Step off keeps its hint after a space: Step off Your 1 back", () => {
    expect(matching(seated, RAILCAR.stepOff)).toEqual(["Step off Your 1 back"]);
    expect(matching(seated, RAILCAR.board)).toEqual([]);
    expect(matching(seated, RAILCAR.jump)).toEqual([]);
  });

  it("riding, Jump is the one Jump button, read as Jump last three off paid, and never the Brake", () => {
    expect(matching(ridingWithBrake, RAILCAR.jump)).toEqual(["Jump last three off paid"]);
    expect(buttonNames(ridingWithBrake)).toContain("Brake 5s");
    expect(matching(ridingWithBrake, RAILCAR.stepOff)).toEqual([]);
  });

  it("after a Jump lands the Player's screen says so, which is when the next bot may Jump", () => {
    const line = (h: string) => text(h.match(/<p class="[^"]*rc-jumped[^"]*">.*?<\/p>/s)?.[0] ?? "").trim();
    expect(line(html(riding(PLAYERS[0], { jumpedMe: true })))).toMatch(RAILCAR.jumped);
    expect(text(ridingWithBrake)).not.toMatch(/You jumped at/);
  });

  it("a button that is busy sending matches nothing, so a bot never taps it twice", () => {
    expect(matching(renderToStaticMarkup(<RailcarScreen view={boardingNotAboard()} actions={{ onBoard: () => undefined }} busy="board" />), RAILCAR.board)).toEqual([]);
    expect(matching(renderToStaticMarkup(<RailcarScreen view={boardingWaiting()} busy="step-off" />), RAILCAR.stepOff)).toEqual([]);
    expect(matching(renderToStaticMarkup(<RailcarScreen view={riding()} busy="jump" />), RAILCAR.jump)).toEqual([]);
  });
});
