import { describe, expect, it } from "vitest";
import { SuggestionReview } from "../webview/suggestionReview";

function reviewing(...ids: string[]): SuggestionReview {
  const r = new SuggestionReview(true);
  r.sync(ids);
  return r;
}

describe("SuggestionReview", () => {
  it("starts on the first pending suggestion, or on none when not selecting by itself", () => {
    expect(reviewing("a", "b").current).toBe("a");
    const quiet = new SuggestionReview(false);
    quiet.sync(["a"]);
    expect(quiet.current).toBeNull();
    quiet.setAutoSelect(true);
    expect(quiet.current).toBe("a");
  });

  it("moves on at once when the current one is decided, and scrolls when the decision lands", () => {
    const r = reviewing("a", "b", "c");
    r.decide("a");
    expect(r.current).toBe("b");
    expect(r.sync(["a", "b", "c"])).toBe(false);
    expect(r.sync(["b", "c"])).toBe(true);
    expect(r.current).toBe("b");
  });

  it("does not step back onto a decision still being written", () => {
    const r = reviewing("a", "b");
    r.decide("a");
    expect(r.step(1)).toBe("b");
    r.decide("b");
    expect(r.current).toBeNull();
    expect(r.step(1)).toBeNull();
  });

  it("stays put when another suggestion is decided elsewhere", () => {
    const r = reviewing("a", "b", "c");
    r.decide("c");
    expect(r.current).toBe("a");
    expect(r.sync(["a", "b"])).toBe(false);
    expect(r.current).toBe("a");
  });

  it("returns to a suggestion an undo brought back", () => {
    const r = reviewing("a", "b");
    r.decide("a");
    r.sync(["b"]);
    expect(r.sync(["a", "b"])).toBe(true);
    expect(r.current).toBe("a");
    expect(r.sync(["a", "b"])).toBe(false);
  });

  it("takes the next one when the current disappears from the file", () => {
    const r = reviewing("a", "b", "c");
    r.select("b");
    r.sync(["a", "c"]);
    expect(r.current).toBe("c");
  });

  it("steps in both directions and wraps", () => {
    const r = reviewing("a", "b", "c");
    expect(r.step(-1)).toBe("c");
    expect(r.step(1)).toBe("a");
    expect(r.step(1)).toBe("b");
  });
});
