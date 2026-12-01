// Tests for ops/ping.sh against a stand-in for Healthchecks.io. Run: node --test ops/tests/ping.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';

const calls = [];
let failNext = 0;
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (failNext > 0) { failNext--; res.writeHead(500); return res.end(); }
    calls.push({ method: req.method, url: req.url, body });
    res.writeHead(200); res.end('OK');
  });
});
let base;
before(async () => { await new Promise((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());
beforeEach(() => { calls.length = 0; failNext = 0; });

function run(args) {
  return new Promise((resolve) => {
    execFile('bash', ['ops/ping.sh', ...args], { env: { PATH: process.env.PATH, PING_RETRY_DELAY: '1' } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });
}

test('success pings the URL, with the message as the body', async () => {
  const r = await run([`${base}/ping/abc-123`, 'success', 'client2: ok']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(calls, [{ method: 'POST', url: '/ping/abc-123', body: 'client2: ok' }]);
  assert.match(r.stdout, /Monitoring told: success/);
});

test('fail pings <url>/fail (a trailing slash does not matter)', async () => {
  const r = await run([`${base}/ping/abc-123/`, 'fail', 'backup job: failure']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls[0].url, '/ping/abc-123/fail');
});

test('retries when the service has a hiccup', async () => {
  failNext = 1;
  const r = await run([`${base}/ping/x`, 'success']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls.length, 1);
});

test('no URL, or an unreachable service, only warns and never fails the job', async () => {
  let r = await run(['', 'success']);
  assert.equal(r.code, 0); assert.match(r.stdout, /No monitoring ping URL set/);
  r = await run(['http://127.0.0.1:9/ping/x', 'fail']);
  assert.equal(r.code, 0); assert.match(r.stdout, /Could not reach the monitoring service/);
  assert.equal(calls.length, 0);
});

test('refuses a URL that is not https, and a bad status', async () => {
  let r = await run(['http://example.com/ping/x', 'success']);
  assert.equal(r.code, 2); assert.match(r.stdout, /not an https:\/\/ address/);
  r = await run(['https://hc-ping.com/x; rm -rf /', 'success']);
  assert.equal(r.code, 2);
  r = await run([`${base}/ping/x`, 'maybe']);
  assert.equal(r.code, 2);
  assert.equal(calls.length, 0);
});
