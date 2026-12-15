// Núcleo de backup/restauração (usado pelos scripts e pelos testes).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';

const MAGIC = Buffer.from('AGBK1');
const IV_LEN = 12;
const TAG_LEN = 16;

interface Env { [k: string]: string | undefined }

function backupKey(env: Env): Buffer {
  const k = Buffer.from(env.BACKUP_KEY ?? '', 'base64');
  if (k.length !== 32) throw new Error('BACKUP_KEY deve ter 32 bytes em base64');
  return k;
}

function pgBin(env: Env, tool: 'pg_dump' | 'pg_restore'): string {
  const dir = env.PG_BIN ?? '';
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  return dir ? path.join(dir, exe) : exe;
}

/** Executa sem shell; a senha vai por variável de ambiente (nunca na linha de comando). */
function run(cmd: string, args: string[], url: string): Promise<void> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, {
      shell: false, windowsHide: true,
      env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password), PGHOST: u.hostname, PGPORT: u.port || '5432',
        PGUSER: decodeURIComponent(u.username), PGDATABASE: u.pathname.slice(1) },
    });
    let err = '';
    p.stderr.on('data', (d) => { err += String(d); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} terminou com código ${code}: ${err.slice(0, 500)}`))));
  });
}

async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}

export async function runBackup(env: Env, opts: { keep?: number } = {}) {
  const url = env.MIGRATION_DATABASE_URL;
  if (!url) throw new Error('MIGRATION_DATABASE_URL não definido');
  const key = backupKey(env);
  const dir = path.resolve(env.BACKUP_DIR ?? '../../backups');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agbk-'));
  const plain = path.join(tmp, 'dump.pgc');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.join(dir, `agendamentos-${stamp}.agbk`);
  try {
    // A extensão btree_gist pertence ao superusuário e já existe em todo banco criado pelo setup-db.
    await run(pgBin(env, 'pg_dump'), ['--format=custom', '--no-password', '--exclude-extension=btree_gist', `--file=${plain}`], url);
    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(MAGIC);
    const ws = fs.createWriteStream(out, { mode: 0o600 });
    ws.write(Buffer.concat([MAGIC, iv]));
    await pipeline(fs.createReadStream(plain), cipher, ws, { end: false });
    ws.end(cipher.getAuthTag());
    await new Promise<void>((res, rej) => { ws.on('finish', () => res()); ws.on('error', rej); });
    const sha = await sha256File(out);
    const bytes = fs.statSync(out).size;
    fs.writeFileSync(`${out}.json`, JSON.stringify({ file: path.basename(out), sha256: sha, bytes, createdAt: new Date().toISOString(), format: 'AGBK1/aes-256-gcm/pg_dump-custom' }, null, 2));
    // Retenção: mantém os N mais recentes.
    const keep = opts.keep ?? Number(env.BACKUP_KEEP ?? 14);
    const all = fs.readdirSync(dir).filter((f) => /^agendamentos-.*\.agbk$/.test(f)).sort();
    const removed: string[] = [];
    for (const f of all.slice(0, Math.max(0, all.length - keep))) {
      fs.rmSync(path.join(dir, f), { force: true }); fs.rmSync(path.join(dir, `${f}.json`), { force: true }); removed.push(f);
    }
    return { file: out, sha256: sha, bytes, removed };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Decifra e confere a integridade (tag GCM + SHA-256 do manifesto) ANTES de entregar o dump ao pg_restore. */
export async function decryptBackup(env: Env, file: string, dest: string): Promise<void> {
  const key = backupKey(env);
  const manifest = `${file}.json`;
  if (fs.existsSync(manifest)) {
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8')) as { sha256: string };
    if ((await sha256File(file)) !== m.sha256) throw new Error('SHA-256 do backup não confere com o manifesto (arquivo alterado ou corrompido)');
  }
  const size = fs.statSync(file).size;
  if (size < MAGIC.length + IV_LEN + TAG_LEN) throw new Error('arquivo de backup inválido');
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(MAGIC.length + IV_LEN);
  const tag = Buffer.alloc(TAG_LEN);
  fs.readSync(fd, head, 0, head.length, 0);
  fs.readSync(fd, tag, 0, TAG_LEN, size - TAG_LEN);
  fs.closeSync(fd);
  if (!head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('arquivo não é um backup AGBK1');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length));
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  try {
    await pipeline(fs.createReadStream(file, { start: head.length, end: size - TAG_LEN - 1 }), decipher, fs.createWriteStream(dest, { mode: 0o600 }));
  } catch {
    fs.rmSync(dest, { force: true });
    throw new Error('backup adulterado ou chave errada (falha na autenticação AES-GCM)');
  }
}

export async function runRestore(env: Env, file: string, opts: { targetUrl?: string; force?: boolean } = {}) {
  const base = env.MIGRATION_DATABASE_URL;
  if (!base) throw new Error('MIGRATION_DATABASE_URL não definido');
  const target = new URL(opts.targetUrl ?? base);
  if (!opts.targetUrl) target.pathname = '/agendamentos_restore';
  const mainDb = new URL(base).pathname.slice(1);
  if (target.pathname.slice(1) === mainDb && !opts.force) throw new Error(`Restaurar sobre o banco principal (${mainDb}) exige --yes`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agrs-'));
  const plain = path.join(tmp, 'dump.pgc');
  try {
    await decryptBackup(env, path.resolve(file), plain);
    await run(pgBin(env, 'pg_restore'), ['--clean', '--if-exists', '--no-owner', '--exit-on-error', '--single-transaction', '--no-password',
      `--dbname=${target.pathname.slice(1)}`, plain], target.toString());
    const c = new pg.Client({ connectionString: target.toString() });
    await c.connect();
    try {
      const counts: Record<string, number> = {};
      for (const t of ['tenants', 'services', 'professionals', 'customers', 'staff', 'appointments', 'audit_log', 'schema_migrations']) {
        counts[t] = Number((await c.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`)).rows[0]!.n);
      }
      return { database: target.pathname.slice(1), counts };
    } finally { await c.end(); }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
