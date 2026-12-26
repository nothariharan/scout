import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequirementStore } from '../requests/requirement-store.js';
import { createServer } from './http-server.js';

const requirement = { location: { area: 'Koramangala', city: 'Bengaluru' }, budget: { ideal: 10000, ceiling: 12000 }, negotiation_posture: 'balanced' };
const discovery = async () => ({ available: true, candidates: [
  { listing_id: 'osm_node_1', listing_name: 'Published Mover', phone: '+15555550101', service_type: 'moving' },
  { listing_id: 'osm_node_2', listing_name: 'Research-only Mover', phone: '', service_type: 'moving' },
] });
const callProvider = async () => ({ placed: false, reason: 'outbound calling is disabled' });
const { server } = createServer({ discovery, callProvider });
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;
async function api(method, path, body) { const response = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }); return { status: response.status, body: await response.json() }; }

const created = await api('POST', '/requirements', { spec: requirement, source_path: 'text' });
assert.equal(created.status, 201);
const id = created.body.id;
assert.equal((await api('POST', `/requirements/${id}/discover`)).status, 409);
assert.equal((await api('POST', `/requirements/${id}/confirm`)).status, 200);
const found = await api('POST', `/requirements/${id}/discover`, { service_type: 'moving' });
assert.equal(found.body.candidates.length, 2);
const dispatched = await api('POST', `/requirements/${id}/dispatch`, { listing_ids: ['osm_node_1', 'osm_node_2'] });
assert.equal(dispatched.body.calls.length, 2);
assert.equal(dispatched.body.calls[0].reason, 'outbound calling is disabled');
assert.equal(dispatched.body.calls[1].reason, 'candidate has no published phone number');
assert.equal((await api('GET', `/requirements/${id}/calls`)).body.calls.length, 2);
server.close();

// Exercise the file-backed store used by the local launcher across restarts.
const folder = await mkdtemp(join(tmpdir(), 'scout-requirements-'));
try {
  const filePath = join(folder, 'state.json');
  const seed = await createRequirementStore({ filePath }).create({ spec: requirement });
  const store = createRequirementStore({ filePath });
  const [first, second] = await Promise.all([store.get(seed.id), store.get(seed.id)]);
  assert.deepEqual(first, seed);
  assert.deepEqual(second, seed);

  const candidates = [{ listing_id: 'original' }];
  const saved = Promise.all([store.confirm(seed.id), store.setCandidates(seed.id, candidates)]);
  candidates[0].listing_id = 'changed';
  await saved;
  const restarted = createRequirementStore({ filePath });
  const record = await restarted.get(seed.id);
  assert.ok(record.confirmed_at);
  assert.equal(record.candidates[0].listing_id, 'original');

  // A failed write must not leak into memory or into the next successful save.
  await mkdir(filePath + '.tmp');
  await assert.rejects(restarted.setCandidates(seed.id, []),
    (error) => ['EISDIR', 'EPERM', 'EACCES'].includes(error.code) && error.path === filePath + '.tmp');
  await rmdir(filePath + '.tmp');
  assert.deepEqual(await restarted.get(seed.id), record);
  await restarted.create({ spec: requirement });
  assert.deepEqual(await createRequirementStore({ filePath }).get(seed.id), record);
} finally {
  await rm(folder, { recursive: true, force: true });
}

console.log('workflow.smoke.js: confirmation, OSM discovery, and guarded dispatch are wired');
