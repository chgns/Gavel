import { expect, test } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, linuxMounts } from "../src/trees.js";

test("tree coverage, overrides and read-only discovery", () => {
  const root = mkdtempSync(join(tmpdir(), "gavel-tree-"));
  const old = process.env.CODEX_HOME;
  try {
    const home = join(root, "custom");
    process.env.CODEX_HOME = home;
    const project = join(root, "inactive");
    const nested = join(project, "nested");
    const denied = join(project, "private");
    for (const dir of [home, nested, denied, join(project, ".gavel")])
      mkdirSync(dir, { recursive: true });
    const paths = ["custom/AGENTS.md", "inactive/AGENTS.md", "inactive/AGENTS.override.md",
      "inactive/nested/CLAUDE.md", "inactive/notes.md", "inactive/.gavel/state.json"];
    for (const file of paths) writeFileSync(join(root, file), file);
    if (process.platform !== "win32") {
      symlinkSync(root, join(project, "loop"));
      chmodSync(denied, 0);
    }
    const reads: string[] = [];
    const result = collect([root], { explain: nested }, (_, text) => {
      reads.push(text);
      return [];
    });
    expect(reads.sort()).toEqual(paths.slice(0, 4).sort());
    const files = result.projects[0].files;
    expect(files.find(f => f.scope === "user")?.status).toBe("applies by path");
    expect(files.find(f => f.file === join(project, "AGENTS.md"))?.status).toContain("overridden");
    if (process.platform !== "win32" && process.getuid?.() !== 0)
      expect(result.skipped.some(s => s.reason === "EACCES")).toBe(true);
    const inventory = collect([project, home], {
      compare: true, inventory: true, exclude: ["nested", "private"],
    }, () => { throw Error("unexpected read"); });
    expect(inventory.projects.map(p => p.files.length)).toEqual([2, 1]);
    expect(inventory.skipped.some(s => s.reason === "excluded by nested")).toBe(true);
    for (const file of paths) expect(readFileSync(join(root, file), "utf8")).toBe(file);
    expect(() => collect([], { full: true, isolated: true }, () => [])).toThrow();
  } finally {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
    chmodSync(join(root, "inactive/private"), 0o700);
    rmSync(root, { recursive: true, force: true });
  }
});

test("network mount paths are decoded before skipping", () => {
  const mounts = linuxMounts("2 1 0:1 / /my\\040share rw - nfs4 host:/ rw");
  expect(mounts.has("/my share")).toBe(true);
});
