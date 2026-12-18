#!/usr/bin/env node
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";
import { discover } from "./read.js";
import { watch } from "./watch.js";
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
gavel review [paths...]
gavel watch [paths...] [--bell]
gavel install-skills claude|codex|both
gavel undo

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
      json: { type: "boolean" },
      bell: { type: "boolean" },
      expand: { type: "boolean" },
      "project-only": { type: "boolean" },
      "exclude-synced": { type: "boolean" },
      "no-parents": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (!action || v.help) return console.log(usage);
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
