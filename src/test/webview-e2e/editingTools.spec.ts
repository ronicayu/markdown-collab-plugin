// The selection toolbar, the "/" menu, table commands and code colors.

import { expect, test, type Page } from "@playwright/test";
import { awaitPosted, bootLiveEditor, posted, pushToWebview } from "./harness";
import { liveInit } from "./fixtures";
import { applyBlockEdits } from "../../collab/inlineBridge";

const DOC =
  "# Notes\n\nThe parser handles nested lists correctly.\n\n| A | B |\n| --- | --- |\n| one | two |\n| three | four |\n\n```js\nconst x = \"hi\"; // note\n```\n\nLast line.\n";

const bar = (page: Page) => page.locator(".mdc-select-bar");

async function select(page: Page, target: string): Promise<void> {
  await page.locator(".milkdown .ProseMirror").focus();
  await page.waitForTimeout(40);
  await page.evaluate((t) => {
    const walker = document.createTreeWalker(document.querySelector(".milkdown .ProseMirror")!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n.textContent ?? "").indexOf(t);
      if (i < 0) continue;
      window.getSelection()!.setBaseAndExtent(n, i, n, i + t.length);
      return;
    }
    throw new Error(`not in the editor: ${t}`);
  }, target);
  await expect(bar(page)).toBeVisible();
}

/** The file after the host has applied every edit posted so far. */
async function fileText(page: Page, source: string): Promise<string> {
  await page.waitForTimeout(700);
  let text = source;
  for (const m of (await posted(page)).filter((x) => x.type === "edit-blocks")) {
    const r = applyBlockEdits(text, m as never);
    if (!r.ok) throw new Error(r.error);
    text = r.source;
  }
  return text;
}

async function caretAfter(page: Page, text: string): Promise<void> {
  await page.locator(".ProseMirror").getByText(text, { exact: true }).click();
  await page.waitForTimeout(40);
  await page.keyboard.press("End");
}

test.describe("selection toolbar", () => {
  test("sits off the selected text, and formats only in Editing", async ({ page }) => {
    await bootLiveEditor(page, { ...liveInit(DOC), readOnly: true });
    await select(page, "nested lists");
    await expect(bar(page).getByRole("button", { name: "Comment" })).toBeVisible();
    await expect(bar(page).locator(".mdc-select-bar__formats")).toBeHidden();
    const b = (await bar(page).boundingBox())!;
    const line = await page.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
    expect(b.y + b.height <= line.top || b.y >= line.bottom).toBe(true);
  });

  test("bold and code go on and off, and show as pressed", async ({ page }) => {
    await bootLiveEditor(page, liveInit(DOC));
    await select(page, "nested lists");
    const bold = bar(page).locator('[data-mark="strong"]');
    await bold.click();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    expect(await fileText(page, DOC)).toContain("handles **nested lists** correctly.");
    await bold.click();
    await expect(bold).toHaveAttribute("aria-pressed", "false");
    expect(await fileText(page, DOC)).toBe(DOC);
  });

  test("Link takes an address, edits it and removes it", async ({ page }) => {
    await bootLiveEditor(page, liveInit(DOC));
    await select(page, "nested lists");
    await bar(page).locator('[data-mark="link"]').click();
    await page.keyboard.type("https://example.com/a");
    await page.keyboard.press("Enter");
    expect(await fileText(page, DOC)).toContain("handles [nested lists](https://example.com/a) correctly.");
    await bar(page).locator('[data-mark="link"]').click();
    await expect(bar(page).getByLabel("Link address")).toHaveValue("https://example.com/a");
    await bar(page).getByRole("button", { name: "Remove" }).click();
    expect(await fileText(page, DOC)).toBe(DOC);
  });

  test("inside code there is nothing to format", async ({ page }) => {
    await bootLiveEditor(page, liveInit(DOC));
    await select(page, "const");
    await expect(bar(page).locator(".mdc-select-bar__formats")).toBeHidden();
  });

  test("Ask saves the request as a comment, then sends that thread for a suggestion", async ({ page }) => {
    await bootLiveEditor(page, { ...liveInit(DOC), readOnly: true, agentName: "Claude" }, { comments: "collapsed" });
    await select(page, "nested lists");
    await bar(page).getByRole("button", { name: "Ask Claude" }).click();
    await page.getByPlaceholder("What should change?").fill("Name the kinds of list");
    await page.locator(".mdc-rail__composer").getByRole("button", { name: "Ask" }).click();
    expect(await awaitPosted(page, "add-comment")).toMatchObject({ body: "Name the kinds of list" });
    expect((await posted(page)).some((m) => m.type === "send-to-claude-comment")).toBe(false);
    await pushToWebview(page, { type: "add-comment-result", ok: true, threadId: "t9" });
    expect(await awaitPosted(page, "send-to-claude-comment")).toEqual({
      type: "send-to-claude-comment",
      threadId: "t9",
      suggest: true,
    });
  });
});

test.describe("/ menu", () => {
  const menu = (page: Page) => page.locator(".mdc-slash");

  test.beforeEach(async ({ page }) => {
    await bootLiveEditor(page, liveInit(DOC));
    await caretAfter(page, "Last line.");
    await page.keyboard.press("Enter");
    await expect(page.locator(".mdc-empty-line")).toHaveAttribute("data-hint", /Type \//);
  });

  for (const [query, typed, expected] of [
    ["h2", "Next", "## Next\n"],
    ["bul", "item", "item\n"],
    ["num", "item", "1. item\n"],
    ["todo", "item", "[ ] item\n"],
    ["quote", "said", "> said\n"],
    ["code", "x = 1", "```\nx = 1\n```\n"],
    ["div", "after", "---\n\nafter\n"],
  ]) {
    test(`/${query} makes the block and leaves no slash behind`, async ({ page }) => {
      await page.keyboard.type(`/${query}`);
      await expect(menu(page)).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(menu(page)).toBeHidden();
      await page.keyboard.type(typed);
      const text = await fileText(page, DOC);
      expect(text.startsWith(DOC.trimEnd())).toBe(true);
      expect(text).toContain(expected);
      expect(text).not.toContain(`/${query}`);
    });
  }

  test("/table puts the caret in its first cell", async ({ page }) => {
    await page.keyboard.type("/table");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Name");
    expect(await fileText(page, DOC)).toMatch(/\| Name +\| +\| +\|\n\|[ -:|]+\|\n/);
  });

  test("the arrows choose, Esc leaves the text alone, and a path opens nothing", async ({ page }) => {
    await page.keyboard.type("/");
    await expect(menu(page).locator("[aria-selected=true]")).toContainText("Heading 1");
    await page.keyboard.press("ArrowDown");
    await expect(menu(page).locator("[aria-selected=true]")).toContainText("Heading 2");
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
    await page.keyboard.type("usr/bin");
    await expect(menu(page)).toBeHidden();
    expect(await fileText(page, DOC)).toContain("\n/usr/bin\n");
  });
});

test.describe("table menu", () => {
  const act = async (page: Page, name: string): Promise<void> => {
    await page.locator(".mdc-table-menu__handle").click();
    await page.getByRole("menuitem", { name }).click();
  };
  const rows = async (page: Page): Promise<string[]> =>
    (await fileText(page, DOC)).split("\n").filter((l) => l.startsWith("|")).map((l) => l.replace(/ +/g, " ").replace(/-+/g, "-"));

  test.beforeEach(async ({ page }) => {
    await bootLiveEditor(page, liveInit(DOC));
    await expect(page.locator(".mdc-table-menu")).toHaveCount(0);
  });

  test("rows and columns come and go", async ({ page }) => {
    await caretAfter(page, "one");
    await act(page, "Insert row below");
    expect(await rows(page)).toEqual(["| A | B |", "| - | - |", "| one | two |", "| | |", "| three | four |"]);
    await caretAfter(page, "three");
    await act(page, "Delete row");
    await caretAfter(page, "two");
    await act(page, "Insert column right");
    expect(await rows(page)).toEqual(["| A | B | |", "| - | - | - |", "| one | two | |", "| | | |"]);
    await caretAfter(page, "one");
    await act(page, "Delete column");
    expect((await rows(page))[0]).toBe("| B | |");
  });

  test("alignment covers the whole column", async ({ page }) => {
    await caretAfter(page, "two");
    await act(page, "Align right");
    expect((await rows(page))[1]).toBe("| - | -: |");
  });

  test("the header row can't be deleted; the table can", async ({ page }) => {
    await caretAfter(page, "A");
    await page.locator(".mdc-table-menu__handle").click();
    await expect(page.getByRole("menuitem", { name: "Delete row" })).toBeDisabled();
    await expect(page.getByRole("menuitem", { name: "Insert row above" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await caretAfter(page, "one");
    await act(page, "Delete row");
    await caretAfter(page, "three");
    await page.locator(".mdc-table-menu__handle").click();
    // Markdown's tables, as the editor holds them, keep one row under the header.
    await expect(page.getByRole("menuitem", { name: "Delete row" })).toBeDisabled();
    await page.getByRole("menuitem", { name: "Delete table" }).click();
    expect(await rows(page)).toEqual([]);
    await expect(page.locator(".mdc-table-menu")).toBeHidden();
  });
});

test("fenced code is colored in Reading", async ({ page }) => {
  await bootLiveEditor(page, { ...liveInit(DOC), readOnly: true });
  await expect(page.locator("pre .hljs-keyword")).toHaveText("const");
  await expect(page.locator("pre .hljs-comment")).toHaveText("// note");
});

test("fenced code is colored in Editing, and follows typing", async ({ page }) => {
  await bootLiveEditor(page, liveInit(DOC));
  await page.locator("pre code").click();
  await page.waitForTimeout(40);
  await page.keyboard.press("End");
  // The editor reads the caret off the page a moment after the key.
  await page.waitForTimeout(30);
  await page.keyboard.press("Enter");
  await page.keyboard.type("return 5");
  await expect(page.locator("pre .hljs-keyword")).toHaveText(["const", "return"]);
  await expect(page.locator("pre .hljs-number")).toHaveText("5");
  expect(await fileText(page, DOC)).toContain('const x = "hi"; // note\nreturn 5\n```');
});

test("the toolbar goes with the selection when the mode changes", async ({ page }) => {
  await bootLiveEditor(page, { ...liveInit(DOC), epoch: 1 });
  await select(page, "nested lists");
  await pushToWebview(page, { type: "init", ...liveInit(DOC), readOnly: true, epoch: 2 });
  await expect(page.locator('.ProseMirror[contenteditable="false"]')).toBeVisible();
  await expect(bar(page)).toBeHidden();
});

test("the table menu fits in the pane, and an empty column is wide enough to use", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 420 });
  await bootLiveEditor(page, liveInit(DOC.replace("| A | B |", "| A |  |").replace("two", " ").replace("four", " ")));
  await caretAfter(page, "one");
  expect((await page.locator(".ProseMirror td").nth(1).boundingBox())!.width).toBeGreaterThan(60);
  await page.locator(".mdc-table-menu__handle").click();
  const menu = (await page.locator(".mdc-table-menu .mdc-menu").boundingBox())!;
  const pane = (await page.locator(".mdc-editor-scroll").boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(pane.y);
  expect(menu.y + menu.height).toBeLessThanOrEqual(pane.y + pane.height);
});
