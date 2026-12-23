// Comments beside the text they are about, while the comments panel is hidden:
// one short card per open thread in the margin, and the one being read opened
// up. With no room in the margin only the open thread shows, just below its
// text. The panel stays the place for everything a card here leaves out.
import { authorLabel, buildCommentBody, buildCommentCard, buildComposer } from "../../webviewShared/commentUi";
import { formatRelativeTime } from "../../collab/relativeTime";
import type { SidebarMessage, SidebarThread } from "../../webviewShared/sidebarProtocol";
import { stackCards } from "./railLayout";

export interface CommentRailHost {
  post(msg: SidebarMessage): void;
  /** Which thread is open changed by a click in here. */
  onOpen(threadId: string | null): void;
  openPanel(threadId: string): void;
}

export interface CommentRailState {
  threads: SidebarThread[];
  pendingThreadIds: string[];
  pendingLabel?: string;
  agentName?: string;
}

export interface CommentRailGeometry {
  pane: HTMLElement;
  /** The document's text column. */
  column: DOMRect;
  /** False puts cards below their text instead. */
  inMargin: boolean;
  /** Where a thread's text is on screen; empty when it isn't in the document. */
  rectsOf(threadId: string): DOMRect[];
  /** Where the text a new comment is about is. */
  composerRects(): DOMRect[];
  /** The suggestion buttons, already placed; they take part in the stacking. */
  suggestion: HTMLElement | null;
}

export interface CommentRailHandle {
  el: HTMLElement;
  /** Where a new comment is written while the panel is hidden. */
  composerHost: HTMLElement;
  readonly openId: string | null;
  open(threadId: string | null): void;
  focusReply(): void;
  render(state: CommentRailState | null): void;
  place(at: CommentRailGeometry): void;
}

export const RAIL_WIDTH = 240;
export const RAIL_GAP = 16;

export function createCommentRail(host: CommentRailHost): CommentRailHandle {
  const el = document.createElement("div");
  el.className = "mdc-rail";
  const composerHost = document.createElement("div");
  composerHost.className = "mdc-rail__composer";
  el.append(composerHost);

  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || composerHost.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur();
    host.onOpen(null);
  });

  let state: CommentRailState | null = null;
  let openId: string | null = null;
  let openStatus: SidebarThread["status"] | undefined;
  const drafts = new Map<string, string>();
  const cards = new Map<string, HTMLElement>();

  const button = (label: string, title: string, act: () => void): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mc-btn mc-btn--quiet";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      act();
    });
    return b;
  };

  function shortCard(t: SidebarThread, waiting: boolean): HTMLElement {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "mdc-rail__card";
    const live = t.comments.filter((c) => !c.deleted);
    const root = live[0];
    const head = document.createElement("span");
    head.className = "mdc-rail__head";
    head.textContent = root ? `${authorLabel(root.author)} · ${formatRelativeTime(root.ts)}` : "Comment";
    const body = document.createElement("span");
    body.className = "mdc-rail__body";
    body.textContent = root ? (buildCommentBody(root.body).textContent ?? "").trim() : "";
    card.append(head, body);
    const last = live[live.length - 1];
    const foot = waiting
      ? (state?.pendingLabel ?? `${state?.agentName ?? "Your agent"} is working…`)
      : live.length > 1
        ? `${authorLabel(last.author)} replied${live.length > 2 ? ` · ${live.length - 1} replies` : ""}`
        : "";
    if (foot) {
      const more = document.createElement("span");
      more.className = "mdc-rail__foot";
      more.textContent = foot;
      card.append(more);
    }
    card.addEventListener("click", () => host.onOpen(t.id));
    return card;
  }

  function openCard(t: SidebarThread, waiting: boolean): HTMLElement {
    const card = document.createElement("section");
    card.className = "mdc-rail__card mdc-rail__card--open";
    card.tabIndex = -1;
    card.setAttribute("aria-label", `Comment thread on "${t.quote}"`);
    const list = document.createElement("div");
    list.className = "mdc-rail__comments";
    const live = t.comments.filter((c) => !c.deleted);
    live.forEach((c, i) => {
      const last = i === live.length - 1;
      list.append(
        buildCommentCard({
          author: c.author,
          timestamp: c.ts,
          bodyEl: buildCommentBody(c.body),
          reply: i > 0,
          pending: last && waiting,
          pendingLabel: state?.pendingLabel,
        }),
      );
    });
    const reply = buildComposer({
      placeholder: "Reply…",
      submitLabel: "Reply",
      rows: 1,
      autofocus: false,
      initialValue: drafts.get(t.id),
      onSubmit: (body) => {
        reply.textarea.value = "";
        reply.textarea.dispatchEvent(new Event("input"));
        host.post({ type: "reply", threadId: t.id, body });
      },
    });
    reply.textarea.addEventListener("input", () => drafts.set(t.id, reply.textarea.value));
    const actions = document.createElement("div");
    actions.className = "mdc-rail__actions";
    const agent = state?.agentName ?? "your agent";
    actions.append(
      button(t.status === "resolved" ? "Reopen" : "Resolve", "Resolve or reopen this thread (e)", () =>
        host.post({ type: "toggle-resolve", threadId: t.id }),
      ),
      button("Send", `Send this thread to ${agent}`, () => host.post({ type: "send-to-claude-comment", threadId: t.id })),
      button("More", "Show this thread in the comments panel", () => host.openPanel(t.id)),
    );
    card.append(list, reply.el, actions);
    return card;
  }

  function build(): void {
    const focused = document.activeElement?.closest<HTMLElement>("[data-rail-thread]") ? document.activeElement : null;
    const focusedId = focused?.closest<HTMLElement>("[data-rail-thread]")?.dataset.railThread;
    const caret = focused instanceof HTMLTextAreaElement ? focused.selectionStart : null;
    for (const card of cards.values()) card.remove();
    cards.clear();
    if (!state) return;
    const waiting = new Set(state.pendingThreadIds);
    for (const t of state.threads) {
      if (!t.anchor || (t.status === "resolved" && t.id !== openId)) continue;
      const card = t.id === openId ? openCard(t, waiting.has(t.id)) : shortCard(t, waiting.has(t.id));
      card.dataset.railThread = t.id;
      cards.set(t.id, card);
      el.append(card);
    }
    const again = focusedId ? cards.get(focusedId) : undefined;
    const box = again?.querySelector("textarea");
    if (caret !== null && box) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(caret, caret);
    } else {
      again?.focus({ preventScroll: true });
    }
  }

  return {
    el,
    composerHost,
    get openId() {
      return openId;
    },
    open(threadId): void {
      openId = threadId;
      openStatus = state?.threads.find((t) => t.id === threadId)?.status;
      build();
    },
    focusReply(): void {
      if (openId) cards.get(openId)?.querySelector("textarea")?.focus();
    },
    render(next): void {
      // Resolving the thread being read is the end of reading it.
      const status = next?.threads.find((t) => t.id === openId)?.status;
      if (openStatus === "open" && status === "resolved") openId = null;
      openStatus = status;
      state = next;
      if (openId && !next?.threads.some((t) => t.id === openId && t.anchor)) openId = null;
      build();
    },
    place({ pane, column, inMargin, rectsOf, composerRects, suggestion }): void {
      const paneRect = pane.getBoundingClientRect();
      const dx = pane.scrollLeft - paneRect.left;
      const dy = pane.scrollTop - paneRect.top;
      el.classList.toggle("mdc-rail--margin", inMargin);
      const items: Array<{ el: HTMLElement; top: number; bottom: number; left: number; active: boolean }> = [];
      const add = (card: HTMLElement, rects: DOMRect[], active: boolean): void => {
        const seen = rects.filter((r) => r.width > 0 && r.height > 0);
        card.hidden = seen.length === 0 || (!inMargin && !active);
        if (card.hidden) return;
        const last = seen[seen.length - 1];
        items.push({ el: card, top: seen[0].top + dy - 6, bottom: last.bottom + dy + 6, left: last.left, active });
      };
      const writing = composerHost.childElementCount > 0;
      if (!writing) composerHost.hidden = true;
      for (const [id, card] of cards) add(card, rectsOf(id), id === openId && !writing);
      if (writing) add(composerHost, composerRects(), true);

      if (!inMargin) {
        for (const item of items) {
          const width = Math.min(340, column.width);
          item.el.style.width = `${width}px`;
          item.el.style.top = `${item.bottom}px`;
          item.el.style.left = `${Math.max(column.left, Math.min(item.left, column.right - width)) + dx}px`;
        }
        return;
      }
      if (suggestion && !suggestion.hidden) {
        const top = parseFloat(suggestion.style.top);
        items.push({ el: suggestion, top, bottom: top, left: 0, active: !items.some((i) => i.active) });
      }
      items.sort((a, b) => a.top - b.top);
      for (const item of items) {
        item.el.style.width = `${RAIL_WIDTH}px`;
        item.el.style.left = `${column.right + RAIL_GAP + dx}px`;
      }
      const tops = stackCards(
        items.map((i) => ({ top: i.top, height: i.el.offsetHeight })),
        items.findIndex((i) => i.active),
      );
      items.forEach((item, i) => (item.el.style.top = `${tops[i]}px`));
    },
  };
}
