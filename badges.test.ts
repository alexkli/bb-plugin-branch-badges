import assert from "node:assert/strict";
import { describe as suite, it } from "node:test";
import {
  DEFAULT_SETTINGS,
  attentionGlyph,
  currentBranch,
  currentPullRequest,
  describe,
  environmentIds,
  resolveSettings,
  visibleBranch,
  type GitData,
  type PullRequest,
  type ThreadLike,
} from "./badges.ts";
import plugin from "./server.ts";

function makePr(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    number: 42,
    title: "Add thread badges",
    url: "https://github.com/example/repo/pull/42",
    headRefName: "feat/badges",
    state: "open",
    attention: "ready_to_merge",
    checks: {
      state: "success",
      totalCount: 3,
      passedCount: 3,
      failedCount: 0,
      pendingCount: 0,
    },
    review: { state: "approved" },
    ...overrides,
  };
}

function makeData(overrides: Partial<GitData> = {}): GitData {
  return {
    settings: { ...DEFAULT_SETTINGS },
    branches: {},
    pullRequests: {},
    ...overrides,
  };
}

suite("resolveSettings", () => {
  it("falls back to defaults when values are missing or non-boolean", () => {
    assert.deepEqual(resolveSettings(undefined), DEFAULT_SETTINGS);
    assert.deepEqual(resolveSettings({ showBranch: "no", hideDefaultBranch: false }), {
      showBranch: true,
      hideDefaultBranch: false,
      showPullRequest: true,
    });
  });
});

suite("environmentIds", () => {
  it("returns distinct non-empty environment ids in order", () => {
    const threads: ThreadLike[] = [
      { environment: { id: "env-1" } },
      { environment: null },
      { environment: { id: "env-2" } },
      { environment: { id: "env-1" } },
      {},
    ];
    assert.deepEqual(environmentIds(threads), ["env-1", "env-2"]);
  });
});

suite("currentBranch & visibleBranch", () => {
  it("prefers live git branch over recorded branchName, including detached HEAD (null)", () => {
    const thread: ThreadLike = { environment: { id: "env-1", branchName: "old-branch" } };
    assert.equal(
      currentBranch(thread, makeData({ branches: { "env-1": { current: "feat/x", defaultBranch: "main" } } })),
      "feat/x",
    );
    assert.equal(
      currentBranch(thread, makeData({ branches: { "env-1": { current: null, defaultBranch: "main" } } })),
      null,
    );
    assert.equal(currentBranch(thread, makeData()), "old-branch");
  });

  it("hides the default branch when hideDefaultBranch is true", () => {
    const thread: ThreadLike = { environment: { id: "env-1" } };
    const branches = { "env-1": { current: "main", defaultBranch: "main" } };

    assert.equal(visibleBranch(thread, makeData({ branches })), null);
    assert.equal(
      visibleBranch(thread, makeData({ branches, settings: { ...DEFAULT_SETTINGS, hideDefaultBranch: false } })),
      "main",
    );
  });

  it("returns null when showBranch is disabled", () => {
    const thread: ThreadLike = { environment: { id: "env-1" } };
    const data = makeData({
      settings: { ...DEFAULT_SETTINGS, showBranch: false },
      branches: { "env-1": { current: "feat/x", defaultBranch: "main" } },
    });
    assert.equal(visibleBranch(thread, data), null);
  });
});

suite("currentPullRequest", () => {
  it("returns current when PR head matches the checked-out branch", () => {
    const thread: ThreadLike = { environment: { id: "env-1" } };
    const pr = makePr({ headRefName: "feat/badges" });
    const data = makeData({
      branches: { "env-1": { current: "feat/badges", defaultBranch: "main" } },
      pullRequests: { "env-1": pr },
    });
    assert.deepEqual(currentPullRequest(thread, data), { kind: "current", pullRequest: pr });
  });

  it("marks a PR as stale when the checkout switched to another branch", () => {
    const thread: ThreadLike = { environment: { id: "env-1" } };
    const pr = makePr({ headRefName: "feat/old", state: "merged" });
    const data = makeData({
      branches: { "env-1": { current: "main", defaultBranch: "main" } },
      pullRequests: { "env-1": pr },
    });
    assert.deepEqual(currentPullRequest(thread, data), { kind: "stale" });
  });

  it("returns none when showPullRequest is off or no PR is reported", () => {
    const thread: ThreadLike = { environment: { id: "env-1" } };
    const pr = makePr();
    assert.deepEqual(
      currentPullRequest(
        thread,
        makeData({
          settings: { ...DEFAULT_SETTINGS, showPullRequest: false },
          branches: { "env-1": { current: "feat/badges", defaultBranch: "main" } },
          pullRequests: { "env-1": pr },
        }),
      ),
      { kind: "none" },
    );
    assert.deepEqual(currentPullRequest(thread, makeData()), { kind: "none" });
  });
});

suite("attentionGlyph", () => {
  it("maps known attention states to icons and labels", () => {
    assert.equal(attentionGlyph("checks_failed")?.icon, "X");
    assert.equal(attentionGlyph("changes_requested")?.label, "Changes requested");
    assert.equal(attentionGlyph("conflicts")?.label, "Merge conflicts");
    assert.equal(attentionGlyph("blocked")?.label, "Blocked");
    assert.equal(attentionGlyph("checks_pending")?.icon, "Dot");
    assert.equal(attentionGlyph("queued")?.label, "In merge queue");
    assert.equal(attentionGlyph("review_requested")?.icon, "Eye");
    assert.equal(attentionGlyph("ready_to_merge")?.icon, "Check");
    assert.equal(attentionGlyph("unknown_state"), null);
  });
});

suite("describe", () => {
  it("formats PR tooltip with check counts and review state", () => {
    const pr = makePr({
      number: 7,
      title: "Fix sidebar",
      state: "open",
      review: { state: "changes_requested" },
      checks: { state: "failing", totalCount: 5, passedCount: 3, failedCount: 1, pendingCount: 1 },
    });
    assert.equal(
      describe(pr),
      "#7 Fix sidebar\nState: open · Review: changes requested\nChecks: 3/5 passed, 1 failed, 1 running",
    );
  });

  it("formats PR tooltip when there are no checks", () => {
    const pr = makePr({
      checks: { state: "none", totalCount: 0, passedCount: 0, failedCount: 0, pendingCount: 0 },
    });
    assert.match(describe(pr), /Checks: no checks$/);
  });
});

suite("server settings definition", () => {
  it("declares showBranch, hideDefaultBranch, and showPullRequest defaulting to true", async () => {
    let defined: Record<string, { type: string; default: boolean }> | undefined;
    const fakeBb = {
      settings: {
        define(schema: Record<string, { type: string; default: boolean }>) {
          defined = schema;
        },
      },
    };
    await plugin(fakeBb as unknown as Parameters<typeof plugin>[0]);
    assert.ok(defined);
    assert.equal(defined.showBranch.default, true);
    assert.equal(defined.hideDefaultBranch.default, true);
    assert.equal(defined.showPullRequest.default, true);
  });
});
