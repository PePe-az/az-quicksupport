import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { Rejected, Sessions } from './session-store.mjs';

const limitWindow = 60_000;
const maxBody = 4096;
const hash = value => createHash('sha256').update(value).digest();

function authorize(request, expected) {
  const value = request.headers.authorization ?? '';
  if (!timingSafeEqual(hash(value), expected)) throw new Rejected(401);
}

function protectedHeader(secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43,}$/.test(secret)) {
    throw new Error('Each API credential must be a separately generated random base64url value');
  }
  return hash(`Bearer ${secret}`);
}

function limit(now, maximum, limitKeys = 1024) {
  const counts = new Map();
  return key => {
    const time = now();
    for (const [entry, window] of counts) {
      if (window.expiresAt <= time) counts.delete(entry);
    }
    let window = counts.get(key);
    if (!window) {
      if (counts.size >= limitKeys) throw new Rejected(429);
      window = { requests: 0, expiresAt: time + limitWindow };
      counts.set(key, window);
    }
    if (++window.requests > maximum) throw new Rejected(429);
  };
}

async function body(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new Rejected(415);
  }
  if (Number(request.headers['content-length']) > maxBody) throw new Rejected(413);
  const buffers = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBody) throw new Rejected(413);
    buffers.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(buffers).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new Rejected(400);
  }
}

function respond(response, status, value) {
  if (response.destroyed) return;
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
  });
  response.end(JSON.stringify(value));
}

function listener(routes) {
  return createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (request, response) => {
    try {
      const handler = routes.get(request.url);
      if (!handler || request.method !== 'POST') throw new Rejected(404);
      const value = await handler(request);
      respond(response, 200, value ?? { approved: true });
    } catch (error) {
      respond(response, error instanceof Rejected ? error.status : 500, { error: 'rejected' });
    }
  });
}

export function createApi({ operatorToken, hbbsToken, hbbrToken, now = Date.now, audit, trustLocalProxy = false }) {
  const credentials = [operatorToken, hbbsToken, hbbrToken];
  if (new Set(credentials).size !== credentials.length) throw new Error('API credentials must differ');
  const [operator, hbbs, hbbr] = credentials.map(protectedHeader);
  const session = new Sessions({ now, audit });
  const perAddress = limit(now, 6);
  const globalConsent = limit(now, 60);
  const operatorIssue = limit(now, 20);
  const trusted = (credential, handler) => async request => {
    authorize(request, credential);
    return handler(await body(request));
  };

  const client = listener(new Map([
    ['/consent', async request => {
      globalConsent('all');
      const address = request.socket.remoteAddress;
      const forwarded = request.headers['x-real-ip'];
      const isLocal = address === '127.0.0.1' || address === '::1';
      perAddress(trustLocalProxy && isLocal && typeof forwarded === 'string' && isIP(forwarded)
        ? forwarded
        : address);
      const { code, confirmed } = await body(request);
      return session.consent(code, confirmed);
    }],
    ['/withdraw', async request => {
      const { receiverGrant } = await body(request);
      return session.withdraw(receiverGrant);
    }],
    ['/status', async request => {
      const { receiverGrant } = await body(request);
      return session.receiverStatus(receiverGrant);
    }],
  ]));

  const control = listener(new Map([
    ['/operator/issue', trusted(operator, () => {
      operatorIssue('operator');
      return session.issue('operator');
    })],
    ['/operator/status', trusted(operator, ({ sessionId }) => session.status('operator', sessionId))],
    ['/operator/start', trusted(operator, ({ sessionId }) => session.start('operator', sessionId))],
    ['/operator/cancel', trusted(operator, ({ sessionId }) => session.cancel('operator', sessionId))],
    ['/hbbs/register', trusted(hbbs, ({ grant, peerId, registrationKey }) =>
      session.register(grant, peerId, registrationKey))],
    ['/hbbs/request-relay', trusted(hbbs, ({ grant, peerId, pairId }) =>
      session.requestRelay(grant, peerId, pairId))],
    ['/hbbr/admit', trusted(hbbr, ({ grant, role, pairId }) => session.admitRelay(grant, role, pairId))],
    ['/hbbr/check', trusted(hbbr, ({ pairId }) => session.relayOpen(pairId))],
    ['/hbbr/end', trusted(hbbr, ({ pairId }) => session.endRelay(pairId))],
  ]));
  const expiry = setInterval(() => session.sweep(), 1000);
  expiry.unref();
  return { client, control, dispose: () => clearInterval(expiry) };
}
