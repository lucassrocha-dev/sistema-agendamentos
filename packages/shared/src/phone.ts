// Normalização e validação de telefones (formato E.164) — usada no servidor E na interface.
// Por padrão só aceita celulares do Brasil (+55): o código vai por WhatsApp e números de
// outros países custam mais e são o alvo típico de fraude de envio em massa ("pumping").

// DDDs válidos no Brasil (Anatel).
const BR_DDD = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

export type PhoneResult =
  | { ok: true; e164: string; country: string }
  | { ok: false; reason: 'empty' | 'invalid' | 'not_mobile' | 'country_not_allowed' };

export const DEFAULT_COUNTRIES: readonly string[] = ['55'];

/**
 * Aceita o que a pessoa digitar ("(11) 98765-4321", "11987654321", "+55 11 98765 4321")
 * e devolve o número em E.164 ("+5511987654321") ou o motivo da recusa.
 */
export function normalizePhone(input: string, allowedCountries: readonly string[] = DEFAULT_COUNTRIES): PhoneResult {
  if (typeof input !== 'string') return { ok: false, reason: 'invalid' };
  const raw = input.trim();
  if (raw.length === 0) return { ok: false, reason: 'empty' };
  if (raw.length > 32 || !/^[+\d\s().-]+$/.test(raw)) return { ok: false, reason: 'invalid' };
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2); // prefixo internacional "00"
  else if (!hasPlus && (digits.length === 10 || digits.length === 11)) digits = `55${digits}`; // sem DDI: Brasil
  else if (!hasPlus && digits.length === 12 && digits.startsWith('0')) digits = `55${digits.slice(1)}`; // "0 11 9xxxx"

  if (digits.startsWith('55')) {
    if (!allowedCountries.includes('55')) return { ok: false, reason: 'country_not_allowed' };
    const rest = digits.slice(2);
    if (rest.length === 10) {
      // 8 dígitos: fixo (2–5) não recebe WhatsApp de forma confiável; celular antigo sem o 9 é recusado.
      return { ok: false, reason: 'not_mobile' };
    }
    if (rest.length !== 11) return { ok: false, reason: 'invalid' };
    const ddd = Number(rest.slice(0, 2));
    if (!BR_DDD.has(ddd)) return { ok: false, reason: 'invalid' };
    if (rest[2] !== '9') return { ok: false, reason: 'not_mobile' };
    return { ok: true, e164: `+55${rest}`, country: '55' };
  }

  // Outros países, só se a empresa liberou: validação genérica de E.164 (8 a 15 dígitos).
  const country = allowedCountries.find((c) => c !== '55' && digits.startsWith(c));
  if (!country) return { ok: false, reason: digits.length >= 8 ? 'country_not_allowed' : 'invalid' };
  if (digits.length < 8 || digits.length > 15 || digits[country.length] === '0') return { ok: false, reason: 'invalid' };
  return { ok: true, e164: `+${digits}`, country };
}

/** Exibição amigável: "+5511987654321" → "(11) 98765-4321". */
export function formatPhone(e164: string): string {
  const m = /^\+55(\d{2})(\d{5})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

/** Mascara para telas e logs: "+5511987654321" → "(11) 9••••-4321". */
export function maskPhone(e164: string): string {
  const m = /^\+55(\d{2})(\d)\d{4}(\d{4})$/.exec(e164);
  if (m) return `(${m[1]}) ${m[2]}••••-${m[3]}`;
  return e164.length > 6 ? `${e164.slice(0, 3)}••••${e164.slice(-3)}` : '••••';
}

export const PHONE_ERRORS: Record<Exclude<PhoneResult, { ok: true }>['reason'], string> = {
  empty: 'Digite seu número de celular com DDD.',
  invalid: 'Esse número não parece certo. Confira o DDD e os dígitos.',
  not_mobile: 'Use um número de celular (com o 9 na frente).',
  country_not_allowed: 'No momento só aceitamos celulares do Brasil.',
};
