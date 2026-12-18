/**
 * Everything the runtime does with git: the run's own branch and worktree, saving a stage's edits
 * as a commit, throwing a stage's edits away, and listing the files that changed. A worktree keeps
 * the person's own checkout untouched.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { EventLog } from "./events.ts";
import { acceptancePath } from "./extensions/acceptance-test.ts";
import { listChanges } from "./guard.ts";

const git = promisify(execFile);

async function gitConfigValue(cwd: string, key: string): Promise<string> {
  try {
    const { stdout } = await git("git", ["config", "--get", key], { cwd });
    return stdout.trim();
  } catch {
    return "";
  }
}

/** Fallback git author/committer config, added only when neither environment nor git config sets it. */
async function identityFallbackArgs(cwd: string): Promise<string[]> {
  const fallback: string[] = [];
  const hasName =
    Boolean(process.env.GIT_AUTHOR_NAME?.trim() && process.env.GIT_COMMITTER_NAME?.trim()) ||
    Boolean(await gitConfigValue(cwd, "user.name"));
  const hasEmail =
    Boolean(process.env.GIT_AUTHOR_EMAIL?.trim() && process.env.GIT_COMMITTER_EMAIL?.trim()) ||
    Boolean(await gitConfigValue(cwd, "user.email"));
  if (!hasName) fallback.push("-c", "user.name=software-factory");
  if (!hasEmail) fallback.push("-c", "user.email=factory@localhost");
  return fallback;
}

export async function inGit(cwd: string, args: string[]): Promise<string> {
  const prefix = args[0] === "commit" ? await identityFallbackArgs(cwd) : [];
  const { stdout } = await git("git", [...prefix, ...args], {
    cwd,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

export interface Worktree {
  branch: string;
  /** The folder of the worktree. */
  path: string;
  /** The commit the branch started from. */
  baseCommit: string;
}

/**
 * Makes the branch `factory/issue-N` in its own worktree. Returns a sentence saying why not
 * (a leftover from an earlier run) instead of a worktree when it must not go on.
 */
export async function createWorktree(
  repoRoot: string,
  issueNumber: number,
  env: NodeJS.ProcessEnv,
  log: EventLog,
): Promise<Worktree | string> {
  const branch = `factory/issue-${issueNumber}`;
  const path = join(repoRoot, ".factory", "worktrees", `issue-${issueNumber}`);
  if (existsSync(path)) {
    return `${path} already exists from an earlier run. Remove it first: git worktree remove --force ".factory/worktrees/issue-${issueNumber}" && git branch -D ${branch}`;
  }
  mkdirSync(dirname(path), { recursive: true });
  // Forget worktree records whose folder is gone (a self-hosted runner keeps .git between runs).
  await inGit(repoRoot, ["worktree", "prune"]);
  const leftover = (await inGit(repoRoot, ["branch", "--list", branch])) !== "";
  if (leftover && env.GITHUB_ACTIONS !== "true") {
    // On a personal computer the branch may hold work that was never pushed.
    return `The branch ${branch} already exists from an earlier run. It may hold work you have not pushed. If you do not need it, remove it first: git branch -D ${branch}`;
  }
  if (leftover) {
    log.emit("worktree.branch-reset", { branch, note: "leftover branch recreated from HEAD" });
  }
  // In GitHub Actions the branch is only a leftover of an earlier run: -B recreates it from HEAD.
  await inGit(repoRoot, ["worktree", "add", "-q", leftover ? "-B" : "-b", branch, path, "HEAD"]);
  log.emit("worktree.created", { branch });
  return { branch, path, baseCommit: await inGit(path, ["rev-parse", "HEAD"]) };
}

/** The files the worktree has changed but not yet committed (new, edited or deleted). */
export async function uncommittedFiles(worktree: string): Promise<string[]> {
  return (await listChanges(worktree)).map((change) => change.path);
}

/** The files the branch changed compared with `base`. */
export async function changedFilesSince(worktree: string, base: string): Promise<string[]> {
  const files = await inGit(worktree, ["diff", "--name-only", base, "HEAD"]);
  return files ? files.split("\n") : [];
}

/** Throws away every edit and new file since `commit`, keeping the worktree's installed node_modules. */
export async function throwAwayEdits(worktree: string, commit: string): Promise<void> {
  await inGit(worktree, ["reset", "--hard", "-q", commit]);
  await inGit(worktree, ["clean", "-fdq", "-e", "node_modules"]);
}

/**
 * Keeps a stage's edits as a commit. Returns the new commit, or undefined when nothing changed.
 * node_modules is gitignored, and naming an ignored path in a pathspec makes `git add` fail, so add
 * everything and then unstage it in case it was linked in (a symlink is not matched by the
 * directory rule `node_modules/`).
 */
export async function keepEdits(worktree: string, message: string): Promise<string | undefined> {
  await inGit(worktree, ["add", "-A"]);
  await inGit(worktree, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", "node_modules"]);
  if (!(await inGit(worktree, ["diff", "--cached", "--name-only"]))) return undefined;
  await inGit(worktree, ["commit", "-q", "-m", message]);
  return inGit(worktree, ["rev-parse", "HEAD"]);
}

/** True when the worktree already holds the acceptance test, so the commit that has it can lock it. */
export function hasAcceptanceTest(worktree: string, issueNumber: number): boolean {
  return existsSync(join(worktree, acceptancePath(issueNumber)));
}
