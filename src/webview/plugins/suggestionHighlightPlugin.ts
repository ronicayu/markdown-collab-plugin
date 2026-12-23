// Shows each pending suggestion in the document as a tracked change: the old
// words struck through, the new ones after them (trackedChange.ts works out
// which). All of it is decorations, so none of it is ever part of the document
// or the file. The anchored text is located the way `makeAnchorHighlightPlugin` (client.ts) locates a comment thread's — same
// locate-by-text-and-ordinal approach, same rendered-text↔PM-position mapper,
// a sibling PluginKey so its decoration set is independent, and a distinct
// class so the two never look alike (`mc-hl--suggestion` is the review view's
// name for this; `mdc-` is this view's prefix throughout).
//
// Deliberately NOT folded into makeAnchorHighlightPlugin: a second,
// independent plugin keeps the two decoration sets (and their refreshes)
// apart.
//
// In read-only mode client.ts passes a `place` function, and suggestions are
// placed by source position exactly as threads are: the text-and-ordinal search
// below can land on the wrong occurrence. Edit mode keeps the search.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PmDocNode } from "prosemirror-model";
import { locateAnchorInLiveText, locateNthOccurrence } from "../../collab/liveAnchorLocator";
import { renderedRangeToPmRange, renderedTextOf, type DocLike } from "../../collab/pmPositionMapper";
import { trackChange, type TrackedInsertion } from "./trackedChange";

/** The subset of `SuggestionSummary` (client.ts) this plugin needs. */
export interface SuggestionAnchorLike {
  anchorId: string;
  original: string;
  proposed: string;
  anchor: { text: string; contextBefore: string; contextAfter: string };
  anchorOrdinal: number;
  /** The anchored span in prose offsets; -1 (or absent) when unanchored. */
  proseStart?: number;
  proseEnd?: number;
}

/** Editor ranges for one suggestion's anchored text — empty when it can't be placed. */
export type PlaceSuggestion = (doc: DocLike, suggestion: SuggestionAnchorLike) => Array<{ from: number; to: number }>;

export const SUGGESTION_HIGHLIGHT_KEY = new PluginKey("mdc-suggestion-highlight");

/** Edit mode's placement: find the anchored occurrence of the text. */
function locateByText(doc: DocLike, haystack: string, s: SuggestionAnchorLike): Array<{ from: number; to: number }> {
  const rendered =
    s.anchorOrdinal >= 0
      ? locateNthOccurrence(haystack, s.anchor.text, s.anchorOrdinal)
      : locateAnchorInLiveText(haystack, s.anchor);
  if (!rendered) return [];
  const pmRange = renderedRangeToPmRange(doc, rendered.start, rendered.end);
  return pmRange ? [pmRange] : [];
}

function insertionDom(id: string, insertion: TrackedInsertion, current: boolean): HTMLElement {
  const { as } = insertion;
  const el = document.createElement(as === "li" || as === "tr" ? as : "ins");
  el.className = `mdc-suggest-ins mdc-suggest-ins--${as}`;
  el.classList.toggle("mdc-suggest--current", current);
  el.dataset.suggestionId = id;
  el.contentEditable = "false";
  el.append(...insertion.render());
  return el;
}

/** Where the buttons go when they don't fit in the margin; as tall as they are then, else empty. */
function suggestionSpace(): HTMLElement {
  const el = document.createElement("div");
  el.className = "mdc-suggest-space";
  el.contentEditable = "false";
  return el;
}

function buildSuggestionDecorations(
  doc: PmDocNode,
  suggestions: readonly SuggestionAnchorLike[],
  currentId: string | null,
  place: PlaceSuggestion | undefined,
): DecorationSet {
  if (suggestions.length === 0) return DecorationSet.empty;
  const haystack = place ? "" : renderedTextOf(doc);
  const decos: Decoration[] = [];
  for (const s of suggestions) {
    const ranges = place ? place(doc, s) : locateByText(doc, haystack, s);
    if (ranges.length === 0) continue;
    const id = s.anchorId;
    const current = id === currentId;
    for (const r of ranges) {
      decos.push(Decoration.inline(r.from, r.to, { class: "mdc-anchor-highlight--suggestion", "data-suggestion-id": id }, { id }));
    }
    const change = trackChange(doc, ranges, s.original, s.proposed);
    const struck = current ? "mdc-suggest-del mdc-suggest--current" : "mdc-suggest-del";
    for (const d of change.deletions) {
      decos.push(Decoration.inline(d.from, d.to, { nodeName: "del", class: struck }, { id }));
    }
    change.insertions.forEach((insertion, i) => {
      decos.push(
        Decoration.widget(insertion.pos, () => insertionDom(id, insertion, current), {
          side: 1,
          marks: [],
          ignoreSelection: true,
          key: `${id}:${i}:${current}:${insertion.as}:${s.proposed}`,
        }),
      );
    });
    if (current) {
      const end = doc.resolve(Math.max(...ranges.map((r) => r.to)));
      decos.push(
        Decoration.widget(end.depth > 0 ? end.after(1) : end.pos, suggestionSpace, {
          side: 2,
          ignoreSelection: true,
          key: `${id}:space`,
        }),
      );
    }
  }
  return DecorationSet.create(doc, decos);
}

/**
 * `getSuggestions` is read fresh on every (re)build — the plugin never caches
 * the list itself, so client.ts owns when a stale list would show wrong
 * highlights (same contract as `makeAnchorHighlightPlugin`/`sidebarState.comments`).
 * `place`, when given, replaces the text search (read-only mode).
 */
export function makeSuggestionHighlightPlugin(
  getSuggestions: () => readonly SuggestionAnchorLike[],
  getCurrent: () => string | null,
  place?: PlaceSuggestion,
): Plugin {
  return new Plugin({
    key: SUGGESTION_HIGHLIGHT_KEY,
    state: {
      init: (_cfg, state) => buildSuggestionDecorations(state.doc, getSuggestions(), getCurrent(), place),
      apply: (tr, old) => {
        const meta = tr.getMeta(SUGGESTION_HIGHLIGHT_KEY);
        if (meta?.refresh) return buildSuggestionDecorations(tr.doc, getSuggestions(), getCurrent(), place);
        return old.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations(state) {
        return SUGGESTION_HIGHLIGHT_KEY.getState(state) as DecorationSet | undefined;
      },
    },
  });
}
