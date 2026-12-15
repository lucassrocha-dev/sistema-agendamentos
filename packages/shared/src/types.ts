// Formatos trocados entre a API e a interface.

export interface ThemeDto {
  primary?: string; accent?: string; background?: string; surface?: string; text?: string;
  font?: 'jakarta' | 'serif' | 'rounded' | 'system' | 'delicate'; radius?: 'soft' | 'round' | 'square'; mode?: 'light' | 'dark';
}

export interface ServiceDto { id: string; name: string; description: string; durationMin: number; priceCents: number; professionalIds: string[] }
export interface ProfessionalDto { id: string; name: string; bio: string; serviceIds: string[] }

export interface TenantPublicDto {
  slug: string; name: string; tagline: string; address: string; contactPhone: string; timezone: string;
  theme: ThemeDto; logoUrl: string | null; bannerUrl: string | null;
  /** Texto de apresentação da empresa (parágrafos separados por linha em branco). */
  about: string;
  rules: { minNoticeMin: number; maxDaysAhead: number; cancelNoticeMin: number; slotStepMin: number };
  services: ServiceDto[]; professionals: ProfessionalDto[];
}

export interface SlotDto { time: string; startsAt: string; professionalIds: string[] }
export interface AvailabilityDto { timezone: string; days: Record<string, SlotDto[]> }

export type AppointmentStatus = 'booked' | 'cancelled' | 'completed' | 'no_show';
export interface AppointmentDto {
  id: string; serviceId: string; serviceName: string; professionalId: string; professionalName: string;
  startsAt: string; endsAt: string; status: AppointmentStatus; priceCents: number; canChange: boolean;
}

export interface MeDto { name: string | null; phone: string; consented: boolean; upcoming: AppointmentDto[]; past: AppointmentDto[] }

export interface ApiErrorBody { error: string; message: string; field?: string; details?: unknown }

/** Tema padrão: elegante e com bom contraste. Cada empresa troca o que quiser. */
export const DEFAULT_THEME: Required<ThemeDto> = {
  primary: '#7c3aed', accent: '#f59e0b', background: '#faf7ff', surface: '#ffffff', text: '#1c1530',
  font: 'jakarta', radius: 'round', mode: 'light',
};

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Luminância relativa (WCAG 2.x) para escolher texto claro/escuro sobre a cor da marca. */
export function relativeLuminance(hex: string): number {
  const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
export function contrastRatio(a: string, b: string): number {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (l1 + 0.05) / (l2 + 0.05);
}
export const readableOn = (bg: string): '#ffffff' | '#111111' =>
  contrastRatio(bg, '#ffffff') >= contrastRatio(bg, '#111111') ? '#ffffff' : '#111111';
