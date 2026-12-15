// Login sem senha: código de 6 dígitos enviado por WhatsApp.
// Regras do projeto: validade 5 min, no máx. 5 tentativas, uso único, guardado só como hash
// (HMAC com "pepper" do servidor: um vazamento do banco não permite testar os 10^6 códigos offline),
// limites por número, por IP, por empresa e global, só celulares do Brasil por padrão.
import crypto from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Config } from './config.ts';
import { hmac, randomDigits, safeEqual } from './crypto.ts';
import { HttpError } from './http.ts';
import { withPlatform, withTenant, type Db, type Tx } from './db/pool.ts';
import type { WhatsAppProvider } from './whatsapp.ts';

export type Purpose = 'customer' | 'staff';

/** Índice cego do telefone dentro de uma empresa (empresas diferentes → valores diferentes). */
export const phoneHashFor = (cfg: Config, tenantId: string, e164: string): string => hmac(cfg.lookupKey, `phone|${tenantId}|${e164}`);
/** Índice cego global do telefone (só para limites entre empresas). */
const phoneGlobalHash = (cfg: Config, e164: string): string => hmac(cfg.lookupKey, `phone-global|${e164}`);
/**
 * Chave de limite por IP. IPv6: o bloco /64 inteiro conta como um só (uma pessoa recebe um /64 e pode trocar
 * de endereço à vontade dentro dele). IPv4 mapeado em IPv6 (::ffff:a.b.c.d) vira o IPv4.
 */
export function ipLimitKey(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!ip.includes(':')) return ip;
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (hexMapped) {
    const a = parseInt(hexMapped[1]!, 16); const b = parseInt(hexMapped[2]!, 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return ipv6Prefix(ip, 4, 64);
}

function ipv6Prefix(ip: string, groupsKept: number, bits: number): string {
  const [head = '', tail = ''] = ip.toLowerCase().split('%')[0]!.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, groupsKept).map((g) => (g || '0').replace(/^0+(?=.)/, '')).join(':')}::/${bits}`;
}

/** Bloco IPv6 /48 (o que um provedor costuma entregar a um cliente inteiro). null para IPv4. */
export function ipBlock48Key(ip: string): string | null {
  const k = ipLimitKey(ip);
  return k.endsWith('::/64') ? ipv6Prefix(ip, 3, 48) : null;
}
export const ipHashFor = (cfg: Config, ip: string): string => hmac(cfg.lookupKey, `ip|${ipLimitKey(ip)}`);

/**
 * Dificuldade do desafio anti-robô para este IP: sobe com o número de códigos pedidos na última hora pelo
 * mesmo bloco (+2 a partir de 3 pedidos, +4 a partir de 6). Uma pessoa comum nem percebe; quem dispara em
 * massa paga cada vez mais processamento.
 */
export async function powDifficultyFor(db: Db, cfg: Config, ip: string): Promise<number> {
  const n = await withPlatform(db, (tx) => countEvents(tx, 'otp_ip', ipHashFor(cfg, ip), HOUR));
  const bump = n >= 6 ? 4 : n >= 3 ? 2 : 0;
  return Math.min(24, cfg.pow.difficulty + bump);
}
const codeHash = (cfg: Config, challengeId: string, code: string): string => hmac(cfg.otpPepper, `otp|${challengeId}|${code}`);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function countEvents(tx: Tx, kind: string, key: string, sinceMs: number): Promise<number> {
  const r = await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM rate_events
      WHERE kind = ${kind} AND key_hash = ${key} AND created_at > now() - make_interval(secs => ${sinceMs / 1000})`);
  return Number(r.rows[0]?.n ?? 0);
}

function sqlState(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const c = e?.cause?.code ?? e?.code;
  return typeof c === 'string' ? c : undefined;
}

function tooMany(retryAfterS: number, message = 'Muitos pedidos de código. Tente novamente mais tarde.') {
  return new HttpError(429, 'rate_limited', message, { retryAfter: Math.max(1, Math.ceil(retryAfterS)) });
}

export interface RequestCodeInput {
  tenant: { id: string; otpDailyBudget: number };
  e164: string;
  purpose: Purpose;
  ip: string;
  /** Chamado quando o envio em segundo plano (equipe) falha. Não recebe o número nem o código. */
  onSendError?: (err: unknown) => void;
  /** Para equipe: só envia se o número pertence a alguém da equipe (resposta idêntica nos dois casos). */
  staffExists?: (tx: Tx, phoneHash: string) => Promise<boolean>;
}

export interface RequestCodeResult { expiresInS: number; resendInS: number; devCode?: string; delivered: boolean }

/** Envios em segundo plano ainda em andamento (o servidor espera por eles ao desligar). */
const pendingSends = new Set<Promise<unknown>>();
export async function waitPendingSends(timeoutMs = 10_000): Promise<void> {
  if (pendingSends.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...pendingSends]),
    new Promise((r) => { timer = setTimeout(r, timeoutMs); }),
  ]);
  clearTimeout(timer);
}

export async function requestCode(db: Db, cfg: Config, provider: WhatsAppProvider, input: RequestCodeInput): Promise<RequestCodeResult> {
  const ipHash = ipHashFor(cfg, input.ip);
  const pg = phoneGlobalHash(cfg, input.e164);
  const ph = phoneHashFor(cfg, input.tenant.id, input.e164);

  const coolKey = `${input.tenant.id}|${input.purpose}|${ph}`;
  const b48 = ipBlock48Key(input.ip);
  const block48 = b48 ? hmac(cfg.lookupKey, `ip48|${b48}`) : null;

  // 1) Limites globais (entre empresas): espera de reenvio, IP, número e teto diário da plataforma.
  await withPlatform(db, async (tx) => {
    // Espera curta pela trava: com muitos pedidos ao mesmo tempo, desiste com 503 em vez de prender conexões
    // do banco (o resto do sistema — horários, agendamento — continua respondendo).
    await tx.execute(sql`SELECT set_config('lock_timeout', ${`${cfg.otp.lockWaitMs}ms`}, true)`);
    try {
      // Ordem fixa das travas (evita deadlock). A do teto global impede estouro com pedidos simultâneos.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('otp-all'))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'otp-ip:' + ipHash}))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'otp-phone:' + pg}))`);
    } catch (err) {
      if (sqlState(err) === '55P03') throw new HttpError(503, 'service_busy', 'Muita gente pedindo código agora. Tente de novo em instantes.', { retryAfter: 5 });
      throw err;
    }
    // Espera entre pedidos do mesmo número nesta empresa, conferida sob a trava do número e ANTES de gastar
    // cota: insistir (mesmo com pedidos simultâneos) não deixa a pessoa bloqueada por 1 hora.
    const lastCool = (await tx.execute<{ at: Date }>(sql`SELECT max(created_at) AS at FROM rate_events
        WHERE kind = 'otp_cool' AND key_hash = ${coolKey} AND created_at > now() - make_interval(secs => ${cfg.otp.resendCooldownMs / 1000})`)).rows[0]?.at;
    if (lastCool) throw tooMany((cfg.otp.resendCooldownMs - (Date.now() - new Date(lastCool).getTime())) / 1000, 'Aguarde um pouquinho antes de pedir outro código.');
    if (await countEvents(tx, 'otp_all', 'all', DAY) >= cfg.otp.globalDaily) {
      throw new HttpError(503, 'service_busy', 'Não conseguimos enviar códigos agora. Tente novamente mais tarde.', { retryAfter: 3600 });
    }
    if (await countEvents(tx, 'otp_ip', ipHash, HOUR) >= cfg.otp.perIpHour) throw tooMany(HOUR / 1000);
    if (await countEvents(tx, 'otp_ip', ipHash, DAY) >= cfg.otp.perIpDay) throw tooMany(DAY / 1000);
    // Bloco IPv6 maior (/48): quem tem um /48 tem 65 mil blocos /64; o limite agregado (maior) vale para todos eles.
    if (block48 && await countEvents(tx, 'otp_ip48', block48, HOUR) >= cfg.otp.perBlockHour) throw tooMany(HOUR / 1000);
    if (await countEvents(tx, 'otp_phone', pg, HOUR) >= cfg.otp.perPhoneHour) throw tooMany(HOUR / 1000);
    if (await countEvents(tx, 'otp_phone', pg, DAY) >= cfg.otp.perPhoneDay) throw tooMany(DAY / 1000);
    // Conta a tentativa antes de enviar: falha no envio também consome cota (não dá para "testar de graça").
    await tx.execute(sql`INSERT INTO rate_events (kind, key_hash) VALUES ('otp_ip', ${ipHash}), ('otp_phone', ${pg}), ('otp_all', 'all'), ('otp_cool', ${coolKey})`);
    if (block48) await tx.execute(sql`INSERT INTO rate_events (kind, key_hash) VALUES ('otp_ip48', ${block48})`);
  });

  // 2) Limites da empresa + criação do desafio.
  const id = crypto.randomUUID();
  const code = randomDigits(6);
  const shouldSend = await withTenant(db, input.tenant.id, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'otp-tenant:' + input.tenant.id}))`);
    await assertCooldown(tx, cfg, input.tenant.id, ph, input.purpose); // de novo, agora sob a trava
    const used = await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM otp_challenges
        WHERE tenant_id = ${input.tenant.id} AND sent AND created_at > now() - interval '1 day'`);
    if (Number(used.rows[0]?.n ?? 0) >= input.tenant.otpDailyBudget) {
      throw new HttpError(503, 'service_busy', 'Não conseguimos enviar códigos agora. Tente novamente mais tarde.', { retryAfter: 3600 });
    }
    const send = input.purpose === 'customer' || (input.staffExists ? await input.staffExists(tx, ph) : false);
    // Só o código mais recente vale.
    await tx.execute(sql`UPDATE otp_challenges SET consumed_at = now()
        WHERE tenant_id = ${input.tenant.id} AND phone_hash = ${ph} AND purpose = ${input.purpose} AND consumed_at IS NULL`);
    await tx.execute(sql`INSERT INTO otp_challenges (id, tenant_id, phone_hash, purpose, code_hash, sent, expires_at, ip_hash)
        VALUES (${id}, ${input.tenant.id}, ${ph}, ${input.purpose}, ${codeHash(cfg, id, code)}, ${send},
                now() + make_interval(secs => ${cfg.otp.ttlMs / 1000}), ${ipHash})`);
    return send;
  });

  // Falha ou demora no envio: o código deixa de valer, mas CONTINUA contando no orçamento da empresa
  // (o provedor pode ter aceitado e cobrado a mensagem antes do erro/tempo esgotado).
  const invalidate = () => withTenant(db, input.tenant.id, (tx) => tx.execute(sql`UPDATE otp_challenges SET consumed_at = now() WHERE id = ${id}`));
  if (shouldSend && input.purpose === 'staff') {
    // Equipe: envia em segundo plano. A resposta sai no mesmo tempo e com o mesmo resultado para quem é e para
    // quem não é da equipe (não dá para descobrir quem tem acesso ao painel pelo tempo ou por erro de envio).
    const p = provider.sendAuthCode(input.e164, code).catch((err: unknown) => {
      input.onSendError?.(err);
      return invalidate().catch(() => undefined);
    }).finally(() => pendingSends.delete(p));
    pendingSends.add(p);
  } else if (shouldSend) {
    try {
      await provider.sendAuthCode(input.e164, code);
    } catch {
      await invalidate();
      throw new HttpError(502, 'send_failed', 'Não conseguimos enviar o código pelo WhatsApp. Confira o número e tente de novo.');
    }
  }
  const result: RequestCodeResult = { expiresInS: cfg.otp.ttlMs / 1000, resendInS: cfg.otp.resendCooldownMs / 1000, delivered: shouldSend };
  // Só no modo simulado e fora de produção: mostra o código para quem está testando.
  if (shouldSend && provider.name === 'simulated' && cfg.env !== 'production') result.devCode = code;
  return result;
}

async function assertCooldown(tx: Tx, cfg: Config, tenantId: string, ph: string, purpose: Purpose) {
  const last = await tx.execute<{ created_at: Date }>(sql`SELECT created_at FROM otp_challenges
      WHERE tenant_id = ${tenantId} AND phone_hash = ${ph} AND purpose = ${purpose}
      ORDER BY created_at DESC LIMIT 1`);
  const lastAt = last.rows[0]?.created_at;
  if (lastAt) {
    const wait = cfg.otp.resendCooldownMs - (Date.now() - new Date(lastAt).getTime());
    if (wait > 0) throw tooMany(wait / 1000, 'Aguarde um pouquinho antes de pedir outro código.');
  }
}

export type VerifyResult = { ok: true; phoneHash: string } | { ok: false; remaining: number };

/** Confere o código. Atômico: incrementa tentativas e consome numa única linha por vez (sem corrida). */
export async function verifyCode(db: Db, cfg: Config, tenantId: string, e164: string, purpose: Purpose, code: string): Promise<VerifyResult> {
  const ph = phoneHashFor(cfg, tenantId, e164);
  return withTenant(db, tenantId, async (tx) => {
    const r = await tx.execute<{ id: string; code_hash: string; attempts: number }>(sql`
        UPDATE otp_challenges SET attempts = attempts + 1
        WHERE id = (SELECT id FROM otp_challenges
                    WHERE tenant_id = ${tenantId} AND phone_hash = ${ph} AND purpose = ${purpose}
                      AND consumed_at IS NULL AND expires_at > now()
                    ORDER BY created_at DESC LIMIT 1)
          AND attempts < ${cfg.otp.maxAttempts}
        RETURNING id, code_hash, attempts`);
    const row = r.rows[0];
    if (!row) return { ok: false, remaining: 0 };
    if (!/^\d{6}$/.test(code) || !safeEqual(codeHash(cfg, row.id, code), row.code_hash)) {
      const remaining = cfg.otp.maxAttempts - row.attempts;
      if (remaining <= 0) await tx.execute(sql`UPDATE otp_challenges SET consumed_at = now() WHERE id = ${row.id}`);
      return { ok: false, remaining };
    }
    const used = await tx.execute(sql`UPDATE otp_challenges SET consumed_at = now() WHERE id = ${row.id} AND consumed_at IS NULL RETURNING id`);
    return used.rows.length === 1 ? { ok: true, phoneHash: ph } : { ok: false, remaining: 0 };
  });
}
