#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { collect } from "./trees.js";
import { scan } from "./scan.js";
import { discover, parseSource } from "./read.js";
import { watch } from "./watch.js";
import { exportWorkflow, importWorkflow } from "./migrate.js";
import { installSkills } from "./skills.js";
import { confidence, advice } from "./review.js";
import {
  review,
  undo,
  report,
  snapshot,
  describe,
  grouped,
  clean,
} from "./review.js";
const usage = `gavel scan [paths...] [--json | --expand]
gavel scan [-f | -i | -a dir dir ...] [--inventory] [--exclude glob] [--explain path]
  -f, --full        Search mounted local drives
  -i, --isolated    Search only this tree
  -a, --compare     Show project differences
gavel review [paths...]
gavel watch [paths...] [--bell]
gavel install-skills claude|codex|both
gavel undo
gavel export <bundle.json> [--include project,user,hooks,commands] [--since all|7d|30d|90d]
gavel import <bundle.json> [--scope project|user] [--apply]

Scan, watch and review options:
  --project-only    Skip the user configuration directory
  --exclude-synced  Skip skills under skills/synced
  --no-parents      Skip inherited instructions
Explicit paths replace automatic discovery. Review and undo require a terminal.`;
async function main() {
  const {
    positionals: [action, ...paths],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      full: { type: "boolean", short: "f" },
      isolated: { type: "boolean", short: "i" },
      compare: { type: "boolean", short: "a" },
      inventory: { type: "boolean" },
      exclude: { type: "string", multiple: true },
      explain: { type: "string" },
      json: { type: "boolean" },
      bell: { type: "boolean" },
      expand: { type: "boolean" },
      "project-only": { type: "boolean" },
      "exclude-synced": { type: "boolean" },
      "no-parents": { type: "boolean" },
      include: { type: "string" },
      since: { type: "string" },
      scope: { type: "string" },
      apply: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!action || v.help) return console.log(usage);
  const migrationFlags = ["include", "since", "scope", "apply"];
  if (action === "export" || action === "import") {
    const allowed = action === "export" ? ["include", "since"] : ["scope", "apply"];
    if (paths.length !== 1 || Object.keys(v).some(key => !allowed.includes(key))) throw Error(usage);
    return action === "export" ? exportWorkflow(paths[0], v) : importWorkflow(paths[0], v);
  }
  if (Object.keys(v).some(key => migrationFlags.includes(key))) throw Error(usage);
  if (
    action === "install-skills" &&
    paths.length === 1 &&
    !Object.keys(v).length
  )
    return installSkills(paths[0]);
  if (
    !["scan", "review", "undo", "watch", "monitor"].includes(action) ||
    (v.bell && !["watch", "monitor"].includes(action)) ||
    (action !== "scan" && (v.json || v.expand)) ||
    (v.json && v.expand) ||
    (action === "undo" && (paths.length || Object.keys(v).length)) ||
    (paths.length && (v["project-only"] || v["no-parents"]))
  )
    throw Error(usage);
  if (v.full || v.isolated || v.compare || v.inventory || v.exclude || v.explain !== undefined) {
    if (action !== "scan") throw Error(usage);
    const result = collect(paths, v, parseSource);
    const signatures = result.projects.map(({ entries }) =>
      new Set(entries.map(entry => JSON.stringify([entry.field, entry.text]))));
    const projects = result.projects.map(({ root, files, entries }) => {
      if (v.inventory) return { root, files };
      if (!v.compare) return { root, files, candidates: scan(entries) };
      const differences = entries.filter(entry =>
        signatures.some(set => !set.has(JSON.stringify([entry.field, entry.text]))));
      return { root, files, differences };
    });
    if (v.json) return console.log(JSON.stringify({ ...result, projects }, null, 2));
    if (result.target) console.log("Target", result.target);
    for (const pattern of result.exclusions) console.log("Exclude", pattern);
    for (const project of projects) {
      console.log("Project or drive", project.root);
      for (const file of project.files) console.log(file.file, file.status ?? "found");
      if ("differences" in project && project.differences) {
        console.log("Project differences", project.differences.length);
        for (const e of project.differences) console.log(e.file + ":" + e.line, e.field, e.text);
      }
      if ("candidates" in project && project.candidates) {
        console.log("Candidates across discovered files, regardless of scope", project.candidates.length);
        for (const f of project.candidates) console.log(f.type + "\n" + describe(f));
      }
    }
    for (const item of result.skipped) console.log("Skipped", item.path, item.reason);
    return;
  }
  const find = () =>
    discover(paths, undefined, undefined, {
      projectOnly: v["project-only"],
      excludeSynced: v["exclude-synced"],
      parents: !v["no-parents"],
    });
  if (action === "watch" || action === "monitor") return watch(find, !!v.bell);
  const files = action === "undo" ? [] : find();
  if (action === "scan") {
    const { list: findings } = snapshot(files);
    if (v.json)
      return console.log(
        JSON.stringify(
          {
            files: files.length,
            findings: findings.map((f) => ({
              ...f,
              match: confidence(f),
              recommendation: advice(f),
            })),
            groups: grouped(findings).length,
          },
          null,
          2,
        ),
      );
    if (v.expand) {
      for (const f of findings) console.log(f.type + "\n" + describe(f));
      console.log(
        "Files scanned: " + files.length + " | Candidates: " + findings.length,
      );
    } else report(findings, files.length);
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error("Open an interactive terminal to run " + action + ".");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q: string) => (await rl.question(q)).trim().toLowerCase();
  try {
    if (action === "undo") await undo(ask);
    else await review(files, ask);
  } finally {
    rl.close();
  }
}
main().catch((e) => {
  console.error(clean(e.message));
  process.exitCode = 1;
});
