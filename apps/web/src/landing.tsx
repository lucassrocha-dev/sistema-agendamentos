// Página de apresentação da empresa (primeira tela do link): quem é, o que faz, quanto custa e onde fica.
// Tudo leva ao mesmo lugar — "Agendar horário" — e tocar num serviço já abre o agendamento com ele escolhido.
import { Link, useParams } from 'react-router';
import { formatPrice, type TenantPublicDto } from '@agenda/shared';
import { BrandHeader, FullPageMessage, Shell, Spinner, useTenant } from './ui.tsx';
import { StickyBar } from './booking.tsx';

const durationLabel = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`);

export default function LandingPage() {
  const { slug = '' } = useParams();
  const { tenant, error } = useTenant(slug);
  if (error) return <FullPageMessage title={error} />;
  if (!tenant) return <Shell tenant={null}><Spinner /></Shell>;
  return <Landing tenant={tenant} />;
}

function Landing({ tenant }: { tenant: TenantPublicDto }) {
  const book = `/${tenant.slug}/agendar`;
  const services = tenant.services.filter((s) => s.professionalIds.length > 0);
  const paragraphs = tenant.about.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const mapsUrl = tenant.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(tenant.address)}` : null;
  const tel = tenant.contactPhone.replace(/[^\d+]/g, '');
  const from = services.length ? Math.min(...services.map((s) => s.priceCents)) : null;

  return (
    <Shell tenant={tenant}>
      <BrandHeader tenant={tenant}
        right={<Link to={`/${tenant.slug}/meus-horarios`} className="text-[0.95rem] font-semibold underline underline-offset-4 shrink-0">Meus horários</Link>}>
        <Link to={book} className="mt-5 inline-flex min-h-12 items-center rounded-ui bg-accent px-6 font-bold text-on-accent shadow-[0_8px_24px_-10px_rgb(0_0_0/0.5)]">
          Agendar horário
        </Link>
      </BrandHeader>

      {paragraphs.length > 0 && (
        <section aria-labelledby="h-sobre" className="pt-7 reveal">
          <h2 id="h-sobre" className="text-xl font-bold">Quem somos</h2>
          <div className="mt-2 flex flex-col gap-3 text-[1.02rem] leading-relaxed max-w-[60ch]">
            {paragraphs.map((p, i) => <p key={i} className="whitespace-pre-line">{p}</p>)}
          </div>
        </section>
      )}

      <section aria-labelledby="h-servicos" className="pt-8 reveal">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="h-servicos" className="text-xl font-bold">Serviços</h2>
          {from !== null && <span className="text-sm text-muted">a partir de {formatPrice(from)}</span>}
        </div>
        {services.length === 0
          ? <p className="mt-2 text-muted">Em breve, horários pela internet.</p>
          : (
            <ul className="mt-3 flex flex-col divide-y divide-line rounded-ui border border-line bg-surface overflow-hidden stagger">
              {services.map((s) => (
                <li key={s.id}>
                  <Link to={`${book}?servico=${s.id}`} className="flex items-center gap-4 px-4 py-4 transition-colors hover:bg-brand-soft focus-visible:bg-brand-soft">
                    <span className="flex-1 min-w-0">
                      <span className="block font-bold text-[1.05rem]">{s.name}</span>
                      {s.description && <span className="block text-muted text-[0.93rem] leading-snug">{s.description}</span>}
                      <span className="block text-muted text-sm mt-0.5">{durationLabel(s.durationMin)}</span>
                    </span>
                    <span className="text-right">
                      <span className="block font-bold whitespace-nowrap">{formatPrice(s.priceCents)}</span>
                      <span className="block text-sm font-semibold text-brand">Agendar</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </section>

      {tenant.professionals.length > 0 && (
        <section aria-labelledby="h-equipe" className="pt-8 reveal">
          <h2 id="h-equipe" className="text-xl font-bold">Quem vai te atender</h2>
          <ul className="mt-3 grid grid-cols-2 gap-2.5 stagger">
            {tenant.professionals.map((p) => (
              <li key={p.id} className="lift rounded-ui bg-surface border border-line p-3.5">
                <span aria-hidden className="grid size-11 place-items-center rounded-full bg-brand text-on-brand font-bold">{p.name.charAt(0).toUpperCase()}</span>
                <span className="mt-2 block font-bold leading-tight">{p.name}</span>
                {p.bio && <span className="block text-muted text-sm leading-snug">{p.bio}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(tenant.address || tel) && (
        <section aria-labelledby="h-onde" className="pt-8 reveal">
          <h2 id="h-onde" className="text-xl font-bold">Onde estamos</h2>
          <div className="mt-3 rounded-ui bg-brand-soft p-4 flex flex-col gap-3">
            {tenant.address && <p className="text-[1.02rem] leading-snug font-semibold">{tenant.address}</p>}
            <div className="flex flex-wrap gap-2">
              {mapsUrl && (
                <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-ui bg-surface px-4 font-semibold border border-line">
                  Abrir no mapa
                </a>
              )}
              {tel && (
                <a href={`tel:${tel}`} className="inline-flex min-h-11 items-center rounded-ui bg-surface px-4 font-semibold border border-line">
                  Ligar {tenant.contactPhone}
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      <StickyBar>
        <span className="min-w-0">
          <span className="block font-bold truncate">{tenant.name}</span>
          <span className="block text-sm text-muted">Sem senha, confirmação pelo WhatsApp</span>
        </span>
        <Link to={book} className="inline-flex min-h-12 shrink-0 items-center rounded-ui bg-brand px-5 font-semibold text-on-brand">Agendar</Link>
      </StickyBar>
    </Shell>
  );
}
