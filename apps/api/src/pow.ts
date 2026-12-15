// Anti-robô invisível por prova de trabalho (proof-of-work), sem serviço de terceiros e sem
// "clique nos semáforos": o navegador gasta ~1 s de CPU antes de pedir um código. Para uma pessoa
// é imperceptível; para um robô que quer disparar milhares de códigos, fica caro.
// Construção: desafio assinado com HMAC-SHA256 (expira, uso único) + SHA-256 com N bits zerados.
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import { hmac, randomToken, safeEqual } from './crypto.ts';
import { withPlatform, type Db } from './db/pool.ts';

export interface PowChallenge { challenge: string; difficulty: number; expiresAt: number }

/**
 * scope: a quem o desafio pertence (o bloco de IP de quem pediu). Entra só na assinatura: um desafio resolvido
 * numa máquina não serve para pedir código de outra (impede "fazendas" de soluções repassadas).
 */
export function issueChallenge(key: Buffer, difficulty: number, ttlMs: number, now = Date.now(), scope = ''): PowChallenge {
  const id = randomToken(16);
  const exp = now + ttlMs;
  const sig = hmac(key, `pow|${id}|${exp}|${difficulty}|${scope}`);
  return { challenge: `${id}.${exp}.${difficulty}.${sig}`, difficulty, expiresAt: exp };
}

export function leadingZeroBits(buf: Buffer): number {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) { bits += 8; continue; }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

export function solve(challenge: string, difficulty: number): string {
  for (let n = 0; ; n++) {
    if (leadingZeroBits(crypto.createHash('sha256').update(`${challenge}:${n}`).digest()) >= difficulty) return String(n);
  }
}

export type PowCheck = { ok: true; id: string; exp: number } | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'weak' | 'insufficient' };

/** Verificação sem estado (assinatura, validade, trabalho). O uso único é garantido por consumeChallenge. */
export function checkSolution(key: Buffer, minDifficulty: number, challenge: string, nonce: string, now = Date.now(), scope = ''): PowCheck {
  const m = /^([A-Za-z0-9_-]{22})\.(\d{13})\.(\d{1,2})\.([0-9a-f]{64})$/.exec(challenge);
  if (!m || !/^\d{1,12}$/.test(nonce)) return { ok: false, reason: 'malformed' };
  const [, id, expS, diffS, sig] = m as unknown as [string, string, string, string, string];
  if (!safeEqual(hmac(key, `pow|${id}|${expS}|${diffS}|${scope}`), sig)) return { ok: false, reason: 'bad_signature' };
  const exp = Number(expS);
  if (exp <= now) return { ok: false, reason: 'expired' };
  if (Number(diffS) < minDifficulty) return { ok: false, reason: 'weak' };
  const h = crypto.createHash('sha256').update(`${challenge}:${nonce}`).digest();
  if (leadingZeroBits(h) < Number(diffS)) return { ok: false, reason: 'insufficient' };
  return { ok: true, id, exp };
}

/** Marca o desafio como usado; devolve false se já tinha sido usado (replay). */
export async function consumeChallenge(db: Db, id: string, exp: number): Promise<boolean> {
  return withPlatform(db, async (tx) => {
    const r = await tx.execute(sql`INSERT INTO pow_used (id, expires_at) VALUES (${id}, ${new Date(exp).toISOString()}::timestamptz)
                                   ON CONFLICT (id) DO NOTHING RETURNING id`);
    return r.rows.length === 1;
  });
}
