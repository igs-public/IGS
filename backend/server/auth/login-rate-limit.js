'use strict';
const { createHash } = require('node:crypto');

const DEFAULT_MAX_ATTEMPTS = 8;
const DEFAULT_WINDOW_SECONDS = 15 * 60;
const MAX_ENTRIES = 10_000;

function boundedPositiveInteger(value, fallback, minimum, maximum) {
  if (value == null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(parsed)));
}

class LoginRateLimiter {
  constructor(options = {}) {
    this.maxAttempts = boundedPositiveInteger(options.maxAttempts, DEFAULT_MAX_ATTEMPTS, 1, 100);
    this.windowMs = boundedPositiveInteger(options.windowSeconds, DEFAULT_WINDOW_SECONDS, 60, 60 * 60) * 1000;
    this.now = options.now || Date.now;
    this.attempts = new Map();
    this.ipMaxAttempts = boundedPositiveInteger(options.ipMaxAttempts, 120, 1, 10_000);
    this.ipAttempts = new Map();
    this.globalMaxAttempts = boundedPositiveInteger(options.globalMaxAttempts, 600, 1, 100_000);
    this.globalAttempts = null;
    this.ipMaxInFlight = boundedPositiveInteger(options.ipMaxInFlight, 4, 1, 32);
    this.globalMaxInFlight = boundedPositiveInteger(options.globalMaxInFlight, 8, 1, 64);
    this.inFlight = 0;
    this.ipInFlight = new Map();
  }

  key(ip, username) {
    return createHash('sha256').update(JSON.stringify([String(ip || 'unknown'), String(username || '').trim().toLowerCase()])).digest('hex');
  }

  get(ip, username) {
    const key = this.key(ip, username);
    const entry = this.attempts.get(key);
    const now = this.now();
    if (!entry || entry.expiresAt <= now) {
      this.attempts.delete(key);
      return null;
    }
    return { ...entry, retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) };
  }

  isBlocked(ip, username) {
    const entry = this.get(ip, username);
    return entry && entry.count >= this.maxAttempts ? entry : null;
  }

  acquire(ip, username) {
    const blocked = this.isBlocked(ip, username);
    if (blocked) return blocked;
    const now = this.now();
    if (this.globalAttempts?.expiresAt <= now) this.globalAttempts = null;
    if (this.globalAttempts?.count >= this.globalMaxAttempts) {
      return { retryAfterSeconds: Math.max(1, Math.ceil((this.globalAttempts.expiresAt - now) / 1000)) };
    }
    const key = createHash('sha256').update(String(ip || 'unknown')).digest('hex');
    let entry = this.ipAttempts.get(key);
    if (entry?.expiresAt <= now) { this.ipAttempts.delete(key); entry = null; }
    if (entry?.count >= this.ipMaxAttempts) {
      return { retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) };
    }
    if (this.inFlight >= this.globalMaxInFlight || (this.ipInFlight.get(key) || 0) >= this.ipMaxInFlight) {
      return { retryAfterSeconds: 1 };
    }
    this.prune(now);
    const accountKey = this.key(ip, username);
    if (!this.attempts.has(accountKey) && this.attempts.size >= MAX_ENTRIES) {
      return { retryAfterSeconds: Math.max(1, Math.ceil((this.attempts.values().next().value.expiresAt - now) / 1000)) };
    }
    if (!entry) {
      // Fail closed rather than evicting a live IP window under address churn.
      if (this.ipAttempts.size >= MAX_ENTRIES) {
        for (const [id, value] of this.ipAttempts) {
          if (value.expiresAt > now) break;
          this.ipAttempts.delete(id);
        }
        if (this.ipAttempts.size >= MAX_ENTRIES) return { retryAfterSeconds: Math.max(1, Math.ceil((this.ipAttempts.values().next().value.expiresAt - now) / 1000)) };
      }
      entry = { count: 0, expiresAt: now + this.windowMs };
      this.ipAttempts.set(key, entry);
    }
    entry.count++;
    // Reserve bounded failure-state space before yielding, not after bcrypt.
    if (!this.attempts.has(accountKey)) this.attempts.set(accountKey, { count: 0, expiresAt: now + this.windowMs });
    if (!this.globalAttempts) this.globalAttempts = { count: 0, expiresAt: now + this.windowMs };
    this.globalAttempts.count++;
    this.inFlight++;
    this.ipInFlight.set(key, (this.ipInFlight.get(key) || 0) + 1);
    let released = false;
    return { release: () => {
      if (released) return;
      released = true;
      this.inFlight--;
      const remaining = this.ipInFlight.get(key) - 1;
      if (remaining) this.ipInFlight.set(key, remaining);
      else this.ipInFlight.delete(key);
    } };
  }

  recordFailure(ip, username) {
    const key = this.key(ip, username);
    const now = this.now();
    const current = this.get(ip, username);
    const entry = current
      ? { count: current.count + 1, expiresAt: current.expiresAt }
      : { count: 1, expiresAt: now + this.windowMs };
    this.prune(now);
    // Never evict live security state to make room for attacker-controlled names.
    if (this.attempts.has(key) || this.attempts.size < MAX_ENTRIES) this.attempts.set(key, entry);
    return { ...entry, retryAfterSeconds: Math.max(1, Math.ceil((entry.expiresAt - now) / 1000)) };
  }

  clear(ip, username) {
    this.attempts.delete(this.key(ip, username));
  }

  prune(now = this.now()) {
    if (this.attempts.size < MAX_ENTRIES) return;
    for (const [key, entry] of this.attempts) {
      // Fixed expiry and insertion order let capacity rejects stay O(1).
      if (entry.expiresAt > now) break;
      this.attempts.delete(key);
    }
  }
}

function createLoginRateLimiter(options = {}) {
  return new LoginRateLimiter({
    maxAttempts: options.maxAttempts ?? process.env.IGS_LOGIN_MAX_ATTEMPTS,
    windowSeconds: options.windowSeconds ?? process.env.IGS_LOGIN_WINDOW_SECONDS,
    ipMaxAttempts: options.ipMaxAttempts ?? process.env.IGS_LOGIN_IP_MAX_ATTEMPTS,
    globalMaxAttempts: options.globalMaxAttempts ?? process.env.IGS_LOGIN_GLOBAL_MAX_ATTEMPTS,
    ipMaxInFlight: options.ipMaxInFlight ?? process.env.IGS_LOGIN_IP_MAX_IN_FLIGHT,
    globalMaxInFlight: options.globalMaxInFlight ?? process.env.IGS_LOGIN_GLOBAL_MAX_IN_FLIGHT,
    now: options.now,
  });
}

module.exports = { DEFAULT_MAX_ATTEMPTS, DEFAULT_WINDOW_SECONDS, LoginRateLimiter, createLoginRateLimiter };
