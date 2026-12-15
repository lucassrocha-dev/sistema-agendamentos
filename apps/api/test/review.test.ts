// Revisão adversarial: cada teste reproduz uma falha apontada pela revisão independente.
// Escritos ANTES da correção (falharam) e mantidos como teste de regressão.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.ts';
import { requestCode as requestCodeRaw, type RequestCodeInput } from '../src/otp.ts';
import { setup, teardown, seedTenant, call, requestCode, randomPhone, randomIp, loginStaff, loginCustomer, freeSlot, owner, cookieFrom,
  type Ctx, type Seeded } from './helpers.ts';

let ctx: Ctx; let T: Seeded;
beforeAll(async () => { ctx = await setup(); T = await seedTenant(ctx.cfg, 'rev-co'); });
afterAll(async () => { await teardown(ctx); });
const url = (p: string) => `/api/v1/t/rev-co${p}`;
const otpRequest = (c: Ctx, input: RequestCodeInput) => requestCodeRaw(c.db, c.cfg, c.wa, input);
const clearRate = () => owner((c) => c.query('DELETE FROM rate_events'));
const ageCodes = () => owner((c) => c.query("UPDATE otp_challenges SET created_at = created_at - interval '2 minutes'"));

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
