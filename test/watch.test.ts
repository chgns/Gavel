import { it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  unlinkSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitor } from "../src/watch.js";
import { discover } from "../src/read.js";
import { installSkills } from "../src/skills.js";
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gavel-watch-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function setup() {
  const log: string[] = [];
  const tick = monitor(
    () => discover([root]),
    (s) => log.push(s),
    join(root, "state"),
  );
  const poll = () => {
    tick();
    tick();
    tick();
  };
  return { log, poll, tick };
}
it("alerts once for new matches and clears deleted files without printing rules", () => {
  const { log, poll, tick } = setup();
  writeFileSync(join(root, "a.md"), "Never use sample-private.");
  poll();
  const b = join(root, "b.md");
  writeFileSync(b, "Always use sample-private.");
  tick();
  expect(log).toHaveLength(1);
  poll();
  writeFileSync(b, "\n\nAlways use sample-private.");
  poll();
  expect(log.filter((l) => l.startsWith("NEW"))).toHaveLength(1);
  expect(log.join(" ")).not.toContain("sample-private");
  unlinkSync(b);
  poll();
  expect(log.filter((l) => l.startsWith("CLEARED"))).toHaveLength(1);
});
it("retries malformed changes without clearing existing alerts", () => {
  const file = join(root, "SKILL.md");
  writeFileSync(file, "Never use tabs.");
  writeFileSync(join(root, "a.md"), "Always use tabs.");
  const { log, poll } = setup();
  poll();
  writeFileSync(file, "---\nname: [\n---\n");
  poll();
  expect(log.filter((l) => l.startsWith("Scan incomplete"))).toHaveLength(1);
  expect(log.some((l) => l.startsWith("CLEARED"))).toBe(false);
  writeFileSync(file, "Never use spaces.");
  poll();
  expect(log).toContain("Monitoring resumed.");
});
it("installs both skills without overwriting an existing one", () => {
  const dir = join(root, ".agents", "skills", "gavel");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "SKILL.md");
  writeFileSync(file, "mine");
  installSkills("both", root, join(root, ".claude"));
  expect(readFileSync(file, "utf8")).toBe("mine");
  for (const folder of [".agents", ".claude"])
    expect(
      readFileSync(
        join(root, folder, "skills", "gavel-review", "SKILL.md"),
        "utf8",
      ),
    ).toContain("gavel-review");
});
