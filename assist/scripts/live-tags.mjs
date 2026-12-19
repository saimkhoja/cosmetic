#!/usr/bin/env node
// Which QuickSales Assist requests just went live? Used by .github/workflows/assist-live.yml.
//
// Reads the pull requests merged into main in the last 30 days whose merge is part of the deployed commit, and
// collects the QS-0042 tags in their title and description. A pull request that changes the client databases
// (supabase/) is live only once those are updated, so it counts after "Update client databases", not after the
// site's deploy; every other one counts after the deploy. Telling a request twice is harmless: the control project
// marks it live once and tells nobody again.
//
//   node assist/scripts/live-tags.mjs <deploy|migrate> <deployed sha>     prints the tags, one line, space separated
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY (owner/name).

export const tagsIn = (text) => [...new Set([...String(text ?? '').matchAll(/\bQS-(\d{4,})\b/gi)].map((m) => `QS-${m[1]}`))];
export const touchesDatabases = (files) => files.some((f) => f.startsWith('supabase/'));

/** The tags of these pull requests for this kind of event. prs: [{ title, body, files, inDeploy }] */
export function liveTags(kind, prs) {
  const out = new Set();
  for (const pr of prs) {
    if (!pr.inDeploy) continue;
    if ((kind === 'migrate') !== touchesDatabases(pr.files)) continue;
    for (const t of tagsIn(`${pr.title}\n${pr.body}`)) out.add(t);
  }
  return [...out].sort();
}

async function main() {
  const [kind, sha] = process.argv.slice(2);
  if (!['deploy', 'migrate'].includes(kind) || !/^[0-9a-f]{7,40}$/.test(sha ?? '')) throw new Error('usage: live-tags.mjs <deploy|migrate> <sha>');
  const repo = process.env.GITHUB_REPOSITORY;
  const gh = async (path) => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
    return res.json();
  };
  // the deployed commit must be on main (a preview of another branch tells nobody)
  const onMain = await gh(`compare/${sha}...main`);
  if (!['identical', 'ahead'].includes(onMain.status)) { console.error(`${sha} is not on main: nothing to tell`); console.log(''); return; }

  const since = Date.now() - 30 * 86400_000;
  const prs = [];
  for (let page = 1; page <= 3; page++) {
    const list = await gh(`pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`);
    for (const p of list) {
      if (!p.merged_at || Date.parse(p.merged_at) < since || !tagsIn(`${p.title}\n${p.body}`).length) continue;
      const cmp = await gh(`compare/${p.merge_commit_sha}...${sha}`);   // is the merge part of what was deployed?
      const files = (await gh(`pulls/${p.number}/files?per_page=100`)).map((f) => f.filename);
      prs.push({ title: p.title, body: p.body ?? '', files, inDeploy: ['identical', 'ahead'].includes(cmp.status) });
    }
    if (list.length < 100) break;
  }
  console.log(liveTags(kind, prs).join(' '));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
