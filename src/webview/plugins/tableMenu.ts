// A handle over the table the caret is in, opening its row and column commands.
import { commandsCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import {
  addColAfterCommand,
  addColBeforeCommand,
  addRowAfterCommand,
  addRowBeforeCommand,
} from "@milkdown/preset-gfm";
import { deleteColumn, deleteRow, deleteTable, isInTable, selectedRect } from "@milkdown/prose/tables";
import { Plugin, PluginKey, type Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

/** Markdown aligns whole columns, so every cell of the column takes it. */
export function alignColumn(alignment: "left" | "center" | "right"): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    const { map, tableStart, table, left, right } = selectedRect(state);
    const tr = state.tr;
    for (const offset of map.cellsInRect({ left, right, top: 0, bottom: map.height })) {
      tr.setNodeMarkup(tableStart + offset, undefined, { ...table.nodeAt(offset)!.attrs, alignment });
    }
    dispatch?.(tr);
    return true;
  };
}

interface TableAction {
  label: string;
  run(ctx: Ctx, view: EditorView): void;
  /** Not for the header row: markdown has exactly one, at the top. */
  notInHeader?: boolean;
  /** Not for the only row under the header: the editor's tables need one. */
  keepsOneRow?: boolean;
  danger?: boolean;
  /** Starts a new group. */
  first?: boolean;
}

const command = (c: Command) => (_ctx: Ctx, view: EditorView): void => void c(view.state, view.dispatch);

const ACTIONS: readonly TableAction[] = [
  { label: "Insert row above", notInHeader: true, run: (ctx) => void ctx.get(commandsCtx).call(addRowBeforeCommand.key) },
  { label: "Insert row below", run: (ctx) => void ctx.get(commandsCtx).call(addRowAfterCommand.key) },
  { label: "Insert column left", run: (ctx) => void ctx.get(commandsCtx).call(addColBeforeCommand.key) },
  { label: "Insert column right", run: (ctx) => void ctx.get(commandsCtx).call(addColAfterCommand.key) },
  { label: "Align left", first: true, run: command(alignColumn("left")) },
  { label: "Align center", run: command(alignColumn("center")) },
  { label: "Align right", run: command(alignColumn("right")) },
  { label: "Delete row", first: true, notInHeader: true, keepsOneRow: true, danger: true, run: command(deleteRow) },
  {
    label: "Delete column",
    danger: true,
    run: (_ctx, view) => {
      const { left, right, map } = selectedRect(view.state);
      (right - left === map.width ? deleteTable : deleteColumn)(view.state, view.dispatch);
    },
  },
  { label: "Delete table", danger: true, run: command(deleteTable) },
];

export function makeTableMenuPlugin(ctx: Ctx): Plugin {
  const el = document.createElement("div");
  el.className = "mdc-table-menu";
  el.hidden = true;
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "mdc-table-menu__handle";
  handle.textContent = "Table ⋯";
  handle.setAttribute("aria-haspopup", "menu");
  const menu = document.createElement("div");
  menu.className = "mdc-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Table");
  el.append(handle, menu);

  let view: EditorView | null = null;
  const setOpen = (open: boolean): void => {
    menu.hidden = !open;
    handle.setAttribute("aria-expanded", String(open));
    const pane = open ? el.closest(".mdc-editor-scroll")?.getBoundingClientRect() : null;
    if (!pane) return;
    // Up as far as it takes to end inside the pane, but never above its top.
    menu.style.top = "0px";
    const { top, bottom } = menu.getBoundingClientRect();
    menu.style.top = `${Math.max(pane.top + 4 - top, Math.min(0, pane.bottom - 8 - bottom))}px`;
  };
  setOpen(false);

  const buttons = ACTIONS.map((a) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = a.danger ? "mdc-menuitem danger" : "mdc-menuitem";
    b.setAttribute("role", "menuitem");
    b.textContent = a.label;
    b.addEventListener("click", () => {
      setOpen(false);
      if (!view) return;
      a.run(ctx, view);
      view.focus();
    });
    if (a.first) menu.append(document.createElement("hr"));
    menu.append(b);
    return b;
  });
  // The caret stays in its cell, which is what the commands act on.
  el.addEventListener("mousedown", (e) => e.preventDefault());
  handle.addEventListener("click", () => setOpen(menu.hidden));

  const place = (): void => {
    if (!view) return;
    const inTable = isInTable(view.state);
    if (!inTable) setOpen(false);
    el.hidden = !inTable;
    if (!inTable) return;
    const { tableStart, top, map } = selectedRect(view.state);
    ACTIONS.forEach((a, i) => {
      buttons[i].disabled = (!!a.notInHeader && top === 0) || (!!a.keepsOneRow && map.height <= 2);
    });
    const dom = view.nodeDOM(tableStart - 1) as HTMLElement | null;
    const pane = view.dom.closest<HTMLElement>(".mdc-editor-scroll");
    if (!dom || !pane) return;
    if (el.parentElement !== pane) pane.append(el);
    const wrapper = (dom.closest<HTMLElement>(".tableWrapper") ?? dom).getBoundingClientRect();
    // The table's own box is as wide as the text; its cells may stop short of that.
    const table = dom.querySelector("tr")?.lastElementChild?.getBoundingClientRect() ?? wrapper;
    const paneBox = pane.getBoundingClientRect();
    el.style.top = `${wrapper.top - paneBox.top + pane.scrollTop}px`;
    el.style.left = `${Math.min(table.right, wrapper.right, paneBox.right - 4) - paneBox.left + pane.scrollLeft}px`;
  };

  return new Plugin({
    key: new PluginKey("mdc-table-menu"),
    view: (v) => {
      view = v;
      const resized = new ResizeObserver(place);
      resized.observe(v.dom);
      const outside = (e: PointerEvent): void => {
        if (!el.contains(e.target as Node)) setOpen(false);
      };
      // Opening the menu with the mouse leaves focus in the document.
      const escape = (e: KeyboardEvent): void => {
        if (e.key !== "Escape" || menu.hidden) return;
        e.stopPropagation();
        setOpen(false);
        v.focus();
      };
      document.addEventListener("pointerdown", outside);
      document.addEventListener("keydown", escape, true);
      return {
        update: place,
        destroy: () => {
          resized.disconnect();
          document.removeEventListener("pointerdown", outside);
          document.removeEventListener("keydown", escape, true);
          el.remove();
          view = null;
        },
      };
    },
  });
}
