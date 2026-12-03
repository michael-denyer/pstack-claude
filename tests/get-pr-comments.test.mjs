import { expect, test } from "bun:test";
import { feedback, linkedFeedback } from "../plugins/pstack/skills/get-pr-comments/scripts/feedback.mjs";

const url = "https://github.example/org/app/pull/42";
const pr = "repos/org/app/pulls/42";
const comment = {id: 5, body: "retain cents", path: "fees.go", original_line: 11,
  pull_request_review_id: 50, user: {login: "alex"}, diff_hunk: "context", html_url: url + "#r5"};
const thread = {id: "T", isResolved: false, isOutdated: true, comments: {nodes: [{databaseId: 5}]}};

function provider(overrides = {}) {
  return args => {
    if (args[0] === "pr") return {url};
    expect(args.slice(0, 3)).toEqual(["api", "--hostname", "github.example"]);
    const path = args[3];
    const endpoints = {
      [pr]: {head: {sha: "abc"}},
      [pr + "/reviews?per_page=100&page=1"]: [{id: 50, body: "please update", state: "CHANGES_REQUESTED"}],
      [pr + "/comments?per_page=100&page=1"]: [comment, {...comment, id: 6, body: "yes", in_reply_to_id: 5}],
      ["repos/org/app/issues/42/comments?per_page=100&page=1"]: [{id: 9, body: "when?"}],
      graphql: {data: {repository: {pullRequest: {reviewThreads: {
        nodes: [thread], pageInfo: {hasNextPage: false},
      }}}}},
      ...overrides,
    };
    if (!(path in endpoints)) throw Error("unexpected request: " + path);
    const value = endpoints[path];
    if (value instanceof Error) throw value;
    return typeof value === "function" ? value(args) : value;
  };
}

test("preserves review decisions, outdated open threads, replies and source locations", () => {
  const result = feedback(undefined, undefined, provider());
  expect(result.gaps).toEqual([]);
  expect(result.head).toBe("abc");
  expect(result.reviews[0].state).toBe("CHANGES_REQUESTED");
  expect(result.discussion[0].body).toBe("when?");
  expect(result.inline[0]).toEqual({id: 5, author: "alex", url: url + "#r5", body: "retain cents",
    path: "fees.go", original_line: 11, pull_request_review_id: 50, thread: "T", resolved: false, outdated: true});
  expect(result.inline[1]).toMatchObject({id: 6, in_reply_to_id: 5, thread: "T"});
});

test("keeps earlier pages on a failed fetch and marks the collection incomplete", () => {
  const first = Array.from({length: 100}, (_, n) => ({id: n, body: String(n)}));
  const run = provider({[pr + "/reviews?per_page=100&page=1"]: first,
    [pr + "/reviews?per_page=100&page=2"]: Error("access denied")});
  const result = feedback(url, undefined, run);
  expect(result.reviews.map(x => x.id)).toEqual(first.map(x => x.id));
  expect(result.gaps.join(" ")).toContain("reviews incomplete after 100");
});

test("collects later REST and GraphQL pages", () => {
  const run = provider({
    [pr + "/reviews?per_page=100&page=1"]: Array.from({length:100}, (_, id) => ({id})),
    [pr + "/reviews?per_page=100&page=2"]: [{id:100}],
    graphql: args => ({data: {repository: {pullRequest: {reviewThreads:
      args.includes("endCursor=next") ? {nodes: [thread], pageInfo: {hasNextPage: false}} :
        {nodes: [], pageInfo: {hasNextPage: true, endCursor: "next"}}}}}}),
  });
  const result = feedback(url, undefined, run);
  expect(result.reviews).toHaveLength(101);
  expect(result.inline[0].resolved).toBe(false);
  expect(result.gaps).toEqual([]);
});

test("uses cloud thread state when available and reports unknown state otherwise", () => {
  const cloud = provider({graphql: Error("forbidden"), [pr + "/ccr/review_threads"]:
    [{comment_ids: [5, 6], resolved: true, outdated: false}]});
  expect(feedback(url, undefined, cloud).inline[1].resolved).toBe(true);
  const partial = feedback(url, undefined, provider({graphql: Error("forbidden")}));
  expect(partial.inline[0].resolved).toBeNull();
  expect(partial.gaps.length).toBeGreaterThan(0);
});

test("detects a moved head and retrieves a hunk only for the selected PR", () => {
  let revision = 0;
  expect(feedback(url, undefined, provider({[pr]: () => ({head: {sha: String(++revision)}})})).gaps.join(" ")).toContain("head changed");
  const route = "repos/org/app/pulls/comments/5";
  const run = provider({[route]: {...comment, pull_request_url: "https://github.example/api/v3/" + pr}});
  expect(feedback(url, "5", run)).toEqual({id: 5, path: "fees.go", diff_hunk: "context"});
  expect(() => feedback(url, "5", provider({[route]: {...comment, pull_request_url: "other"}}))).toThrow();
});

test("each citation points at the record that originated it, including an inline reply", () => {
  const reviewUrl = url + "#pullrequestreview-50";
  const rootUrl = url + "/files#r5";
  const replyUrl = url + "#discussion_r6";
  const discussionUrl = url.replace("/pull/", "/issues/") + "#issuecomment-9";
  const packet = feedback(url, undefined, provider({
    [pr + "/reviews?per_page=100&page=1"]: [{id: 50, html_url: reviewUrl, body: "review request"}],
    [pr + "/comments?per_page=100&page=1"]: [
      {...comment, html_url: rootUrl}, {...comment, id: 6, in_reply_to_id: 5, html_url: replyUrl},
    ],
    ["repos/org/app/issues/42/comments?per_page=100&page=1"]: [{id: 9, html_url: discussionUrl}],
  }));
  const linked = linkedFeedback(packet);
  expect(linked.reviews[0].source).toBe(`[review](${reviewUrl})`);
  expect(linked.inline.map(row => row.source)).toEqual([`[comment](${rootUrl})`, `[comment](${replyUrl})`]);
  expect(linked.discussion[0].source).toBe(`[comment](${discussionUrl})`);
  expect(linked.inline[1]).toMatchObject({id: 6, in_reply_to_id: 5, author: "alex", resolved: false});
  expect(linked.inline[1]).not.toHaveProperty("url");
  expect(packet.inline[1].url).toBe(replyUrl);
});

test("recovers record-specific links and reports records that cannot be cited", () => {
  const packet = feedback(url, undefined, provider({
    [pr + "/comments?per_page=100&page=1"]: [
      {...comment, id: 6, in_reply_to_id: 5, html_url: url + "#discussion_r5"},
      {body: "unidentified request"},
    ],
  }));
  const linked = linkedFeedback(packet);
  expect(linked.reviews[0].source).toBe(`[review](${url}#pullrequestreview-50)`);
  expect(linked.inline[0].source).toBe(`[comment](${url}#discussion_r6)`);
  expect(linked.discussion[0].source).toBe(`[comment](${url}#issuecomment-9)`);
  expect(linked.inline[1].source).toBeNull();
  expect(linked.gaps.join(" ")).toContain("permalink");
});
