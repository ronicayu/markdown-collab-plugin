import { describe, expect, it, vi } from "vitest";
import {
  ClaudePendingTracker,
  PENDING_TIMEOUT_MS,
  isAnswered,
  pendingLabel,
  snapshotPending,
  stillPending,
  type PendingInputThread,
} from "../inlineComments/claudePending";

const T0 = 1_000_000;

function thread(
  id: string,
  authors: string[],
  opts: { status?: "open" | "resolved"; deleted?: number[] } = {},
): PendingInputThread {
  return {
    id,
    status: opts.status ?? "open",
    comments: authors.map((author, i) => ({
      author,
      deleted: opts.deleted?.includes(i) || undefined,
    })),
  };
}

describe("snapshotPending", () => {
  it("records the live comment count at dispatch", () => {
    const threads = [thread("a1", ["ronica", "claude"]), thread("b2", ["ronica"])];
    expect(snapshotPending(threads, ["a1", "b2"], T0)).toEqual([snap("a1", 2), snap("b2", 1)]);
  });

  it("defaults to inferred evidence, and records protocol when told", () => {
    const threads = [thread("a1", ["ronica"])];
    expect(snapshotPending(threads, ["a1"], T0)[0]!.evidence).toBe("inferred");
    expect(snapshotPending(threads, ["a1"], T0, "protocol")[0]!.evidence).toBe("protocol");
  });

  it("ignores tombstoned comments in the count", () => {
    const threads = [thread("a1", ["ronica", "ronica"], { deleted: [1] })];
    expect(snapshotPending(threads, ["a1"], T0)[0]!.commentCount).toBe(1);
  });

  it("skips ids that aren't in the document", () => {
    expect(snapshotPending([thread("a1", ["r"])], ["a1", "gone"], T0)).toHaveLength(1);
  });
});

/** A snapshot as `snapshotPending` would produce it. */
function snap(
  threadId: string,
  commentCount: number,
  opts: { since?: number; evidence?: "inferred" | "protocol"; lastSignal?: number } = {},
) {
  const since = opts.since ?? T0;
  return {
    threadId,
    commentCount,
    since,
    evidence: opts.evidence ?? ("inferred" as const),
    lastSignal: opts.lastSignal ?? since,
  };
}

describe("isAnswered", () => {
  const snap1 = snap("a1", 1);

  it("is false while nothing new has arrived", () => {
    expect(isAnswered(snap1, thread("a1", ["ronica"]))).toBe(false);
  });

  it("is true once Claude adds a comment", () => {
    expect(isAnswered(snap1, thread("a1", ["ronica", "claude"]))).toBe(true);
  });

  it("is true once ANY agent adds a comment, not just claude", () => {
    // A Codex reply answers the wait exactly like Claude's
    // would — the human isn't the one still owed an answer either way.
    expect(isAnswered(snap1, thread("a1", ["ronica", "codex"]))).toBe(true);
  });

  it("stays false when the HUMAN adds a comment while waiting", () => {
    // Counting alone would clear the indicator here, which is wrong: Claude
    // still owes a reply.
    expect(isAnswered(snap1, thread("a1", ["ronica", "ronica"]))).toBe(false);
  });

  it("stays false for a thread Claude had already answered before dispatch", () => {
    // Snapshot taken when the thread already ended with a claude comment;
    // checking only the author would clear it immediately.
    const prior = snap("a1", 2);
    expect(isAnswered(prior, thread("a1", ["ronica", "claude"]))).toBe(false);
    expect(isAnswered(prior, thread("a1", ["ronica", "claude", "claude"]))).toBe(true);
  });

  it("is true when the thread was resolved while waiting", () => {
    expect(isAnswered(snap1, thread("a1", ["ronica"], { status: "resolved" }))).toBe(true);
  });

  it("is true when the thread was deleted while waiting", () => {
    expect(isAnswered(snap1, undefined)).toBe(true);
  });
});

describe("stillPending", () => {
  const snaps = [snap("a1", 1), snap("b2", 1)];

  it("keeps threads with no reply yet", () => {
    const threads = [thread("a1", ["ronica"]), thread("b2", ["ronica"])];
    expect(stillPending(snaps, threads, T0 + 1000).map((s) => s.threadId)).toEqual(["a1", "b2"]);
  });

  it("drops a thread once Claude answers it", () => {
    const threads = [thread("a1", ["ronica", "claude"]), thread("b2", ["ronica"])];
    expect(stillPending(snaps, threads, T0 + 1000).map((s) => s.threadId)).toEqual(["b2"]);
  });

  it("drops everything once the timeout passes", () => {
    const threads = [thread("a1", ["ronica"]), thread("b2", ["ronica"])];
    expect(stillPending(snaps, threads, T0 + PENDING_TIMEOUT_MS)).toEqual([]);
  });

  it("keeps a thread right up to the timeout boundary", () => {
    const threads = [thread("a1", ["ronica"])];
    expect(stillPending([snaps[0]!], threads, T0 + PENDING_TIMEOUT_MS - 1)).toHaveLength(1);
  });
});

describe("ClaudePendingTracker", () => {
  /** Tracker with a controllable clock and no real timers. */
  function makeTracker(timeoutMs = 1000) {
    let now = T0;
    const fired: Array<{ fn: () => void; ms: number }> = [];
    const changes: string[] = [];
    const tracker = new ClaudePendingTracker(
      (docKey) => changes.push(docKey),
      () => now,
      timeoutMs,
      (fn, ms) => {
        fired.push({ fn, ms });
        return fired.length as unknown as ReturnType<typeof setTimeout>;
      },
      () => undefined,
    );
    return {
      tracker,
      changes,
      advance: (ms: number) => {
        now += ms;
      },
      runTimers: () => {
        const pending = fired.splice(0, fired.length);
        for (const t of pending) t.fn();
      },
      timers: fired,
    };
  }

  const DOC = "/ws/docs/guide.md";

  it("reports nothing before anything is sent", () => {
    const { tracker } = makeTracker();
    expect(tracker.pending(DOC, [thread("a1", ["ronica"])])).toEqual([]);
  });

  it("reports a thread as pending after a dispatch", () => {
    const { tracker } = makeTracker();
    const threads = [thread("a1", ["ronica"]), thread("b2", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
  });

  it("clears the thread when Claude's reply lands", () => {
    const { tracker } = makeTracker();
    const before = [thread("a1", ["ronica"])];
    tracker.mark(DOC, before, ["a1"]);
    const after = [thread("a1", ["ronica", "claude"])];
    expect(tracker.pending(DOC, after)).toEqual([]);
    // And stays cleared on subsequent pushes.
    expect(tracker.pending(DOC, after)).toEqual([]);
  });

  it("keeps waiting when the human replies to their own thread", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, [thread("a1", ["ronica"])], ["a1"]);
    expect(tracker.pending(DOC, [thread("a1", ["ronica", "ronica"])])).toEqual(["a1"]);
  });

  it("tracks documents independently", () => {
    const { tracker } = makeTracker();
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    expect(tracker.pending("/ws/other.md", threads)).toEqual([]);
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
  });

  it("restarts the wait when the same thread is re-sent", () => {
    const { tracker, advance } = makeTracker(1000);
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    advance(900);
    tracker.mark(DOC, threads, ["a1"]);
    advance(200); // 1100ms since the first send, 200ms since the second
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
  });

  it("gives up after the timeout instead of claiming Claude is still working", () => {
    const { tracker, advance } = makeTracker(1000);
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    advance(1001);
    expect(tracker.pending(DOC, threads)).toEqual([]);
  });

  it("notifies on mark so the indicator appears before any file change", () => {
    // Nothing writes to the file when a payload goes out, so a view that only
    // re-renders on document change would show the indicator late — or never,
    // if Claude answers in one write.
    const { tracker, changes } = makeTracker();
    tracker.mark(DOC, [thread("a1", ["ronica"])], ["a1"]);
    expect(changes).toEqual([DOC]);
  });

  it("notifies on expiry so the views re-render without a file change", () => {
    const { tracker, advance, runTimers, changes } = makeTracker(1000);
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    changes.length = 0; // ignore the mark notification
    advance(1001);
    runTimers();
    expect(changes).toEqual([DOC]);
    expect(tracker.pending(DOC, threads)).toEqual([]);
  });

  it("schedules the wake-up for when the oldest entry expires", () => {
    const { tracker, timers } = makeTracker(1000);
    tracker.mark(DOC, [thread("a1", ["ronica"])], ["a1"]);
    expect(timers.at(-1)!.ms).toBe(1000);
  });

  it("marking nothing is a no-op", () => {
    const { tracker, timers, changes } = makeTracker();
    tracker.mark(DOC, [thread("a1", ["ronica"])], []);
    expect(tracker.pending(DOC, [thread("a1", ["ronica"])])).toEqual([]);
    expect(timers).toHaveLength(0);
    expect(changes).toEqual([]);
  });

  it("clear() forgets a document", () => {
    const { tracker } = makeTracker();
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    tracker.clear(DOC);
    expect(tracker.pending(DOC, threads)).toEqual([]);
  });

  it("unmark() drops only the named threads", () => {
    const { tracker, changes } = makeTracker();
    const threads = [thread("a1", ["ronica"]), thread("b2", ["ronica"])];
    tracker.mark(DOC, threads, ["a1", "b2"]);
    changes.length = 0;
    tracker.unmark(DOC, ["b2"]);
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
    expect(changes).toEqual([DOC]);
  });

  it("unmark() of the last waiting thread ends the wait", () => {
    const { tracker } = makeTracker();
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    tracker.unmark(DOC, ["a1"]);
    expect(tracker.peek(DOC).threadIds).toEqual([]);
  });

  it("unmark() of a thread that is not waiting changes nothing", () => {
    const { tracker, changes } = makeTracker();
    const threads = [thread("a1", ["ronica"])];
    tracker.mark(DOC, threads, ["a1"]);
    changes.length = 0;
    tracker.unmark(DOC, ["zz"]);
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
    expect(changes).toEqual([]);
  });

  it("dispose() cancels outstanding timers", () => {
    const cancel = vi.fn();
    const tracker = new ClaudePendingTracker(
      () => undefined,
      () => T0,
      1000,
      () => 1 as unknown as ReturnType<typeof setTimeout>,
      cancel,
    );
    tracker.mark(DOC, [thread("a1", ["ronica"])], ["a1"]);
    tracker.dispose();
    expect(cancel).toHaveBeenCalled();
  });
});

// With the MCP tools in play the tracker stops guessing. Tool
// calls say "working", mc_status says what, and the closing mc_check says done.
describe("ClaudePendingTracker — protocol evidence", () => {
  function makeTracker(timeoutMs = 1000) {
    let now = T0;
    const changes: string[] = [];
    const tracker = new ClaudePendingTracker(
      (docKey) => changes.push(docKey),
      () => now,
      timeoutMs,
      () => 0 as unknown as ReturnType<typeof setTimeout>,
      () => undefined,
    );
    return { tracker, changes, advance: (ms: number) => (now += ms) };
  }

  const DOC = "/ws/docs/guide.md";
  const threads = [thread("a1", ["ronica"])];

  it("reports how it knows, not just that it is waiting", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    const status = tracker.status(DOC, threads);
    expect(status).toMatchObject({ threadIds: ["a1"], evidence: "protocol", active: false });
  });

  it("a tool call upgrades the wait from sent to active", () => {
    const { tracker, changes } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    changes.length = 0;
    tracker.noteActivity(DOC);
    expect(tracker.status(DOC, threads).active).toBe(true);
    // No file changed, so the views only re-render if the tracker says so.
    expect(changes).toEqual([DOC]);
  });

  it("carries the phase Claude reported", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    tracker.noteActivity(DOC, { phase: "reading 2 of 3 files" });
    expect(tracker.status(DOC, threads).phase).toBe("reading 2 of 3 files");
    // A later call with no phase keeps the last one rather than blanking it.
    tracker.noteActivity(DOC);
    expect(tracker.status(DOC, threads).phase).toBe("reading 2 of 3 files");
  });

  it("a long pass that keeps reporting never times out mid-work", () => {
    const { tracker, advance } = makeTracker(1000);
    tracker.mark(DOC, threads, ["a1"], "protocol");
    for (let i = 0; i < 5; i++) {
      advance(900);
      tracker.noteActivity(DOC, { phase: `step ${i}` });
    }
    // 4.5s elapsed against a 1s timeout: the old rule would have given up long
    // ago, which was the whole complaint.
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
  });

  it("still gives up when the protocol goes silent", () => {
    const { tracker, advance } = makeTracker(1000);
    tracker.mark(DOC, threads, ["a1"], "protocol");
    tracker.noteActivity(DOC);
    advance(1001);
    expect(tracker.pending(DOC, threads)).toEqual([]);
  });

  it("a tool call upgrades an inferred wait to protocol and extends it", () => {
    // Every dispatch starts "inferred" since the mode was deleted
    // that used to mark "protocol" up front — a real tool call is now the
    // only way a wait ever earns it, and it must earn it retroactively for
    // whatever was already waiting on that document.
    const { tracker, advance } = makeTracker(1000);
    tracker.mark(DOC, threads, ["a1"], "inferred");
    advance(900);
    tracker.noteActivity(DOC);
    advance(200);
    // Still pending: the tool call reset the silence clock, and only 200ms
    // have passed since. Had it not upgraded/refreshed, 1100ms since the
    // original dispatch would have already expired it.
    expect(tracker.pending(DOC, threads)).toEqual(["a1"]);
    expect(tracker.status(DOC, threads).evidence).toBe("protocol");
  });

  it("the closing check ends the wait with no reply-shaped change at all", () => {
    // A review pass can legitimately end without replying to a thread. Waiting
    // for a reply would leave the indicator up forever in that case.
    const { tracker, changes } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    changes.length = 0;
    tracker.noteComplete(DOC);
    expect(tracker.pending(DOC, threads)).toEqual([]);
    expect(changes).toEqual([DOC]);
  });

  it("the closing check also ends a wait that never left 'inferred'", () => {
    // mc_check is itself a tool call, so it can be the very first signal a
    // file gets — a pass that only verifies and never otherwise reports must
    // still clear the indicator, not leave an "inferred" wait stuck forever.
    const { tracker, changes } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "inferred");
    changes.length = 0;
    tracker.noteComplete(DOC);
    expect(tracker.pending(DOC, threads)).toEqual([]);
    expect(changes).toEqual([DOC]);
  });

  it("completing a document nobody is waiting on notifies nothing", () => {
    const { tracker, changes } = makeTracker();
    tracker.noteComplete(DOC);
    expect(changes).toEqual([]);
  });

  it("a phase with no file reaches every waiting document", () => {
    const { tracker } = makeTracker();
    const other = "/ws/docs/other.md";
    tracker.mark(DOC, threads, ["a1"], "protocol");
    tracker.mark(other, threads, ["a1"], "protocol");
    tracker.noteActivityEverywhere({ phase: "reading 2 of 3 files" });
    expect(tracker.status(DOC, threads).phase).toBe("reading 2 of 3 files");
    expect(tracker.status(other, threads).phase).toBe("reading 2 of 3 files");
  });

  it("a new dispatch forgets the previous pass's progress", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    tracker.noteActivity(DOC, { phase: "old news" });
    tracker.mark(DOC, threads, ["a1"], "protocol");
    expect(tracker.status(DOC, threads)).toMatchObject({ active: false, phase: undefined });
  });
});

describe("pendingLabel", () => {
  it("keeps the vague wording when the wait is inferred", () => {
    // It is a guess, and it should read like one.
    expect(pendingLabel({ evidence: "inferred", active: true, phase: "ignored" })).toBe(
      "Waiting for the agent…",
    );
  });

  it("an inferred wait names no agent, even if a slug somehow got attached", () => {
    // The wording rule: an inferred wait is a guess that something read the
    // prompt; nothing says who, so the label is generic whatever `agent` holds.
    expect(pendingLabel({ evidence: "inferred", active: true, agent: "codex" })).toBe(
      "Waiting for the agent…",
    );
    expect(pendingLabel({ evidence: "inferred", active: false })).toBe("Waiting for the agent…");
  });

  it("names the phase when the agent reported one", () => {
    expect(
      pendingLabel({ evidence: "protocol", active: true, phase: "opening threads", agent: "claude" }),
    ).toBe("Claude: opening threads");
  });

  it("claims work only once a tool call has actually arrived", () => {
    expect(pendingLabel({ evidence: "protocol", active: false, agent: "claude" })).toBe("Sent to Claude…");
    expect(pendingLabel({ evidence: "protocol", active: true, agent: "claude" })).toBe(
      "Claude is working on this file…",
    );
  });

  it("protocol evidence with no agent recorded reads generic, not Claude", () => {
    expect(pendingLabel({ evidence: "protocol", active: false })).toBe("Sent to the agent…");
    expect(pendingLabel({ evidence: "protocol", active: true })).toBe(
      "The agent is working on this file…",
    );
    expect(pendingLabel({ evidence: "protocol", active: true, phase: "reading" })).toBe("Agent: reading");
  });

  // Protocol evidence names whichever agent actually earned
  // it — a Codex-only wait says Codex throughout.
  it("names Codex when the protocol evidence came from Codex", () => {
    expect(pendingLabel({ evidence: "protocol", active: true, phase: "reading", agent: "codex" })).toBe(
      "Codex: reading",
    );
    expect(pendingLabel({ evidence: "protocol", active: true, agent: "codex" })).toBe(
      "Codex is working on this file…",
    );
    expect(pendingLabel({ evidence: "protocol", active: false, agent: "codex" })).toBe(
      "Sent to Codex…",
    );
  });

  it("reads as 'the agent' for the generic slug (an unknown/absent session)", () => {
    // "agent" is the literal fallback slug `SessionRegistry.slugFor` returns
    // for a session it never saw `initialize` on — distinct from a slug
    // `agentSlugFromClientName` derived from an actual (if unrecognized)
    // client name, which gets its own capitalized name instead.
    expect(pendingLabel({ evidence: "protocol", active: true, agent: "agent" })).toBe(
      "The agent is working on this file…",
    );
  });

  it("title-cases an unrecognized-but-real client slug rather than genericizing it", () => {
    expect(pendingLabel({ evidence: "protocol", active: true, agent: "my-weird-client" })).toBe(
      "My-weird-client is working on this file…",
    );
  });
});

// The tracker learns which agent a protocol wait belongs to
// from the tool calls themselves.
describe("ClaudePendingTracker — agent attribution", () => {
  function makeTracker() {
    let now = T0;
    const tracker = new ClaudePendingTracker(
      () => undefined,
      () => now,
      1000,
      () => 0 as unknown as ReturnType<typeof setTimeout>,
      () => undefined,
    );
    return { tracker, advance: (ms: number) => (now += ms) };
  }

  const DOC = "/ws/docs/guide.md";
  const threads = [thread("a1", ["ronica"])];

  it("learns the agent from noteActivity and reports it in status()", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "inferred");
    tracker.noteActivity(DOC, { agent: "codex" });
    expect(tracker.status(DOC, threads).agent).toBe("codex");
  });

  it("keeps the last-known agent when a later call carries none", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "inferred");
    tracker.noteActivity(DOC, { agent: "codex", phase: "step 1" });
    tracker.noteActivity(DOC, { phase: "step 2" });
    expect(tracker.status(DOC, threads)).toMatchObject({ agent: "codex", phase: "step 2" });
  });

  it("a fresh dispatch forgets the previous pass's agent, same as its phase", () => {
    const { tracker } = makeTracker();
    tracker.mark(DOC, threads, ["a1"], "protocol");
    tracker.noteActivity(DOC, { agent: "codex" });
    tracker.mark(DOC, threads, ["a1"], "protocol");
    expect(tracker.status(DOC, threads).agent).toBeUndefined();
  });
});

describe("a wait that ends because its thread was answered", () => {
  it("is announced, after the caller has its answer: nobody else would tell the status bar", async () => {
    const changed = vi.fn();
    const tracker = new ClaudePendingTracker(changed);
    tracker.mark("doc", [thread("a1", ["ronica"])], ["a1"]);
    tracker.noteActivity("doc", { agent: "claude" });
    changed.mockClear();
    const answered = [{ ...thread("a1", ["ronica", "claude"]), comments: [{ author: "ronica" }, { author: "claude", agent: true }] }];
    expect(tracker.status("doc", answered).threadIds).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(tracker.peek("doc").threadIds).toEqual([]);
    tracker.dispose();
  });
});
