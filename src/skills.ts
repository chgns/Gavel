import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
export function installSkills(
  target: string,
  home = homedir(),
  claude = process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
) {
  if (!["claude", "codex", "both"].includes(target))
    throw Error("Choose claude, codex or both.");
  const roots =
    target === "both"
      ? [claude, join(home, ".agents")]
      : [target === "claude" ? claude : join(home, ".agents")];
  for (const root of roots)
    for (const name of ["gavel", "gavel-review"]) {
      const dir = join(root, "skills", name);
      const file = join(dir, "SKILL.md");
      const text = readFileSync(
        new URL("../skills/" + name + "/SKILL.md", import.meta.url),
        "utf8",
      );
      if (existsSync(file)) {
        console.log(
          (readFileSync(file, "utf8") === text
            ? "Already installed: "
            : "Skipped existing skill: ") + file,
        );
        continue;
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, text, { flag: "wx" });
      console.log("Installed " + file);
    }
}
