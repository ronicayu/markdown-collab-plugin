// Where cards in the margin go: each beside its own text, pushed apart where
// they would overlap. The active card gets its exact place; the others move.

export interface RailItem {
  /** Where the card wants its top edge. */
  top: number;
  height: number;
}

const GAP = 8;

/** Tops for `items`, which are in order of their wanted place. */
export function stackCards(items: readonly RailItem[], active: number): number[] {
  const tops = items.map((i) => i.top);
  const pushDown = (from: number): void => {
    for (let i = from; i < tops.length; i++) tops[i] = Math.max(tops[i], tops[i - 1] + items[i - 1].height + GAP);
  };
  if (active <= 0) {
    pushDown(1);
    return tops;
  }
  for (let i = active - 1; i >= 0; i--) tops[i] = Math.min(tops[i], tops[i + 1] - items[i].height - GAP);
  // Too little room above the active card: start at the top and let it give way.
  tops[0] = Math.max(tops[0], 0);
  pushDown(1);
  return tops;
}
