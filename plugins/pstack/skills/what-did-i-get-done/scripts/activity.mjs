import { execFileSync, spawn } from "node:child_process";

function validDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(+date) && date.toISOString().startsWith(value + "T");
}

async function main([first, last, zone = Intl.DateTimeFormat().resolvedOptions().timeZone, ...extra]) {
  if (!validDay(first) || !validDay(last) || first > last || extra.length)
    throw Error("Usage: activity.mjs FIRST_DAY LAST_DAY [IANA_TIMEZONE], inclusive YYYY-MM-DD dates");
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const email = execFileSync("git", ["config", "--get", "user.email"], {encoding:"utf8"}).trim();
  if (!email) throw Error("Set a Git user.email for this checkout");
  const result = {first, last, zone, commits: []};
  // Author and committer dates can diverge after a rebase. Git's --since
  // prunes by committer date, so filter the author date after traversal.
  const child = spawn("git", ["log", "--no-use-mailmap", "--no-merges", "--fixed-strings",
    "--author=<" + email + ">", "-z", "--format=%h%x00%ae%x00%at%x00%s%x00%b", "HEAD", "--"],
    {stdio:["ignore","pipe","pipe"]});
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { diagnostic += chunk; });
  child.stdout.setEncoding("utf8");
  let tail = "";
  let fields = [];
  for await (const chunk of child.stdout) {
    const parts = (tail + chunk).split("\0");
    tail = parts.pop();
    for (const value of parts) {
      fields.push(value);
      if (fields.length !== 5) continue;
      const [sha, author, seconds, subject, body] = fields;
      fields = [];
      if (author !== email) continue;
      const day = formatter.format(new Date(Number(seconds) * 1000));
      if (day < first || day > last) continue;
      const entry = {sha, day, subject};
      const reverts = /^This reverts commit ([a-f\d]{40,64})\.?$/mi.exec(body);
      if (reverts) entry.reverts = reverts[1];
      const detail = body.trim().split(/\n\s*\n/, 1)[0].trim();
      if (detail) entry.detail = detail.length > 240 ? detail.slice(0, 240) + "…" : detail;
      result.commits.push(entry);
    }
  }
  if (await done !== 0) throw Error(diagnostic.trim() || "git log failed");
  if (tail || fields.length) throw Error("Incomplete Git log record");
  console.log(JSON.stringify(result));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
