// Fluxo do cliente: serviço → profissional → horário → (código pelo WhatsApp) → confirmar → comprovante.
// Princípios: um toque por decisão, pular o que não precisa ser perguntado, nunca perder o que já foi escolhido.
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { addDays, dayInTz, formatPrice, type AppointmentDto, type AvailabilityDto, type SlotDto, type TenantPublicDto } from '@agenda/shared';
import { api, ApiError, tenantPath } from './api.ts';
import { BrandHeader, Button, Field, FullPageMessage, Notice, PhoneLogin, Shell, Spinner, cx, inputCls, useTenant } from './ui.tsx';

type Step = 'service' | 'pro' | 'time' | 'login' | 'profile' | 'confirm' | 'done';
const STEP_INDEX: Record<Step, number> = { service: 0, pro: 1, time: 2, login: 3, profile: 3, confirm: 3, done: 4 };
const STEP_NAMES = ['Serviço', 'Profissional', 'Horário', 'Confirmar'];

// "terça-feira, 15 de dezembro" → "Terça-feira, 15 de dezembro" (só a primeira letra, como se escreve em português).
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const fmtDay = (iso: string, tz: string) => cap(new Intl.DateTimeFormat('pt-BR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(iso)));
export const fmtTime = (iso: string, tz: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const durationLabel = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`);

export default function BookingPage() {
  const { slug = '' } = useParams();
  const { tenant, error } = useTenant(slug);
  if (error) return <FullPageMessage title={error} />;
  if (!tenant) return <Shell tenant={null}><Spinner /></Shell>;
  return <Booking tenant={tenant} />;
}

function Booking({ tenant }: { tenant: TenantPublicDto }) {
  const [params] = useSearchParams();
  const [step, setStep] = useState<Step>('service');
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [proId, setProId] = useState<string | null>(null); // null = sem preferência
  const [slot, setSlot] = useState<SlotDto | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<AppointmentDto | null>(null);
  // Serviço sem ninguém que o faça não aparece: o cliente nunca cai numa tela sem horários.
  const bookable = tenant.services.filter((s) => s.professionalIds.length > 0);
  const service = bookable.find((s) => s.id === serviceId) ?? null;
  const pros = service ? tenant.professionals.filter((p) => service.professionalIds.includes(p.id)) : [];
  const pro = tenant.professionals.find((p) => p.id === proId) ?? null;

  useEffect(() => { window.scrollTo({ top: 0 }); }, [step]);
  // Veio da página de apresentação tocando num serviço: já começa com ele escolhido.
  useEffect(() => {
    const id = params.get('servico');
    if (id && bookable.some((s) => s.id === id)) chooseService(id);
    // só na abertura da página
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function chooseService(id: string) {
    setServiceId(id); setSlot(null);
    const s = tenant.services.find((x) => x.id === id)!;
    if (s.professionalIds.length === 1) { setProId(s.professionalIds[0]!); setStep('time'); } else { setProId(null); setStep('pro'); }
  }

  async function afterTime() {
    setNotice(null);
    try {
      const me = await api<{ name: string | null; consented: boolean }>('GET', `${tenantPath(tenant.slug)}/me`);
      setStep(me.name && me.consented ? 'confirm' : 'profile');
    } catch { setStep('login'); }
  }

  const back = () => {
    setNotice(null);
    if (step === 'pro') setStep('service');
    else if (step === 'time') setStep(service && service.professionalIds.length === 1 ? 'service' : 'pro');
    else setStep('time');
  };

  return (
    <Shell tenant={tenant}>
      <BrandHeader tenant={tenant} compact={step !== 'service'} home={`/${tenant.slug}`}
        right={<Link to={`/${tenant.slug}/meus-horarios`} className="text-[0.95rem] font-semibold underline underline-offset-4 shrink-0">Meus horários</Link>} />
      {step !== 'done' && <Progress index={STEP_INDEX[step]} />}
      {step !== 'service' && step !== 'done' && (
        <button type="button" onClick={back} className="mt-1 mb-2 text-[0.95rem] text-muted underline underline-offset-4">Voltar</button>
      )}
      {notice && <div className="my-3"><Notice tone="error">{notice}</Notice></div>}

      {step === 'service' && (
        <section aria-labelledby="h-service" className="flex flex-col gap-3 pt-2 animate-enter">
          <h2 id="h-service" className="text-xl font-bold">O que você quer agendar?</h2>
          {bookable.length === 0 && <Notice>Esta empresa ainda não abriu horários pela internet.</Notice>}
          <ul className="flex flex-col gap-2.5 stagger">
            {bookable.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => chooseService(s.id)}
                  className="lift w-full text-left rounded-ui bg-surface border border-line px-4 py-4 flex items-center gap-4 hover:border-brand focus-visible:border-brand">
                  <span className="flex-1 min-w-0">
                    <span className="block font-bold text-[1.08rem]">{s.name}</span>
                    {s.description && <span className="block text-muted text-[0.93rem] leading-snug">{s.description}</span>}
                    <span className="block text-muted text-sm mt-1">{durationLabel(s.durationMin)}</span>
                  </span>
                  <span className="font-bold text-[1.05rem] whitespace-nowrap">{formatPrice(s.priceCents)}</span>
                </button>
              </li>
            ))}
          </ul>
          {(tenant.address || tenant.contactPhone) && (
            <p className="text-sm text-muted pt-4">{[tenant.address, tenant.contactPhone].filter(Boolean).join(', ')}</p>
          )}
        </section>
      )}

      {step === 'pro' && service && (
        <section aria-labelledby="h-pro" className="flex flex-col gap-3 animate-enter">
          <h2 id="h-pro" className="text-xl font-bold">Com quem?</h2>
          <ul className="flex flex-col gap-2.5 stagger">
            <li>
              <button type="button" onClick={() => { setProId(null); setStep('time'); }}
                className="w-full text-left rounded-ui bg-brand-soft px-4 py-4 hover:outline hover:outline-brand">
                <span className="block font-bold text-[1.08rem]">Tanto faz</span>
                <span className="block text-muted text-[0.93rem]">Mostramos todos os horários livres</span>
              </button>
            </li>
            {pros.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => { setProId(p.id); setStep('time'); }}
                  className="lift w-full text-left rounded-ui bg-surface border border-line px-4 py-4 flex items-center gap-4 hover:border-brand">
                  <span aria-hidden className="size-11 rounded-full bg-accent text-on-accent grid place-items-center font-bold">{p.name[0]}</span>
                  <span className="flex-1">
                    <span className="block font-bold text-[1.08rem]">{p.name}</span>
                    {p.bio && <span className="block text-muted text-[0.93rem]">{p.bio}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {step === 'time' && service && (
        <section aria-labelledby="h-time" className="flex flex-col gap-3 animate-enter">
          <h2 id="h-time" className="text-xl font-bold">Escolha o dia e a hora</h2>
          <p className="text-muted -mt-2">{service.name}{pro ? ` com ${pro.name}` : ''}</p>
          <TimePicker tenant={tenant} serviceId={service.id} professionalId={proId} selected={slot} onPick={setSlot} />
          {slot && (
            <StickyBar>
              <p className="text-sm leading-tight"><span className="block font-bold">{fmtDay(slot.startsAt, tenant.timezone)}</span>às {slot.time}</p>
              <Button onClick={() => void afterTime()}>Continuar</Button>
            </StickyBar>
          )}
        </section>
      )}

      {step === 'login' && (
        <section aria-labelledby="h-login" className="flex flex-col gap-3 animate-enter">
          <h2 id="h-login" className="text-xl font-bold">Falta pouco</h2>
          <PhoneLogin slug={tenant.slug} purpose="customer"
            intro={<p className="text-muted -mt-1">Confirme seu celular. Não precisa de senha.</p>}
            onDone={(r) => setStep(r.needsProfile ? 'profile' : 'confirm')} />
        </section>
      )}

      {step === 'profile' && <ProfileStep tenant={tenant} onDone={() => setStep('confirm')} />}

      {step === 'confirm' && service && slot && (
        <ConfirmStep tenant={tenant} service={service} slot={slot} proId={proId}
          onDone={(a) => { setDone(a); setStep('done'); }}
          onTaken={(msg) => { setSlot(null); setNotice(msg); setStep('time'); }}
          onBlocked={(msg) => setNotice(msg)} />
      )}

      {step === 'done' && done && <Ticket tenant={tenant} appt={done} onAgain={() => { setDone(null); setSlot(null); setServiceId(null); setStep('service'); }} />}
    </Shell>
  );
}

function Progress({ index }: { index: number }) {
  return (
    <ol className="flex gap-1.5 py-3" aria-label="Etapas do agendamento">
      {STEP_NAMES.map((n, i) => (
        <li key={n} className="flex-1" aria-current={i === index ? 'step' : undefined}>
          <span className={cx('block h-1.5 rounded-full', i <= index ? 'bg-brand' : 'bg-line')} />
          <span className={cx('block mt-1.5 text-xs', i === index ? 'font-bold text-ink' : 'text-muted')}>{n}</span>
        </li>
      ))}
    </ol>
  );
}

export function StickyBar({ children }: { children: React.ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/95 backdrop-blur" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
      <div className="mx-auto max-w-[480px] px-4 py-3 flex items-center justify-between gap-3">{children}</div>
    </div>
  );
}

/** Faixa de dias + grade de horários. Reaproveitada na remarcação. */
export function TimePicker({ tenant, serviceId, professionalId, selected, onPick, availabilityPath }: {
  tenant: TenantPublicDto; serviceId: string; professionalId: string | null; selected: SlotDto | null; onPick: (s: SlotDto) => void;
  /** Painel: a equipe usa a própria rota de horários (sem antecedência mínima). */
  availabilityPath?: string;
}) {
  const tz = tenant.timezone;
  const today = useMemo(() => dayInTz(new Date(), tz), [tz]);
  const [from, setFrom] = useState(today);
  const [days, setDays] = useState<Record<string, SlotDto[]> | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastDay = addDays(today, tenant.rules.maxDaysAhead);

  useEffect(() => {
    let alive = true;
    setDays(null); setError(null);
    const qs = new URLSearchParams({ serviceId, from, days: '14', ...(professionalId ? { professionalId } : {}) });
    api<AvailabilityDto>('GET', `${availabilityPath ?? `${tenantPath(tenant.slug)}/availability`}?${qs}`)
      .then((r) => {
        if (!alive) return;
        setDays(r.days);
        const first = Object.keys(r.days).sort().find((d) => r.days[d]!.length > 0);
        setDay((cur) => (cur && r.days[cur]?.length ? cur : first ?? Object.keys(r.days).sort()[0] ?? null));
      })
      .catch((e) => { if (alive) setError((e as Error).message); });
    return () => { alive = false; };
  }, [tenant.slug, serviceId, professionalId, from, availabilityPath]);

  if (error) return <Notice tone="error">{error}</Notice>;
  if (!days) return <Spinner label="Procurando horários livres" />;
  const keys = Object.keys(days).sort();
  const any = keys.some((k) => days[k]!.length);
  const slots = day ? days[day] ?? [] : [];
  const groups: [string, SlotDto[]][] = [
    ['Manhã', slots.filter((s) => s.time < '12:00')],
    ['Tarde', slots.filter((s) => s.time >= '12:00' && s.time < '18:00')],
    ['Noite', slots.filter((s) => s.time >= '18:00')],
  ];
  const wd = (d: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${d}T12:00:00Z`)).replace('.', '');

  return (
    <div className="flex flex-col gap-4">
      <div className="-mx-4 px-4 overflow-x-auto no-scrollbar" role="radiogroup" aria-label="Dia">
        <div className="flex gap-2 w-max pb-1 stagger">
          {keys.map((d) => {
            const n = days[d]!.length;
            const on = d === day;
            return (
              <button key={d} type="button" role="radio" aria-checked={on} disabled={n === 0} onClick={() => setDay(d)}
                aria-label={`${new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${d}T12:00:00Z`))}, ${n ? `${n} horários` : 'sem horários'}`}
                className={cx('w-[4.4rem] shrink-0 rounded-ui py-2.5 flex flex-col items-center border transition-colors',
                  on ? 'bg-brand text-on-brand border-brand' : 'bg-surface border-line', n === 0 && 'opacity-40')}>
                <span className="text-xs capitalize">{d === today ? 'hoje' : wd(d)}</span>
                <span className="text-2xl font-extrabold leading-none my-0.5 tabular-nums">{Number(d.slice(8))}</span>
                <span className={cx('text-[0.7rem]', on ? 'opacity-90' : 'text-muted')}>{n ? `${n} vagas` : 'lotado'}</span>
              </button>
            );
          })}
          {addDays(from, 14) <= lastDay && (
            <button type="button" onClick={() => { setFrom(addDays(from, 14)); setDay(null); }}
              className="w-[4.4rem] shrink-0 rounded-ui border border-dashed border-line text-sm text-muted">Mais dias</button>
          )}
        </div>
      </div>
      {from !== today && <button type="button" className="self-start text-sm underline text-muted" onClick={() => { setFrom(today); setDay(null); }}>Voltar para hoje</button>}
      {!any && <Notice>Não há horários livres nestes dias. Toque em “Mais dias” ou escolha outro profissional.</Notice>}
      {any && slots.length === 0 && <Notice>Este dia está lotado. Escolha outro.</Notice>}
      <div role="radiogroup" aria-label="Horário" className="flex flex-col gap-4">
        {groups.filter(([, g]) => g.length).map(([label, g]) => (
          <div key={label}>
            <h3 className="text-sm font-semibold text-muted mb-2">{label}</h3>
            <div className="grid grid-cols-4 gap-2 stagger">
              {g.map((s) => {
                const on = selected?.startsAt === s.startsAt;
                return (
                  <button key={s.startsAt} type="button" role="radio" aria-checked={on} onClick={() => onPick(s)}
                    className={cx('min-h-12 rounded-ui border font-semibold tabular-nums text-[1.02rem]',
                      on ? 'bg-brand text-on-brand border-brand' : 'bg-surface border-line hover:border-brand')}>
                    {s.time}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ProfileStep({ tenant, onDone }: { tenant: TenantPublicDto; onDone: () => void }) {
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!name.trim()) { setError('Digite seu nome.'); return; }
    if (!consent) { setError('Para agendar, precisamos da sua concordância.'); return; }
    setBusy(true); setError(null);
    try { await api('PUT', `${tenantPath(tenant.slug)}/me`, { name: name.trim(), consent: true }); onDone(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Não deu certo.'); }
    finally { setBusy(false); }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2 className="text-xl font-bold">Como podemos te chamar?</h2>
      <Field id="name" label="Seu nome" error={error}>
        <input id="name" className={inputCls} autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <label className="flex gap-3 items-start rounded-ui bg-brand-soft p-4 cursor-pointer">
        <input type="checkbox" className="mt-1 size-5 accent-[var(--brand)]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span className="text-[0.95rem] leading-snug">
          Concordo que <strong>{tenant.name}</strong> use meu nome e celular só para cuidar dos meus agendamentos.
          Posso baixar ou apagar meus dados quando quiser em “Meus horários”.
        </span>
      </label>
      <Button type="submit" busy={busy} block>Continuar</Button>
    </form>
  );
}

function ConfirmStep({ tenant, service, slot, proId, onDone, onTaken, onBlocked }: {
  tenant: TenantPublicDto; service: TenantPublicDto['services'][number]; slot: SlotDto; proId: string | null;
  onDone: (a: AppointmentDto) => void; onTaken: (m: string) => void; onBlocked: (m: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const pro = tenant.professionals.find((p) => p.id === proId);
  async function confirm() {
    setBusy(true);
    try {
      onDone(await api<AppointmentDto>('POST', `${tenantPath(tenant.slug)}/appointments`, { serviceId: service.id, professionalId: proId, startsAt: slot.startsAt }));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'slot_taken') onTaken(e.message);
      else onBlocked(e instanceof ApiError ? e.message : 'Não deu certo. Tente de novo.');
    } finally { setBusy(false); }
  }
  return (
    <section aria-labelledby="h-confirm" className="flex flex-col gap-4">
      <h2 id="h-confirm" className="text-xl font-bold">Confira e confirme</h2>
      <dl className="rounded-ui bg-surface border border-line p-5 grid grid-cols-[auto_1fr] gap-x-5 gap-y-3">
        <dt className="text-muted">Serviço</dt><dd className="font-semibold">{service.name}</dd>
        <dt className="text-muted">Com</dt><dd className="font-semibold">{pro ? pro.name : 'Quem estiver livre'}</dd>
        <dt className="text-muted">Quando</dt><dd className="font-semibold">{fmtDay(slot.startsAt, tenant.timezone)}, {slot.time}</dd>
        <dt className="text-muted">Duração</dt><dd className="font-semibold">{durationLabel(service.durationMin)}</dd>
        <dt className="text-muted">Valor</dt><dd className="font-semibold">{formatPrice(service.priceCents)}</dd>
      </dl>
      <p className="text-sm text-muted">Pagamento no local. Você pode cancelar ou remarcar pelo app até {Math.round(tenant.rules.cancelNoticeMin / 60)} h antes.</p>
      <StickyBar>
        <p className="text-sm leading-tight font-semibold">{slot.time}, {service.name}</p>
        <Button onClick={() => void confirm()} busy={busy}>Confirmar agendamento</Button>
      </StickyBar>
    </section>
  );
}

// Escapa texto para o arquivo de calendário: qualquer quebra (\r, \n, \r\n) vira "\n" literal — nunca uma linha nova
// (uma linha nova permitiria injetar propriedades no arquivo). Outros caracteres de controle são removidos.
export function icsEscape(s: string) {
  return s.replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => `\\${m}`).replace(/\r\n|[\r\n]/g, '\\n').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '');
}
function icsDate(iso: string) { return iso.replace(/[-:]/g, '').replace(/\.\d{3}/, ''); }
export function downloadIcs(tenant: TenantPublicDto, a: AppointmentDto) {
  const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Agenda//PT-BR', 'BEGIN:VEVENT', `UID:${a.id}@agenda`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`, `DTSTART:${icsDate(a.startsAt)}`, `DTEND:${icsDate(a.endsAt)}`,
    `SUMMARY:${icsEscape(`${a.serviceName} - ${tenant.name}`)}`, `LOCATION:${icsEscape(tenant.address)}`,
    `DESCRIPTION:${icsEscape(`Com ${a.professionalName}`)}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  const url = URL.createObjectURL(new Blob([body], { type: 'text/calendar' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'agendamento.ics'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Ticket({ tenant, appt, onAgain }: { tenant: TenantPublicDto; appt: AppointmentDto; onAgain: () => void }) {
  const tz = tenant.timezone;
  return (
    <section aria-labelledby="h-done" className="flex flex-col gap-5 pt-4">
      <h2 id="h-done" className="text-2xl font-extrabold">Agendado!</h2>
      <div className="ticket ticket-in rounded-ui bg-surface shadow-[0_18px_40px_-20px_var(--brand)] overflow-hidden" data-testid="ticket">
        <div className="bg-brand text-on-brand px-6 pt-6 pb-5">
          <p className="text-sm opacity-90">{tenant.name}</p>
          <p className="text-[2.6rem] font-extrabold leading-none mt-2 tabular-nums">{fmtTime(appt.startsAt, tz)}</p>
          <p className="text-lg font-semibold mt-1">{fmtDay(appt.startsAt, tz)}</p>
        </div>
        <div className="ticket-cut" aria-hidden />
        <dl className="px-6 pb-6 grid grid-cols-2 gap-y-3 gap-x-4">
          <div><dt className="text-sm text-muted">Serviço</dt><dd className="font-bold">{appt.serviceName}</dd></div>
          <div><dt className="text-sm text-muted">Com</dt><dd className="font-bold">{appt.professionalName}</dd></div>
          <div><dt className="text-sm text-muted">Valor</dt><dd className="font-bold">{formatPrice(appt.priceCents)}</dd></div>
          <div><dt className="text-sm text-muted">Termina</dt><dd className="font-bold tabular-nums">{fmtTime(appt.endsAt, tz)}</dd></div>
          {tenant.address && <div className="col-span-2"><dt className="text-sm text-muted">Onde</dt><dd className="font-semibold">{tenant.address}</dd></div>}
        </dl>
      </div>
      <div className="flex flex-col gap-2">
        <Button variant="soft" block onClick={() => downloadIcs(tenant, appt)}>Adicionar ao calendário</Button>
        <Link to={`/${tenant.slug}/meus-horarios`} className="min-h-12 grid place-items-center rounded-ui font-semibold underline underline-offset-4">Ver meus horários</Link>
        <button type="button" onClick={onAgain} className="text-muted underline underline-offset-4 py-2">Agendar outro serviço</button>
      </div>
    </section>
  );
}
