// Isolamento total entre empresas (tenants): pela API, pelo banco (RLS) e pelos privilégios do usuário da aplicação.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { setup, teardown, seedTenant, call, loginCustomer, loginStaff, freeSlot, type Ctx, type Seeded } from './helpers.ts';
import { withTenant, withPlatform } from '../src/db/pool.ts';

let ctx: Ctx; let A: Seeded; let B: Seeded;
let ownerA: string; let custA: string; let apptA: string;
beforeAll(async () => {
  ctx = await setup();
  A = await seedTenant(ctx.cfg, 'empresa-a');
  B = await seedTenant(ctx.cfg, 'empresa-b');
  ownerA = (await loginStaff(ctx, 'empresa-a', A.ownerPhone)).cookie;
  custA = (await loginCustomer(ctx, 'empresa-a')).cookie;
  const slot = await freeSlot(ctx, 'empresa-a', A.serviceId, A.proA);
  apptA = (await call(ctx, 'POST', '/api/v1/t/empresa-a/appointments', { cookie: custA, body: { serviceId: A.serviceId, professionalId: A.proA, startsAt: slot.startsAt } })).json().id;
});
afterAll(async () => { await teardown(ctx); });

describe('pela API', () => {
  it('sessão de cliente da empresa A não vale na empresa B', async () => {
    const forged = custA.replace('ag_c_empresa-a', 'ag_c_empresa-b');
    expect((await call(ctx, 'GET', '/api/v1/t/empresa-b/me', { cookie: forged })).statusCode).toBe(401);
  });
  it('sessão do dono da empresa A não abre o painel da empresa B', async () => {
    const forged = ownerA.replace('ag_s_empresa-a', 'ag_s_empresa-b');
    expect((await call(ctx, 'GET', '/api/v1/t/empresa-b/admin/agenda?from=2026-12-15', { cookie: forged })).statusCode).toBe(401);
  });
  it('dono da empresa A não altera serviço/profissional/agendamento da B usando o id certo pela URL de A', async () => {
    const body = { name: 'Hackeado', durationMin: 10, priceCents: 1 };
    expect((await call(ctx, 'PUT', `/api/v1/t/empresa-a/admin/services/${B.serviceId}`, { cookie: ownerA, body })).statusCode).toBe(404);
    expect((await call(ctx, 'PUT', `/api/v1/t/empresa-a/admin/professionals/${B.proA}/hours`, { cookie: ownerA, body: { hours: [] } })).statusCode).toBe(404);
    const r = await call(ctx, 'PUT', `/api/v1/t/empresa-a/admin/professionals/${A.proA}`, { cookie: ownerA, body: { name: 'Ana', serviceIds: [B.serviceId] } });
    expect(r.statusCode).toBe(400); // FK composta recusa serviço de outra empresa
  });
  it('cliente da empresa A não agenda serviço da empresa B pela URL de A', async () => {
    const slot = await freeSlot(ctx, 'empresa-b', B.serviceId, B.proA);
    const r = await call(ctx, 'POST', '/api/v1/t/empresa-a/appointments', { cookie: custA, body: { serviceId: B.serviceId, professionalId: B.proA, startsAt: slot.startsAt } });
    expect([404, 409]).toContain(r.statusCode);
  });
  it('agenda da empresa B não mostra agendamentos da A', async () => {
    const ownerB = (await loginStaff(ctx, 'empresa-b', B.ownerPhone)).cookie;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const r = await call(ctx, 'GET', `/api/v1/t/empresa-b/admin/agenda?from=${day}&days=31`, { cookie: ownerB });
    expect(r.statusCode).toBe(200);
    expect(JSON.stringify(r.json())).not.toContain(apptA);
  });
});

describe('pelo banco (Row Level Security com o usuário da aplicação)', () => {
  it('no contexto da empresa B, nenhuma linha da A aparece — mesmo sem WHERE', async () => {
    const rows = await withTenant(ctx.db, B.tenantId, async (tx) => ({
      appts: (await tx.execute(sql`SELECT id FROM appointments`)).rows,
      services: (await tx.execute(sql`SELECT tenant_id FROM services`)).rows as { tenant_id: string }[],
      customers: (await tx.execute(sql`SELECT tenant_id FROM customers`)).rows as { tenant_id: string }[],
    }));
    expect(rows.appts.map((r) => (r as { id: string }).id)).not.toContain(apptA);
    expect(rows.services.every((s) => s.tenant_id === B.tenantId)).toBe(true);
    expect(rows.customers.every((s) => s.tenant_id === B.tenantId)).toBe(true);
  });
  it('sem empresa definida na transação → zero linhas (falha fechada)', async () => {
    const n = await withPlatform(ctx.db, async (tx) => (await tx.execute(sql`SELECT count(*)::int AS n FROM appointments`)).rows[0]);
    expect((n as { n: number }).n).toBe(0);
    const direct = await ctx.db.execute(sql`SELECT count(*)::int AS n FROM services`);
    expect((direct.rows[0] as { n: number }).n).toBe(0);
  });
  it('não consegue gravar linha de outra empresa (WITH CHECK)', async () => {
    await expect(withTenant(ctx.db, B.tenantId, (tx) => tx.execute(sql`INSERT INTO services (tenant_id, name, duration_min, price_cents)
        VALUES (${A.tenantId}, 'Intruso', 10, 0)`))).rejects.toThrow();
    await expect(withTenant(ctx.db, B.tenantId, (tx) => tx.execute(sql`UPDATE tenants SET name = 'x' WHERE id = ${A.tenantId} RETURNING id`)))
      .resolves.toMatchObject({ rows: [] });
  });
  it('privilégio mínimo: o usuário da aplicação não altera cota de envio, países, status nem a trilha de auditoria', async () => {
    for (const q of [
      sql`UPDATE tenants SET otp_daily_budget = 999999 WHERE id = ${B.tenantId}`,
      sql`UPDATE tenants SET allowed_countries = ARRAY['1'] WHERE id = ${B.tenantId}`,
      sql`UPDATE tenants SET status = 'active' WHERE id = ${B.tenantId}`,
      sql`UPDATE audit_log SET outcome = 'success'`,
      sql`DELETE FROM audit_log`,
      sql`DELETE FROM customers`,
      sql`DROP TABLE appointments`,
      sql`CREATE TABLE x (id int)`,
    ]) {
      // O Drizzle embrulha o erro do PostgreSQL ("Failed query: ..."); o motivo real fica em .cause.
      const err = await withTenant(ctx.db, B.tenantId, (tx) => tx.execute(q)).then(() => null, (e: Error & { cause?: Error & { code?: string } }) => e);
      expect(err, 'a operação deveria ter sido recusada').not.toBeNull();
      expect(['42501'], (err!.cause ?? err)!.message).toContain((err!.cause ?? err as { code?: string }).code); // 42501 = insufficient_privilege
    }
  });
});
