// Entrada pelo celular: número → código por WhatsApp → pronto. Sem senha.
// Equipe (dono e funcionários) precisa, além do código, do aplicativo autenticador (TOTP).
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { sql } from 'drizzle-orm';
import QRCode from 'qrcode';
import { normalizePhone, maskPhone, PHONE_ERRORS } from '@agenda/shared';
import { withPlatform, withTenant, type Tx } from '../db/pool.ts';
import { HttpError, readCookie, cookieName, safeErrorForLog } from '../http.ts';
import { seal, open, sha256 } from '../crypto.ts';
import { issueChallenge, checkSolution, consumeChallenge } from '../pow.ts';
import { requestCode, verifyCode, phoneHashFor, ipHashFor, powDifficultyFor, type Purpose } from '../otp.ts';
import { createSession, findSession, revokeSession, TOKEN_RE } from '../sessions.ts';
import { checkTotp, newTotpSecret, totpUri, newRecoveryCodes, hashRecoveryCode } from '../security.ts';
import type { TenantCtx } from '../app.ts';

const phoneSchema = { type: 'string', minLength: 1, maxLength: 32 } as const;
const purposeSchema = { type: 'string', enum: ['customer', 'staff'] } as const;

function parsePhone(t: TenantCtx, phone: string): string {
  const p = normalizePhone(phone, t.allowedCountries);
  if (!p.ok) throw new HttpError(400, 'invalid_phone', PHONE_ERRORS[p.reason]);
  return p.e164;
}

const invalidCode = (remaining: number) =>
  new HttpError(400, 'invalid_code', remaining > 0 ? 'Código incorreto. Confira e tente de novo.' : 'Código expirado ou bloqueado. Peça um novo código.', { details: { remaining } });

export const STAFF_TOTP_AAD = (staffId: string) => `totp|${staffId}`;

/** Trava por pessoa ANTES de contar: tentativas simultâneas não passam juntas pelo limite de 5 em 15 min. */
async function totpLocked(tx: Tx, staffId: string): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'totp:' + staffId}))`);
  const r = await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM rate_events
      WHERE kind = 'totp_fail' AND key_hash = ${sha256('staff|' + staffId)} AND created_at > now() - interval '15 minutes'`);
  return Number(r.rows[0]?.n ?? 0) >= 5;
}

async function platform(app: FastifyInstance) {
  app.post('/pow', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const difficulty = await powDifficultyFor(app.db, app.config, req.ip);
    return issueChallenge(app.config.powKey, difficulty, app.config.pow.ttlMs, Date.now(), ipHashFor(app.config, req.ip));
  });
}

async function tenant(app: FastifyInstance) {
  const cfg = app.config;

  /**
   * Pedido de código negado: no máximo 1 registro de auditoria por IP (bloco) a cada 10 min. Um robô
   * martelando o endpoint não incha a trilha de auditoria (que é encadeada e cresce para sempre).
   */
  async function auditDenied(req: FastifyRequest, e164: string, details: Record<string, unknown>) {
    const key = ipHashFor(cfg, req.ip);
    const first = await withPlatform(app.db, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'audit-deny:' + key}))`);
      const seen = (await tx.execute(sql`SELECT 1 FROM rate_events WHERE kind = 'audit_deny' AND key_hash = ${key}
          AND created_at > now() - interval '10 minutes' LIMIT 1`)).rows.length > 0;
      if (!seen) await tx.execute(sql`INSERT INTO rate_events (kind, key_hash) VALUES ('audit_deny', ${key})`);
      return !seen;
    });
    if (first) await app.audit(req, { action: 'auth.code_request', outcome: 'denied', target: maskPhone(e164), details: { ...details, sampled: '1 por IP a cada 10 min' } });
  }

  // ---------- 1) pedir código ----------
  app.post('/auth/code', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['phone', 'purpose', 'pow'],
        properties: {
          phone: phoneSchema, purpose: purposeSchema,
          pow: { type: 'object', additionalProperties: false, required: ['challenge', 'nonce'],
            properties: { challenge: { type: 'string', maxLength: 200 }, nonce: { type: 'string', maxLength: 12 } } },
        },
      },
    },
  }, async (req, reply) => {
    const t = req.tenant!;
    const b = req.body as { phone: string; purpose: Purpose; pow: { challenge: string; nonce: string } };
    const e164 = parsePhone(t, b.phone);
    const pow = checkSolution(cfg.powKey, cfg.pow.difficulty, b.pow.challenge, b.pow.nonce, Date.now(), ipHashFor(cfg, req.ip));
    if (!pow.ok || !(await consumeChallenge(app.db, pow.id, pow.exp))) {
      await auditDenied(req, e164, { reason: pow.ok ? 'pow_replay' : `pow_${pow.reason}` });
      throw new HttpError(400, 'pow_failed', 'Não conseguimos confirmar o pedido. Tente de novo.');
    }
    let result;
    try {
      result = await requestCode(app.db, cfg, app.whatsapp, {
        tenant: t, e164, purpose: b.purpose, ip: req.ip,
        onSendError: (err) => {
          // Sem número nem código no log; a auditoria registra o número mascarado, como nos demais eventos.
          req.log.error({ err: safeErrorForLog(err), tenant: t.slug }, 'envio do código em segundo plano falhou');
          void app.audit(req, { action: 'auth.code_send_failed', outcome: 'failure', target: maskPhone(e164), details: { purpose: b.purpose } });
        },
        staffExists: async (tx, ph) => {
          const r = await tx.execute<{ ok: boolean }>(sql`SELECT (status = 'active' OR (status = 'invited' AND invite_expires_at > now())) AS ok
              FROM staff WHERE tenant_id = ${t.id} AND phone_hash = ${ph}`);
          return Boolean(r.rows[0]?.ok);
        },
      });
    } catch (err) {
      if (err instanceof HttpError) {
        await auditDenied(req, e164, { purpose: b.purpose, reason: err.code });
      }
      throw err;
    }
    await app.audit(req, { action: 'auth.code_request', outcome: 'info', target: maskPhone(e164), details: { purpose: b.purpose, delivered: result.delivered, background: b.purpose === 'staff', provider: app.whatsapp.name } });
    // Resposta idêntica para equipe existente ou não (não revela quem tem acesso ao painel).
    const body: Record<string, unknown> = { expiresInS: result.expiresInS, resendInS: result.resendInS };
    if (result.devCode) body.devCode = result.devCode;
    return reply.code(202).send(body);
  });

  // ---------- 2) conferir código ----------
  app.post('/auth/verify', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['phone', 'purpose', 'code'],
        properties: { phone: phoneSchema, purpose: purposeSchema, code: { type: 'string', pattern: '^\\d{6}$' } },
      },
    },
  }, async (req, reply) => {
    const t = req.tenant!;
    const b = req.body as { phone: string; purpose: Purpose; code: string };
    const e164 = parsePhone(t, b.phone);
    const v = await verifyCode(app.db, cfg, t.id, e164, b.purpose, b.code);
    if (!v.ok) {
      await app.audit(req, { action: 'auth.code_verify', outcome: 'failure', target: maskPhone(e164), details: { purpose: b.purpose, remaining: v.remaining } });
      throw invalidCode(v.remaining);
    }
    // Rotação: qualquer sessão anterior deste navegador para esta empresa é revogada (anti session fixation).
    await revokeFromCookie(app, req, b.purpose, t);

    if (b.purpose === 'customer') {
      const out = await withTenant(app.db, t.id, async (tx) => {
        const c = (await tx.execute<{ id: string; name: string | null; consent_at: Date | null; session_epoch: number }>(sql`
            INSERT INTO customers (tenant_id, phone_hash, phone_enc, last_login_at)
            VALUES (${t.id}, ${v.phoneHash}, ${seal(cfg.keyring, e164, `customer-phone|${t.id}`)}, now())
            ON CONFLICT (tenant_id, phone_hash) DO UPDATE SET last_login_at = now()
            RETURNING id, name, consent_at, session_epoch`)).rows[0]!;
        const s = await createSession(tx, { tenantId: t.id, kind: 'customer', subjectId: c.id, epoch: c.session_epoch, mfaOk: true, ttlMs: cfg.session.customerAbsMs });
        return { c, s };
      });
      app.setSessionCookie(reply, 'customer', t.slug, out.s.token, cfg.session.customerAbsMs / 1000);
      await app.audit(req, { actor: `customer:${out.c.id}`, action: 'auth.login', outcome: 'success', details: { kind: 'customer' } });
      return { kind: 'customer', needsProfile: !out.c.name || !out.c.consent_at, name: out.c.name };
    }

    const out = await withTenant(app.db, t.id, async (tx) => {
      const m = (await tx.execute<{ id: string; name: string; status: string; ok: boolean; session_epoch: number }>(sql`
          SELECT id, name, status, session_epoch, (status = 'active' OR (status = 'invited' AND invite_expires_at > now())) AS ok
          FROM staff WHERE tenant_id = ${t.id} AND phone_hash = ${v.phoneHash}`)).rows[0];
      if (!m || !m.ok) return null;
      const s = await createSession(tx, { tenantId: t.id, kind: 'staff', subjectId: m.id, epoch: m.session_epoch, mfaOk: false, ttlMs: cfg.session.preMfaMs });
      return { m, s };
    });
    if (!out) {
      await app.audit(req, { action: 'auth.login', outcome: 'denied', target: maskPhone(e164), details: { kind: 'staff' } });
      throw new HttpError(403, 'access_denied', 'Este número não tem acesso ao painel desta empresa.');
    }
    app.setSessionCookie(reply, 'staff', t.slug, out.s.token, cfg.session.preMfaMs / 1000);
    await app.audit(req, { actor: `staff:${out.m.id}`, action: 'auth.phone_ok', outcome: 'success' });
    return { kind: 'staff', next: out.m.status === 'active' ? 'totp' : 'enroll', name: out.m.name };
  });

  // ---------- 3a) equipe: código do aplicativo autenticador ----------
  app.post('/auth/totp', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        properties: { code: { type: 'string', pattern: '^\\d{6}$' }, recoveryCode: { type: 'string', minLength: 8, maxLength: 20 } },
      },
    },
  }, async (req, reply) => {
    const t = req.tenant!;
    const b = req.body as { code?: string; recoveryCode?: string };
    const st = await app.staffAuth(req, { requireMfa: false });
    if (st.status !== 'active' || st.mfaOk) throw new HttpError(400, 'invalid_state', 'Nada para confirmar agora.');
    if (!b.code && !b.recoveryCode) throw new HttpError(400, 'invalid_request', 'Digite o código do aplicativo.');
    const res = await withTenant(app.db, t.id, async (tx) => {
      if (await totpLocked(tx, st.id)) return 'locked' as const;
      let ok = false; let method = 'totp';
      if (b.code) {
        const m = (await tx.execute<{ totp_secret_enc: string; totp_last_step: string }>(sql`
            SELECT totp_secret_enc, totp_last_step FROM staff WHERE id = ${st.id} AND tenant_id = ${t.id}`)).rows[0]!;
        const step = checkTotp(open(cfg.keyring, m.totp_secret_enc, STAFF_TOTP_AAD(st.id)), b.code, Number(m.totp_last_step));
        if (step !== null) {
          // Atômico: dois pedidos com o mesmo código → só um passa (anti-replay).
          const u = await tx.execute(sql`UPDATE staff SET totp_last_step = ${step} WHERE id = ${st.id} AND totp_last_step < ${step} RETURNING id`);
          ok = u.rows.length === 1;
        }
      } else if (b.recoveryCode) {
        method = 'recovery';
        const u = await tx.execute(sql`UPDATE staff_recovery_codes SET used_at = now()
            WHERE tenant_id = ${t.id} AND staff_id = ${st.id} AND code_hash = ${hashRecoveryCode(b.recoveryCode)} AND used_at IS NULL RETURNING id`);
        ok = u.rows.length === 1;
      }
      if (!ok) {
        await tx.execute(sql`INSERT INTO rate_events (kind, key_hash) VALUES ('totp_fail', ${sha256('staff|' + st.id)})`);
        return { ok: false as const, method };
      }
      await revokeSession(tx, st.sessionId);
      const epoch = (await tx.execute<{ session_epoch: number }>(sql`UPDATE staff SET last_login_at = now() WHERE id = ${st.id} RETURNING session_epoch`)).rows[0]!.session_epoch;
      const s = await createSession(tx, { tenantId: t.id, kind: 'staff', subjectId: st.id, epoch, mfaOk: true, ttlMs: cfg.session.staffAbsMs });
      const left = Number((await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM staff_recovery_codes WHERE staff_id = ${st.id} AND used_at IS NULL`)).rows[0]?.n ?? 0);
      return { ok: true as const, method, token: s.token, left };
    });
    if (res === 'locked') {
      await app.audit(req, { actor: `staff:${st.id}`, action: 'auth.mfa', outcome: 'denied', details: { reason: 'locked' } });
      throw new HttpError(429, 'mfa_locked', 'Muitas tentativas. Aguarde 15 minutos.', { retryAfter: 900 });
    }
    if (!res.ok) {
      await app.audit(req, { actor: `staff:${st.id}`, action: 'auth.mfa', outcome: 'failure', details: { method: res.method } });
      throw new HttpError(400, 'invalid_code', 'Código do aplicativo incorreto.');
    }
    app.setSessionCookie(reply, 'staff', t.slug, res.token, cfg.session.staffAbsMs / 1000);
    await app.audit(req, { actor: `staff:${st.id}`, action: 'auth.login', outcome: 'success', details: { kind: 'staff', method: res.method } });
    return { ok: true, role: st.role, name: st.name, recoveryCodesLeft: res.left };
  });

  // ---------- 3b) equipe convidada: cadastrar o aplicativo autenticador ----------
  async function invitedStaff(req: FastifyRequest) {
    const st = await app.staffAuth(req, { requireMfa: false });
    const ok = await withTenant(app.db, req.tenant!.id, async (tx) => (await tx.execute<{ ok: boolean }>(sql`
        SELECT (status = 'invited' AND invite_expires_at > now()) AS ok FROM staff WHERE id = ${st.id}`)).rows[0]?.ok);
    if (!ok) throw new HttpError(400, 'invalid_state', 'Convite inválido ou expirado. Peça um novo ao responsável.');
    return st;
  }

  app.post('/auth/totp/enroll/start', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const t = req.tenant!;
    const st = await invitedStaff(req);
    const secret = newTotpSecret();
    await withTenant(app.db, t.id, (tx) => tx.execute(sql`UPDATE staff SET totp_pending_enc = ${seal(cfg.keyring, secret, STAFF_TOTP_AAD(st.id))} WHERE id = ${st.id}`));
    const uri = totpUri(secret, st.name, `Agenda ${t.name}`.slice(0, 60));
    const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, uri, qrSvg };
  });

  app.post('/auth/totp/enroll/confirm', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    schema: { body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', pattern: '^\\d{6}$' } } } },
  }, async (req, reply) => {
    const t = req.tenant!;
    const st = await invitedStaff(req);
    const { code } = req.body as { code: string };
    const codes = newRecoveryCodes();
    const res = await withTenant(app.db, t.id, async (tx) => {
      if (await totpLocked(tx, st.id)) return 'locked' as const;
      const m = (await tx.execute<{ totp_pending_enc: string | null }>(sql`SELECT totp_pending_enc FROM staff WHERE id = ${st.id}`)).rows[0];
      const step = m?.totp_pending_enc ? checkTotp(open(cfg.keyring, m.totp_pending_enc, STAFF_TOTP_AAD(st.id)), code, 0) : null;
      if (step === null) {
        await tx.execute(sql`INSERT INTO rate_events (kind, key_hash) VALUES ('totp_fail', ${sha256('staff|' + st.id)})`);
        return null;
      }
      const epoch = (await tx.execute<{ session_epoch: number }>(sql`UPDATE staff SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL,
          totp_last_step = ${step}, status = 'active', invite_expires_at = NULL, session_epoch = session_epoch + 1, last_login_at = now()
          WHERE id = ${st.id} AND status = 'invited' RETURNING session_epoch`)).rows[0]!.session_epoch;
      await tx.execute(sql`DELETE FROM staff_recovery_codes WHERE staff_id = ${st.id}`);
      for (const c of codes) {
        await tx.execute(sql`INSERT INTO staff_recovery_codes (tenant_id, staff_id, code_hash) VALUES (${t.id}, ${st.id}, ${hashRecoveryCode(c)})`);
      }
      await revokeSession(tx, st.sessionId);
      return createSession(tx, { tenantId: t.id, kind: 'staff', subjectId: st.id, epoch, mfaOk: true, ttlMs: cfg.session.staffAbsMs });
    });
    if (res === 'locked') throw new HttpError(429, 'mfa_locked', 'Muitas tentativas. Aguarde 15 minutos.', { retryAfter: 900 });
    if (!res) {
      await app.audit(req, { actor: `staff:${st.id}`, action: 'auth.mfa_enroll', outcome: 'failure' });
      throw new HttpError(400, 'invalid_code', 'Código do aplicativo incorreto. Confira o relógio do celular e tente de novo.');
    }
    app.setSessionCookie(reply, 'staff', t.slug, res.token, cfg.session.staffAbsMs / 1000);
    await app.audit(req, { actor: `staff:${st.id}`, action: 'auth.mfa_enroll', outcome: 'success' });
    return { ok: true, recoveryCodes: codes, role: st.role, name: st.name };
  });

  // ---------- sair ----------
  app.post('/auth/logout', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: purposeSchema } } },
  }, async (req, reply) => {
    const t = req.tenant!;
    const { kind } = req.body as { kind: Purpose };
    await revokeFromCookie(app, req, kind, t);
    app.clearSessionCookie(reply, kind, t.slug);
    return reply.code(204).send();
  });
}

async function revokeFromCookie(app: FastifyInstance, req: FastifyRequest, kind: Purpose, t: TenantCtx) {
  const token = readCookie(req.headers.cookie, cookieName(app.cookieSecure, kind, t.slug));
  if (!token || !TOKEN_RE.test(token)) return;
  await withTenant(app.db, t.id, async (tx) => {
    const s = await findSession(tx, t.id, kind, token);
    if (s) await revokeSession(tx, s.id);
  });
}

export { phoneHashFor };
export default { platform, tenant };
export type { FastifyReply };
