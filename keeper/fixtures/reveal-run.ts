// For holdem-reveal-cli.test.ts: one run of the reveal job as the unit's process makes it, once the CLI has checked
// where it runs. The test has no systemd unit to start it in.
import { revealMain } from "../src/holdem-reveal-main.ts";

process.exit(await revealMain());
