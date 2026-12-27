'use strict';
// Employer list and A-to-Z order. Needs nothing installed: node --test test/employers.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '../public/shared/data.js'), 'utf8');   // a browser module in a CommonJS package
const load = () => import('data:text/javascript,' + encodeURIComponent(src));
const ad = (o) => ({ title: 'Cook', origin: 'imported', status: 'active', portal: 'Canada Careers', applications: 0, stripe_cents: 0, ...o });
const ADS = [
  ad({ employer: 'Zed Ltd.' }),
  ad({ employer: 'banff Hotel', operating_name: 'The Elk Room', city: 'Banff', applications: 2 }),
  ad({ employer: 'Banff Hotel ', portal: 'Youth Careers', status: 'expired', stripe_cents: 1574, origin: 'real' }),
  ad({ employer: 'École Nord', city: 'Québec' }),
  ad({ employer: 'Demo Co', origin: 'test' }),
  ad({ employer: null, title: 'No employer' }),
];

test('one row per employer, A to Z, without test ads', async () => {
  const { employers } = await load();
  const list = employers(ADS);
  assert.deepStrictEqual(list.map((e) => e.name), ['banff Hotel', 'École Nord', 'Zed Ltd.']);
  const b = list[0];
  assert.deepStrictEqual([b.ads, b.active, b.applications, b.stripe_cents, b.portals, b.names], [2, 1, 2, 1574, ['Canada Careers', 'Youth Careers'], ['The Elk Room']]);
});
test('search finds legal name, trade name and city, ignoring capitals and accents', async () => {
  const { employers } = await load();
  const find = (q) => employers(ADS, { q }).map((e) => e.name);
  assert.deepStrictEqual(find('ELK room'), ['banff Hotel']);
  assert.deepStrictEqual(find('quebec'), ['École Nord']);
  assert.deepStrictEqual(find('hotel banff'), ['banff Hotel']);
  assert.deepStrictEqual(find('nobody'), []);
});
test('portal and kind filters', async () => {
  const { employers } = await load();
  assert.deepStrictEqual(employers(ADS, { portal: 'Youth Careers' }).map((e) => e.ads), [1]);
  assert.deepStrictEqual(employers(ADS, { show: 'real' }).map((e) => e.name), ['Banff Hotel']);
  assert.ok(employers(ADS, { show: '' }).some((e) => e.name === 'Demo Co'));
});
test('ads sort by employer, blanks last, and search by trade name', async () => {
  const { filterAds } = await load();
  assert.deepStrictEqual(filterAds(ADS, { sortKey: 'employer', sortDir: 1 }).map((a) => (a.employer || '').trim()),
    ['banff Hotel', 'Banff Hotel', 'Demo Co', 'École Nord', 'Zed Ltd.', '']);
  assert.strictEqual(filterAds(ADS, { q: 'elk' }).length, 1);
});
