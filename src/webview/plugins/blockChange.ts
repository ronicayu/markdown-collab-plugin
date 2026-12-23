// A suggestion that spans whole blocks, lined up block by block: unchanged
// paragraphs, list items and table rows stay unmarked, changed ones are
// compared word by word in place, and only added or removed ones are shown
// whole.
//
// Three trees are walked together: the document's nodes (for positions), the
// rendered original (which must have the same shape) and the rendered proposal.
import type { Node as PmNode } from "prosemirror-model";
import { diffRuns, tokenize } from "../../webviewShared/wordDiff";
import type { Range, TrackedChange, TrackedInsertion } from "./trackedChange";

export interface PlacedNode {
  node: PmNode;
  pos: number;
}

/** Marks up one text block, given the range of its content. */
export type TextChange = (range: Range, original: Element, proposed: Element) => TrackedChange;

const TAGS: Record<string, string> = {
  paragraph: "P",
  bullet_list: "UL",
  ordered_list: "OL",
  list_item: "LI",
  blockquote: "BLOCKQUOTE",
  code_block: "PRE",
  hr: "HR",
  table: "TABLE",
  table_header_row: "TR",
  table_row: "TR",
  table_header: "TH",
  table_cell: "TD",
};

const tagOf = (node: PmNode): string | undefined =>
  node.type.name === "heading" ? `H${node.attrs.level}` : TAGS[node.type.name];

const BLOCK_TAGS = new Set(["P", "UL", "OL", "BLOCKQUOTE", "PRE", "HR", "TABLE", "H1", "H2", "H3", "H4", "H5", "H6"]);

/** An element's child blocks. A tight list item holds bare text, which the document wraps in a paragraph. */
export function blocksOf(el: Element): Element[] {
  if (el.tagName === "TABLE") return Array.from(el.querySelectorAll("tr"));
  if (el.tagName === "TR" || el.tagName === "UL" || el.tagName === "OL") return Array.from(el.children);
  const out: Element[] = [];
  let text: Element | null = null;
  for (const child of Array.from(el.childNodes)) {
    if (child instanceof Element && BLOCK_TAGS.has(child.tagName)) {
      out.push(child);
      text = null;
    } else if (text || child.textContent?.trim()) {
      if (!text) out.push((text = document.createElement("p")));
      text.appendChild(child.cloneNode(true));
    }
  }
  return out;
}

const isTextBlock = (el: Element): boolean => /^(P|H[1-6]|TH|TD)$/.test(el.tagName);
const isLeaf = (el: Element): boolean => isTextBlock(el) || el.tagName === "PRE" || el.tagName === "HR";

/** Equal for blocks that read the same, whatever the spacing of the source. */
function keyOf(el: Element): string {
  if (isTextBlock(el)) return `<${el.tagName}>${el.innerHTML.trim()}`;
  if (isLeaf(el)) return el.outerHTML;
  return `<${el.tagName} ${el.getAttribute("start") ?? ""}>${blocksOf(el).map(keyOf).join("")}</>`;
}

/** Shared words over all words, 0 to 1. */
function likeness(a: Element, b: Element): number {
  if (a.tagName !== b.tagName) return 0;
  const words = (el: Element): string[] => tokenize(el.textContent ?? "").filter((t) => t.trim() !== "");
  const [wa, wb] = [words(a), words(b)];
  const left = new Map<string, number>();
  for (const w of wa) left.set(w, (left.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) {
    const n = left.get(w) ?? 0;
    if (n === 0) continue;
    shared++;
    left.set(w, n - 1);
  }
  return (2 * shared) / Math.max(wa.length + wb.length, 1);
}

const LIKE_ENOUGH = 0.4;
/** Past this many comparisons, blocks are paired by order alone. */
const MAX_PAIRINGS = 2500;

/** Which old block became which new one, in order, by the most words in common. */
function pairUp(a: Element[], b: Element[]): Array<[number, number]> {
  if (a.length === b.length && (a.length === 1 || a.length * b.length > MAX_PAIRINGS)) {
    return a.flatMap((el, i): Array<[number, number]> => (el.tagName === b[i].tagName ? [[i, i]] : []));
  }
  if (a.length * b.length > MAX_PAIRINGS) return [];
  const like = a.map((x) => b.map((y) => likeness(x, y)));
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const pairScore = (i: number, j: number): number =>
    like[i][j] >= LIKE_ENOUGH ? like[i][j] + best[i + 1][j + 1] : -1;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], pairScore(i, j));
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (best[i][j] === pairScore(i, j)) pairs.push([i++, j++]);
    else if (best[i][j] === best[i + 1][j]) i++;
    else j++;
  }
  return pairs;
}

export function childrenOf(node: PmNode, contentStart: number): PlacedNode[] {
  const out: PlacedNode[] = [];
  node.forEach((child, offset) => out.push({ node: child, pos: contentStart + offset }));
  return out;
}

const spanOf = ({ node, pos }: PlacedNode): Range => ({ from: pos, to: pos + node.nodeSize });

function inserted(els: Element[], pos: number): TrackedInsertion[] {
  const tag = els[0]?.tagName;
  if (tag === "LI" || tag === "TR") {
    return els.map((el) => ({ pos, as: tag === "LI" ? "li" : "tr", render: () => Array.from(el.cloneNode(true).childNodes) }));
  }
  return els.length ? [{ pos, as: "block", render: () => els.map((el) => el.cloneNode(true)) }] : [];
}

/** One block that changed; null when it can only be shown replaced whole. */
function changeWithin(at: PlacedNode, original: Element, proposed: Element, text: TextChange): TrackedChange | null {
  if (isTextBlock(original)) {
    // A table cell holds a paragraph.
    const inner = at.node.isTextblock ? at : childrenOf(at.node, at.pos + 1)[0];
    if (!inner?.node.isTextblock) return null;
    return text({ from: inner.pos + 1, to: inner.pos + 1 + inner.node.content.size }, original, proposed);
  }
  if (isLeaf(original)) return null;
  const [was, now] = [blocksOf(original), blocksOf(proposed)];
  // A column came or went: rows can't be compared cell by cell.
  if (original.tagName === "TR" && was.length !== now.length) return null;
  if (original.tagName === "TABLE" && blocksOf(was[0]).length !== blocksOf(now[0]).length) return null;
  const change = changeBlocks(childrenOf(at.node, at.pos + 1), was, now, text);
  return change && change.deletions.length + change.insertions.length > 0 ? change : null;
}

/** Null when the document's blocks aren't the ones the original renders to. */
export function changeBlocks(
  blocks: PlacedNode[],
  original: Element[],
  proposed: Element[],
  text: TextChange,
): TrackedChange | null {
  if (blocks.length === 0 || blocks.length !== original.length) return null;
  if (blocks.some(({ node }, i) => tagOf(node) !== original[i].tagName)) return null;

  const out: TrackedChange = { deletions: [], insertions: [] };
  const insertBefore = (index: number, els: Element[]): void => {
    out.insertions.push(...inserted(els, index === 0 ? blocks[0].pos : spanOf(blocks[index - 1]).to));
  };
  const replaceRun = (i0: number, i1: number, j0: number, j1: number): void => {
    const cells = original[i0]?.tagName === "TH" || original[i0]?.tagName === "TD";
    const pairs = cells
      ? original.slice(i0, i1).map((_, k): [number, number] => [k, k])
      : pairUp(original.slice(i0, i1), proposed.slice(j0, j1));
    let i = i0;
    let j = j0;
    for (const [pi, pj] of [...pairs, [i1 - i0, j1 - j0] as [number, number]]) {
      const [toI, toJ] = [i0 + pi, j0 + pj];
      while (i < toI) out.deletions.push(spanOf(blocks[i++]));
      insertBefore(i, proposed.slice(j, toJ));
      j = toJ;
      if (toI === i1) break;
      const within = changeWithin(blocks[i], original[i], proposed[j], text);
      if (within) {
        out.deletions.push(...within.deletions);
        out.insertions.push(...within.insertions);
      } else {
        out.deletions.push(spanOf(blocks[i]));
        insertBefore(i + 1, [proposed[j]]);
      }
      i++;
      j++;
    }
  };

  let i = 0;
  let j = 0;
  let [i0, j0] = [0, 0];
  for (const run of [...diffRuns(original.map(keyOf), proposed.map(keyOf)), { kind: "equal" as const, count: 0 }]) {
    if (run.kind === "equal") {
      if (i > i0 || j > j0) replaceRun(i0, i, j0, j);
      i0 = i += run.count;
      j0 = j += run.count;
    } else if (run.kind === "del") i += run.count;
    else j += run.count;
  }
  return out;
}
