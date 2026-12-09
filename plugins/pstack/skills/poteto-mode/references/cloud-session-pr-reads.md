# Reading and opening a PR from a Claude Code cloud session

A Claude Code cloud session's GitHub proxy refuses GraphQL with HTTP 403. `ship-pr inspect` then reports `unavailable`, and `gh pr view`, `gh pr list`, `gh pr checks`, `gh pr create`, `gh pr ready`, and `gh pr merge` fail with the same refusal. `watch-pr` switches to the REST reads below at the first refusal and stays the source of PR status. The proxy serves REST for the repositories attached to the session. Use the reads below there for what the watcher does not report, and nowhere else. [Opening a PR](#opening-a-pr) covers opening one where `gh pr create` fails.

## REST reads

Each command was run in a cloud session with `gh` 2.89.0, on 2026-11-23 or later. In a cloud session, `gh api --paginate --slurp` followed the next-page links through 9 pages of a pull request list and, on 2026-11-28 with `per_page=1`, through 3 pages of a PR's conversation comments. On 2026-12-09 with `per_page=1`, it followed every next-page link of the check-runs, check suites, Actions runs, jobs, reviews, and review comments reads, and each of those reads returned as many rows as with `per_page=100`, and as its `total_count` where it reports one. The commit statuses read was run there only on a commit with no statuses, so whether the proxy serves its next-page links is untested. These were small lists in one repository, so when a paginated read reports `total_count`, still check that it returned that many rows.

| Fact                                | Command                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------ |
| State, draft, mergeability, head    | `gh api "repos/<owner>/<repo>/pulls/<pr>"`                                                       |
| Open PR for a branch                | `gh api "repos/<owner>/<repo>/pulls?head=<owner>:<branch>&state=open"`                           |
| Check runs on the head              | `gh api --paginate --slurp "repos/<owner>/<repo>/commits/<head-sha>/check-runs?per_page=100"`    |
| Commit statuses on the head         | `gh api --paginate --slurp "repos/<owner>/<repo>/commits/<head-sha>/status?per_page=100"`        |
| Check suites on the head            | `gh api --paginate --slurp "repos/<owner>/<repo>/commits/<head-sha>/check-suites?per_page=100"`  |
| Actions runs on the head            | `gh api --paginate --slurp "repos/<owner>/<repo>/actions/runs?head_sha=<head-sha>&per_page=100"` |
| Jobs and steps of an Actions run    | `gh api --paginate --slurp "repos/<owner>/<repo>/actions/runs/<run-id>/jobs?per_page=100"`       |
| Log of one Actions job              | `gh api "repos/<owner>/<repo>/actions/jobs/<job-id>/logs"`                                       |
| Summary of an Actions run           | `gh run view <run-id>`                                                                           |
| Log of an Actions run               | `gh run view <run-id> --log`                                                                     |
| Recent Actions runs                 | `gh run list`                                                                                    |
| Reviews                             | `gh api --paginate --slurp "repos/<owner>/<repo>/pulls/<pr>/reviews?per_page=100"`               |
| Review comments                     | `gh api --paginate --slurp "repos/<owner>/<repo>/pulls/<pr>/comments?per_page=100"`              |
| Conversation comments               | `gh api --paginate --slurp "repos/<owner>/<repo>/issues/<pr>/comments?per_page=100"`             |
| Review threads and their resolution | `gh api "repos/<owner>/<repo>/pulls/<pr>/ccr/review_threads"`                                    |

A `--paginate --slurp` read prints one JSON array holding every page, so take the rows from each page: `.[].check_runs[]`, `.[].statuses[]`, `.[].check_suites[]`, `.[].workflow_runs[]`, `.[].jobs[]`, or `.[][]` for reviews, review comments, and conversation comments. Every page of the commit statuses read repeats the combined `state` across all statuses, `success`, `failure`, or `pending`, so read it from `.[0].state`. A commit with no statuses (`.[0].total_count` is 0) still reports `pending`, so judge it by its check runs alone. `gh` refuses `--jq` with `--slurp`, so pipe the output to `jq`. Without `--paginate`, a list read returns only its first page.

Read `head.sha`, `draft`, `mergeable`, and `mergeable_state` from the first command. `mergeable` is `null` until GitHub computes it, so read again before you trust it.

`gh pr checks` lists both check runs and commit statuses, so read both. A check run is pending until its `status` is `completed`. Its `conclusion` then gives the result: `success` passes; `failure`, `timed_out`, and `action_required` fail; `cancelled`, `skipped`, and `neutral` neither pass nor fail. A commit status carries its result in `state`: `success`, `failure` or `error`, or `pending`. For an Actions check, `details_url` ends in `actions/runs/<run-id>/job/<job-id>`. GitHub answers a log read with HTTP 410 once the log has expired.

`ccr/review_threads` is a route of the cloud session's proxy, not of GitHub's REST API. It returns one object for each thread, with `resolved`, `outdated`, `path`, `line`, and `comment_ids`. Match `comment_ids` to the review comments to read a thread's text. The proxy also serves `gh api --method POST "repos/<owner>/<repo>/pulls/<pr>/ccr/ready_for_review"`, which marks a draft PR ready where `gh pr ready` fails, and answers `{"draft":false}`. It was run in a cloud session on 2026-11-28.

## Opening a PR

To open a PR where `gh pr create` fails, push its branch, write the title and body to files, and run `gh api "repos/<owner>/<repo>/pulls" -f title="$(cat <title file>)" -f head='<head owner>:<branch>' -f base='<base branch>' -F body=@<body file>`. Reading both from files means quotes, backticks, and line breaks in them need no escaping. `-F body=@<body file>` sends the file's text as the body. `$(cat <title file>)` drops the title file's trailing newline, which `-F title=@<title file>` would keep in the title. The base repository, which `repos/<owner>/<repo>` names, must be one the session has attached. For a head branch in another repository owned by the same organization as the base, GitHub's REST docs also require `head_repo`, the head repository's owner and name, so add `-f head_repo='<head owner>/<head repository>'`. GitHub's API description gives that field the format `repo.nwo`, with `octo-org/octo-repo` as its example. The same-organization case was not tried. The PR opens ready, with `draft` false, and the answer carries its `number` and `html_url`. If a PR is already open for the branch, the command answers HTTP 422 with `A pull request already exists for <head owner>:<branch>.` Read back with `pulls/<pr>`, the body ended with a blank line, a `---` line, and `_Generated by [Claude Code](https://claude.ai/code)_` after the text that was sent. The command had not sent those lines, and a body sent inline with `-f body=` came back the same way. The command was run in a cloud session on 2026-12-09, with the head branch in the same repository as the base. A head branch in a fork, with the base in another repository, was not tried.

## Limits

- These reads are single snapshots. Nothing here replaces the watcher's rereads, its merge gates, or its check for a head that moved between reads. Reread the PR's head after the other reads, and start again when it changed.
- Shipping and the merge-safety operations cannot run in a cloud session, because `ship-pr` and `gh pr merge` need GraphQL.
- A repository the session has not attached answers every REST read with HTTP 403.
