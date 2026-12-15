// Revisão adversarial: cada teste reproduz uma falha apontada pela revisão independente.
// Escritos ANTES da correção (falharam) e mantidos como teste de regressão.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.ts';
import { requestCode as requestCodeRaw, ipLimitKey, type RequestCodeInput } from '../src/otp.ts';
import { OWNER_URL, powFor, setup, teardown, seedTenant, call, requestCode, randomPhone, randomIp, loginStaff, loginCustomer, freeSlot, owner, cookieFrom,
  type Ctx, type Seeded } from './helpers.ts';

let ctx: Ctx; let T: Seeded;
beforeAll(async () => { ctx = await setup(); T = await seedTenant(ctx.cfg, 'rev-co'); });
afterAll(async () => { await teardown(ctx); });
const url = (p: string) => `/api/v1/t/rev-co${p}`;
const otpRequest = (c: Ctx, input: RequestCodeInput) => requestCodeRaw(c.db, c.cfg, c.wa, input);
const clearRate = () => owner((c) => c.query('DELETE FROM rate_events'));
// Simula a passagem de 2 minutos (fim da espera de reenvio) sem apagar os contadores.
const ageCodes = () => owner(async (c) => {
  await c.query("UPDATE otp_challenges SET created_at = created_at - interval '2 minutes'");
  await c.query("UPDATE rate_events SET created_at = created_at - interval '2 minutes' WHERE kind IN ('otp_phone', 'otp_cool')");
});

describe('R1 (S2) limites por IP não podem ser driblados trocando o endereço IPv6 dentro do mesmo /64', () => {
  // A rota já limita 5/min por bloco (plugin); o que falhava era o limite de NEGÓCIO por hora/dia (otp.ts),
  // que contava cada endereço IPv6 separado. Testado direto na camada de negócio.
  it('11 pedidos do mesmo /64 com números diferentes → o limite por IP (10/h) vale', async () => {
    await clearRate();
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      statuses.push(await otpRequest(ctx, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: randomPhone(), purpose: 'customer', ip: `2001:db8:1:2::${i.toString(16)}` })
        .then(() => 202, (e: { statusCode?: number }) => e.statusCode ?? 500));
    }
    expect(statuses.filter((s) => s === 202).length).toBe(10);
    expect(statuses.at(-1)).toBe(429);
  });
  it('IPv4 continua por endereço (vizinhos diferentes não se bloqueiam)', async () => {
    await clearRate();
    for (let i = 1; i <= 11; i++) {
      await otpRequest(ctx, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: randomPhone(), purpose: 'customer', ip: `10.9.9.${i}` });
    }
  });
});

describe('R2 (S3) pedido recusado pela espera de 60 s não gasta a cota do número', () => {
  it('insistir durante a espera não bloqueia a pessoa por 1 hora', async () => {
    await clearRate();
    const phone = randomPhone();
    expect((await requestCode(ctx, 'rev-co', phone)).statusCode).toBe(202);
    for (let i = 0; i < 6; i++) expect((await requestCode(ctx, 'rev-co', phone)).statusCode).toBe(429);
    await ageCodes();
    expect((await requestCode(ctx, 'rev-co', phone)).statusCode).toBe(202);
  });
});

describe('R3 (S4) teto global diário não estoura com pedidos simultâneos', () => {
  it('15 pedidos em paralelo (IPs e números diferentes) com teto 5 → no máximo 5 envios', async () => {
    await clearRate();
    const before = ctx.cfg.otp.globalDaily;
    ctx.cfg.otp.globalDaily = 5;
    try {
      const rs = await Promise.all(Array.from({ length: 15 }, () => requestCode(ctx, 'rev-co', randomPhone())));
      expect(rs.filter((r) => r.statusCode === 202).length).toBeLessThanOrEqual(5);
    } finally { ctx.cfg.otp.globalDaily = before; }
  });
});

describe('R4 (S4) falha ou demora do provedor não devolve a cota da empresa', () => {
  it('envio que falhou continua contando no orçamento diário (pode ter sido cobrado)', async () => {
    await clearRate();
    const S = await seedTenant(ctx.cfg, 'rev-budget');
    await owner((c) => c.query('UPDATE tenants SET otp_daily_budget = 1 WHERE id = $1', [S.tenantId]));
    ctx.wa.failNext = true;
    expect((await requestCode(ctx, 'rev-budget', randomPhone())).statusCode).toBe(502);
    expect((await requestCode(ctx, 'rev-budget', randomPhone())).statusCode).toBe(503);
  });
});

describe('R5 (S3) equipe: não dá para descobrir quem tem acesso ao painel', () => {
  it('número da equipe e número qualquer respondem no mesmo tempo, mesmo com provedor lento', async () => {
    await clearRate();
    const original = ctx.wa.sendAuthCode.bind(ctx.wa);
    ctx.wa.sendAuthCode = async (to, code) => { await new Promise((r) => setTimeout(r, 400)); return original(to, code); };
    try {
      const t0 = performance.now(); const a = await requestCode(ctx, 'rev-co', T.ownerPhone, 'staff'); const tStaff = performance.now() - t0;
      const t1 = performance.now(); const b = await requestCode(ctx, 'rev-co', randomPhone(), 'staff'); const tOther = performance.now() - t1;
      expect([a.statusCode, b.statusCode]).toEqual([202, 202]);
      expect(Math.abs(tStaff - tOther)).toBeLessThan(200);
    } finally { await new Promise((r) => setTimeout(r, 500)); ctx.wa.sendAuthCode = original; }
  });
  it('falha do provedor para número da equipe não aparece na resposta', async () => {
    await clearRate(); await ageCodes();
    ctx.wa.failNext = true;
    const r = await requestCode(ctx, 'rev-co', T.ownerPhone, 'staff');
    expect(r.statusCode).toBe(202);
    await new Promise((res) => setTimeout(res, 100));
    ctx.wa.failNext = false;
  });
});

describe('R6 (S3) bloqueio do autenticador vale também com tentativas simultâneas', () => {
  it('20 códigos errados em paralelo → no máximo 5 são avaliados', async () => {
    await clearRate(); await ageCodes();
    const S = await seedTenant(ctx.cfg, 'rev-totp');
    await loginStaff(ctx, 'rev-totp', S.ownerPhone); // cadastra o autenticador
    await ageCodes();
    const ip = randomIp();
    const code = await requestCode(ctx, 'rev-totp', S.ownerPhone, 'staff', ip);
    const v = await call(ctx, 'POST', '/api/v1/t/rev-totp/auth/verify', { ip, body: { phone: S.ownerPhone, purpose: 'staff', code: code.json().devCode } });
    expect(v.statusCode).toBe(200);
    const pre = cookieFrom(v);
    await owner((c) => c.query("DELETE FROM rate_events WHERE kind = 'totp_fail'"));
    await Promise.all(Array.from({ length: 20 }, () => call(ctx, 'POST', '/api/v1/t/rev-totp/auth/totp', { cookie: pre, body: { code: '000000' } })));
    const n = await owner((c) => c.query<{ n: string }>("SELECT count(*) AS n FROM rate_events WHERE kind = 'totp_fail'"));
    expect(Number(n.rows[0]!.n)).toBeLessThanOrEqual(5);
  });
});

describe('R7 (S4/S5) textos de uma linha não aceitam quebra de linha nem caracteres invisíveis de direção', () => {
  it('nome de serviço com \\r, \\n ou tab é recusado (evita injetar linhas no arquivo de calendário)', async () => {
    await clearRate(); await ageCodes();
    const { cookie } = await loginStaff(ctx, 'rev-co', T.ownerPhone);
    for (const name of ['Corte\rATTACH:http://x', 'Corte\nX', 'Corte\tX']) {
      const r = await call(ctx, 'POST', url('/admin/services'), { cookie, body: { name, durationMin: 30, priceCents: 100 } });
      expect(r.statusCode, JSON.stringify(name)).toBe(400);
    }
  });
  it('nome do cliente com caractere de inversão de direção (U+202E) ou invisível é recusado', async () => {
    await clearRate();
    const { cookie } = await loginCustomer(ctx, 'rev-co', randomPhone(), null);
    for (const name of ['Ana‮gnp.exe', 'Ana​Souza']) {
      expect((await call(ctx, 'PUT', url('/me'), { cookie, body: { name, consent: true } })).statusCode).toBe(400);
    }
  });
});

describe('R8 (S5) equipe não marca "atendido"/"faltou" num horário que ainda não começou', () => {
  it('agendamento de amanhã → 409; cancelar continua permitido', async () => {
    await clearRate(); await ageCodes();
    const S = await seedTenant(ctx.cfg, 'rev-status');
    const { cookie: staff } = await loginStaff(ctx, 'rev-status', S.ownerPhone);
    const { cookie } = await loginCustomer(ctx, 'rev-status');
    const slot = await freeSlot(ctx, 'rev-status', S.serviceId);
    const b = await call(ctx, 'POST', '/api/v1/t/rev-status/appointments', { cookie, body: { serviceId: S.serviceId, startsAt: slot.startsAt } });
    expect(b.statusCode).toBe(201);
    for (const status of ['completed', 'no_show']) {
      expect((await call(ctx, 'POST', `/api/v1/t/rev-status/admin/appointments/${b.json().id}/status`, { cookie: staff, body: { status } })).statusCode).toBe(409);
    }
    expect((await call(ctx, 'POST', `/api/v1/t/rev-status/admin/appointments/${b.json().id}/status`, { cookie: staff, body: { status: 'cancelled' } })).statusCode).toBe(200);
  });
});

describe('R9 (S4/S5) servidor da interface web', () => {
  let web: Awaited<ReturnType<typeof buildApp>>; let logs = '';
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-web-'));
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>t</title>');
    fs.writeFileSync(path.join(dir, 'sw.js'), '//');
    const stream = new Writable({ write(chunk, _e, cb) { logs += chunk.toString(); cb(); } });
    web = await buildApp({ config: { ...ctx.cfg, webDist: dir }, db: ctx.db, whatsapp: ctx.wa, logger: { level: 'error', stream } });
    web.get('/__boom', async () => { await web.db.execute(sql`SELECT ${'SENTINELA-SECRETA-123'}::int`); return 'nunca'; });
    await web.ready();
  });
  afterAll(async () => { await web.close(); });

  it('/index.html (o que o app offline guarda) sai com a CSP da página, não com a que bloqueia tudo', async () => {
    const r = await web.inject({ method: 'GET', url: '/index.html' });
    expect(r.statusCode).toBe(200);
    expect(String(r.headers['content-security-policy'])).toContain("script-src 'self'");
  });
  it('endereço com codificação quebrada → 404, nunca 500', async () => {
    const r = await web.inject({ method: 'GET', url: '/%E0%A4%A.js' });
    expect(r.statusCode).not.toBe(500);
  });
  it('erro de banco não grava os parâmetros da consulta no log', async () => {
    const r = await web.inject({ method: 'GET', url: '/__boom' });
    expect(r.statusCode).toBe(500);
    expect(logs).toContain('erro interno');
    expect(logs).not.toContain('SENTINELA-SECRETA-123');
  });
});

// ---------------- Rodada 2 da contradição: falhas nas correções da rodada 1 ----------------
describe('R2b (S3) espera de 60 s também vale com pedidos simultâneos (rodada 2)', () => {
  it('5 pedidos paralelos do mesmo número não gastam a cota: depois da espera, o próximo passa', async () => {
    await clearRate();
    const phone = randomPhone();
    const rs = await Promise.all(Array.from({ length: 5 }, () => requestCode(ctx, 'rev-co', phone)));
    expect(rs.filter((r) => r.statusCode === 202).length).toBe(1);
    for (let i = 0; i < 4; i++) {
      await ageCodes();
      expect((await requestCode(ctx, 'rev-co', phone)).statusCode, `pedido ${i + 2}`).toBe(202);
    }
  });
});

describe('R10 (S4) dois donos não deixam a empresa sem dono (rodada 2, refutação contestada)', () => {
  it('A desativa B e B desativa A ao mesmo tempo → pelo menos um é recusado', async () => {
    await clearRate(); await ageCodes();
    const S = await seedTenant(ctx.cfg, 'rev-owners');
    const a = await loginStaff(ctx, 'rev-owners', S.ownerPhone);
    const bPhone = randomPhone();
    const inv = await call(ctx, 'POST', '/api/v1/t/rev-owners/admin/staff', { cookie: a.cookie, body: { name: 'Sócia', phone: bPhone, role: 'owner' } });
    expect(inv.statusCode).toBe(201);
    const b = await loginStaff(ctx, 'rev-owners', bPhone);
    const [r1, r2] = await Promise.all([
      call(ctx, 'POST', `/api/v1/t/rev-owners/admin/staff/${inv.json().id}/disable`, { cookie: a.cookie }),
      call(ctx, 'POST', `/api/v1/t/rev-owners/admin/staff/${S.ownerId}/disable`, { cookie: b.cookie }),
    ]);
    expect([r1.statusCode, r2.statusCode].filter((x) => x === 200).length).toBeLessThanOrEqual(1);
    const n = await owner((c) => c.query<{ n: string }>("SELECT count(*) AS n FROM staff WHERE tenant_id = $1 AND role = 'owner' AND status = 'active'", [S.tenantId]));
    expect(Number(n.rows[0]!.n)).toBeGreaterThanOrEqual(1);
  });
});

describe('R11 (S4) falha no envio em segundo plano (equipe) fica registrada (rodada 2)', () => {
  it('provedor recusa → onSendError é chamado (sem dados pessoais)', async () => {
    await clearRate(); await ageCodes();
    const errors: unknown[] = [];
    ctx.wa.failNext = true;
    await otpRequest(ctx, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: T.ownerPhone, purpose: 'staff', ip: randomIp(),
      staffExists: async () => true, onSendError: (e) => errors.push(e) });
    await new Promise((r) => setTimeout(r, 200));
    expect(errors.length).toBe(1);
  });
});

describe('R12 chave de limite por IP em formatos incomuns (rodada 2)', () => {
  it('normaliza IPv6 para /64 e reconhece IPv4 mapeado (pontuado ou hexadecimal)', () => {
    expect(ipLimitKey('2001:db8:1:2::5')).toBe(ipLimitKey('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    expect(ipLimitKey('2001:db8:1:2::5')).not.toBe(ipLimitKey('2001:db8:1:3::5'));
    expect(ipLimitKey('::ffff:1.2.3.4')).toBe('1.2.3.4');
    expect(ipLimitKey('::ffff:102:304')).toBe('1.2.3.4');
    expect(ipLimitKey('fe80::1%eth0')).toBe(ipLimitKey('fe80::2'));
    expect(ipLimitKey('10.0.0.1')).not.toBe(ipLimitKey('10.0.0.2'));
  });
});

describe('R13 (S3) trava do teto global não prende as conexões do banco (rodada 2)', () => {
  it('com a trava ocupada, o pedido de código desiste rápido com 503 e o resto do sistema segue respondendo', async () => {
    await clearRate();
    const { Client } = await import('pg');
    const holder = new Client({ connectionString: OWNER_URL });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtext('otp-all'))");
    try {
      const t0 = performance.now();
      const r = await requestCode(ctx, 'rev-co', randomPhone());
      const took = performance.now() - t0;
      expect(r.statusCode).toBe(503);
      expect(took).toBeLessThan(3000);
      const svc = await call(ctx, 'GET', url(''));
      expect(svc.statusCode).toBe(200);
    } finally { await holder.query('ROLLBACK'); await holder.end(); }
  }, 15_000);
});

describe('R14 (S4) desligar o servidor espera os envios de código em segundo plano', () => {
  it('envio lento da equipe termina antes do close() concluir', async () => {
    await clearRate(); await ageCodes();
    let done = false;
    const slow = { name: 'simulated' as const, sendAuthCode: async () => { await new Promise((r) => setTimeout(r, 300)); done = true; } };
    const app2 = await buildApp({ config: ctx.cfg, db: ctx.db, whatsapp: slow, logger: false });
    await app2.ready();
    await requestCodeRaw(app2.db, ctx.cfg, slow, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: T.ownerPhone, purpose: 'staff', ip: randomIp(),
      staffExists: async () => true });
    expect(done).toBe(false);
    await app2.close();
    expect(done).toBe(true);
  });
});

// ---------------- Reforços S3 (pendências da revisão), cada um com teste antes da correção ----------------
describe('R15 (S3) prova anti-robô vale só para quem pediu o desafio', () => {
  it('desafio resolvido num IP (bloco) e usado de outro → recusado', async () => {
    await clearRate();
    const pow = await powFor(ctx, '10.20.30.40');
    const r = await call(ctx, 'POST', url('/auth/code'), { ip: '10.20.30.41', body: { phone: randomPhone(), purpose: 'customer', pow } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('pow_failed');
  });
});

describe('R16 (S3) desafio fica mais difícil para quem pede muitos códigos', () => {
  it('depois de vários pedidos do mesmo bloco, a dificuldade sobe', async () => {
    await clearRate();
    const ip = '2001:db8:aa:bb::1';
    const d0 = (await call(ctx, 'POST', '/api/v1/pow', { ip })).json().difficulty as number;
    for (let i = 0; i < 6; i++) {
      await otpRequest(ctx, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: randomPhone(), purpose: 'customer', ip: `2001:db8:aa:bb::${i + 2}` });
    }
    const d1 = (await call(ctx, 'POST', '/api/v1/pow', { ip })).json().difficulty as number;
    expect(d1).toBeGreaterThan(d0);
  });
});

describe('R17 (S3) limite agregado por bloco IPv6 maior (/48)', () => {
  it('31 pedidos vindos de 31 blocos /64 diferentes do mesmo /48 → o último é recusado', async () => {
    await clearRate();
    const statuses: number[] = [];
    for (let i = 1; i <= 31; i++) {
      statuses.push(await otpRequest(ctx, { tenant: { id: T.tenantId, otpDailyBudget: 1000 }, e164: randomPhone(), purpose: 'customer', ip: `2001:db8:77:${i.toString(16)}::1` })
        .then(() => 202, (e: { statusCode?: number }) => e.statusCode ?? 500));
    }
    expect(statuses.slice(0, 30).every((s) => s === 202)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe('R18 (S3) reservar e cancelar sem parar não segura horários', () => {
  it('depois de 6 cancelamentos em 24 h, o cliente não marca de novo hoje (cancelar continua livre)', async () => {
    await clearRate(); await ageCodes();
    const S = await seedTenant(ctx.cfg, 'rev-squat');
    const { cookie } = await loginCustomer(ctx, 'rev-squat');
    const u = (p: string) => `/api/v1/t/rev-squat${p}`;
    for (let i = 0; i < 6; i++) {
      const slot = await freeSlot(ctx, 'rev-squat', S.serviceId);
      const b = await call(ctx, 'POST', u('/appointments'), { cookie, body: { serviceId: S.serviceId, startsAt: slot.startsAt } });
      expect(b.statusCode, `agendamento ${i + 1}`).toBe(201);
      expect((await call(ctx, 'POST', u(`/appointments/${b.json().id}/cancel`), { cookie })).statusCode).toBe(200);
    }
    const slot = await freeSlot(ctx, 'rev-squat', S.serviceId);
    const r = await call(ctx, 'POST', u('/appointments'), { cookie, body: { serviceId: S.serviceId, startsAt: slot.startsAt } });
    expect(r.statusCode).toBe(429);
  });
});

describe('R19 (S3) pedidos negados em massa não incham a auditoria', () => {
  it('20 provas anti-robô inválidas do mesmo IP → no máximo 2 linhas de auditoria', async () => {
    await clearRate();
    const ip = randomIp();
    const before = await owner((c) => c.query<{ n: string }>("SELECT count(*) AS n FROM audit_log WHERE action = 'auth.code_request' AND outcome = 'denied'"));
    for (let i = 0; i < 20; i++) {
      await ctx.app.inject({ method: 'GET', url: '/health/live' });
      await call(ctx, 'POST', url('/auth/code'), { ip, body: { phone: randomPhone(), purpose: 'customer', pow: { challenge: 'x', nonce: '1' } } });
    }
    const after = await owner((c) => c.query<{ n: string }>("SELECT count(*) AS n FROM audit_log WHERE action = 'auth.code_request' AND outcome = 'denied'"));
    expect(Number(after.rows[0]!.n) - Number(before.rows[0]!.n)).toBeLessThanOrEqual(2);
  });
});
