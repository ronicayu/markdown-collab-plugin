// A three-way merge of Markdown source, for a file that changed on disk while
// the document held unsaved edits. Lines first; inside a line both sides
// changed, words, since a Markdown paragraph is usually one long line and a
// review puts its markers into the paragraph being typed in.
import { diffBlocks, type BlockChange } from "./blockEdits";
import { tokenize } from "../webviewShared/wordDiff";

type Change = BlockChange<string>;

/** Ranges that intersect, or insertions at one place. */
function meet(a: Change, b: Change): boolean {
  if (a.from === a.to && b.from === b.to) return a.from === b.from;
  return a.from < b.to && b.from < a.to;
}

const equal = (a: Change, b: Change): boolean =>
  a.from === b.from && a.to === b.to && a.nodes.length === b.nodes.length && a.nodes.every((n, i) => n === b.nodes[i]);

const isRecord = (line: string): boolean => /^<!--mc:[ts] /.test(line);

function merge(
  base: readonly string[],
  ours: readonly string[],
  theirs: readonly string[],
  settle: (a: Change, b: Change) => Change | null,
): string[] | null {
  const same = (a: string, b: string): boolean => a === b;
  const mine = diffBlocks(base, ours, same);
  const outside = diffBlocks(base, theirs, same);
  const changes: Change[] = [];
  const settled = new Set<Change>();
  for (const change of mine) {
    const hits = outside.filter((o) => meet(change, o));
    if (hits.length === 0) {
      changes.push(change);
      continue;
    }
    const [hit] = hits;
    if (hits.length > 1 || !hit || settled.has(hit)) return null;
    const both = equal(change, hit) ? change : settle(change, hit);
    if (!both) return null;
    settled.add(hit);
    changes.push(both);
  }
  changes.push(...outside.filter((o) => !settled.has(o)));
  changes.sort((a, b) => a.from - b.from || a.to - b.to);
  const out: string[] = [];
  let at = 0;
  for (const c of changes) {
    for (; at < c.from; at++) out.push(base[at]!);
    out.push(...c.nodes);
    at = c.to;
  }
  for (; at < base.length; at++) out.push(base[at]!);
  return out;
}

/** `ours` and `theirs`, both made from `base`, as one text; null when they changed the same words. */
export function mergeText(base: string, ours: string, theirs: string): string | null {
  const lines = base.split("\n");
  const merged = merge(lines, ours.split("\n"), theirs.split("\n"), (a, b) => {
    // Two new threads or suggestions, each on its own line.
    if (a.from === a.to && b.from === b.to && [...a.nodes, ...b.nodes].every(isRecord)) {
      return { ...a, nodes: [...a.nodes, ...b.nodes] };
    }
    if (a.from !== b.from || a.to !== b.to || a.to - a.from !== 1 || a.nodes.length !== 1 || b.nodes.length !== 1) return null;
    // A thread's line is JSON: half of each side's could be neither's.
    const line = lines[a.from]!;
    if (isRecord(line)) return null;
    const words = merge(tokenize(line), tokenize(a.nodes[0]!), tokenize(b.nodes[0]!), () => null);
    return words && { ...a, nodes: [words.join("")] };
  });
  return merged && merged.join("\n");
}
