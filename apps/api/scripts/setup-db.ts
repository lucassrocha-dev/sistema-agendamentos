// Prepara o PostgreSQL local: papéis separados por função, bancos de dev e de teste e os arquivos
// apps/api/.env e apps/api/.env.test (ignorados pelo Git) com senhas e chaves aleatórias.
// Idempotente: se os .env já existem, reaproveita as senhas e chaves (trocar chaves tornaria
// ilegíveis os dados cifrados).
//
//   agenda_owner → dono do schema; usado só pelas migrations e scripts administrativos.
//   agenda_app   → usado pela API; só SELECT/INSERT/UPDATE/DELETE concedidos tabela a tabela, sob RLS.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const apiDir = path.resolve(here, '..');
const adminFile = path.join(root, '.secrets', 'postgres-admin.env');

function parseEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

function pick(env: NodeJS.ProcessEnv, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.flatMap((k) => (env[k] ? [[k, env[k]!]] : [])));
}

const randPassword = () => crypto.randomBytes(24).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x');
const randKey = () => crypto.randomBytes(32).toString('base64');

// Senha do superusuário: variável de ambiente (CI, Linux) ou .secrets/postgres-admin.env (Windows).
const admin = { ...parseEnv(adminFile), ...pick(process.env, ['PGADMIN_USER', 'PGADMIN_PASSWORD']) };
if (!admin.PGADMIN_PASSWORD) {
  console.error(`Defina PGADMIN_PASSWORD (variável de ambiente ou ${adminFile}).`);
  process.exit(1);
}
// Pasta do pg_dump/pg_restore; vazio = procurar no PATH.
const pgBinDefault = process.env.PG_BIN ?? '';
const host = process.env.PGHOST ?? '127.0.0.1';
const port = Number(process.env.PGPORT ?? 5432);

const devEnvFile = path.join(apiDir, '.env');
const testEnvFile = path.join(apiDir, '.env.test');
const prevDev = parseEnv(devEnvFile);
const prevTest = parseEnv(testEnvFile);
const pwFromUrl = (url: string | undefined) => (url ? decodeURIComponent(new URL(url).password) : undefined);

const ownerPw = pwFromUrl(prevDev.MIGRATION_DATABASE_URL) ?? randPassword();
const appPw = pwFromUrl(prevDev.DATABASE_URL) ?? randPassword();

const superClient = (database: string) => new pg.Client({
  host, port, database, user: admin.PGADMIN_USER ?? 'postgres', password: admin.PGADMIN_PASSWORD,
});

async function main() {
  const c = superClient('postgres');
  await c.connect();
  const lit = (s: string) => c.escapeLiteral(s);
  for (const [role, pw] of [['agenda_owner', ownerPw], ['agenda_app', appPw]] as const) {
    const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
    const verb = exists ? 'ALTER' : 'CREATE';
    await c.query(`${verb} ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(pw)} CONNECTION LIMIT 40`);
  }
  for (const db of ['agendamentos', 'agendamentos_test', 'agendamentos_restore']) {
    const exists = (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])).rowCount;
    if (!exists) await c.query(`CREATE DATABASE ${db} OWNER agenda_owner ENCODING 'UTF8' TEMPLATE template0`);
    await c.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
    await c.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${db} TO agenda_owner`);
    await c.query(`GRANT CONNECT ON DATABASE ${db} TO agenda_app`);
    const d = superClient(db);
    await d.connect();
    await d.query('ALTER SCHEMA public OWNER TO agenda_owner');
    await d.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
    await d.query('GRANT USAGE ON SCHEMA public TO agenda_app');
    // btree_gist é necessária para a constraint de exclusão (profissional + intervalo de tempo).
    await d.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
    await d.end();
  }
  await c.end();

  const url = (user: string, pw: string, db: string) => `postgres://${user}:${encodeURIComponent(pw)}@${host}:${port}/${db}`;
  const keys = (prev: Record<string, string>) => ({
    DATA_KEYS: prev.DATA_KEYS ?? `k1:${randKey()}`,
    DATA_ACTIVE_KEY: prev.DATA_ACTIVE_KEY ?? 'k1',
    LOOKUP_KEY: prev.LOOKUP_KEY ?? randKey(),
    OTP_PEPPER: prev.OTP_PEPPER ?? randKey(),
    AUDIT_HMAC_KEY: prev.AUDIT_HMAC_KEY ?? randKey(),
    POW_KEY: prev.POW_KEY ?? randKey(),
    BACKUP_KEY: prev.BACKUP_KEY ?? randKey(),
    METRICS_TOKEN: prev.METRICS_TOKEN ?? crypto.randomBytes(24).toString('base64url'),
  });
  const write = (file: string, lines: Record<string, string>) => {
    const body = ['# Gerado por npm run db:setup — NÃO versionar. Contém senhas e chaves.',
      ...Object.entries(lines).map(([k, v]) => `${k}=${v}`), ''].join('\n');
    fs.writeFileSync(file, body, { mode: 0o600 });
  };
  write(devEnvFile, {
    NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3300', PUBLIC_ORIGIN: 'http://localhost:5173',
    DATABASE_URL: url('agenda_app', appPw, 'agendamentos'),
    MIGRATION_DATABASE_URL: url('agenda_owner', ownerPw, 'agendamentos'),
    PG_BIN: prevDev.PG_BIN ?? pgBinDefault,
    ...keys(prevDev),
    AUDIT_ANCHOR_FILE: prevDev.AUDIT_ANCHOR_FILE ?? '../../.secrets/audit-anchor.json',
    BACKUP_DIR: prevDev.BACKUP_DIR ?? '../../backups',
    WHATSAPP_PROVIDER: 'simulated',
  });
  write(testEnvFile, {
    NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '0', PUBLIC_ORIGIN: 'http://localhost:5173',
    DATABASE_URL: url('agenda_app', appPw, 'agendamentos_test'),
    MIGRATION_DATABASE_URL: url('agenda_owner', ownerPw, 'agendamentos_test'),
    PG_BIN: prevTest.PG_BIN ?? pgBinDefault,
    ...keys(prevTest),
    AUDIT_ANCHOR_FILE: '',
    BACKUP_DIR: prevTest.BACKUP_DIR ?? '../../backups/test',
    WHATSAPP_PROVIDER: 'simulated',
  });
  console.log('OK: papéis agenda_owner/agenda_app, bancos agendamentos, agendamentos_test e agendamentos_restore, apps/api/.env e .env.test');
}

main().catch((err) => { console.error('Falha:', err.message); process.exit(1); });
