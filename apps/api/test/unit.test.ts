// Testes de unidade: criptografia, anti-robô, horários, TOTP, imagem, provedor do WhatsApp e configuração.
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { parseKeyring, seal, open, randomDigits } from '../src/crypto.ts';
import { issueChallenge, checkSolution, solve, leadingZeroBits } from '../src/pow.ts';
import { computeSlots } from '../src/slots.ts';
import { checkTotp, newTotpSecret, totpNow, newRecoveryCodes, hashRecoveryCode } from '../src/security.ts';
import { sniffImage } from '../src/routes/admin.ts';
import { MetaCloudWhatsApp } from '../src/whatsapp.ts';
import { loadConfig } from '../src/config.ts';

const k32 = () => crypto.randomBytes(32).toString('base64');
const baseEnv = () => ({
  NODE_ENV: 'test', DATABASE_URL: 'postgres://x:y@127.0.0.1/z', DATA_KEYS: `k1:${k32()}`, LOOKUP_KEY: k32(), OTP_PEPPER: k32(),
  AUDIT_HMAC_KEY: k32(), POW_KEY: k32(), BACKUP_KEY: k32(),
});

describe('criptografia', () => {
  const kr = parseKeyring(`k1:${k32()},k2:${k32()}`, 'k2');
  it('cifra e decifra; AAD diferente ou dado adulterado falham', () => {
    const s = seal(kr, '+5511999990000', 'customer-phone|t1');
    expect(s.startsWith('k2.')).toBe(true);
    expect(open(kr, s, 'customer-phone|t1')).toBe('+5511999990000');
    expect(() => open(kr, s, 'customer-phone|t2')).toThrow();
    const raw = Buffer.from(s.slice(3), 'base64'); raw[raw.length - 1]! ^= 1;
    expect(() => open(kr, `k2.${raw.toString('base64')}`, 'customer-phone|t1')).toThrow();
  });
  it('rotação: dado cifrado com a chave antiga continua legível', () => {
    const k1 = k32();
    const old = seal(parseKeyring(`k1:${k1}`, 'k1'), 'x', 'a');
    expect(open(parseKeyring(`k1:${k1},k2:${k32()}`, 'k2'), old, 'a')).toBe('x');
  });
  it('recusa chaves de tamanho errado e ids duplicados', () => {
    expect(() => parseKeyring('k1:abc', 'k1')).toThrow();
    const k = k32();
    expect(() => parseKeyring(`k1:${k},k1:${k}`, 'k1')).toThrow();
  });
  it('códigos de 6 dígitos são uniformes (sem viés grosseiro)', () => {
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 2000; i++) for (const d of randomDigits(6)) counts[Number(d)]++;
    for (const c of counts) expect(c).toBeGreaterThan(1000);
  });
});

describe('anti-robô (prova de trabalho)', () => {
  const key = crypto.randomBytes(32);
  it('aceita solução válida e recusa adulterações', () => {
    const c = issueChallenge(key, 8, 60_000);
    const nonce = solve(c.challenge, 8);
    expect(checkSolution(key, 8, c.challenge, nonce).ok).toBe(true);
    expect(checkSolution(crypto.randomBytes(32), 8, c.challenge, nonce)).toMatchObject({ ok: false, reason: 'bad_signature' });
    const lower = c.challenge.replace(/\.8\./, '.1.');
    expect(checkSolution(key, 8, lower, nonce).ok).toBe(false);
    expect(checkSolution(key, 8, c.challenge, nonce, Date.now() + 120_000)).toMatchObject({ ok: false, reason: 'expired' });
    expect(checkSolution(key, 12, c.challenge, nonce)).toMatchObject({ ok: false, reason: 'weak' });
    expect(checkSolution(key, 8, c.challenge, 'abc')).toMatchObject({ ok: false, reason: 'malformed' });
  });
  it('conta bits zerados corretamente', () => {
    expect(leadingZeroBits(Buffer.from([0, 0x0f]))).toBe(12);
    expect(leadingZeroBits(Buffer.from([0x80]))).toBe(0);
  });
});

describe('cálculo de horários livres', () => {
  const now = new Date('2026-12-14T12:00:00Z'); // 09:00 em São Paulo
  const pro = { id: 'p1', hours: [{ weekday: 2, startMin: 540, endMin: 720 }] }; // terça 09–12
  const base = { tz: 'America/Sao_Paulo', stepMin: 30, minNoticeMin: 0, maxDaysAhead: 30, durationMin: 60, now, fromDay: '2026-12-15', days: 1, pros: [pro], busy: [] };
  it('respeita expediente, duração e passo', () => {
    const r = computeSlots(base);
    expect(r['2026-12-15']!.map((s) => s.time)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00']);
    expect(r['2026-12-15']![0]!.startsAt).toBe('2026-12-15T12:00:00.000Z');
  });
  it('remove horários ocupados e folgas da empresa', () => {
    const r = computeSlots({ ...base, busy: [
      { professionalId: 'p1', start: new Date('2026-12-15T13:00:00Z'), end: new Date('2026-12-15T14:00:00Z') },
      { professionalId: null, start: new Date('2026-12-15T14:30:00Z'), end: new Date('2026-12-15T15:00:00Z') },
    ] });
    expect(r['2026-12-15']!.map((s) => s.time)).toEqual(['09:00']);
  });
  it('respeita antecedência mínima e limite de dias', () => {
    const r = computeSlots({ ...base, fromDay: '2026-12-15', now: new Date('2026-12-15T12:10:00Z'), minNoticeMin: 60 });
    expect(r['2026-12-15']![0]!.time).toBe('10:30');
    expect(computeSlots({ ...base, maxDaysAhead: 0 })['2026-12-15']).toEqual([]);
  });
  it('agrega profissionais no mesmo horário ("sem preferência")', () => {
    const r = computeSlots({ ...base, pros: [pro, { id: 'p2', hours: pro.hours }] });
    expect(r['2026-12-15']![0]!.professionalIds).toEqual(['p1', 'p2']);
  });
  it('lida com horário de verão (fuso com DST)', () => {
    // 2026-03-08: Nova York adianta 1 h às 02:00.
    const r = computeSlots({ ...base, tz: 'America/New_York', now: new Date('2026-03-01T00:00:00Z'), fromDay: '2026-03-08',
      pros: [{ id: 'p', hours: [{ weekday: 0, startMin: 540, endMin: 600 }] }] });
    expect(r['2026-03-08']![0]!.startsAt).toBe('2026-03-08T13:00:00.000Z'); // 09:00 EDT = 13:00 UTC
  });
});

describe('TOTP e códigos de recuperação', () => {
  it('aceita o código atual e recusa replay do mesmo passo', () => {
    const s = newTotpSecret();
    const step = checkTotp(s, totpNow(s), 0);
    expect(step).not.toBeNull();
    expect(checkTotp(s, totpNow(s), step!)).toBeNull();
    expect(checkTotp(s, '12345', 0)).toBeNull();
  });
  it('códigos de recuperação são únicos e normalizados no hash', () => {
    const c = newRecoveryCodes();
    expect(new Set(c).size).toBe(8);
    expect(hashRecoveryCode(c[0]!.toLowerCase())).toBe(hashRecoveryCode(c[0]!));
  });
});

describe('upload de logo: conteúdo real', () => {
  it('reconhece PNG/JPEG/WebP e recusa SVG/HTML', () => {
    expect(sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).toBe('image/png');
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg onload="alert(1)"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('<html><script>'))).toBeNull();
  });
});

describe('provedor WhatsApp Cloud API (sem rede: fetch falso)', () => {
  const cfg = { provider: 'meta' as const, phoneNumberId: '123456789', accessToken: 'TOKEN_FALSO', templateName: 'codigo_de_acesso', templateLang: 'pt_BR', apiVersion: 'v23.0' };
  it('monta a requisição do template de autenticação para o host fixo', async () => {
    const calls: { url: string; init: { headers: Record<string, string>; body: string; redirect: string } }[] = [];
    const wa = new MetaCloudWhatsApp(cfg, async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; });
    await wa.sendAuthCode('+5511987654321', '123456');
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v23.0/123456789/messages');
    expect(calls[0]!.init.redirect).toBe('error');
    const body = JSON.parse(calls[0]!.init.body);
    expect(body.to).toBe('5511987654321');
    expect(body.template.name).toBe('codigo_de_acesso');
    expect(body.template.components[0].parameters[0].text).toBe('123456');
  });
  it('erro do provedor vira exceção; parâmetros inválidos são recusados antes do envio', async () => {
    const wa = new MetaCloudWhatsApp(cfg, async () => ({ ok: false, status: 400 }));
    await expect(wa.sendAuthCode('+5511987654321', '123456')).rejects.toThrow('400');
    await expect(wa.sendAuthCode('5511987654321', '123456')).rejects.toThrow();
    await expect(new MetaCloudWhatsApp({ ...cfg, phoneNumberId: '../evil' }, async () => ({ ok: true, status: 200 })).sendAuthCode('+5511987654321', '123456')).rejects.toThrow();
  });
});

describe('configuração', () => {
  it('produção recusa o WhatsApp simulado e origem sem https', () => {
    expect(() => loadConfig({ ...baseEnv(), NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://a.com' })).toThrow(/simulado/);
    expect(() => loadConfig({ ...baseEnv(), NODE_ENV: 'production', WHATSAPP_PROVIDER: 'meta', WHATSAPP_PHONE_NUMBER_ID: '12345', WHATSAPP_ACCESS_TOKEN: 't', PUBLIC_ORIGIN: 'http://a.com' })).toThrow(/https/);
  });
  it('recusa chave ausente ou curta e token de métricas fraco', () => {
    expect(() => loadConfig({ ...baseEnv(), OTP_PEPPER: '' })).toThrow(/OTP_PEPPER/);
    expect(() => loadConfig({ ...baseEnv(), LOOKUP_KEY: 'curta' })).toThrow(/LOOKUP_KEY/);
    expect(() => loadConfig({ ...baseEnv(), METRICS_TOKEN: 'abc' })).toThrow(/METRICS_TOKEN/);
  });
});
