// Painel v2: agendamento manual pela equipe, banner da empresa e texto de apresentação.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, seedTenant, call, loginStaff, loginCustomer, freeSlot, randomPhone, type Ctx, type Seeded } from './helpers.ts';

let ctx: Ctx; let T: Seeded; let O: Seeded; let ownerCookie: string; let staffCookie: string;
const url = (p: string) => `/api/v1/t/v2-co/admin${p}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
const today = () => new Date().toISOString().slice(0, 10);
const firstSlot = (days: Record<string, { startsAt: string }[]>) => Object.values(days).flat()[0]?.startsAt;

beforeAll(async () => {
  ctx = await setup();
  T = await seedTenant(ctx.cfg, 'v2-co', { minNotice: 120 });
  O = await seedTenant(ctx.cfg, 'v2-outra');
  ownerCookie = (await loginStaff(ctx, 'v2-co', T.ownerPhone)).cookie;
  const phone = randomPhone();
  expect((await call(ctx, 'POST', url('/staff'), { cookie: ownerCookie, body: { name: 'Funcionária', phone, role: 'staff' } })).statusCode).toBe(201);
  staffCookie = (await loginStaff(ctx, 'v2-co', phone)).cookie;
});
afterAll(async () => { await teardown(ctx); });

describe('agendamento manual pela equipe', () => {
  it('dono marca um horário para um cliente novo: aparece na agenda, o horário fica ocupado e o cliente vê ao entrar', async () => {
    const slot = await freeSlot(ctx, 'v2-co', T.serviceId);
    const phone = randomPhone();
    const r = await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie, body: { serviceId: T.serviceId, startsAt: slot.startsAt, customerName: 'Maria Balcão', customerPhone: phone } });
    expect(r.statusCode).toBe(201);
    const ag = (await call(ctx, 'GET', url(`/agenda?from=${slot.startsAt.slice(0, 10)}&days=2`), { cookie: ownerCookie })).json();
    const a = ag.appointments.find((x: { id: string }) => x.id === r.json().id);
    expect(a).toMatchObject({ customerName: 'Maria Balcão', status: 'booked', bookedBy: 'staff' });
    const again = await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie,
      body: { serviceId: T.serviceId, professionalId: r.json().professionalId, startsAt: slot.startsAt, customerName: 'Outra', customerPhone: randomPhone() } });
    expect(again.statusCode).toBe(409);
    const { cookie } = await loginCustomer(ctx, 'v2-co', phone, null);
    const mine = await call(ctx, 'GET', '/api/v1/t/v2-co/me', { cookie });
    expect(mine.body).toContain(r.json().id);
  });

  it('funcionário também marca; a equipe ignora a antecedência mínima (balcão), mas nunca no passado', async () => {
    const pub = (await call(ctx, 'GET', `/api/v1/t/v2-co/availability?serviceId=${T.serviceId}&from=${today()}&days=2`)).json();
    const adm = await call(ctx, 'GET', url(`/availability?serviceId=${T.serviceId}&from=${today()}&days=2`), { cookie: staffCookie });
    expect(adm.statusCode).toBe(200);
    const staffFirst = firstSlot(adm.json().days)!;
    const publicFirst = firstSlot(pub.days);
    if (publicFirst) expect(new Date(staffFirst).getTime()).toBeLessThanOrEqual(new Date(publicFirst).getTime());
    expect(new Date(staffFirst).getTime()).toBeGreaterThan(Date.now());
    const r = await call(ctx, 'POST', url('/appointments'), { cookie: staffCookie, body: { serviceId: T.serviceId, startsAt: staffFirst, customerName: 'João Balcão', customerPhone: randomPhone() } });
    expect(r.statusCode).toBe(201);
    const past = new Date(Date.now() - 3600_000); past.setUTCMinutes(0, 0, 0);
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: staffCookie,
      body: { serviceId: T.serviceId, startsAt: past.toISOString(), customerName: 'X', customerPhone: randomPhone() } })).statusCode).toBe(409);
  });

  it('não troca o nome que o próprio cliente escolheu', async () => {
    const phone = randomPhone();
    await loginCustomer(ctx, 'v2-co', phone, 'Nome Do Cliente');
    const slot = await freeSlot(ctx, 'v2-co', T.service2Id);
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie,
      body: { serviceId: T.service2Id, startsAt: slot.startsAt, customerName: 'Apelido do balcão', customerPhone: phone } })).statusCode).toBe(201);
    const ag = (await call(ctx, 'GET', url(`/agenda?from=${slot.startsAt.slice(0, 10)}&days=2`), { cookie: ownerCookie })).json();
    const names = ag.appointments.map((a: { customerName: string }) => a.customerName);
    expect(names).toContain('Nome Do Cliente');
    expect(names).not.toContain('Apelido do balcão');
  });

  it('validação: telefone inválido, nome com HTML, campo estranho, serviço de outra empresa, sem sessão', async () => {
    const slot = await freeSlot(ctx, 'v2-co', T.serviceId);
    const base = { serviceId: T.serviceId, startsAt: slot.startsAt, customerName: 'Ana', customerPhone: randomPhone() };
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie, body: { ...base, customerPhone: '123' } })).statusCode).toBe(400);
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie, body: { ...base, customerName: '<b>x</b>' } })).statusCode).toBe(400);
    expect((await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie, body: { ...base, extra: 1 } })).statusCode).toBe(400);
    expect([404, 409]).toContain((await call(ctx, 'POST', url('/appointments'), { cookie: ownerCookie, body: { ...base, serviceId: O.serviceId } })).statusCode);
    expect((await call(ctx, 'POST', url('/appointments'), { body: base })).statusCode).toBe(401);
  });
});

describe('banner da empresa', () => {
  it('dono troca e remove; aparece na vitrine; arquivo servido com CSP de sandbox', async () => {
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: ownerCookie, raw: JPEG, contentType: 'image/jpeg' })).statusCode).toBe(200);
    const pub = (await call(ctx, 'GET', '/api/v1/t/v2-co/')).json();
    expect(pub.bannerUrl).toMatch(/\/banner\?v=\d+$/);
    const img = await call(ctx, 'GET', pub.bannerUrl);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(String(img.headers['content-security-policy'])).toContain('sandbox');
    expect((await call(ctx, 'DELETE', url('/banner'), { cookie: ownerCookie })).statusCode).toBe(204);
    expect((await call(ctx, 'GET', '/api/v1/t/v2-co/')).json().bannerUrl).toBeNull();
  });
  it('aceita até 1,5 MB; recusa SVG, tipo mentiroso e arquivo maior', async () => {
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: ownerCookie, raw: Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]), contentType: 'image/png' })).statusCode).toBe(200);
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: ownerCookie, raw: Buffer.from('<svg onload=alert(1)>'), contentType: 'image/svg+xml' })).statusCode).toBe(415);
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: ownerCookie, raw: PNG, contentType: 'image/jpeg' })).statusCode).toBe(415);
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: ownerCookie, raw: Buffer.concat([PNG, Buffer.alloc(1600 * 1024)]), contentType: 'image/png' })).statusCode).toBe(413);
  });
  it('funcionário não troca o banner; banner de uma empresa não aparece na outra', async () => {
    expect((await call(ctx, 'PUT', url('/banner'), { cookie: staffCookie, raw: PNG, contentType: 'image/png' })).statusCode).toBe(403);
    expect((await call(ctx, 'GET', '/api/v1/t/v2-outra/')).json().bannerUrl).toBeNull();
    expect((await call(ctx, 'GET', '/api/v1/t/v2-outra/banner')).statusCode).toBe(404);
  });
});

describe('texto de apresentação (página inicial da empresa)', () => {
  const put = async (about: string) => {
    const s = (await call(ctx, 'GET', url('/settings'), { cookie: ownerCookie })).json();
    const body = { name: s.name, tagline: s.tagline, address: s.address, contactPhone: s.contactPhone, timezone: s.timezone, theme: s.theme,
      slotStepMin: s.slotStepMin, minNoticeMin: s.minNoticeMin, maxDaysAhead: s.maxDaysAhead, cancelNoticeMin: s.cancelNoticeMin,
      maxActiveBookings: s.maxActiveBookings, about };
    return call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body });
  };
  it('aceita parágrafos e aparece na vitrine', async () => {
    expect((await put('Somos um estúdio aconchegante.\n\nAtendemos com hora marcada.')).statusCode).toBe(200);
    expect((await call(ctx, 'GET', '/api/v1/t/v2-co/')).json().about).toBe('Somos um estúdio aconchegante.\n\nAtendemos com hora marcada.');
  });
  it('recusa HTML, \\r e texto enorme', async () => {
    expect((await put('<script>alert(1)</script>')).statusCode).toBe(400);
    expect((await put('linha\rATTACH:x')).statusCode).toBe(400);
    expect((await put('a'.repeat(1201))).statusCode).toBe(400);
  });
});
