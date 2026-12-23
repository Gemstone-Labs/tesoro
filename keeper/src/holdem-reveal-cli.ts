import { readFileSync } from "node:fs";
import { KEEPER_CLI_FLAGS, exitOnUnknownFlag } from "./cli-args.ts";
import { REVEAL_UNIT, USAGE, inRevealUnit, revealMain } from "./holdem-reveal-main.ts";

/**
 * The Hold'em reveal job (see holdem-reveal.ts). A real run happens only inside its systemd unit, started by the timer
 * every minute or by hand with `systemctl --user start`: systemd runs one instance of a unit at a time and ends a run that
 * outlives the unit's time limit, so two runs never overlap and none can be left hanging by a terminal. Started any other
 * way, a real run is refused. `--dry-run` runs anywhere: it prints what is due, sends nothing and writes nothing.
 * Exits 1 when a step stayed open for three runs, a table's bytes did not decode, or the tables could not be read.
 * `KEEPER_HOLDEM_CLAIM_TIMEOUTS=0` turns the timeout claims off.
 */
async function main() {
  exitOnUnknownFlag(process.argv.slice(2), KEEPER_CLI_FLAGS, USAGE);
  if (!process.argv.includes("--dry-run")) {
    let cgroup = "";
    try {
      cgroup = readFileSync("/proc/self/cgroup", "utf8");
    } catch {
      // no cgroup file: not inside the unit
    }
    if (!inRevealUnit(cgroup)) {
      console.error(`A real run of the Hold'em reveal job starts only inside its systemd unit:\n  systemctl --user start ${REVEAL_UNIT}\nTo look without sending or saving anything, add --dry-run.`);
      process.exit(2);
    }
  }
  process.exit(await revealMain());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
