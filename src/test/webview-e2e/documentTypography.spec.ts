// The document's layout: a centered readable column that wide tables may
// outgrow, and that never makes the pane scroll sideways.

import { expect, test, type Page } from "@playwright/test";
import { bootLiveEditor } from "./harness";
import { liveInit } from "./fixtures";

const LONG = "The parser now shares one tokenizer between lists, tables and code blocks. ".repeat(4);
const DOC = `# Title

${LONG}

| Option | What it does | When to choose it | What it costs |
|---|---|---|---|
| headless | ${LONG} | ${LONG} | ${LONG} |
`;

async function box(page: Page, selector: string): Promise<{ x: number; width: number }> {
  return (await page.locator(selector).first().boundingBox())!;
}

for (const readOnly of [true, false]) {
  test(`text is a centered column and a wide table outgrows it (${readOnly ? "Reading" : "Editing"})`, async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 800 });
    await bootLiveEditor(page, { ...liveInit(DOC), readOnly }, { comments: "collapsed" });
    const pane = await box(page, ".mdc-editor-scroll");
    const text = await box(page, ".ProseMirror > p");
    const table = await box(page, ".ProseMirror table");
    expect(text.width).toBeLessThan(pane.width * 0.6);
    expect(Math.abs(text.x + text.width / 2 - (pane.x + pane.width / 2))).toBeLessThan(12);
    expect(table.width).toBeGreaterThan(text.width * 1.2);
  });
}

test("a narrow pane neither scrolls sideways nor splits a table's words", async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 800 });
  await bootLiveEditor(page, { ...liveInit(DOC), readOnly: true }, { comments: "collapsed" });
  const scroll = await page
    .locator(".mdc-editor-scroll")
    .evaluate((el) => ({ content: el.scrollWidth, pane: el.clientWidth }));
  expect(scroll.content).toBeLessThanOrEqual(scroll.pane);
  const lines = await page.locator(".ProseMirror td", { hasText: "headless" }).first().evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });
  expect(lines).toBe(1);
});

test("a changed block's line number sits in the gutter, clear of its text", async ({ page }) => {
  await bootLiveEditor(
    page,
    {
      ...liveInit(DOC),
      readOnly: true,
      lineMap: DOC.split("\n").map((_, i) => i + 1),
      diff: { addedRanges: [{ start: 3, end: 3 }], removed: [], isNew: false },
    },
    { comments: "collapsed" },
  );
  const changed = await box(page, "p.mdc-diff-changed");
  const number = await box(page, "p.mdc-diff-changed .mdc-line-number");
  expect(number.x + number.width).toBeLessThanOrEqual(changed.x);
});
