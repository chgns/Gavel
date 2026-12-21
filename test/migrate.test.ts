import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { exportWorkflow, importWorkflow } from "../src/migrate.js";

let root: string;
let source: string;
let destination: string;
let bundle: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gavel-migrate-"));
  source = join(root, "source");
  destination = join(root, "destination");
  bundle = join(root, "workflow.json");
  mkdirSync(join(source, ".claude", "commands"), { recursive: true });
  mkdirSync(destination);
  vi.spyOn(process, "cwd").mockReturnValue(source);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test("exports instructions and checklist paths, never executable contents", async () => {
  writeFileSync(join(source, "CLAUDE.md"), "Run the unit tests.");
  writeFileSync(
    join(source, ".claude", "settings.json"),
    '{"hooks":"DO-NOT-EXPORT"}',
  );
  writeFileSync(join(source, ".claude", "commands", "test.md"), "COMMAND BODY");
  await exportWorkflow(bundle, { include: "project,hooks,commands" });
  const data = readFileSync(bundle, "utf8");
  expect(data).toContain("Run the unit tests.");
  expect(data).toContain("settings.json");
  expect(data).toContain("commands/test.md");
  expect(data).not.toMatch(/DO-NOT-EXPORT|COMMAND BODY/);
  vi.mocked(process.cwd).mockReturnValue(destination);
  const target = join(destination, "AGENTS.md");
  importWorkflow(bundle, {});
  expect(existsSync(target)).toBe(false);
  importWorkflow(bundle, { apply: true });
  expect(readFileSync(target, "utf8")).toBe("Run the unit tests.\n");
  expect(() => importWorkflow(bundle, { apply: true })).toThrow(
    "already exists",
  );
  expect(existsSync(join(destination, ".codex"))).toBe(false);
});

test("file modification filter omits old rules", async () => {
  const old = join(source, "CLAUDE.md");
  writeFileSync(old, "Old rule");
  utimesSync(old, new Date(0), new Date(0));
  writeFileSync(join(source, ".claude", "CLAUDE.md"), "New rule");
  await exportWorkflow(bundle, { include: "project", since: "7d" });
  expect(readFileSync(bundle, "utf8")).toContain("New rule");
  expect(readFileSync(bundle, "utf8")).not.toContain("Old rule");
  await expect(exportWorkflow(bundle, { include: "project" })).rejects.toThrow(
    "EEXIST",
  );
});

const question = vi.hoisted(() => vi.fn());
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question, close: vi.fn() }),
}));

function personalLink() {
  vi.stubEnv("HOME", root);
  mkdirSync(join(root, ".claude"));
  symlinkSync("../personal.md", join(root, ".claude", "CLAUDE.md"));
  writeFileSync(join(source, "CLAUDE.md"), "Project rule");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  question.mockReset();
  return join(root, "personal.md");
}

test("automated export skips personal link and continues", async () => {
  writeFileSync(personalLink(), "Private rule");
  await exportWorkflow(bundle, { include: "project,user" });
  expect(question).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Skipped"));
  const data = readFileSync(bundle, "utf8");
  expect(data).toContain("Project rule");
  expect(data).not.toContain("Private rule");
});

test.each(["yes", "", "broken", "chain"])(
  "interactive personal link: %s",
  async (answer) => {
    const target = personalLink();
    if (answer === "chain") symlinkSync("source/CLAUDE.md", target);
    else if (answer !== "broken") writeFileSync(target, "Private rule");
    question
      .mockResolvedValueOnce("1 2")
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(answer);
    const tty = { isTTY: true };
    vi.spyOn(process, "stdin", "get").mockReturnValue(
      tty as typeof process.stdin,
    );
    vi.spyOn(process, "stdout", "get").mockReturnValue(
      tty as typeof process.stdout,
    );
    await exportWorkflow(bundle, {});
    const data = readFileSync(bundle, "utf8");
    expect(data).toContain("Project rule");
    expect(data.includes("Private rule")).toBe(answer === "yes");
    if (answer === "broken" || answer === "chain")
      expect(question).toHaveBeenCalledTimes(2);
    else
      expect(question.mock.calls[2][0]).toContain(
        target + '". Read this file? [y/N]',
      );
    if (answer !== "yes")
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("Skipped"),
      );
  },
);

test("skipping the only selected file creates no bundle", async () => {
  writeFileSync(personalLink(), "Private rule");
  await exportWorkflow(bundle, { include: "user" });
  expect(existsSync(bundle)).toBe(false);
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Skipped"));
});
