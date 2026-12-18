import { statSync } from "node:fs";
import { relative } from "node:path";
import type { Source } from "./read.js";
import {
  clean,
  grouped,
  snapshot,
  key,
  remembered,
  advice,
  confidence,
  storage,
} from "./review.js";

type Finding = ReturnType<typeof snapshot>["list"][number];
function location(f: Finding) {
  return [f.a, f.b]
    .map((e) => clean(relative(process.cwd(), e.file)) + ":" + e.line)
    .join(" and ");
}
// Require a stable poll after writes. Never replace the last good baseline on a parse error.
export function monitor(
  discover: () => Source[],
  log: (s: string) => void = console.log,
  dir = storage(),
) {
  let previous: Map<string, Finding> | undefined,
    seen = "",
    applied = "",
    failure = "";
  return () => {
    try {
      const files = discover();
      const signature = JSON.stringify([
        files.map(({ file }) => {
          const s = statSync(file, { bigint: true });
          return [file, String(s.mtimeNs), String(s.ctimeNs), String(s.size)];
        }),
        [...remembered(dir)].sort(),
      ]);
      if (!failure && signature === applied) return;
      if (previous && signature !== seen) {
        seen = signature;
        return;
      }
      seen = signature;
      const ignored = remembered(dir);
      const list = snapshot(files).list.filter((f) => !ignored.has(key(f)));
      const current = new Map(list.map((f) => [key(f), f]));
      const added = list.filter((f) => !previous?.has(key(f)));
      const cleared = previous
        ? [...previous].filter(([k]) => !current.has(k)).map(([, f]) => f)
        : [];
      if (failure) log("Monitoring resumed.");
      if (!previous || added.length || cleared.length || failure) {
        log(
          (previous ? "Update" : "Baseline") +
            " | Files: " +
            files.length +
            " | Open: " +
            list.length +
            " | Groups: " +
            grouped(list).length,
        );
        for (const group of grouped(added)) {
          const f = group[0];
          log(
            (previous ? "NEW " : "") +
              f.type +
              " (" +
              group.length +
              ") | " +
              confidence(f) +
              " match | " +
              location(f),
          );
          log(advice(f));
        }
        for (const group of grouped(cleared))
          log(
            "CLEARED " +
              group[0].type +
              " (" +
              group.length +
              ") | " +
              location(group[0]),
          );
      }
      previous = current;
      applied = signature;
      failure = "";
    } catch (error) {
      const message = clean(
        error instanceof Error ? error.message : String(error),
      );
      if (message !== failure) log("Scan incomplete. Retrying. " + message);
      failure = message;
    }
  };
}
export function watch(discover: () => Source[], bell: boolean) {
  console.log(
    "Watching " +
      clean(process.cwd()) +
      " every 2 seconds. Ctrl+C stops monitoring.",
  );
  const tick = monitor(discover, (line) => {
    if (bell && line.startsWith("NEW ") && process.stdout.isTTY)
      process.stdout.write("\x07");
    console.log(line);
  });
  tick();
  const timer = setInterval(tick, 2000);
  process.once("SIGINT", () => clearInterval(timer));
}
