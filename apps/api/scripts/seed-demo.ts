// Dados de demonstração (fictícios) para abrir e testar: duas empresas com visuais diferentes.
// Telefones sintéticos; o provedor simulado mostra o código na tela, nada é enviado.
import { adminConfig, createTenant, withOwnerClient } from './lib.ts';

const DEMOS = [
  {
    slug: 'studio-aurora', name: 'Studio Aurora', tagline: 'Cabelo, unhas e sobrancelhas com hora marcada',
    ownerName: 'Ana (dona)', ownerPhone: '11990000001',
    about: 'Um estúdio pequeno e tranquilo, pensado para você sair renovada sem pressa.\n\nTrabalhamos só com hora marcada, então ninguém espera: você chega, toma um café e é atendida no seu horário.',
    address: 'Rua das Acácias, 210, Vila Mariana, São Paulo, SP', contactPhone: '(11) 3333-0001',
    theme: { primary: '#9c4f72', accent: '#f2c6d2', background: '#fdf8f9', surface: '#ffffff', text: '#3b2631', font: 'delicate', radius: 'round', mode: 'light' },
    services: [['Corte feminino', 'Lavagem, corte e finalização', 60, 9000], ['Escova', 'Escova modeladora', 45, 6000],
      ['Manicure', 'Cutilagem e esmaltação', 40, 4000], ['Design de sobrancelha', 'Com pinça e linha', 30, 4500]],
    pros: [['Juliana', 'Cabeleireira há 10 anos', [0, 1]], ['Marcos', 'Especialista em cortes', [0, 1]], ['Bia', 'Manicure e designer', [2, 3]]],
  },
  {
    slug: 'barbearia-norte', name: 'Barbearia Norte', tagline: 'Corte e barba sem fila',
    ownerName: 'Carlos (dono)', ownerPhone: '21990000002',
    about: 'Barbearia de bairro, do jeito clássico: toalha quente, navalha e conversa boa.\n\nMarque pelo celular e chegue na hora, sem fila.',
    address: 'Rua do Porto, 45, Tijuca, Rio de Janeiro, RJ', contactPhone: '(21) 3333-0002',
    theme: { primary: '#d4a24c', accent: '#e85d3a', background: '#121212', surface: '#1e1e1e', text: '#f5efe6', font: 'serif', radius: 'square', mode: 'dark' },
    services: [['Corte', 'Máquina e tesoura', 30, 5000], ['Barba', 'Toalha quente e navalha', 30, 4000], ['Corte + barba', 'O combo completo', 60, 8000]],
    pros: [['Rafa', 'Barbeiro', [0, 1, 2]], ['Diego', 'Barbeiro', [0, 1, 2]]],
  },
] as const;

try {
  const { cfg, url } = adminConfig();
  await withOwnerClient(url, async (c) => {
    for (const d of DEMOS) {
      // Texto de apresentação e endereço (fictícios): preenche só o que ainda estiver vazio.
      const fill = () => c.query(`UPDATE tenants SET about = CASE WHEN about = '' THEN $2 ELSE about END,
          address = CASE WHEN address = '' THEN $3 ELSE address END, contact_phone = CASE WHEN contact_phone = '' THEN $4 ELSE contact_phone END
          WHERE slug = $1`, [d.slug, d.about, d.address, d.contactPhone]);
      const exists = (await c.query('SELECT 1 FROM tenants WHERE slug = $1', [d.slug])).rowCount;
      if (exists) { await fill(); console.log(`${d.slug}: já existe (apresentação completada se estava vazia)`); continue; }
      const { tenantId } = await createTenant(c, cfg, { ...d, theme: { ...d.theme }, inviteHours: 24 * 30 });
      await fill();
      const sids: string[] = [];
      for (const [i, [name, description, dur, price]] of d.services.entries()) {
        sids.push((await c.query<{ id: string }>('INSERT INTO services (tenant_id, name, description, duration_min, price_cents, sort) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [tenantId, name, description, dur, price, i])).rows[0]!.id);
      }
      for (const [i, [name, bio, svc]] of d.pros.entries()) {
        const pid = (await c.query<{ id: string }>('INSERT INTO professionals (tenant_id, name, bio, sort) VALUES ($1,$2,$3,$4) RETURNING id', [tenantId, name, bio, i])).rows[0]!.id;
        for (const s of svc) await c.query('INSERT INTO professional_services (tenant_id, professional_id, service_id) VALUES ($1,$2,$3)', [tenantId, pid, sids[s]]);
        for (let wd = 1; wd <= 6; wd++) {
          // Seg–sex 9h–12h e 13h–19h; sábado 9h–14h.
          const shifts = wd === 6 ? [[540, 840]] : [[540, 720], [780, 1140]];
          for (const [s, e] of shifts) {
            await c.query('INSERT INTO working_hours (tenant_id, professional_id, weekday, start_min, end_min) VALUES ($1,$2,$3,$4,$5)', [tenantId, pid, wd, s, e]);
          }
        }
      }
      console.log(`${d.slug}: criada → ${cfg.publicOrigin}/${d.slug}  (painel: /${d.slug}/painel, dono ${d.ownerPhone})`);
    }
  });
} catch (err) {
  console.error('Falha:', (err as Error).message);
  process.exit(1);
}
