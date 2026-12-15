// Operação: headers, erros sem vazamento, saúde/métricas, migrations (rollback/reaplicação), backup cifrado e restauração, limpeza.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, seedTenant, call, loginCustomer, freeSlot, owner, OWNER_URL, type Ctx, type Seeded } from './helpers.ts';
import { migrateDown, migrateUp, migrationStatus } from '../src/db/migrator.ts';
import { runBackup, runRestore } from '../scripts/backup-lib.ts';
import { purgeStale } from '../src/housekeeping.ts';

let ctx: Ctx; let T: Seeded;
const METRICS = 'token-de-metricas-com-mais-de-24-chars';
beforeAll(async () => { ctx = await setup({ METRICS_TOKEN: METRICS }); T = await seedTenant(ctx.cfg, 'ops-co'); });
afterAll(async () => { await teardown(ctx); });

describe('HTTP', () => {
  it('headers de segurança em toda resposta', async () => {
    const r = await call(ctx, 'GET', '/api/v1/t/ops-co/');
    expect(r.headers).toMatchObject({
      'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
      'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
    });
    expect(r.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('JSON malformado, corpo enorme e tipo errado → erros genéricos sem stack trace', async () => {
    const bad = await ctx.app.inject({ method: 'POST', url: '/api/v1/t/ops-co/auth/verify', headers: { 'x-agenda-request': '1', 'content-type': 'application/json' }, payload: '{"phone":' });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).not.toMatch(/at |stack|node_modules/);
    const big = await ctx.app.inject({ method: 'POST', url: '/api/v1/t/ops-co/auth/verify', headers: { 'x-agenda-request': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ phone: 'x'.repeat(100_000) }) });
    expect(big.statusCode).toBe(413);
    const xml = await ctx.app.inject({ method: 'POST', url: '/api/v1/t/ops-co/auth/verify', headers: { 'x-agenda-request': '1', 'content-type': 'application/xml' }, payload: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' });
    expect(xml.statusCode).toBe(415);
  });
  it('rate limit global devolve 429 com Retry-After', async () => {
    let last = 0; let retry: string | undefined;
    for (let i = 0; i < 320 && last !== 429; i++) {
      const r = await ctx.app.inject({ method: 'GET', url: '/health/live', remoteAddress: '10.9.9.9' });
      last = r.statusCode; retry = r.headers['retry-after'] as string | undefined;
    }
    expect(last).toBe(429);
    expect(Number(retry)).toBeGreaterThan(0);
  });
  it('slug malformado / path traversal → 404 genérico', async () => {
    for (const u of ['/api/v1/t/..%2f..%2fetc/', '/api/v1/t/A/', '/api/v1/t/x/', "/api/v1/t/a'or'1/"]) {
      expect((await call(ctx, 'GET', u)).statusCode).toBe(404);
    }
  });
});

describe('saúde e métricas', () => {
  it('ready consulta o banco; métricas exigem token', async () => {
    expect((await call(ctx, 'GET', '/health/ready')).json()).toEqual({ status: 'ok', db: 'ok' });
    expect((await call(ctx, 'GET', '/metrics')).statusCode).toBe(404);
    expect((await call(ctx, 'GET', '/metrics', { headers: { authorization: 'Bearer errado' } })).statusCode).toBe(404);
    const m = await call(ctx, 'GET', '/metrics', { headers: { authorization: `Bearer ${METRICS}` } });
    expect(m.statusCode).toBe(200);
    expect(m.body).toContain('agenda_http_requests_total');
  });
});

// Versões existentes, lidas da pasta (o teste continua válido quando entra uma migration nova).
const MIGRATIONS = fs.readdirSync(path.resolve(import.meta.dirname, '../migrations'))
  .filter((f) => f.endsWith('.up.sql')).map((f) => f.replace(/\.up\.sql$/, '')).sort();

describe('migrations', () => {
  it('status, rollback com proteção (exige confirmação com dados) e reaplicação', async () => {
    const { cookie } = await loginCustomer(ctx, 'ops-co');
    const slot = await freeSlot(ctx, 'ops-co', T.serviceId);
    expect((await call(ctx, 'POST', '/api/v1/t/ops-co/appointments', { cookie, body: { serviceId: T.serviceId, startsAt: slot.startsAt } })).statusCode).toBe(201);
    expect(await migrationStatus(OWNER_URL)).toEqual(MIGRATIONS.map((version) => ({ version, applied: true, changed: false })));
    await expect(migrateDown(OWNER_URL)).rejects.toThrow(/backup/);
    expect(await migrateUp(OWNER_URL)).toEqual([]); // idempotente
  });
  it('migration aplicada e depois editada é detectada (checksum)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
    const src = path.resolve(import.meta.dirname, '../migrations');
    for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dir, f));
    fs.appendFileSync(path.join(dir, '001_init.up.sql'), '\n-- editado\n');
    await expect(migrateUp(OWNER_URL, dir)).rejects.toThrow(/checksum/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('backup cifrado e restauração', () => {
  const env = () => ({ ...process.env, BACKUP_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'bk-')) });
  it('gera backup cifrado (sem dados em claro) e restaura num banco separado com as mesmas contagens', async () => {
    const e = env();
    const b = await runBackup(e, { keep: 2 });
    const bytes = fs.readFileSync(b.file);
    expect(bytes.subarray(0, 5).toString()).toBe('AGBK1');
    expect(bytes.includes(Buffer.from('ops-co'))).toBe(false); // nada legível
    const counts = (await owner((c) => c.query('SELECT (SELECT count(*) FROM tenants)::int AS t, (SELECT count(*) FROM appointments)::int AS a, (SELECT count(*) FROM audit_log)::int AS l'))).rows[0];
    const r = await runRestore(e, b.file);
    expect(r.database).toBe('agendamentos_restore');
    expect(r.counts).toMatchObject({ tenants: counts.t, appointments: counts.a, audit_log: counts.l, schema_migrations: MIGRATIONS.length });
  }, 120_000);
  it('backup adulterado ou chave errada → recusado antes de tocar no banco', async () => {
    const e = env();
    const b = await runBackup(e);
    const raw = fs.readFileSync(b.file); raw[raw.length - 40]! ^= 0xff; fs.writeFileSync(b.file, raw);
    await expect(runRestore(e, b.file)).rejects.toThrow(/SHA-256|adulterado/);
    fs.rmSync(`${b.file}.json`); // sem manifesto, quem barra é a autenticação AES-GCM
    await expect(runRestore(e, b.file)).rejects.toThrow(/adulterado|autenticação/);
    const b2 = await runBackup(e);
    await expect(runRestore({ ...e, BACKUP_KEY: Buffer.alloc(32, 7).toString('base64') }, b2.file)).rejects.toThrow(/adulterado|chave/);
  }, 120_000);
  it('restaurar sobre o banco principal exige confirmação explícita', async () => {
    const e = env();
    const b = await runBackup(e);
    await expect(runRestore(e, b.file, { targetUrl: OWNER_URL })).rejects.toThrow(/--yes/);
  }, 120_000);
  it('retenção mantém só os N mais recentes', async () => {
    const e = env();
    for (let i = 0; i < 3; i++) await runBackup(e, { keep: 2 });
    expect(fs.readdirSync(e.BACKUP_DIR!).filter((f) => f.endsWith('.agbk'))).toHaveLength(2);
  }, 120_000);
});

describe('limpeza periódica', () => {
  it('remove sessões vencidas, códigos antigos e contadores velhos', async () => {
    await owner(async (c) => {
      await c.query("UPDATE sessions SET expires_at = now() - interval '1 day'");
      await c.query("UPDATE otp_challenges SET created_at = now() - interval '3 days'");
      await c.query("INSERT INTO rate_events (kind, key_hash, created_at) VALUES ('otp_ip', 'x', now() - interval '3 days')");
    });
    await purgeStale(ctx.db);
    const r = await owner((c) => c.query("SELECT (SELECT count(*) FROM sessions)::int AS s, (SELECT count(*) FROM otp_challenges)::int AS o, (SELECT count(*) FROM rate_events WHERE key_hash = 'x')::int AS e"));
    expect(r.rows[0]).toEqual({ s: 0, o: 0, e: 0 });
  });
});
