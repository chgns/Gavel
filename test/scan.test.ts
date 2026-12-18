import { expect, it, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { discover, read } from "../src/read.js";
import { scan } from "../src/scan.js";
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gavel-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
function put(name: string, content: string) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}
function entries(paths: string[] = []) {
  return discover(paths, root, join(root, "user")).flatMap(read);
}
it("reports exact CRLF line numbers and leaves files intact", () => {
  const original = "# Notes\r\n\r\n1. Always use tabs.\r\n";
  const file = put("CLAUDE.md", original);
  put("AGENTS.md", "Never use tabs.");
  expect(scan(entries())).toMatchObject([
    { type: "contradiction", a: { line: 3 }, b: { line: 1 } },
  ]);
  expect(readFileSync(file, "utf8")).toBe(original);
});
it("separates user and project disagreements", () => {
  put("user/rules/python.md", "You must use pytest.");
  put(".claude/CLAUDE.md", "Do not use pytest.");
  expect(scan(entries()).map((f) => f.type)).toEqual(["scope clash"]);
});
it("finds shared names and overlapping descriptions", () => {
  for (const [name, desc] of [
    ["a", "Review pull requests for broken links"],
    ["b", "Review pull requests for broken links in docs"],
  ]) {
    put(
      ".claude/skills/" + name + "/SKILL.md",
      "---\nname: review\ndescription: " + desc + "\n---\n",
    );
  }
  expect(scan(entries()).map((f) => f.type)).toEqual([
    "name collision",
    "trigger overlap",
  ]);
});
it("reports repeated rules including numeric variants", () => {
  put(".claude/commands/one.md", "- Limit output to 10 lines.\n- Use npm.");
  put("AGENTS.md", "- Limit output to 20 lines.\n- Always use npm.");
  expect(scan(entries()).map((f) => f.type)).toEqual([
    "duplicate",
    "duplicate",
  ]);
});
it("ignores examples, quotations, empty files and unrelated rules", () => {
  put(
    "AGENTS.md",
    "~~~\nNever use tabs.\n~~~\n> Never use tabs.\n\n- Use spaces in YAML.",
  );
  put("CLAUDE.md", "Always use tabs.");
  put("user/CLAUDE.md", "");
  expect(scan(entries())).toEqual([]);
});
it("uses only explicit paths and reads overlapping paths once", () => {
  put("user/CLAUDE.md", "Never use tabs.");
  put("docs/rule.md", "Always use tabs.");
  put("docs/.git/example.md", "Never use tabs.");
  expect(entries(["docs", "docs/rule.md"])).toHaveLength(1);
  expect(() => entries(["missing"])).toThrow("Missing path");
});
it("uses the skill folder as a fallback and skips reference documents", () => {
  put(".claude/skills/test/SKILL.md", "");
  put(".claude/skills/test/notes.md", "Use npm.");
  expect(entries()).toMatchObject([{ field: "name", text: "test" }]);
});
it("rejects malformed front matter", () => {
  put(".claude/skills/test/SKILL.md", "---\nname: [\n---\n");
  expect(() => entries()).toThrow("Invalid skill metadata");
});
