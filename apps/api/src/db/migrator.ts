// Migrations versionadas em SQL puro (NNN_nome.up.sql / NNN_nome.down.sql) com rollback.
// O drizzle-kit não gera "down", por isso o histórico fica em SQL revisável, aplicado aqui:
//  - cada migration roda numa transação (falha parcial = nada aplicado);
//  - checksum SHA-256 detecta migration já aplicada que foi editada depois (erro, não silêncio);
//  - advisory lock impede duas execuções simultâneas.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const LOCK_ID = 727_001;

interface MigrationFile { version: string; up: string; down: string | null; checksum: string }

export function loadMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  const files = fs.readdirSync(dir).filter((f) => /^\d{3}_[a-z0-9_]+\.up\.sql$/.test(f)).sort();
  return files.map((f) => {
    const version = f.replace(/\.up\.sql$/, '');
    const up = fs.readFileSync(path.join(dir, f), 'utf8');
    const downPath = path.join(dir, `${version}.down.sql`);
    return {
      version, up,
      down: fs.existsSync(downPath) ? fs.readFileSync(downPath, 'utf8') : null,
      checksum: crypto.createHash('sha256').update(up).digest('hex'),
    };
  });
}

async function withLockedClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url, application_name: 'agenda-migrate' });
  await c.connect();
  try {
    await c.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    return await fn(c);
  } finally {
    await c.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    await c.end();
  }
}

async function appliedMap(c: pg.Client): Promise<Map<string, string>> {
  const r = await c.query<{ version: string; checksum: string }>('SELECT version, checksum FROM schema_migrations ORDER BY version');
  return new Map(r.rows.map((x) => [x.version, x.checksum]));
}

export async function migrateUp(url: string, dir = MIGRATIONS_DIR): Promise<string[]> {
  const all = loadMigrations(dir);
  return withLockedClient(url, async (c) => {
    const applied = await appliedMap(c);
    for (const m of all) {
      const sum = applied.get(m.version);
      if (sum && sum !== m.checksum) throw new Error(`Migration ${m.version} foi alterada depois de aplicada (checksum diferente)`);
    }
    const done: string[] = [];
    for (const m of all.filter((x) => !applied.has(x.version))) {
      await c.query('BEGIN');
      try {
        await c.query(m.up);
        await c.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [m.version, m.checksum]);
        await c.query('COMMIT');
        done.push(m.version);
      } catch (err) {
        await c.query('ROLLBACK');
        throw new Error(`${m.version}: ${(err as Error).message}`);
      }
    }
    return done;
  });
}

export async function migrateDown(url: string, opts: { steps?: number; force?: boolean } = {}, dir = MIGRATIONS_DIR): Promise<string[]> {
  const all = new Map(loadMigrations(dir).map((m) => [m.version, m]));
  return withLockedClient(url, async (c) => {
    const applied = [...(await appliedMap(c)).keys()].reverse().slice(0, opts.steps ?? 1);
    if (!opts.force && applied.length) {
      const hasData = await c.query("SELECT to_regclass('public.appointments') IS NOT NULL AS t").then(async (r) =>
        r.rows[0]?.t ? (await c.query('SELECT EXISTS (SELECT 1 FROM appointments) AS e')).rows[0]?.e : false);
      if (hasData) throw new Error('O banco tem agendamentos. Faça backup (npm run backup) e repita com --yes.');
    }
    const done: string[] = [];
    for (const version of applied) {
      const m = all.get(version);
      if (!m?.down) throw new Error(`Migration ${version} não tem arquivo .down.sql (irreversível — veja docs)`);
      await c.query('BEGIN');
      try {
        await c.query(m.down);
        await c.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
        await c.query('COMMIT');
        done.push(version);
      } catch (err) {
        await c.query('ROLLBACK');
        throw new Error(`${version} (down): ${(err as Error).message}`);
      }
    }
    return done;
  });
}

export async function migrationStatus(url: string, dir = MIGRATIONS_DIR) {
  const all = loadMigrations(dir);
  return withLockedClient(url, async (c) => {
    const applied = await appliedMap(c);
    return all.map((m) => ({ version: m.version, applied: applied.has(m.version), changed: applied.has(m.version) && applied.get(m.version) !== m.checksum }));
  });
}
