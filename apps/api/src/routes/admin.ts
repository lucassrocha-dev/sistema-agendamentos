// Painel da empresa. Toda rota exige sessão de equipe com TOTP confirmado.
// Dono (owner): tudo. Funcionário (staff): agenda e situação dos atendimentos.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'drizzle-orm';
import { addDays, dayInTz, formatPhone, hhmmToMinutes, isValidDay, maskPhone, minutesToHHMM, normalizePhone, zonedTimeToUtc,
  HEX_COLOR_RE, PHONE_ERRORS } from '@agenda/shared';
import { withTenant, type Tx } from '../db/pool.ts';
import { HttpError } from '../http.ts';
import { open, seal } from '../crypto.ts';
import { phoneHashFor } from '../otp.ts';
import { availability, book } from '../booking.ts';
import { revokeAllFor } from '../sessions.ts';
import { verifyAudit } from '../security.ts';
import { UUID } from './public.ts';

const idParams = { type: 'object', additionalProperties: false, required: ['id', 'slug'], properties: { slug: { type: 'string' }, id: { type: 'string', pattern: UUID } } } as const;
const TEXT = (max: number, min = 0) => ({ type: 'string', minLength: min, maxLength: max, pattern: '^[^\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufeff\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}<>]*$' }) as const;
const ISO = { type: 'string', maxLength: 40, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2})$' } as const;
const INVITE_HOURS = 72;
// Texto longo (apresentação): permite quebra de linha (\n) para parágrafos; o resto igual a TEXT (sem HTML, sem \r, sem invisíveis).
const LONG_TEXT = (max: number) => ({ type: 'string', maxLength: max, pattern: '^[^\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufeff\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}<>]*$' }) as const;

const isPg = (err: unknown, code: string) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === code || e?.cause?.code === code;
};
const clean = (s: string) => s.normalize('NFC').trim();

export default async function adminRoutes(app: FastifyInstance) {
  const cfg = app.config;
  const owner = (req: FastifyRequest) => app.staffAuth(req, { roles: ['owner'] });
  const anyStaff = (req: FastifyRequest) => app.staffAuth(req);
  const tx = <T>(req: FastifyRequest, fn: (tx: Tx) => Promise<T>) => withTenant(app.db, req.tenant!.id, fn);

  app.get('/me', async (req) => {
    const st = await anyStaff(req);
    return { id: st.id, name: st.name, role: st.role, tenant: { slug: req.tenant!.slug, name: req.tenant!.name, timezone: req.tenant!.timezone } };
  });

  // ---------------- agenda ----------------
  app.get('/agenda', {
    schema: {
      querystring: {
        type: 'object', additionalProperties: false, required: ['from'],
        properties: { from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, days: { type: 'integer', minimum: 1, maximum: 31, default: 1 } },
      },
    },
  }, async (req) => {
    const st = await anyStaff(req);
    const t = req.tenant!;
    const q = req.query as { from: string; days: number };
    if (!isValidDay(q.from)) throw new HttpError(400, 'invalid_request', 'Data inválida');
    const from = zonedTimeToUtc(q.from, 0, t.timezone).toISOString();
    const to = zonedTimeToUtc(addDays(q.from, q.days), 0, t.timezone).toISOString();
    const rows = await tx(req, async (db) => (await db.execute<{
      id: string; starts_at: Date; ends_at: Date; status: string; service_name: string; professional_id: string; professional_name: string;
      price_cents: number; customer_name: string | null; phone_enc: string | null; cancelled_by: string | null; booked_by: string;
    }>(sql`SELECT a.id, a.starts_at, a.ends_at, a.status, a.service_name, a.professional_id, a.professional_name, a.price_cents, a.cancelled_by, a.booked_by,
              c.name AS customer_name, c.phone_enc
           FROM appointments a JOIN customers c ON c.id = a.customer_id AND c.tenant_id = a.tenant_id
           WHERE a.tenant_id = ${t.id} AND a.starts_at >= ${from}::timestamptz AND a.starts_at < ${to}::timestamptz
           ORDER BY a.starts_at`)).rows);
    void st;
    return {
      timezone: t.timezone,
      appointments: rows.map((r) => ({
        id: r.id, startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString(), status: r.status,
        serviceName: r.service_name, professionalId: r.professional_id, professionalName: r.professional_name, priceCents: r.price_cents,
        cancelledBy: r.cancelled_by, bookedBy: r.booked_by, customerName: r.customer_name ?? 'Cliente removido',
        customerPhone: r.phone_enc ? formatPhone(open(cfg.keyring, r.phone_enc, `customer-phone|${t.id}`)) : null,
      })),
    };
  });

  // ---------------- agendamento manual (balcão / telefone) ----------------
  // A equipe vê e marca horários sem a antecedência mínima (o cliente está ali na frente), mas com todo o resto:
  // expediente, folgas, duração, nunca no passado e nunca em cima de outro horário (constraint do banco).
  const staffTenant = (req: FastifyRequest) => ({ ...req.tenant!, minNoticeMin: 0 });

  app.get('/availability', {
    schema: {
      querystring: {
        type: 'object', additionalProperties: false, required: ['serviceId', 'from'],
        properties: {
          serviceId: { type: 'string', pattern: UUID }, professionalId: { type: 'string', pattern: UUID },
          from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, days: { type: 'integer', minimum: 1, maximum: 14, default: 7 },
        },
      },
    },
  }, async (req) => {
    await anyStaff(req);
    const t = staffTenant(req);
    const q = req.query as { serviceId: string; professionalId?: string; from: string; days: number };
    if (!isValidDay(q.from)) throw new HttpError(400, 'invalid_request', 'Data inválida');
    const today = dayInTz(new Date(), t.timezone);
    const from = q.from < today ? today : q.from;
    if (from > addDays(today, t.maxDaysAhead)) return { timezone: t.timezone, days: {} };
    const r = await tx(req, (db) => availability(db, t, { serviceId: q.serviceId, professionalId: q.professionalId ?? null, fromDay: from, days: q.days }));
    return { timezone: t.timezone, days: r.days };
  });

  app.post('/appointments', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['serviceId', 'startsAt', 'customerName', 'customerPhone'],
        properties: {
          serviceId: { type: 'string', pattern: UUID },
          professionalId: { anyOf: [{ type: 'string', pattern: UUID }, { type: 'null' }] },
          startsAt: ISO, customerName: TEXT(80, 1), customerPhone: { type: 'string', maxLength: 30 },
        },
      },
    },
  }, async (req, reply) => {
    const st = await anyStaff(req);
    const t = staffTenant(req);
    const b = req.body as { serviceId: string; professionalId?: string | null; startsAt: string; customerName: string; customerPhone: string };
    const p = normalizePhone(b.customerPhone, req.tenant!.allowedCountries);
    if (!p.ok) throw new HttpError(400, 'invalid_phone', PHONE_ERRORS[p.reason]);
    const name = clean(b.customerName);
    if (!name) throw new HttpError(400, 'invalid_request', 'Informe o nome do cliente.');
    const a = await tx(req, async (db) => {
      // Cliente identificado pelo celular (o mesmo login do app). Se já existe, o nome que ELE escolheu é mantido.
      const c = (await db.execute<{ id: string }>(sql`INSERT INTO customers (tenant_id, phone_hash, phone_enc, name)
          VALUES (${t.id}, ${phoneHashFor(cfg, t.id, p.e164)}, ${seal(cfg.keyring, p.e164, `customer-phone|${t.id}`)}, ${name})
          ON CONFLICT (tenant_id, phone_hash) DO UPDATE SET name = COALESCE(customers.name, EXCLUDED.name)
          RETURNING id`)).rows[0]!;
      return book(db, t, c.id, { serviceId: b.serviceId, professionalId: b.professionalId ?? null, startsAt: b.startsAt }, null, 'staff');
    });
    await app.audit(req, { actor: `staff:${st.id}`, action: 'appointment.create_by_staff', outcome: 'success', target: a.id,
      details: { customer: maskPhone(p.e164) } });
    return reply.code(201).send({ id: a.id, professionalId: a.professionalId, professionalName: a.professionalName,
      startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString(), serviceName: a.service.name });
  });

  app.post('/appointments/:id/status', {
    schema: {
      params: idParams,
      body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: ['cancelled', 'completed', 'no_show'] } } },
    },
  }, async (req) => {
    const st = await anyStaff(req);
    const { id } = req.params as { id: string };
    const { status } = req.body as { status: 'cancelled' | 'completed' | 'no_show' };
    if (status !== 'cancelled') {
      // "Atendido" e "Faltou" só fazem sentido depois que o horário começou.
      const started = await tx(req, async (db) => (await db.execute<{ ok: boolean }>(sql`SELECT starts_at <= now() AS ok FROM appointments
          WHERE id = ${id} AND tenant_id = ${req.tenant!.id}`)).rows[0]?.ok);
      if (started === false) throw new HttpError(409, 'not_started', 'Só dá para marcar depois que o horário começar.');
    }
    const ok = await tx(req, async (db) => (await db.execute(sql`UPDATE appointments SET status = ${status}, updated_at = now(),
        cancelled_by = CASE WHEN ${status} = 'cancelled' THEN 'staff' ELSE cancelled_by END,
        cancelled_at = CASE WHEN ${status} = 'cancelled' THEN now() ELSE cancelled_at END
        WHERE id = ${id} AND tenant_id = ${req.tenant!.id} AND status = 'booked' RETURNING id`)).rows.length === 1);
    if (!ok) throw new HttpError(409, 'not_active', 'Este agendamento não está mais ativo.');
    await app.audit(req, { actor: `staff:${st.id}`, action: 'appointment.status', outcome: 'success', target: id, details: { status } });
    return { ok: true };
  });

  // ---------------- catálogo (dono) ----------------
  app.get('/catalog', async (req) => {
    await owner(req);
    const t = req.tenant!;
    return tx(req, async (db) => {
      const services = (await db.execute(sql`SELECT id, name, description, duration_min AS "durationMin", price_cents AS "priceCents", active, sort
          FROM services WHERE tenant_id = ${t.id} ORDER BY sort, name`)).rows;
      const pros = (await db.execute<{ id: string }>(sql`SELECT p.id, p.name, p.bio, p.active, p.sort,
          COALESCE(array_agg(ps.service_id) FILTER (WHERE ps.service_id IS NOT NULL), '{}') AS "serviceIds"
          FROM professionals p LEFT JOIN professional_services ps ON ps.professional_id = p.id AND ps.tenant_id = p.tenant_id
          WHERE p.tenant_id = ${t.id} GROUP BY p.id ORDER BY p.sort, p.name`)).rows;
      const hours = (await db.execute<{ professional_id: string; weekday: number; start_min: number; end_min: number }>(sql`
          SELECT professional_id, weekday, start_min, end_min FROM working_hours WHERE tenant_id = ${t.id} ORDER BY weekday, start_min`)).rows;
      return {
        services,
        professionals: pros.map((p) => ({
          ...p,
          hours: hours.filter((h) => h.professional_id === p.id).map((h) => ({ weekday: h.weekday, start: minutesToHHMM(h.start_min), end: minutesToHHMM(h.end_min) })),
        })),
      };
    });
  });

  const serviceBody = {
    type: 'object', additionalProperties: false, required: ['name', 'durationMin', 'priceCents'],
    properties: {
      name: TEXT(80, 1), description: TEXT(300), durationMin: { type: 'integer', minimum: 5, maximum: 600 },
      priceCents: { type: 'integer', minimum: 0, maximum: 100000000 }, active: { type: 'boolean' }, sort: { type: 'integer', minimum: 0, maximum: 10000 },
    },
  } as const;
  type ServiceBody = { name: string; description?: string; durationMin: number; priceCents: number; active?: boolean; sort?: number };

  app.post('/services', { schema: { body: serviceBody } }, async (req, reply) => {
    const st = await owner(req);
    const b = req.body as ServiceBody;
    const id = await tx(req, async (db) => (await db.execute<{ id: string }>(sql`INSERT INTO services (tenant_id, name, description, duration_min, price_cents, active, sort)
        VALUES (${req.tenant!.id}, ${clean(b.name)}, ${clean(b.description ?? '')}, ${b.durationMin}, ${b.priceCents}, ${b.active ?? true}, ${b.sort ?? 0}) RETURNING id`)).rows[0]!.id);
    await app.audit(req, { actor: `staff:${st.id}`, action: 'service.create', outcome: 'success', target: id });
    return reply.code(201).send({ id });
  });

  app.put('/services/:id', { schema: { params: idParams, body: serviceBody } }, async (req) => {
    const st = await owner(req);
    const { id } = req.params as { id: string };
    const b = req.body as ServiceBody;
    const ok = await tx(req, async (db) => (await db.execute(sql`UPDATE services SET name = ${clean(b.name)}, description = ${clean(b.description ?? '')},
        duration_min = ${b.durationMin}, price_cents = ${b.priceCents}, active = ${b.active ?? true}, sort = ${b.sort ?? 0}
        WHERE id = ${id} AND tenant_id = ${req.tenant!.id} RETURNING id`)).rows.length === 1);
    if (!ok) throw new HttpError(404, 'not_found', 'Serviço não encontrado');
    await app.audit(req, { actor: `staff:${st.id}`, action: 'service.update', outcome: 'success', target: id });
    return { ok: true };
  });

  const proBody = {
    type: 'object', additionalProperties: false, required: ['name'],
    properties: {
      name: TEXT(80, 1), bio: TEXT(200), active: { type: 'boolean' }, sort: { type: 'integer', minimum: 0, maximum: 10000 },
      serviceIds: { type: 'array', maxItems: 100, uniqueItems: true, items: { type: 'string', pattern: UUID } },
    },
  } as const;
  type ProBody = { name: string; bio?: string; active?: boolean; sort?: number; serviceIds?: string[] };

  async function setProServices(db: Tx, tenantId: string, proId: string, ids: string[]) {
    await db.execute(sql`DELETE FROM professional_services WHERE tenant_id = ${tenantId} AND professional_id = ${proId}`);
    for (const sid of ids) {
      // FK composta (tenant_id, service_id): serviço de outra empresa é recusado pelo próprio banco.
      await db.execute(sql`INSERT INTO professional_services (tenant_id, professional_id, service_id) VALUES (${tenantId}, ${proId}, ${sid})`);
    }
  }

  app.post('/professionals', { schema: { body: proBody } }, async (req, reply) => {
    const st = await owner(req);
    const b = req.body as ProBody;
    try {
      const id = await tx(req, async (db) => {
        const pid = (await db.execute<{ id: string }>(sql`INSERT INTO professionals (tenant_id, name, bio, active, sort)
            VALUES (${req.tenant!.id}, ${clean(b.name)}, ${clean(b.bio ?? '')}, ${b.active ?? true}, ${b.sort ?? 0}) RETURNING id`)).rows[0]!.id;
        await setProServices(db, req.tenant!.id, pid, b.serviceIds ?? []);
        return pid;
      });
      await app.audit(req, { actor: `staff:${st.id}`, action: 'professional.create', outcome: 'success', target: id });
      return reply.code(201).send({ id });
    } catch (err) {
      if (isPg(err, '23503')) throw new HttpError(400, 'invalid_service', 'Algum serviço escolhido não existe.');
      throw err;
    }
  });

  app.put('/professionals/:id', { schema: { params: idParams, body: proBody } }, async (req) => {
    const st = await owner(req);
    const { id } = req.params as { id: string };
    const b = req.body as ProBody;
    try {
      const ok = await tx(req, async (db) => {
        const u = await db.execute(sql`UPDATE professionals SET name = ${clean(b.name)}, bio = ${clean(b.bio ?? '')}, active = ${b.active ?? true}, sort = ${b.sort ?? 0}
            WHERE id = ${id} AND tenant_id = ${req.tenant!.id} RETURNING id`);
        if (u.rows.length !== 1) return false;
        if (b.serviceIds) await setProServices(db, req.tenant!.id, id, b.serviceIds);
        return true;
      });
      if (!ok) throw new HttpError(404, 'not_found', 'Profissional não encontrado');
    } catch (err) {
      if (isPg(err, '23503')) throw new HttpError(400, 'invalid_service', 'Algum serviço escolhido não existe.');
      throw err;
    }
    await app.audit(req, { actor: `staff:${st.id}`, action: 'professional.update', outcome: 'success', target: id });
    return { ok: true };
  });

  app.put('/professionals/:id/hours', {
    schema: {
      params: idParams,
      body: {
        type: 'object', additionalProperties: false, required: ['hours'],
        properties: {
          hours: {
            type: 'array', maxItems: 28,
            items: {
              type: 'object', additionalProperties: false, required: ['weekday', 'start', 'end'],
              properties: { weekday: { type: 'integer', minimum: 0, maximum: 6 }, start: { type: 'string', pattern: '^\\d{2}:\\d{2}$' }, end: { type: 'string', pattern: '^\\d{2}:\\d{2}$' } },
            },
          },
        },
      },
    },
  }, async (req) => {
    const st = await owner(req);
    const { id } = req.params as { id: string };
    const { hours } = req.body as { hours: { weekday: number; start: string; end: string }[] };
    const parsed = hours.map((h) => ({ weekday: h.weekday, s: hhmmToMinutes(h.start), e: hhmmToMinutes(h.end) }));
    if (parsed.some((h) => h.s === null || h.e === null || h.e <= h.s || h.s >= 1440)) {
      throw new HttpError(400, 'invalid_hours', 'Confira os horários: o fim precisa ser depois do início.');
    }
    try {
      await tx(req, async (db) => {
        const p = await db.execute(sql`SELECT id FROM professionals WHERE id = ${id} AND tenant_id = ${req.tenant!.id}`);
        if (p.rows.length !== 1) throw new HttpError(404, 'not_found', 'Profissional não encontrado');
        await db.execute(sql`DELETE FROM working_hours WHERE tenant_id = ${req.tenant!.id} AND professional_id = ${id}`);
        for (const h of parsed) {
          await db.execute(sql`INSERT INTO working_hours (tenant_id, professional_id, weekday, start_min, end_min)
              VALUES (${req.tenant!.id}, ${id}, ${h.weekday}, ${h.s}, ${h.e})`);
        }
      });
    } catch (err) {
      if (isPg(err, '23P01')) throw new HttpError(400, 'overlapping_hours', 'Há turnos que se sobrepõem no mesmo dia.');
      throw err;
    }
    await app.audit(req, { actor: `staff:${st.id}`, action: 'professional.hours', outcome: 'success', target: id });
    return { ok: true };
  });

  // ---------------- folgas e feriados ----------------
  app.get('/time-off', async (req) => {
    await anyStaff(req);
    return tx(req, async (db) => (await db.execute(sql`SELECT id, professional_id AS "professionalId", starts_at AS "startsAt", ends_at AS "endsAt", reason
        FROM time_off WHERE tenant_id = ${req.tenant!.id} AND ends_at > now() - interval '1 day' ORDER BY starts_at LIMIT 200`)).rows);
  });

  app.post('/time-off', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['startsAt', 'endsAt'],
        properties: { professionalId: { anyOf: [{ type: 'string', pattern: UUID }, { type: 'null' }] }, startsAt: ISO, endsAt: ISO, reason: TEXT(120) },
      },
    },
  }, async (req, reply) => {
    const st = await owner(req);
    const b = req.body as { professionalId?: string | null; startsAt: string; endsAt: string; reason?: string };
    const s = new Date(b.startsAt); const e = new Date(b.endsAt);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e <= s || e.getTime() - s.getTime() > 366 * 86_400_000) {
      throw new HttpError(400, 'invalid_period', 'Confira o período: o fim precisa ser depois do início.');
    }
    try {
      const r = await tx(req, async (db) => {
        const id = (await db.execute<{ id: string }>(sql`INSERT INTO time_off (tenant_id, professional_id, starts_at, ends_at, reason)
            VALUES (${req.tenant!.id}, ${b.professionalId ?? null}, ${s.toISOString()}::timestamptz, ${e.toISOString()}::timestamptz, ${clean(b.reason ?? '')}) RETURNING id`)).rows[0]!.id;
        // Avisa (não apaga): agendamentos já marcados nesse período precisam de contato da empresa.
        const conflicts = Number((await db.execute<{ n: string }>(sql`SELECT count(*) AS n FROM appointments
            WHERE tenant_id = ${req.tenant!.id} AND status = 'booked' AND starts_at < ${e.toISOString()}::timestamptz AND ends_at > ${s.toISOString()}::timestamptz
              AND (${b.professionalId ?? null}::uuid IS NULL OR professional_id = ${b.professionalId ?? null}::uuid)`)).rows[0]?.n ?? 0);
        return { id, conflicts };
      });
      await app.audit(req, { actor: `staff:${st.id}`, action: 'time_off.create', outcome: 'success', target: r.id });
      return reply.code(201).send(r);
    } catch (err) {
      if (isPg(err, '23503')) throw new HttpError(400, 'invalid_professional', 'Profissional não encontrado.');
      throw err;
    }
  });

  app.delete('/time-off/:id', { schema: { params: idParams } }, async (req, reply) => {
    const st = await owner(req);
    const { id } = req.params as { id: string };
    const ok = await tx(req, async (db) => (await db.execute(sql`DELETE FROM time_off WHERE id = ${id} AND tenant_id = ${req.tenant!.id} RETURNING id`)).rows.length === 1);
    if (!ok) throw new HttpError(404, 'not_found', 'Não encontrado');
    await app.audit(req, { actor: `staff:${st.id}`, action: 'time_off.delete', outcome: 'success', target: id });
    return reply.code(204).send();
  });

  // ---------------- personalização e regras ----------------
  const themeSchema = {
    type: 'object', additionalProperties: false,
    properties: {
      primary: { type: 'string', pattern: HEX_COLOR_RE.source }, accent: { type: 'string', pattern: HEX_COLOR_RE.source },
      background: { type: 'string', pattern: HEX_COLOR_RE.source }, surface: { type: 'string', pattern: HEX_COLOR_RE.source },
      text: { type: 'string', pattern: HEX_COLOR_RE.source },
      font: { type: 'string', enum: ['jakarta', 'serif', 'rounded', 'system', 'delicate'] }, radius: { type: 'string', enum: ['soft', 'round', 'square'] },
      mode: { type: 'string', enum: ['light', 'dark'] },
    },
  } as const;

  app.get('/settings', async (req) => {
    await owner(req);
    return tx(req, async (db) => (await db.execute(sql`SELECT slug, name, tagline, address, contact_phone AS "contactPhone", timezone, theme,
        logo IS NOT NULL AS "hasLogo", logo_version AS "logoVersion", about, banner IS NOT NULL AS "hasBanner", banner_version AS "bannerVersion", slot_step_min AS "slotStepMin", min_notice_min AS "minNoticeMin",
        max_days_ahead AS "maxDaysAhead", cancel_notice_min AS "cancelNoticeMin", max_active_bookings AS "maxActiveBookings"
        FROM tenants WHERE id = ${req.tenant!.id}`)).rows[0]);
  });

  app.put('/settings', {
    schema: {
      body: {
        type: 'object', additionalProperties: false,
        required: ['name', 'tagline', 'address', 'contactPhone', 'timezone', 'theme', 'slotStepMin', 'minNoticeMin', 'maxDaysAhead', 'cancelNoticeMin', 'maxActiveBookings'],
        properties: {
          name: TEXT(80, 1), tagline: TEXT(140), address: TEXT(200), contactPhone: { type: 'string', maxLength: 20, pattern: '^[0-9 +()-]*$' },
          timezone: { type: 'string', maxLength: 64 }, theme: themeSchema,
          slotStepMin: { type: 'integer', enum: [5, 10, 15, 20, 30, 60] }, minNoticeMin: { type: 'integer', minimum: 0, maximum: 10080 },
          maxDaysAhead: { type: 'integer', minimum: 1, maximum: 365 }, cancelNoticeMin: { type: 'integer', minimum: 0, maximum: 10080 },
          maxActiveBookings: { type: 'integer', minimum: 1, maximum: 20 }, about: LONG_TEXT(1200),
        },
      },
    },
  }, async (req) => {
    const st = await owner(req);
    const b = req.body as { name: string; tagline: string; address: string; contactPhone: string; timezone: string; theme: Record<string, string>;
      slotStepMin: number; minNoticeMin: number; maxDaysAhead: number; cancelNoticeMin: number; maxActiveBookings: number; about?: string };
    if (!Intl.supportedValuesOf('timeZone').includes(b.timezone) && b.timezone !== 'UTC') throw new HttpError(400, 'invalid_timezone', 'Fuso horário inválido');
    await tx(req, (db) => db.execute(sql`UPDATE tenants SET name = ${clean(b.name)}, tagline = ${clean(b.tagline)}, address = ${clean(b.address)},
        contact_phone = ${b.contactPhone.trim()}, timezone = ${b.timezone}, theme = ${JSON.stringify(b.theme)}::jsonb,
        slot_step_min = ${b.slotStepMin}, min_notice_min = ${b.minNoticeMin}, max_days_ahead = ${b.maxDaysAhead},
        cancel_notice_min = ${b.cancelNoticeMin}, max_active_bookings = ${b.maxActiveBookings},
        about = COALESCE(${b.about === undefined ? null : b.about.normalize('NFC').trim()}, about) WHERE id = ${req.tenant!.id}`));
    await app.audit(req, { actor: `staff:${st.id}`, action: 'settings.update', outcome: 'success' });
    return { ok: true };
  });

  // Logo: só PNG, JPEG ou WebP (SVG não — pode carregar script), até 256 KB, conferido pelos bytes reais.
  await app.register(async (logo) => {
    for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
      logo.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: cfg.limits.logoBytes }, (_req, body, done) => done(null, body));
    }
    logo.put('/logo', { bodyLimit: cfg.limits.logoBytes }, async (req) => {
      const st = await owner(req);
      const body = req.body as Buffer;
      const declared = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
      const real = sniffImage(body);
      if (!Buffer.isBuffer(body) || !real || real !== declared) {
        throw new HttpError(415, 'invalid_image', 'Envie uma imagem PNG, JPG ou WebP de até 256 KB.');
      }
      await tx(req, (db) => db.execute(sql`UPDATE tenants SET logo = ${body}, logo_mime = ${real}, logo_version = logo_version + 1 WHERE id = ${req.tenant!.id}`));
      await app.audit(req, { actor: `staff:${st.id}`, action: 'settings.logo', outcome: 'success', details: { bytes: body.length, mime: real } });
      return { ok: true };
    });
  });

  // Banner (fundo do topo): até 1,5 MB, mesmas regras do logo, em contexto próprio por causa do limite maior.
  await app.register(async (banner) => {
    for (const mime of ['image/png', 'image/jpeg', 'image/webp']) {
      banner.addContentTypeParser(mime, { parseAs: 'buffer', bodyLimit: cfg.limits.bannerBytes }, (_req, body, done) => done(null, body));
    }
    banner.put('/banner', { bodyLimit: cfg.limits.bannerBytes }, async (req) => {
      const st = await owner(req);
      const body = req.body as Buffer;
      const declared = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
      const real = sniffImage(body);
      if (!Buffer.isBuffer(body) || !real || real !== declared) {
        throw new HttpError(415, 'invalid_image', 'Envie uma imagem PNG, JPG ou WebP de até 1,5 MB.');
      }
      await tx(req, (db) => db.execute(sql`UPDATE tenants SET banner = ${body}, banner_mime = ${real}, banner_version = banner_version + 1 WHERE id = ${req.tenant!.id}`));
      await app.audit(req, { actor: `staff:${st.id}`, action: 'settings.banner', outcome: 'success', details: { bytes: body.length, mime: real } });
      return { ok: true };
    });
  });

  app.delete('/banner', async (req, reply) => {
    const st = await owner(req);
    await tx(req, (db) => db.execute(sql`UPDATE tenants SET banner = NULL, banner_mime = NULL, banner_version = banner_version + 1 WHERE id = ${req.tenant!.id}`));
    await app.audit(req, { actor: `staff:${st.id}`, action: 'settings.banner_delete', outcome: 'success' });
    return reply.code(204).send();
  });

  app.delete('/logo', async (req, reply) => {
    const st = await owner(req);
    await tx(req, (db) => db.execute(sql`UPDATE tenants SET logo = NULL, logo_mime = NULL, logo_version = logo_version + 1 WHERE id = ${req.tenant!.id}`));
    await app.audit(req, { actor: `staff:${st.id}`, action: 'settings.logo_delete', outcome: 'success' });
    return reply.code(204).send();
  });

  // ---------------- equipe ----------------
  app.get('/staff', async (req) => {
    await owner(req);
    const t = req.tenant!;
    const rows = await tx(req, async (db) => (await db.execute<{ id: string; name: string; role: string; status: string; phone_enc: string; invite_expires_at: Date | null; last_login_at: Date | null }>(sql`
        SELECT id, name, role, status, phone_enc, invite_expires_at, last_login_at FROM staff WHERE tenant_id = ${t.id} ORDER BY role, name`)).rows);
    return rows.map((r) => ({
      id: r.id, name: r.name, role: r.role, status: r.status, phone: maskPhone(open(cfg.keyring, r.phone_enc, `staff-phone|${t.id}`)),
      inviteExpiresAt: r.invite_expires_at, lastLoginAt: r.last_login_at,
    }));
  });

  app.post('/staff', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['name', 'phone', 'role'],
        properties: { name: TEXT(80, 1), phone: { type: 'string', maxLength: 32 }, role: { type: 'string', enum: ['owner', 'staff'] } },
      },
    },
  }, async (req, reply) => {
    const st = await owner(req);
    const t = req.tenant!;
    const b = req.body as { name: string; phone: string; role: 'owner' | 'staff' };
    const p = normalizePhone(b.phone, t.allowedCountries);
    if (!p.ok) throw new HttpError(400, 'invalid_phone', PHONE_ERRORS[p.reason]);
    try {
      const id = await tx(req, async (db) => (await db.execute<{ id: string }>(sql`INSERT INTO staff (tenant_id, phone_hash, phone_enc, name, role, status, invite_expires_at)
          VALUES (${t.id}, ${phoneHashFor(cfg, t.id, p.e164)}, ${seal(cfg.keyring, p.e164, `staff-phone|${t.id}`)}, ${clean(b.name)}, ${b.role}, 'invited',
                  now() + make_interval(hours => ${INVITE_HOURS})) RETURNING id`)).rows[0]!.id);
      await app.audit(req, { actor: `staff:${st.id}`, action: 'staff.invite', outcome: 'success', target: id, details: { role: b.role } });
      return reply.code(201).send({ id, inviteHours: INVITE_HOURS });
    } catch (err) {
      if (isPg(err, '23505')) throw new HttpError(409, 'already_exists', 'Esse número já faz parte da equipe.');
      throw err;
    }
  });

  async function changeStaff(req: FastifyRequest, action: 'disable' | 'reset-mfa') {
    const st = await owner(req);
    const t = req.tenant!;
    const { id } = req.params as { id: string };
    if (id === st.id) throw new HttpError(400, 'self_change', 'Você não pode fazer isso com a sua própria conta.');
    await tx(req, async (db) => {
      // Trava todos os donos em ordem fixa: dois donos agindo um contra o outro ao mesmo tempo não deixam a
      // empresa sem dono (o segundo vê que já foi desativado e é recusado).
      const owners = (await db.execute<{ id: string; status: string }>(sql`SELECT id, status FROM staff
          WHERE tenant_id = ${t.id} AND role = 'owner' ORDER BY id FOR UPDATE`)).rows;
      if (owners.find((o) => o.id === st.id)?.status !== 'active') {
        throw new HttpError(409, 'actor_changed', 'Seu acesso mudou. Entre de novo para continuar.');
      }
      const target = (await db.execute<{ role: string; status: string }>(sql`SELECT role, status FROM staff WHERE id = ${id} AND tenant_id = ${t.id} FOR UPDATE`)).rows[0];
      if (!target) throw new HttpError(404, 'not_found', 'Pessoa não encontrada');
      if (action === 'disable') {
        await db.execute(sql`UPDATE staff SET status = 'disabled', session_epoch = session_epoch + 1 WHERE id = ${id}`);
      } else {
        await db.execute(sql`UPDATE staff SET status = 'invited', totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = 0,
            invite_expires_at = now() + make_interval(hours => ${INVITE_HOURS}), session_epoch = session_epoch + 1 WHERE id = ${id}`);
        await db.execute(sql`DELETE FROM staff_recovery_codes WHERE staff_id = ${id}`);
      }
      await revokeAllFor(db, t.id, 'staff', id);
    });
    await app.audit(req, { actor: `staff:${st.id}`, action: `staff.${action}`, outcome: 'success', target: id });
    return { ok: true };
  }
  app.post('/staff/:id/disable', { schema: { params: idParams } }, (req) => changeStaff(req, 'disable'));
  app.post('/staff/:id/reset-mfa', { schema: { params: idParams } }, (req) => changeStaff(req, 'reset-mfa'));

  // ---------------- auditoria ----------------
  app.get('/audit', async (req) => {
    await owner(req);
    const t = req.tenant!;
    const events = await tx(req, async (db) => (await db.execute(sql`SELECT seq, ts, actor, action, target, outcome, details
        FROM audit_log WHERE tenant_id = ${t.id} ORDER BY seq DESC LIMIT 100`)).rows);
    const integrity = await verifyAudit(app.db, cfg.auditKey, t.id, app.auditAnchor);
    return { integrity, events };
  });

  app.get('/today', async (req) => {
    await anyStaff(req);
    return { day: dayInTz(new Date(), req.tenant!.timezone) };
  });
}

export function sniffImage(b: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (!Buffer.isBuffer(b) || b.length < 12) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
