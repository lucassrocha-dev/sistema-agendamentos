// Painel: papéis (dono x funcionário), validação, logo, equipe, auditoria encadeada.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setup, teardown, seedTenant, call, loginStaff, randomPhone, owner, type Ctx, type Seeded } from './helpers.ts';
import { verifyAudit } from '../src/security.ts';

let ctx: Ctx; let T: Seeded; let ownerCookie: string; let staffCookie: string; let staffId: string;
const url = (p: string) => `/api/v1/t/painel-co/admin${p}`;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

beforeAll(async () => {
  ctx = await setup();
  T = await seedTenant(ctx.cfg, 'painel-co');
  ownerCookie = (await loginStaff(ctx, 'painel-co', T.ownerPhone)).cookie;
  const phone = randomPhone();
  staffId = (await call(ctx, 'POST', url('/staff'), { cookie: ownerCookie, body: { name: 'Funcionária', phone, role: 'staff' } })).json().id;
  staffCookie = (await loginStaff(ctx, 'painel-co', phone)).cookie;
});
afterAll(async () => { await teardown(ctx); });

describe('papéis', () => {
  it('funcionário vê a agenda mas não mexe em catálogo, configurações, equipe nem auditoria', async () => {
    expect((await call(ctx, 'GET', url('/agenda?from=2026-12-15'), { cookie: staffCookie })).statusCode).toBe(200);
    for (const [m, p, body] of [
      ['GET', '/catalog'], ['GET', '/settings'], ['GET', '/staff'], ['GET', '/audit'],
      ['POST', '/services', { name: 'x', durationMin: 10, priceCents: 0 }],
      ['POST', '/staff', { name: 'x', phone: randomPhone(), role: 'owner' }],
    ] as const) {
      const r = await call(ctx, m, url(p), { cookie: staffCookie, ...(body ? { body } : {}) });
      expect(r.statusCode, `${m} ${p}`).toBe(403);
    }
  });
  it('sem sessão → 401 em todas as rotas do painel', async () => {
    for (const p of ['/me', '/agenda?from=2026-12-15', '/catalog', '/settings', '/staff', '/audit']) {
      expect((await call(ctx, 'GET', url(p))).statusCode).toBe(401);
    }
  });
});

describe('catálogo e validação', () => {
  it('cria serviço e profissional com expediente; recusa turnos sobrepostos e campos estranhos', async () => {
    const s = await call(ctx, 'POST', url('/services'), { cookie: ownerCookie, body: { name: 'Hidratação', description: 'Tratamento', durationMin: 45, priceCents: 7000 } });
    expect(s.statusCode).toBe(201);
    const p = await call(ctx, 'POST', url('/professionals'), { cookie: ownerCookie, body: { name: 'Carla', serviceIds: [s.json().id] } });
    expect(p.statusCode).toBe(201);
    const ok = await call(ctx, 'PUT', url(`/professionals/${p.json().id}/hours`), { cookie: ownerCookie, body: { hours: [{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 1, start: '13:00', end: '18:00' }] } });
    expect(ok.statusCode).toBe(200);
    const overlap = await call(ctx, 'PUT', url(`/professionals/${p.json().id}/hours`), { cookie: ownerCookie, body: { hours: [{ weekday: 1, start: '09:00', end: '12:00' }, { weekday: 1, start: '11:00', end: '13:00' }] } });
    expect(overlap.statusCode).toBe(400);
    const inverted = await call(ctx, 'PUT', url(`/professionals/${p.json().id}/hours`), { cookie: ownerCookie, body: { hours: [{ weekday: 1, start: '18:00', end: '09:00' }] } });
    expect(inverted.statusCode).toBe(400);
    const mass = await call(ctx, 'POST', url('/services'), { cookie: ownerCookie, body: { name: 'x', durationMin: 10, priceCents: 0, tenantId: T.tenantId } });
    expect(mass.statusCode).toBe(400); // mass assignment: campo extra é recusado
    const neg = await call(ctx, 'POST', url('/services'), { cookie: ownerCookie, body: { name: 'x', durationMin: 10, priceCents: -5 } });
    expect(neg.statusCode).toBe(400);
  });
  it('configurações: cor inválida, fuso inexistente e HTML no nome são recusados', async () => {
    const cur = (await call(ctx, 'GET', url('/settings'), { cookie: ownerCookie })).json();
    const base = { name: cur.name, tagline: '', address: '', contactPhone: '', timezone: 'America/Sao_Paulo', theme: { primary: '#123456' },
      slotStepMin: 15, minNoticeMin: 0, maxDaysAhead: 30, cancelNoticeMin: 60, maxActiveBookings: 3 };
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: base })).statusCode).toBe(200);
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, theme: { primary: 'red;background:url(x)' } } })).statusCode).toBe(400);
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, timezone: 'Marte/Olympus' } })).statusCode).toBe(400);
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, name: '<img src=x onerror=alert(1)>' } })).statusCode).toBe(400);
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, otpDailyBudget: 99999 } })).statusCode).toBe(400);
    // Estilo de letra "Delicada" é aceito; nome de fonte fora da lista (ex.: tentativa de injetar CSS) não.
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, theme: { primary: '#9c4f72', font: 'delicate' } } })).statusCode).toBe(200);
    expect((await call(ctx, 'PUT', url('/settings'), { cookie: ownerCookie, body: { ...base, theme: { font: "x'; } body{display:none" } } })).statusCode).toBe(400);
  });
});

describe('logo', () => {
  it('aceita PNG real; recusa SVG, tipo mentiroso e arquivo grande', async () => {
    expect((await call(ctx, 'PUT', url('/logo'), { cookie: ownerCookie, raw: PNG, contentType: 'image/png' })).statusCode).toBe(200);
    const pub = (await call(ctx, 'GET', '/api/v1/t/painel-co/')).json();
    expect(pub.logoUrl).toMatch(/\/logo\?v=\d+$/);
    const img = await call(ctx, 'GET', pub.logoUrl);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect((await call(ctx, 'PUT', url('/logo'), { cookie: ownerCookie, raw: Buffer.from('<svg onload=alert(1)>'), contentType: 'image/svg+xml' })).statusCode).toBe(415);
    expect((await call(ctx, 'PUT', url('/logo'), { cookie: ownerCookie, raw: PNG, contentType: 'image/jpeg' })).statusCode).toBe(415);
    expect((await call(ctx, 'PUT', url('/logo'), { cookie: ownerCookie, raw: Buffer.concat([PNG, Buffer.alloc(300 * 1024)]), contentType: 'image/png' })).statusCode).toBe(413);
  });
});

describe('equipe', () => {
  it('dono não pode desativar a si mesmo; desativar funcionário derruba a sessão dele na hora', async () => {
    const me = (await call(ctx, 'GET', url('/me'), { cookie: ownerCookie })).json();
    expect((await call(ctx, 'POST', url(`/staff/${me.id}/disable`), { cookie: ownerCookie })).statusCode).toBe(400);
    expect((await call(ctx, 'POST', url(`/staff/${staffId}/disable`), { cookie: ownerCookie })).statusCode).toBe(200);
    expect((await call(ctx, 'GET', url('/agenda?from=2026-12-15'), { cookie: staffCookie })).statusCode).toBe(401);
  });
  it('número duplicado na equipe → 409', async () => {
    const phone = randomPhone();
    expect((await call(ctx, 'POST', url('/staff'), { cookie: ownerCookie, body: { name: 'A', phone, role: 'staff' } })).statusCode).toBe(201);
    expect((await call(ctx, 'POST', url('/staff'), { cookie: ownerCookie, body: { name: 'B', phone, role: 'staff' } })).statusCode).toBe(409);
  });
});

describe('auditoria à prova de adulteração', () => {
  it('registra eventos sem dados sensíveis e a cadeia confere', async () => {
    const r = await call(ctx, 'GET', url('/audit'), { cookie: ownerCookie });
    expect(r.statusCode).toBe(200);
    expect(r.json().integrity.ok).toBe(true);
    const actions = r.json().events.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.mfa_enroll', 'auth.phone_ok', 'staff.invite', 'service.create', 'settings.logo']));
    const all = await owner((c) => c.query('SELECT * FROM audit_log'));
    const text = JSON.stringify(all.rows);
    expect(text).not.toMatch(/\+55\d{11}/); // telefone só mascarado
    expect(text).not.toMatch(/devCode|"code":"\d{6}"/);
  });
  it('alterar uma linha ou apagar as últimas é detectado', async () => {
    const before = await verifyAudit(ctx.db, ctx.cfg.auditKey, T.tenantId, ctx.app.auditAnchor);
    expect(before.ok).toBe(true);
    await owner((c) => c.query("UPDATE audit_log SET outcome = 'success' WHERE seq = (SELECT min(seq) FROM audit_log WHERE tenant_id = $1)", [T.tenantId]));
    expect((await verifyAudit(ctx.db, ctx.cfg.auditKey, T.tenantId, ctx.app.auditAnchor)).ok).toBe(false);
    await owner((c) => c.query("UPDATE audit_log SET outcome = 'info' WHERE seq = (SELECT min(seq) FROM audit_log WHERE tenant_id = $1)", [T.tenantId]));
    expect((await verifyAudit(ctx.db, ctx.cfg.auditKey, T.tenantId, ctx.app.auditAnchor)).ok).toBe(true);
    await owner((c) => c.query('DELETE FROM audit_log WHERE seq = (SELECT max(seq) FROM audit_log WHERE tenant_id = $1)', [T.tenantId]));
    expect(await verifyAudit(ctx.db, ctx.cfg.auditKey, T.tenantId, ctx.app.auditAnchor)).toMatchObject({ ok: false, reason: 'truncated_or_rolled_back' });
  });
});
