import { readFileSync } from "node:fs";

/** Whether a process with this `/proc/self/cgroup` runs inside the systemd unit `unit`. */
export const inUnit = (cgroup: string, unit: string) => cgroup.split("\n").some((line) => line.trim().endsWith(`/${unit}`));

/** Ends the process when a real run of `job` starts outside its systemd unit, whose one instance and time limit are its only run control. */
export function requireUnit(unit: string, job: string): void {
  let cgroup = "";
  try {
    cgroup = readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    // no cgroup file: not inside the unit
  }
  if (inUnit(cgroup, unit)) return;
  console.error(`A real run of ${job} starts only inside its systemd unit:\n  systemctl --user start ${unit}\nTo look without sending or saving anything, add --dry-run.`);
  process.exit(2);
}
