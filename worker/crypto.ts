const encoder = new TextEncoder();

const API_KEY_RE = /^aabq_(prod|dev|test)_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;
export const RECEIPT_TOKEN_RE = /^rct_[A-Za-z0-9_-]{22}$/;
export const INVITATION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface ParsedApiKey {
  env: 'prod' | 'dev' | 'test';
  keyId: string;
  secret: Uint8Array;
}

export function utf8(value: string): Uint8Array {
  return encoder.encode(value);
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      out[index] = binary.charCodeAt(index);
    }
    return out;
  } catch {
    return null;
  }
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index].toString(16).padStart(2, '0');
  }
  return out;
}

export function randomHex(byteLength: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function parseApiKey(token: string): ParsedApiKey | null {
  const match = API_KEY_RE.exec(token);
  if (!match) return null;
  const secret = fromBase64Url(match[3]);
  if (!secret || secret.length !== 32) return null;
  if (toBase64Url(secret) !== match[3]) return null;
  return { env: match[1] as ParsedApiKey['env'], keyId: match[2], secret };
}

export function generateApiKeyMaterial(env: ParsedApiKey['env'] = 'prod'): {
  keyId: string;
  secret: Uint8Array;
  token: string;
} {
  const keyId = randomHex(8);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return { keyId, secret, token: `aabq_${env}_${keyId}_${toBase64Url(secret)}` };
}

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number');
    return JSON.stringify(value);
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  throw new Error('unsupported JSON value');
}

export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index] ^ b[index];
  }
  return diff === 0;
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const left = utf8(a);
  const right = utf8(b);
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < max; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

export async function hmacSha256(key: Uint8Array | string, data: Uint8Array | string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? utf8(key) : key;
  const dataBytes = typeof data === 'string' ? utf8(data) : data;
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, dataBytes));
}

export async function hashApiKey(pepper: string, secret: Uint8Array): Promise<string> {
  return toBase64Url(await hmacSha256(pepper, secret));
}

export async function sha256(data: Uint8Array | string): Promise<Uint8Array> {
  const bytes = typeof data === 'string' ? utf8(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function sha256Base64Url(data: Uint8Array | string): Promise<string> {
  return toBase64Url(await sha256(data));
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  return toHex(await sha256(data));
}

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export async function hashClientIp(secret: string, day: string, ip: string): Promise<string> {
  const digest = await hmacSha256(secret, `${day}|${ip}`);
  return toBase64Url(digest.slice(0, 16));
}

export function secondsUntilUtcMidnight(nowMs: number): number {
  const dayMs = 24 * 60 * 60 * 1000;
  const next = Math.floor(nowMs / dayMs) * dayMs + dayMs;
  return Math.max(1, Math.ceil((next - nowMs) / 1000));
}

export async function sha256BytesHex(data: Uint8Array | string): Promise<string> {
  return sha256Hex(data);
}

export function generateReceiptToken(): string {
  return `rct_${toBase64Url(crypto.getRandomValues(new Uint8Array(16)))}`;
}

export async function hashReceiptToken(token: string): Promise<string> {
  return sha256Base64Url(token);
}

export function isValidReceiptToken(token: string): boolean {
  return RECEIPT_TOKEN_RE.test(token);
}

async function importPiiKey(keyBase64Url: string, usages: ['encrypt' | 'decrypt']): Promise<CryptoKey> {
  const raw = fromBase64Url(keyBase64Url);
  if (!raw || raw.length !== 32) throw new Error('PII_KEY_V1 must be 32 base64url bytes');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
}

export async function encryptContact(
  keyBase64Url: string,
  aad: string,
  contact: unknown,
): Promise<string> {
  const key = await importPiiKey(keyBase64Url, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = utf8(canonicalJson(contact));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: utf8(aad), tagLength: 128 },
      key,
      plaintext,
    ),
  );
  const blob = new Uint8Array(iv.length + ciphertext.length);
  blob.set(iv, 0);
  blob.set(ciphertext, iv.length);
  return toBase64Url(blob);
}

export async function decryptContact(
  keyBase64Url: string,
  aad: string,
  blobBase64Url: string,
): Promise<unknown> {
  const blob = fromBase64Url(blobBase64Url);
  if (!blob || blob.length < 12 + 16) throw new Error('invalid contact_enc');
  const key = await importPiiKey(keyBase64Url, ['decrypt']);
  const iv = blob.slice(0, 12);
  const ciphertext = blob.slice(12);
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: utf8(aad), tagLength: 128 },
      key,
      ciphertext,
    ),
  );
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}

export function ulid(nowMs: number = Date.now(), randomBytes?: Uint8Array): string {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 0xffffffffffff) {
    throw new RangeError('ulid time out of range');
  }
  const timeChars = new Array<string>(10);
  let remaining = nowMs;
  for (let index = 9; index >= 0; index -= 1) {
    timeChars[index] = CROCKFORD[remaining % 32];
    remaining = Math.floor(remaining / 32);
  }
  const bytes = randomBytes ?? crypto.getRandomValues(new Uint8Array(10));
  if (bytes.length < 10) throw new RangeError('ulid needs 10 random bytes');
  let value = 0n;
  for (let index = 0; index < 10; index += 1) {
    value = (value << 8n) | BigInt(bytes[index]);
  }
  const randomChars = new Array<string>(16);
  for (let index = 15; index >= 0; index -= 1) {
    randomChars[index] = CROCKFORD[Number(value & 31n)];
    value >>= 5n;
  }
  return timeChars.join('') + randomChars.join('');
}

export function newSubmissionId(nowMs: number = Date.now()): string {
  return `sub_${ulid(nowMs)}`;
}

export function generateInvitationToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function generateSessionToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export function newInvitationId(nowMs: number = Date.now()): string {
  return `inv_${ulid(nowMs)}`;
}

export function utcCompactDate(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, '');
}

export function formatAdditionId(nowMs: number, sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 999999) {
    throw new RangeError('addition sequence out of range');
  }
  return `AP-${utcCompactDate(nowMs)}-${String(sequence).padStart(6, '0')}`;
}
