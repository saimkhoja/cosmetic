#!/usr/bin/env node
// Sets the backup bucket's rules in Cloudflare R2, the same for every client (backups are saved as
// daily/<client>/… and monthly/<client>/…, see ops/backup.sh):
//   - bucket locks: nothing under daily/ can be deleted or overwritten for 30 days, nothing under monthly/ for 365
//     days, by anyone: not a leaked key, not a wrong rule, not you.
//
//   node ops/r2-rules.mjs            shows the rules the bucket has and what would change; changes nothing
//   node ops/r2-rules.mjs apply      sets them
//
// Run it from your own computer, once (and again only to change the numbers). It needs a Cloudflare API token with
// "Workers R2 Storage: Edit" (Cloudflare → My Profile → API Tokens → Create Token). That token can also remove the
// locks, so do NOT save it in GitHub: create it, run this, then delete the token.
//
// Environment: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (Cloudflare → R2 → Account details), R2_BUCKET.
// Optional: R2_LOCK_DAILY_DAYS (30), R2_LOCK_MONTHLY_DAYS (365).
// Rules this script made have an id starting with "qs-"; any other rule in the bucket is kept as it is.
const API = process.env.CLOUDFLARE_API_URL || 'https://api.cloudflare.com/client/v4';   // overridden only by the tests
const DAY = 86400;

function die(msg) { console.error(msg); process.exit(1); }
function days(name, def, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) die(`${name} must be a whole number of days from ${min} to ${max}, not "${raw}".`);
  return n;
}

const token = process.env.CLOUDFLARE_API_TOKEN, account = process.env.CLOUDFLARE_ACCOUNT_ID, bucket = process.env.R2_BUCKET;
const missing = [['CLOUDFLARE_API_TOKEN', token], ['CLOUDFLARE_ACCOUNT_ID', account], ['R2_BUCKET', bucket]].filter(([, v]) => !v).map(([k]) => k);
if (missing.length) die(`Not set: ${missing.join(', ')}. See the top of ops/r2-rules.mjs.`);
if (!/^[0-9a-f]{32}$/.test(account)) die('CLOUDFLARE_ACCOUNT_ID should be 32 letters and digits (Cloudflare → R2 → Account details).');
if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) die(`Not a bucket name: ${bucket}`);
const mode = process.argv[2] || 'plan';
if (!['plan', 'apply'].includes(mode)) die('Usage: node ops/r2-rules.mjs [plan|apply]');

const lockDaily = days('R2_LOCK_DAILY_DAYS', 30, 1, 3650);
const lockMonthly = days('R2_LOCK_MONTHLY_DAYS', 365, 1, 36500);

async function cf(method, path, body) {
  const res = await fetch(`${API}/accounts/${account}/r2/buckets/${bucket}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch((e) => die(`Cloudflare API unreachable: ${e.message}`));
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok || json?.success === false) {
    const hint = res.status === 401 || res.status === 403 ? ' (the token is wrong, expired, or lacks "Workers R2 Storage: Edit")'
      : res.status === 404 ? ' (no such bucket in this account?)' : '';
    die(`Cloudflare API ${method} ${path}: HTTP ${res.status}${hint}: ${(json?.errors?.map((e) => e.message).join('; ')) || text.slice(0, 300)}`);
  }
  return json?.result ?? {};
}

const lockRules = [
  { id: 'qs-lock-daily', enabled: true, prefix: 'daily/', condition: { type: 'Age', maxAgeSeconds: lockDaily * DAY } },
  { id: 'qs-lock-monthly', enabled: true, prefix: 'monthly/', condition: { type: 'Age', maxAgeSeconds: lockMonthly * DAY } },
];

const describe = (r) => `${r.id}: ${r.enabled ? '' : '(off) '}${r.prefix ?? r.conditions?.prefix ?? ''}* ${JSON.stringify(r.condition ?? r.deleteObjectsTransition ?? {})}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Our rules replace those with the same ids; rules made by hand (other ids) stay. */
async function sync(path, label, wanted) {
  const have = (await cf('GET', path)).rules ?? [];
  const ours = have.filter((r) => r.id.startsWith('qs-'));
  const others = have.filter((r) => !r.id.startsWith('qs-'));
  const next = [...others, ...wanted];
  console.log(`\n${label} in ${bucket}:`);
  for (const r of others) console.log(`  keep   ${describe(r)}`);
  for (const r of wanted) {
    const old = ours.find((o) => o.id === r.id);
    console.log(`  ${!old ? 'add   ' : same(old, r) ? 'same  ' : 'change'} ${describe(r)}`);
  }
  for (const r of ours.filter((o) => !wanted.some((w) => w.id === o.id))) console.log(`  remove ${describe(r)}`);
  if (same(have, next)) { console.log('  Nothing to change.'); return false; }
  if (mode === 'apply') { await cf('PUT', path, { rules: next }); console.log('  Saved.'); }
  return true;
}

const changed = [await sync('lock', 'Bucket locks', lockRules)].some(Boolean);
if (mode === 'plan' && changed) console.log('\nPlan only: nothing was changed. Run with "apply" to set these rules.');
if (mode === 'apply') console.log(`\nDone. Backups under daily/ cannot be deleted for ${lockDaily} days, under monthly/ for ${lockMonthly} days.`);
