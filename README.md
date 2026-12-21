# Gavel

![Gavel, the instruction auditor: a gavel beside CLAUDE.md and AGENTS.md, with the tagline “Order in the repo.”](docs/assets/gavel-banner.gif)

[View the static banner](docs/assets/gavel-banner-still.png)

Gavel compares Markdown instructions across files. Run `scan` for a read-only report or `review` to work through the results in your terminal. Both run offline.

## Quick start

Use Node.js 24 or later. Run these commands from the repository root.

```sh
npm ci --ignore-scripts
npm run build
node dist/cli.js scan examples/project
```

The example forbids tabs in `AGENTS.md` and limits line length in `CLAUDE.md`. These rules work together, so the scan reports no matches.

```text
Files scanned: 2 | Candidates: 0 | Groups: 0
```

To try a contradiction, copy `examples/project` to a temporary directory. Add a new line with `- Always use tabs.` to the copy of `CLAUDE.md`. Run `gavel scan` in that directory after installing Gavel below.

## Use Gavel from any project

After building, package the local checkout and install the archive. The package is unpublished.

```sh
npm pack
npm install --global ./chgns-gavel-0.1.0-alpha.1.tgz
```

Open a terminal in the project you want to check. Run `gavel scan` for a report or `gavel review` for interactive decisions. If PowerShell blocks npm scripts, use `npm.cmd` and `gavel.cmd`. Rebuild and reinstall after updating the source.

## Watch a project

```sh
gavel watch --exclude-synced --bell
```

Gavel prints a baseline, then checks every two seconds while the terminal is open. After a change settles, it reports new or cleared matches with paths and line numbers. A cleared match may mean a file disappeared or you marked the pair intentional. Unchanged matches stay quiet. The optional bell depends on terminal settings.

Watch mode reads instructions without changing them. It omits instruction text from alerts and skips pairs you kept during review in this working directory. If a scan fails, Gavel retries and retains the previous results. Use Ctrl+C to stop. Run `gavel review --exclude-synced` in a second terminal to resolve findings while monitoring continues. The alias `gavel monitor` accepts the same options.

## Use Gavel in Claude Code or Codex

Run `gavel install-skills both` once for the current user, or replace `both` with `claude` or `codex`. This installs two Markdown skills per tool. Existing files are left alone. Start a new session in your project.

| Task | Claude Code | Codex |
| --- | --- | --- |
| Scan instructions | `/gavel` | `$gavel` |
| Discuss one finding at a time | `/gavel-review` | `$gavel-review` |

You can also ask your agent to run Gavel in the current project. The skills skip synced skills by default. They read the JSON report, so matching text and file paths enter the agent's context. Use a local terminal for private material. Chat decisions stay in the conversation. Use the terminal review command to apply edits or remember decisions.

## Inspect instruction coverage

Choose one discovery mode per scan. These commands leave instructions and Gavel state untouched.

```sh
gavel scan -i --exclude 'vendor' --exclude '**/generated' --inventory
gavel scan --full --inventory --json
gavel scan -a ./api ./web ./worker
gavel scan --explain ./src/index.ts
```

- `-i` or `--isolated` searches the current tree, including nested projects. It adds no inherited or global files.
- `-f` or `--full` searches local filesystems using Linux mount information or Windows drive letters through PowerShell. It runs with your current permissions. Network drives, unrecognized filesystem types, symbolic links and junctions are skipped. Windows volumes accessible only through junctions are outside coverage.
- `-a` or `--compare` lists each project's parsed entries missing from at least one other project. It compares field and text exactly. Check skipped locations before interpreting a missing entry.

Discovery recognizes `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md`, Claude rules and commands, and `SKILL.md` in Claude, Codex and agent skill directories. Gavel respects `CODEX_HOME` and `CLAUDE_CONFIG_DIR`. Coverage lists skips, including `.git`, `.gavel`, `node_modules` and unreadable paths. Each `--exclude` glob matches a basename, root-relative path or absolute path. Matching directories are pruned.

Use `--inventory` to list paths without reading instruction text. Use `--explain` to estimate scope from the target's ancestors and repository boundary. A nonempty Codex override replaces the regular file in the same directory. Inventory leaves override selection unknown because it skips content checks. Conditional rules and skill activation also have unknown scope. Discovery alone can't establish which files a running agent loaded. Candidate matches can span unrelated directories.

## Choose what to scan

Pass files or directories to limit the scan. Gavel looks for Markdown files inside directories. Add `--json` for structured output.

```sh
node dist/cli.js scan examples/project --json
```

With no paths, Gavel checks the current directory for `CLAUDE.md`, `CLAUDE.local.md`, and `AGENTS.md`. It also reads `CLAUDE.md`, skill definitions, rules, and commands under the project's `.claude` folder and your Claude configuration directory. The user directory defaults to `~/.claude` and respects `CLAUDE_CONFIG_DIR`.

Default discovery also checks parent directories for `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md` and `.claude/rules`. It stops before the home directory or filesystem root. It can cross repository boundaries.

Use `--no-parents` for the current directory and user settings, or `--project-only` to leave out user settings. Both flags work with automatic discovery. Add `--exclude-synced` to skip folders under `skills/synced`. Gavel groups matches by type and file pair. Use `scan --expand` for every match. JSON includes the full list.

Scan output includes instruction text. JSON also includes absolute paths, recommendations and a match label. Exact and normalized matches describe text comparisons. Similar wording and heuristic trigger overlap need closer inspection. These labels don't measure the probability of a conflict. Check output before sharing it.

## Review matches

Run `gavel review` in the temporary directory with the conflicting rules. On Windows you can use `gavel.cmd review`. Quit before confirming a deletion to leave the files unchanged.

Gavel shows totals, both locations and a suggestion. Enter a letter and press Enter.

- **e** expands a group for individual review.
- **a** keeps A and proposes deleting B. **b** does the reverse. Check the path and line before answering **y**. Each approved deletion takes effect immediately and triggers a rescan of the same files.
- **k** remembers an intentional match. A group requires confirmation. Review asks again when the instruction text changes. Read-only scans still report the match.
- **s** skips the current item or group for this run. **q** ends review. Previous decisions remain in effect.

Deletion is available only for simple, standalone rule lines. Synced files, skill metadata and complex Markdown require manual review. Check inherited paths carefully because edits there may affect other projects.

Run `gavel undo` from the same working directory to restore the last edit. Repeat for earlier edits. Gavel checks for changes before writing and refuses to restore over subsequent changes. Decision hashes and backups live in `~/.gavel/workspaces`, grouped by working directory. Backups contain the original and edited file contents. Keep that directory private.

## How to read a match

- **Contradiction** flags opposite instructions with the same wording after common directive words are removed.
- **Scope clash** flags a contradiction between user and project instructions during a default scan.
- **Duplicate** includes matching rules with different numeric values.
- **Name collision** means two skills share a normalized name.
- **Trigger overlap** means two skill descriptions share enough words to reach a cosine similarity of 0.75 using sets of words.

This early version compares separate files. It can miss paraphrases and flag rules that apply in different contexts. It doesn't determine which instruction takes precedence or predict which skill Claude will run. Explicit paths share one scope.

## Development

Run `npm test` for the synthetic examples, `npm run lint` for ESLint, and `npm run check` for TypeScript.

[MIT license](LICENSE)

### Move a Claude Code workflow to Codex (preview)

From the source project's root:

```sh
gavel export /path/outside/your/repo/workflow.json
```

In a terminal, pick project rules, personal rules, hook-review items, and
slash-command-review items. Choose all dates or files modified in the last
7, 30, or 90 days. This uses file modification time, not chat or command
history. For automation use `--include project,user,hooks,commands` and
`--since all|7d|30d|90d`.

If personal `~/.claude/CLAUDE.md` is a symlink, the interactive picker shows
its target and asks before reading it (default No). Automated exports and
exports with `--include` skip the link. Broken links and links through other
symlinks are skipped. Other selected items still export.

The pilot looks at root `CLAUDE.md`, project `.claude/CLAUDE.md`, and,
if selected, `~/.claude/CLAUDE.md`. It doesn't walk nested projects or expand
Markdown includes. Hook and command options only list local settings files and
top-level slash-command files to review; no config values, command bodies,
scripts, or secrets from those files are transferred. Select personal rules
to include personal checklist items. Rule text itself may be private: keep
the bundle outside Git and inspect it before sharing.

From the destination project's root:

```sh
gavel import /path/outside/your/repo/workflow.json
gavel import /path/outside/your/repo/workflow.json --apply
```

The first command previews the candidate and writes nothing. Review inherited
Claude-specific wording before enabling it in Codex. The second command
creates a new `AGENTS.md` only; if one already exists, merge the preview by
hand. For personal rules, add `--scope user` to preview and apply to the
already existing Codex home directory instead. Gavel never enables imported
hooks or slash commands. This does not update ChatGPT Projects or custom GPTs.
