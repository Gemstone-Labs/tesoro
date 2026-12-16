import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { impactMs as clockAt, ride } from "./engine";
import { ANA, DEE, drawWithCrash, storedWorkedRide } from "./fixtures";
import { RideHistory } from "./RideHistory";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

describe("a finished ride's page", () => {
  it("shows the result as the Player saw it, then the bomb, the warnings and the draw, and says the replay matches", () => {
    const t = text(renderToStaticMarkup(<RideHistory page={storedWorkedRide()} me={DEE.toBase58()} />));
    expect(t).toContain("Last off");
    expect(t).toContain("You earn 151 TXP");
    const d = ride(drawWithCrash(30_000));
    expect(t).toContain("Bomb time drawn 0:30.0");
    expect(t).toContain("Blast on the clock 0:30.0");
    expect(t).toContain(`Glow ${secs(d.screwLeadMs)} before the blast`);
    expect(t).toContain(`Hot seams ${secs(d.boltLeadMs!)} before the blast`);
    expect(t).toContain(`White-hot ${secs(d.sparkLeadMs!)} before the blast`);
    expect(t).toContain(`Glow ${secs(d.screwLeadMs)}, Hot seams`);
    expect(t).not.toContain("Did not show");
    expect(t).toContain("Nobody braked");
    expect(t).toContain(storedWorkedRide().ride.draw!.slice(0, 16));
    expect(t).toContain("Replayed with the published rules: every place and every TXP amount matches what was recorded.");
    expect(t).toContain("Rules Round 2");
  });

  it("a Tell the ride did not show says so, and the replay still matches (decisions Q39)", () => {
    const sparkless = text(renderToStaticMarkup(<RideHistory page={storedWorkedRide({ shows: { sparks: false } })} me={null} />));
    expect(sparkless).toMatch(/Hot seams [\d.]+ s before the blast/);
    expect(sparkless).toContain("White-hot Did not show");
    expect(sparkless).toContain("Replayed with the published rules: every place and every TXP amount matches what was recorded.");
    const screwsOnly = text(renderToStaticMarkup(<RideHistory page={storedWorkedRide({ shows: { panel: false, sparks: false } })} me={null} />));
    expect(screwsOnly).toMatch(/Glow [\d.]+ s before the blast/);
    expect(screwsOnly).toContain("Hot seams Did not show");
    expect(screwsOnly).toContain("White-hot Did not show");
  });

  it("a Brake: when it was pressed, and where the bomb then went off on the clock", () => {
    const t = text(renderToStaticMarkup(<RideHistory page={storedWorkedRide({ brake: true })} me={null} />));
    expect(t).toContain("Bomb time drawn 0:30.0");
    expect(t).toContain("Blast on the clock 0:32.5");
    expect(t).toMatch(/Braked at 0:20.0/);
    // Every row's interval is the blast on the clock less the moment it showed.
    const blast = 32_500;
    const d = ride(drawWithCrash(30_000));
    for (const [name, lead] of [["Glow", d.screwLeadMs], ["Hot seams", d.boltLeadMs!], ["White-hot", d.sparkLeadMs!]] as const) {
      const shownAt = Math.round(clockAt([20_000], 30_000 - lead) / 100) * 100;
      expect(t).toContain(`${name} ${secs(blast - shownAt)} before the blast`);
    }
    // A spectator: no "You earn", the headline is the ride's.
    expect(t).not.toContain("You earn");
    expect(t).toContain("Ride over");
  });

  it("a record the replay does not give is shown as a difference", () => {
    const t = text(renderToStaticMarkup(<RideHistory page={storedWorkedRide({ tamper: true })} me={ANA.toBase58()} />));
    expect(t).toContain("The replay differs from what was paid");
    expect(t).toContain("Place 1 (seat 4) earned 160 TXP, the replay gives 151.");
  });

  it("a car refunded before its ride was revealed says so, with no ride to check", () => {
    const t = text(renderToStaticMarkup(<RideHistory page={{ id: "Opener1-7", entry: 1, ride: null, refunded: true }} me={ANA.toBase58()} />));
    expect(t).toContain("This car was refunded before its ride was revealed, so there is no ride to check. Every entry went back to whoever paid it.");
    expect(t).not.toContain("not a Railcar ride");
    expect(t).not.toContain("Bomb time");
  });
});
