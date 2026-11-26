import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

const minute = 60_000;
const codeLifetime = 10 * minute;
const maximumSession = 2 * 60 * minute;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const peerPattern = /^[1-9][0-9]{8}$/;
const roles = new Set(['operator', 'receiver']);
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');

export class Rejected extends Error {
  constructor(status = 403) {
    super('Request rejected');
    this.status = status;
  }
}

export class Sessions {
  #records = new Map();
  #codes = new Map();
  #grants = new Map();
  #pairs = new Map();
  #peers = new Map();

  constructor({ now = Date.now, audit = () => {} } = {}) {
    this.now = now;
    this.audit = audit;
  }

  sweep() {
    const now = this.now();
    for (const session of this.#records.values()) {
      if (now >= session.deadline) this.#close(session, 'expired');
    }
  }

  issue(owner) {
    this.sweep();
    if (this.#records.size >= 256) throw new Rejected(429);
    let code;
    do {
      code = String(randomInt(100_000_000)).padStart(8, '0');
    } while (this.#codes.has(digest(code)));
    const sessionId = randomUUID();
    const deadline = this.now() + codeLifetime;
    const session = { sessionId, owner, deadline, codeKey: digest(code), phase: 'waiting' };
    this.#records.set(sessionId, session);
    this.#codes.set(session.codeKey, session);
    this.audit('issued', sessionId);
    return { sessionId, code, expiresAt: deadline };
  }

  consent(code, confirmed) {
    this.sweep();
    if (confirmed !== true || typeof code !== 'string' || !/^[0-9]{8}$/.test(code)) throw new Rejected();
    const session = this.#codes.get(digest(code));
    if (!session || session.phase !== 'waiting') throw new Rejected();
    let peerId;
    do {
      peerId = String(randomInt(100_000_000, 1_000_000_000));
    } while (this.#peers.has(peerId));
    const receiverGrant = token();
    session.receiverKey = digest(receiverGrant);
    session.peerId = peerId;
    session.phase = 'consented';
    this.#codes.delete(session.codeKey);
    this.#peers.set(peerId, session);
    this.#grants.set(session.receiverKey, { session, role: 'receiver' });
    this.audit('consented', session.sessionId);
    return { sessionId: session.sessionId, peerId, receiverGrant, expiresAt: session.deadline };
  }

  status(owner, id) {
    const session = this.#owned(owner, id);
    return {
      phase: session.phase,
      receiverRegistered: Boolean(session.registrationKey),
      expiresAt: session.deadline,
    };
  }

  receiverStatus(receiverGrant) {
    const session = this.#withGrant(receiverGrant, 'receiver');
    return { phase: session.phase, expiresAt: session.deadline };
  }

  start(owner, id) {
    const session = this.#owned(owner, id);
    if (session.phase !== 'consented' || !session.registrationKey) throw new Rejected(409);
    const operatorGrant = token();
    session.operatorKey = digest(operatorGrant);
    session.phase = 'starting';
    this.#grants.set(session.operatorKey, { session, role: 'operator' });
    this.audit('starting', session.sessionId);
    return { peerId: session.peerId, operatorGrant, expiresAt: session.deadline };
  }

  register(receiverGrant, peerId, registrationKey) {
    const session = this.#withGrant(receiverGrant, 'receiver');
    if (!peerPattern.test(peerId) || session.peerId !== peerId
      || typeof registrationKey !== 'string' || !tokenPattern.test(registrationKey)
      || (session.registrationKey && session.registrationKey !== registrationKey)) throw new Rejected();
    session.registrationKey = registrationKey;
  }

  requestRelay(operatorGrant, peerId, pairId) {
    const session = this.#withGrant(operatorGrant, 'operator');
    if (session.phase !== 'starting' || session.peerId !== peerId
      || typeof pairId !== 'string' || !uuidPattern.test(pairId)
      || session.pairId || this.#pairs.has(pairId)) throw new Rejected();
    session.pairId = pairId;
    session.legs = new Set();
    this.#pairs.set(pairId, session);
  }

  admitRelay(grant, role, pairId) {
    if (!roles.has(role)) throw new Rejected();
    const session = this.#withGrant(grant, role);
    if (session.phase !== 'starting' || !session.pairId || session.pairId !== pairId
      || session.legs.has(role)) throw new Rejected();
    session.legs.add(role);
    if (session.legs.size === 2) {
      session.phase = 'active';
      session.deadline = this.now() + maximumSession;
      this.audit('active', session.sessionId);
    }
    return { sessionId: session.sessionId };
  }

  relayOpen(pairId) {
    this.sweep();
    const session = this.#pairs.get(pairId);
    if (!session || session.phase !== 'active') throw new Rejected();
    return { expiresAt: session.deadline };
  }

  endRelay(pairId) {
    this.sweep();
    const session = this.#pairs.get(pairId);
    if (!session) throw new Rejected();
    this.#close(session, 'ended');
  }

  cancel(owner, id) {
    this.#close(this.#owned(owner, id), 'canceled');
  }

  withdraw(receiverGrant) {
    this.#close(this.#withGrant(receiverGrant, 'receiver'), 'withdrawn');
  }

  #owned(owner, id) {
    this.sweep();
    const session = this.#records.get(id);
    if (!session || session.owner !== owner) throw new Rejected(404);
    return session;
  }

  #withGrant(value, role) {
    this.sweep();
    if (typeof value !== 'string' || !tokenPattern.test(value)) throw new Rejected();
    const grant = this.#grants.get(digest(value));
    if (!grant || grant.role !== role) throw new Rejected();
    return grant.session;
  }

  #close(session, event) {
    this.#records.delete(session.sessionId);
    this.#codes.delete(session.codeKey);
    this.#grants.delete(session.receiverKey);
    this.#grants.delete(session.operatorKey);
    this.#pairs.delete(session.pairId);
    this.#peers.delete(session.peerId);
    this.audit(event, session.sessionId);
  }
}
