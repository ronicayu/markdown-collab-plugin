import { describe, expect, it } from "vitest";
import { stackCards } from "../webview/plugins/railLayout";

const at = (...tops: number[]) => tops.map((top) => ({ top, height: 50 }));

describe("stackCards", () => {
  it("leaves cards that don't touch where they are", () => {
    expect(stackCards(at(0, 100, 300), -1)).toEqual([0, 100, 300]);
  });
  it("pushes overlapping cards down", () => {
    expect(stackCards(at(10, 20, 30), -1)).toEqual([10, 68, 126]);
  });
  it("keeps the active card exactly in place and moves its neighbours", () => {
    expect(stackCards(at(200, 210, 220), 1)).toEqual([152, 210, 268]);
  });
  it("starts at the top when there isn't room above the active card", () => {
    expect(stackCards(at(10, 20), 1)).toEqual([0, 58]);
  });
  it("handles no cards", () => {
    expect(stackCards([], -1)).toEqual([]);
  });
});
