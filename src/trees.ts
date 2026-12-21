import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, matchesGlob, parse, relative, resolve, sep } from "node:path";
import type { Entry, Source } from "./read.js";

type Options = {
  full?: boolean;
  isolated?: boolean;
  compare?: boolean;
  inventory?: boolean;
  exclude?: string[];
  explain?: string;
  "exclude-synced"?: boolean;
  "project-only"?: boolean;
  "no-parents"?: boolean;
};

const inside = (root: string, file: string) => {
  const part = relative(root, file);
  return part === "" || (!part.startsWith(".." + sep) && part !== ".." && !parse(part).root);
};

export function linuxMounts(info: string) {
  const mounts = new Map<string, string>();
  for (const row of info.trim().split("\n")) {
    const [fields, tail] = row.split(" - ");
    const path = fields.split(" ")[4].replace(/\\([0-7]{3})/g,
      (_, octal) => String.fromCharCode(parseInt(octal, 8)));
    const type = tail.split(" ")[0];
    if (!(type === "tmpfs" && path === "/tmp") && !/^(ext[234]|xfs|btrfs|vfat|exfat|ntfs3?|f2fs|zfs|overlay|squashfs|iso9660|udf|bcachefs)$/.test(type))
      mounts.set(path, "network, virtual or unverified filesystem " + type);
    else mounts.delete(path);
  }
  return mounts;
}

function drives() {
  if (process.platform === "linux")
    return { roots: ["/"], blocked: linuxMounts(readFileSync("/proc/self/mountinfo", "utf8")) };
  if (process.platform !== "win32")
    throw Error("Full discovery supports Linux and Windows.");
  const roots: string[] = [];
  const blocked = new Map<string, string>();
  const output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; [IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name + ' ' + $_.DriveType }",
  ], { encoding: "utf8" });
  for (const row of output.trim().split(/\r?\n/)) {
    const [root, type] = row.split(" ");
    if (["Fixed", "Removable", "CDRom", "Ram"].includes(type)) roots.push(root);
    else blocked.set(root, "skipped drive " + type);
  }
  return { roots, blocked };
}

export function collect(paths: string[], options: Options,
  parseText: (source: Source, content: string) => Entry[]) {
  const cwd = process.cwd();
  const claude = resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"));
  const codex = resolve(process.env.CODEX_HOME || join(homedir(), ".codex"));
  const agents = join(homedir(), ".agents");
  const target = resolve(options.explain ?? cwd);
  const modes = [options.full, options.isolated, options.compare].filter(Boolean).length;
  const named = [...new Set(paths.map(p => resolve(p)))];
  if (modes > 1 || (options.compare ? named.length < 2 : modes && paths.length) ||
      (options.full && (options["project-only"] || options["no-parents"])) ||
      options.explain === "" || options.exclude?.includes(""))
    throw Error("Choose one scan mode. Compare requires at least two distinct directories. Full and isolated take no paths. Use nonempty paths and patterns.");

  const skipped: { path: string; reason: string }[] = [];
  const skip = (path: string, reason: string) => { skipped.push({ path, reason }); };
  const { roots, blocked } = options.full ? drives() :
    { roots: named.length ? named : [cwd], blocked: new Map<string, string>() };
  for (const [path, reason] of blocked) skip(path, reason);
  const exclusions = options.exclude ?? [];
  const projects = roots.map(root => {
    const files = new Map<string, Source>();
    const entries: Entry[] = [];
    let repository: string | undefined;
    const nonempty = new Set<string>();
    const visited = new Set<string>();
    function visit(file: string, optional = false, childPath = false) {
      if (!childPath) {
        const ancestors = [];
        for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir))
          ancestors.unshift(dir);
        for (const dir of ancestors) {
          const pattern = exclusions.find(glob =>
            [dir, relative(root, dir), basename(dir)].some(value => matchesGlob(value, glob)));
          if (pattern) return skip(file, "excluded by " + pattern);
          try {
            if (lstatSync(dir).isSymbolicLink()) return skip(file, "symbolic link or junction in path");
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (!optional || code !== "ENOENT") skip(file, code || "unreadable parent");
            return;
          }
        }
      }
      if (blocked.has(file) || visited.has(file)) return;
      if (!modes && !paths.length) visited.add(file);
      const part = relative(root, file);
      const name = basename(file);
      const pattern = exclusions.find(glob =>
        [file, part, name].some(value => matchesGlob(value, glob)));
      if (pattern) return skip(file, "excluded by " + pattern);
      if (name === ".git" && options.explain && inside(dirname(file), target) &&
          (!repository || inside(repository, dirname(file)))) repository = dirname(file);
      if ([".git", ".gavel", "node_modules"].includes(name))
        return skip(file, "internal or dependency directory");
      if (options["exclude-synced"] && /[\\/]skills[\\/]synced([\\/]|$)/i.test(file))
        return skip(file, "synced skills");
      try {
        const stat = lstatSync(file);
        if (stat.isSymbolicLink()) return skip(file, "symbolic link or junction");
        if (stat.isDirectory()) {
          if (optional && /[.]md$/i.test(name)) return skip(file, "expected instruction file");
          for (const child of readdirSync(file).sort()) visit(join(file, child), false, true);
          return;
        }
        if (options.compare && file === root) return skip(file, "expected directory");
        if (!stat.isFile() || !/\.md$/i.test(name)) return;
        const global = inside(claude, file) || inside(codex, file) || inside(agents, file);
        const local = file.split(sep).join("/");
        if (!["AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "CLAUDE.local.md"].includes(name) &&
            !/\/\.claude\/(rules|commands)\//.test(local) &&
            !["commands", "rules"].some(dir => inside(join(claude, dir), file)) &&
            !(name === "SKILL.md" && (/\/\.(claude|agents|codex)\/skills\//.test(local) ||
              [claude, codex, agents].some(dir => inside(join(dir, "skills"), file))))) return;
        const source: Source = { file, scope: global ? "user" : "project" };
        files.set(file, source);
        accessSync(file, constants.R_OK);
        if (options.inventory) return;
        const content = readFileSync(file, "utf8");
        if (content.trim()) nonempty.add(file);
        entries.push(...parseText(source, content));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!optional || code !== "ENOENT") skip(file, code || "cannot parse instructions");
      }
    }

    function instructions(dir: string, agent = true, anthropic = true) {
      if (agent) for (const name of ["AGENTS.md", "AGENTS.override.md"]) visit(join(dir, name), true);
      if (anthropic) for (const name of ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules"])
        visit(join(dir, name), true);
    }
    if (!modes && !paths.length) {
      if (!options["project-only"]) {
        instructions(codex, true, false);
        for (const name of ["CLAUDE.md", "rules", "commands", "skills"]) visit(join(claude, name), true);
        visit(join(codex, "skills"), true);
        visit(join(agents, "skills"), true);
      }
      let start = target;
      try {
        if (!lstatSync(target).isDirectory()) start = dirname(target);
      } catch (error) {
        skip(target, (error as NodeJS.ErrnoException).code || "unknown target");
      }
      for (let dir = start;; dir = dirname(dir)) {
        instructions(dir);
        if (!repository && options.explain) {
          try {
            if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) repository = dir;
          } catch { skip(dir, "cannot determine repository boundary"); }
        }
        if (dir === dirname(dir) || (options["no-parents"] && dir === cwd)) break;
      }
      for (const name of ["skills", "commands"]) visit(join(cwd, ".claude", name), true);
    } else visit(root);

    function applicability(file: string) {
      if (!options.explain) return undefined;
      const dir = dirname(file);
      const name = basename(file);
      const agent = name.startsWith("AGENTS.");
      const base = basename(dir) === ".claude" && !agent ? dirname(dir) : dir;
      if (/\/\.claude\/(rules|commands|skills)\//.test(file.split(sep).join("/")) ||
          ["rules", "commands", "skills"].some(name => inside(join(claude, name), file)))
        return "unknown scope";
      if (skipped.some(item => item.path === file)) return "unknown scope";
      if (!agent && !["CLAUDE.md", "CLAUDE.local.md"].includes(name)) return "unknown scope";
      if (!(agent ? dir === codex : dir === claude) && !inside(base, target)) return "outside target";
      if (agent) {
        if (repository && dir !== codex && !inside(repository, dir)) return "outside repository";
        const override = join(dir, "AGENTS.override.md");
        if (file !== override && skipped.some(item => item.path === override)) return "unknown scope";
        if (file !== override && files.has(override)) {
          if (nonempty.has(override)) return "overridden by " + override;
          if (options.inventory) return "unknown scope";
        }
        if (!options.inventory && !nonempty.has(file)) return "unknown scope";
        if (options.inventory && files.has(override)) return "unknown scope";
      }
      return "applies by path";
    }
    return { root, files: [...files.values()].map(source => ({
      ...source, status: applicability(source.file),
    })), entries };
  });
  return { projects, skipped, exclusions, target: options.explain ? target : undefined };
}
