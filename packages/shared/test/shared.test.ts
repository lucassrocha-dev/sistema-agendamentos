import { describe, it, expect } from 'vitest';
import { normalizePhone, formatPhone, maskPhone, zonedTimeToUtc, addDays, isValidDay, hhmmToMinutes, dayInTz, contrastRatio, readableOn, formatPrice } from '../src/index.ts';

describe('telefone', () => {
  it('aceita formatos comuns de celular brasileiro', () => {
    for (const s of ['11987654321', '(11) 98765-4321', '+55 11 98765-4321', '011 98765 4321', '0055 11 987654321', '+5511987654321']) {
      expect(normalizePhone(s), s).toEqual({ ok: true, e164: '+5511987654321', country: '55' });
    }
  });
  it('recusa fixo, DDD inexistente, lixo e estrangeiro (padrão só Brasil)', () => {
    expect(normalizePhone('1133334444')).toMatchObject({ ok: false, reason: 'not_mobile' });
    expect(normalizePhone('(10) 98765-4321')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(normalizePhone('11 88765-4321')).toMatchObject({ ok: false, reason: 'not_mobile' });
    expect(normalizePhone('abc')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(normalizePhone('')).toMatchObject({ ok: false, reason: 'empty' });
    expect(normalizePhone('+1 415 555 0100')).toMatchObject({ ok: false, reason: 'country_not_allowed' });
    expect(normalizePhone('1'.repeat(40))).toMatchObject({ ok: false });
  });
  it('outros países só quando liberados', () => {
    expect(normalizePhone('+351 912 345 678', ['55', '351'])).toEqual({ ok: true, e164: '+351912345678', country: '351' });
  });
  it('formata e mascara', () => {
    expect(formatPhone('+5511987654321')).toBe('(11) 98765-4321');
    expect(maskPhone('+5511987654321')).toBe('(11) 9••••-4321');
    expect(maskPhone('+351912345678')).not.toContain('2345');
  });
});

describe('datas no fuso da empresa', () => {
  it('converte horário local para UTC', () => {
    expect(zonedTimeToUtc('2026-12-15', 9 * 60, 'America/Sao_Paulo').toISOString()).toBe('2026-12-15T12:00:00.000Z');
    expect(zonedTimeToUtc('2026-07-01', 9 * 60, 'Europe/Lisbon').toISOString()).toBe('2026-07-01T08:00:00.000Z');
    expect(dayInTz(new Date('2026-12-15T02:00:00Z'), 'America/Sao_Paulo')).toBe('2026-12-14');
  });
  it('dias e horas válidos', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isValidDay('2026-02-29')).toBe(false);
    expect(isValidDay('2028-02-29')).toBe(true);
    expect(hhmmToMinutes('09:30')).toBe(570);
    expect(hhmmToMinutes('24:00')).toBe(1440);
    expect(hhmmToMinutes('25:00')).toBeNull();
  });
  it('preço em reais', () => {
    expect(formatPrice(4500).replace(/\s/g, ' ')).toBe('R$ 45,00');
  });
});

describe('contraste (acessibilidade do tema)', () => {
  it('escolhe texto legível sobre a cor da marca', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(readableOn('#7c3aed')).toBe('#ffffff');
    expect(readableOn('#f5d90a')).toBe('#111111');
  });
});
