// Restaura um backup cifrado num banco de destino e confere o resultado.
//   npm run restore -- <arquivo.agbk> [--target-url postgres://...]   (padrão: banco agendamentos_restore)
// Restaurar por cima do banco principal exige --yes (operação destrutiva).
import { runRestore } from './backup-lib.ts';
import { arg } from './lib.ts';

const file = process.argv[2];
if (!file || file.startsWith('--')) { console.error('Uso: npm run restore -- <arquivo.agbk> [--target-url URL] [--yes]'); process.exit(1); }
try {
  const r = await runRestore(process.env, file, { targetUrl: arg('target-url'), force: process.argv.includes('--yes') });
  console.log(`Restaurado em ${r.database}: ${JSON.stringify(r.counts)}`);
} catch (err) {
  console.error('Falha na restauração:', (err as Error).message);
  process.exit(1);
}
