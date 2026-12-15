// TOTP com proteção contra replay, códigos de recuperação e trilha de auditoria encadeada (HMAC).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { sql } from 'drizzle-orm';
import { hmac, sha256 } from './crypto.ts';
import { withTenant, withPlatform, type Db, type Tx } from './db/pool.ts';

// ---------------- TOTP (RFC 6238) ----------------
const PERIOD = 30;
export const newTotpSecret = (): string => new OTPAuth.Secret({ size: 20 }).base32;

function totpFor(secretB32: string, label = 'equipe', issuer = 'Agenda') {
  return new OTPAuth.TOTP({ issuer, label, algorithm: 'SHA1', digits: 6, period: PERIOD, secret: OTPAuth.Secret.fromBase32(secretB32) });
}
export const totpUri = (secretB32: string, label: string, issuer: string): string => totpFor(secretB32, label, issuer).toString();
export const totpNow = (secretB32: string, timestamp = Date.now()): string => totpFor(secretB32).generate({ timestamp });

/** Devolve o passo de tempo usado, ou null. Passo <= lastStep é recusado (o mesmo código não vale duas vezes). */
export function checkTotp(secretB32: string, token: string, lastStep: number, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(token)) return null;
  const delta = totpFor(secretB32).validate({ token, timestamp: now, window: 1 });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / PERIOD) + delta;
  return step > lastStep ? step : null;
}

// ---------------- Códigos de recuperação ----------------
const B32 = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newRecoveryCodes(n = 8): string[] {
  return Array.from({ length: n }, () => {
    let s = '';
    for (let i = 0; i < 10; i++) s += B32[crypto.randomInt(0, B32.length)];
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
// ~49 bits de entropia + limite de tentativas + uso único → SHA-256 é adequado.
export const hashRecoveryCode = (c: string): string => sha256(c.toUpperCase().replace(/[^A-Z0-9]/g, ''));

// ---------------- Auditoria encadeada ----------------
export interface AuditEvent {
  tenantId: string | null; actor?: string | null; action: string; target?: string | null;
  outcome: 'success' | 'failure' | 'denied' | 'info'; ipHash?: string | null; requestId?: string | null;
  details?: Record<string, unknown> | null;
}

const canonical = (r: Record<string, unknown>) =>
  JSON.stringify(['tenant_id', 'ts', 'actor', 'action', 'target', 'outcome', 'ip_hash', 'request_id', 'details'].map((f) => r[f] ?? null));

/**
 * Âncora externa: último {seq, hash} de cada cadeia guardado FORA do banco. Sem ela, apagar as
 * últimas linhas passaria despercebido. Em produção aponte AUDIT_ANCHOR_FILE para outro volume.
 */
export interface Anchor { get(chain: string): { seq: number; hash: string } | undefined; set(chain: string, seq: number, hash: string): void }
export function createAnchor(file: string | null): Anchor {
  let mem: Record<string, { seq: number; hash: string }> = {};
  if (file && fs.existsSync(file)) mem = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    get: (chain) => mem[chain],
    set(chain, seq, hash) {
      mem[chain] = { seq, hash };
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(mem));
        fs.renameSync(`${file}.tmp`, file);
      }
    },
  };
}

const chainName = (tenantId: string | null) => tenantId ?? 'platform';

async function appendIn(tx: Tx, key: Buffer, evt: AuditEvent): Promise<{ seq: number; hash: string }> {
  // Serializa escritores da mesma cadeia (evita dois eventos com o mesmo prev_hash).
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'audit:' + chainName(evt.tenantId)}))`);
  const last = await tx.execute<{ hash: string }>(sql`SELECT hash FROM audit_log
      WHERE tenant_id IS NOT DISTINCT FROM ${evt.tenantId}::uuid ORDER BY seq DESC LIMIT 1`);
  const prev = last.rows[0]?.hash ?? 'GENESIS';
  const row = {
    tenant_id: evt.tenantId, ts: new Date().toISOString(), actor: evt.actor ?? null, action: evt.action,
    target: evt.target == null ? null : String(evt.target).slice(0, 200), outcome: evt.outcome,
    ip_hash: evt.ipHash ?? null, request_id: evt.requestId ?? null,
    details: evt.details ? JSON.stringify(evt.details).slice(0, 2000) : null,
  };
  const h = hmac(key, `${prev}|${canonical(row)}`);
  const ins = await tx.execute<{ seq: string }>(sql`INSERT INTO audit_log
      (tenant_id, ts, actor, action, target, outcome, ip_hash, request_id, details, prev_hash, hash)
      VALUES (${row.tenant_id}::uuid, ${row.ts}::timestamptz, ${row.actor}, ${row.action}, ${row.target}, ${row.outcome},
              ${row.ip_hash}, ${row.request_id}, ${row.details}, ${prev}, ${h}) RETURNING seq`);
  return { seq: Number(ins.rows[0]!.seq), hash: h };
}

/** Grava o evento numa transação própria (o evento fica registrado mesmo se a operação principal falhar). */
export async function audit(db: Db, key: Buffer, anchor: Anchor, evt: AuditEvent): Promise<void> {
  const run = (tx: Tx) => appendIn(tx, key, evt);
  const r = evt.tenantId ? await withTenant(db, evt.tenantId, run) : await withPlatform(db, run);
  anchor.set(chainName(evt.tenantId), r.seq, r.hash);
}

/** Recalcula a cadeia. Linha alterada, removida no meio ou reordenada quebra o HMAC; truncamento é pego pela âncora. */
export async function verifyAudit(db: Db, key: Buffer, tenantId: string | null, anchor?: Anchor) {
  const read = async (tx: Tx) => (await tx.execute<Record<string, unknown> & { seq: string; prev_hash: string; hash: string; ts: Date | string }>(sql`
      SELECT seq, tenant_id, ts, actor, action, target, outcome, ip_hash, request_id, details, prev_hash, hash
      FROM audit_log WHERE tenant_id IS NOT DISTINCT FROM ${tenantId}::uuid ORDER BY seq`)).rows;
  const rows = tenantId ? await withTenant(db, tenantId, read) : await withPlatform(db, read);
  let prev = 'GENESIS'; let lastSeq = 0; let anchorHash: string | undefined;
  const a = anchor?.get(chainName(tenantId));
  for (const r of rows) {
    const rec = { ...r, ts: new Date(r.ts as string).toISOString() };
    if (r.prev_hash !== prev || hmac(key, `${prev}|${canonical(rec)}`) !== r.hash) {
      return { ok: false as const, brokenAt: Number(r.seq), checked: rows.length };
    }
    if (a && Number(r.seq) === a.seq) anchorHash = r.hash;
    prev = r.hash; lastSeq = Number(r.seq);
  }
  if (a && (lastSeq < a.seq || anchorHash !== a.hash)) {
    return { ok: false as const, reason: 'truncated_or_rolled_back', expectedSeq: a.seq, lastSeq, checked: rows.length };
  }
  return { ok: true as const, checked: rows.length };
}
