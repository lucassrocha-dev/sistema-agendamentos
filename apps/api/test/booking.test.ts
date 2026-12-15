// Agendamento: horários livres, conflito impedido pelo banco, corrida, limites, cancelar, remarcar, IDOR, LGPD.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, seedTenant, call, loginCustomer, freeSlot, owner, ageChallenges, type Ctx, type Seeded } from './helpers.ts';

let ctx: Ctx; let T: Seeded;
beforeAll(async () => { ctx = await setup(); T = await seedTenant(ctx.cfg, 'book-co', { maxActive: 3, cancelNotice: 60 }); });
afterAll(async () => { await teardown(ctx); });
const url = (p: string) => `/api/v1/t/book-co${p}`;

describe('vitrine e horários', () => {
  it('lista serviços/profissionais ativos e horários livres', async () => {
    const r = await call(ctx, 'GET', url('/'));
    expect(r.statusCode).toBe(200);
    expect(r.json().services.map((s: { name: string }) => s.name)).toEqual(['Corte', 'Barba']);
    const slot = await freeSlot(ctx, 'book-co', T.serviceId);
    expect(slot.professionalIds.sort()).toEqual([T.proA, T.proB].sort());
  });
  it('parâmetros inválidos → 400 (sem vazar detalhes)', async () => {
    for (const q of ['serviceId=abc&from=2026-12-15', `serviceId=${T.serviceId}&from=2026-13-45`, `serviceId=${T.serviceId}&from=2026-12-15&days=99`, `serviceId=${T.serviceId}&from=2026-12-15&x=1`]) {
      const r = await call(ctx, 'GET', url(`/availability?${q}`));
      expect(r.statusCode).toBe(400);
      expect(r.body).not.toMatch(/stack|select|postgres/i);
    }
  });
  it('serviço inativo some da vitrine e não aceita agendamento', async () => {
    await owner((c) => c.query('UPDATE services SET active = false WHERE id = $1', [T.service2Id]));
    expect((await call(ctx, 'GET', url('/'))).json().services).toHaveLength(1);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(Date.now() + 86_400_000));
    expect((await call(ctx, 'GET', url(`/availability?serviceId=${T.service2Id}&from=${day}`))).statusCode).toBe(404);
    await owner((c) => c.query('UPDATE services SET active = true WHERE id = $1', [T.service2Id]));
  });
});

describe('agendar', () => {
  it('fluxo completo: agenda, aparece em "meus horários" e o horário some da disponibilidade', async () => {
    const { cookie } = await loginCustomer(ctx, 'book-co');
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proA);
    const r = await call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, professionalId: T.proA, startsAt: slot.startsAt } });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ serviceName: 'Corte', professionalName: 'Ana', status: 'booked', priceCents: 5000 });
    const me = await call(ctx, 'GET', url('/me'), { cookie });
    expect(me.json().upcoming).toHaveLength(1);
    const again = await freeSlot(ctx, 'book-co', T.serviceId, T.proA);
    expect(again.startsAt).not.toBe(slot.startsAt);
  });

  it('precisa de nome + consentimento antes de agendar', async () => {
    const { cookie } = await loginCustomer(ctx, 'book-co', undefined, null);
    const slot = await freeSlot(ctx, 'book-co', T.serviceId);
    const r = await call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, startsAt: slot.startsAt } });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('profile_required');
    expect((await call(ctx, 'PUT', url('/me'), { cookie, body: { name: 'Sem consentimento', consent: false } })).statusCode).toBe(400);
    expect((await call(ctx, 'PUT', url('/me'), { cookie, body: { name: '<script>alert(1)</script>', consent: true } })).statusCode).toBe(400);
  });

  it('horário fora do expediente, inexistente ou com minutos quebrados → recusado', async () => {
    const { cookie } = await loginCustomer(ctx, 'book-co');
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proA);
    const odd = new Date(new Date(slot.startsAt).getTime() + 7 * 60_000).toISOString();
    const night = new Date(new Date(slot.startsAt).getTime() + 14 * 3_600_000).toISOString();
    for (const startsAt of [odd, night, '2020-01-01T12:00:00.000Z']) {
      const r = await call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, professionalId: T.proA, startsAt } });
      expect(r.statusCode).toBe(409);
    }
  });

  it('CORRIDA: 8 clientes pedem o mesmo horário do mesmo profissional ao mesmo tempo → só 1 consegue', async () => {
    const customers = await Promise.all(Array.from({ length: 8 }, () => loginCustomer(ctx, 'book-co')));
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proB, 2);
    const results = await Promise.all(customers.map(({ cookie }) =>
      call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, professionalId: T.proB, startsAt: slot.startsAt } })));
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    const n = await owner((c) => c.query("SELECT count(*)::int AS n FROM appointments WHERE professional_id = $1 AND starts_at = $2 AND status = 'booked'", [T.proB, slot.startsAt]));
    expect(n.rows[0].n).toBe(1);
  });

  it('o BANCO impede sobreposição mesmo sem passar pela API (constraint de exclusão)', async () => {
    await expect(owner(async (c) => {
      const cust = (await c.query('SELECT id FROM customers WHERE tenant_id = $1 LIMIT 1', [T.tenantId])).rows[0].id;
      const base = new Date(Date.now() + 10 * 86_400_000); base.setUTCHours(15, 0, 0, 0);
      const ins = (s: Date, e: Date) => c.query(`INSERT INTO appointments (tenant_id, customer_id, professional_id, service_id, starts_at, ends_at, service_name, professional_name, price_cents)
          VALUES ($1,$2,$3,$4,$5,$6,'x','y',0)`, [T.tenantId, cust, T.proA, T.serviceId, s, e]);
      await ins(base, new Date(base.getTime() + 3_600_000));
      await ins(new Date(base.getTime() + 1_800_000), new Date(base.getTime() + 5_400_000));
    })).rejects.toThrow(/appointments_no_overlap/);
  });

  it('"sem preferência" escolhe um profissional livre', async () => {
    const a = await loginCustomer(ctx, 'book-co');
    const b = await loginCustomer(ctx, 'book-co');
    const slot = await freeSlot(ctx, 'book-co', T.service2Id, undefined, 3);
    const r1 = await call(ctx, 'POST', url('/appointments'), { cookie: a.cookie, body: { serviceId: T.service2Id, professionalId: null, startsAt: slot.startsAt } });
    const r2 = await call(ctx, 'POST', url('/appointments'), { cookie: b.cookie, body: { serviceId: T.service2Id, startsAt: slot.startsAt } });
    expect([r1.statusCode, r2.statusCode]).toEqual([201, 201]);
    expect(r1.json().professionalId).not.toBe(r2.json().professionalId);
  });

  it('limite de agendamentos ativos por cliente (anti-açambarcamento), inclusive em paralelo', async () => {
    const { cookie } = await loginCustomer(ctx, 'book-co');
    const slots = await Promise.all([0, 1, 2, 3, 4].map((i) => freeSlot(ctx, 'book-co', T.service2Id, T.proA, 4, i * 3)));
    const rs = await Promise.all(slots.map((s) => call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.service2Id, professionalId: T.proA, startsAt: s.startsAt } })));
    expect(rs.filter((r) => r.statusCode === 201)).toHaveLength(3);
    expect(rs.filter((r) => r.statusCode === 409 && r.json().error === 'too_many_bookings')).toHaveLength(2);
  });

  it('folga da empresa (feriado) remove os horários', async () => {
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, undefined, 6);
    await owner((c) => c.query("INSERT INTO time_off (tenant_id, professional_id, starts_at, ends_at, reason) VALUES ($1, NULL, $2::timestamptz - interval '1 hour', $2::timestamptz + interval '1 day', 'Feriado')", [T.tenantId, slot.startsAt]));
    const after = await freeSlot(ctx, 'book-co', T.serviceId, undefined, 7).catch(() => null);
    const sameDay = await call(ctx, 'GET', url(`/availability?serviceId=${T.serviceId}&from=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(slot.startsAt))}&days=1`));
    const remaining = Object.values(sameDay.json().days)[0] as { startsAt: string }[];
    expect(remaining.every((s) => s.startsAt < slot.startsAt)).toBe(true);
    expect(after).not.toBeNull();
  });
});

describe('cancelar e remarcar', () => {
  it('cliente cancela o próprio agendamento; outro cliente não consegue (IDOR → 404)', async () => {
    const a = await loginCustomer(ctx, 'book-co');
    const b = await loginCustomer(ctx, 'book-co');
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proA, 8);
    const appt = (await call(ctx, 'POST', url('/appointments'), { cookie: a.cookie, body: { serviceId: T.serviceId, professionalId: T.proA, startsAt: slot.startsAt } })).json();
    expect((await call(ctx, 'POST', url(`/appointments/${appt.id}/cancel`), { cookie: b.cookie })).statusCode).toBe(404);
    expect((await call(ctx, 'POST', url(`/appointments/${appt.id}/reschedule`), { cookie: b.cookie, body: { startsAt: slot.startsAt } })).statusCode).toBe(404);
    expect((await call(ctx, 'POST', url(`/appointments/${appt.id}/cancel`), { cookie: a.cookie })).statusCode).toBe(200);
    expect((await call(ctx, 'POST', url(`/appointments/${appt.id}/cancel`), { cookie: a.cookie })).statusCode).toBe(409);
    // horário volta a ficar livre
    const back = await call(ctx, 'GET', url(`/availability?serviceId=${T.serviceId}&professionalId=${T.proA}&from=${new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(slot.startsAt))}&days=1`));
    expect(JSON.stringify(back.json())).toContain(slot.startsAt);
  });

  it('em cima da hora (menos que a antecedência de cancelamento) → recusado', async () => {
    const { cookie } = await loginCustomer(ctx, 'book-co');
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proA, 9);
    const appt = (await call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, professionalId: T.proA, startsAt: slot.startsAt } })).json();
    await owner((c) => c.query("UPDATE appointments SET starts_at = now() + interval '30 minutes', ends_at = now() + interval '90 minutes' WHERE id = $1", [appt.id]));
    const r = await call(ctx, 'POST', url(`/appointments/${appt.id}/cancel`), { cookie });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('too_late');
  });

  it('remarcar é atômico: se o novo horário estiver ocupado, o antigo continua valendo', async () => {
    const a = await loginCustomer(ctx, 'book-co');
    const b = await loginCustomer(ctx, 'book-co');
    const s1 = await freeSlot(ctx, 'book-co', T.serviceId, T.proB, 10, 0);
    const s2 = await freeSlot(ctx, 'book-co', T.serviceId, T.proB, 10, 8);
    const mine = (await call(ctx, 'POST', url('/appointments'), { cookie: a.cookie, body: { serviceId: T.serviceId, professionalId: T.proB, startsAt: s1.startsAt } })).json();
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: b.cookie, body: { serviceId: T.serviceId, professionalId: T.proB, startsAt: s2.startsAt } })).statusCode).toBe(201);
    const fail = await call(ctx, 'POST', url(`/appointments/${mine.id}/reschedule`), { cookie: a.cookie, body: { startsAt: s2.startsAt } });
    expect(fail.statusCode).toBe(409);
    const st = await owner((c) => c.query('SELECT status FROM appointments WHERE id = $1', [mine.id]));
    expect(st.rows[0].status).toBe('booked');
    // remarcar para um horário livre funciona e libera o antigo
    const s3 = await freeSlot(ctx, 'book-co', T.serviceId, T.proB, 11);
    const ok = await call(ctx, 'POST', url(`/appointments/${mine.id}/reschedule`), { cookie: a.cookie, body: { startsAt: s3.startsAt } });
    expect(ok.statusCode).toBe(200);
    const old = await owner((c) => c.query('SELECT status, rescheduled_to FROM appointments WHERE id = $1', [mine.id]));
    expect(old.rows[0]).toMatchObject({ status: 'cancelled', rescheduled_to: ok.json().id });
  });
});

describe('LGPD', () => {
  it('exportar meus dados e apagar a conta (nome/telefone apagados, futuros cancelados, sessão encerrada)', async () => {
    const { cookie, phone } = await loginCustomer(ctx, 'book-co', undefined, 'Maria Apagável');
    const slot = await freeSlot(ctx, 'book-co', T.serviceId, T.proA, 12);
    const appt = (await call(ctx, 'POST', url('/appointments'), { cookie, body: { serviceId: T.serviceId, professionalId: T.proA, startsAt: slot.startsAt } })).json();
    const exp = await call(ctx, 'GET', url('/me/export'), { cookie });
    expect(exp.statusCode).toBe(200);
    expect(exp.json().cliente).toMatchObject({ nome: 'Maria Apagável', telefone: phone });
    expect(exp.json().agendamentos).toHaveLength(1);
    expect((await call(ctx, 'DELETE', url('/me'), { cookie })).statusCode).toBe(204);
    expect((await call(ctx, 'GET', url('/me'), { cookie })).statusCode).toBe(401);
    const row = await owner((c) => c.query('SELECT c.name, c.phone_enc, c.status, a.status AS ast FROM customers c JOIN appointments a ON a.customer_id = c.id WHERE a.id = $1', [appt.id]));
    expect(row.rows[0]).toMatchObject({ name: null, phone_enc: null, status: 'deleted', ast: 'cancelled' });
    // o mesmo número pode voltar como cliente novo, sem histórico antigo
    await ageChallenges();
    const again = await loginCustomer(ctx, 'book-co', phone, null);
    expect((await call(ctx, 'GET', url('/me'), { cookie: again.cookie })).json()).toMatchObject({ name: null, upcoming: [] });
  });
  it('telefone fica cifrado no banco (nunca em claro)', async () => {
    const { phone } = await loginCustomer(ctx, 'book-co');
    const dump = await owner((c) => c.query('SELECT * FROM customers'));
    expect(JSON.stringify(dump.rows)).not.toContain(phone.slice(3));
  });
});
