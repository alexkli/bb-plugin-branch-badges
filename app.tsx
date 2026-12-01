// bb-plugin-thread-badges — frontend entry.
//
// Adds an item to the metadata line under each sidebar thread title: the
// git branch and its pull request. Each item is one
// `experimental_threadRowMetadata` registration at the bottom of this file;
// add another there to show more on the row. The line is drawn only while the
// `threadRowMetadata` experiment and Organize → Rows → Metadata are on.
//
// Data comes from bb's own plugins through batched keyed reads, keyed by
// environment id, so this plugin runs no git or gh commands itself:
// - bb--git `status`: the checkout's current and default branch.
// - bb--github-pr-status `pullRequests`: the current branch's pull request.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  useSettings,
  type ExperimentalThreadRowMetadataDataInput as DataInput,
  type ExperimentalThreadRowMetadataProps as ItemProps,
} from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import {
  MUTED,
  STATE_STYLE,
  attentionGlyph,
  currentPullRequest,
  describe,
  environmentIds,
  resolveSettings,
  visibleBranch,
  type GitBranch,
  type GitData,
  type PullRequest,
  type Settings,
} from "./badges";

// ---------------------------------------------------------------------------
// Settings (declared in server.ts)

function useThreadBadgesSettings(): Settings {
  const { values } = useSettings();
  return resolveSettings(values);
}

// ---------------------------------------------------------------------------
// Contracts: only the parts of the other plugins' outputs this plugin reads.
// `bb plugin rpc inspect bb--git status` and
// `bb plugin rpc inspect bb--github-pr-status pullRequests` print the rest.

const keysInput = z.object({ keys: z.array(z.string()) });

const gitContract = defineRpcContract({
  status: {
    input: keysInput,
    output: z.record(
      z.string(),
      z.object({
        outcome: z.string(),
        workspace: z
          .object({
            branch: z.object({
              currentBranch: z.string().nullable(),
              defaultBranch: z.string(),
            }),
          })
          .optional(),
      }),
    ),
  },
});

const pullRequestSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  headRefName: z.string(),
  state: z.enum(["draft", "open", "merged", "closed"]),
  attention: z.string(),
  checks: z.object({
    state: z.string(),
    totalCount: z.number(),
    passedCount: z.number(),
    failedCount: z.number(),
    pendingCount: z.number(),
  }),
  review: z.object({ state: z.string() }),
});

const prContract = defineRpcContract({
  pullRequests: {
    input: keysInput,
    output: z.record(
      z.string(),
      z.discriminatedUnion("outcome", [
        z.object({ outcome: z.literal("available"), pullRequest: pullRequestSchema }),
        z.object({ outcome: z.literal("absent") }),
        z.object({ outcome: z.literal("unavailable"), message: z.string() }),
      ]),
    ),
  },
});

// ---------------------------------------------------------------------------
// Data: one batched read per source for every listed thread.

function useGitData({ threads }: DataInput): GitData {
  const settings = useThreadBadgesSettings();
  const keys = environmentIds(threads);
  const branches = useRpcKeyedQuery({
    pluginId: "bb--git",
    contract: gitContract,
    method: "status",
    keys,
    // The PR item needs the live branch too, to drop a PR for another branch.
    enabled: (settings.showBranch || settings.showPullRequest) && keys.length > 0,
    select: (rows) => {
      const result: Record<string, GitBranch> = {};
      for (const [id, row] of Object.entries(rows)) {
        const branch = row.outcome === "available" ? row.workspace?.branch : undefined;
        if (branch) result[id] = { current: branch.currentBranch, defaultBranch: branch.defaultBranch };
      }
      return result;
    },
  }).data;
  const pullRequests = useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract: prContract,
    method: "pullRequests",
    keys,
    enabled: settings.showPullRequest && keys.length > 0,
    select: (rows) => {
      const result: Record<string, PullRequest> = {};
      for (const [id, row] of Object.entries(rows)) {
        if (row.outcome === "available") result[id] = row.pullRequest;
      }
      return result;
    },
  }).data;
  return { settings, branches: branches ?? {}, pullRequests: pullRequests ?? {} };
}

// ---------------------------------------------------------------------------
// The row item: one leading icon, the branch in muted text, then the PR.
//
//   ⇡ feature-x #42 ✕    PR: the icon and number take the PR state's color
//   ⑂ feature-x          no PR: a muted branch icon

function GitItem({ thread, data }: ItemProps<GitData>) {
  const branch = visibleBranch(thread, data);
  const view = currentPullRequest(thread, data);
  const pr = view.kind === "current" ? view.pullRequest : undefined;
  // bb's own badge shows the stale PR too; the marker hides it (see below).
  if (!branch && !pr) return view.kind === "stale" ? <span hidden {...{ [PR_ITEM_ATTRIBUTE]: "", [STALE_ONLY_ATTRIBUTE]: "" }} /> : null;

  const style = pr ? STATE_STYLE[pr.state] : { icon: "GitBranch", className: MUTED };
  const glyph = pr && (pr.state === "open" || pr.state === "draft") ? attentionGlyph(pr.attention) : null;
  const tooltip = [
    branch ? `Branch: ${branch}` : null,
    pr ? describe(pr) : null,
    glyph?.label ?? null,
  ]
    .filter(Boolean)
    .join("\n");
  // Marks rows where this item stands in for bb's PR badge, so the style below hides that badge.
  const marker = view.kind === "none" ? {} : { [PR_ITEM_ATTRIBUTE]: "" };

  return (
    <span className="inline-flex min-w-0 max-w-[18rem] items-center gap-1" title={tooltip} {...marker}>
      <Icon name={style.icon} fallback="GitBranch" className={`size-3 shrink-0 ${style.className}`} aria-hidden />
      {branch ? <span className={`min-w-0 truncate ${MUTED}`}>{branch}</span> : null}
      {pr ? (
        <span className="inline-flex shrink-0 items-center gap-0.5">
          <span className={style.className}>#{pr.number}</span>
          {glyph ? (
            <Icon name={glyph.icon} fallback="Dot" className={`size-3 shrink-0 ${glyph.className}`} aria-label={glyph.label} />
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Replacing bb's own PR badge
//
// bb's GitHub PR Status plugin draws its PR badge on the same line and has no
// setting to hide it. This style hides it only on rows where our item stands
// in for it (it shows the PR, or knows the PR is stale), so a row without our
// item (setting off, no data yet, or a crash) still shows bb's badge. It relies
// on bb's markup: each item sits in a `[data-bb-plugin-root]` wrapper
// with `data-bb-plugin="<id>"` directly inside `[data-thread-row-metadata]`,
// and the row pads itself while the line has `data-has-items`.
//
// When the PR is stale and the branch is hidden, our item is only a hidden
// marker, yet bb still counts the line as having items (bb's own badge is
// there). The last two rules hide that otherwise empty line with its wrapper
// span and give the row back its padding without the line (`py-1` in bb's
// thread list, which nests the line as row span > wrapper span > line).

const PR_ITEM_ATTRIBUTE = "data-thread-badges-pull-request";
const STALE_ONLY_ATTRIBUTE = "data-thread-badges-stale-only";
const EMPTY_LINE = `[data-thread-row-metadata]:has([${STALE_ONLY_ATTRIBUTE}]):not(:has(> [data-bb-plugin-root]:not([data-bb-plugin="bb--github-pr-status"]):not(:has([${STALE_ONLY_ATTRIBUTE}])):not(:empty)))`;
const HIDE_BUILT_IN_BADGE_CSS = `
[data-thread-row-metadata]:has([${PR_ITEM_ATTRIBUTE}]) > [data-bb-plugin="bb--github-pr-status"] {
  display: none !important;
}
${EMPTY_LINE}, :has(> ${EMPTY_LINE}) {
  display: none !important;
}
:has(> * > ${EMPTY_LINE}) {
  padding-block: calc(var(--spacing) * 1) !important;
}`;

function hideBuiltInBadge() {
  const style = document.createElement("style");
  style.dataset.threadBadges = "hide-built-in-pr-badge";
  style.textContent = HIDE_BUILT_IN_BADGE_CSS;
  document.head.append(style);
  return () => style.remove();
}

// ---------------------------------------------------------------------------
// Registration. Items draw left to right by `order`; bb's built-in PR badge
// sets no order, so it would draw after ours. Add further items here.

export default definePluginApp((app) => {
  app.contentScripts.register({ id: "hide-built-in-pr-badge", mount: hideBuiltInBadge });
  app.slots.experimental_threadRowMetadata<GitData>({
    id: "git",
    order: 10,
    useData: useGitData,
    component: GitItem,
  });
});
