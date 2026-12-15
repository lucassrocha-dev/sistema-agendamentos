// Configuração lida do ambiente e validada na partida. Erro de configuração = o servidor não sobe.
import path from 'node:path';
import { parseKeyring, type Keyring } from './crypto.ts';

export interface Config {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  publicOrigin: string;
  databaseUrl: string;
  trustProxy: string | false;
  keyring: Keyring;
  lookupKey: Buffer;
  otpPepper: Buffer;
  auditKey: Buffer;
  powKey: Buffer;
  backupKey: Buffer;
  auditAnchorFile: string | null;
  metricsToken: string | null;
  logLevel: string;
  webDist: string | null;
  whatsapp: {
    provider: 'simulated' | 'meta';
    phoneNumberId: string;
    accessToken: string;
    templateName: string;
    templateLang: string;
    apiVersion: string;
  };
  otp: {
    ttlMs: number; maxAttempts: number; resendCooldownMs: number;
    lockWaitMs: number;
    perPhoneHour: number; perPhoneDay: number; perIpHour: number; perIpDay: number; perBlockHour: number; globalDaily: number;
  };
  pow: { difficulty: number; ttlMs: number };
  maxCustomerCancelsPerDay: number;
  session: { customerIdleMs: number; customerAbsMs: number; staffIdleMs: number; staffAbsMs: number; preMfaMs: number };
  limits: { globalPerMin: number; jsonBytes: number; logoBytes: number; bannerBytes: number };
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function key32(name: string, v: string | undefined): Buffer {
  if (!v) throw new Error(`Variável obrigatória ausente: ${name}`);
  const b = Buffer.from(v, 'base64');
  if (b.length !== 32) throw new Error(`${name} deve ter 32 bytes em base64`);
  return b;
}

function int(v: string | undefined, def: number, min: number, max: number, name: string): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} fora do intervalo ${min}..${max}`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const mode = (env.NODE_ENV ?? 'development') as Config['env'];
  if (!['development', 'test', 'production'].includes(mode)) throw new Error('NODE_ENV inválido');
  if (!env.DATABASE_URL) throw new Error('Variável obrigatória ausente: DATABASE_URL');
  const provider = (env.WHATSAPP_PROVIDER ?? 'simulated') as Config['whatsapp']['provider'];
  if (!['simulated', 'meta'].includes(provider)) throw new Error('WHATSAPP_PROVIDER deve ser simulated ou meta');
  if (mode === 'production' && provider === 'simulated') {
    throw new Error('Em produção o provedor de WhatsApp não pode ser o simulado (ele devolve o código na resposta)');
  }
  if (provider === 'meta' && (!/^\d{5,20}$/.test(env.WHATSAPP_PHONE_NUMBER_ID ?? '') || !env.WHATSAPP_ACCESS_TOKEN)) {
    throw new Error('WHATSAPP_PHONE_NUMBER_ID e WHATSAPP_ACCESS_TOKEN são obrigatórios para o provedor meta');
  }
  const publicOrigin = env.PUBLIC_ORIGIN ?? 'http://localhost:5173';
  const o = new URL(publicOrigin);
  if (o.origin !== publicOrigin) throw new Error('PUBLIC_ORIGIN deve ser só a origem (ex.: https://agenda.exemplo.com)');
  if (mode === 'production' && o.protocol !== 'https:') throw new Error('Em produção PUBLIC_ORIGIN deve usar https');

  const metricsToken = env.METRICS_TOKEN ? env.METRICS_TOKEN : null;
  if (metricsToken && metricsToken.length < 24) throw new Error('METRICS_TOKEN deve ter ao menos 24 caracteres');

  return {
    env: mode,
    host: env.HOST ?? '127.0.0.1',
    port: int(env.PORT, 3300, 0, 65535, 'PORT'),
    publicOrigin,
    databaseUrl: env.DATABASE_URL,
    trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY : false,
    keyring: parseKeyring(env.DATA_KEYS, env.DATA_ACTIVE_KEY),
    lookupKey: key32('LOOKUP_KEY', env.LOOKUP_KEY),
    otpPepper: key32('OTP_PEPPER', env.OTP_PEPPER),
    auditKey: key32('AUDIT_HMAC_KEY', env.AUDIT_HMAC_KEY),
    powKey: key32('POW_KEY', env.POW_KEY),
    backupKey: key32('BACKUP_KEY', env.BACKUP_KEY),
    auditAnchorFile: env.AUDIT_ANCHOR_FILE ? path.resolve(env.AUDIT_ANCHOR_FILE) : null,
    metricsToken,
    logLevel: env.LOG_LEVEL ?? (mode === 'test' ? 'silent' : 'info'),
    webDist: env.WEB_DIST === '' ? null : path.resolve(env.WEB_DIST ?? '../web/dist'),
    whatsapp: {
      provider,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID ?? '',
      accessToken: env.WHATSAPP_ACCESS_TOKEN ?? '',
      templateName: env.WHATSAPP_TEMPLATE_NAME ?? 'codigo_de_acesso',
      templateLang: env.WHATSAPP_TEMPLATE_LANG ?? 'pt_BR',
      apiVersion: env.WHATSAPP_API_VERSION ?? 'v23.0',
    },
    otp: {
      ttlMs: 5 * MIN, maxAttempts: 5, resendCooldownMs: int(env.OTP_RESEND_COOLDOWN_S, 60, 0, 3600, 'OTP_RESEND_COOLDOWN_S') * 1000,
      lockWaitMs: int(env.OTP_LOCK_WAIT_MS, 1500, 100, 4000, 'OTP_LOCK_WAIT_MS'),
      perPhoneHour: int(env.OTP_PER_PHONE_HOUR, 5, 1, 100, 'OTP_PER_PHONE_HOUR'),
      perPhoneDay: int(env.OTP_PER_PHONE_DAY, 10, 1, 500, 'OTP_PER_PHONE_DAY'),
      perIpHour: int(env.OTP_PER_IP_HOUR, 10, 1, 10000, 'OTP_PER_IP_HOUR'),
      perIpDay: int(env.OTP_PER_IP_DAY, 30, 1, 100000, 'OTP_PER_IP_DAY'),
      perBlockHour: int(env.OTP_PER_BLOCK48_HOUR, 30, 1, 100000, 'OTP_PER_BLOCK48_HOUR'),
      globalDaily: int(env.OTP_GLOBAL_DAILY, 2000, 1, 10_000_000, 'OTP_GLOBAL_DAILY'),
    },
    pow: { difficulty: int(env.POW_DIFFICULTY, 16, 0, 24, 'POW_DIFFICULTY'), ttlMs: 5 * MIN },
    maxCustomerCancelsPerDay: int(env.MAX_CUSTOMER_CANCELS_DAY, 6, 1, 1000, 'MAX_CUSTOMER_CANCELS_DAY'),
    session: { customerIdleMs: 30 * DAY, customerAbsMs: 90 * DAY, staffIdleMs: 60 * MIN, staffAbsMs: 12 * 60 * MIN, preMfaMs: 10 * MIN },
    limits: { globalPerMin: int(env.RATE_GLOBAL_PER_MIN, 300, 10, 100000, 'RATE_GLOBAL_PER_MIN'), jsonBytes: 64 * 1024, logoBytes: 256 * 1024, bannerBytes: 1536 * 1024 },
  };
}
