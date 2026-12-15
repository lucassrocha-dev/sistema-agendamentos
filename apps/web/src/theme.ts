// Identidade visual de cada empresa como variáveis CSS (design tokens).
import type { CSSProperties } from 'react';
import { DEFAULT_THEME, HEX_COLOR_RE, readableOn, type ThemeDto } from '@agenda/shared';

const FONTS: Record<string, string> = {
  jakarta: "'Plus Jakarta Sans Variable', system-ui, sans-serif",
  serif: "'Fraunces Variable', Georgia, serif",
  rounded: "'Nunito Variable', system-ui, sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
};
const RADII: Record<string, string> = { soft: '10px', round: '18px', square: '4px' };

export function resolveTheme(t: ThemeDto | undefined): Required<ThemeDto> {
  const out = { ...DEFAULT_THEME };
  if (!t) return out;
  for (const k of ['primary', 'accent', 'background', 'surface', 'text'] as const) {
    const v = t[k];
    if (typeof v === 'string' && HEX_COLOR_RE.test(v)) out[k] = v;
  }
  if (t.font && t.font in FONTS) out.font = t.font;
  if (t.radius && t.radius in RADII) out.radius = t.radius;
  if (t.mode === 'dark' || t.mode === 'light') out.mode = t.mode;
  return out;
}

export function themeStyle(t: ThemeDto | undefined): CSSProperties {
  const r = resolveTheme(t);
  return {
    '--brand': r.primary, '--on-brand': readableOn(r.primary), '--accent': r.accent, '--on-accent': readableOn(r.accent),
    '--bg': r.background, '--surface': r.surface, '--ink': r.text, '--radius': RADII[r.radius], '--font': FONTS[r.font],
    colorScheme: r.mode,
  } as CSSProperties;
}

export function setThemeColor(t: ThemeDto | undefined) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolveTheme(t).primary);
}
