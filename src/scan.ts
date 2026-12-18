import type { Entry } from "./read.js";
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_+#.-]+/gu, " ")
    .trim()
    .replace(/[.]+$/, "");
function rule(text: string) {
  const match = (normalize(text) || text).match(
    /^(?:(?:you|we) )?(?:(?:must|should) )?(?:(never|do not|not|avoid|don t|always|prefer) )?(.+)$/,
  )!;
  return {
    negative: ["never", "do not", "not", "avoid", "don t"].includes(match[1]),
    topic: match[2],
  };
}
function similarity(a: string, b: string) {
  const words = (s: string) =>
    new Set(
      normalize(s)
        .split(" ")
        .filter(
          (w) =>
            ![
              "the",
              "a",
              "an",
              "to",
              "for",
              "and",
              "when",
              "this",
              "use",
              "skill",
            ].includes(w),
        ),
    );
  const left = words(a),
    right = words(b);
  return (
    [...left].filter((w) => right.has(w)).length /
    Math.sqrt(left.size * right.size)
  );
}
function compare(a: Entry, b: Entry) {
  if (a.field === "name")
    return normalize(a.text) === normalize(b.text) ? "name collision" : null;
  if (a.field === "description")
    return similarity(a.text, b.text) >= 0.75 ? "trigger overlap" : null;
  const x = rule(a.text),
    y = rule(b.text);
  if (x.topic === y.topic && x.negative !== y.negative)
    return a.scope !== b.scope ? "scope clash" : "contradiction";
  if (x.negative !== y.negative) return null;
  if (x.topic === y.topic) return "duplicate";
  if (x.topic.replace(/\d+/g, "#") === y.topic.replace(/\d+/g, "#"))
    return "duplicate";
  return null;
}
export function scan(entries: Entry[]) {
  const findings = [];
  const groups = new Map<string, Entry[]>();
  for (const b of entries) {
    const key =
      b.field === "rule"
        ? "rule:" + rule(b.text).topic.replace(/\d+/g, "#")
        : b.field === "name"
          ? "name:" + normalize(b.text)
          : "description";
    const group = groups.get(key) ?? [];
    for (const a of group) {
      if (a.file === b.file) continue;
      const type = compare(a, b);
      if (type) findings.push({ type, a, b });
    }
    group.push(b);
    groups.set(key, group);
  }
  return findings;
}
