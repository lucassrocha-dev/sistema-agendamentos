// Utilidades dos scripts administrativos (rodam com o usuário dono do schema, fora da API).
import pg from 'pg';
import { normalizePhone } from '@agenda/shared';
import { loadConfig, type Config } from '../src/config.ts';
import { seal } from '../src/crypto.ts';
import { phoneHashFor } from '../src/otp.ts';

export function adminConfig(): { cfg: Config; url: string } {
  const cfg = loadConfig(process.env);
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL não definido');
  return { cfg, url };
}

export async function withOwnerClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, application_name: 'agenda-admin' });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

export interface NewTenant {
  slug: string; name: string; ownerName: string; ownerPhone: string; timezone?: string; tagline?: string;
  theme?: Record<string, string>; inviteHours?: number;
}

/** Cria a empresa e o dono (status "convidado": no 1º acesso ele cadastra o aplicativo autenticador). */
export async function createTenant(c: pg.Client, cfg: Config, t: NewTenant): Promise<{ tenantId: string; ownerId: string }> {
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(t.slug)) throw new Error('slug inválido (use letras minúsculas, números e hífen; 3 a 40 caracteres)');
  const p = normalizePhone(t.ownerPhone);
  if (!p.ok) throw new Error(`telefone do dono inválido: ${p.reason}`);
  await c.query('BEGIN');
  try {
    const tenantId = (await c.query<{ id: string }>(
      'INSERT INTO tenants (slug, name, tagline, timezone, theme) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [t.slug, t.name, t.tagline ?? '', t.timezone ?? 'America/Sao_Paulo', JSON.stringify(t.theme ?? {})])).rows[0]!.id;
    const ownerId = (await c.query<{ id: string }>(
      `INSERT INTO staff (tenant_id, phone_hash, phone_enc, name, role, status, invite_expires_at)
       VALUES ($1, $2, $3, $4, 'owner', 'invited', now() + make_interval(hours => $5)) RETURNING id`,
      [tenantId, phoneHashFor(cfg, tenantId, p.e164), seal(cfg.keyring, p.e164, `staff-phone|${tenantId}`), t.ownerName, t.inviteHours ?? 72])).rows[0]!.id;
    await c.query('COMMIT');
    return { tenantId, ownerId };
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  }
}
