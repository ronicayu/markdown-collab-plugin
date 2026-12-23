// "/" at the start of an empty paragraph lists the blocks it can become.
import { commandsCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import {
  createCodeBlockCommand,
  insertHrCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/preset-commonmark";
import { insertTableCommand } from "@milkdown/preset-gfm";
import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

export interface SlashItem {
  label: string;
  /** The markdown it stands for, as a reminder. */
  hint: string;
  keywords: string;
  run(ctx: Ctx, view: EditorView): void;
}

const heading = (level: number): SlashItem => ({
  label: `Heading ${level}`,
  hint: "#".repeat(level),
  keywords: `h${level} title`,
  run: (ctx) => void ctx.get(commandsCtx).call(wrapInHeadingCommand.key, level),
});

/** So the caret has somewhere to go below a block that would end the document. */
function paragraphAfter(view: EditorView): void {
  const { $from } = view.state.selection;
  const end = $from.after(1);
  if (end === view.state.doc.content.size) {
    view.dispatch(view.state.tr.insert(end, view.state.schema.nodes.paragraph.create()));
  }
}

function makeTaskItem(view: EditorView): void {
  const { $from } = view.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name !== "list_item") continue;
    view.dispatch(view.state.tr.setNodeMarkup($from.before(d), undefined, { ...node.attrs, checked: false }));
    return;
  }
}

export const SLASH_ITEMS: readonly SlashItem[] = [
  heading(1),
  heading(2),
  heading(3),
  { label: "Bullet list", hint: "-", keywords: "ul unordered", run: (ctx) => void ctx.get(commandsCtx).call(wrapInBulletListCommand.key) },
  { label: "Numbered list", hint: "1.", keywords: "ol ordered", run: (ctx) => void ctx.get(commandsCtx).call(wrapInOrderedListCommand.key) },
  {
    label: "Task list",
    hint: "[ ]",
    keywords: "todo checkbox",
    run: (ctx, view) => {
      ctx.get(commandsCtx).call(wrapInBulletListCommand.key);
      makeTaskItem(view);
    },
  },
  { label: "Quote", hint: ">", keywords: "blockquote", run: (ctx) => void ctx.get(commandsCtx).call(wrapInBlockquoteCommand.key) },
  {
    label: "Code block",
    hint: "```",
    keywords: "fence pre",
    run: (ctx, view) => {
      ctx.get(commandsCtx).call(createCodeBlockCommand.key);
      paragraphAfter(view);
    },
  },
  {
    label: "Table",
    hint: "| |",
    keywords: "grid columns rows",
    run: (ctx, view) => {
      ctx.get(commandsCtx).call(insertTableCommand.key, { row: 3, col: 3 });
      paragraphAfter(view);
    },
  },
  { label: "Divider", hint: "---", keywords: "hr rule line", run: (ctx) => void ctx.get(commandsCtx).call(insertHrCommand.key) },
];

export function matchSlashItems(query: string): SlashItem[] {
  const q = query.toLowerCase();
  return SLASH_ITEMS.filter((i) => [...i.label.toLowerCase().split(" "), i.label.toLowerCase(), ...i.keywords.split(" ")].some((w) => w.startsWith(q)));
}

/** What was typed after the "/", when the caret ends a paragraph holding only that. */
function slashQuery(state: EditorState): { start: number; query: string } | null {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== "paragraph" || $from.parentOffset !== $from.parent.content.size) return null;
  if ($from.depth > 1 && !["list_item", "blockquote"].includes($from.node(-1).type.name)) return null;
  const m = /^\/([\w ]{0,20})$/.exec($from.parent.textContent);
  return m ? { start: $from.start(), query: m[1] } : null;
}

export function makeSlashMenuPlugin(ctx: Ctx): Plugin {
  const menu = document.createElement("div");
  menu.className = "mdc-slash mdc-menu";
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "Insert a block");
  menu.hidden = true;

  let items: SlashItem[] = [];
  let index = 0;
  let query: string | null = null;
  /** Esc: leave this "/" alone until it's gone. */
  let dismissedAt: number | null = null;

  const pick = (view: EditorView, item: SlashItem): void => {
    const at = slashQuery(view.state);
    if (!at) return;
    view.dispatch(view.state.tr.delete(at.start, at.start + at.query.length + 1));
    item.run(ctx, view);
    view.focus();
  };

  const paint = (view: EditorView): void => {
    menu.replaceChildren(
      ...items.map((item, i) => {
        const row = document.createElement("div");
        row.className = "mdc-menuitem mdc-slash__item";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === index));
        const hint = document.createElement("kbd");
        hint.textContent = item.hint;
        row.append(item.label, hint);
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          pick(view, item);
        });
        return row;
      }),
    );
    menu.children[index]?.scrollIntoView({ block: "nearest" });
  };

  const update = (view: EditorView): void => {
    const at = view.hasFocus() ? slashQuery(view.state) : null;
    if (!at) dismissedAt = null;
    if (!at || dismissedAt === at.start) {
      menu.hidden = true;
      query = null;
      return;
    }
    if (at.query !== query) {
      query = at.query;
      items = matchSlashItems(query);
      index = 0;
      paint(view);
    }
    menu.hidden = items.length === 0;
    if (menu.hidden) return;
    const caret = view.coordsAtPos(at.start);
    const { height, width } = menu.getBoundingClientRect();
    const below = caret.bottom + 4;
    menu.style.top = `${below + height > window.innerHeight ? Math.max(4, caret.top - height - 4) : below}px`;
    menu.style.left = `${Math.max(4, Math.min(caret.left, window.innerWidth - width - 4))}px`;
  };

  return new Plugin({
    key: new PluginKey("mdc-slash-menu"),
    view: (view) => {
      document.body.append(menu);
      const onScroll = (): void => update(view);
      window.addEventListener("scroll", onScroll, true);
      return {
        update,
        destroy: () => {
          window.removeEventListener("scroll", onScroll, true);
          menu.remove();
        },
      };
    },
    props: {
      decorations(state) {
        const { $from, empty } = state.selection;
        if (!empty || $from.depth !== 1 || $from.parent.type.name !== "paragraph" || $from.parent.content.size > 0) return null;
        return DecorationSet.create(state.doc, [
          Decoration.node($from.before(), $from.after(), { class: "mdc-empty-line", "data-hint": "Type / to insert a block" }),
        ]);
      },
      handleDOMEvents: {
        // Before every keymap: Enter and the arrows belong to the open menu.
        keydown(view, e) {
          if (menu.hidden || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            index = (index + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
            paint(view);
          } else if (e.key === "Enter" || e.key === "Tab") {
            pick(view, items[index]);
          } else if (e.key === "Escape") {
            dismissedAt = slashQuery(view.state)?.start ?? null;
            update(view);
          } else {
            return false;
          }
          e.preventDefault();
          e.stopPropagation();
          return true;
        },
        blur() {
          menu.hidden = true;
          query = null;
          return false;
        },
      },
    },
  });
}
