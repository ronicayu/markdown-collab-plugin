// Pending suggestions as tracked changes in the document, with Accept / Reject
// beside the current one and single keys to go through them.

import { expect, test, type Page } from "@playwright/test";
import { acceptSuggestion, addSuggestion, parse, rejectSuggestion } from "../../inlineComments/format";
import { bootLiveEditor, clearPosted, posted, pushToWebview } from "./harness";
import { liveInit, liveProse, liveSidecar } from "./fixtures";

interface Edit {
  original: string;
  proposed: string;
  note?: string;
}

function suggest(doc: string, edits: Edit[]): string {
  let source = doc;
  for (const e of edits) {
    const at = source.indexOf(e.original);
    if (at < 0) throw new Error(`not in the document: ${e.original}`);
    source = addSuggestion(source, at, at + e.original.length, {
      author: "claude",
      proposed: e.proposed,
      note: e.note,
      ts: "2026-07-01T11:30:00.000Z",
    }).source;
  }
  return source;
}

const idOf = (source: string, original: string): string => {
  const s = parse(source).suggestions.find((x) => x.original === original);
  if (!s) throw new Error(`no suggestion on: ${original}`);
  return s.anchorId;
};

const boot = (page: Page, source: string, readOnly = true): Promise<void> =>
  bootLiveEditor(page, { ...liveInit(source), readOnly }, { comments: "collapsed" });

/** What the host does with a decision: write the file, push the text, push the list. */
async function land(page: Page, source: string): Promise<void> {
  await pushToWebview(page, { type: "externalChange", text: liveProse(source), quiet: true });
  await pushToWebview(page, { type: "sidecar-changed", ...liveSidecar(source) });
}

const decisions = async (page: Page): Promise<Array<[unknown, unknown]>> =>
  (await posted(page)).filter((m) => /^(accept|reject)-suggestion$/.test(String(m.type))).map((m) => [m.type, m.anchorId]);

const del = (page: Page) => page.locator(".ProseMirror del.mdc-suggest-del");
const ins = (page: Page) => page.locator(".ProseMirror ins.mdc-suggest-ins");
const pop = (page: Page) => page.locator(".mdc-suggest-pop");

for (const readOnly of [true, false]) {
  const mode = readOnly ? "Reading" : "Editing";

  test(`${mode}: only the changed words are marked, in place`, async ({ page }) => {
    const text = "The parser handles **nested lists** correctly on every platform.";
    await boot(page, suggest(`# Doc\n\n${text}\n`, [{ original: text, proposed: text.replace("correctly", "precisely") }]), readOnly);
    await expect(del(page)).toHaveText(["correctly"]);
    await expect(ins(page)).toHaveText(["precisely"]);
    await expect(page.locator(".ProseMirror p")).toHaveText("The parser handles nested lists correctlyprecisely on every platform.");
  });

  test(`${mode}: an insertion and a deletion each show on their own`, async ({ page }) => {
    const a = "Run the tests before you merge.";
    const b = "This is really very simple to set up.";
    await boot(
      page,
      suggest(`${a}\n\n${b}\n`, [
        { original: a, proposed: "Run the unit tests before you merge." },
        { original: b, proposed: "This is simple to set up." },
      ]),
      readOnly,
    );
    await expect(ins(page)).toHaveText(["unit "]);
    await expect(del(page)).toHaveText(["really very "]);
  });

  test(`${mode}: a formatting-only change is visible`, async ({ page }) => {
    const text = "Never delete the production database by hand.";
    await boot(page, suggest(`${text}\n`, [{ original: text, proposed: text.replace("Never", "**Never**") }]), readOnly);
    await expect(del(page)).toHaveText(["Never"]);
    await expect(ins(page).locator("strong")).toHaveText("Never");
  });

  test(`${mode}: a rewrite into several blocks shows the new blocks below the old text`, async ({ page }) => {
    const text = "Install it, then sign in, then open a file.";
    await boot(page, suggest(`Before.\n\n${text}\n\nAfter.\n`, [{ original: text, proposed: "- Install it\n- Sign in\n- Open a file" }]), readOnly);
    await expect(del(page)).toHaveText([text]);
    await expect(ins(page).locator("li")).toHaveText(["Install it", "Sign in", "Open a file"]);
    const old = (await del(page).boundingBox())!;
    const added = (await ins(page).boundingBox())!;
    expect(added.y).toBeGreaterThanOrEqual(old.y + old.height);
  });

  test(`${mode}: removing a whole paragraph strikes it and adds nothing`, async ({ page }) => {
    await boot(page, suggest("Keep this.\n\nDrop this one.\n", [{ original: "Drop this one.", proposed: "" }]), readOnly);
    await expect(del(page)).toHaveText(["Drop this one."]);
    await expect(ins(page)).toHaveCount(0);
  });
}

test("a heading, a list item and Chinese text are each marked in place", async ({ page }) => {
  await boot(
    page,
    suggest("## Old title\n\n- first item\n- second item\n\n评论面板默认打开，占掉三分之一宽度。\n", [
      { original: "## Old title", proposed: "## New title" },
      { original: "second item", proposed: "second entry" },
      { original: "评论面板默认打开，占掉三分之一宽度。", proposed: "评论面板默认隐藏，占掉三分之一宽度。" },
    ]),
  );
  await expect(page.locator("h2 ins")).toHaveText("New");
  await expect(page.locator("li ins")).toHaveText("entry");
  await expect(page.locator(".ProseMirror > p ins")).toHaveText("隐藏");
});

const TABLE = "| Plan | Limit |\n|---|---|\n| Free | 10 calls |\n| Team | 50 calls |";

for (const readOnly of [true, false]) {
  const mode = readOnly ? "Reading" : "Editing";
  const added = (page: Page) => page.locator(".ProseMirror .mdc-suggest-ins");

  test(`${mode}: a rewritten table marks only the cells that changed`, async ({ page }) => {
    await boot(page, suggest(`Intro.\n\n${TABLE}\n`, [{ original: TABLE, proposed: TABLE.replace("50", "80") }]), readOnly);
    await expect(del(page)).toHaveText(["50"]);
    await expect(page.locator("td ins")).toHaveText(["80"]);
  });

  test(`${mode}: added and removed table rows show as rows`, async ({ page }) => {
    const proposed = TABLE.replace("| Free | 10 calls |\n", "") + "\n| Enterprise | no limit |";
    await boot(page, suggest(`Intro.\n\n${TABLE}\n`, [{ original: TABLE, proposed }]), readOnly);
    await expect(del(page)).toHaveText(["Free", "10 calls"]);
    await expect(page.locator("table tr.mdc-suggest-ins td")).toHaveText(["Enterprise", "no limit"]);
  });

  test(`${mode}: a table that gains a column is replaced below, not inside it`, async ({ page }) => {
    const proposed = "| Plan | Limit | Price |\n|---|---|---|\n| Free | 10 calls | 0 |";
    await boot(page, suggest(`Intro.\n\n${TABLE}\n`, [{ original: TABLE, proposed }]), readOnly);
    await expect(page.locator(".ProseMirror > ins th")).toHaveText(["Plan", "Limit", "Price"]);
  });

  test(`${mode}: a list marks the changed item and adds new ones as items`, async ({ page }) => {
    const list = "- install the package\n- sign in with your account\n- open a file";
    const proposed = "- install the package\n- sign in with your work account\n- open a file\n- start a review";
    await boot(page, suggest(`Intro.\n\n${list}\n\nAfter.\n`, [{ original: list, proposed }]), readOnly);
    await expect(del(page)).toHaveCount(0);
    await expect(added(page)).toHaveText(["work ", "start a review"]);
    await expect(page.locator(".ProseMirror ul > li.mdc-suggest-ins")).toHaveText("start a review");
  });

  test(`${mode}: several paragraphs mark only what changed in each`, async ({ page }) => {
    const text = "The first paragraph stays as it is.\n\nThe second one has a slow word in it.\n\nThe third goes away entirely now.";
    const proposed = "The first paragraph stays as it is.\n\nThe second one has a fast word in it.\n\n> A quote arrives instead.";
    await boot(page, suggest(`# Doc\n\n${text}\n\nAfter.\n`, [{ original: text, proposed }]), readOnly);
    await expect(del(page)).toHaveText(["slow", "The third goes away entirely now."]);
    await expect(added(page).first()).toHaveText("fast");
    await expect(page.locator(".ProseMirror > ins blockquote")).toHaveText("A quote arrives instead.");
  });

  test(`${mode}: some items of a longer list are compared in place`, async ({ page }) => {
    const part = "- second thing here\n- third thing here";
    await boot(page, suggest(`- first thing here\n${part}\n- fourth\n`, [{ original: part, proposed: part.replace("third", "last") }]), readOnly);
    await expect(del(page)).toHaveText(["third"]);
    await expect(added(page)).toHaveText(["last"]);
  });
}

test("a bullet list turned into a numbered one shows the new list below the old", async ({ page }) => {
  const list = "- one\n- two";
  await boot(page, suggest(`Intro.\n\n${list}\n\nAfter.\n`, [{ original: list, proposed: "1. uno\n2. dos\n3. tres" }]));
  await expect(page.locator(".ProseMirror > ins ol li")).toHaveText(["uno", "dos", "tres"]);
  await expect(del(page)).toHaveText(["one", "two"]);
});

test("a change in one table cell stays in its cell", async ({ page }) => {
  await boot(page, suggest(`${TABLE}\n`, [{ original: "10 calls", proposed: "20 calls" }]));
  await expect(page.locator("td ins")).toHaveText("20");
});

const THREE = suggest("Alpha was slow.\n\nBeta was slow.\n\nGamma was slow.\n", [
  { original: "Alpha was slow.", proposed: "Alpha was fast.", note: "Measured **today**." },
  { original: "Beta was slow.", proposed: "Beta was fast." },
  { original: "Gamma was slow.", proposed: "Gamma was fast." },
]);
const ALPHA = idOf(THREE, "Alpha was slow.");
const BETA = idOf(THREE, "Beta was slow.");
const GAMMA = idOf(THREE, "Gamma was slow.");
const current = (page: Page) => page.locator("ins.mdc-suggest--current");

test("Reading opens on the first change; a and x decide it and move to the next", async ({ page }) => {
  await boot(page, THREE);
  await expect(current(page)).toHaveAttribute("data-suggestion-id", ALPHA);
  await expect(pop(page)).toContainText("Measured today.");

  await page.keyboard.press("a");
  expect(await decisions(page)).toEqual([["accept-suggestion", ALPHA]]);
  await expect(current(page)).toHaveAttribute("data-suggestion-id", BETA);
  const accepted = acceptSuggestion(THREE, ALPHA);
  await land(page, accepted);
  await expect(page.locator(".ProseMirror p").first()).toHaveText("Alpha was fast.");
  await expect(ins(page)).toHaveCount(2);

  await page.keyboard.press("x");
  expect((await decisions(page))[1]).toEqual(["reject-suggestion", BETA]);
  await land(page, rejectSuggestion(accepted, BETA));
  await expect(current(page)).toHaveAttribute("data-suggestion-id", GAMMA);
});

test("the last decision closes the buttons, and an undo returns to the change", async ({ page }) => {
  const source = suggest("Alpha was slow.\n", [{ original: "Alpha was slow.", proposed: "Alpha was fast." }]);
  const id = idOf(source, "Alpha was slow.");
  await boot(page, source);
  await pop(page).getByRole("button", { name: "Accept" }).click();
  await land(page, acceptSuggestion(source, id));
  await expect(pop(page)).toBeHidden();
  await expect(ins(page)).toHaveCount(0);

  await land(page, source);
  await expect(current(page)).toHaveAttribute("data-suggestion-id", id);
  await expect(pop(page)).toBeVisible();
});

test("a deletion with nothing added shows as the current change too", async ({ page }) => {
  await boot(page, suggest("Keep this.\n\nDrop this one.\n", [{ original: "Drop this one.", proposed: "" }]));
  await expect(del(page)).toHaveClass(/mdc-suggest--current/);
  await expect(pop(page)).toBeVisible();
});

test("j and k step through the changes, Escape closes, a click picks one", async ({ page }) => {
  await boot(page, THREE);
  await page.keyboard.press("j");
  await expect(current(page)).toHaveAttribute("data-suggestion-id", BETA);
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await expect(current(page)).toHaveAttribute("data-suggestion-id", GAMMA);
  await page.keyboard.press("Escape");
  await expect(pop(page)).toBeHidden();
  await page.keyboard.press("a");
  expect(await decisions(page)).toEqual([]);
  await page.locator(`ins[data-suggestion-id="${BETA}"]`).click();
  await expect(current(page)).toHaveAttribute("data-suggestion-id", BETA);
  await pop(page).getByRole("button", { name: "Reject" }).click();
  expect(await decisions(page)).toEqual([["reject-suggestion", BETA]]);
});

test("a key never decides a change that is off screen: it scrolls there first", async ({ page }) => {
  const filler = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
  await boot(page, suggest(`${filler}\n\nFar away and slow.\n`, [{ original: "Far away and slow.", proposed: "Far away and fast." }]));
  await expect(ins(page)).not.toBeInViewport();
  await page.keyboard.press("a");
  expect(await decisions(page)).toEqual([]);
  await expect(ins(page)).toBeInViewport();
  await page.keyboard.press("a");
  expect(await decisions(page)).toHaveLength(1);
});

test("after a decision lands, the next change far below scrolls into view", async ({ page }) => {
  const filler = Array.from({ length: 80 }, (_, i) => `Paragraph ${i}.`).join("\n\n");
  const source = suggest(`Alpha was slow.\n\n${filler}\n\nOmega was slow.\n`, [
    { original: "Alpha was slow.", proposed: "Alpha was fast." },
    { original: "Omega was slow.", proposed: "Omega was fast." },
  ]);
  await boot(page, source);
  await page.keyboard.press("a");
  await land(page, acceptSuggestion(source, idOf(source, "Alpha was slow.")));
  await expect(ins(page)).toHaveCount(1);
  await expect(ins(page)).toBeInViewport();
  await expect(pop(page)).toBeInViewport();
});

test("Editing: letters type, the buttons wait for a click, and the marks never reach the file", async ({ page }) => {
  await boot(page, THREE, false);
  await expect(ins(page)).toHaveCount(3);
  await expect(pop(page)).toBeHidden();
  await page.locator(".ProseMirror p").first().click({ position: { x: 3, y: 8 } });
  await expect(pop(page)).toBeVisible();
  await clearPosted(page);
  await page.keyboard.press("Home");
  await page.keyboard.type("ax ");
  await expect.poll(async () => (await posted(page)).filter((m) => m.type === "edit-blocks").length).toBeGreaterThan(0);
  expect(await decisions(page)).toEqual([]);
  const edits = JSON.stringify((await posted(page)).filter((m) => m.type === "edit-blocks"));
  expect(edits).toContain("ax Alpha was slow.");
  expect(edits).not.toContain("fast");
});

for (const width of [1400, 720, 390]) {
  test(`the buttons sit beside the change and inside a ${width}px pane`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await boot(page, THREE);
    const box = (await pop(page).boundingBox())!;
    const change = (await current(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const overlaps = box.x < change.x + change.width && box.x + box.width > change.x && box.y < change.y + change.height && box.y + box.height > change.y;
    expect(overlaps).toBe(false);
    expect(Math.abs(box.y - change.y)).toBeLessThan(80);
    const next = (await page.locator(".ProseMirror p").nth(1).boundingBox())!;
    expect(box.x >= next.x + next.width || box.y + box.height <= next.y).toBe(true);
    expect(await page.locator(".mdc-editor-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}
