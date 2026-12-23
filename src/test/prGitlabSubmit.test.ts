// GitLab MR submit — the payload that goes over the wire.
//
// Submitting drafts to GitLab failed because `position[head_sha]` carried the
// *local* HEAD: the PR controller overwrote `ctx.headSha` with `git rev-parse
// HEAD` at session start, and GitLab rejects (or silently fails to anchor) a
// position whose SHAs it has never seen. GitHub's payload has the same field
// (`commit_id`), so both platforms are asserted here against a context where
// the local checkout is ahead of the pushed head.

import { createHash } from "crypto";
import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { getCliRunner, setCliRunner, type RunCliResult } from "../pr/cli";
import { locateHeadLine } from "../pr/diff";
import { githubPlatform } from "../pr/platforms/github";
import { gitlabPlatform, positionFailureMessage } from "../pr/platforms/gitlab";
import type { PrComment, PrContext } from "../pr/types";

const realRunner = getCliRunner();
afterEach(() => setCliRunner(realRunner));

/** An MR context whose working copy sits two commits ahead of the pushed head. */
function mrCtx(o: Partial<PrContext> = {}): PrContext {
  return {
    platform: "gitlab",
    remoteUrl: "git@gitlab.com:o/r.git",
    repoRoot: "/repo",
    baseSha: "base111",
    headSha: "pushedhead222",
    localHeadSha: "localonly333",
    startSha: "start444",
    baseRef: "main",
    prNumber: 7,
    projectId: "o%2Fr",
    prUrl: "https://gitlab.com/o/r/-/merge_requests/7",
    owner: "o",
    repo: "r",
    host: "gitlab.com",
    ...o,
  };
}

const comment: PrComment = { path: "docs/a.md", body: "nit: wording", line: 12, side: "RIGHT" };

/** A GitLab discussion response that reports the note as anchored. */
const anchoredOk: RunCliResult = {
  code: 0,
  stdout: JSON.stringify({ notes: [{ id: 1, position: { new_line: 12 } }] }),
  stderr: "",
};

function captureRunner(result: RunCliResult = anchoredOk): {
  calls: Array<{ bin: string; args: string[]; stdin?: string }>;
} {
  const calls: Array<{ bin: string; args: string[]; stdin?: string }> = [];
  setCliRunner(async (bin, args, opts) => {
    calls.push({ bin, args, stdin: opts?.stdin });
    return result;
  });
  return { calls };
}

describe("gitlabPlatform.submitReview position payload", () => {
  it("posts the SHAs GitLab knows, never the local-only HEAD", async () => {
    const { calls } = captureRunner();
    await gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [comment] });

    const body = JSON.parse(calls[0].stdin!) as { position: Record<string, unknown> };
    expect(body.position.head_sha).toBe("pushedhead222");
    expect(body.position.base_sha).toBe("base111");
    expect(body.position.start_sha).toBe("start444");
    // The regression itself: the local HEAD must appear nowhere in the payload.
    expect(calls[0].stdin).not.toContain("localonly333");
  });

  it("sends one anchored discussion per draft", async () => {
    const { calls } = captureRunner();
    await gitlabPlatform.submitReview(mrCtx(), {
      verdict: "comment",
      comments: [comment, { ...comment, line: 30, body: "second" }],
    });
    const discussions = calls.filter((c) =>
      c.args.includes("projects/o%2Fr/merge_requests/7/discussions"),
    );
    expect(discussions).toHaveLength(2);
    for (const d of discussions) {
      const payload = JSON.parse(d.stdin!) as { position: { position_type: string; new_line: number } };
      expect(payload.position.position_type).toBe("text");
      // Added lines anchor on new_line only — GitLab requires old_line be absent.
      expect(payload.position).not.toHaveProperty("old_line");
      expect(d.args).toContain("--input");
      expect(d.args).toContain("-");
    }
  });

  it("falls back to base_sha when the MR reported no start_sha", async () => {
    const { calls } = captureRunner();
    await gitlabPlatform.submitReview(mrCtx({ startSha: undefined }), {
      verdict: "comment",
      comments: [comment],
    });
    const body = JSON.parse(calls[0].stdin!) as { position: { start_sha: string } };
    expect(body.position.start_sha).toBe("base111");
  });

  it("reports an unanchored note as a failure instead of a silent success", async () => {
    // GitLab answering 200 with `position: null` means the note landed as a
    // general MR comment — the draft did not become a diff thread.
    captureRunner({ code: 0, stdout: JSON.stringify({ notes: [{ id: 1 }] }), stderr: "" });
    await expect(
      gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [comment] }),
    ).rejects.toThrow(/did not anchor it to the diff/);
  });

  it("keeps the unanchored error rather than rewriting it as a parse failure", async () => {
    // The two used to share a try block, so the anchoring error was caught by
    // its own catch and replaced with "unexpected response".
    captureRunner({ code: 0, stdout: JSON.stringify({ notes: [{ id: 1 }] }), stderr: "" });
    await expect(
      gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [comment] }),
    ).rejects.toThrow(/aren't pushed|part of the MR's diff/);
  });

  it("still reports genuinely unparseable output as such", async () => {
    captureRunner({ code: 0, stdout: "<html>gateway timeout</html>", stderr: "" });
    await expect(
      gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [comment] }),
    ).rejects.toThrow(/unexpected response/);
  });
});

/** Base lines 5–6 became head lines 5–7, then two lines were added after base line 20. */
const DIFF = [
  "diff --git a/docs/a.md b/docs/a.md",
  "index 1111111..2222222 100644",
  "--- a/docs/a.md",
  "+++ b/docs/a.md",
  "@@ -5,2 +5,3 @@",
  "-old", "-old", "+new", "+new", "+new",
  "@@ -20,0 +22,2 @@",
  "+new", "+new",
].join("\n");

describe("locateHeadLine", () => {
  it.each([
    ["before every hunk", 4, 4, false],
    ["in a replacement, after the removed lines", 5, 7, true],
    ["the replacement's last line", 7, 7, true],
    ["unchanged, below a hunk that grew", 8, 7, false],
    ["in a pure insertion", 22, 21, true],
    ["below everything", 24, 21, false],
  ])("%s", (_name, line, oldLine, added) => {
    expect(locateHeadLine(DIFF, line)).toEqual({ oldLine, newLine: line, added });
  });

  it("counts from below a pure deletion", () => {
    const diff = "@@ -3,2 +2,0 @@\n-old\n-old";
    expect(locateHeadLine(diff, 2).oldLine).toBe(2);
    expect(locateHeadLine(diff, 3).oldLine).toBe(5);
  });

  it("tells a new file from lines added at the top of an old one", () => {
    const hunk = "@@ -0,0 +1,3 @@\n+a\n+b\n+c";
    expect(locateHeadLine(`new file mode 100644\nindex 0000000..2222222\n${hunk}`, 2).oldLine).toBe(0);
    expect(locateHeadLine(`index 1111111..2222222 100644\n${hunk}`, 2).oldLine).toBe(1);
  });
});

describe("gitlabPlatform multi-line comments", () => {
  const withDiff = (diff: RunCliResult): { posted: Array<Record<string, unknown>>; git: string[][] } => {
    const posted: Array<Record<string, unknown>> = [];
    const git: string[][] = [];
    setCliRunner(async (bin, args, opts) => {
      if (bin === "git") {
        git.push(args);
        return diff;
      }
      posted.push((JSON.parse(opts!.stdin!) as { position: Record<string, unknown> }).position);
      return anchoredOk;
    });
    return { posted, git };
  };

  it("posts the whole range, from an unchanged line to an added one", async () => {
    const { posted, git } = withDiff({ code: 0, stdout: DIFF, stderr: "" });
    await gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [{ ...comment, startLine: 4, line: 6 }] });
    const sha = createHash("sha1").update("docs/a.md").digest("hex");
    expect(posted[0].new_line).toBe(6);
    expect(posted[0].line_range).toEqual({
      start: { line_code: `${sha}_4_4`, old_line: 4, new_line: 4 },
      end: { line_code: `${sha}_7_6`, type: "new", new_line: 6 },
    });
    expect(git[0]).toEqual(expect.arrayContaining(["base111", "pushedhead222", "docs/a.md"]));
  });

  it("sends no range for a single line", async () => {
    const { posted, git } = withDiff({ code: 0, stdout: DIFF, stderr: "" });
    await gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [{ ...comment, line: 6 }] });
    expect(posted[0]).not.toHaveProperty("line_range");
    expect(git).toEqual([]);
  });

  it("still posts, on the last line, when git doesn't have the MR's commits", async () => {
    const { posted } = withDiff({ code: 128, stdout: "", stderr: "fatal: bad object" });
    await gitlabPlatform.submitReview(mrCtx(), { verdict: "comment", comments: [{ ...comment, startLine: 4, line: 6 }] });
    expect(posted[0].new_line).toBe(6);
    expect(posted[0]).not.toHaveProperty("line_range");
  });

  it("reads the range back", async () => {
    const note = (id: number, position: unknown): unknown => ({ id: `d${id}`, notes: [{ id, body: "b", created_at: "2026-07-01T00:00:00Z", position }] });
    const at = { new_path: "docs/a.md", old_path: "docs/a.md" };
    setCliRunner(async () => ({
      code: 0,
      stdout: JSON.stringify([
        note(1, { ...at, new_line: 9, line_range: { start: { new_line: 3, old_line: null }, end: { new_line: 9 } } }),
        note(2, { ...at, new_line: 9, line_range: { start: { new_line: 9 }, end: { new_line: 9 } } }),
        note(3, { ...at, new_line: 9, line_range: null }),
        note(4, { ...at, new_line: null, old_line: 8, line_range: { start: { old_line: 6, new_line: null }, end: { old_line: 8 } } }),
      ]),
      stderr: "",
    }));
    const out = await gitlabPlatform.listExistingComments(mrCtx());
    expect(out.map((c) => [c.startLine, c.line])).toEqual([[3, 9], [undefined, 9], [undefined, 9], [6, 8]]);
  });
});

describe("positionFailureMessage", () => {
  it("blames the unpushed branch when the local head has drifted", () => {
    const msg = positionFailureMessage(mrCtx(), "docs/a.md", 12, "400 Bad Request");
    expect(msg).toContain("aren't pushed");
    expect(msg).toContain("docs/a.md:12");
    expect(msg).toContain("400 Bad Request");
  });

  it("points at the diff when local and pushed heads agree", () => {
    const msg = positionFailureMessage(
      mrCtx({ localHeadSha: "pushedhead222" }),
      "docs/a.md",
      12,
      "400",
    );
    expect(msg).not.toContain("aren't pushed");
    expect(msg).toContain("main");
  });

  it("says nothing about pushing when the local head is unknown", () => {
    const msg = positionFailureMessage(mrCtx({ localHeadSha: undefined }), "a.md", 1, "400");
    expect(msg).not.toContain("aren't pushed");
  });
});

// The platform adapters above are given a correct context. The bug was one
// layer up: the controller reassigned `ctx.headSha = localHead` at session
// start, so by submit time the "platform head" WAS the local head and no
// adapter test could see it. The controller needs a live extension host, so
// the invariant is asserted against its source — the same approach the release
// pipeline tests use for the YAML nobody can run locally.
describe("the PR controller never overwrites the platform's head SHA", () => {
  const controller = readFileSync(
    resolve(__dirname, "../pr/prReviewController.ts"),
    "utf8",
  );

  it("assigns the local HEAD to localHeadSha, not headSha", () => {
    expect(controller).toContain("ctx.localHeadSha = localHead");
    expect(controller).not.toMatch(/ctx\.headSha\s*=/);
  });

  it("still reads the local HEAD, so the divergence is known", () => {
    expect(controller).toContain("readHeadSha(repoRoot)");
  });
});

describe("githubPlatform.submitReview commit_id", () => {
  it("uses the PR head the platform reported, not the local checkout", async () => {
    const { calls } = captureRunner({
      code: 0,
      stdout: JSON.stringify({ html_url: "https://github.com/o/r/pull/7#r1" }),
      stderr: "",
    });
    await githubPlatform.submitReview(
      mrCtx({ platform: "github", host: "github.com", remoteUrl: "git@github.com:o/r.git" }),
      { verdict: "comment", comments: [comment] },
    );
    const body = JSON.parse(calls[0].stdin!) as { commit_id: string };
    expect(body.commit_id).toBe("pushedhead222");
    expect(calls[0].stdin).not.toContain("localonly333");
  });
});
