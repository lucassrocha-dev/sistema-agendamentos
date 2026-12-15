// Ponto de entrada: carrega a configuração, conecta ao banco e sobe o servidor HTTP.
import { loadConfig } from './config.ts';
import { createDb } from './db/pool.ts';
import { createProvider } from './whatsapp.ts';
import { buildApp } from './app.ts';
import { startHousekeeping } from './housekeeping.ts';

const config = loadConfig(process.env);
const { pool, db } = createDb(config.databaseUrl);
const app = await buildApp({ config, db, whatsapp: createProvider(config) });
const stop = startHousekeeping(db, app.log);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'encerrando');
  stop();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.host, port: config.port });
if (config.whatsapp.provider === 'simulated') {
  app.log.warn('WhatsApp SIMULADO: nenhum código é enviado de verdade; o código aparece na tela (só desenvolvimento).');
}
