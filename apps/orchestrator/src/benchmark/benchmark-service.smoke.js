import assert from 'node:assert/strict';
import { createBenchmarkService } from './benchmark-service.js';
import { riskFlag } from '../lib/contracts.js';

let reads = 0;
const { getBenchmark } = createBenchmarkService({
  sharePending: true,
  async client({ dealType, country }) {
    reads++;
    const price = dealType === 'rental_apartment' ? 25000 : country === 'france' ? 17500 : 5000;
    return { available: true, answer: 'INR ' + price };
  },
});

const location = { area: 'North', city: 'Town' };
const room = await getBenchmark(location);
const apartment = await getBenchmark(location, 'rental_apartment');
assert.equal(room.effective_monthly, 5000);
assert.equal(apartment.effective_monthly, 25000);
assert.equal(riskFlag({ effective_monthly_cost: 14000 }, apartment.effective_monthly), 'high_risk');
assert.equal((await getBenchmark({ ...location, country: 'france' })).effective_monthly, 17500);
const cached = await getBenchmark({ area: 'north', city: 'TOWN', country: 'india' }, 'pg');
assert.equal(cached.effective_monthly, 5000);
assert.equal(reads, 3);

await getBenchmark({ area: 'North|West', city: 'Town' });
await getBenchmark({ area: 'North', city: 'West|Town' });
assert.equal(reads, 5, 'a separator inside a field must not merge two locations');

const east = { ...location, area: 'East' };
const burst = await Promise.all([getBenchmark(east), getBenchmark(east), getBenchmark(east, 'rental_apartment')]);
assert.equal(reads, 7, 'only overlapping requests for the same benchmark should share a read');
assert.deepEqual(burst.map((item) => item.effective_monthly), [5000, 5000, 25000]);

let attempts = 0;
const retry = createBenchmarkService({
  sharePending: true,
  async client() {
    if (++attempts === 1) throw new Error('dropped request');
    return { available: true, answer: 'INR 8000' };
  },
});
await Promise.all([0, 1].map(() => assert.rejects(retry.getBenchmark(location), /dropped request/)));
assert.equal((await retry.getBenchmark(location)).effective_monthly, 8000);
assert.equal(attempts, 2);

let separateReads = 0;
const separate = createBenchmarkService({
  client() {
    separateReads++;
    return { available: false };
  },
});
await Promise.all([separate.getBenchmark(location), separate.getBenchmark(location)]);
assert.equal(separateReads, 2, 'pending requests are independent without opt-in');
await separate.getBenchmark(location);
assert.equal(separateReads, 2, 'a completed fallback still uses the regular TTL');
