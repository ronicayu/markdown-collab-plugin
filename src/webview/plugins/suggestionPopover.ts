// The current suggestion's note and its Accept / Reject buttons, beside the
// change: in the margin when the pane has room for it, otherwise in a space
// opened under the changed block, so they never cover the text. Lives in the scrolling pane, outside ProseMirror's DOM.
import { authorLabel, buildCommentBody } from "../../webviewShared/commentUi";

export interface PopoverSuggestion {
  anchorId: string;
  author: string;
  note?: string;
}

export interface SuggestionPopoverHandle {
  el: HTMLElement;
  /** `null` hides it. */
  show(suggestion: PopoverSuggestion | null): void;
  /** Put it beside the change; hidden while the change isn't on the page. */
  place(marks: HTMLElement[], column: HTMLElement): void;
}

const MARGIN_WIDTH = 200;
const GAP = 16;

export function buildSuggestionPopover(on: {
  accept(anchorId: string): void;
  reject(anchorId: string): void;
}): SuggestionPopoverHandle {
  const el = document.createElement("div");
  el.className = "mdc-suggest-pop";
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", "Current suggestion");
  el.hidden = true;
  let shown: PopoverSuggestion | null = null;

  const button = (label: string, key: string, cls: string, act: (id: string) => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `mc-btn ${cls}`;
    b.title = `${label} this suggestion (${key})`;
    const kbd = document.createElement("kbd");
    kbd.textContent = key.toUpperCase();
    b.append(label, kbd);
    // Keeps the caret where it is in Editing mode.
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      if (shown) act(shown.anchorId);
    });
    return b;
  };

  return {
    el,
    show(suggestion): void {
      shown = suggestion;
      el.replaceChildren();
      if (!suggestion) {
        el.hidden = true;
        return;
      }
      const author = document.createElement("div");
      author.className = "mdc-suggest-pop__author";
      author.textContent = authorLabel(suggestion.author);
      el.append(author);
      if (suggestion.note) {
        const note = buildCommentBody(suggestion.note);
        note.classList.add("mdc-suggest-pop__note");
        el.append(note);
      }
      const actions = document.createElement("div");
      actions.className = "mdc-suggest-pop__actions";
      actions.append(
        button("Accept", "a", "mc-btn--primary", on.accept),
        button("Reject", "x", "mc-btn--secondary", on.reject),
      );
      el.append(actions);
    },
    place(marks, column): void {
      const rects = marks.flatMap((m) => Array.from(m.getClientRects())).filter((r) => r.width > 0 || r.height > 0);
      el.hidden = !shown || rects.length === 0;
      const pane = el.offsetParent as HTMLElement | null;
      const space = column.querySelector<HTMLElement>(".mdc-suggest-space");
      if (el.hidden || !pane || !space) return;
      const paneRect = pane.getBoundingClientRect();
      const left = -paneRect.left + pane.scrollLeft;
      const top = -paneRect.top + pane.scrollTop;
      const style = getComputedStyle(column);
      const col = column.getBoundingClientRect();
      const colLeft = col.left + parseFloat(style.paddingLeft);
      const colRight = col.right - parseFloat(style.paddingRight);
      const changeTop = Math.min(...rects.map((r) => r.top));
      const changeRight = Math.max(colRight, ...rects.map((r) => r.right));
      const inMargin = paneRect.left + pane.clientWidth - changeRight >= MARGIN_WIDTH + 2 * GAP;
      el.classList.toggle("mdc-suggest-pop--margin", inMargin);
      if (inMargin) {
        space.style.height = "0";
        el.style.width = `${MARGIN_WIDTH}px`;
        el.style.left = `${changeRight + GAP + left}px`;
        el.style.top = `${changeTop - 8 + top}px`;
        return;
      }
      el.style.width = `${Math.min(360, colRight - colLeft)}px`;
      space.style.height = `${el.offsetHeight + GAP}px`;
      el.style.left = `${colLeft + left}px`;
      el.style.top = `${space.getBoundingClientRect().top + top}px`;
    },
  };
}
