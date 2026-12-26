import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { discoverCandidates } from './places-client.js';

const match = (lat) => ({ ok: true, json: async () => [{ lat, lon: '2', display_name: 'Central' }] });
const listings = { ok: true, json: async () => ({ elements: [] }) };
let start = 0;
beforeEach((t) => {
  start += 100000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
});

test('queued searches share one geocode but retain their own listing queries and centers', async (t) => {
  const location = { area: 'Central', city: 'Example' };
  const geocodes = [], searches = [];
  const fetchImpl = async (url, options) => {
    if (url instanceof URL) {
      geocodes.push(url.searchParams.get('q'));
      return match('1');
    }
    searches.push(new URLSearchParams(options.body).get('data'));
    return listings;
  };
  await discoverCandidates({ location: { area: 'Other' }, fetchImpl });
  const preview = discoverCandidates({ location, fetchImpl, radiusMeters: 500, serviceType: 'moving' });
  const full = discoverCandidates({ location, fetchImpl, radiusMeters: 4500, serviceType: 'hostel' });
  t.mock.timers.tick(1000);
  const [a, b] = await Promise.all([preview, full]);
  assert.deepEqual(geocodes, ['Other', 'Central, Example']);
  assert.equal(searches.length, 3);
  assert.match(searches[1], /around:500,1,2.*mover/);
  assert.match(searches[2], /around:4500,1,2.*hostel/);
  a.center.lat = 9;
  assert.equal(b.center.lat, 1);
  assert.equal((await discoverCandidates({ location, fetchImpl })).center.lat, 1);
  assert.equal(geocodes.length, 2);
});

test('a failed geocode is retryable and a different provider has its own cache', async (t) => {
  const location = { area: 'Retry' };
  let attempts = 0;
  const fetchImpl = async (url) => url instanceof URL ? match(++attempts === 1 ? '' : '3') : listings;
  await assert.rejects(discoverCandidates({ location, fetchImpl }), /coordinates/);
  t.mock.timers.tick(1000);
  assert.equal((await discoverCandidates({ location, fetchImpl })).center.lat, 3);
  t.mock.timers.tick(1000);
  const other = async (url) => url instanceof URL ? match('4') : listings;
  assert.equal((await discoverCandidates({ location, fetchImpl: other })).center.lat, 4);
});

test('late replies cannot replace a successful retry', async (t) => {
  const location = { area: 'Late' };
  let resolveFirst;
  const pending = new Promise((resolve) => { resolveFirst = resolve; });
  let calls = 0;
  const fetchImpl = async (url) => {
    if (!(url instanceof URL)) return listings;
    return ++calls === 1 ? pending : match('3');
  };
  const first = discoverCandidates({ location, fetchImpl });
  t.mock.timers.tick(1000);
  assert.equal((await discoverCandidates({ location, fetchImpl })).center.lat, 3);
  resolveFirst(match('2'));
  assert.equal((await first).center.lat, 2);
  assert.equal((await discoverCandidates({ location, fetchImpl })).center.lat, 3);
  assert.equal(calls, 2);
});

test('a queued caller can recover from a stalled response body', async (t) => {
  const location = { area: 'Stalled' };
  let calls = 0;
  const fetchImpl = async (url) => {
    if (!(url instanceof URL)) return listings;
    return ++calls === 2 ? { ok: true, json: () => new Promise(() => {}) } : match('4');
  };
  await discoverCandidates({ location: { area: 'Seed' }, fetchImpl });
  void discoverCandidates({ location, fetchImpl });
  const follower = discoverCandidates({ location, fetchImpl });
  t.mock.timers.tick(1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  t.mock.timers.tick(5000);
  assert.equal((await follower).center.lat, 4);
  assert.equal(calls, 3);
});

test('opting out retains independent cold lookups and warm cache hits', async (t) => {
  const location = { area: 'Independent' };
  let calls = 0;
  const fetchImpl = async (url) => url instanceof URL ? match(++calls) : listings;
  const search = () => discoverCandidates({ location, fetchImpl, sharePending: false });
  const pair = Promise.all([search(), search()]);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(1000);
  assert.deepEqual((await pair).map(r => r.center.lat), [1, 2]);
  assert.equal((await search()).center.lat, 2);
  assert.equal(calls, 2);
});
