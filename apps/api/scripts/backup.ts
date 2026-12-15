// Backup cifrado: pg_dump (formato custom) → AES-256-GCM com BACKUP_KEY → arquivo .agbk + manifesto com SHA-256.
// O dump em claro só existe por instantes numa pasta temporária e é apagado no fim (sucesso ou erro).
//   npm run backup                 (mantém os 14 mais recentes)
import { runBackup } from './backup-lib.ts';

try {
  const r = await runBackup(process.env);
  console.log(`Backup criado: ${r.file} (${r.bytes} bytes, sha256 ${r.sha256.slice(0, 16)}…)`);
  if (r.removed.length) console.log(`Removidos pela retenção: ${r.removed.join(', ')}`);
} catch (err) {
  console.error('Falha no backup:', (err as Error).message);
  process.exit(1);
}
