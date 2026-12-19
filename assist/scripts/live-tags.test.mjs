// node --test assist/scripts/live-tags.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveTags, tagsIn } from './live-tags.mjs';

test('finds QS tags in a title and description, once each', () => {
  assert.deepEqual(tagsIn('Profit per item (QS-0042)\n\nAlso closes qs-0043 and QS-0042. Not QS-12 or XQS-0001.'), ['QS-0042', 'QS-0043']);
  assert.deepEqual(tagsIn(null), []);
});

test('the site\'s deploy tells site changes; the database update tells database changes', () => {
  const prs = [
    { title: 'Report column QS-0001', body: '', files: ['app/src/pages/Reports.tsx'], inDeploy: true },
    { title: 'New setting', body: 'QS-0002', files: ['app/src/pages/Admin.tsx', 'supabase/migrations/20270101_x.sql'], inDeploy: true },
    { title: 'Not deployed yet QS-0003', body: '', files: ['app/src/x.ts'], inDeploy: false },
  ];
  assert.deepEqual(liveTags('deploy', prs), ['QS-0001']);
  assert.deepEqual(liveTags('migrate', prs), ['QS-0002']);
});
