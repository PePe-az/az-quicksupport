import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApi } from './api.mjs';

const makeToken = () => randomBytes(32).toString('base64url');

async function setup(t, { trustLocalProxy = false } = {}) {
  const operator = makeToken();
  const hbbs = makeToken();
  const hbbr = makeToken();
  let now = 0;
  const events = [];
  const api = createApi({
    operatorToken: operator,
    hbbsToken: hbbs,
    hbbrToken: hbbr,
    trustLocalProxy,
    now: () => now,
    audit: (name, id) => events.push([name, id]),
  });
  const url = async server => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${server.address().port}`;
  };
  const [client, control] = await Promise.all([url(api.client), url(api.control)]);
  t.after(() => {
    api.dispose();
    api.client.close();
    api.control.close();
  });
  const post = async (base, route, payload = {}, credential, extraHeaders = {}) => {
    const headers = { 'content-type': 'application/json', ...extraHeaders };
    if (credential) headers.authorization = `Bearer ${credential}`;
    const response = await fetch(base + route, {
      method: 'POST', headers, body: JSON.stringify(payload),
    });
    return [response.status, await response.json()];
  };
  return {
    client: (route, value, headers) => post(client, route, value, undefined, headers),
    control: (route, value, credential) => post(control, route, value, credential),
    operator, hbbs, hbbr, events,
    advance: milliseconds => { now += milliseconds; },
  };
}

test('only the configured local proxy can supply the client address for consent limits', async t => {
  const trusted = await setup(t, { trustLocalProxy: true });
  const untrusted = await setup(t);
  const consent = { code: '12345678', confirmed: true };
  const send = async (api, address) => (await api.client('/consent', consent, { 'x-real-ip': address }))[0];
  for (let attempt = 0; attempt < 6; attempt++) {
    assert.equal(await send(trusted, '192.0.2.10'), 403);
    assert.equal(await send(untrusted, '192.0.2.10'), 403);
  }
  assert.equal(await send(trusted, '192.0.2.10'), 429);
  assert.equal(await send(trusted, '192.0.2.11'), 403);
  assert.equal(await send(untrusted, '192.0.2.11'), 429);
});

test('single consent and one complementary pair; withdrawal closes authorization', async t => {
  const { client, control, operator, hbbs, hbbr, events } = await setup(t);
  const [issued, { code, sessionId, expiresAt }] = await control('/operator/issue', {}, operator);
  assert.equal(issued, 200);
  assert.equal(expiresAt, 600_000);
  assert.equal((await control('/operator/start', { sessionId }, operator))[0], 409);
  assert.equal((await client('/consent', { code, confirmed: false }))[0], 403);
  const results = await Promise.all([
    client('/consent', { code, confirmed: true }),
    client('/consent', { code, confirmed: true }),
  ]);
  assert.deepEqual(results.map(([status]) => status).sort(), [200, 403]);
  const [, { peerId, receiverGrant }] = results.find(([status]) => status === 200);
  assert.deepEqual((await client('/status', { receiverGrant }))[1], { phase: 'consented', expiresAt });
  assert.deepEqual((await control('/operator/status', { sessionId }, operator))[1], {
    phase: 'consented', receiverRegistered: false, expiresAt,
  });
  assert.equal((await control('/operator/start', { sessionId }, operator))[0], 409);
  const registration = { grant: receiverGrant, peerId, registrationKey: makeToken() };
  assert.equal((await control('/hbbs/register', registration, hbbr))[0], 401);
  assert.equal((await control('/hbbs/register', registration, hbbs))[0], 200);
  assert.deepEqual((await control('/operator/status', { sessionId }, operator))[1], {
    phase: 'consented', receiverRegistered: true, expiresAt,
  });
  assert.equal((await control('/hbbs/register', { ...registration, registrationKey: makeToken() }, hbbs))[0], 403);
  const [started, { operatorGrant }] = await control('/operator/start', { sessionId }, operator);
  assert.equal(started, 200);
  assert.equal((await client('/status', { receiverGrant: operatorGrant }))[0], 403);
  const pairId = randomUUID();
  const relay = { grant: operatorGrant, peerId, pairId };
  assert.equal((await control('/hbbs/request-relay', { ...relay, grant: receiverGrant }, hbbs))[0], 403);
  assert.equal((await control('/hbbs/request-relay', relay, hbbs))[0], 200);
  assert.equal((await control('/hbbs/request-relay', { ...relay, pairId: randomUUID() }, hbbs))[0], 403);
  const receiverLeg = { grant: receiverGrant, role: 'receiver', pairId };
  assert.equal((await control('/hbbr/admit', { ...receiverLeg, role: 'operator' }, hbbr))[0], 403);
  assert.equal((await control('/hbbr/admit', receiverLeg, hbbr))[0], 200);
  assert.equal((await control('/hbbr/admit', receiverLeg, hbbr))[0], 403);
  assert.equal((await control('/hbbr/check', { pairId }, hbbr))[0], 403);
  assert.equal((await control('/hbbr/admit', { grant: operatorGrant, role: 'operator', pairId }, hbbr))[0], 200);
  assert.equal((await control('/hbbr/check', { pairId }, hbbr))[0], 200);
  assert.equal((await client('/withdraw', { receiverGrant }))[0], 200);
  assert.equal((await client('/status', { receiverGrant }))[0], 403);
  assert.equal((await control('/hbbr/check', { pairId }, hbbr))[0], 403);
  assert.deepEqual(events.map(([event]) => event), ['issued', 'consented', 'starting', 'active', 'withdrawn']);
});

test('expiry, wrong credentials and rate limiting', async t => {
  const { client, control, operator, advance } = await setup(t);
  assert.equal((await client('/operator/issue', {}))[0], 404);
  assert.equal((await control('/operator/issue', {}, makeToken()))[0], 401);
  const [, { code, sessionId }] = await control('/operator/issue', {}, operator);
  advance(600_000);
  assert.equal((await client('/consent', { code, confirmed: true }))[0], 403);
  assert.equal((await control('/operator/status', { sessionId }, operator))[0], 404);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await client('/consent', { code, confirmed: true }))[0], 403);
  }
  assert.equal((await client('/consent', { code, confirmed: true }))[0], 429);
});

test('the second relay leg is rejected at the ten-minute deadline', async t => {
  const { client, control, operator, hbbs, hbbr, advance, events } = await setup(t);
  const [, { sessionId, code }] = await control('/operator/issue', {}, operator);
  const [, { peerId, receiverGrant }] = await client('/consent', { code, confirmed: true });
  await control('/hbbs/register', { grant: receiverGrant, peerId, registrationKey: makeToken() }, hbbs);
  const [, { operatorGrant }] = await control('/operator/start', { sessionId }, operator);
  const pairId = randomUUID();
  await control('/hbbs/request-relay', { grant: operatorGrant, peerId, pairId }, hbbs);
  const operatorLeg = { role: 'operator', grant: operatorGrant, pairId };
  const receiverLeg = { role: 'receiver', grant: receiverGrant, pairId };
  assert.equal((await control('/hbbr/admit', { ...operatorLeg, pairId: randomUUID() }, hbbr))[0], 403);
  assert.equal((await control('/hbbr/admit', operatorLeg, hbbr))[0], 200);
  advance(600_000);
  assert.equal((await control('/hbbr/admit', receiverLeg, hbbr))[0], 403);
  assert.equal((await control('/hbbr/check', { pairId }, hbbr))[0], 403);
  assert.equal(events.at(-1)[0], 'expired');
});
