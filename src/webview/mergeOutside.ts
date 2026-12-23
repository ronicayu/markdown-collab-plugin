// Puts a change made outside the editor (an agent, git, another window) into
// the document being typed in, without losing what hasn't reached the file.
//
// Three documents: `base`, the text both sides started from; the editor's own,
// which may hold newer typing; and `next`, the file now. Each side's changed
// top-level blocks are found against `base`. A block only the file changed is
// updated in place, as narrowly as possible, so the caret and everything
// around it stay put. A block only the editor changed is left alone. A block
// both changed takes both when they touched different parts of it; otherwise
// the file wins, and `lost` says so.
import { Fragment, type Node as PmNode } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { Transform } from "prosemirror-transform";
import { diffBlocks, markdownBlockNodes, type BlockChange } from "../collab/blockEdits";

export interface OutsideMerge {
  /** The end of the last change made to the document. */
  end: number;
  /** The document still holds typing the file doesn't have. */
  unsent: boolean;
  /** Typing gave way to the file's version of the same text. */
  lost: boolean;
}

interface Span {
  start: number;
  /** End in the old content. */
  endA: number;
  /** End in the new content. */
  endB: number;
}

/** The narrowest range that differs, or null when the two are equal. */
function narrow(a: Fragment, b: Fragment): Span | null {
  const start = a.findDiffStart(b);
  if (start === null) return null;
  let { a: endA, b: endB } = a.findDiffEnd(b)!;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  return { start, endA, endB };
}

/** `nodes` with every block that `base` also has replaced by base's own object, which is what `diffBlocks` compares. */
function sharing(base: readonly PmNode[], nodes: readonly PmNode[]): PmNode[] {
  const byText = new Map<string, PmNode[]>();
  for (const node of base) {
    const alike = byText.get(node.textContent);
    if (alike) alike.push(node);
    else byText.set(node.textContent, [node]);
  }
  return nodes.map((node) => {
    const alike = byText.get(node.textContent);
    const at = alike?.findIndex((b) => b.eq(node)) ?? -1;
    return at < 0 ? node : alike!.splice(at, 1)[0]!;
  });
}

const sizeOf = (nodes: readonly PmNode[]): number => nodes.reduce((sum, n) => sum + n.nodeSize, 0);

/** Whether two changes touch the same blocks: ranges that intersect, or insertions at one place. */
function meet(a: BlockChange<PmNode>, b: BlockChange<PmNode>): boolean {
  if (a.from === a.to && b.from === b.to) return a.from === b.from;
  return a.from < b.to && b.from < a.to;
}

/**
 * Bring `tr` (on the editor's document) to `next` merged with the typing since
 * `base`. `bare` drops the attributes the editor fills in itself.
 */
export function mergeOutside(
  tr: Transaction,
  base: PmNode,
  next: PmNode,
  bare: (doc: PmNode) => PmNode,
): OutsideMerge {
  const was = markdownBlockNodes(bare(base));
  const here = markdownBlockNodes(bare(tr.doc));
  const there = markdownBlockNodes(bare(next));
  const eq = (a: PmNode, b: PmNode): boolean => a.eq(b);
  const local = diffBlocks(was, sharing(was, here), eq);
  const outside = diffBlocks(was, sharing(was, there), eq);
  if (outside.length === 0) return { end: 0, unsent: local.length > 0, lost: false };

  // Changes that touch the same blocks are settled together.
  interface Group {
    from: number;
    to: number;
    local: BlockChange<PmNode>[];
    outside: BlockChange<PmNode>[];
  }
  const groups: Group[] = outside.map((c) => ({ from: c.from, to: c.to, local: [], outside: [c] }));
  for (const mine of local) {
    const hit = groups.filter((g) => [...g.outside, ...g.local].some((c) => meet(c, mine)));
    if (hit.length === 0) continue;
    const [first, ...rest] = hit as [Group, ...Group[]];
    first.local.push(mine);
    for (const g of rest) {
      first.local.push(...g.local);
      first.outside.push(...g.outside);
      groups.splice(groups.indexOf(g), 1);
    }
    first.from = Math.min(first.from, mine.from, ...rest.map((g) => g.from));
    first.to = Math.max(first.to, mine.to, ...rest.map((g) => g.to));
  }

  /** What one side has in place of base blocks `[from, to)`. */
  const versionOf = (g: Group, changes: BlockChange<PmNode>[]): PmNode[] => {
    const out: PmNode[] = [];
    let at = g.from;
    for (const c of [...changes].sort((a, b) => a.from - b.from)) {
      out.push(...was.slice(at, c.from), ...c.nodes);
      at = c.to;
    }
    return [...out, ...was.slice(at, g.to)];
  };
  /** Where base block `index` starts in the editor's document. */
  const startOf = (g: Group): number => {
    let pos = sizeOf(was.slice(0, g.from));
    for (const c of local) {
      if (g.local.includes(c) || c.to > g.from) continue;
      pos += sizeOf(c.nodes) - sizeOf(was.slice(c.from, c.to));
    }
    return pos;
  };

  let lost = false;
  let end: number | null = null;
  // Last first, so the positions of the ones before it stay as computed.
  groups.sort((a, b) => b.from - a.from || b.to - a.to);
  groups.forEach((g) => {
    const pos = startOf(g);
    const mine = Fragment.from(versionOf(g, g.local));
    const theirs = Fragment.from(versionOf(g, g.outside));
    if (g.local.length > 0 && mine.eq(theirs)) return;
    const stepsBefore = tr.steps.length;
    let done = pos;
    const settle = (): void => {
      if (end === null) end = done;
      else for (const s of tr.steps.slice(stepsBefore)) end = s.getMap().map(end);
    };
    const apply = (from: number, to: number, content: Fragment, a: number, b: number, landed: (doc: PmNode) => boolean): boolean => {
      try {
        const slice = tr.doc.type.create(null, content).slice(a, b);
        const probe = new Transform(tr.doc).replace(from, to, slice);
        if (!landed(probe.doc)) return false;
        for (const step of probe.steps) tr.step(step);
        done = from + (b - a);
        return true;
      } catch {
        return false;
      }
    };

    if (g.local.length > 0 && mine.childCount === 1 && theirs.childCount === 1 && g.to - g.from === 1) {
      const old = Fragment.from(was[g.from]!);
      const typed = narrow(old, mine);
      const wrote = narrow(old, theirs);
      if (typed && wrote && (wrote.endA <= typed.start || wrote.start >= typed.endA)) {
        const shift = wrote.start >= typed.endA ? typed.endB - typed.endA : 0;
        const ok = apply(pos + wrote.start + shift, pos + wrote.endA + shift, theirs, wrote.start, wrote.endB, (doc) => {
          const block = doc.nodeAt(pos);
          block?.check();
          return block?.nodeSize === mine.size + (wrote.endB - wrote.endA) && doc.childCount === tr.doc.childCount;
        });
        if (ok) {
          settle();
          return;
        }
      }
    }

    // Both added something at the same place: keep both.
    if (g.from === g.to && g.local.length > 0) {
      tr.insert(pos + mine.size, theirs);
      done = pos + mine.size + theirs.size;
      settle();
      return;
    }

    if (g.local.length > 0) lost = true;
    const span = narrow(mine, theirs);
    if (span) {
      const landed = (doc: PmNode): boolean => bare(doc).slice(pos, pos + theirs.size).content.eq(theirs);
      if (!apply(pos + span.start, pos + span.endA, theirs, span.start, span.endB, landed)) {
        tr.replaceWith(pos, pos + mine.size, theirs);
        done = pos + theirs.size;
      }
    }
    settle();
  });
  return { end: end ?? 0, unsent: !sameBlocks(bare(tr.doc), there), lost };
}

function sameBlocks(doc: PmNode, blocks: readonly PmNode[]): boolean {
  const mine = markdownBlockNodes(doc);
  return mine.length === blocks.length && mine.every((n, i) => n.eq(blocks[i]!));
}
