// Testes de unidade da interface: tema por empresa (com valores inválidos ignorados), máscara do celular
// e o login por código recusando número inválido sem chamar a API.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_THEME } from '@agenda/shared';
import { resolveTheme, themeStyle } from './theme.ts';
import { formatTyping, PhoneLogin } from './ui.tsx';
import { icsEscape } from './booking.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('tema por empresa', () => {
  it('usa o padrão quando não há tema', () => {
    expect(resolveTheme(undefined)).toEqual(DEFAULT_THEME);
  });
  it('ignora cores e opções inválidas (não deixa CSS arbitrário entrar)', () => {
    const t = resolveTheme({ primary: 'red; background:url(x)', accent: '#12345', font: 'comic' as never, radius: 'pill' as never, mode: 'dim' as never });
    expect(t.primary).toBe(DEFAULT_THEME.primary);
    expect(t.accent).toBe(DEFAULT_THEME.accent);
    expect(t.font).toBe(DEFAULT_THEME.font);
    expect(t.radius).toBe(DEFAULT_THEME.radius);
    expect(t.mode).toBe(DEFAULT_THEME.mode);
  });
  it('escolhe texto legível sobre a cor da marca', () => {
    expect((themeStyle({ primary: '#ffeb3b' }) as Record<string, string>)['--on-brand']).toBe('#111111');
    expect((themeStyle({ primary: '#1a237e' }) as Record<string, string>)['--on-brand']).toBe('#ffffff');
  });
});

describe('máscara do celular', () => {
  it('formata enquanto digita e limita a 11 dígitos', () => {
    expect(formatTyping('1')).toBe('(1');
    expect(formatTyping('11987')).toBe('(11) 987');
    expect(formatTyping('11987654321999')).toBe('(11) 98765-4321');
    expect(formatTyping('abc')).toBe('');
  });
});

describe('login por código', () => {
  afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });

  it('recusa número inválido sem pedir código à API', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    const el = document.createElement('div'); document.body.append(el);
    const root = createRoot(el);
    await act(async () => { root.render(<PhoneLogin slug="x" purpose="customer" onDone={() => undefined} />); });
    const input = el.querySelector<HTMLInputElement>('#phone')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '1234');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(el.querySelector('#phone-err')?.textContent).toBeTruthy();
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes('/auth/code'))).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe('arquivo de calendário (.ics)', () => {
  it('quebra de linha em qualquer forma não cria linha nova (revisão R7)', () => {
    for (const evil of ['x\rATTACH:http://evil', 'x\nATTACH:http://evil', 'x\r\nATTACH:http://evil']) {
      const out = icsEscape(evil);
      expect(out).not.toMatch(/[\r\n]/);
      expect(out).toBe('x\\nATTACH:http://evil');
    }
    expect(icsEscape('a,b;c\\')).toBe('a\\,b\\;c\\\\');
    expect(icsEscape('x\u2028y\u2029z')).toBe('xyz');
  });
});
