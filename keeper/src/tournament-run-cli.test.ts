import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { TOURNAMENT_UNIT } from "./tournament-run.ts";

it("a real Tournament run started outside its systemd unit is refused, so two never write the same files", () => {
  const dir = mkdtempSync(join(tmpdir(), "tournament-cli-"));
  const r = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./tournament-run-cli.ts", import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: dir, KEEPER_STATE_DIR: dir, KEEPER_RPC: "http://127.0.0.1:9", KEEPER_GPA_RPC: "http://127.0.0.1:9" },
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /systemctl --user start tesoro-tournament-run\.service/);
  assert.deepEqual(readdirSync(dir), []);
  assert.match(readFileSync(new URL("../deploy/tesoro-tournament-run.timer", import.meta.url), "utf8"), new RegExp(`^Unit=${TOURNAMENT_UNIT.replace(".", "\\.")}$`, "m"));
});
