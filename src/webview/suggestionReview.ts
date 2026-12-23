// Which suggestion the reader is on, and where they go after deciding it.
// No DOM: client.ts turns the answers into scrolling and highlights.

export class SuggestionReview {
  /** Pending ids, in document order. */
  private order: string[] = [];
  /** Decided here, still listed until the host has written the file. */
  private readonly inFlight = new Set<string>();
  /** Decided here and gone from the file; one that comes back was undone. */
  private readonly decided = new Set<string>();
  private currentId: string | null = null;
  /** The decision on this id moved the reader on; scroll once it lands. */
  private leaving: string | null = null;

  /** `autoSelect`: the first pending suggestion is current without being picked. */
  constructor(private autoSelect: boolean) {}

  get current(): string | null {
    return this.currentId;
  }

  setAutoSelect(on: boolean): void {
    this.autoSelect = on;
    if (on) this.currentId ??= this.open()[0] ?? null;
  }

  private open(): string[] {
    return this.order.filter((id) => !this.inFlight.has(id));
  }

  /**
   * Take the host's latest list. Returns true when the document should scroll
   * to the current suggestion: the last decision has landed, or an undo
   * brought one back.
   */
  sync(ids: string[]): boolean {
    const previous = this.order;
    this.order = ids;
    for (const id of this.inFlight) {
      if (ids.includes(id)) continue;
      this.inFlight.delete(id);
      this.decided.add(id);
    }
    const landed = this.leaving !== null && !ids.includes(this.leaving);
    if (landed) this.leaving = null;
    const [undone] = ids.filter((id) => this.decided.delete(id));
    if (undone) {
      this.currentId = undone;
      return true;
    }
    if (this.currentId && !ids.includes(this.currentId)) {
      this.currentId = this.nextOpenAfter(previous, this.currentId);
    }
    if (this.autoSelect) this.currentId ??= this.open()[0] ?? null;
    return landed && this.currentId !== null;
  }

  select(id: string | null): void {
    if (id !== null) {
      if (!this.order.includes(id)) return;
      this.inFlight.delete(id);
    }
    this.currentId = id;
  }

  /** Move to the next or previous pending suggestion, wrapping around. */
  step(delta: 1 | -1): string | null {
    const open = this.open();
    if (open.length === 0) return null;
    const at = this.currentId ? open.indexOf(this.currentId) : -1;
    const next = at === -1 ? (delta === 1 ? 0 : open.length - 1) : (at + delta + open.length) % open.length;
    return (this.currentId = open[next]);
  }

  /** The reader accepted or rejected `id`. The one after it becomes current. */
  decide(id: string): void {
    if (!this.order.includes(id)) return;
    this.inFlight.add(id);
    if (this.currentId !== id) return;
    this.leaving = id;
    this.currentId = this.nextOpenAfter(this.order, id);
  }

  private nextOpenAfter(order: string[], id: string): string | null {
    const open = new Set(this.open());
    const at = order.indexOf(id);
    return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))].find((o) => open.has(o)) ?? null;
  }
}
