import { describe, expect, it } from "vitest";
import { defaultMarkdownParser, defaultMarkdownSerializer } from "prosemirror-markdown";
import type { Node } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { mergeOutside } from "../webview/mergeOutside";

const doc = (md: string): Node => defaultMarkdownParser.parse(md);

/** The editor on `base`, with `mine` typed over it and the caret after `caret`; then the file becomes `file`. */
function merge(base: string, mine: string, file: string, caret?: string) {
  const start = doc(base);
  let state = EditorState.create({ doc: start });
  const typed = doc(mine);
  const from = start.content.findDiffStart(typed.content);
  if (from !== null) {
    // Shares the untouched blocks with `base`, as typing does.
    const blocks: Node[] = [];
    typed.forEach((n) => {
      let same: Node | null = null;
      start.forEach((b) => (same ??= b.eq(n) ? b : null));
      blocks.push(same ?? n);
    });
    state = state.apply(state.tr.replaceWith(0, start.content.size, blocks));
  }
  if (caret) {
    let at = -1;
    state.doc.descendants((n, pos) => {
      const i = n.isText ? n.text!.indexOf(caret) : -1;
      if (i >= 0) at = pos + i + caret.length;
    });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
  }
  const tr = state.tr;
  const result = mergeOutside(tr, start, doc(file), (d) => d);
  tr.doc.check();
  const $caret = tr.selection.$from;
  return {
    ...result,
    text: defaultMarkdownSerializer.serialize(tr.doc),
    before: $caret.parent.textBetween(0, $caret.parentOffset),
  };
}

const DOC = "# Title\n\nOne two three.\n\nMiddle.\n\nLast one here.";

describe("mergeOutside", () => {
  it("takes the file's text when nothing was typed", () => {
    const file = "# Title!\n\nOne two three.\n\nNew.\n\nMiddle.\n\nLast here.";
    expect(merge(DOC, DOC, file)).toMatchObject({ text: file, unsent: false, lost: false });
  });

  it("keeps the caret between two outside changes, one above and one below", () => {
    const r = merge(DOC, DOC, DOC.replace("One", "Won").replace("Last", "Final"), "Midd");
    expect(r.before).toBe("Midd");
  });

  it("keeps typing in another block, with the caret where it was", () => {
    const r = merge(DOC, DOC.replace("three.", "three. More"), DOC.replace("Last", "Final"), "three. More");
    expect(r).toMatchObject({
      text: DOC.replace("three.", "three. More").replace("Last", "Final"),
      before: "One two three. More",
      unsent: true,
      lost: false,
    });
  });

  it("keeps both when they changed different parts of one paragraph, whichever comes first", () => {
    const both = DOC.replace("One two three.", "Won two three. More");
    expect(merge(DOC, DOC.replace("three.", "three. More"), DOC.replace("One", "Won"), "More")).toMatchObject({
      text: both,
      before: "Won two three. More",
      lost: false,
    });
    expect(merge(DOC, DOC.replace("One", "Won"), DOC.replace("three.", "three. More"), "Won")).toMatchObject({
      text: both,
      before: "Won",
      lost: false,
    });
  });

  it("lets the file win where both changed the same words, and says so", () => {
    const file = DOC.replace("two", "2");
    expect(merge(DOC, DOC.replace("two", "zwei"), file)).toMatchObject({ text: file, unsent: false, lost: true });
  });

  it("has nothing left to send when the file already holds what was typed", () => {
    const same = DOC.replace("two", "2");
    expect(merge(DOC, same, same)).toMatchObject({ text: same, unsent: false, lost: false });
  });

  it("follows blocks the other side added, removed or split", () => {
    const mine = DOC.replace("Middle.", "Mid\n\ndle.");
    const file = DOC.replace("# Title\n\n", "# Title\n\nIntro.\n\n").replace("\n\nLast one here.", "");
    expect(merge(DOC, mine, file)).toMatchObject({
      text: "# Title\n\nIntro.\n\nOne two three.\n\nMid\n\ndle.",
      unsent: true,
      lost: false,
    });
  });

  it("keeps both paragraphs added at the same place", () => {
    expect(merge(DOC, `${DOC}\n\nMine.`, `${DOC}\n\nTheirs.`)).toMatchObject({
      text: `${DOC}\n\nMine.\n\nTheirs.`,
      unsent: true,
      lost: false,
    });
  });

  it("changes nothing when the file didn't change", () => {
    const mine = DOC.replace("two", "2");
    expect(merge(DOC, mine, DOC)).toMatchObject({ text: mine, unsent: true, lost: false });
  });

  it("updates only the item that changed, in a list being typed in", () => {
    const list = "* one\n\n* two\n\n* three";
    const r = merge(list, list.replace("one", "one!"), list.replace("three", "3"), "one!");
    expect(r).toMatchObject({ text: list.replace("one", "one!").replace("three", "3"), before: "one!", lost: false });
  });
});
