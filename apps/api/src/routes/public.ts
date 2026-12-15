// Rotas públicas da empresa: vitrine (marca, serviços, profissionais), horários livres e logo.
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { addDays, dayInTz, isValidDay, type TenantPublicDto } from '@agenda/shared';
import { withTenant } from '../db/pool.ts';
import { HttpError } from '../http.ts';
import { availability } from '../booking.ts';

export const UUID = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

export default async function publicRoutes(app: FastifyInstance) {
  app.get('/', async (req): Promise<TenantPublicDto> => {
    const t = req.tenant!;
    return withTenant(app.db, t.id, async (tx) => {
      const tr = (await tx.execute<{ tagline: string; address: string; contact_phone: string; theme: Record<string, string>; logo_version: number; has_logo: boolean;
          about: string; banner_version: number; has_banner: boolean }>(sql`
          SELECT tagline, address, contact_phone, theme, logo_version, logo IS NOT NULL AS has_logo, about, banner_version, banner IS NOT NULL AS has_banner
          FROM tenants WHERE id = ${t.id}`)).rows[0]!;
      const services = (await tx.execute<{ id: string; name: string; description: string; duration_min: number; price_cents: number; pros: string[] | null }>(sql`
          SELECT s.id, s.name, s.description, s.duration_min, s.price_cents,
                 array_agg(p.id ORDER BY p.sort, p.name) FILTER (WHERE p.id IS NOT NULL) AS pros
          FROM services s
          LEFT JOIN professional_services ps ON ps.service_id = s.id AND ps.tenant_id = s.tenant_id
          LEFT JOIN professionals p ON p.id = ps.professional_id AND p.active
          WHERE s.tenant_id = ${t.id} AND s.active GROUP BY s.id ORDER BY s.sort, s.name`)).rows;
      const pros = (await tx.execute<{ id: string; name: string; bio: string; svcs: string[] | null }>(sql`
          SELECT p.id, p.name, p.bio, array_agg(s.id ORDER BY s.sort, s.name) FILTER (WHERE s.id IS NOT NULL) AS svcs
          FROM professionals p
          LEFT JOIN professional_services ps ON ps.professional_id = p.id AND ps.tenant_id = p.tenant_id
          LEFT JOIN services s ON s.id = ps.service_id AND s.active
          WHERE p.tenant_id = ${t.id} AND p.active GROUP BY p.id ORDER BY p.sort, p.name`)).rows;
      return {
        slug: t.slug, name: t.name, tagline: tr.tagline, address: tr.address, contactPhone: tr.contact_phone, timezone: t.timezone,
        theme: tr.theme, logoUrl: tr.has_logo ? `/api/v1/t/${t.slug}/logo?v=${tr.logo_version}` : null,
        bannerUrl: tr.has_banner ? `/api/v1/t/${t.slug}/banner?v=${tr.banner_version}` : null, about: tr.about,
        rules: { minNoticeMin: t.minNoticeMin, maxDaysAhead: t.maxDaysAhead, cancelNoticeMin: t.cancelNoticeMin, slotStepMin: t.slotStepMin },
        services: services.map((s) => ({ id: s.id, name: s.name, description: s.description, durationMin: s.duration_min, priceCents: s.price_cents, professionalIds: s.pros ?? [] }))
          .filter((s) => s.professionalIds.length > 0),
        professionals: pros.map((p) => ({ id: p.id, name: p.name, bio: p.bio, serviceIds: p.svcs ?? [] })),
      };
    });
  });

  app.get('/availability', {
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: {
      querystring: {
        type: 'object', additionalProperties: false, required: ['serviceId', 'from'],
        properties: {
          serviceId: { type: 'string', pattern: UUID },
          professionalId: { type: 'string', pattern: UUID },
          from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          days: { type: 'integer', minimum: 1, maximum: 14, default: 7 },
        },
      },
    },
  }, async (req) => {
    const t = req.tenant!;
    const q = req.query as { serviceId: string; professionalId?: string; from: string; days: number };
    if (!isValidDay(q.from)) throw new HttpError(400, 'invalid_request', 'Data inválida');
    const today = dayInTz(new Date(), t.timezone);
    const from = q.from < today ? today : q.from;
    if (from > addDays(today, t.maxDaysAhead)) return { timezone: t.timezone, days: {} };
    const r = await withTenant(app.db, t.id, (tx) => availability(tx, t, { serviceId: q.serviceId, professionalId: q.professionalId ?? null, fromDay: from, days: q.days }));
    return { timezone: t.timezone, days: r.days };
  });

  // Banner (fundo do topo da página): mesmas regras do logo — tipo conferido no envio, servido isolado (sandbox).
  app.get('/banner', async (req, reply) => {
    const t = req.tenant!;
    const r = (await withTenant(app.db, t.id, (tx) => tx.execute<{ banner: Buffer | null; banner_mime: string | null }>(sql`
        SELECT banner, banner_mime FROM tenants WHERE id = ${t.id}`))).rows[0];
    if (!r?.banner || !r.banner_mime) throw new HttpError(404, 'not_found', 'Não encontrado');
    return reply.type(r.banner_mime).header('Cache-Control', 'public, max-age=86400')
      .header('Content-Security-Policy', "default-src 'none'; sandbox").send(r.banner);
  });

  app.get('/logo', async (req, reply) => {
    const t = req.tenant!;
    const r = (await app.db.execute<{ logo: Buffer | null; logo_mime: string | null }>(sql`SELECT logo, logo_mime FROM tenants WHERE id = ${t.id}`)).rows[0];
    if (!r?.logo || !r.logo_mime) throw new HttpError(404, 'not_found', 'Não encontrado');
    return reply.type(r.logo_mime).header('Cache-Control', 'public, max-age=86400')
      .header('Content-Security-Policy', "default-src 'none'; sandbox").send(r.logo);
  });
}
