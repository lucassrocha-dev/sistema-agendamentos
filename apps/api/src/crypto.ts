// Primitivas criptográficas — só algoritmos padronizados do node:crypto (nada de algoritmo próprio):
// AES-256-GCM (AEAD), SHA-256, HMAC-SHA256 e CSPRNG. Padrão herdado do cofre-digital.
import crypto from 'node:crypto';

const ALG = 'aes-256-gcm';
const IV_LEN = 12;

export interface Keyring { keys: Map<string, Buffer>; activeId: string }

/** DATA_KEYS="k1:<base64 32 bytes>,k2:<...>"; várias chaves permitem rotação sem perder dados antigos. */
export function parseKeyring(spec: string | undefined, activeId: string | undefined): Keyring {
  if (!spec) throw new Error('Variável obrigatória ausente: DATA_KEYS');
  const keys = new Map<string, Buffer>();
  for (const part of spec.split(',')) {
    const idx = part.indexOf(':');
    const id = part.slice(0, idx).trim();
    const key = Buffer.from(part.slice(idx + 1).trim(), 'base64');
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(id)) throw new Error('ID de chave inválido em DATA_KEYS');
    if (key.length !== 32) throw new Error(`Chave ${id} deve ter exatamente 32 bytes`);
    if (keys.has(id)) throw new Error(`ID de chave duplicado: ${id}`);
    keys.set(id, key);
  }
  const active = activeId || [...keys.keys()].at(-1)!;
  if (!keys.has(active)) throw new Error('DATA_ACTIVE_KEY não existe em DATA_KEYS');
  return { keys, activeId: active };
}

export function encrypt(key: Buffer, plaintext: Buffer, aad: Buffer = Buffer.alloc(0)) {
  const iv = crypto.randomBytes(IV_LEN);
  const c = crypto.createCipheriv(ALG, key, iv);
  c.setAAD(aad);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv, ct, tag: c.getAuthTag() };
}

export function decrypt(key: Buffer, box: { iv: Buffer; ct: Buffer; tag: Buffer }, aad: Buffer = Buffer.alloc(0)): Buffer {
  const d = crypto.createDecipheriv(ALG, key, box.iv);
  d.setAAD(aad);
  d.setAuthTag(box.tag);
  return Buffer.concat([d.update(box.ct), d.final()]); // lança se a tag não confere
}

/** "<keyId>.<base64(iv|tag|ct)>" — o AAD amarra o dado ao seu dono (copiar para outra linha falha). */
export function seal(keyring: Keyring, plaintext: string, aad: string): string {
  const key = keyring.keys.get(keyring.activeId)!;
  const { iv, ct, tag } = encrypt(key, Buffer.from(plaintext, 'utf8'), Buffer.from(aad));
  return `${keyring.activeId}.${Buffer.concat([iv, tag, ct]).toString('base64')}`;
}

export function open(keyring: Keyring, sealed: string, aad: string): string {
  const dot = sealed.indexOf('.');
  const key = keyring.keys.get(sealed.slice(0, dot));
  if (!key) throw new Error('Chave de criptografia não encontrada');
  const raw = Buffer.from(sealed.slice(dot + 1), 'base64');
  return decrypt(key, { iv: raw.subarray(0, IV_LEN), tag: raw.subarray(IV_LEN, IV_LEN + 16), ct: raw.subarray(IV_LEN + 16) },
    Buffer.from(aad)).toString('utf8');
}

export const randomToken = (bytes = 32): string => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex');
export const hmac = (key: Buffer, data: string): string => crypto.createHmac('sha256', key).update(data).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a); const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Código numérico uniforme (sem viés de módulo) via CSPRNG. */
export const randomDigits = (n: number): string =>
  Array.from({ length: n }, () => crypto.randomInt(0, 10)).join('');
