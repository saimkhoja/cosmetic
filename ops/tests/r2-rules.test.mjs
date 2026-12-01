// Tests for ops/r2-rules.mjs against a stand-in for the Cloudflare API. Run: node --test ops/tests/
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';

const ACCOUNT = '0123456789abcdef0123456789abcdef', BUCKET = 'sim-backups', DAY = 86400;
const calls = [];
let store;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    calls.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== 'Bearer good-token') return send(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] });
    const m = req.url.match(new RegExp(`^/accounts/${ACCOUNT}/r2/buckets/([^/]+)/(lock|lifecycle)$`));
    if (!m || m[1] !== BUCKET) return send(404, { success: false, errors: [{ code: 10006, message: 'The specified bucket does not exist.' }] });
    if (req.method === 'GET') return send(200, { success: true, errors: [], messages: [], result: { rules: store[m[2]] } });
    if (req.method === 'PUT') { store[m[2]] = JSON.parse(body).rules; return send(200, { success: true, errors: [], messages: [], result: {} }); }
    send(405, { success: false });
  });
});
let base;
before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());
beforeEach(() => {
  calls.length = 0;
  store = { lock: [{ id: 'made-by-hand', enabled: true, prefix: 'contracts/', condition: { type: 'Indefinite' } }], lifecycle: [] };
});

function run(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['ops/r2-rules.mjs', ...args], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_URL: base, CLOUDFLARE_API_TOKEN: 'good-token', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, R2_BUCKET: BUCKET, ...env },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}
const puts = () => calls.filter((c) => c.method === 'PUT');

test('plan shows what would change and changes nothing', async () => {
  const r = await run([]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /keep {3}made-by-hand/);
  assert.match(r.stdout, /add {4}qs-lock-daily: daily\/\*/);
  assert.match(r.stdout, /add {4}qs-lock-monthly: monthly\/\*/);
  assert.match(r.stdout, /Plan only/);
  assert.equal(puts().length, 0);
});

test('apply locks daily/ for 30 days and monthly/ for 365, keeping rules made by hand', async () => {
  const r = await run(['apply']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(store.lock, [
    { id: 'made-by-hand', enabled: true, prefix: 'contracts/', condition: { type: 'Indefinite' } },
    { id: 'qs-lock-daily', enabled: true, prefix: 'daily/', condition: { type: 'Age', maxAgeSeconds: 30 * DAY } },
    { id: 'qs-lock-monthly', enabled: true, prefix: 'monthly/', condition: { type: 'Age', maxAgeSeconds: 365 * DAY } },
  ]);
  assert.match(r.stdout, /cannot be deleted for 30 days, under monthly\/ for 365 days/);
  // a second run has nothing to do
  calls.length = 0;
  const again = await run(['apply']);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(puts().filter((c) => c.url.endsWith('/lock')).length, 0);
  assert.match(again.stdout, /Nothing to change/);
});

test('other numbers of days, and an old qs- rule is replaced', async () => {
  store.lock.push({ id: 'qs-lock-daily', enabled: true, prefix: 'daily/', condition: { type: 'Age', maxAgeSeconds: 7 * DAY } });
  const r = await run(['apply'], { R2_LOCK_DAILY_DAYS: '45', R2_LOCK_MONTHLY_DAYS: '730' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /change qs-lock-daily/);
  assert.equal(store.lock.filter((x) => x.id === 'qs-lock-daily').length, 1);
  assert.equal(store.lock.find((x) => x.id === 'qs-lock-daily').condition.maxAgeSeconds, 45 * DAY);
  assert.equal(store.lock.find((x) => x.id === 'qs-lock-monthly').condition.maxAgeSeconds, 730 * DAY);
});

test('refuses bad settings and reports API errors readably', async () => {
  let r = await run(['apply'], { R2_LOCK_DAILY_DAYS: 'ten' });
  assert.notEqual(r.code, 0); assert.match(r.stderr, /R2_LOCK_DAILY_DAYS must be a whole number/);
  r = await run(['apply'], { CLOUDFLARE_API_TOKEN: '' });
  assert.notEqual(r.code, 0); assert.match(r.stderr, /Not set: CLOUDFLARE_API_TOKEN/);
  r = await run(['apply'], { CLOUDFLARE_API_TOKEN: 'bad' });
  assert.notEqual(r.code, 0); assert.match(r.stderr, /HTTP 403 \(the token is wrong.*Authentication error/);
  r = await run(['apply'], { R2_BUCKET: 'other-bucket' });
  assert.notEqual(r.code, 0); assert.match(r.stderr, /HTTP 404 \(no such bucket/);
  r = await run(['delete']);
  assert.notEqual(r.code, 0); assert.match(r.stderr, /Usage/);
  assert.equal(puts().length, 0);
});
