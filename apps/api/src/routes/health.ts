// Saúde e métricas. /metrics exige token (Bearer) e fica desligado se METRICS_TOKEN não existir.
import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { safeEqual } from '../crypto.ts';

export default async function healthRoutes(app: FastifyInstance) {
  app.get('/health/live', async () => ({ status: 'ok' }));

  app.get('/health/ready', async (_req, reply) => {
    try {
      await app.db.execute(sql`SELECT 1`);
      return { status: 'ok', db: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'degraded', db: 'down' });
    }
  });

  app.get('/metrics', async (req, reply) => {
    const token = app.config.metricsToken;
    const got = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!token || !safeEqual(got, token)) return reply.code(404).send({ error: 'not_found', message: 'Não encontrado' });
    const m = app.metrics;
    const lines = ['# TYPE agenda_http_requests_total counter'];
    for (const [k, v] of m.requests) {
      const [method, route, status] = k.split(' ');
      lines.push(`agenda_http_requests_total{method="${method}",route="${(route ?? '').replace(/"/g, '')}",status="${status}"} ${v}`);
    }
    lines.push('# TYPE agenda_http_request_duration_seconds histogram');
    let acc = 0;
    m.buckets.forEach((b, i) => { acc += m.latency[i]!; lines.push(`agenda_http_request_duration_seconds_bucket{le="${b}"} ${acc}`); });
    lines.push(`agenda_http_request_duration_seconds_bucket{le="+Inf"} ${m.count}`);
    lines.push(`agenda_http_request_duration_seconds_sum ${m.sum.toFixed(6)}`, `agenda_http_request_duration_seconds_count ${m.count}`);
    const mem = process.memoryUsage();
    lines.push('# TYPE agenda_process_resident_memory_bytes gauge', `agenda_process_resident_memory_bytes ${mem.rss}`);
    lines.push('# TYPE agenda_process_uptime_seconds gauge', `agenda_process_uptime_seconds ${process.uptime().toFixed(0)}`);
    return reply.type('text/plain; version=0.0.4').send(`${lines.join('\n')}\n`);
  });
}
