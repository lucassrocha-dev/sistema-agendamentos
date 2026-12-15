// Efeito "bolha" em todo toque: um círculo nasce do ponto tocado e se espalha, na cor do próprio texto do
// elemento (fica claro num botão escuro e escuro num cartão claro — sempre combinando com a marca da empresa).
// Um único ouvinte no documento cobre botões, links, opções e abas de todas as telas, inclusive as futuras.
// Quem pediu "menos movimento" no aparelho não vê a bolha.
const TARGETS = 'button, a[href], [role="button"], [role="radio"], [role="tab"], [role="checkbox"], [role="switch"], label[data-ripple]';

export function installRipple(doc: Document = document): () => void {
  const reduce = doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onDown = (e: PointerEvent) => {
    if (reduce?.matches || e.button !== 0) return;
    const host = (e.target as Element | null)?.closest<HTMLElement>(TARGETS);
    if (!host || host.matches(':disabled, [aria-disabled="true"], [data-no-ripple]')) return;
    const view = doc.defaultView!;
    const cs = view.getComputedStyle(host);
    // Só ajusta o que é preciso para conter a bolha, sem mudar elementos já posicionados.
    if (cs.display === 'inline') host.style.display = 'inline-block'; // link de texto: precisa de caixa para conter a bolha
    if (cs.position === 'static') host.style.position = 'relative';
    if (cs.overflow === 'visible') host.style.overflow = 'hidden';
    host.style.isolation = 'isolate';
    const r = host.getBoundingClientRect();
    const size = Math.hypot(Math.max(e.clientX - r.left, r.right - e.clientX), Math.max(e.clientY - r.top, r.bottom - e.clientY)) * 2;
    const dot = doc.createElement('span');
    dot.className = 'ripple';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.width = dot.style.height = `${size}px`;
    dot.style.left = `${e.clientX - r.left - size / 2}px`;
    dot.style.top = `${e.clientY - r.top - size / 2}px`;
    host.appendChild(dot);
    dot.addEventListener('animationend', () => dot.remove(), { once: true });
    view.setTimeout(() => dot.remove(), 900); // garantia, caso a animação não termine
  };
  doc.addEventListener('pointerdown', onDown, { passive: true });
  return () => doc.removeEventListener('pointerdown', onDown);
}
