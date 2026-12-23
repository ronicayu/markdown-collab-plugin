// Colors for fenced code. Decorations only, so nothing reaches the markdown.
import { common, createLowlight } from "lowlight";
import type { Node as PmDocNode } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

interface Token {
  from: number;
  to: number;
  className: string;
}

interface HastNode {
  type: string;
  value?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

/** Longer blocks stay plain: they are colored again on every keystroke in them. */
const MAX_LENGTH = 20_000;

const lowlight = createLowlight(common);
const cache = new WeakMap<PmDocNode, Token[]>();

export function codeTokens(language: string, text: string): Token[] {
  const lang = language.trim().split(/[\s{,]/)[0].toLowerCase();
  if (!lang || text.length > MAX_LENGTH || !lowlight.registered(lang)) return [];
  const tokens: Token[] = [];
  let at = 0;
  const walk = (nodes: HastNode[], classes: string): void => {
    for (const n of nodes) {
      if (n.type === "text") {
        const end = at + (n.value ?? "").length;
        if (classes && end > at) tokens.push({ from: at, to: end, className: classes });
        at = end;
      } else {
        walk(n.children ?? [], [classes, ...(n.properties?.className ?? [])].filter(Boolean).join(" "));
      }
    }
  };
  walk(lowlight.highlight(lang, text).children as HastNode[], "");
  return tokens;
}

function tokensOf(node: PmDocNode): Token[] {
  let tokens = cache.get(node);
  if (!tokens) {
    tokens = codeTokens(String(node.attrs.language ?? ""), node.textContent);
    cache.set(node, tokens);
  }
  return tokens;
}

function codeBlocks(doc: PmDocNode): Array<{ node: PmDocNode; pos: number }> {
  const found: Array<{ node: PmDocNode; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "code_block") found.push({ node, pos });
    return !node.isTextblock;
  });
  return found;
}

const decorate = (node: PmDocNode, pos: number): Decoration[] =>
  tokensOf(node).map((t) => Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: t.className }));

export function makeCodeHighlightPlugin(): Plugin<DecorationSet> {
  const key = new PluginKey<DecorationSet>("mdc-code-highlight");
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_config, state) =>
        DecorationSet.create(state.doc, codeBlocks(state.doc).flatMap(({ node, pos }) => decorate(node, pos))),
      apply(tr, old) {
        if (!tr.docChanged) return old;
        const before = new Set(codeBlocks(tr.before).map((b) => b.node));
        let set = old.map(tr.mapping, tr.doc);
        for (const { node, pos } of codeBlocks(tr.doc)) {
          const there = set.find(pos + 1, pos + node.nodeSize - 1);
          // A replaced range can put the very same node back without its colors.
          if (before.has(node) && there.length === tokensOf(node).length) continue;
          set = set.remove(there).add(tr.doc, decorate(node, pos));
        }
        return set;
      },
    },
    props: { decorations: (state) => key.getState(state) },
  });
}
