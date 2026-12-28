import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  constantTimeEqual,
  constantTimeEqualStrings,
  decryptContact,
  encryptContact,
  formatAdditionId,
  fromBase64Url,
  generateApiKeyMaterial,
  generateReceiptToken,
  hashApiKey,
  hashClientIp,
  hashReceiptToken,
  isValidReceiptToken,
  newSubmissionId,
  parseApiKey,
  secondsUntilUtcMidnight,
  sha256Base64Url,
  sha256Hex,
  toBase64Url,
  ulid,
} from '../../worker/crypto.ts';

const PII_KEY = toBase64Url(new Uint8Array(32).fill(7));
const PII_KEY_2 = toBase64Url(new Uint8Array(32).fill(9));

describe('api key syntax and hashes', () => {
  it('generates and parses strict API key tokens', () => {
    const material = generateApiKeyMaterial('prod');
    expect(material.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(material.token).toMatch(/^aabq_prod_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    const parsed = parseApiKey(material.token);
    expect(parsed).not.toBeNull();
    expect(parsed?.env).toBe('prod');
    expect(parsed?.keyId).toBe(material.keyId);
    expect(Array.from(parsed?.secret ?? [])).toEqual(Array.from(material.secret));
    expect(Array.from(fromBase64Url(toBase64Url(material.secret)) ?? [])).toEqual(
      Array.from(material.secret),
    );

    for (const env of ['prod', 'dev', 'test'] as const) {
      expect(parseApiKey(generateApiKeyMaterial(env).token)?.env).toBe(env);
    }
  });

  it('rejects malformed API keys', () => {
    const valid = generateApiKeyMaterial('prod').token;
    const [prefix, env, keyId, secret] = valid.split('_');
    const nonCanonicalLast = secret.slice(0, -1) + (secret.endsWith('B') ? 'C' : 'B');
    const badTokens = [
      '',
      secret,
      `${valid}_extra`,
      `${prefix}_staging_${keyId}_${secret}`,
      `${prefix}_${env}_${keyId.toUpperCase()}_${secret}`,
      `${prefix}_${env}_${keyId.slice(1)}_${secret}`,
      `${prefix}_${env}_${keyId}_${secret.slice(0, -1)}`,
      `${prefix}_${env}_${keyId}_${nonCanonicalLast}`,
      `${prefix}_${env}_${keyId}_${'A'.repeat(42)}!`,
      'Bearer abc',
    ];
    for (const token of badTokens) expect(parseApiKey(token), token).toBeNull();
  });

  it('hashes API key secrets with HMAC-SHA-256 as fixed 32-byte base64url', async () => {
    const material = generateApiKeyMaterial('dev');
    const hashA = await hashApiKey('pepper-one', material.secret);
    const hashB = await hashApiKey('pepper-one', material.secret);
    const hashOtherPepper = await hashApiKey('pepper-two', material.secret);
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashOtherPepper);
    expect(fromBase64Url(hashA)?.length).toBe(32);
    expect(hashA).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('compares in constant time', () => {
    const a = new Uint8Array([1, 2, 3, 4]);
    const b = new Uint8Array([1, 2, 3, 4]);
    const c = new Uint8Array([1, 2, 3, 5]);
    const shorter = new Uint8Array([1, 2, 3]);
    expect(constantTimeEqual(a, b)).toBe(true);
    expect(constantTimeEqual(a, c)).toBe(false);
    expect(constantTimeEqual(a, shorter)).toBe(false);
    expect(constantTimeEqualStrings('secret', 'secret')).toBe(true);
    expect(constantTimeEqualStrings('secret', 'secreT')).toBe(false);
    expect(constantTimeEqualStrings('secret', 'secret-longer')).toBe(false);
  });

  it('hashes receipt tokens with SHA-256', async () => {
    const token = generateReceiptToken();
    expect(token).toMatch(/^rct_[A-Za-z0-9_-]{22}$/);
    expect(isValidReceiptToken(token)).toBe(true);
    expect(isValidReceiptToken('rct_short')).toBe(false);
    expect(isValidReceiptToken(token.replace('rct_', ''))).toBe(false);
    const hash = await hashReceiptToken(token);
    expect(hash).toBe(await sha256Base64Url(token));
    expect(hash).not.toBe(await hashReceiptToken(generateReceiptToken()));
    expect(fromBase64Url(hash)?.length).toBe(32);
  });

  it('derives deterministic client IP hashes per day', async () => {
    const first = await hashClientIp('ip-secret', '2026-12-27', '203.0.113.7');
    const again = await hashClientIp('ip-secret', '2026-12-27', '203.0.113.7');
    const nextDay = await hashClientIp('ip-secret', '2026-12-28', '203.0.113.7');
    const otherIp = await hashClientIp('ip-secret', '2026-12-27', '203.0.113.8');
    expect(first).toBe(again);
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(fromBase64Url(first)?.length).toBe(16);
    expect(first).not.toBe(nextDay);
    expect(first).not.toBe(otherIp);
  });
});

describe('PII encryption', () => {
  it('round-trips canonical contact JSON with AES-256-GCM', async () => {
    const contact = { name: 'Ana Pérez', email: 'ana@example.com' };
    const blob = await encryptContact(PII_KEY, 'sub_TEST|v1', contact);
    expect(blob).not.toContain('ana@example.com');
    expect(blob).not.toContain('Ana');
    expect(fromBase64Url(blob)?.length).toBe(12 + new TextEncoder().encode(canonicalJson(contact)).length + 16);
    expect(await decryptContact(PII_KEY, 'sub_TEST|v1', blob)).toEqual(contact);

    const blob2 = await encryptContact(PII_KEY, 'sub_TEST|v1', contact);
    expect(blob2).not.toBe(blob);
    expect(await decryptContact(PII_KEY, 'sub_TEST|v1', blob2)).toEqual(contact);
  });

  it('rejects wrong key, wrong AAD and tampered ciphertext', async () => {
    const contact = { email: 'ana@example.com' };
    const blob = await encryptContact(PII_KEY, 'sub_A|v1', contact);
    await expect(decryptContact(PII_KEY_2, 'sub_A|v1', blob)).rejects.toThrow();
    await expect(decryptContact(PII_KEY, 'sub_B|v1', blob)).rejects.toThrow();
    const bytes = fromBase64Url(blob);
    if (!bytes) throw new Error('bad blob');
    const tampered = new Uint8Array(bytes);
    tampered[tampered.length - 1] ^= 0x01;
    await expect(decryptContact(PII_KEY, 'sub_A|v1', toBase64Url(tampered))).rejects.toThrow();
    await expect(decryptContact(PII_KEY, 'sub_A|v1', 'not-base64url!')).rejects.toThrow();
  });

  it('canonicalJson sorts keys recursively', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 0 }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[2,{"y":0,"z":1}]},"b":1}',
    );
    expect(canonicalJson({ name: 'Ana', email: 'a@b.co' })).toBe('{"email":"a@b.co","name":"Ana"}');
  });
});

describe('ulid and addition ids', () => {
  it('generates 26-char Crockford ULIDs and sub ids', () => {
    const random = new Uint8Array(10).fill(0);
    const id = ulid(0, random);
    expect(id).toBe('00000000000000000000000000');
    expect(id).toHaveLength(26);
    const id2 = ulid(1_700_000_000_000, new Uint8Array(10).fill(255));
    expect(id2).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const id3 = ulid(1_700_000_000_001, new Uint8Array(10).fill(0));
    expect(id2 < id3).toBe(true);
    expect(newSubmissionId(1_700_000_000_000)).toMatch(/^sub_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('formats addition ids AP-YYYYMMDD-NNNNNN', () => {
    const ts = Date.UTC(2026, 11, 27, 23, 59, 59);
    expect(formatAdditionId(ts, 1)).toBe('AP-20261227-000001');
    expect(formatAdditionId(ts, 42)).toBe('AP-20261227-000042');
    expect(formatAdditionId(ts, 999999)).toBe('AP-20261227-999999');
    expect(() => formatAdditionId(ts, 0)).toThrow();
    expect(() => formatAdditionId(ts, 1_000_000)).toThrow();
  });

  it('hashes data as hex and computes retry to UTC midnight', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const justBefore = Date.UTC(2026, 11, 27, 23, 59, 30);
    expect(secondsUntilUtcMidnight(justBefore)).toBe(30);
    expect(secondsUntilUtcMidnight(Date.UTC(2026, 11, 27, 0, 0, 0))).toBe(86400);
    expect(secondsUntilUtcMidnight(Date.UTC(2026, 11, 27, 23, 59, 59, 500))).toBe(1);
  });
});
