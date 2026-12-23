import { getCliRunner, type CliRunner } from "./cli";

export type ChangeStatus = "A" | "M" | "R";

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  oldPath?: string;
}

export interface LineRange {
  /** 1-based, inclusive. */
  start: number;
  /** 1-based, inclusive. */
  end: number;
}

const MARKDOWN_EXTENSIONS = [".md", ".markdown"];

export function looksLikeMarkdown(p: string): boolean {
  const lower = p.toLowerCase();
  return MARKDOWN_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * `git diff --name-status -M` against the merge-base of `<baseRef>...HEAD` (three-dot,
 * so we get exactly what GitHub / GitLab show in the PR diff). Filters to added /
 * modified / renamed markdown files.
 */
export async function listChangedMarkdownFiles(
  repoRoot: string,
  baseRef: string,
  runner: CliRunner = getCliRunner(),
): Promise<ChangedFile[]> {
  const res = await runner(
    "git",
    ["diff", "--name-status", "-M", `${baseRef}...HEAD`],
    { cwd: repoRoot },
  );
  if (res.code !== 0) {
    throw new Error(`git diff failed: ${res.stderr.trim() || res.stdout.trim()}`);
  }
  return parseNameStatus(res.stdout).filter((f) => looksLikeMarkdown(f.path));
}

export function parseNameStatus(stdout: string): ChangedFile[] {
  const out: ChangedFile[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const parts = line.split("\t");
    const tag = parts[0] ?? "";
    if (!tag) continue;
    const code = tag[0];
    if (code === "A" && parts.length >= 2) {
      out.push({ path: parts[1], status: "A" });
    } else if (code === "M" && parts.length >= 2) {
      out.push({ path: parts[1], status: "M" });
    } else if (code === "R" && parts.length >= 3) {
      out.push({ path: parts[2], status: "R", oldPath: parts[1] });
    }
    // D (deleted), T (type change), U (unmerged), C (copy) are skipped:
    // - D has no head-side line to anchor to
    // - T/U/C are edge cases we don't need in v1
  }
  return out;
}

/**
 * Added-line ranges for one file. Parses `git diff --unified=0` hunks of
 * the form `@@ -A,B +C,D @@` and emits the head-side ranges that contain
 * at least one `+` line.
 */
export async function addedLineRanges(
  repoRoot: string,
  baseRef: string,
  filePath: string,
  runner: CliRunner = getCliRunner(),
): Promise<LineRange[]> {
  const res = await runner(
    "git",
    ["diff", "--unified=0", `${baseRef}...HEAD`, "--", filePath],
    { cwd: repoRoot },
  );
  if (res.code !== 0) return [];
  return parseUnifiedHunkRanges(res.stdout);
}

/**
 * Parse the head-side line ranges from a `git diff --unified=0` output.
 *
 * Header form: `@@ -A[,B] +C[,D] @@ [section]`. When D is absent it
 * defaults to 1 (per the diff spec). D==0 means "no added lines" (pure
 * deletion at line C); we skip those entirely.
 */
export function parseUnifiedHunkRanges(stdout: string): LineRange[] {
  const out: LineRange[] = [];
  const re = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
  for (const line of stdout.split("\n")) {
    const m = re.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] !== undefined ? Number(m[2]) : 1;
    if (count === 0) continue; // deletion-only hunk
    out.push({ start, end: start + count - 1 });
  }
  return out;
}

/** Where a head-side line sits in the diff. For an added line, `oldLine` is the next base-side line. */
export interface DiffLine {
  oldLine: number;
  newLine: number;
  added: boolean;
}

/** Locate a head-side line in one file's `git diff --unified=0` output, counting as GitLab does. */
export function locateHeadLine(diff: string, line: number): DiffLine {
  const baseIsEmpty = /^new file mode |^index (?:0+|e69de29[0-9a-f]*)\.\./m.test(diff);
  let shift = 0;
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = [m[1], m[2] ?? "1", m[3], m[4] ?? "1"].map(Number);
    // With a count of 0, git gives the line before the hunk instead of its first line.
    const newFirst = newCount === 0 ? newStart + 1 : newStart;
    if (line < newFirst) break;
    const oldNext = oldCount === 0 ? oldStart + 1 : oldStart + oldCount;
    if (line < newFirst + newCount) return { oldLine: baseIsEmpty ? 0 : oldNext, newLine: line, added: true };
    shift = oldNext - (newFirst + newCount);
  }
  return { oldLine: line + shift, newLine: line, added: false };
}

export function lineInRanges(line: number, ranges: readonly LineRange[]): boolean {
  for (const r of ranges) {
    if (line >= r.start && line <= r.end) return true;
  }
  return false;
}

/**
 * Resolve the merge-base of `<baseRef>` and HEAD. Used both for the
 * three-dot diff and (on GitLab) for the `base_sha` of inline notes.
 */
export async function mergeBaseSha(
  repoRoot: string,
  baseRef: string,
  runner: CliRunner = getCliRunner(),
): Promise<string> {
  const res = await runner("git", ["merge-base", baseRef, "HEAD"], { cwd: repoRoot });
  if (res.code !== 0) {
    throw new Error(`git merge-base failed: ${res.stderr.trim()}`);
  }
  return res.stdout.trim();
}

export async function headSha(
  repoRoot: string,
  runner: CliRunner = getCliRunner(),
): Promise<string> {
  const res = await runner("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  if (res.code !== 0) throw new Error(`git rev-parse HEAD failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

/** Current checked-out branch name, or "HEAD" when in a detached state. */
export async function currentBranch(
  repoRoot: string,
  runner: CliRunner = getCliRunner(),
): Promise<string> {
  const res = await runner("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: repoRoot });
  if (res.code !== 0) {
    throw new Error(`git rev-parse --abbrev-ref HEAD failed: ${res.stderr.trim()}`);
  }
  return res.stdout.trim();
}

/**
 * Repo default branch as recorded by `origin/HEAD` (e.g. "main"), or null
 * when it isn't resolvable locally (`git remote set-head` never run). Callers
 * fall back to a name match against "main"/"master".
 */
export async function defaultBranch(
  repoRoot: string,
  runner: CliRunner = getCliRunner(),
): Promise<string | null> {
  const res = await runner(
    "git",
    ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    { cwd: repoRoot },
  );
  if (res.code !== 0) return null;
  const m = /^refs\/remotes\/origin\/(.+)$/.exec(res.stdout.trim());
  return m ? m[1] : null;
}

export async function originRemoteUrl(
  repoRoot: string,
  runner: CliRunner = getCliRunner(),
): Promise<string> {
  const res = await runner("git", ["remote", "get-url", "origin"], { cwd: repoRoot });
  if (res.code !== 0) throw new Error(`git remote get-url origin failed: ${res.stderr.trim()}`);
  return res.stdout.trim();
}

/**
 * Parse a git remote URL into `{ host, owner, repo }`. Accepts both
 * `git@host:owner/repo.git` and `https://host/owner/repo[.git]`.
 */
export function parseRemoteUrl(url: string): { host: string; owner: string; repo: string } | null {
  const trimmed = url.trim().replace(/\.git$/, "");
  // Match `scheme://` URLs first — they're the more specific form. The
  // SSH `git@host:path` shorthand is tried only when no scheme is present
  // (otherwise `ssh://git@host:port/path` would be misread as SSH).
  const urlForm = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)\/([^/]+)$/.exec(trimmed);
  if (urlForm) return { host: urlForm[1], owner: urlForm[2], repo: urlForm[3] };
  const ssh = /^[^@]+@([^:]+):(.+?)\/([^/]+)$/.exec(trimmed);
  if (ssh) return { host: ssh[1], owner: ssh[2], repo: ssh[3] };
  return null;
}
