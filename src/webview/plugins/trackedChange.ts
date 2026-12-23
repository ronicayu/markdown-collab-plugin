// Turns one suggestion into what the document shows for it: the ranges to
// strike through and the new text to insert after each.
//
// The original and the proposal are Markdown source, while the document holds
// rendered text. Both sides are rendered and compared as styled words, so
// `**fast**` → `fast` counts as a change and unchanged words keep their
// formatting. Passages of several blocks are first lined up block by block
// (blockChange.ts). When the rendered original doesn't match the document's own
// text (raw HTML, say), the whole passage is struck through and the whole
// proposal is shown after it.
import type { Node as PmNode } from "prosemirror-model";
import { buildCommentBody, buildInlineMarkdown } from "../../webviewShared/commentUi";
import { tokenChanges, tokenize } from "../../webviewShared/wordDiff";
import { blocksOf, changeBlocks, childrenOf, type PlacedNode } from "./blockChange";

export interface Range {
  from: number;
  to: number;
}

export interface TrackedInsertion {
  pos: number;
  /** Words in a line, blocks on their own lines, or one more item or row of a list or table. */
  as: "inline" | "block" | "li" | "tr";
  render(): Node[];
}

export interface TrackedChange {
  deletions: Range[];
  insertions: TrackedInsertion[];
}

/** One word, space or punctuation mark, with the elements that style it (outermost first). */
interface StyledToken {
  text: string;
  key: string;
  wrap: Element[];
}

function styledToken(raw: string, wrap: Element[]): StyledToken {
  const text = /^\s+$/.test(raw) ? " " : raw;
  return { text, wrap, key: wrap.map((w) => (w.cloneNode(false) as Element).outerHTML).join("") + text };
}

/** A rendered fragment's tokens, or null when it holds something that isn't text. */
function tokensOf(root: Element): StyledToken[] | null {
  const out: StyledToken[] = [];
  const push = (raw: string, wrap: Element[]): void => {
    for (const t of tokenize(raw)) {
      if (/^\s+$/.test(t) && out[out.length - 1]?.text === " ") continue;
      out.push(styledToken(t, wrap));
    }
  };
  const walk = (node: Node, wrap: Element[]): boolean => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) push(child.textContent ?? "", wrap);
      else if (child instanceof HTMLBRElement) push(" ", wrap);
      else if (child instanceof HTMLImageElement || child instanceof HTMLHRElement) return false;
      else if (child instanceof Element && !walk(child, [...wrap, child])) return false;
    }
    return true;
  };
  return walk(root, []) ? out : null;
}

/** The document's characters in the range, whitespace collapsed as in `tokensOf`; null past an embedded node. */
function charsOf(doc: PmNode, { from, to }: Range): { text: string; starts: number[] } | null {
  let text = "";
  const starts: number[] = [];
  let plain = true;
  const push = (ch: string, pos: number): void => {
    const c = /\s/.test(ch) ? " " : ch;
    if (c === " " && text.endsWith(" ")) return;
    text += c;
    starts.push(pos);
  };
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isText) {
      const value = node.text ?? "";
      for (let i = Math.max(0, from - pos); i < Math.min(value.length, to - pos); i++) push(value[i], pos + i);
    } else if (node.type.name === "hardbreak") {
      push(" ", pos);
    } else if (node.isInline) {
      plain = false;
    }
    return true;
  });
  return plain ? { text, starts } : null;
}

function renderTokens(tokens: StyledToken[]): Node[] {
  const root = document.createElement("span");
  let open: Element[] = [];
  let into: Element = root;
  for (const t of tokens) {
    if (t.wrap.length !== open.length || t.wrap.some((w, i) => w !== open[i])) {
      open = t.wrap;
      into = root;
      for (const w of open) {
        const el = w.cloneNode(false) as Element;
        into.appendChild(el);
        into = el;
      }
    }
    into.appendChild(document.createTextNode(t.text));
  }
  return Array.from(root.childNodes);
}

/** Word-by-word change inside one text block, or null when the two sides can't be lined up. */
function wordChange(
  chars: { text: string; starts: number[] },
  end: number,
  original: StyledToken[],
  proposed: StyledToken[],
): TrackedChange | null {
  if (original.map((t) => t.text).join("") !== chars.text) return null;
  const changes = tokenChanges(
    original.map((t) => t.key),
    proposed.map((t) => t.key),
  );
  if (!changes || changes.length === 0) return null;

  const offsets = [0];
  for (const t of original) offsets.push(offsets[offsets.length - 1] + t.text.length);
  const startOf = (token: number): number => chars.starts[offsets[token]] ?? end;
  // Right after the previous character, not before the next one: the two
  // differ where a line break or collapsed whitespace sits between them.
  const endOf = (token: number): number => (token === 0 ? startOf(0) : chars.starts[offsets[token] - 1] + 1);

  const out: TrackedChange = { deletions: [], insertions: [] };
  for (const c of changes) {
    if (c.aTo > c.aFrom) out.deletions.push({ from: startOf(c.aFrom), to: endOf(c.aTo) });
    if (c.bTo > c.bFrom) {
      const added = proposed.slice(c.bFrom, c.bTo);
      out.insertions.push({ pos: endOf(c.aTo), as: "inline", render: () => renderTokens(added) });
    }
  }
  return out;
}

/** A Markdown source fragment's leading and trailing space, which rendering drops. */
function padded(source: string, tokens: StyledToken[] | null): StyledToken[] | null {
  if (!tokens) return null;
  const space = (): StyledToken => styledToken(" ", []);
  if (/^\s/.test(source) && tokens[0]?.text !== " ") tokens.unshift(space());
  if (/\s$/.test(source) && tokens[tokens.length - 1]?.text !== " ") tokens.push(space());
  return tokens;
}

/** The single paragraph or heading a source renders to, or null for anything else. */
function soleTextBlock(rendered: HTMLElement): Element | null {
  const only = rendered.children.length === 1 ? rendered.children[0] : null;
  return only && /^(P|H[1-6])$/.test(only.tagName) ? only : null;
}

/** One text block, word by word; or, when too little is shared, all of the old text and then all of the new. */
function textChange(doc: PmNode, range: Range, original: Element, proposed: Element): TrackedChange {
  const chars = charsOf(doc, range);
  const before = tokensOf(original);
  const after = tokensOf(proposed);
  const change = chars && before && after && wordChange(chars, range.to, before, after);
  if (change) return change;
  const added = proposed.textContent?.trim() || proposed.children.length > 0;
  return {
    deletions: range.to > range.from ? [range] : [],
    insertions: added
      ? [{ pos: range.to, as: "inline", render: () => Array.from(proposed.cloneNode(true).childNodes) }]
      : [],
  };
}

/** The passage lined up block by block, when it is a run of whole blocks at `depth`. */
function blockwise(doc: PmNode, range: Range, depth: number, original: Element[], proposed: Element[]): TrackedChange | null {
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  if (depth < 1 || depth > $from.depth) return null;
  if (doc.textBetween($from.start(depth), range.from) || doc.textBetween(range.to, $to.end(depth))) return null;
  const parent = $to.node(depth - 1);
  const blocks: PlacedNode[] = childrenOf(parent, $to.start(depth - 1)).slice($from.index(depth - 1), $to.index(depth - 1) + 1);
  // Some items of a longer list: the source renders to a list of their own.
  const items = parent.type.name === "bullet_list" || parent.type.name === "ordered_list";
  if (items && (original.length !== 1 || proposed.length !== 1 || original[0].tagName !== proposed[0].tagName)) return null;
  const change = items
    ? changeBlocks(blocks, blocksOf(original[0]), blocksOf(proposed[0]), (r, a, b) => textChange(doc, r, a, b))
    : changeBlocks(blocks, original, proposed, (r, a, b) => textChange(doc, r, a, b));
  return change && change.deletions.length + change.insertions.length > 0 ? change : null;
}

export function trackChange(doc: PmNode, ranges: Range[], original: string, proposed: string): TrackedChange {
  const from = Math.min(...ranges.map((r) => r.from));
  const to = Math.max(...ranges.map((r) => r.to));
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const oneBlock = $from.sameParent($to) && $from.parent.isTextblock;
  const deletions = ranges;
  if (proposed.trim() === "") return { deletions, insertions: [] };

  if (oneBlock) {
    const chars = charsOf(doc, { from, to });
    const was = soleTextBlock(buildCommentBody(original));
    const now = soleTextBlock(buildCommentBody(proposed));
    // Part of a sentence stays in the sentence even when it looks like a
    // block on its own ("1. ", "# "), as it does once accepted.
    const inline = $from.parentOffset > 0 && !/\n\s*\n/.test(proposed);
    if (chars && (inline || (was && now && was.tagName === now.tagName))) {
      const before = padded(original, tokensOf(inline ? buildInlineMarkdown(original) : was!));
      const after = padded(proposed, tokensOf(inline ? buildInlineMarkdown(proposed) : now!));
      const change = before && after && wordChange(chars, to, before, after);
      if (change) return change;
    }
    if (inline || (now?.tagName === "P" && (!was || was.tagName === "P"))) {
      const render = (): Node[] => Array.from((inline ? buildInlineMarkdown(proposed) : now!.cloneNode(true)).childNodes);
      return { deletions, insertions: [{ pos: to, as: "inline", render }] };
    }
  }

  // Below the last block of the passage — or below the whole list, quote or
  // table when the passage is all of it, and never between two table rows.
  let depth = oneBlock ? $to.depth : Math.min($from.sharedDepth(to) + 1, $to.depth);
  const fillsParent = (): boolean =>
    doc.textBetween($to.start(depth - 1), from) === "" && doc.textBetween(to, $to.end(depth - 1)) === "";
  const was = Array.from(buildCommentBody(original).children);
  const now = Array.from(buildCommentBody(proposed).children);
  for (;;) {
    const change = blockwise(doc, { from, to }, depth, was, now);
    if (change) return change;
    if (depth <= 1 || !((!oneBlock && $to.node(depth - 1).type.spec.tableRole) || fillsParent())) break;
    depth--;
  }
  return {
    deletions,
    insertions: [
      {
        pos: depth > 0 ? $to.after(depth) : to,
        as: "block",
        render: () => Array.from(buildCommentBody(proposed).childNodes),
      },
    ],
  };
}
