// Switching between Reading and Editing rebuilds the editor; the reader stays where they were.

import { expect, test } from "@playwright/test";
import { bootLiveEditor, pushToWebview } from "./harness";
import { liveInit } from "./fixtures";

const DOC = Array.from({ length: 80 }, (_, i) => `## Part ${i}\n\nText of part ${i}.\n`).join("\n");

test("a mode switch keeps the paragraph being read in place", async ({ page }) => {
  await bootLiveEditor(page, { ...liveInit(DOC), readOnly: true, epoch: 1 });
  const heading = page.locator(".ProseMirror h2", { hasText: "Part 40" });
  await heading.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const top = async () => Math.round((await heading.boundingBox())!.y);
  const before = await top();
  for (const [epoch, readOnly] of [[2, false], [3, true]] as const) {
    await pushToWebview(page, { type: "init", ...liveInit(DOC), readOnly, epoch });
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", String(!readOnly));
    await expect.poll(async () => Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  }
});
