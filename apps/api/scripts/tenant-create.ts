// Cria uma empresa nova com o dono convidado.
//   npm run tenant:create -- --slug minha-empresa --name "Minha Empresa" --owner-name "Fulana" --owner-phone "11999990000"
import { adminConfig, arg, createTenant, withOwnerClient } from './lib.ts';

const slug = arg('slug'); const name = arg('name'); const ownerName = arg('owner-name'); const ownerPhone = arg('owner-phone');
if (!slug || !name || !ownerName || !ownerPhone) {
  console.error('Uso: npm run tenant:create -- --slug <slug> --name <nome> --owner-name <nome do dono> --owner-phone <celular> [--timezone America/Sao_Paulo]');
  process.exit(1);
}
try {
  const { cfg, url } = adminConfig();
  const r = await withOwnerClient(url, (c) => createTenant(c, cfg, { slug, name, ownerName, ownerPhone, timezone: arg('timezone') }));
  console.log(`Empresa criada (${r.tenantId}).`);
  console.log(`Página de agendamento: ${cfg.publicOrigin}/${slug}`);
  console.log(`Painel (o dono entra com o celular e cadastra o autenticador em até 72 h): ${cfg.publicOrigin}/${slug}/painel`);
} catch (err) {
  console.error('Falha:', (err as Error).message);
  process.exit(1);
}
