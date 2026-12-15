// Conexão com o PostgreSQL (usuário agenda_app, privilégio mínimo) e transações por empresa.
// Toda leitura/escrita de dados de uma empresa passa por withTenant(): a transação recebe
// app.tenant_id e as políticas de Row Level Security do banco filtram tudo pelo tenant.
// Mesmo que uma consulta esqueça o "WHERE tenant_id = ...", o banco não devolve dados de outra empresa.
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(url: string, max = 10): { pool: pg.Pool; db: Db } {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    application_name: 'agenda-api',
    statement_timeout: 5000, // consulta lenta não segura conexões para sempre
    idle_in_transaction_session_timeout: 10000,
    connectionTimeoutMillis: 5000,
  });
  // Erro em conexão ociosa não pode derrubar o processo.
  pool.on('error', () => {});
  return { pool, db: drizzle(pool, { schema }) };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function withTenant<T>(db: Db, tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(tenantId)) throw new Error('tenantId inválido');
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}

/** Transação sem empresa (tabelas globais: anti-robô, contadores, auditoria da plataforma). */
export async function withPlatform<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.tenant_id', '', true)`);
    return fn(tx);
  });
}
