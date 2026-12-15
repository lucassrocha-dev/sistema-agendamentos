// Cálculo de horários livres — função pura (sem banco), fácil de testar.
// Considera: expediente de cada profissional, duração do serviço, passo da grade, antecedência
// mínima, limite de dias à frente, agendamentos existentes e folgas (do profissional ou da empresa).
import { addDays, weekdayOf, zonedTimeToUtc, minutesToHHMM } from '@agenda/shared';

export interface ProHours { id: string; hours: { weekday: number; startMin: number; endMin: number }[] }
export interface Busy { professionalId: string | null; start: Date; end: Date }

export interface SlotInput {
  tz: string;
  stepMin: number;
  minNoticeMin: number;
  maxDaysAhead: number;
  durationMin: number;
  now: Date;
  fromDay: string;
  days: number;
  pros: ProHours[];
  busy: Busy[];
}

export interface Slot { time: string; startsAt: string; professionalIds: string[] }

export function computeSlots(input: SlotInput): Record<string, Slot[]> {
  const earliest = input.now.getTime() + input.minNoticeMin * 60_000;
  const latest = input.now.getTime() + input.maxDaysAhead * 86_400_000;
  const durMs = input.durationMin * 60_000;
  const out: Record<string, Slot[]> = {};
  for (let d = 0; d < input.days; d++) {
    const day = addDays(input.fromDay, d);
    const wd = weekdayOf(day);
    const byStart = new Map<number, Slot>();
    for (const pro of input.pros) {
      const busy = input.busy.filter((b) => b.professionalId === null || b.professionalId === pro.id);
      for (const h of pro.hours.filter((x) => x.weekday === wd)) {
        for (let t = h.startMin; t + input.durationMin <= h.endMin; t += input.stepMin) {
          const start = zonedTimeToUtc(day, t, input.tz).getTime();
          const end = start + durMs;
          if (start < earliest || start > latest) continue;
          if (busy.some((b) => start < b.end.getTime() && b.start.getTime() < end)) continue;
          const slot = byStart.get(start) ?? { time: minutesToHHMM(t), startsAt: new Date(start).toISOString(), professionalIds: [] };
          slot.professionalIds.push(pro.id);
          byStart.set(start, slot);
        }
      }
    }
    out[day] = [...byStart.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s);
  }
  return out;
}
