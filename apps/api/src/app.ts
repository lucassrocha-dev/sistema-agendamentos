// Montagem da aplicação: headers de segurança, anti-CSRF, rate limit, empresa pela URL,
// autenticação (cliente e equipe), tratamento de erros, métricas e rotas.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { sql } from 'drizzle-orm';
import type { Config } from './config.ts';
import { HttpError, SAFE_METHODS, CSRF_HEADER, readCookie, serializeCookie, cookieName } from './http.ts';
import { withTenant, type Db } from './db/pool.ts';
import { audit, createAnchor, type Anchor, type AuditEvent } from './security.ts';
import { ipHashFor } from './otp.ts';
import { findSession, touchSession, TOKEN_RE } from './sessions.ts';
import type { WhatsAppProvider } from './whatsapp.ts';
import publicRoutes from './routes/public.ts';
import authRoutes from './routes/auth.ts';
import customerRoutes from './routes/customer.ts';
import adminRoutes from './routes/admin.ts';
import healthRoutes from './routes/health.ts';

export interface TenantCtx {
  id: string; slug: string; name: string; timezone: string; status: string; otpDailyBudget: number;
  allowedCountries: string[]; slotStepMin: number; minNoticeMin: number; maxDaysAhead: number;
  cancelNoticeMin: number; maxActiveBookings: number;
}
export interface CustomerCtx { id: string; sessionId: string; name: string | null; consented: boolean }
export interface StaffCtx { id: string; sessionId: string; role: 'owner' | 'staff'; name: string; status: string; mfaOk: boolean }

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
    whatsapp: WhatsAppProvider;
    auditAnchor: Anchor;
    cookieSecure: boolean;
    audit(req: FastifyRequest, evt: Omit<AuditEvent, 'ipHash' | 'requestId' | 'tenantId'> & { tenantId?: string | null }): Promise<void>;
    customerAuth(req: FastifyRequest): Promise<CustomerCtx>;
    staffAuth(req: FastifyRequest, opts?: { requireMfa?: boolean; roles?: ('owner' | 'staff')[] }): Promise<StaffCtx>;
    setSessionCookie(reply: FastifyReply, kind: 'customer' | 'staff', slug: string, token: string, maxAgeS: number): void;
    clearSessionCookie(reply: FastifyReply, kind: 'customer' | 'staff', slug: string): void;
    metrics: { requests: Map<string, number>; latency: number[]; buckets: number[]; sum: number; count: number };
  }
  interface FastifyRequest { tenant: TenantCtx | null }
}

const GENERIC: Record<number, string> = {
  400: 'Requisição inválida', 401: 'Não autenticado', 403: 'Acesso negado', 404: 'Não encontrado',
  405: 'Método não permitido', 409: 'Conflito', 413: 'Conteúdo grande demais', 415: 'Tipo de conteúdo não suportado', 429: 'Muitas requisições',
};

/**
 * Erro interno para o log SEM dados: erros do banco (Drizzle/pg) trazem a consulta e os PARÂMETROS na mensagem
 * (telefone cifrado, hashes, tokens...). Fica só o tipo, o código SQLSTATE e as linhas de pilha.
 */
export function safeErrorForLog(err: unknown): { type: string; code?: string; stack?: string } {
  const e = err as { name?: string; code?: unknown; cause?: { code?: unknown }; stack?: string };
  const code = typeof e?.cause?.code === 'string' ? e.cause.code : typeof e?.code === 'string' ? e.code : undefined;
  const stack = typeof e?.stack === 'string' ? e.stack.split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 12).join('\n') : undefined;
  return { type: e?.name ?? 'Error', ...(code ? { code } : {}), ...(stack ? { stack } : {}) };
}

export const REDACT = ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'];
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

const HTML_CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self'", "connect-src 'self'", "manifest-src 'self'", "worker-src 'self'", "object-src 'none'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

export async function buildApp(opts: { config: Config; db: Db; whatsapp: WhatsAppProvider; logger?: boolean | object }) {
  const { config, db } = opts;
  const app: FastifyInstance = Fastify({
    logger: opts.logger === false ? false : (opts.logger && typeof opts.logger === 'object' ? opts.logger
      : { level: config.logLevel, redact: { paths: REDACT, censor: '[REDACTED]' } }),
    trustProxy: config.trustProxy,
    bodyLimit: config.limits.jsonBytes,
    genReqId: () => randomUUID(),
    requestIdHeader: false, // não confia em IDs enviados pelo cliente
    routerOptions: { maxParamLength: 100 },
    ajv: { customOptions: { removeAdditional: false, coerceTypes: 'array', allErrors: false } },
  }) as unknown as FastifyInstance;

  const cookieSecure = config.env === 'production' || config.publicOrigin.startsWith('https:');
  app.decorate('db', db);
  app.decorate('config', config);
  app.decorate('whatsapp', opts.whatsapp);
  app.decorate('cookieSecure', cookieSecure);
  const anchor = createAnchor(config.auditAnchorFile);
  app.decorate('auditAnchor', anchor);
  app.decorateRequest('tenant', null);

  app.decorate('audit', async (req: FastifyRequest, evt: Omit<AuditEvent, 'ipHash' | 'requestId' | 'tenantId'> & { tenantId?: string | null }) => {
    try {
      await audit(db, config.auditKey, anchor, {
        ...evt, tenantId: evt.tenantId === undefined ? (req.tenant?.id ?? null) : evt.tenantId,
        ipHash: ipHashFor(config, req.ip), requestId: req.id,
      });
    } catch (err) {
      req.log.error({ err }, 'falha ao gravar auditoria');
    }
  });

  app.decorate('setSessionCookie', (reply: FastifyReply, kind: 'customer' | 'staff', slug: string, token: string, maxAgeS: number) => {
    reply.header('Set-Cookie', serializeCookie(cookieName(cookieSecure, kind, slug), token, { secure: cookieSecure, maxAgeS }));
  });
  app.decorate('clearSessionCookie', (reply: FastifyReply, kind: 'customer' | 'staff', slug: string) => {
    reply.header('Set-Cookie', serializeCookie(cookieName(cookieSecure, kind, slug), '', { secure: cookieSecure, maxAgeS: 0 }));
  });

  // ---------- métricas (formato Prometheus) ----------
  const metrics = { requests: new Map<string, number>(), buckets: [0.01, 0.05, 0.1, 0.5, 1, 5], latency: new Array(7).fill(0) as number[], sum: 0, count: 0 };
  app.decorate('metrics', metrics);
  app.addHook('onResponse', async (req, reply) => {
    const k = `${req.method} ${req.routeOptions?.url ?? 'unmatched'} ${reply.statusCode}`;
    metrics.requests.set(k, (metrics.requests.get(k) ?? 0) + 1);
    const s = reply.elapsedTime / 1000;
    const i = metrics.buckets.findIndex((b) => s <= b);
    metrics.latency[i === -1 ? 6 : i]!++;
    metrics.sum += s; metrics.count++;
  });

  // ---------- headers de segurança ----------
  app.addHook('onSend', async (req, reply, payload) => {
    if (cookieSecure) reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    if (!reply.getHeader('Content-Security-Policy')) {
      reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    if (!reply.getHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
    reply.header('X-Request-Id', req.id);
    return payload;
  });

  // ---------- anti-CSRF (e anti "login CSRF") ----------
  // Toda requisição que altera estado precisa do cabeçalho próprio (formulário de outro site não consegue enviá-lo
  // sem um preflight CORS, que esta API nunca autoriza) e, se o navegador informar, ser da mesma origem.
  const allowedOrigins = new Set([config.publicOrigin]);
  app.addHook('onRequest', async (req) => {
    if (SAFE_METHODS.has(req.method) || !req.url.startsWith('/api/')) return;
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if (req.headers[CSRF_HEADER] !== '1' || (origin !== undefined && !allowedOrigins.has(origin))
        || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
      throw new HttpError(403, 'csrf_rejected', 'Requisição recusada');
    }
  });

  // ---------- rate limit global por IP ----------
  await app.register(rateLimit, {
    global: true, max: config.limits.globalPerMin, timeWindow: '1 minute',
    errorResponseBuilder: (_req, ctx) => new HttpError(429, 'rate_limited', 'Muitas requisições. Tente novamente em instantes.', { retryAfter: Math.ceil(ctx.ttl / 1000) }),
  });

  // ---------- empresa (tenant) a partir da URL ----------
  async function resolveTenant(req: FastifyRequest) {
    const slug = (req.params as { slug?: string }).slug ?? '';
    if (!SLUG_RE.test(slug)) throw new HttpError(404, 'tenant_not_found', 'Empresa não encontrada');
    const r = await db.execute<Record<string, unknown>>(sql`SELECT id, slug, name, timezone, status, otp_daily_budget, allowed_countries,
        slot_step_min, min_notice_min, max_days_ahead, cancel_notice_min, max_active_bookings FROM tenants WHERE slug = ${slug}`);
    const t = r.rows[0];
    if (!t || t.status !== 'active') throw new HttpError(404, 'tenant_not_found', 'Empresa não encontrada');
    req.tenant = {
      id: t.id as string, slug: t.slug as string, name: t.name as string, timezone: t.timezone as string, status: t.status as string,
      otpDailyBudget: t.otp_daily_budget as number, allowedCountries: t.allowed_countries as string[],
      slotStepMin: t.slot_step_min as number, minNoticeMin: t.min_notice_min as number, maxDaysAhead: t.max_days_ahead as number,
      cancelNoticeMin: t.cancel_notice_min as number, maxActiveBookings: t.max_active_bookings as number,
    };
  }

  // ---------- autenticação ----------
  const unauth = () => new HttpError(401, 'unauthenticated', 'Sua sessão expirou. Entre de novo.');

  app.decorate('customerAuth', async (req: FastifyRequest): Promise<CustomerCtx> => {
    const t = req.tenant!;
    const token = readCookie(req.headers.cookie, cookieName(cookieSecure, 'customer', t.slug));
    if (!token || !TOKEN_RE.test(token)) throw unauth();
    return withTenant(db, t.id, async (tx) => {
      const s = await findSession(tx, t.id, 'customer', token);
      const now = Date.now();
      if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now
          || new Date(s.last_seen).getTime() + config.session.customerIdleMs <= now) throw unauth();
      const c = (await tx.execute<{ id: string; name: string | null; consent_at: Date | null; status: string; session_epoch: number }>(sql`
          SELECT id, name, consent_at, status, session_epoch FROM customers WHERE id = ${s.subject_id} AND tenant_id = ${t.id}`)).rows[0];
      if (!c || c.status !== 'active' || c.session_epoch !== s.epoch) throw unauth();
      await touchSession(tx, s.id);
      return { id: c.id, sessionId: s.id, name: c.name, consented: Boolean(c.consent_at) };
    });
  });

  app.decorate('staffAuth', async (req: FastifyRequest, o: { requireMfa?: boolean; roles?: ('owner' | 'staff')[] } = {}): Promise<StaffCtx> => {
    const t = req.tenant!;
    const token = readCookie(req.headers.cookie, cookieName(cookieSecure, 'staff', t.slug));
    if (!token || !TOKEN_RE.test(token)) throw unauth();
    const ctx = await withTenant(db, t.id, async (tx) => {
      const s = await findSession(tx, t.id, 'staff', token);
      const now = Date.now();
      if (!s || s.revoked_at || new Date(s.expires_at).getTime() <= now
          || new Date(s.last_seen).getTime() + config.session.staffIdleMs <= now) throw unauth();
      const m = (await tx.execute<{ id: string; role: 'owner' | 'staff'; name: string; status: string; session_epoch: number }>(sql`
          SELECT id, role, name, status, session_epoch FROM staff WHERE id = ${s.subject_id} AND tenant_id = ${t.id}`)).rows[0];
      if (!m || m.status === 'disabled' || m.session_epoch !== s.epoch) throw unauth();
      await touchSession(tx, s.id);
      return { id: m.id, sessionId: s.id, role: m.role, name: m.name, status: m.status, mfaOk: s.mfa_ok };
    });
    if ((o.requireMfa ?? true) && (!ctx.mfaOk || ctx.status !== 'active')) {
      throw new HttpError(401, 'mfa_required', 'Confirme o código do aplicativo autenticador.');
    }
    if (o.roles && !o.roles.includes(ctx.role)) {
      await app.audit(req, { actor: `staff:${ctx.id}`, action: 'admin.access', outcome: 'denied', target: req.routeOptions?.url ?? req.url });
      throw new HttpError(403, 'forbidden', 'Você não tem permissão para isso.');
    }
    return ctx;
  });

  // ---------- erros: nunca vazar stack trace, SQL ou detalhes internos ----------
  app.setErrorHandler((err: Error & { statusCode?: number; validation?: { instancePath?: string; params?: { missingProperty?: string } }[];
                         retryAfter?: number; expose?: boolean; code?: string; details?: unknown }, req, reply) => {
    if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter));
    if (err.validation) {
      const v = err.validation[0];
      return reply.code(400).send({ error: 'invalid_request', message: 'Confira os dados enviados.', field: v?.instancePath || v?.params?.missingProperty || undefined });
    }
    const status = err instanceof HttpError ? err.statusCode
      : (err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500);
    if (err instanceof HttpError && status >= 500) req.log.warn({ code: err.code }, err.message);
    if (status === 500 && !(err instanceof HttpError)) req.log.error({ err: safeErrorForLog(err) }, 'erro interno');
    return reply.code(status).send({
      error: err.expose && err instanceof HttpError ? err.code : (status === 500 ? 'internal_error' : 'request_error'),
      message: err.expose && err instanceof HttpError ? err.message : (GENERIC[status] ?? 'Algo deu errado. Tente de novo.'),
      ...(err instanceof HttpError && err.details !== undefined ? { details: err.details } : {}),
    });
  });

  // ---------- rotas ----------
  await app.register(healthRoutes);
  await app.register(async (api) => {
    await api.register(authRoutes.platform);
    await api.register(async (t) => {
      t.addHook('preHandler', resolveTenant);
      await t.register(publicRoutes);
      await t.register(authRoutes.tenant);
      await t.register(customerRoutes);
      await t.register(adminRoutes, { prefix: '/admin' });
    }, { prefix: '/t/:slug' });
  }, { prefix: '/api/v1' });

  // ---------- interface web (build do Vite), mesma origem ----------
  const dist = config.webDist;
  const hasWeb = Boolean(dist && fs.existsSync(path.join(dist, 'index.html')));
  if (hasWeb && dist) {
    await app.register(fastifyStatic, {
      root: dist, wildcard: false, index: false, dotfiles: 'deny',
      setHeaders: (res, file) => {
        if (file.includes(`${path.sep}assets${path.sep}`)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
        else res.header('Cache-Control', 'no-cache');
        // index.html também é guardado pelo app offline (service worker): precisa da CSP da página.
        if (file.endsWith('.html')) res.header('Content-Security-Policy', HTML_CSP);
      },
    });
  }
  const indexHtml = hasWeb && dist ? fs.readFileSync(path.join(dist, 'index.html')) : null;
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, async (req, reply) => {
    if (indexHtml && req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/health')) {
      // Arquivo estático existente? (ex.: /sw.js, /manifest.webmanifest)
      const clean = decodeURIComponent(req.url.split('?')[0] ?? '/');
      if (/^\/[A-Za-z0-9._-]+\.(js|webmanifest|png|svg|ico|txt|woff2)$/.test(clean) && dist && fs.existsSync(path.join(dist, clean))) {
        return reply.sendFile(clean.slice(1));
      }
      return reply.code(200).header('Content-Security-Policy', HTML_CSP).header('Cache-Control', 'no-cache')
        .type('text/html; charset=utf-8').send(indexHtml);
    }
    return reply.code(404).send({ error: 'not_found', message: 'Não encontrado' });
  });

  return app;
}

export { HTML_CSP };
