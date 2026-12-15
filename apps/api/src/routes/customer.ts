// Área do cliente: perfil + consentimento (LGPD), agendar, cancelar, remarcar, exportar e apagar a conta.
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { maskPhone } from '@agenda/shared';
import { withTenant } from '../db/pool.ts';
import { HttpError } from '../http.ts';
import { open, randomToken, sha256 } from '../crypto.ts';
import { revokeAllFor } from '../sessions.ts';
import { book, canCustomerChange, toDto, type AppointmentRow } from '../booking.ts';
import { UUID } from './public.ts';

export const CONSENT_VERSION = 'v1';
// Sem caracteres de controle nem invisíveis/de inversão de direção (evita nome que se disfarça no painel).
const NAME_PATTERN = '^[^\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\u3164\\ufeff\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}<>]{1,80}$';
const idParams = { type: 'object', additionalProperties: false, required: ['id', 'slug'], properties: { slug: { type: 'string' }, id: { type: 'string', pattern: UUID } } } as const;
const startsAtSchema = { type: 'string', maxLength: 40, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$' } as const;

export default async function customerRoutes(app: FastifyInstance) {
  const cfg = app.config;

  app.get('/me', async (req) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    return withTenant(app.db, t.id, async (tx) => {
      const row = (await tx.execute<{ phone_enc: string | null }>(sql`SELECT phone_enc FROM customers WHERE id = ${c.id}`)).rows[0];
      const phone = row?.phone_enc ? maskPhone(open(cfg.keyring, row.phone_enc, `customer-phone|${t.id}`)) : '';
      const appts = (await tx.execute<AppointmentRow>(sql`SELECT * FROM appointments WHERE tenant_id = ${t.id} AND customer_id = ${c.id}
          ORDER BY starts_at DESC LIMIT 60`)).rows;
      const now = Date.now();
      const upcoming = appts.filter((a) => a.status === 'booked' && new Date(a.ends_at).getTime() > now).reverse().map((a) => toDto(t, a));
      const past = appts.filter((a) => !(a.status === 'booked' && new Date(a.ends_at).getTime() > now)).slice(0, 20).map((a) => toDto(t, a));
      return { name: c.name, phone, consented: c.consented, upcoming, past };
    });
  });

  app.put('/me', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['name', 'consent'],
        properties: { name: { type: 'string', pattern: NAME_PATTERN }, consent: { type: 'boolean', const: true } },
      },
    },
  }, async (req) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    const name = (req.body as { name: string }).name.normalize('NFC').trim().replace(/\s+/g, ' ');
    if (!name) throw new HttpError(400, 'invalid_request', 'Digite seu nome.');
    await withTenant(app.db, t.id, (tx) => tx.execute(sql`UPDATE customers SET name = ${name},
        consent_at = COALESCE(consent_at, now()), consent_version = COALESCE(consent_version, ${CONSENT_VERSION}) WHERE id = ${c.id}`));
    if (!c.consented) await app.audit(req, { actor: `customer:${c.id}`, action: 'customer.consent', outcome: 'success', details: { version: CONSENT_VERSION } });
    return { ok: true, name };
  });

  // LGPD: portabilidade — tudo o que a empresa guarda sobre a pessoa.
  app.get('/me/export', async (req, reply) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    const data = await withTenant(app.db, t.id, async (tx) => {
      const row = (await tx.execute<{ name: string | null; phone_enc: string | null; consent_at: Date | null; consent_version: string | null; created_at: Date }>(sql`
          SELECT name, phone_enc, consent_at, consent_version, created_at FROM customers WHERE id = ${c.id}`)).rows[0]!;
      const appts = (await tx.execute<AppointmentRow>(sql`SELECT * FROM appointments WHERE tenant_id = ${t.id} AND customer_id = ${c.id} ORDER BY starts_at`)).rows;
      return {
        empresa: t.name, geradoEm: new Date().toISOString(),
        cliente: { nome: row.name, telefone: row.phone_enc ? open(cfg.keyring, row.phone_enc, `customer-phone|${t.id}`) : null,
          consentimentoEm: row.consent_at, versaoConsentimento: row.consent_version, cadastradoEm: row.created_at },
        agendamentos: appts.map((a) => ({ servico: a.service_name, profissional: a.professional_name, inicio: a.starts_at, fim: a.ends_at, situacao: a.status, precoCentavos: a.price_cents })),
      };
    });
    await app.audit(req, { actor: `customer:${c.id}`, action: 'customer.export', outcome: 'success' });
    return reply.header('Content-Disposition', `attachment; filename="meus-dados-${t.slug}.json"`).send(data);
  });

  // LGPD: apagar a conta. Agendamentos futuros são cancelados; nome e telefone são apagados de verdade
  // (o histórico de atendimentos fica anônimo para a contabilidade da empresa).
  app.delete('/me', async (req, reply) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    await withTenant(app.db, t.id, async (tx) => {
      await tx.execute(sql`UPDATE appointments SET status = 'cancelled', cancelled_by = 'customer', cancelled_at = now(), updated_at = now()
          WHERE tenant_id = ${t.id} AND customer_id = ${c.id} AND status = 'booked' AND starts_at > now()`);
      await tx.execute(sql`UPDATE customers SET name = NULL, phone_enc = NULL, phone_hash = ${sha256(randomToken(32))},
          status = 'deleted', deleted_at = now(), session_epoch = session_epoch + 1 WHERE id = ${c.id}`);
      await revokeAllFor(tx, t.id, 'customer', c.id);
    });
    app.clearSessionCookie(reply, 'customer', t.slug);
    await app.audit(req, { actor: `customer:${c.id}`, action: 'customer.delete', outcome: 'success' });
    return reply.code(204).send();
  });

  app.post('/appointments', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['serviceId', 'startsAt'],
        properties: {
          serviceId: { type: 'string', pattern: UUID },
          professionalId: { anyOf: [{ type: 'string', pattern: UUID }, { type: 'null' }] },
          startsAt: startsAtSchema,
        },
      },
    },
  }, async (req, reply) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    if (!c.name || !c.consented) throw new HttpError(409, 'profile_required', 'Falta só seu nome para confirmar.');
    const b = req.body as { serviceId: string; professionalId?: string | null; startsAt: string };
    const a = await withTenant(app.db, t.id, async (tx) => {
      // Serializa pedidos do mesmo cliente (o limite de agendamentos ativos não pode ser furado em paralelo).
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'book:' + c.id}))`);
      const n = Number((await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM appointments
          WHERE tenant_id = ${t.id} AND customer_id = ${c.id} AND status = 'booked' AND ends_at > now()`)).rows[0]?.n ?? 0);
      if (n >= t.maxActiveBookings) {
        throw new HttpError(409, 'too_many_bookings', `Você já tem ${n} horário(s) marcado(s). Cancele ou espere um deles passar para marcar outro.`);
      }
      // Anti-"segurar horário": quem cancelou (ou remarcou) muitas vezes nas últimas 24 h não marca de novo agora.
      // Cancelar continua sempre liberado — devolver um horário é bom para todos.
      const cancels = Number((await tx.execute<{ n: string }>(sql`SELECT count(*) AS n FROM appointments
          WHERE tenant_id = ${t.id} AND customer_id = ${c.id} AND cancelled_by = 'customer' AND cancelled_at > now() - interval '1 day'`)).rows[0]?.n ?? 0);
      if (cancels >= app.config.maxCustomerCancelsPerDay) {
        throw new HttpError(429, 'too_many_cancellations', 'Você cancelou vários horários hoje. Para marcar de novo, tente amanhã ou fale com a empresa.', { retryAfter: 3600 });
      }
      return book(tx, t, c.id, { serviceId: b.serviceId, professionalId: b.professionalId ?? null, startsAt: b.startsAt });
    });
    await app.audit(req, { actor: `customer:${c.id}`, action: 'appointment.create', outcome: 'success', target: a.id });
    return reply.code(201).send({
      id: a.id, serviceId: a.service.id, serviceName: a.service.name, professionalId: a.professionalId, professionalName: a.professionalName,
      startsAt: a.startsAt.toISOString(), endsAt: a.endsAt.toISOString(), status: 'booked', priceCents: a.service.price_cents, canChange: true,
    });
  });

  async function ownAppointment(tx: Parameters<Parameters<typeof withTenant>[2]>[0], tenantId: string, customerId: string, id: string) {
    // Filtra por cliente: o id de agendamento de outra pessoa simplesmente "não existe" (anti-IDOR).
    const a = (await tx.execute<AppointmentRow>(sql`SELECT * FROM appointments
        WHERE id = ${id} AND tenant_id = ${tenantId} AND customer_id = ${customerId} FOR UPDATE`)).rows[0];
    if (!a) throw new HttpError(404, 'not_found', 'Agendamento não encontrado');
    return a;
  }

  app.post('/appointments/:id/cancel', { schema: { params: idParams } }, async (req) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    const { id } = req.params as { id: string };
    await withTenant(app.db, t.id, async (tx) => {
      const a = await ownAppointment(tx, t.id, c.id, id);
      if (a.status !== 'booked') throw new HttpError(409, 'not_active', 'Este agendamento já não está ativo.');
      if (!canCustomerChange(t, a)) throw new HttpError(409, 'too_late', 'Está muito em cima da hora para cancelar pelo app. Fale direto com a empresa.');
      await tx.execute(sql`UPDATE appointments SET status = 'cancelled', cancelled_by = 'customer', cancelled_at = now(), updated_at = now() WHERE id = ${id}`);
    });
    await app.audit(req, { actor: `customer:${c.id}`, action: 'appointment.cancel', outcome: 'success', target: id });
    return { ok: true };
  });

  app.post('/appointments/:id/reschedule', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      params: idParams,
      body: {
        type: 'object', additionalProperties: false, required: ['startsAt'],
        properties: { startsAt: startsAtSchema, professionalId: { anyOf: [{ type: 'string', pattern: UUID }, { type: 'null' }] } },
      },
    },
  }, async (req) => {
    const t = req.tenant!;
    const c = await app.customerAuth(req);
    const { id } = req.params as { id: string };
    const b = req.body as { startsAt: string; professionalId?: string | null };
    const created = await withTenant(app.db, t.id, async (tx) => {
      const a = await ownAppointment(tx, t.id, c.id, id);
      if (a.status !== 'booked') throw new HttpError(409, 'not_active', 'Este agendamento já não está ativo.');
      if (!canCustomerChange(t, a)) throw new HttpError(409, 'too_late', 'Está muito em cima da hora para remarcar pelo app. Fale direto com a empresa.');
      // Tudo numa transação: se o novo horário falhar, o antigo continua valendo.
      await tx.execute(sql`UPDATE appointments SET status = 'cancelled', cancelled_by = 'customer', cancelled_at = now(), updated_at = now() WHERE id = ${id}`);
      const n = await book(tx, t, c.id, {
        serviceId: a.service_id, professionalId: b.professionalId === undefined ? a.professional_id : b.professionalId, startsAt: b.startsAt,
      }, id);
      await tx.execute(sql`UPDATE appointments SET rescheduled_to = ${n.id} WHERE id = ${id}`);
      return n;
    });
    await app.audit(req, { actor: `customer:${c.id}`, action: 'appointment.reschedule', outcome: 'success', target: id, details: { to: created.id } });
    return {
      id: created.id, serviceId: created.service.id, serviceName: created.service.name, professionalId: created.professionalId,
      professionalName: created.professionalName, startsAt: created.startsAt.toISOString(), endsAt: created.endsAt.toISOString(),
      status: 'booked', priceCents: created.service.price_cents, canChange: true,
    };
  });
}
