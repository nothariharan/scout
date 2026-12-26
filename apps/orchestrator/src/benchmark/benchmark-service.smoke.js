import assert from 'node:assert/strict';
import { createBenchmarkService } from './benchmark-service.js';
import { riskFlag } from '../lib/contracts.js';

let reads = 0;
const { getBenchmark } = createBenchmarkService({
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
