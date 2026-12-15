// Sessões opacas: o navegador guarda um token aleatório (cookie HttpOnly); o banco guarda só o SHA-256.
// Expiração por inatividade e absoluta, revogação individual e em massa (época), rotação no login.
import { sql } from 'drizzle-orm';
import { randomToken, sha256 } from './crypto.ts';
import type { Tx } from './db/pool.ts';

export type SessionRow = {
  id: string; tenant_id: string; kind: 'customer' | 'staff'; subject_id: string; mfa_ok: boolean; epoch: number;
  created_at: Date; last_seen: Date; expires_at: Date; revoked_at: Date | null;
}

export async function createSession(tx: Tx, s: { tenantId: string; kind: 'customer' | 'staff'; subjectId: string; epoch: number; mfaOk: boolean; ttlMs: number }) {
  const token = randomToken(32);
  const r = await tx.execute<{ id: string }>(sql`INSERT INTO sessions (tenant_id, token_hash, kind, subject_id, mfa_ok, epoch, expires_at)
      VALUES (${s.tenantId}, ${sha256(token)}, ${s.kind}, ${s.subjectId}, ${s.mfaOk}, ${s.epoch}, now() + make_interval(secs => ${s.ttlMs / 1000}))
      RETURNING id`);
  return { token, id: r.rows[0]!.id };
}

export async function findSession(tx: Tx, tenantId: string, kind: 'customer' | 'staff', token: string): Promise<SessionRow | null> {
  const r = await tx.execute<SessionRow>(sql`SELECT * FROM sessions
      WHERE token_hash = ${sha256(token)} AND tenant_id = ${tenantId} AND kind = ${kind}`);
  return r.rows[0] ?? null;
}

export async function touchSession(tx: Tx, id: string) {
  await tx.execute(sql`UPDATE sessions SET last_seen = now() WHERE id = ${id} AND last_seen < now() - interval '1 minute'`);
}

export async function revokeSession(tx: Tx, id: string) {
  await tx.execute(sql`UPDATE sessions SET revoked_at = now() WHERE id = ${id} AND revoked_at IS NULL`);
}

export async function revokeAllFor(tx: Tx, tenantId: string, kind: 'customer' | 'staff', subjectId: string) {
  await tx.execute(sql`UPDATE sessions SET revoked_at = now()
      WHERE tenant_id = ${tenantId} AND kind = ${kind} AND subject_id = ${subjectId} AND revoked_at IS NULL`);
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
