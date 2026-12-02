import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const threadQuery = `query($owner:String!,$repo:String!,$number:Int!,$endCursor:String){
  repository(owner:$owner,name:$repo){pullRequest(number:$number){
    reviewThreads(first:100,after:$endCursor){nodes{id isResolved isOutdated
      comments(first:1){nodes{databaseId}}} pageInfo{hasNextPage endCursor}}}}}`;

function gh(args) {
  return JSON.parse(execFileSync("gh", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
  }));
}

function message(error) {
  return String(error.stderr || error.message).trim().slice(0, 500);
}

function location(url) {
  const parsed = new URL(url);
  const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/.exec(parsed.pathname);
  if (!match || parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw new Error("Expected an HTTPS pull request URL");
  return {host: parsed.hostname, owner: match[1], repo: match[2], number: Number(match[3])};
}

export function feedback(selector, hunk, run = gh) {
  if (selector && !/^\d+$/.test(selector) && !selector.startsWith("https://"))
    throw new Error("Expected a pull request number or HTTPS URL");
  const url = selector?.startsWith("https://") ? selector :
    run(["pr", "view", ...(selector ? [selector] : []), "--json", "url"]).url;
  const {host, owner, repo, number} = location(url);
  const api = (...args) => run(["api", "--hostname", host, ...args]);
  const root = `repos/${owner}/${repo}`;
  const pr = `${root}/pulls/${number}`;
  if (hunk !== undefined) {
    if (!/^\d+$/.test(hunk)) throw new Error("Expected an inline comment ID for --hunk");
    const comment = api(`${root}/pulls/comments/${hunk}`);
    if (!comment.pull_request_url?.endsWith(`/${root}/pulls/${number}`))
      throw new Error("Comment belongs to another pull request");
    return {id: comment.id, path: comment.path, diff_hunk: comment.diff_hunk};
  }
  const head = api(pr).head.sha;
  const gaps = [];
  function rows(path, kind, fields) {
    const result = [];
    try {
      for (let page = 1; ; page++) {
        const data = api(`${path}?per_page=100&page=${page}`);
        if (!Array.isArray(data)) throw new Error("expected a page of records");
        for (const row of data) {
          const entry = {id: row.id, author: row.user?.login ?? null, url: row.html_url, body: row.body};
          for (const key of fields) if (row[key] != null) entry[key] = row[key];
          result.push(entry);
        }
        if (data.length < 100) break;
      }
    } catch (error) {
      gaps.push(`${kind} incomplete after ${result.length} records: ${message(error)}`);
    }
    return result;
  }
  const reviews = rows(`${pr}/reviews`, "reviews", ["state"]);
  const inline = rows(`${pr}/comments`, "inline", ["path", "line", "side", "start_line",
    "start_side", "original_line", "original_start_line", "pull_request_review_id", "in_reply_to_id"]);
  const discussion = rows(`${root}/issues/${number}/comments`, "discussion", []);
  const threads = new Map();
  if (inline.length) {
    try {
      let cursor;
      const seen = new Set();
      do {
        const data = api("graphql", "-f", `query=${threadQuery}`, "-f", `owner=${owner}`,
          "-f", `repo=${repo}`, "-F", `number=${number}`, ...(cursor ? ["-f", `endCursor=${cursor}`] : []));
        if (data.errors?.length) throw new Error("incomplete GraphQL response");
        const page = data.data.repository.pullRequest.reviewThreads;
        for (const thread of page.nodes) {
          const id = thread.comments.nodes[0]?.databaseId;
          if (id != null) threads.set(id, {thread: thread.id, resolved: thread.isResolved, outdated: thread.isOutdated});
        }
        if (!page.pageInfo.hasNextPage) break;
        cursor = page.pageInfo.endCursor;
        if (!cursor || seen.has(cursor)) throw new Error("invalid review thread cursor");
        seen.add(cursor);
      } while (cursor);
    } catch (error) {
      try {
        const data = api(`${pr}/ccr/review_threads`);
        for (const thread of data) for (const id of thread.comment_ids)
          threads.set(id, {resolved: thread.resolved, outdated: thread.outdated});
      } catch {
        gaps.push(`thread status incomplete: ${message(error)}`);
      }
    }
    for (const row of inline) {
      Object.assign(row, threads.get(row.id) ?? threads.get(row.in_reply_to_id) ?? {resolved: null, outdated: null});
    }
    if (inline.some(row => typeof row.resolved !== "boolean" || typeof row.outdated !== "boolean"))
      gaps.push("Some inline thread states are unknown");
  }
  if (api(pr).head.sha !== head) gaps.push("PR head changed during collection; refresh before acting");
  return {url, head, reviews, inline, discussion, gaps};
}

const anchors = {reviews: "pullrequestreview-", inline: "discussion_r", discussion: "issuecomment-"};

function permalink(pr, kind, {id, url}) {
  const prefix = anchors[kind];
  const pull = pr.pathname.replace(/\/$/, "");
  const discussion = pull.replace(/\/pull\/(\d+)$/, "/issues/$1");
  if (typeof url === "string" && URL.canParse(url)) {
    const reported = new URL(url);
    const path = reported.pathname.replace(/\/$/, "");
    const anchor = reported.hash.slice(1);
    const number = anchor.startsWith(prefix) ? anchor.slice(prefix.length) :
      kind === "inline" && anchor.startsWith("r") ? anchor.slice(1) : "";
    if (reported.origin === pr.origin && !reported.username && !reported.password &&
        (path === pull || path.startsWith(pull + "/") || (kind === "discussion" && path === discussion)) &&
        /^[1-9]\d*$/.test(number) && (id == null || number === String(id))) {
      return reported.href.replaceAll("(", "%28").replaceAll(")", "%29");
    }
  }
  if (!(Number.isSafeInteger(id) || typeof id === "string") || !/^[1-9]\d*$/.test(id)) return null;
  return pr.origin + pull + "#" + prefix + id;
}

export function linkedFeedback(packet) {
  const pr = new URL(packet.url);
  const linked = {...packet, gaps: [...packet.gaps]};
  for (const kind of Object.keys(anchors)) {
    let missing = 0;
    linked[kind] = packet[kind].map(({url, ...row}) => {
      const target = permalink(pr, kind, {url, id: row.id});
      if (!target) missing++;
      const label = kind === "reviews" ? "review" : "comment";
      return {...row, source: target ? `[${label}](${target})` : null};
    });
    if (missing) linked.gaps.push(`${kind}: ${missing} record(s) without a permalink`);
  }
  return linked;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const linked = args[0] === "--linked";
    if (linked) args.shift();
    const selector = args[0] && args[0] !== "--hunk" ? args.shift() : undefined;
    if (args.length && (linked || args.length !== 2 || args[0] !== "--hunk"))
      throw new Error("Usage: feedback.mjs [--linked] [PR] or feedback.mjs [PR] --hunk COMMENT_ID");
    const packet = feedback(selector, args[1]);
    const result = linked ? linkedFeedback(packet) : packet;
    process.stdout.write(JSON.stringify(result) + "\n");
    if (result.gaps?.length) process.exitCode = 1;
  } catch (error) {
    console.error(message(error));
    process.exitCode = 1;
  }
}
