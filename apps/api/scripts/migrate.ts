// npm run migrate            → aplica migrations pendentes
// npm run migrate:down       → reverte a última (pede --yes se o banco tiver agendamentos)
import { migrateUp, migrateDown, migrationStatus } from '../src/db/migrator.ts';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) { console.error('MIGRATION_DATABASE_URL não definido'); process.exit(1); }
const cmd = process.argv[2] ?? 'up';

try {
  if (cmd === 'up') {
    const applied = await migrateUp(url);
    console.log(applied.length ? `Aplicadas: ${applied.join(', ')}` : 'Nada pendente.');
  } else if (cmd === 'down') {
    const reverted = await migrateDown(url, { steps: Number(process.argv[3] ?? 1) || 1, force: process.argv.includes('--yes') });
    console.log(reverted.length ? `Revertidas: ${reverted.join(', ')}` : 'Nada para reverter.');
  } else if (cmd === 'status') {
    for (const m of await migrationStatus(url)) console.log(`${m.applied ? '[x]' : '[ ]'} ${m.version}`);
  } else {
    console.error('Uso: migrate.ts up | down [n] [--yes] | status'); process.exit(1);
  }
} catch (err) {
  console.error('Falha na migration:', (err as Error).message);
  process.exit(1);
}
