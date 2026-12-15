// Servidor dos testes ponta a ponta (Playwright). Só roda contra o banco de TESTE:
// aplica migrations, limpa tudo, cria as empresas de demonstração e sobe a API servindo o build da web.
// WhatsApp sempre simulado: nenhuma mensagem real sai daqui.
import path from 'node:path';
import { migrateUp } from '../src/db/migrator.ts';
import { withOwnerClient } from './lib.ts';

const url = process.env.MIGRATION_DATABASE_URL ?? '';
if (process.env.NODE_ENV !== 'test' || !/\/agendamentos_test(\?|$)/.test(url)) {
  console.error('e2e-server recusado: use apenas com .env.test (banco agendamentos_test).');
  process.exit(1);
}
const port = process.env.E2E_PORT ?? '3100';
Object.assign(process.env, {
  PORT: port,
  PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
  WEB_DIST: path.resolve(import.meta.dirname, '../../web/dist'),
  WHATSAPP_PROVIDER: 'simulated',
  POW_DIFFICULTY: '8',
  LOG_LEVEL: 'warn',
});

await migrateUp(url);
await withOwnerClient(url, (c) => c.query(`TRUNCATE tenants, services, professionals, professional_services, working_hours, time_off, customers,
  staff, staff_recovery_codes, otp_challenges, sessions, appointments, audit_log, pow_used, rate_events RESTART IDENTITY CASCADE`));
await import('./seed-demo.ts');
await import('../src/server.ts');
