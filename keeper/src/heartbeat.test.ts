import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HEARTBEAT_EVERY_MS, Heartbeat, heartbeatFrom, pingHeartbeat } from "./heartbeat.ts";

const recorder = (fail = false) => {
  const calls: string[] = [];
  const fetchFn = (async (u: string | URL | Request) => {
    calls.push(String(u));
    if (fail) throw new Error("network down");
    return new Response("OK");
  }) as typeof fetch;
  return { calls, fetchFn };
};

describe("pingHeartbeat", () => {
  it("pings the URL for ok and URL/fail for a failed run", async () => {
    const r = recorder();
    assert.equal(await pingHeartbeat("https://hc.example/ping/abc", "ok", r.fetchFn), "delivered");
    assert.equal(await pingHeartbeat("https://hc.example/ping/abc/", "fail", r.fetchFn), "delivered");
    assert.deepEqual(r.calls, ["https://hc.example/ping/abc", "https://hc.example/ping/abc/fail"]);
  });

  it("tells a wrong address from a monitor that is down, and logs either without the address", async () => {
    const answers = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    const url = "https://hc.example/ping/secret-id";
    const lines: string[] = [];
    const ping = (fetchFn: typeof fetch) => pingHeartbeat(url, "ok", fetchFn, 1_000, (m) => lines.push(m));
    assert.equal(await ping(answers("OK\n")), "delivered");
    assert.equal(lines.length, 0);
    // What healthchecks.io says, with status 200, to an address it does not know.
    assert.equal(await ping(answers("OK (not found)")), "wrong address");
    for (const status of [400, 404]) assert.equal(await ping(answers("", status)), "wrong address", `${status}`);
    assert.ok(lines.length === 3 && lines.every((l) => /not this monitor's address/.test(l)), lines.join("\n"));
    // The monitor is there and busy, or something between it and the keeper answers.
    assert.equal(await ping(answers("OK (rate limited)")), "no answer");
    assert.equal(await ping(answers(`<p>sign in to see ${url}</p>`)), "no answer", "a login page on the way");
    for (const status of [403, 429, 500]) assert.equal(await ping(answers("OK", status)), "no answer", `${status}`);
    assert.equal(await ping((async () => Promise.reject(new Error(`connect failed: ${url}`))) as unknown as typeof fetch), "no answer");
    assert.equal(lines.length, 9);
    assert.ok(lines.every((l) => /heartbeat not delivered/.test(l) && !l.includes("secret-id")), lines.join("\n"));
  });

  it("takes what is not a web address for a wrong address, and sends nothing", async () => {
    const r = recorder();
    const lines: string[] = [];
    for (const url of ["hc.example/ping/secret-id", "hc.example:443/ping/secret-id", "https://"]) assert.equal(await pingHeartbeat(url, "ok", r.fetchFn, 1_000, (m) => lines.push(m)), "wrong address", url);
    assert.deepEqual(r.calls, []);
    assert.ok(lines.length === 3 && lines.every((l) => !l.includes("secret-id")));
  });

  it("never throws on a dead network", async () => {
    assert.equal(await pingHeartbeat("https://hc.example/x", "ok", recorder(true).fetchFn), "no answer");
  });

  it("gives up on a hung monitor after the timeout", async () => {
    // The real socket keeps the event loop alive; this fake needs its own ref'd timer (AbortSignal.timeout is unref'd).
    const hang = ((_u: unknown, init?: RequestInit) =>
      new Promise((_res, rej) => {
        const keepAlive = setTimeout(() => {}, 5_000);
        init?.signal?.addEventListener("abort", () => (clearTimeout(keepAlive), rej(new Error("aborted"))));
      })) as typeof fetch;
    assert.equal(await pingHeartbeat("https://hc.example/x", "ok", hang, 20), "no answer");
  });
});

describe("Heartbeat", () => {
  it("is off without a URL and logs that once", async () => {
    const lines: string[] = [];
    const r = recorder();
    const hb = heartbeatFrom("KEEPER_HEARTBEAT_URL", {}, r.fetchFn, (m) => lines.push(m));
    assert.equal(hb.enabled, false);
    assert.equal(await hb.ping("ok"), true, "nothing was to be delivered");
    assert.equal(await hb.pingIfDue(10 * HEARTBEAT_EVERY_MS), false);
    assert.deepEqual(r.calls, []);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /off.*KEEPER_HEARTBEAT_URL/);
  });

  it("pings after each run, and otherwise at most every 5 minutes", async () => {
    const r = recorder();
    const hb = new Heartbeat("https://hc.example/p", r.fetchFn);
    assert.equal(await hb.pingIfDue(0), true);
    assert.equal(await hb.pingIfDue(HEARTBEAT_EVERY_MS - 1), false);
    assert.equal(await hb.pingIfDue(HEARTBEAT_EVERY_MS), true);
    await hb.ping("ok", HEARTBEAT_EVERY_MS + 1_000);
    assert.equal(await hb.pingIfDue(HEARTBEAT_EVERY_MS + 2_000), false);
    assert.equal(r.calls.length, 3);
  });

  it("fails the run for a wrong address, and keeps its result while the monitor is down", async () => {
    const ping = (body: string, status: number) => new Heartbeat("https://hc.example/p", (async () => new Response(body, { status })) as unknown as typeof fetch).ping("ok");
    assert.deepEqual([await ping("OK (not found)", 200), await ping("bad gateway", 502), await ping("OK", 200)], [false, true, true]);
    assert.equal(await new Heartbeat("https://hc.example/p", recorder(true).fetchFn).ping("ok"), true);
  });

  it("a failed ping does not move the cadence, so the next tick retries", async () => {
    const hb = new Heartbeat("https://hc.example/p", recorder(true).fetchFn);
    assert.equal(await hb.pingIfDue(0), false);
    assert.equal(await hb.pingIfDue(1), false);
  });

  it("reads the URL from the named env var", () => {
    assert.equal(heartbeatFrom("TOURNAMENT_HEARTBEAT_URL", { TOURNAMENT_HEARTBEAT_URL: " https://hc.example/s " }, fetch, () => {}).enabled, true);
  });
});

describe("one heartbeat URL per job", () => {
  it("names are distinct, so a monitor shared between jobs cannot stay green when one of them dies", async () => {
    const { HEARTBEAT_ENV } = await import("./heartbeat.ts");
    assert.equal(new Set(Object.values(HEARTBEAT_ENV)).size, Object.values(HEARTBEAT_ENV).length);
    assert.equal(HEARTBEAT_ENV.sweep, "SWEEP_HEARTBEAT_URL");
  });
});
