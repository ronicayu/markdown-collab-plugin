import { describe, expect, it } from "vitest";
import { mergeText } from "../collab/mergeText";

const BASE = [
  "# Plan",
  "",
  "We ship the parser first, then the renderer.",
  "",
  "Nothing else changes.",
  "",
  "<!--mc:threads:begin-->",
  '<!--mc:t {"id":"a","comments":[1]}-->',
  "<!--mc:threads:end-->",
  "",
].join("\n");

describe("mergeText", () => {
  it("takes changes to different lines from both", () => {
    const ours = BASE.replace("Nothing else", "Not much else");
    const theirs = BASE.replace("# Plan", "# Release plan").replace("[1]", "[1,2]");
    expect(mergeText(BASE, ours, theirs)).toBe(
      BASE.replace("Nothing else", "Not much else").replace("# Plan", "# Release plan").replace("[1]", "[1,2]"),
    );
  });

  it("takes changes to different words of one line from both", () => {
    const ours = BASE.replace("the renderer.", "the renderer, in May.");
    const theirs = BASE.replace("the parser first", "<!--mc:a:x-->the parser<!--mc:/a:x--> first");
    expect(mergeText(BASE, ours, theirs)).toBe(
      BASE.replace("the parser first, then the renderer.", "<!--mc:a:x-->the parser<!--mc:/a:x--> first, then the renderer, in May."),
    );
  });

  it("keeps Chinese text typed beside an outside change", () => {
    const base = "这一段是中文，用来检查输入。\n";
    expect(mergeText(base, base.replace("输入", "输入法"), base.replace("这一段", "这两段"))).toBe("这两段是中文，用来检查输入法。\n");
  });

  it("keeps a new thread from each side", () => {
    const t = (id: string): string => `<!--mc:t {"id":"${id}"}-->\n<!--mc:threads:end-->`;
    const merged = mergeText(BASE, BASE.replace("<!--mc:threads:end-->", t("mine")), BASE.replace("<!--mc:threads:end-->", t("theirs")))!;
    expect(merged.match(/"id":"\w+"/g)).toEqual(['"id":"a"', '"id":"mine"', '"id":"theirs"']);
  });

  it("applies the same change once", () => {
    const next = BASE.replace("Nothing", "Little") + "New line\n";
    expect(mergeText(BASE, next, next)).toBe(next);
  });

  it("gives up when both changed the same words, the same thread, or added at one place", () => {
    expect(mergeText(BASE, BASE.replace("parser", "lexer"), BASE.replace("parser", "scanner"))).toBeNull();
    expect(mergeText(BASE, BASE.replace("[1]", "[1,2]"), BASE.replace("[1]", "[1,3]"))).toBeNull();
    expect(mergeText("a\n", "a\nmine\n", "a\ntheirs\n")).toBeNull();
    expect(mergeText(BASE, BASE.replace("Nothing else changes.\n", ""), BASE.replace("Nothing", "Little"))).toBeNull();
  });

  // Checked against a model: each side changes its own lines, so the right answer is known.
  it("loses nothing over many random edits to separate lines", () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const base = Array.from({ length: 20 }, (_, i) => (i % 2 ? "" : `Line ${i} with words.`));
      const owner = base.map(() => rnd(3));
      const edit = (who: number) => base.map((l, i) => (l && owner[i] === who ? `${l} by ${who}` : l));
      const both = base.map((l, i) => (l && owner[i] ? `${l} by ${owner[i]}` : l));
      expect(mergeText(base.join("\n"), edit(1).join("\n"), edit(2).join("\n"))).toBe(both.join("\n"));
    }
  });
});
