// The small bar over a selection: comment on it, ask the agent to change it,
// and, in Editing, format it. It never covers the selected text.
import { commandsCtx, editorViewCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import { toggleEmphasisCommand, toggleInlineCodeCommand, toggleStrongCommand } from "@milkdown/preset-commonmark";
import { toggleMark } from "@milkdown/prose/commands";
import type { EditorState } from "prosemirror-state";

export interface SelectionToolbarHost {
  /** Runs with the editor's context, when there is an editor. */
  withEditor(act: (ctx: Ctx) => void): void;
  comment(): void;
  askAgent(): void;
  /** The pointer is down on the bar: keep the selection the click is about. */
  beforeClick(): void;
}

export interface SelectionToolbarHandle {
  el: HTMLElement;
  hide(): void;
  /** `pane` is the part of the window the document shows in. */
  show(at: { from: DOMRectLike; to: DOMRectLike; pane: DOMRect }, state: EditorState, opts: { editing: boolean; agent: string }): void;
}

interface DOMRectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const GAP = 6;

const FORMATS = [
  { mark: "strong", label: "B", title: "Bold (Cmd/Ctrl+B)", command: toggleStrongCommand },
  { mark: "emphasis", label: "I", title: "Italic (Cmd/Ctrl+I)", command: toggleEmphasisCommand },
  { mark: "inlineCode", label: "<>", title: "Code (Cmd/Ctrl+E)", command: toggleInlineCodeCommand },
] as const;

function hasMark(state: EditorState, name: string): boolean {
  const { from, to } = state.selection;
  const type = state.schema.marks[name];
  return !!type && state.doc.rangeHasMark(from, to, type);
}

/** The address of the first link in the selection. */
function linkIn(state: EditorState): string | null {
  let href: string | null = null;
  state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
    href ??= (node.marks.find((m) => m.type.name === "link")?.attrs.href as string | undefined) ?? null;
  });
  return href;
}

export function createSelectionToolbar(host: SelectionToolbarHost): SelectionToolbarHandle {
  const el = document.createElement("div");
  el.className = "mdc-select-bar";
  el.setAttribute("role", "toolbar");
  el.setAttribute("aria-label", "Selected text");
  el.style.display = "none";

  const button = (label: string, title: string, act: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mdc-select-bar__btn";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", act);
    return b;
  };

  const main = document.createElement("div");
  main.className = "mdc-select-bar__row";
  const comment = button("Comment", "Comment on this text (Cmd/Ctrl+Shift+M)", host.comment);
  comment.classList.add("mdc-add-comment-btn");
  const ask = button("Ask agent", "Say what should change here; the answer comes back as a suggestion", host.askAgent);
  ask.dataset.action = "ask-agent";
  const formats = document.createElement("span");
  formats.className = "mdc-select-bar__formats";
  const formatButtons = FORMATS.map((f) => {
    const b = button(f.label, f.title, () => host.withEditor((ctx) => ctx.get(commandsCtx).call(f.command.key)));
    b.dataset.mark = f.mark;
    b.setAttribute("aria-label", f.title);
    return b;
  });
  const linkButton = button("Link", "Link this text", () => openLinkRow());
  linkButton.dataset.mark = "link";
  formats.append(...formatButtons, linkButton);
  main.append(comment, ask, formats);

  const linkRow = document.createElement("form");
  linkRow.className = "mdc-select-bar__row";
  linkRow.hidden = true;
  const url = document.createElement("input");
  url.type = "text";
  url.placeholder = "Paste or type a link";
  url.setAttribute("aria-label", "Link address");
  const apply = button("Apply", "Link the text (Enter)", () => {});
  apply.type = "submit";
  const remove = button("Remove", "Remove the link", () => setLink(null));
  linkRow.append(url, apply, remove);
  el.append(main, linkRow);

  function openLinkRow(): void {
    host.withEditor((ctx) => {
      const current = linkIn(ctx.get(editorViewCtx).state);
      url.value = current ?? "";
      remove.hidden = current === null;
    });
    main.hidden = true;
    linkRow.hidden = false;
    url.focus();
    url.select();
  }

  function closeLinkRow(): void {
    main.hidden = false;
    linkRow.hidden = true;
  }

  function setLink(href: string | null): void {
    closeLinkRow();
    host.withEditor((ctx) => {
      const view = ctx.get(editorViewCtx);
      const { from, to } = view.state.selection;
      const type = view.state.schema.marks.link;
      const tr = view.state.tr.removeMark(from, to, type);
      view.dispatch(href ? tr.addMark(from, to, type.create({ href })) : tr);
      view.focus();
    });
  }

  linkRow.addEventListener("submit", (e) => {
    e.preventDefault();
    setLink(url.value.trim() || null);
  });
  linkRow.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    closeLinkRow();
    host.withEditor((ctx) => ctx.get(editorViewCtx).focus());
  });
  el.addEventListener("mousedown", (e) => {
    if (e.target === url) return;
    e.preventDefault();
    host.beforeClick();
  });

  return {
    el,
    hide(): void {
      el.style.display = "none";
      closeLinkRow();
    },
    show({ from, to, pane }, state, { editing, agent }): void {
      ask.textContent = `Ask ${agent}`;
      const linkType = state.schema.marks.link;
      formats.hidden = !editing || !linkType || !toggleMark(linkType, { href: "" })(state);
      for (const b of [...formatButtons, linkButton]) b.setAttribute("aria-pressed", String(hasMark(state, b.dataset.mark!)));
      el.style.display = "";
      const { width, height } = el.getBoundingClientRect();
      let top = from.top - height - GAP;
      if (top < pane.top) top = to.bottom + GAP;
      if (top + height > pane.bottom) top = pane.top + GAP;
      el.style.top = `${top}px`;
      el.style.left = `${Math.max(pane.left + GAP, Math.min(from.left, pane.right - width - GAP))}px`;
    },
  };
}
