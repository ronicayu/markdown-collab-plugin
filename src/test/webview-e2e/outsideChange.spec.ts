// A change made outside the view (an agent, git, another window) while someone is typing in it.

import { expect, test, type Page } from "@playwright/test";
import { bootLiveEditor, posted, pushToWebview } from "./harness";
import { liveInit } from "./fixtures";
import { applyBlockEdits } from "../../collab/inlineBridge";
import type { BlockEditsMessage } from "../../collab/blockEdits";

const DOC = "# Notes\n\nFirst paragraph.\n\nSecond paragraph.\n\nLast one stays.\n";

const text = (page: Page) =>
  page.locator(".ProseMirror > *").evaluateAll((els) => els.map((e) => e.textContent));

async function caretAfter(page: Page, words: string): Promise<void> {
  await page.locator(".ProseMirror").getByText(words, { exact: true }).click();
  await page.waitForTimeout(40);
  await page.keyboard.press("End");
}

const edits = async (page: Page) =>
  (await posted(page)).filter((m) => m.type === "edit-blocks") as unknown as Array<BlockEditsMessage & { seq: number }>;

function write(source: string, edit: BlockEditsMessage): string {
  const r = applyBlockEdits(source, edit);
  if (!r.ok) throw new Error(r.error);
  return r.source;
}

test.beforeEach(async ({ page }) => {
  await bootLiveEditor(page, { ...liveInit(DOC), epoch: 1 });
});

test("typing not sent yet is kept, the caret stays, and it is sent on the new text", async ({ page }) => {
  await caretAfter(page, "Second paragraph.");
  await page.keyboard.type(" Mine");
  const file = DOC.replace("Notes", "Our notes").replace("stays", "moved");
  await pushToWebview(page, { type: "externalChange", text: file, epoch: 2, settled: 0 });
  await page.keyboard.type(" too");
  await expect.poll(() => text(page)).toEqual(["Our notes", "First paragraph.", "Second paragraph. Mine too", "Last one moved."]);

  await expect.poll(async () => (await edits(page)).length).toBe(1);
  const [edit] = await edits(page);
  expect(edit.epoch).toBe(2);
  expect(write(file, edit)).toBe(file.replace("Second paragraph.", "Second paragraph. Mine too"));
});

test("an edit that crossed the change on its way is sent again; one the file already has is not", async ({ page }) => {
  await caretAfter(page, "First paragraph.");
  await page.keyboard.type(" One");
  await expect.poll(async () => (await edits(page)).length).toBe(1);
  await caretAfter(page, "Second paragraph.");
  await page.keyboard.type(" Two");
  await expect.poll(async () => (await edits(page)).length).toBe(2);

  // The host wrote the first; the second was still on its way when the file changed.
  const [one] = await edits(page);
  const file = write(DOC, one).replace("stays", "moved");
  await pushToWebview(page, { type: "externalChange", text: file, epoch: 2, settled: one.seq });
  await expect.poll(async () => (await edits(page)).length).toBe(3);
  const again = (await edits(page))[2];
  expect(again.edits.map((e) => e.markdown)).toEqual(["Second paragraph. Two"]);
  expect(write(file, again)).toBe(file.replace("Second paragraph.", "Second paragraph. Two"));
});

test("when both changed the same words the file wins, and the view says so", async ({ page }) => {
  await page.locator(".ProseMirror").getByText("Second paragraph.").dblclick({ position: { x: 5, y: 8 } });
  await page.keyboard.type("Third");
  await pushToWebview(page, { type: "externalChange", text: DOC.replace("Second", "2nd"), epoch: 2, settled: 0 });
  await expect.poll(async () => (await text(page))[2]).toBe("2nd paragraph.");
  await expect(page.locator(".mdc-toast--visible")).toContainText("wasn't saved");
  await page.waitForTimeout(400);
  expect(await edits(page)).toEqual([]);
});

test("a refused edit is taken back, and what was typed elsewhere since is kept", async ({ page }) => {
  await caretAfter(page, "First paragraph.");
  await page.keyboard.type(" Refused");
  await expect.poll(async () => (await edits(page)).length).toBe(1);
  await caretAfter(page, "Last one stays.");
  await page.keyboard.type(" Kept");
  const [refused] = await edits(page);
  await pushToWebview(page, { type: "externalChange", text: DOC, epoch: 2, settled: refused.seq, toast: "Not saved" });
  await expect.poll(() => text(page)).toEqual(["Notes", "First paragraph.", "Second paragraph.", "Last one stays. Kept"]);
});

test("the same typing again after an undo reaches the file", async ({ page }) => {
  await caretAfter(page, "First paragraph.");
  await page.keyboard.type("!");
  await expect.poll(async () => (await edits(page)).length).toBe(1);
  const [first] = await edits(page);
  // The undo, as the host sends it, before the editor has looked at the document again.
  await pushToWebview(page, { type: "externalChange", text: DOC, epoch: 2, settled: first.seq, quiet: true, reveal: true });
  await expect.poll(async () => (await text(page))[1]).toBe("First paragraph.");
  await page.waitForTimeout(300);
  await page.keyboard.type("!");
  await expect.poll(async () => (await edits(page)).length).toBe(2);
  expect((await edits(page))[1].edits.map((e) => e.markdown)).toEqual(["First paragraph.!"]);
});

test("the outline follows a change made outside", async ({ page }) => {
  await page.getByRole("button", { name: "Outline" }).first().click();
  await pushToWebview(page, { type: "externalChange", text: DOC.replace("Notes", "Our notes"), epoch: 2, settled: 0 });
  await expect(page.locator(".mdc-outline-pane")).toContainText("Our notes");
});
