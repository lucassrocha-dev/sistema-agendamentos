// Ambiente de teste: banco agendamentos_test (credenciais em apps/api/.env.test), WhatsApp simulado,
// anti-robô com dificuldade baixa e IPs fictícios por requisição (para exercitar limites por IP).
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { loadConfig, type Config } from '../src/config.ts';
import { createDb, type Db } from '../src/db/pool.ts';
import { buildApp } from '../src/app.ts';
import { SimulatedWhatsApp } from '../src/whatsapp.ts';
import { migrateUp } from '../src/db/migrator.ts';
import { solve } from '../src/pow.ts';
import { totpNow } from '../src/security.ts';
import { createTenant } from '../scripts/lib.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
process.loadEnvFile(path.join(here, '..', '.env.test'));
process.env.POW_DIFFICULTY = '4';
process.env.WEB_DIST = '';

export const OWNER_URL = process.env.MIGRATION_DATABASE_URL!;

export interface Ctx { app: FastifyInstance; cfg: Config; db: Db; pool: pg.Pool; wa: SimulatedWhatsApp }

export async function setup(envOverrides: Record<string, string> = {}): Promise<Ctx> {
  const cfg = loadConfig({ ...process.env, ...envOverrides });
  await migrateUp(OWNER_URL);
  await truncateAll();
  const { pool, db } = createDb(cfg.databaseUrl, 20);
  const wa = new SimulatedWhatsApp();
  const app = await buildApp({ config: cfg, db, whatsapp: wa, logger: false });
  await app.ready();
  return { app, cfg, db, pool, wa };
}

export async function teardown(ctx: Ctx) {
  await ctx.app.close();
  await ctx.pool.end();
}

export async function owner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: OWNER_URL });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

export async function truncateAll() {
  await owner((c) => c.query(`TRUNCATE tenants, services, professionals, professional_services, working_hours, time_off, customers,
    staff, staff_recovery_codes, otp_challenges, sessions, appointments, audit_log, pow_used, rate_events RESTART IDENTITY CASCADE`));
}

export const randomIp = () => `10.${crypto.randomInt(0, 255)}.${crypto.randomInt(0, 255)}.${crypto.randomInt(1, 254)}`;
export const randomPhone = () => `+55119${String(crypto.randomInt(10_000_000, 99_999_999))}`;

export interface Seeded { tenantId: string; slug: string; ownerId: string; ownerPhone: string; serviceId: string; service2Id: string; proA: string; proB: string }

/** Empresa com 2 serviços e 2 profissionais que atendem todos os dias, 08:00–20:00, sem antecedência mínima. */
export async function seedTenant(cfg: Config, slug: string, opts: { minNotice?: number; cancelNotice?: number; maxActive?: number } = {}): Promise<Seeded> {
  const ownerPhone = randomPhone();
  return owner(async (c) => {
    const { tenantId, ownerId } = await createTenant(c, cfg, { slug, name: `Empresa ${slug}`, ownerName: 'Dona Teste', ownerPhone });
    await c.query('UPDATE tenants SET min_notice_min = $2, cancel_notice_min = $3, max_active_bookings = $4 WHERE id = $1',
      [tenantId, opts.minNotice ?? 0, opts.cancelNotice ?? 60, opts.maxActive ?? 3]);
    const s1 = (await c.query<{ id: string }>("INSERT INTO services (tenant_id, name, duration_min, price_cents) VALUES ($1, 'Corte', 60, 5000) RETURNING id", [tenantId])).rows[0]!.id;
    const s2 = (await c.query<{ id: string }>("INSERT INTO services (tenant_id, name, duration_min, price_cents, sort) VALUES ($1, 'Barba', 30, 3000, 1) RETURNING id", [tenantId])).rows[0]!.id;
    const pros: string[] = [];
    for (const name of ['Ana', 'Bruno']) {
      const pid = (await c.query<{ id: string }>('INSERT INTO professionals (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenantId, name])).rows[0]!.id;
      pros.push(pid);
      for (const s of [s1, s2]) await c.query('INSERT INTO professional_services (tenant_id, professional_id, service_id) VALUES ($1,$2,$3)', [tenantId, pid, s]);
      for (let wd = 0; wd <= 6; wd++) await c.query('INSERT INTO working_hours (tenant_id, professional_id, weekday, start_min, end_min) VALUES ($1,$2,$3,480,1200)', [tenantId, pid, wd]);
    }
    return { tenantId, slug, ownerId, ownerPhone, serviceId: s1, service2Id: s2, proA: pros[0]!, proB: pros[1]! };
  });
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
export interface Res { statusCode: number; json: () => any; headers: Record<string, any>; body: string; rawPayload: Buffer }

/** Requisição como o front-end faz: cabeçalho anti-CSRF + Origin permitido. */
export async function call(ctx: Ctx, method: Method, url: string, o: { body?: unknown; cookie?: string; ip?: string; headers?: Record<string, string>; raw?: Buffer; contentType?: string } = {}): Promise<Res> {
  const headers: Record<string, string> = { 'x-agenda-request': '1', origin: ctx.cfg.publicOrigin, ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.raw) headers['content-type'] = o.contentType ?? 'application/octet-stream';
  const r = await ctx.app.inject({
    method, url, headers, remoteAddress: o.ip ?? randomIp(),
    ...(o.raw ? { payload: o.raw } : o.body !== undefined ? { payload: o.body as object } : {}),
  });
  return r as unknown as Res;
}

export function cookieFrom(res: Res): string {
  const sc = res.headers['set-cookie'];
  const first = (Array.isArray(sc) ? sc[0] : sc) as string;
  return first.split(';')[0]!;
}

export async function powFor(ctx: Ctx, ip = randomIp()) {
  const r = await call(ctx, 'POST', '/api/v1/pow', { ip });
  const { challenge, difficulty } = r.json();
  return { challenge, nonce: solve(challenge, difficulty) };
}

export async function requestCode(ctx: Ctx, slug: string, phone: string, purpose: 'customer' | 'staff' = 'customer', ip = randomIp()) {
  return call(ctx, 'POST', `/api/v1/t/${slug}/auth/code`, { ip, body: { phone, purpose, pow: await powFor(ctx, ip) } });
}

export async function loginCustomer(ctx: Ctx, slug: string, phone = randomPhone(), name: string | null = 'Cliente Teste') {
  const ip = randomIp();
  const r = await requestCode(ctx, slug, phone, 'customer', ip);
  if (r.statusCode !== 202) throw new Error(`code ${r.statusCode} ${r.body}`);
  const v = await call(ctx, 'POST', `/api/v1/t/${slug}/auth/verify`, { ip, body: { phone, purpose: 'customer', code: r.json().devCode } });
  if (v.statusCode !== 200) throw new Error(`verify ${v.statusCode} ${v.body}`);
  const cookie = cookieFrom(v);
  if (name) {
    const p = await call(ctx, 'PUT', `/api/v1/t/${slug}/me`, { cookie, body: { name, consent: true } });
    if (p.statusCode !== 200) throw new Error(`profile ${p.statusCode} ${p.body}`);
  }
  return { cookie, phone };
}

/** Login completo da equipe: código WhatsApp → (cadastro do autenticador, se convidado) → TOTP. */
export async function loginStaff(ctx: Ctx, slug: string, phone: string, known?: { secret: string }) {
  const ip = randomIp();
  const r = await requestCode(ctx, slug, phone, 'staff', ip);
  const v = await call(ctx, 'POST', `/api/v1/t/${slug}/auth/verify`, { ip, body: { phone, purpose: 'staff', code: r.json().devCode } });
  if (v.statusCode !== 200) throw new Error(`staff verify ${v.statusCode} ${v.body}`);
  let cookie = cookieFrom(v);
  if (v.json().next === 'enroll') {
    const s = await call(ctx, 'POST', `/api/v1/t/${slug}/auth/totp/enroll/start`, { cookie, ip });
    const secret = s.json().secret as string;
    const c = await call(ctx, 'POST', `/api/v1/t/${slug}/auth/totp/enroll/confirm`, { cookie, ip, body: { code: totpNow(secret) } });
    if (c.statusCode !== 200) throw new Error(`enroll ${c.statusCode} ${c.body}`);
    return { cookie: cookieFrom(c), secret, recoveryCodes: c.json().recoveryCodes as string[] };
  }
  if (!known) throw new Error('segredo TOTP necessário');
  // Próximo passo de 30 s: evita "replay" do mesmo passo usado no cadastro.
  const t = await call(ctx, 'POST', `/api/v1/t/${slug}/auth/totp`, { cookie, ip, body: { code: totpNow(known.secret, Date.now() + 30_000) } });
  if (t.statusCode !== 200) throw new Error(`totp ${t.statusCode} ${t.body}`);
  cookie = cookieFrom(t);
  return { cookie, secret: known.secret, recoveryCodes: [] as string[] };
}

/** Um horário livre amanhã (no fuso da empresa) para o serviço. */
export async function freeSlot(ctx: Ctx, slug: string, serviceId: string, professionalId?: string, dayOffset = 1, index = 0) {
  const tomorrow = new Date(Date.now() + dayOffset * 86_400_000);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(tomorrow);
  const qs = new URLSearchParams({ serviceId, from: day, days: '1', ...(professionalId ? { professionalId } : {}) });
  const r = await call(ctx, 'GET', `/api/v1/t/${slug}/availability?${qs}`);
  const slots = r.json().days[day] as { startsAt: string; professionalIds: string[] }[];
  if (!slots?.[index]) throw new Error('sem horário livre');
  return slots[index]!;
}

/** Só para testes que reutilizam o mesmo celular: "envelhece" pedidos anteriores (reenvio e limite por hora). */
/** Simula a passagem de 2 minutos (fim da espera de reenvio), sem apagar os contadores por hora/dia. */
export async function passResendCooldown() {
  await owner(async (c) => {
    await c.query("UPDATE otp_challenges SET created_at = created_at - interval '2 minutes'");
    await c.query("UPDATE rate_events SET created_at = created_at - interval '2 minutes' WHERE kind = 'otp_cool'");
  });
}

export async function ageChallenges() {
  await owner(async (c) => {
    await c.query("UPDATE otp_challenges SET created_at = created_at - interval '2 minutes'");
    await c.query("DELETE FROM rate_events WHERE kind IN ('otp_phone', 'otp_ip')");
    await c.query("UPDATE rate_events SET created_at = created_at - interval '2 minutes' WHERE kind = 'otp_cool'");
  });
}
