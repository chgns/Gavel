import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { unified } from "unified";
import markdown from "remark-parse";
import frontmatter from "remark-frontmatter";
import { toString } from "mdast-util-to-string";
import { parseDocument, isScalar } from "yaml";
import type { Nodes } from "mdast";

export type Source = { file: string; scope: "user" | "project" | "explicit" };
export type Options = {
  projectOnly?: boolean;
  excludeSynced?: boolean;
  parents?: boolean;
};
export function synced(file: string) {
  return /(?:^|[\\/])skills[\\/]synced(?:[\\/]|$)/i.test(file);
}
export type Entry = Source & {
  line: number;
  text: string;
  field: "rule" | "name" | "description";
};

export function discover(
  paths: string[],
  cwd = process.cwd(),
  user = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
  options: Options = {},
) {
  const files = new Map<string, Source>();
  function visit(
    file: string,
    scope: Source["scope"],
    mode: "any" | "skill" | "markdown" = "any",
    optional = false,
  ) {
    if (options.excludeSynced && synced(file)) return;
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
      if (optional) return;
      throw Error("Missing path: " + file);
    }
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).sort()) {
        if (["node_modules", ".git", ".gavel"].includes(child)) continue;
        visit(join(file, child), scope, mode === "any" ? "markdown" : mode);
      }
    } else if (
      stat.isFile() &&
      (mode === "any" ||
        (mode === "skill"
          ? basename(file) === "SKILL.md"
          : /\.md$/i.test(file)))
    )
      files.set(file, { file, scope });
  }
  if (paths.length)
    for (const path of paths) visit(resolve(cwd, path), "explicit");
  else {
    const home = resolve(homedir());
    if (options.parents !== false && resolve(cwd) !== home) {
      for (
        let parent = dirname(cwd);
        parent !== home && parent !== dirname(parent);
        parent = dirname(parent)
      ) {
        for (const name of [
          "CLAUDE.md",
          "CLAUDE.local.md",
          "AGENTS.md",
          ".claude/CLAUDE.md",
          ".claude/rules",
        ]) {
          visit(join(parent, name), "project", "markdown", true);
        }
      }
    }
    for (const [base, scope] of [
      [resolve(user), "user"],
      [join(cwd, ".claude"), "project"],
    ] as const) {
      if (scope === "user" && options.projectOnly) continue;
      for (const name of ["CLAUDE.md", "commands", "skills", "rules"])
        visit(
          join(base, name),
          scope,
          name === "skills" ? "skill" : "markdown",
          true,
        );
    }
    for (const name of ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"])
      visit(join(cwd, name), "project", "markdown", true);
  }
  return [...files.values()];
}
const parser = unified().use(markdown).use(frontmatter, ["yaml"]);
export function read(source: Source) {
  return parseSource(source, readFileSync(source.file, "utf8"));
}
export function parseSource(source: Source, content: string) {
  const entries: Entry[] = [];
  function add(field: Entry["field"], text: string, line: number) {
    if (text.trim())
      entries.push({ ...source, field, text: text.trim(), line });
  }
  const tree = parser.parse(content);
  if (basename(source.file) === "SKILL.md") {
    const header = tree.children[0];
    let named = false;
    if (header?.type === "yaml") {
      const doc = parseDocument(header.value);
      if (doc.errors.length)
        throw Error("Invalid skill metadata in " + source.file);
      for (const key of ["name", "description"] as const) {
        const value = doc.get(key);
        if (typeof value !== "string" || !value.trim()) continue;
        const node = doc.get(key, true);
        const offset = isScalar(node) ? (node.range?.[0] ?? 0) : 0;
        add(key, value, 1 + header.value.slice(0, offset).split("\n").length);
        if (key === "name") named = true;
      }
    }
    if (!named) add("name", basename(dirname(source.file)), 1);
  }
  function walk(node: Nodes, list = false) {
    if (node.type === "paragraph") {
      const lines = toString(node).split("\n");
      for (const [i, line] of lines.entries()) {
        for (const sentence of line.split(/(?<=[.!?])\s+/)) {
          if (
            list ||
            /\b(always|never|must|should|prefer|avoid|do not|use|don't)\b/i.test(
              sentence,
            )
          )
            add("rule", sentence, (node.position?.start.line ?? 1) + i);
        }
      }
    } else if ("children" in node && node.type !== "blockquote")
      for (const child of node.children)
        walk(child, list || node.type === "listItem");
  }
  walk(tree);
  return entries;
}
