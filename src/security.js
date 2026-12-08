import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROLES = {
  super_admin: new Set([
    'overview:read',
    'ai:read',
    'ai:write',
    'ai:keys',
    'stories:read',
    'stories:write',
    'stories:generate',
    'config:read',
    'config:write',
    'books:write',
    'notifications:write',
    'admins:read',
    'admins:write',
    'audit:read'
  ]),
  editor: new Set([
    'overview:read',
    'ai:read',
    'stories:read',
    'stories:write',
    'stories:generate',
    'config:read',
    'config:write',
    'books:write',
    'notifications:write',
    'audit:read'
  ]),
  viewer: new Set([
    'overview:read',
    'ai:read',
    'stories:read',
    'config:read',
    'audit:read'
  ])
};

export function hasPermission(role, perm) {
  const set = ROLES[role];
  return Boolean(set && set.has(perm));
}

export function resolveMasterKey(env, dataDir) {
  const fromEnv = (env.MASTER_ENCRYPTION_KEY || '').trim();
  if (fromEnv.length >= 16) {
    return crypto.createHash('sha256').update(fromEnv, 'utf8').digest();
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, '.master.key');
  if (fs.existsSync(keyFile)) {
    const hex = fs.readFileSync(keyFile, 'utf8').trim();
    if (hex.length === 64) {
      return Buffer.from(hex, 'hex');
    }
  }
  const fresh = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, fresh.toString('hex'), { mode: 0o600 });
  return fresh;
}

export function encryptSecret(plainText, masterKey) {
  if (!plainText || !String(plainText).trim()) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  const enc = Buffer.concat([cipher.update(String(plainText).trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(cipherText, masterKey) {
  if (!cipherText || !String(cipherText).includes(':')) return '';
  try {
    const [ivHex, tagHex, dataHex] = String(cipherText).split(':');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      masterKey,
      Buffer.from(ivHex, 'hex')
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const dec = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

export function maskSecretHint(plainText) {
  const s = String(plainText || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '••••••';
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  const actualBuf = crypto.scryptSync(String(password), salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function createSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export class LoginRateLimiter {
  constructor(maxAttempts = 10, windowMs = 10 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.attempts = new Map();
  }

  isBlocked(ip) {
    const rec = this.attempts.get(ip);
    if (!rec) return false;
    if (Date.now() - rec.firstAt > this.windowMs) {
      this.attempts.delete(ip);
      return false;
    }
    return rec.count >= this.maxAttempts;
  }

  recordFailure(ip) {
    const now = Date.now();
    const rec = this.attempts.get(ip);
    if (!rec || now - rec.firstAt > this.windowMs) {
      this.attempts.set(ip, { count: 1, firstAt: now });
    } else {
      rec.count++;
    }
  }

  reset(ip) {
    this.attempts.delete(ip);
  }
}
