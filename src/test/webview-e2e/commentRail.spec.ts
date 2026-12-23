// With the comments panel hidden, comments show beside the text they're on.

import { expect, test, type Page } from "@playwright/test";
import { awaitPosted, bootLiveEditor, clearPosted, posted, pushToWebview } from "./harness";
import { liveInit, liveSidecar } from "./fixtures";
import { addThreadAtProseRange } from "../../collab/inlineBridge";

const BODY =
  "# Release plan\n\nWe ship the parser first, then the renderer, once both have been in use for a week.\n\n" +
  "The import path stays as it is until every caller has moved.\n\n" +
  "| Part | Owner | Notes about the state of the work and what is still open |\n| --- | --- | --- |\n| Parser | Ana | Waiting for a decision on nested lists and their numbering |\n\n" +
  "Nothing else changes in this release.\n";

function withComments(notes: Array<[quote: string, body: string]>): string {
  let source = BODY;
  for (const [quote, body] of notes) {
    const start = BODY.indexOf(quote);
    const r = addThreadAtProseRange(
      source,
      { start, end: start + quote.length, text: quote },
      { author: "ronica", body, ts: "2026-07-01T10:00:00.000Z" },
    );
    if (!r.ok) throw new Error(r.error);
    source = r.source;
  }
  return source;
}

const SOURCE = withComments([
  ["the parser first", "Why this order?"],
  ["the renderer", "Is a week enough? It took us longer last time, and the old one had been in use for a year before anyone found the numbering bug."],
  ["every caller", "Who tracks the callers?"],
]);

const card = (page: Page, text: string) => page.locator(".mdc-rail__card", { hasText: text });
const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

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
}

for (const readOnly of [true, false]) {
  test.describe(readOnly ? "Reading, wide" : "Editing, wide", () => {
    test.use({ viewport: { width: 1000, height: 800 } });
    test.beforeEach(async ({ page }) => {
      await bootLiveEditor(page, { ...liveInit(SOURCE), readOnly }, { comments: "collapsed" });
    });

    test("every open thread has a card beside the text, none over another or over the document", async ({ page }) => {
      const cards = page.locator(".mdc-rail__card");
      await expect(cards).toHaveCount(3);
      const boxes = [];
      for (const c of await cards.all()) {
        await expect(c).toBeVisible();
        boxes.push((await c.boundingBox())!);
      }
      boxes.sort((a, b) => a.y - b.y);
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].y).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height);
      const text = await box(page, ".milkdown .ProseMirror > p");
      const table = await box(page, ".milkdown .ProseMirror > :is(table, .tableWrapper)");
      for (const b of boxes) {
        expect(b.x).toBeGreaterThan(text.x + text.width);
        expect(b.x).toBeGreaterThan(table.x + table.width);
        expect(b.x + b.width).toBeLessThanOrEqual(1000);
      }
    });

    test("the open card sits beside its own text; the others make room", async ({ page }) => {
      await card(page, "Is a week enough?").click();
      const open = page.locator(".mdc-rail__card--open");
      await expect(open).toContainText("numbering bug");
      await page.waitForTimeout(200);
      const mark = await page.locator(".mdc-anchor-highlight", { hasText: "the renderer" }).boundingBox();
      expect(Math.abs((await open.boundingBox())!.y - mark!.y)).toBeLessThan(12);
      await expect(page.locator(".mdc-layout")).toHaveClass(/collapsed/);
      await page.keyboard.press("Escape");
      await expect(open).toHaveCount(0);
    });

    test("reply, resolve and send go to the thread; a draft survives an update", async ({ page }) => {
      await page.locator(".mdc-anchor-highlight", { hasText: "every caller" }).click();
      const open = page.locator(".mdc-rail__card--open");
      const reply = open.locator("textarea");
      await reply.fill("I do");
      await pushToWebview(page, { type: "sidecar-changed", ...liveSidecar(SOURCE) });
      await page.waitForTimeout(100);
      await expect(reply).toHaveValue("I do");
      await expect(reply).toBeFocused();
      await clearPosted(page);
      await open.getByRole("button", { name: "Reply" }).click();
      const id = (await awaitPosted(page, "reply")).threadId;
      expect((await posted(page)).find((m) => m.type === "reply")).toMatchObject({ body: "I do" });
      await expect(reply).toHaveValue("");
      await open.getByRole("button", { name: "Send" }).click();
      expect(await awaitPosted(page, "send-to-claude-comment")).toMatchObject({ threadId: id });
      await open.getByRole("button", { name: "Resolve" }).click();
      expect(await awaitPosted(page, "toggle-resolve")).toEqual({ type: "toggle-resolve", threadId: id });
    });

    test("a new comment is written beside its text, and moves into the panel when that opens", async ({ page }) => {
      await select(page, "Nothing else");
      await page.locator(".mdc-add-comment-btn").click();
      const beside = page.locator(".mdc-rail__composer textarea");
      await expect(beside).toBeFocused();
      await beside.fill("Sure?");
      const mark = await page.locator(".mdc-anchor-pending").boundingBox();
      await page.waitForTimeout(200);
      expect(Math.abs((await page.locator(".mdc-rail__composer").boundingBox())!.y - mark!.y)).toBeLessThan(12);
      await page.locator("#mdc-comments-toggle").click();
      await expect(page.locator(".mdc-composer-slot textarea")).toHaveValue("Sure?");
      await expect(page.locator(".mdc-rail__card")).toHaveCount(0);
      await page.locator("#mdc-comments-toggle").click();
      await expect(beside).toHaveValue("Sure?");
    });
  });
}

test.describe("narrow", () => {
  test.use({ viewport: { width: 640, height: 800 } });

  test("only the open thread shows, under its text; clicking away closes it", async ({ page }) => {
    await bootLiveEditor(page, { ...liveInit(SOURCE), readOnly: true }, { comments: "collapsed" });
    await expect(page.locator(".mdc-rail__card:visible")).toHaveCount(0);
    const mark = page.locator(".mdc-anchor-highlight", { hasText: "every caller" });
    await mark.click();
    const open = page.locator(".mdc-rail__card:visible");
    await expect(open).toHaveCount(1);
    await expect(open).toContainText("Who tracks the callers?");
    const [m, o] = [(await mark.boundingBox())!, (await open.boundingBox())!];
    expect(o.y).toBeGreaterThanOrEqual(m.y + m.height);
    expect(o.x + o.width).toBeLessThanOrEqual(640);
    await page.locator(".ProseMirror h1").click();
    await expect(open).toHaveCount(0);
  });

  test("n opens the next thread beside its text and r writes the reply there", async ({ page }) => {
    await bootLiveEditor(page, { ...liveInit(SOURCE), readOnly: true }, { comments: "collapsed" });
    await page.keyboard.press("n");
    const open = page.locator(".mdc-rail__card--open");
    await expect(open).toContainText("Why this order?");
    await page.keyboard.press("r");
    await expect(open.locator("textarea")).toBeFocused();
    await expect(open.locator("textarea")).toHaveValue("");
    await expect(page.locator(".mdc-layout")).toHaveClass(/collapsed/);
  });
});

test.describe("threads on the same words", () => {
  const SHARED = withComments([
    ["every caller", "Who tracks them?"],
    ["every caller", "Including tests?"],
    ["until every caller has moved", "When is that?"],
  ]);

  for (const readOnly of [true, false]) {
    test(`each has its card beside the text (${readOnly ? "Reading" : "Editing"})`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 800 });
      await bootLiveEditor(page, { ...liveInit(SHARED), readOnly }, { comments: "collapsed" });
      for (const body of ["Who tracks them?", "Including tests?", "When is that?"]) await expect(card(page, body)).toBeVisible();
    });
  }

  test("in a narrow pane, clicking the words again opens the next one", async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await bootLiveEditor(page, { ...liveInit(SHARED), readOnly: true }, { comments: "collapsed" });
    const open = page.locator(".mdc-rail__card--open");
    const seen = new Set<string>();
    for (let i = 0; i < 3; i++) {
      await page.locator(".mdc-anchor-highlight", { hasText: "every caller" }).first().click();
      await expect(open).toBeVisible();
      // A click this soon after the last would be a double-click.
      await page.waitForTimeout(600);
      seen.add((await open.locator(".mc-card").first().textContent())!);
    }
    expect(seen.size).toBe(3);
  });
});

test("resolving the open thread closes its card", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await bootLiveEditor(page, { ...liveInit(SOURCE), readOnly: true }, { comments: "collapsed" });
  await card(page, "Who tracks the callers?").click();
  await expect(page.locator(".mdc-rail__card--open")).toBeVisible();
  const id = await page.locator(".mdc-rail__card--open").getAttribute("data-rail-thread");
  const resolved = SOURCE.replace(new RegExp(`("id":"${id}".*?"status":)"open"`), '$1"resolved"');
  await pushToWebview(page, { type: "sidecar-changed", ...liveSidecar(resolved) });
  await expect(page.locator(".mdc-rail__card--open")).toHaveCount(0);
  await expect(card(page, "Who tracks the callers?")).toHaveCount(0);
});
