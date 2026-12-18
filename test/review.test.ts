import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { discover } from "../src/read.js";
import { review, undo, snapshot, grouped } from "../src/review.js";
let root: string, storage: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gavel-review-"));
  storage = join(root, "state");
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
function put(name: string, text: string) {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}
function answers(...keys: string[]) {
  return async () => {
    const next = keys.shift();
    if (next === undefined) throw Error("Unexpected prompt");
    return next;
  };
}
function pair() {
  const a = put("a.md", "- Always use tabs.\r\n- Use Git.\r\n");
  const b = put("b.md", "- Never use tabs.\r\n- Use Git.\r\n");
  return { a, b, files: discover([a, b]) };
}
it("includes parent instructions and filters synced skills", () => {
  put("games/CLAUDE.md", "Always use tabs.");
  put("games/demo/CLAUDE.md", "Never use tabs.");
  put("user/skills/synced/imported/SKILL.md", "Use Git.");
  put("user/CLAUDE.md", "Use Git.");
  const find = (options = {}) =>
    discover([], join(root, "games/demo"), join(root, "user"), options).filter(
      (f) => f.file.startsWith(root),
    );
  expect(find()).toHaveLength(4);
  expect(find({ excludeSynced: true })).toHaveLength(3);
  expect(find({ projectOnly: true })).toHaveLength(2);
  expect(find({ parents: false, projectOnly: true })).toHaveLength(1);
});
it("leaves both files alone after denial and quit", async () => {
  const { files, b } = pair();
  await review(files, answers("a", "n", "q"), storage);
  expect(readFileSync(b, "utf8")).toContain("Never");
  expect(existsSync(storage)).toBe(false);
});
it("rescans after each deletion and restores CRLF backups in reverse order", async () => {
  const { files, b } = pair();
  const original = readFileSync(b);
  await review(files, answers("a", "y", "a", "y"), storage);
  expect(readFileSync(b, "utf8")).toBe("");
  await undo(answers("y"), storage);
  expect(readFileSync(b, "utf8")).toBe("- Use Git.\r\n");
  await undo(answers("y"), storage);
  expect(readFileSync(b)).toEqual(original);
});
it("refuses stale writes and undo after another process edits a file", async () => {
  const { files, b } = pair();
  const next = answers("a", "y");
  await expect(
    review(
      files,
      async (q) => {
        if (q.includes("Apply")) writeFileSync(b, "external");
        return next();
      },
      storage,
    ),
  ).rejects.toThrow(/changed/);
  expect(readFileSync(b, "utf8")).toBe("external");
  pair();
  await review(files, answers("a", "y", "q"), storage);
  writeFileSync(b, "external");
  await expect(undo(answers("y"), storage)).rejects.toThrow(/changed/);
  expect(readFileSync(b, "utf8")).toBe("external");
});
it("groups duplicates, remembers intentional matches and reopens changed pairs", async () => {
  const rules = "- Use tabs.\n- Limit to 20 lines.";
  const a = put("a.md", rules),
    b = put("b.md", rules);
  const files = discover([a, b]);
  expect(grouped(snapshot(files).list)).toHaveLength(1);
  await review(files, answers("k", "y"), storage);
  await review(files, answers(), storage);
  put("b.md", rules.replace("20", "10"));
  const ask = vi.fn(answers("s"));
  await review(files, ask, storage);
  expect(ask).toHaveBeenCalledTimes(1);
});
it("expands a group and skips individual matches", async () => {
  const a = put("a.md", "- Use tabs.\n- Use Git.");
  const b = put("b.md", "- Use tabs.\n- Use Git.");
  const ask = vi.fn(answers("e", "s", "s"));
  await review(discover([a, b]), ask, storage);
  expect(ask).toHaveBeenCalledTimes(3);
  expect(existsSync(storage)).toBe(false);
});
it("never offers a synced deletion or a partial sentence edit", async () => {
  const a = put("skills/synced/x/SKILL.md", "- Always use tabs.");
  const b = put("b.md", "Never use tabs. Another sentence.");
  await review(
    discover([a, b]),
    async (q) => {
      expect(q).not.toContain("[a]");
      expect(q).not.toContain("[b]");
      return "s";
    },
    storage,
  );
  expect(existsSync(storage)).toBe(false);
});
