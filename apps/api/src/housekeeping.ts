// Limpeza periódica de dados temporários (sessões vencidas, códigos antigos, contadores, desafios anti-robô).
// Usa o usuário da aplicação; cada empresa é limpa dentro da sua própria transação (RLS).
import { sql } from 'drizzle-orm';
import { withPlatform, withTenant, type Db } from './db/pool.ts';
import { safeErrorForLog } from './http.ts';

export async function purgeStale(db: Db): Promise<{ tenants: number }> {
  await withPlatform(db, async (tx) => {
    await tx.execute(sql`DELETE FROM pow_used WHERE expires_at < now()`);
    await tx.execute(sql`DELETE FROM rate_events WHERE created_at < now() - interval '2 days'`);
  });
  const ids = (await db.execute<{ id: string }>(sql`SELECT id FROM tenants`)).rows.map((r) => r.id);
  for (const id of ids) {
    await withTenant(db, id, async (tx) => {
      await tx.execute(sql`DELETE FROM sessions WHERE tenant_id = ${id} AND (expires_at < now() OR revoked_at < now() - interval '7 days')`);
      await tx.execute(sql`DELETE FROM otp_challenges WHERE tenant_id = ${id} AND created_at < now() - interval '2 days'`);
    });
  }
  return { tenants: ids.length };
}

export function startHousekeeping(db: Db, log: { error: (o: object, m: string) => void }): () => void {
  const run = () => purgeStale(db).catch((err) => log.error({ err: safeErrorForLog(err) }, 'limpeza periódica falhou'));
  void run();
  const t = setInterval(run, 3_600_000);
  t.unref();
  return () => clearInterval(t);
}
