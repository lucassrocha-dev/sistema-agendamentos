// Regras de agendamento: horários livres, criação, cancelamento e remarcação.
// A última palavra sobre conflito é do banco (constraint appointments_no_overlap): mesmo com dois
// pedidos simultâneos para o mesmo horário, só um é gravado; o outro recebe "horário acabou de ser reservado".
import { sql } from 'drizzle-orm';
import { addDays, dayInTz, zonedTimeToUtc } from '@agenda/shared';
import type { Tx } from './db/pool.ts';
import { HttpError } from './http.ts';
import { computeSlots, type Busy, type ProHours, type Slot } from './slots.ts';
import type { TenantCtx } from './app.ts';

export type ServiceRow = { id: string; name: string; duration_min: number; price_cents: number }

export async function getActiveService(tx: Tx, tenantId: string, serviceId: string): Promise<ServiceRow> {
  const r = await tx.execute<ServiceRow>(sql`SELECT id, name, duration_min, price_cents FROM services
      WHERE tenant_id = ${tenantId} AND id = ${serviceId} AND active`);
  if (!r.rows[0]) throw new HttpError(404, 'service_not_found', 'Serviço não encontrado');
  return r.rows[0];
}

export async function availability(tx: Tx, t: TenantCtx, o: {
  serviceId: string; professionalId: string | null; fromDay: string; days: number; now?: Date; excludeAppointmentId?: string | null;
}): Promise<{ service: ServiceRow; days: Record<string, Slot[]>; proNames: Map<string, string> }> {
  const service = await getActiveService(tx, t.id, o.serviceId);
  const pros = (await tx.execute<{ id: string; name: string }>(sql`SELECT p.id, p.name FROM professionals p
      JOIN professional_services ps ON ps.professional_id = p.id AND ps.tenant_id = p.tenant_id
      WHERE p.tenant_id = ${t.id} AND p.active AND ps.service_id = ${o.serviceId}
        AND (${o.professionalId}::uuid IS NULL OR p.id = ${o.professionalId}::uuid)
      ORDER BY p.sort, p.name`)).rows;
  if (o.professionalId && pros.length === 0) throw new HttpError(404, 'professional_not_found', 'Profissional não encontrado');
  const ids = pros.map((p) => p.id);
  const idList = ids.join(',');
  const from = zonedTimeToUtc(o.fromDay, 0, t.timezone);
  const to = zonedTimeToUtc(addDays(o.fromDay, o.days), 0, t.timezone);
  const hours = ids.length ? (await tx.execute<{ professional_id: string; weekday: number; start_min: number; end_min: number }>(sql`
      SELECT professional_id, weekday, start_min, end_min FROM working_hours
      WHERE tenant_id = ${t.id} AND professional_id = ANY(string_to_array(${idList}, ',')::uuid[])`)).rows : [];
  const busyRows = ids.length ? (await tx.execute<{ professional_id: string | null; starts_at: Date; ends_at: Date }>(sql`
      SELECT professional_id, starts_at, ends_at FROM appointments
        WHERE tenant_id = ${t.id} AND status = 'booked' AND professional_id = ANY(string_to_array(${idList}, ',')::uuid[])
          AND starts_at < ${to.toISOString()}::timestamptz AND ends_at > ${from.toISOString()}::timestamptz
          AND (${o.excludeAppointmentId ?? null}::uuid IS NULL OR id <> ${o.excludeAppointmentId ?? null}::uuid)
      UNION ALL
      SELECT professional_id, starts_at, ends_at FROM time_off
        WHERE tenant_id = ${t.id} AND (professional_id IS NULL OR professional_id = ANY(string_to_array(${idList}, ',')::uuid[]))
          AND starts_at < ${to.toISOString()}::timestamptz AND ends_at > ${from.toISOString()}::timestamptz`)).rows : [];
  const prosHours: ProHours[] = pros.map((p) => ({
    id: p.id,
    hours: hours.filter((h) => h.professional_id === p.id).map((h) => ({ weekday: h.weekday, startMin: h.start_min, endMin: h.end_min })),
  }));
  const busy: Busy[] = busyRows.map((b) => ({ professionalId: b.professional_id, start: new Date(b.starts_at), end: new Date(b.ends_at) }));
  const days = computeSlots({
    tz: t.timezone, stepMin: t.slotStepMin, minNoticeMin: t.minNoticeMin, maxDaysAhead: t.maxDaysAhead,
    durationMin: service.duration_min, now: o.now ?? new Date(), fromDay: o.fromDay, days: o.days, pros: prosHours, busy,
  });
  return { service, days, proNames: new Map(pros.map((p) => [p.id, p.name])) };
}

const isExclusionViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23P01' || e?.cause?.code === '23P01';
};

export interface BookInput { serviceId: string; professionalId: string | null; startsAt: string }

/** Cria o agendamento (dentro da transação do chamador). Valida o horário contra a disponibilidade real. */
export async function book(tx: Tx, t: TenantCtx, customerId: string, input: BookInput, excludeAppointmentId: string | null = null,
  bookedBy: 'customer' | 'staff' = 'customer') {
  const start = new Date(input.startsAt);
  if (Number.isNaN(start.getTime())) throw new HttpError(400, 'invalid_time', 'Horário inválido');
  const day = dayInTz(start, t.timezone);
  const av = await availability(tx, t, { serviceId: input.serviceId, professionalId: input.professionalId, fromDay: day, days: 1, excludeAppointmentId });
  const slot = av.days[day]?.find((s) => s.startsAt === start.toISOString());
  const taken = () => new HttpError(409, 'slot_taken', 'Esse horário acabou de ser reservado por outra pessoa. Escolha outro, por favor.');
  if (!slot || slot.professionalIds.length === 0) throw taken();
  const end = new Date(start.getTime() + av.service.duration_min * 60_000);
  // "Sem preferência": tenta cada profissional livre naquele horário até um dar certo.
  for (const proId of slot.professionalIds) {
    try {
      await tx.execute(sql`SAVEPOINT try_book`);
      const ins = await tx.execute<{ id: string; starts_at: Date; ends_at: Date }>(sql`INSERT INTO appointments
          (tenant_id, customer_id, professional_id, service_id, starts_at, ends_at, service_name, professional_name, price_cents, booked_by)
          VALUES (${t.id}, ${customerId}, ${proId}, ${av.service.id}, ${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz,
                  ${av.service.name}, ${av.proNames.get(proId) ?? ''}, ${av.service.price_cents}, ${bookedBy})
          RETURNING id, starts_at, ends_at`);
      await tx.execute(sql`RELEASE SAVEPOINT try_book`);
      return { id: ins.rows[0]!.id, professionalId: proId, professionalName: av.proNames.get(proId) ?? '', startsAt: start, endsAt: end, service: av.service };
    } catch (err) {
      await tx.execute(sql`ROLLBACK TO SAVEPOINT try_book`);
      if (!isExclusionViolation(err)) throw err;
    }
  }
  throw taken();
}

export type AppointmentRow = {
  id: string; customer_id: string; service_id: string; service_name: string; professional_id: string; professional_name: string;
  starts_at: Date; ends_at: Date; status: 'booked' | 'cancelled' | 'completed' | 'no_show'; price_cents: number;
}

export const canCustomerChange = (t: TenantCtx, a: AppointmentRow, now = Date.now()): boolean =>
  a.status === 'booked' && new Date(a.starts_at).getTime() - now >= t.cancelNoticeMin * 60_000;

export function toDto(t: TenantCtx, a: AppointmentRow) {
  return {
    id: a.id, serviceId: a.service_id, serviceName: a.service_name, professionalId: a.professional_id, professionalName: a.professional_name,
    startsAt: new Date(a.starts_at).toISOString(), endsAt: new Date(a.ends_at).toISOString(), status: a.status,
    priceCents: a.price_cents, canChange: canCustomerChange(t, a),
  };
}
