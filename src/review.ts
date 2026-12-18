import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, relative, resolve, normalize } from "node:path";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  existsSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { parseSource, synced, type Entry, type Source } from "./read.js";
import { scan } from "./scan.js";
import { stripVTControlCharacters } from "node:util";

type Finding = ReturnType<typeof scan>[number];
type Ask = (question: string) => Promise<string>;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const storage = () =>
  join(homedir(), ".gavel", "workspaces", hash(realpathSync(process.cwd())));
export const clean = (s: string) =>
  stripVTControlCharacters(s).replace(
    /\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu,
    " ",
  );
export function key(f: Finding) {
  return hash(
    JSON.stringify([
      f.type,
      ...[f.a, f.b].map((e) => [e.file, e.field, e.text]).sort(),
    ]),
  );
}
export function grouped(list: Finding[]) {
  const groups = new Map<string, Finding[]>();
  for (const f of list) {
    const k = JSON.stringify([f.type, ...[f.a.file, f.b.file].sort()]);
    const group = groups.get(k) ?? [];
    group.push(f);
    groups.set(k, group);
  }
  return [...groups.values()].sort(
    (a, b) =>
      Number(a[0].type === "duplicate") - Number(b[0].type === "duplicate"),
  );
}
export function describe(f: Finding) {
  const show = (e: Entry) =>
    clean(
      relative(process.cwd(), e.file).replaceAll("\\", "/") +
        ":" +
        e.line +
        "  " +
        e.text,
    );
  return "  A  " + show(f.a) + "\n  B  " + show(f.b);
}
export function report(list: Finding[], files: number) {
  const groups = grouped(list);
  console.log(
    "Files scanned: " +
      files +
      " | Candidates: " +
      list.length +
      " | Groups: " +
      groups.length,
  );
  for (const g of groups) {
    console.log(g[0].type + " (" + g.length + ")");
    console.log(describe(g[0]));
    if (g.length > 1)
      console.log("  + " + (g.length - 1) + " more. Use --expand to see all.");
  }
}
export function snapshot(files: Source[]) {
  const contents = new Map(
    files.map(({ file }) => [file, readFileSync(file, "utf8")]),
  );
  return {
    contents,
    list: scan(files.flatMap((f) => parseSource(f, contents.get(f.file)!))),
  };
}
export function confidence(f: Finding) {
  if (f.type === "trigger overlap") return "heuristic";
  if (f.type === "duplicate" && f.a.text !== f.b.text) return "similar";
  return f.a.text === f.b.text ? "exact" : "normalized";
}
export function advice(f: Finding) {
  if (synced(f.a.file) || synced(f.b.file))
    return "Synced skills may share setup instructions. Keep both if the overlap is intentional.";
  switch (f.type) {
    case "scope clash":
      return "Check whether the project needs an exception to your personal rule.";
    case "trigger overlap":
      return "Narrow the descriptions if these skills serve different requests.";
    case "name collision":
      return "Give one skill a distinct name and check references to it.";
    case "contradiction":
      return "Choose the rule that applies here. Check both files for exceptions.";
    default:
      return f.a.text === f.b.text
        ? "Keep one copy if both files always load together."
        : "Compare the values and wording before choosing a rule.";
  }
}
function change(e: Entry, contents: Map<string, string>) {
  if (e.field !== "rule" || synced(e.file)) return;
  const original = contents.get(e.file)!;
  const lines = original.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const line = lines[e.line - 1];
  if (!line || line.trim().replace(/^(?:[-+*]|\d+[.)])\s+/, "") !== e.text)
    return;
  // Never remove a parent bullet while leaving nested instructions behind.
  if (/^\s/.test(line) || /^\s+\S/.test(lines[e.line] ?? "")) return;
  lines.splice(e.line - 1, 1);
  return {
    file: e.file,
    before: original,
    after: lines.join(""),
    preview: "- " + line.trimEnd(),
  };
}
function check(file: string, expected: string) {
  const stat = lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    normalize(realpathSync(file)) !== normalize(resolve(file)) ||
    synced(file) ||
    !readFileSync(file).equals(Buffer.from(expected))
  )
    throw Error("File changed or unsafe to edit: " + file);
  return stat.mode;
}
function replace(file: string, before: string, after: string) {
  const mode = check(file, before);
  const tmp = file + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, after, { flag: "wx", mode: mode & 0o777 });
  try {
    check(file, before);
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function save(dir: string, name: string, data: unknown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, name), JSON.stringify(data), {
    flag: "wx",
    mode: 0o600,
  });
}
export async function undo(ask: Ask, dir = storage()) {
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.endsWith(".backup"))
        .sort()
    : [];
  const last = files.at(-1);
  if (!last) return console.log("No edits to undo in this workspace.");
  const path = join(dir, last);
  const { file, before, after } = JSON.parse(readFileSync(path, "utf8"));
  check(file, after);
  if ((await ask("Restore " + clean(file) + "? [y/N] ")) === "y") {
    replace(file, after, before);
    unlinkSync(path);
    console.log("Restored the previous version.");
  }
}
export function remembered(dir: string) {
  const ignored = new Set<string>();
  if (existsSync(dir))
    for (const name of readdirSync(dir).filter((x) => x.endsWith(".keep"))) {
      for (const k of JSON.parse(readFileSync(join(dir, name), "utf8")))
        ignored.add(k);
    }
  return ignored;
}
export async function review(files: Source[], ask: Ask, dir = storage()) {
  const ignored = remembered(dir);
  let { contents, list } = snapshot(files);
  let edits = 0;
  const skipKeys = new Set<string>();
  const expanded = new Set<string>();
  function pending() {
    return list.filter((f) => !ignored.has(key(f)) && !skipKeys.has(key(f)));
  }
  console.log(
    "Files scanned: " +
      files.length +
      " | Candidates: " +
      list.length +
      " | Groups: " +
      grouped(list).length,
  );
  while (pending().length) {
    const batch = grouped(pending())[0],
      f = batch[0];
    const group = batch.length > 1 && !expanded.has(key(f));
    console.log(
      "\n" +
        f.type +
        (group ? " (" + batch.length + " matches)" : "") +
        "\n" +
        describe(f) +
        "\nSuggestion: " +
        advice(f),
    );
    const dropB = change(f.b, contents),
      dropA = change(f.a, contents);
    const choices = group
      ? "[e]xpand group"
      : (dropB ? "[a] keep A " : "") + (dropA ? "[b] keep B " : "");
    if (!choices) console.log("Read-only match. Review any edits manually.");
    const answer = await ask(choices + " [k]eep both [s]kip [q]uit > ");
    if (answer === "q") break;
    if (answer === "e" && group) {
      for (const item of batch) expanded.add(key(item));
      continue;
    }
    const selected = group ? batch : [f];
    if (answer === "s" || answer === "") {
      for (const item of selected) skipKeys.add(key(item));
      continue;
    }
    if (answer === "k") {
      if (
        group &&
        (await ask(
          "Remember all " + batch.length + " matches as intentional? [y/N] ",
        )) !== "y"
      )
        continue;
      const ids = selected.map(key);
      save(dir, randomUUID() + ".keep", ids);
      for (const id of ids) ignored.add(id);
      continue;
    }
    const edit =
      !group && (answer === "a" ? dropB : answer === "b" ? dropA : undefined);
    if (!edit) {
      console.log(
        "Choose a listed option. Skill metadata and complex Markdown need manual editing.",
      );
      continue;
    }
    console.log(
      "Remove from " +
        clean(edit.file) +
        ":" +
        (answer === "a" ? f.b.line : f.a.line) +
        "\n" +
        clean(edit.preview),
    );
    if ((await ask("Apply this deletion and save a backup? [y/N] ")) !== "y") {
      console.log("No change.");
      continue;
    }
    for (const [path, original] of contents)
      if (readFileSync(path, "utf8") !== original)
        throw Error("Instructions changed. Run review again.");
    check(edit.file, edit.before);
    const backup =
      Date.now() +
      "-" +
      process.hrtime.bigint().toString().padStart(24, "0") +
      ".backup";
    save(dir, backup, edit);
    replace(edit.file, edit.before, edit.after);
    edits++;
    ({ contents, list } = snapshot(files));
    console.log("Rescanned. Remaining candidates: " + list.length);
  }
  console.log(
    "Edits: " +
      edits +
      " | Kept: " +
      list.filter((f) => ignored.has(key(f))).length +
      " | Unresolved: " +
      list.filter((f) => !ignored.has(key(f))).length,
  );
}
