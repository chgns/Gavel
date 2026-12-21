import {
  readlinkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

type Scope = "project" | "user";
const categories = ["project", "user", "hooks", "commands"] as const;
type Category = (typeof categories)[number];
type Rule = { scope: Scope; source: string; text: string };
type Check = { kind: "hooks" | "commands"; scope: Scope; source: string };
const maxBytes = 1024 * 1024;
const maxSourceBytes = 64 * 1024;
const schema = "gavel-workflow-v1";

function fileInfo(path: string, allowLink = false) {
  try {
    const info = lstatSync(path);
    if (!allowLink && info.isSymbolicLink())
      throw Error("Refusing symbolic link: " + path);
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function localText(path: string, limit: number) {
  const info = fileInfo(path);
  if (!info?.isFile() || info.size > limit)
    throw Error("Not a regular file within the size limit: " + path);
  return readFileSync(path, "utf8");
}

function display(text: string) {
  return [...text]
    .map((c) => {
      const n = c.codePointAt(0)!;
      return (n < 32 && n !== 9 && n !== 10) ||
        (n >= 127 && n <= 159) ||
        (n >= 0x202a && n <= 0x202e) ||
        (n >= 0x2066 && n <= 0x2069)
        ? "�"
        : c;
    })
    .join("");
}

async function personalTarget(path: string, interactive: boolean) {
  if (!fileInfo(path, true)?.isSymbolicLink()) return path;
  const skip = (reason: string) => {
    console.warn("Skipped ~/.claude/CLAUDE.md (" + reason + ").");
    return undefined;
  };
  if (!interactive) return skip("symbolic link");

  let target: string;
  try {
    target = resolve(dirname(path), readlinkSync(path));
    // Reject further links, including links in the target's parent directories.
    const parents: string[] = [];
    for (let dir = dirname(target); ; dir = dirname(dir)) {
      parents.unshift(dir);
      if (dirname(dir) === dir) break;
    }
    if (
      parents.some((dir) => !fileInfo(dir)?.isDirectory()) ||
      !fileInfo(target)?.isFile()
    )
      return skip("broken or unsafe link");
  } catch {
    return skip("inaccessible target or additional symbolic link");
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(
      display(
        `~/.claude/CLAUDE.md points to ${JSON.stringify(target)}. Read this file? [y/N] `,
      ),
    );
    return /^(y|yes)$/i.test(answer.trim())
      ? target
      : skip("permission declined");
  } finally {
    rl.close();
  }
}

async function choose() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(
      "1. Project rules  2. Personal rules  3. Hook checklist  4. Slash-command checklist",
    );
    const selection =
      (
        await rl.question("Select numbers separated by spaces [1 3 4]: ")
      ).trim() || "1 3 4";
    const picked = selection.split(/\s+/);
    if (picked.some((n) => !/^[1-4]$/.test(n)))
      throw Error("Choose numbers 1–4.");
    const range =
      (
        await rl.question("File last modified: all, 7d, 30d, or 90d [all]: ")
      ).trim() || "all";
    return { selected: picked.map((n) => categories[Number(n) - 1]), range };
  } finally {
    rl.close();
  }
}

type Options = {
  include?: string;
  since?: string;
  scope?: string;
  apply?: boolean;
};

export async function exportWorkflow(bundlePath: string, options: Options) {
  const explicit = options.include?.split(",") as Category[] | undefined;
  const interactive = !!(
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    !options.since &&
    !explicit
  );
  const { selected, range } = explicit
    ? { selected: explicit, range: options.since ?? "all" }
    : interactive
      ? await choose()
      : {
          selected: ["project", "hooks", "commands"] as Category[],
          range: options.since ?? "all",
        };
  if (selected.some((c) => !categories.includes(c)))
    throw Error("Use --include project,user,hooks,commands.");
  if (!/^(all|7d|30d|90d)$/.test(range))
    throw Error("Use --since all|7d|30d|90d.");
  const cutoff =
    range === "all" ? 0 : Date.now() - Number(range.slice(0, -1)) * 86400000;
  const rules: Rule[] = [];
  const checklist: Check[] = [];
  const project = process.cwd();
  const home = homedir();
  const projectConfig = join(project, ".claude");
  const userConfig = join(home, ".claude");
  const recent = (path: string) => {
    const info = fileInfo(path);
    return !!info?.isFile() && info.mtimeMs >= cutoff;
  };
  const add = (
    scope: Scope,
    root: string,
    source: string,
    path = join(root, source),
  ) => {
    if (!recent(path)) return;
    const body = localText(path, maxSourceBytes)
      .replace(/\r\n/g, "\n")
      .trimEnd();
    if (body) rules.push({ scope, source, text: body });
  };
  if (selected.includes("project")) {
    add("project", project, "CLAUDE.md");
    if (fileInfo(projectConfig)?.isDirectory())
      add("project", project, ".claude/CLAUDE.md");
  }
  let skippedPersonal = false;
  if (selected.includes("user") && fileInfo(userConfig)?.isDirectory()) {
    const path = await personalTarget(
      join(userConfig, "CLAUDE.md"),
      interactive,
    );
    if (path) add("user", home, ".claude/CLAUDE.md", path);
    else skippedPersonal = true;
  }
  for (const [scope, config] of [
    ["project", projectConfig],
    ["user", userConfig],
  ] as const) {
    if (scope === "user" && !selected.includes("user")) continue;
    if (
      (!selected.includes("hooks") && !selected.includes("commands")) ||
      !fileInfo(config)?.isDirectory()
    )
      continue;
    if (selected.includes("hooks")) {
      const names =
        scope === "project"
          ? ["settings.json", "settings.local.json"]
          : ["settings.json"];
      for (const name of names) {
        if (!recent(join(config, name))) continue;
        // Do not read or serialize hook bodies, permissions, or environment variables.
        checklist.push({ kind: "hooks", scope, source: ".claude/" + name });
      }
    }
    if (
      selected.includes("commands") &&
      fileInfo(join(config, "commands"))?.isDirectory()
    ) {
      for (const entry of readdirSync(join(config, "commands"), {
        withFileTypes: true,
      }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (
          entry.isFile() &&
          entry.name.endsWith(".md") &&
          recent(join(config, "commands", entry.name))
        )
          checklist.push({
            kind: "commands",
            scope,
            source: ".claude/commands/" + entry.name,
          });
      }
    }
  }
  if (!rules.length && !checklist.length) {
    if (skippedPersonal)
      return console.log("No other items matched. No bundle written.");
    throw Error("Nothing matched. Check the scope and date range.");
  }
  const json = JSON.stringify({ schema, rules, checklist }, null, 2) + "\n";
  if (Buffer.byteLength(json) > maxBytes)
    throw Error("Workflow bundle exceeds 1 MiB.");
  writeFileSync(bundlePath, json, { flag: "wx", mode: 0o600 });
  console.log(
    `Exported ${rules.length} rule file(s) and ${checklist.length} manual review item(s).`,
  );
  reportChecklist(checklist);
  console.log(
    "The bundle includes selected rule text. Review it before sharing or committing it.",
  );
}

function reportChecklist(items: Check[]) {
  for (const item of items) {
    const step =
      item.kind === "hooks"
        ? "Check for hooks; map triggers, inspect commands, and enable manually in Codex."
        : "Review and recreate the slash command manually if needed.";
    console.log(display(`[ ] ${item.scope}: ${item.source} — ${step}`));
  }
}

function parseBundle(path: string): { rules: Rule[]; checklist: Check[] } {
  const data = JSON.parse(localText(path, maxBytes));
  if (
    !data ||
    data.schema !== schema ||
    !Array.isArray(data.rules) ||
    !Array.isArray(data.checklist)
  )
    throw Error("Not a supported Gavel workflow bundle.");
  const validScope = (s: unknown) => s === "project" || s === "user";
  if (
    data.rules.some(
      (r: Rule) =>
        !r ||
        !validScope(r.scope) ||
        typeof r.source !== "string" ||
        typeof r.text !== "string" ||
        Buffer.byteLength(r.text) > maxSourceBytes,
    ) ||
    data.checklist.some(
      (c: Check) =>
        !c ||
        !validScope(c.scope) ||
        !["hooks", "commands"].includes(c.kind) ||
        typeof c.source !== "string",
    )
  )
    throw Error("Malformed Gavel workflow bundle.");
  return data;
}

export function importWorkflow(bundlePath: string, options: Options) {
  const scope = options.scope ?? "project";
  if (scope !== "project" && scope !== "user")
    throw Error("Use --scope project|user.");
  const { rules, checklist } = parseBundle(bundlePath);
  reportChecklist(checklist.filter((c) => c.scope === scope));
  const incoming = [
    ...new Set(
      rules.filter((r) => r.scope === scope).map((r) => r.text.trimEnd()),
    ),
  ].filter(Boolean);
  if (!incoming.length) {
    if (options.apply) throw Error("No rule text for this scope.");
    return console.log("No rule text for this scope; nothing written.");
  }
  const target =
    scope === "project"
      ? resolve("AGENTS.md")
      : resolve(
          process.env.CODEX_HOME || join(homedir(), ".codex"),
          "AGENTS.md",
        );
  const parent = fileInfo(dirname(target));
  const existing = parent?.isDirectory() ? fileInfo(target) : undefined;
  const preview = incoming.join("\n\n---\n\n") + "\n";
  if (!options.apply) {
    console.log(display("Preview for " + target + "\n\n" + preview));
    return console.log(
      existing
        ? "AGENTS.md already exists. Review the incoming text and merge manually. Nothing written."
        : "Nothing written. Review the preview before rerunning with --apply.",
    );
  }
  if (!parent?.isDirectory())
    throw Error("Destination directory does not exist: " + dirname(target));
  if (existing)
    throw Error(
      "AGENTS.md already exists. Preview and merge manually; nothing overwritten.",
    );
  writeFileSync(target, preview, { flag: "wx", mode: 0o600 });
  console.log(
    display("Created " + target + ". No hooks or commands were installed."),
  );
}
