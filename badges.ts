// Pure logic for bb-plugin-thread-badges (no React or SDK runtime imports so
// it can be tested directly with `node --test`).

export interface Settings {
  showBranch: boolean;
  hideDefaultBranch: boolean;
  showPullRequest: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  showBranch: true,
  hideDefaultBranch: true,
  showPullRequest: true,
};

export function resolveSettings(values: Record<string, unknown> | null | undefined): Settings {
  const flag = (key: keyof Settings) =>
    typeof values?.[key] === "boolean" ? (values[key] as boolean) : DEFAULT_SETTINGS[key];
  return {
    showBranch: flag("showBranch"),
    hideDefaultBranch: flag("hideDefaultBranch"),
    showPullRequest: flag("showPullRequest"),
  };
}

export interface ThreadLike {
  environment?: {
    id?: string | null;
    branchName?: string | null;
  } | null;
}

export interface GitBranch {
  current: string | null;
  defaultBranch: string;
}

export interface PullRequest {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  state: "draft" | "open" | "merged" | "closed";
  attention: string;
  checks: {
    state: string;
    totalCount: number;
    passedCount: number;
    failedCount: number;
    pendingCount: number;
  };
  review: { state: string };
}

export interface GitData {
  settings: Settings;
  /** Live branch per environment id; missing while loading or for non-git environments. */
  branches: Record<string, GitBranch>;
  /** What bb--github-pr-status reports per environment id; may be stale, see currentPullRequest. */
  pullRequests: Record<string, PullRequest>;
}

/** Distinct environment ids of every thread a list may draw. */
export function environmentIds(threads: readonly ThreadLike[]): string[] {
  const ids = new Set<string>();
  for (const thread of threads) {
    if (thread.environment?.id) ids.add(thread.environment.id);
  }
  return [...ids];
}

/** Git's live answer for the thread's environment; undefined while loading or for non-git environments. */
export function gitBranch(thread: ThreadLike, data: GitData): GitBranch | undefined {
  const environmentId = thread.environment?.id;
  return environmentId ? data.branches[environmentId] : undefined;
}

/**
 * The checked-out branch: git's live answer, else what bb recorded for the
 * environment while git has not answered or the machine is offline. Null for
 * a detached HEAD or when nothing is known.
 */
export function currentBranch(thread: ThreadLike, data: GitData): string | null {
  const git = gitBranch(thread, data);
  return git ? git.current : (thread.environment?.branchName ?? null);
}

/** The branch to show, or null when it is unknown, hidden, or turned off. */
export function visibleBranch(thread: ThreadLike, data: GitData): string | null {
  if (!data.settings.showBranch) return null;
  const git = gitBranch(thread, data);
  const branch = currentBranch(thread, data);
  if (!branch) return null;
  if (data.settings.hideDefaultBranch && git && branch === git.defaultBranch) return null;
  return branch;
}

export type PullRequestView =
  | { kind: "none" }
  /** bb reported a PR, but for a branch other than the checked-out one. */
  | { kind: "stale" }
  | { kind: "current"; pullRequest: PullRequest };

/**
 * The PR to show for a thread. bb--github-pr-status keeps an environment's
 * PR after its branch changes: switch a checkout back to main once its PR
 * merged and it still reports that PR, as do new threads on the checkout.
 * Show a PR only when its head is the branch checked out now.
 */
export function currentPullRequest(thread: ThreadLike, data: GitData): PullRequestView {
  const environmentId = thread.environment?.id;
  const pr = data.settings.showPullRequest && environmentId ? data.pullRequests[environmentId] : undefined;
  if (!pr) return { kind: "none" };
  if (pr.headRefName !== currentBranch(thread, data)) return { kind: "stale" };
  return { kind: "current", pullRequest: pr };
}

// bb's theme tokens, the same ones its own PR badge uses, so custom palettes apply.
export const FAILURE = "text-destructive-text";
export const PENDING = "text-[color:var(--attention)]";
export const SUCCESS = "text-success-foreground";
export const MUTED = "text-muted-foreground";

export const STATE_STYLE: Record<PullRequest["state"], { icon: string; className: string }> = {
  open: { icon: "GitPullRequest", className: SUCCESS },
  draft: { icon: "GitPullRequestDraft", className: MUTED },
  merged: { icon: "GitMerge", className: "text-pr-merged" },
  closed: { icon: "GitPullRequestClosed", className: FAILURE },
};

/** A trailing glyph for what the PR is waiting on; null when nothing stands out. */
export function attentionGlyph(attention: string): { icon: string; className: string; label: string } | null {
  switch (attention) {
    case "checks_failed":
      return { icon: "X", className: FAILURE, label: "Checks failed" };
    case "changes_requested":
      return { icon: "X", className: FAILURE, label: "Changes requested" };
    case "conflicts":
      return { icon: "X", className: FAILURE, label: "Merge conflicts" };
    case "blocked":
      return { icon: "X", className: FAILURE, label: "Blocked" };
    case "checks_pending":
      return { icon: "Dot", className: PENDING, label: "Checks running" };
    case "queued":
      return { icon: "Dot", className: PENDING, label: "In merge queue" };
    case "review_requested":
      return { icon: "Eye", className: MUTED, label: "Review requested" };
    case "ready_to_merge":
      return { icon: "Check", className: SUCCESS, label: "Ready to merge" };
    default:
      return null;
  }
}

export function describe(pr: PullRequest): string {
  const { checks } = pr;
  const checkText =
    checks.totalCount === 0
      ? "no checks"
      : [
          `${checks.passedCount}/${checks.totalCount} passed`,
          checks.failedCount ? `${checks.failedCount} failed` : null,
          checks.pendingCount ? `${checks.pendingCount} running` : null,
        ]
          .filter(Boolean)
          .join(", ");
  return [
    `#${pr.number} ${pr.title}`,
    `State: ${pr.state} · Review: ${pr.review.state.replace(/_/g, " ")}`,
    `Checks: ${checkText}`,
  ].join("\n");
}
