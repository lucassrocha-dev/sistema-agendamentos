// Bolha dos toques: nasce no elemento tocado, some sozinha, respeita "menos movimento" e botões desativados.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRipple } from './ripple.ts';

function setMotion(reduce: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({ matches: reduce }) as unknown as typeof window.matchMedia;
}
const tap = (el: Element, x = 10, y = 10) =>
  el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y }));

let off: () => void = () => {};
afterEach(() => { off(); document.body.innerHTML = ''; vi.useRealTimers(); });

describe('bolha nos toques', () => {
  it('cria a bolha dentro do botão tocado (mesmo tocando no texto dentro dele) e a remove depois', () => {
    vi.useFakeTimers();
    setMotion(false); off = installRipple();
    document.body.innerHTML = '<button type="button"><span id="t">Agendar</span></button>';
    tap(document.getElementById('t')!);
    const btn = document.querySelector('button')!;
    expect(btn.querySelectorAll('.ripple')).toHaveLength(1);
    expect(btn.querySelector('.ripple')!.getAttribute('aria-hidden')).toBe('true');
    expect(btn.style.overflow).toBe('hidden');
    vi.advanceTimersByTime(1000);
    expect(btn.querySelectorAll('.ripple')).toHaveLength(0);
  });

  it('funciona em links, opções e abas', () => {
    setMotion(false); off = installRipple();
    document.body.innerHTML = '<a href="/x">x</a><div role="radio" aria-checked="false">9h</div><div role="tab">Agenda</div>';
    for (const el of document.body.children) tap(el);
    expect(document.querySelectorAll('.ripple')).toHaveLength(3);
  });

  it('não aparece em botão desativado, em texto comum nem para quem pediu menos movimento', () => {
    setMotion(false); off = installRipple();
    document.body.innerHTML = '<button disabled>x</button><p>texto</p>';
    tap(document.querySelector('button')!); tap(document.querySelector('p')!);
    expect(document.querySelectorAll('.ripple')).toHaveLength(0);
    off();

    setMotion(true); off = installRipple();
    document.body.innerHTML = '<button>x</button>';
    tap(document.querySelector('button')!);
    expect(document.querySelectorAll('.ripple')).toHaveLength(0);
  });
});
