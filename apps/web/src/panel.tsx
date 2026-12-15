// Painel da empresa. Entrada: celular + código no WhatsApp + código do aplicativo autenticador (TOTP).
// Dono vê tudo; funcionário vê só a agenda.
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import * as Tabs from '@radix-ui/react-tabs';
import * as Switch from '@radix-ui/react-switch';
import { addDays, contrastRatio, dayInTz, formatPrice, hhmmToMinutes, normalizePhone, zonedTimeToUtc, DEFAULT_THEME, PHONE_ERRORS,
  type SlotDto, type ThemeDto, type TenantPublicDto } from '@agenda/shared';
import { api, ApiError, tenantPath } from './api.ts';
import { BrandHeader, Button, Confirm, Field, FullPageMessage, Notice, PhoneLogin, Shell, Spinner, cx, formatTyping, inputCls, useTenant } from './ui.tsx';
import { TimePicker } from './booking.tsx';
import { shrinkImage } from './images.ts';
import { resolveTheme, themeStyle } from './theme.ts';

interface StaffMe { id: string; name: string; role: 'owner' | 'staff' }
type Stage = 'loading' | 'login' | 'totp' | 'enroll' | 'ready';

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'Não deu certo. Tente de novo.');

export default function PanelPage() {
  const { slug = '' } = useParams();
  const { tenant, error, setTenant } = useTenant(slug);
  if (error) return <FullPageMessage title={error} />;
  if (!tenant) return <Shell tenant={null}><Spinner /></Shell>;
  return <Panel tenant={tenant} reloadTenant={async () => setTenant(await api<TenantPublicDto>('GET', `${tenantPath(tenant.slug)}/`))} />;
}

function Panel({ tenant, reloadTenant }: { tenant: TenantPublicDto; reloadTenant: () => Promise<void> }) {
  const [stage, setStage] = useState<Stage>('loading');
  const [me, setMe] = useState<StaffMe | null>(null);
  const base = `${tenantPath(tenant.slug)}/admin`;

  const loadMe = useCallback(async () => {
    try { setMe(await api<StaffMe>('GET', `${base}/me`)); setStage('ready'); }
    catch { setStage('login'); }
  }, [base]);
  useEffect(() => { void loadMe(); }, [loadMe]);

  async function logout() {
    await api('POST', `${tenantPath(tenant.slug)}/auth/logout`, { kind: 'staff' }).catch(() => undefined);
    setMe(null); setStage('login');
  }

  if (stage !== 'ready' || !me) {
    return (
      <Shell tenant={tenant}>
        <BrandHeader tenant={tenant} compact />
        <h2 className="text-2xl font-extrabold pt-3 pb-4">Painel da equipe</h2>
        {stage === 'loading' && <Spinner />}
        {stage === 'login' && (
          <PhoneLogin slug={tenant.slug} purpose="staff"
            intro={<p className="text-muted">Acesso para quem trabalha em {tenant.name}. Depois do código do WhatsApp, pedimos o código do aplicativo autenticador.</p>}
            onDone={(r) => setStage(r.next === 'enroll' ? 'enroll' : 'totp')} />
        )}
        {stage === 'totp' && <TotpStep slug={tenant.slug} onDone={() => void loadMe()} />}
        {stage === 'enroll' && <EnrollStep slug={tenant.slug} onDone={() => void loadMe()} />}
      </Shell>
    );
  }

  const owner = me.role === 'owner';
  const tabs: [string, string, ReactNode][] = [
    ['agenda', 'Agenda', <AgendaTab key="a" tenant={tenant} base={base} />],
    ...(owner ? [
      ['servicos', 'Serviços', <ServicesTab key="s" base={base} onChange={reloadTenant} />],
      ['profissionais', 'Profissionais', <ProsTab key="p" base={base} onChange={reloadTenant} />],
      ['folgas', 'Folgas', <TimeOffTab key="f" tenant={tenant} base={base} />],
      ['aparencia', 'Aparência', <AppearanceTab key="v" tenant={tenant} base={base} onChange={reloadTenant} />],
      ['equipe', 'Equipe', <TeamTab key="e" base={base} meId={me.id} />],
      ['seguranca', 'Segurança', <AuditTab key="g" base={base} />],
    ] as [string, string, ReactNode][] : []),
  ];

  return (
    <Shell tenant={tenant} wide>
      <BrandHeader tenant={tenant} compact right={
        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden sm:block text-sm text-muted">{me.name}, {owner ? 'responsável' : 'equipe'}</span>
          <Button variant="soft" onClick={() => void logout()}>Sair</Button>
        </div>} />
      <Tabs.Root defaultValue="agenda" className="flex flex-col gap-5">
        <Tabs.List aria-label="Seções do painel" className="-mx-4 px-4 flex gap-1 overflow-x-auto no-scrollbar border-b border-line">
          {tabs.map(([v, label]) => (
            <Tabs.Trigger key={v} value={v}
              className="shrink-0 px-3.5 py-3 font-semibold text-muted border-b-[3px] border-transparent data-[state=active]:text-ink data-[state=active]:border-brand">
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {tabs.map(([v, , el]) => <Tabs.Content key={v} value={v} className="outline-none">{el}</Tabs.Content>)}
      </Tabs.Root>
    </Shell>
  );
}

function TotpStep({ slug, onDone }: { slug: string; onDone: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(value = code) {
    setBusy(true); setError(null);
    try { await api('POST', `${tenantPath(slug)}/auth/totp`, recovery ? { recoveryCode: value.trim() } : { code: value }); onDone(); }
    catch (e) { setError(errText(e)); setCode(''); }
    finally { setBusy(false); }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <Field id="totp" label={recovery ? 'Código de recuperação' : 'Código do aplicativo autenticador'} error={error}
        hint={recovery ? 'Um dos códigos que você guardou ao ativar o acesso. Cada um vale uma vez.' : 'Abra o aplicativo autenticador e digite os 6 números.'}>
        <input id="totp" className={cx(inputCls, !recovery && 'text-center text-2xl tracking-[0.5em] font-bold')} autoComplete="one-time-code"
          inputMode={recovery ? 'text' : 'numeric'} maxLength={recovery ? 20 : 6} value={code} autoFocus
          onChange={(e) => {
            const v = recovery ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(v);
            if (!recovery && v.length === 6) void send(v);
          }} />
      </Field>
      <Button type="submit" busy={busy} block>Entrar no painel</Button>
      <button type="button" className="text-muted underline self-start" onClick={() => { setRecovery(!recovery); setCode(''); setError(null); }}>
        {recovery ? 'Usar o aplicativo autenticador' : 'Perdi o celular: usar código de recuperação'}
      </button>
    </form>
  );
}

function EnrollStep({ slug, onDone }: { slug: string; onDone: () => void }) {
  const [data, setData] = useState<{ secret: string; qrSvg: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ secret: string; qrSvg: string }>('POST', `${tenantPath(slug)}/auth/totp/enroll/start`).then(setData).catch((e) => setError(errText(e)));
  }, [slug]);
  async function confirm(value = code) {
    setBusy(true); setError(null);
    try { setCodes((await api<{ recoveryCodes: string[] }>('POST', `${tenantPath(slug)}/auth/totp/enroll/confirm`, { code: value })).recoveryCodes); }
    catch (e) { setError(errText(e)); setCode(''); }
    finally { setBusy(false); }
  }
  if (codes) {
    return (
      <div className="flex flex-col gap-4">
        <h3 className="text-xl font-bold">Guarde estes códigos de recuperação</h3>
        <p className="text-muted">Se perder o celular, cada código abre o painel uma vez. Eles não aparecem de novo.</p>
        <ul className="grid grid-cols-2 gap-2 rounded-ui bg-surface border border-line p-4 font-mono text-lg" data-testid="recovery-codes">
          {codes.map((c) => <li key={c}>{c}</li>)}
        </ul>
        <Button variant="soft" onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>Copiar códigos</Button>
        <Button block onClick={onDone}>Já guardei, abrir o painel</Button>
      </div>
    );
  }
  if (!data) return error ? <Notice tone="error">{error}</Notice> : <Spinner />;
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
      <h3 className="text-xl font-bold">Ative o aplicativo autenticador</h3>
      <ol className="list-decimal pl-5 flex flex-col gap-1 text-[0.98rem]">
        <li>Instale um aplicativo autenticador (Google Authenticator, Microsoft Authenticator ou 2FAS).</li>
        <li>No aplicativo, toque em adicionar e leia o código abaixo.</li>
        <li>Digite os 6 números que aparecerem.</li>
      </ol>
      <img src={`data:image/svg+xml;utf8,${encodeURIComponent(data.qrSvg)}`} alt="Código QR para o aplicativo autenticador"
        className="size-52 self-center bg-white p-2 rounded-ui" />
      <p className="text-sm text-muted text-center">Sem câmera? Digite a chave: <code className="font-mono break-all text-ink" data-testid="totp-secret">{data.secret}</code></p>
      <Field id="enroll-code" label="Código do aplicativo" error={error}>
        <input id="enroll-code" className={cx(inputCls, 'text-center text-2xl tracking-[0.5em] font-bold')} inputMode="numeric" autoComplete="one-time-code"
          maxLength={6} value={code} onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 6); setCode(v); if (v.length === 6) void confirm(v); }} />
      </Field>
      <Button type="submit" busy={busy} block>Ativar</Button>
    </form>
  );
}

// ---------------- Agenda ----------------
interface AgendaItem {
  id: string; startsAt: string; endsAt: string; status: string; serviceName: string; professionalId: string; professionalName: string;
  priceCents: number; customerName: string; customerPhone: string | null; cancelledBy: string | null; bookedBy: 'customer' | 'staff';
}
const STATUS_LABEL: Record<string, string> = { booked: 'Marcado', cancelled: 'Cancelado', completed: 'Atendido', no_show: 'Faltou' };

function AgendaTab({ tenant, base }: { tenant: TenantPublicDto; base: string }) {
  const tz = tenant.timezone;
  const [day, setDay] = useState(() => dayInTz(new Date(), tz));
  const [items, setItems] = useState<AgendaItem[] | null>(null);
  const [pro, setPro] = useState<string>('all');
  const [error, setError] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try { setItems((await api<{ appointments: AgendaItem[] }>('GET', `${base}/agenda?from=${day}&days=1`)).appointments); }
    catch (e) { setError(errText(e)); }
  }, [base, day]);
  useEffect(() => { setItems(null); void load(); }, [load]);

  async function setStatus(id: string, status: 'cancelled' | 'completed' | 'no_show') {
    try { await api('POST', `${base}/appointments/${id}/status`, { status }); await load(); }
    catch (e) { setError(errText(e)); }
  }
  const time = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const raw = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${day}T12:00:00Z`));
  const label = raw.charAt(0).toUpperCase() + raw.slice(1);
  const shown = (items ?? []).filter((a) => pro === 'all' || a.professionalId === pro);
  const booked = shown.filter((a) => a.status === 'booked');

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="soft" aria-label="Dia anterior" onClick={() => setDay(addDays(day, -1))}>‹</Button>
        <h3 className="text-xl font-bold min-w-[14rem] text-center">{label}</h3>
        <Button variant="soft" aria-label="Próximo dia" onClick={() => setDay(addDays(day, 1))}>›</Button>
        <Button variant="ghost" onClick={() => setDay(dayInTz(new Date(), tz))}>Hoje</Button>
        <input type="date" aria-label="Ir para a data" className={inputCls.replace('w-full', 'w-auto')} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
        {!adding && <Button className="sm:ml-auto" onClick={() => { setInfo(null); setAdding(true); }}>Marcar horário</Button>}
      </div>
      {adding && (
        <ManualBooking tenant={tenant} base={base} onCancel={() => setAdding(false)}
          onDone={(r) => { setAdding(false); setInfo(r.message); setDay(dayInTz(new Date(r.startsAt), tz)); void load(); }} />
      )}
      {info && <Notice>{info}</Notice>}
      {tenant.professionals.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por profissional">
          {[['all', 'Todos'] as const, ...tenant.professionals.map((p) => [p.id, p.name] as const)].map(([id, name]) => (
            <button key={id} type="button" aria-pressed={pro === id} onClick={() => setPro(id)}
              className={cx('px-4 min-h-10 rounded-full border text-sm font-semibold', pro === id ? 'bg-brand text-on-brand border-brand' : 'border-line bg-surface')}>{name}</button>
          ))}
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {!items ? <Spinner /> : (
        <>
          <p className="text-muted">{booked.length === 0 ? 'Nenhum atendimento marcado neste dia.' : `${booked.length} atendimento${booked.length > 1 ? 's' : ''} marcado${booked.length > 1 ? 's' : ''}, ${formatPrice(booked.reduce((s, a) => s + a.priceCents, 0))} previstos.`}</p>
          <ul className="flex flex-col gap-2 stagger">
            {shown.map((a) => (
              <li key={a.id} className={cx('rounded-ui bg-surface border border-line flex flex-wrap items-center gap-x-4 gap-y-2 p-4', a.status !== 'booked' && 'opacity-60')}>
                <span className="font-extrabold text-xl tabular-nums w-24 leading-tight">{time(a.startsAt)}<span className="block text-muted font-normal text-sm">até {time(a.endsAt)}</span></span>
                <span className="flex-1 min-w-[12rem]">
                  <span className="block font-bold">{a.customerName}{a.customerPhone && <a className="ml-2 font-normal text-muted underline" href={`tel:${a.customerPhone.replace(/\D/g, '')}`}>{a.customerPhone}</a>}</span>
                  <span className="block text-muted text-sm">{a.serviceName} com {a.professionalName}, {formatPrice(a.priceCents)}
                    {a.bookedBy === 'staff' && <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-semibold text-ink">marcado pelo painel</span>}</span>
                </span>
                {a.status === 'booked' ? (
                  <span className="flex gap-1">
                    <Button variant="soft" onClick={() => void setStatus(a.id, 'completed')}>Atendido</Button>
                    <Button variant="ghost" onClick={() => void setStatus(a.id, 'no_show')}>Faltou</Button>
                    <Button variant="ghostDanger" onClick={() => setCancelId(a.id)}>Cancelar</Button>
                  </span>
                ) : <span className="text-sm font-semibold">{STATUS_LABEL[a.status]}{a.cancelledBy === 'customer' ? ' pelo cliente' : ''}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <Confirm open={Boolean(cancelId)} onOpenChange={(v) => { if (!v) setCancelId(null); }} title="Cancelar este atendimento?"
        body="O horário fica livre. Avise o cliente pelo telefone dele." action="Cancelar atendimento"
        onConfirm={() => { const id = cancelId!; setCancelId(null); void setStatus(id, 'cancelled'); }} />
    </div>
  );
}

// Marcar horário pelo painel (cliente no balcão ou por telefone). Mesmas regras do app, sem a antecedência mínima.
function ManualBooking({ tenant, base, onCancel, onDone }: {
  tenant: TenantPublicDto; base: string; onCancel: () => void; onDone: (r: { startsAt: string; message: string }) => void;
}) {
  const services = tenant.services.filter((s) => s.professionalIds.length > 0);
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [proId, setProId] = useState<string | null>(null);
  const [slot, setSlot] = useState<SlotDto | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const service = services.find((s) => s.id === serviceId);
  const pros = service ? tenant.professionals.filter((p) => service.professionalIds.includes(p.id)) : [];
  const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tenant.timezone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

  async function save() {
    setError(null);
    if (!slot) { setError('Escolha um horário.'); return; }
    if (!name.trim()) { setError('Informe o nome do cliente.'); return; }
    const p = normalizePhone(phone);
    if (!p.ok) { setError(PHONE_ERRORS[p.reason]); return; }
    setBusy(true);
    try {
      const r = await api<{ startsAt: string; professionalName: string }>('POST', `${base}/appointments`,
        { serviceId, professionalId: proId, startsAt: slot.startsAt, customerName: name.trim(), customerPhone: p.e164 });
      onDone({ startsAt: r.startsAt, message: `Marcado: ${name.trim()}, ${service?.name} com ${r.professionalName}, ${fmt(r.startsAt)}.` });
    } catch (e) { setError(errText(e)); setSlot(null); } finally { setBusy(false); }
  }

  if (services.length === 0) return <Notice>Cadastre um serviço e quem o faz (em Serviços e Profissionais) para marcar horários.</Notice>;
  return (
    <section aria-labelledby="h-manual" className="rounded-ui border border-line bg-surface p-4 sm:p-5 flex flex-col gap-4 animate-sheet">
      <div className="flex items-center justify-between gap-3">
        <h3 id="h-manual" className="text-lg font-bold">Marcar horário para um cliente</h3>
        <Button variant="ghost" onClick={onCancel}>Fechar</Button>
      </div>
      <div className="flex flex-col gap-2">
        <span className="font-semibold">Serviço</span>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Serviço">
          {services.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={serviceId === s.id} onClick={() => { setServiceId(s.id); setProId(null); setSlot(null); }}
              className={cx('px-4 min-h-10 rounded-full border text-sm font-semibold', serviceId === s.id ? 'bg-brand text-on-brand border-brand' : 'border-line bg-surface')}>
              {s.name}
            </button>
          ))}
        </div>
      </div>
      {pros.length > 1 && (
        <div className="flex flex-col gap-2">
          <span className="font-semibold">Profissional</span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Profissional">
            {[[null, 'Tanto faz'] as const, ...pros.map((p) => [p.id, p.name] as const)].map(([id, n]) => (
              <button key={id ?? 'any'} type="button" role="radio" aria-checked={proId === id} onClick={() => { setProId(id); setSlot(null); }}
                className={cx('px-4 min-h-10 rounded-full border text-sm font-semibold', proId === id ? 'bg-brand text-on-brand border-brand' : 'border-line bg-surface')}>
                {n}
              </button>
            ))}
          </div>
        </div>
      )}
      {serviceId && (
        <TimePicker tenant={tenant} serviceId={serviceId} professionalId={proId} selected={slot} onPick={setSlot} availabilityPath={`${base}/availability`} />
      )}
      <div className="grid sm:grid-cols-2 gap-3">
        <Field id="mb-name" label="Nome do cliente">
          <input id="mb-name" className={inputCls} maxLength={80} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field id="mb-phone" label="Celular do cliente" hint="Com este número ele vê e remarca o horário pelo app.">
          <input id="mb-phone" className={inputCls} inputMode="tel" autoComplete="off" placeholder="(11) 98765-4321" value={phone} onChange={(e) => setPhone(formatTyping(e.target.value))} />
        </Field>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      <Button busy={busy} className="self-start" onClick={() => void save()}>
        {slot ? `Marcar ${fmt(slot.startsAt)}` : 'Marcar horário'}
      </Button>
    </section>
  );
}

// ---------------- Catálogo ----------------
interface CatService { id: string; name: string; description: string; durationMin: number; priceCents: number; active: boolean; sort: number }
interface CatPro { id: string; name: string; bio: string; active: boolean; sort: number; serviceIds: string[]; hours: { weekday: number; start: string; end: string }[] }
interface Catalog { services: CatService[]; professionals: CatPro[] }

function useCatalog(base: string) {
  const [cat, setCat] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => { try { setCat(await api<Catalog>('GET', `${base}/catalog`)); } catch (e) { setError(errText(e)); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  return { cat, error, load };
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="flex items-center gap-3 cursor-pointer">
      <Switch.Root checked={checked} onCheckedChange={onChange} className="w-11 h-6 rounded-full bg-line data-[state=checked]:bg-brand relative shrink-0">
        <Switch.Thumb className="block size-5 rounded-full bg-white shadow translate-x-0.5 transition-transform data-[state=checked]:translate-x-[22px]" />
      </Switch.Root>
      <span>{label}</span>
    </label>
  );
}

const reaisToCents = (v: string) => { const n = Number(v.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null; };
const centsToReais = (c: number) => (c / 100).toFixed(2).replace('.', ',');

function ServicesTab({ base, onChange }: { base: string; onChange: () => Promise<void> }) {
  const { cat, error, load } = useCatalog(base);
  const [editing, setEditing] = useState<CatService | 'new' | null>(null);
  if (error) return <Notice tone="error">{error}</Notice>;
  if (!cat) return <Spinner />;
  return (
    <div className="flex flex-col gap-3 max-w-2xl">
      <div className="flex justify-between items-center"><h3 className="text-xl font-bold">Serviços</h3><Button onClick={() => setEditing('new')}>Novo serviço</Button></div>
      {editing === 'new' && <ServiceForm base={base} onDone={async (saved) => { setEditing(null); if (saved) { await load(); await onChange(); } }} />}
      <ul className="flex flex-col gap-2">
        {cat.services.map((s) => editing !== 'new' && editing?.id === s.id
          ? <li key={s.id}><ServiceForm base={base} svc={s} onDone={async (saved) => { setEditing(null); if (saved) { await load(); await onChange(); } }} /></li>
          : (
            <li key={s.id} className={cx('rounded-ui bg-surface border border-line p-4 flex items-center gap-4', !s.active && 'opacity-60')}>
              <span className="flex-1"><span className="block font-bold">{s.name}{!s.active && ' (oculto)'}</span><span className="text-sm text-muted">{s.durationMin} min, {formatPrice(s.priceCents)}</span>
                {!cat.professionals.some((p) => p.active && p.serviceIds.includes(s.id)) && <span className="block text-sm text-danger font-medium">Ninguém faz este serviço ainda: escolha quem faz em Profissionais para ele aparecer aos clientes.</span>}</span>
              <Button variant="soft" onClick={() => setEditing(s)}>Editar</Button>
            </li>
          ))}
      </ul>
    </div>
  );
}

function ServiceForm({ base, svc, onDone }: { base: string; svc?: CatService; onDone: (saved: boolean) => void }) {
  const [f, setF] = useState({ name: svc?.name ?? '', description: svc?.description ?? '', durationMin: String(svc?.durationMin ?? 30), price: centsToReais(svc?.priceCents ?? 0), active: svc?.active ?? true });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    const priceCents = reaisToCents(f.price); const durationMin = Number(f.durationMin);
    if (!f.name.trim()) return setError('Dê um nome ao serviço.');
    if (priceCents === null) return setError('Preço inválido. Exemplo: 45,00');
    if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > 600) return setError('A duração vai de 5 a 600 minutos.');
    setBusy(true); setError(null);
    try {
      const body = { name: f.name.trim(), description: f.description.trim(), durationMin, priceCents, active: f.active };
      await (svc ? api('PUT', `${base}/services/${svc.id}`, body) : api('POST', `${base}/services`, body));
      onDone(true);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <form className="rounded-ui bg-surface border-2 border-brand p-4 flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <Field id="s-name" label="Nome"><input id="s-name" className={inputCls} maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field id="s-desc" label="Descrição (opcional)"><input id="s-desc" className={inputCls} maxLength={300} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="s-dur" label="Duração (min)"><input id="s-dur" className={inputCls} inputMode="numeric" value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field id="s-price" label="Preço (R$)"><input id="s-price" className={inputCls} inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
      </div>
      <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Aparece para os clientes" />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex gap-2"><Button type="submit" busy={busy}>Salvar</Button><Button type="button" variant="ghost" onClick={() => onDone(false)}>Cancelar</Button></div>
    </form>
  );
}

function ProsTab({ base, onChange }: { base: string; onChange: () => Promise<void> }) {
  const { cat, error, load } = useCatalog(base);
  const [editing, setEditing] = useState<CatPro | 'new' | null>(null);
  if (error) return <Notice tone="error">{error}</Notice>;
  if (!cat) return <Spinner />;
  const done = async (saved: boolean) => { setEditing(null); if (saved) { await load(); await onChange(); } };
  return (
    <div className="flex flex-col gap-3 max-w-3xl">
      <div className="flex justify-between items-center"><h3 className="text-xl font-bold">Profissionais</h3><Button onClick={() => setEditing('new')}>Novo profissional</Button></div>
      {editing === 'new' && <ProForm base={base} services={cat.services} onDone={done} />}
      <ul className="flex flex-col gap-2">
        {cat.professionals.map((p) => editing !== 'new' && editing?.id === p.id
          ? <li key={p.id}><ProForm base={base} pro={p} services={cat.services} onDone={done} /></li>
          : (
            <li key={p.id} className={cx('rounded-ui bg-surface border border-line p-4 flex items-center gap-4', !p.active && 'opacity-60')}>
              <span className="flex-1">
                <span className="block font-bold">{p.name}{!p.active && ' (inativo)'}</span>
                <span className="text-sm text-muted">{p.serviceIds.length} serviço{p.serviceIds.length === 1 ? '' : 's'}, atende {new Set(p.hours.map((h) => h.weekday)).size} dia{new Set(p.hours.map((h) => h.weekday)).size === 1 ? '' : 's'} por semana</span>
              </span>
              <Button variant="soft" onClick={() => setEditing(p)}>Editar</Button>
            </li>
          ))}
      </ul>
    </div>
  );
}

function ProForm({ base, pro, services, onDone }: { base: string; pro?: CatPro; services: CatService[]; onDone: (saved: boolean) => void }) {
  const [name, setName] = useState(pro?.name ?? '');
  const [bio, setBio] = useState(pro?.bio ?? '');
  const [active, setActive] = useState(pro?.active ?? true);
  const [svcIds, setSvcIds] = useState<string[]>(pro?.serviceIds ?? []);
  const [hours, setHours] = useState(pro?.hours ?? [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '18:00' })));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setH = (i: number, k: 'start' | 'end', v: string) => setHours(hours.map((h, j) => (j === i ? { ...h, [k]: v } : h)));
  async function save() {
    if (!name.trim()) return setError('Digite o nome.');
    for (const h of hours) {
      const s = hhmmToMinutes(h.start); const e = hhmmToMinutes(h.end);
      if (s === null || e === null || e <= s) return setError(`Confira o horário de ${WEEKDAYS[h.weekday]}: o fim precisa ser depois do início.`);
    }
    setBusy(true); setError(null);
    try {
      const body = { name: name.trim(), bio: bio.trim(), active, serviceIds: svcIds };
      const id = pro ? (await api('PUT', `${base}/professionals/${pro.id}`, body), pro.id) : (await api<{ id: string }>('POST', `${base}/professionals`, body)).id;
      await api('PUT', `${base}/professionals/${id}/hours`, { hours });
      onDone(true);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }
  return (
    <form className="rounded-ui bg-surface border-2 border-brand p-4 flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field id="p-name" label="Nome"><input id="p-name" className={inputCls} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field id="p-bio" label="Apresentação curta (opcional)"><input id="p-bio" className={inputCls} maxLength={200} value={bio} onChange={(e) => setBio(e.target.value)} /></Field>
      </div>
      <Toggle checked={active} onChange={setActive} label="Recebe agendamentos" />
      <fieldset className="flex flex-col gap-2">
        <legend className="font-semibold mb-1">Serviços que faz</legend>
        <div className="flex flex-wrap gap-2">
          {services.map((s) => {
            const on = svcIds.includes(s.id);
            return (
              <button key={s.id} type="button" aria-pressed={on} onClick={() => setSvcIds(on ? svcIds.filter((x) => x !== s.id) : [...svcIds, s.id])}
                className={cx('px-3.5 min-h-10 rounded-full border text-sm font-semibold', on ? 'bg-brand text-on-brand border-brand' : 'border-line')}>{s.name}</button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="font-semibold mb-1">Horário de trabalho</legend>
        {WEEKDAYS.map((wd, d) => {
          const rows = hours.map((h, i) => ({ h, i })).filter((x) => x.h.weekday === d);
          return (
            <div key={wd} className="flex flex-wrap items-center gap-2 py-1.5 border-b border-line last:border-0">
              <span className="w-20 font-semibold">{wd}</span>
              {rows.length === 0 && <span className="text-muted text-sm">Folga</span>}
              {rows.map(({ h, i }) => (
                <span key={i} className="flex items-center gap-1">
                  <input type="time" aria-label={`${wd}, início`} className={cx(inputCls.replace('w-full', 'w-auto'), 'min-h-10 px-2 text-base')} value={h.start} onChange={(e) => setH(i, 'start', e.target.value)} />
                  <span className="text-muted">até</span>
                  <input type="time" aria-label={`${wd}, fim`} className={cx(inputCls.replace('w-full', 'w-auto'), 'min-h-10 px-2 text-base')} value={h.end} onChange={(e) => setH(i, 'end', e.target.value)} />
                  <button type="button" aria-label={`Remover intervalo de ${wd}`} className="px-2 text-danger text-lg" onClick={() => setHours(hours.filter((_, j) => j !== i))}>×</button>
                </span>
              ))}
              <button type="button" className="text-sm underline text-muted" onClick={() => setHours([...hours, { weekday: d, start: '09:00', end: '18:00' }])}>
                {rows.length ? 'Mais um intervalo' : 'Trabalha neste dia'}
              </button>
            </div>
          );
        })}
      </fieldset>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex gap-2"><Button type="submit" busy={busy}>Salvar</Button><Button type="button" variant="ghost" onClick={() => onDone(false)}>Cancelar</Button></div>
    </form>
  );
}

// ---------------- Folgas ----------------
interface TimeOff { id: string; professionalId: string | null; startsAt: string; endsAt: string; reason: string }

function TimeOffTab({ tenant, base }: { tenant: TenantPublicDto; base: string }) {
  const tz = tenant.timezone;
  const today = dayInTz(new Date(), tz);
  const [list, setList] = useState<TimeOff[] | null>(null);
  const [f, setF] = useState({ professionalId: '', startDay: today, startTime: '00:00', endDay: today, endTime: '23:59', reason: '' });
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setList(await api<TimeOff[]>('GET', `${base}/time-off`)); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso));
  const proName = (id: string | null) => (id ? tenant.professionals.find((p) => p.id === id)?.name ?? 'Profissional' : 'Toda a empresa');

  async function add() {
    const s = hhmmToMinutes(f.startTime); const e = hhmmToMinutes(f.endTime);
    if (s === null || e === null) return setMsg({ tone: 'error', text: 'Confira os horários.' });
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ conflicts: number }>('POST', `${base}/time-off`, {
        professionalId: f.professionalId || null, reason: f.reason.trim(),
        startsAt: zonedTimeToUtc(f.startDay, s, tz).toISOString(), endsAt: zonedTimeToUtc(f.endDay, e, tz).toISOString(),
      });
      setMsg(r.conflicts ? { tone: 'error', text: `Folga salva. Atenção: ${r.conflicts} atendimento(s) já marcados nesse período continuam marcados; fale com os clientes.` } : { tone: 'info', text: 'Folga salva. Esses horários não aparecem mais para os clientes.' });
      await load();
    } catch (err) { setMsg({ tone: 'error', text: errText(err) }); } finally { setBusy(false); }
  }
  async function remove(id: string) { try { await api('DELETE', `${base}/time-off/${id}`); await load(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } }

  return (
    <div className="grid md:grid-cols-2 gap-6">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <h3 className="text-xl font-bold">Nova folga ou feriado</h3>
        <Field id="to-pro" label="Quem">
          <select id="to-pro" className={inputCls} value={f.professionalId} onChange={(e) => setF({ ...f, professionalId: e.target.value })}>
            <option value="">Toda a empresa (feriado)</option>
            {tenant.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="to-sd" label="De"><input id="to-sd" type="date" className={inputCls} value={f.startDay} onChange={(e) => setF({ ...f, startDay: e.target.value })} /></Field>
          <Field id="to-st" label="Hora"><input id="to-st" type="time" className={inputCls} value={f.startTime} onChange={(e) => setF({ ...f, startTime: e.target.value })} /></Field>
          <Field id="to-ed" label="Até"><input id="to-ed" type="date" className={inputCls} value={f.endDay} onChange={(e) => setF({ ...f, endDay: e.target.value })} /></Field>
          <Field id="to-et" label="Hora"><input id="to-et" type="time" className={inputCls} value={f.endTime} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></Field>
        </div>
        <Field id="to-r" label="Motivo (opcional, só a equipe vê)"><input id="to-r" className={inputCls} maxLength={120} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <Button type="submit" busy={busy}>Salvar folga</Button>
      </form>
      <div className="flex flex-col gap-2">
        <h3 className="text-xl font-bold">Próximas folgas</h3>
        {!list ? <Spinner /> : list.length === 0 ? <p className="text-muted">Nenhuma folga marcada.</p> : (
          <ul className="flex flex-col gap-2">
            {list.map((t) => (
              <li key={t.id} className="rounded-ui bg-surface border border-line p-3 flex items-center gap-3">
                <span className="flex-1 text-[0.95rem]"><span className="block font-semibold">{proName(t.professionalId)}</span>{fmt(t.startsAt)} até {fmt(t.endsAt)}{t.reason && <span className="block text-muted">{t.reason}</span>}</span>
                <Button variant="ghostDanger" onClick={() => void remove(t.id)}>Remover</Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------------- Aparência e regras ----------------
interface Settings {
  slug: string; name: string; tagline: string; address: string; contactPhone: string; timezone: string; theme: ThemeDto; hasLogo: boolean;
  about: string; hasBanner: boolean;
  slotStepMin: number; minNoticeMin: number; maxDaysAhead: number; cancelNoticeMin: number; maxActiveBookings: number;
}
const COLOR_FIELDS: [keyof ThemeDto, string][] = [['primary', 'Cor principal'], ['accent', 'Cor de destaque'], ['background', 'Fundo'], ['surface', 'Cartões'], ['text', 'Texto']];
const PRESETS: [string, Required<ThemeDto>][] = [
  ['Violeta', DEFAULT_THEME],
  ['Rosé delicado', { primary: '#9c4f72', accent: '#f2c6d2', background: '#fdf8f9', surface: '#ffffff', text: '#3b2631', font: 'delicate', radius: 'round', mode: 'light' }],
  ['Noite dourada', { primary: '#d4a017', accent: '#e85d3a', background: '#121417', surface: '#1d2026', text: '#f2efe8', font: 'serif', radius: 'square', mode: 'dark' }],
  ['Verde-água', { primary: '#0f766e', accent: '#f97316', background: '#f2fbf9', surface: '#ffffff', text: '#11302c', font: 'rounded', radius: 'round', mode: 'light' }],
  ['Rosa', { primary: '#be185d', accent: '#0ea5e9', background: '#fff5f8', surface: '#ffffff', text: '#2a1020', font: 'jakarta', radius: 'soft', mode: 'light' }],
];

function AppearanceTab({ tenant, base, onChange }: { tenant: TenantPublicDto; base: string; onChange: () => Promise<void> }) {
  const [s, setS] = useState<Settings | null>(null);
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Settings>('GET', `${base}/settings`).then((r) => setS({ ...r, theme: resolveTheme(r.theme) })).catch((e) => setMsg({ tone: 'error', text: errText(e) })); }, [base]);
  if (!s) return msg ? <Notice tone="error">{msg.text}</Notice> : <Spinner />;
  const theme = resolveTheme(s.theme);
  const setTheme = (k: keyof ThemeDto, v: string) => setS({ ...s, theme: { ...s.theme, [k]: v } });
  const lowContrast = contrastRatio(theme.text, theme.background) < 4.5 || contrastRatio(theme.text, theme.surface) < 4.5;
  const num = (k: keyof Settings) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setS({ ...s, [k]: Number(e.target.value) });

  async function save() {
    if (!s) return;
    setBusy(true); setMsg(null);
    try {
      // Envia só os campos editáveis: a API recusa qualquer campo a mais.
      const { name, tagline, address, contactPhone, timezone, slotStepMin, minNoticeMin, maxDaysAhead, cancelNoticeMin, maxActiveBookings, about } = s;
      await api('PUT', `${base}/settings`, { name, tagline, address, contactPhone, timezone, theme, slotStepMin, minNoticeMin, maxDaysAhead, cancelNoticeMin, maxActiveBookings, about });
      await onChange();
      setMsg({ tone: 'info', text: 'Salvo. Os clientes já veem o novo visual.' });
    } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  }
  // Fotos grandes são reduzidas no aparelho antes de enviar (a pessoa pode escolher a foto direto da galeria).
  async function upload(kind: 'logo' | 'banner', file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') { setMsg({ tone: 'error', text: 'Escolha uma foto (PNG, JPG ou WebP).' }); return; }
    setMsg({ tone: 'info', text: kind === 'banner' ? 'Enviando o banner…' : 'Enviando a logo…' });
    try {
      const blob = await shrinkImage(file, kind === 'banner' ? { maxWidth: 1920, maxBytes: 1500 * 1024 } : { maxWidth: 512, maxBytes: 250 * 1024 });
      await api('PUT', `${base}/${kind}`, undefined, { data: blob, type: blob.type || file.type });
      await onChange();
      setS({ ...s!, ...(kind === 'banner' ? { hasBanner: true } : { hasLogo: true }) });
      setMsg({ tone: 'info', text: kind === 'banner' ? 'Banner atualizado.' : 'Logo atualizada.' });
    } catch (e) { setMsg({ tone: 'error', text: e instanceof ApiError ? e.message : (e as Error).message }); }
  }
  async function removeBanner() {
    try { await api('DELETE', `${base}/banner`); await onChange(); setS({ ...s!, hasBanner: false }); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); }
  }
  async function removeLogo() {
    try { await api('DELETE', `${base}/logo`); await onChange(); setS({ ...s!, hasLogo: false }); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); }
  }

  const preview: TenantPublicDto = { ...tenant, name: s.name || tenant.name, tagline: s.tagline, theme };
  return (
    <form className="grid lg:grid-cols-[1fr_380px] gap-8" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3">
          <h3 className="text-xl font-bold">Sua empresa</h3>
          <Field id="st-name" label="Nome"><input id="st-name" className={inputCls} maxLength={80} value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
          <Field id="st-tag" label="Frase de apresentação"><input id="st-tag" className={inputCls} maxLength={140} value={s.tagline} onChange={(e) => setS({ ...s, tagline: e.target.value })} /></Field>
          <Field id="st-addr" label="Endereço"><input id="st-addr" className={inputCls} maxLength={200} value={s.address} onChange={(e) => setS({ ...s, address: e.target.value })} /></Field>
          <Field id="st-tel" label="Telefone de contato"><input id="st-tel" className={inputCls} maxLength={20} value={s.contactPhone} onChange={(e) => setS({ ...s, contactPhone: e.target.value.replace(/[^0-9 +()-]/g, '') })} /></Field>
          <div className="flex flex-wrap items-center gap-3">
            <label data-ripple className="min-h-12 px-5 rounded-ui bg-brand-soft font-semibold grid place-items-center cursor-pointer">
              {s.hasLogo ? 'Trocar logo' : 'Enviar logo'}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { void upload('logo', e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            {s.hasLogo && <Button type="button" variant="ghost" onClick={() => void removeLogo()}>Remover logo</Button>}
            <span className="text-sm text-muted">PNG, JPG ou WebP. Fotos grandes são reduzidas automaticamente.</span>
          </div>
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="text-xl font-bold">Página inicial</h3>
          <p className="text-muted -mt-1">É a primeira tela do seu link: banner, quem vocês são, serviços e endereço.
            {' '}<a className="underline underline-offset-4 font-semibold text-ink" href={`/${s.slug}`} target="_blank" rel="noopener">Ver a página</a></p>
          <div className="flex flex-wrap items-center gap-3">
            <label data-ripple className="min-h-12 px-5 rounded-ui bg-brand-soft font-semibold grid place-items-center cursor-pointer">
              {s.hasBanner ? 'Trocar banner' : 'Enviar banner'}
              <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => { void upload('banner', e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            {s.hasBanner && <Button type="button" variant="ghost" onClick={() => void removeBanner()}>Remover banner</Button>}
            <span className="text-sm text-muted">Foto do espaço, de preferência deitada (horizontal). Sem banner, o topo usa a cor principal.</span>
          </div>
          <Field id="st-about" label="Quem somos" hint="Conte sobre o lugar. Deixe uma linha em branco para começar outro parágrafo.">
            <textarea id="st-about" rows={5} maxLength={1200} className={cx(inputCls, 'py-3 leading-relaxed')} value={s.about}
              onChange={(e) => setS({ ...s, about: e.target.value.replace(/\r/g, '') })} />
          </Field>
          <span className="text-sm text-muted -mt-2 self-end">{s.about.length}/1200</span>
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="text-xl font-bold">Visual</h3>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map(([n, p]) => (
              <button key={n} type="button" onClick={() => setS({ ...s, theme: p })} className="flex items-center gap-2 px-3 min-h-10 rounded-full border border-line bg-surface text-sm font-semibold">
                <span aria-hidden className="size-4 rounded-full" style={{ background: p.primary, boxShadow: `6px 0 0 ${p.accent}` }} /><span className="ml-1.5">{n}</span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {COLOR_FIELDS.map(([k, label]) => (
              <label key={k} className="flex items-center gap-2">
                <input type="color" className="size-10 rounded border border-line bg-transparent" value={theme[k] as string} onChange={(e) => setTheme(k, e.target.value)} aria-label={label} />
                <span className="text-sm">{label}</span>
              </label>
            ))}
          </div>
          {lowContrast && <Notice tone="error">O texto está com pouco contraste com o fundo. Algumas pessoas não vão conseguir ler.</Notice>}
          <div className="grid grid-cols-3 gap-3">
            <Field id="st-font" label="Letra">
              <select id="st-font" className={inputCls} value={theme.font} onChange={(e) => setTheme('font', e.target.value)}>
                <option value="jakarta">Moderna</option><option value="serif">Clássica</option><option value="rounded">Arredondada</option><option value="system">Do aparelho</option><option value="delicate">Delicada</option>
              </select>
            </Field>
            <Field id="st-rad" label="Cantos">
              <select id="st-rad" className={inputCls} value={theme.radius} onChange={(e) => setTheme('radius', e.target.value)}>
                <option value="round">Bem redondos</option><option value="soft">Suaves</option><option value="square">Retos</option>
              </select>
            </Field>
            <Field id="st-mode" label="Modo">
              <select id="st-mode" className={inputCls} value={theme.mode} onChange={(e) => setTheme('mode', e.target.value)}>
                <option value="light">Claro</option><option value="dark">Escuro</option>
              </select>
            </Field>
          </div>
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="text-xl font-bold">Regras de agendamento</h3>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field id="r-step" label="Horários a cada">
              <select id="r-step" className={inputCls} value={s.slotStepMin} onChange={num('slotStepMin')}>{[5, 10, 15, 20, 30, 60].map((m) => <option key={m} value={m}>{m} minutos</option>)}</select>
            </Field>
            <Field id="r-min" label="Antecedência mínima (min)"><input id="r-min" type="number" min={0} max={10080} className={inputCls} value={s.minNoticeMin} onChange={num('minNoticeMin')} /></Field>
            <Field id="r-max" label="Agenda aberta por (dias)"><input id="r-max" type="number" min={1} max={365} className={inputCls} value={s.maxDaysAhead} onChange={num('maxDaysAhead')} /></Field>
            <Field id="r-can" label="Cancelar até (min antes)"><input id="r-can" type="number" min={0} max={10080} className={inputCls} value={s.cancelNoticeMin} onChange={num('cancelNoticeMin')} /></Field>
            <Field id="r-act" label="Máx. de horários futuros por cliente"><input id="r-act" type="number" min={1} max={20} className={inputCls} value={s.maxActiveBookings} onChange={num('maxActiveBookings')} /></Field>
            <Field id="r-tz" label="Fuso horário"><input id="r-tz" className={inputCls} maxLength={64} value={s.timezone} onChange={(e) => setS({ ...s, timezone: e.target.value })} /></Field>
          </div>
        </section>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <Button type="submit" busy={busy} className="self-start">Salvar alterações</Button>
      </div>
      <aside aria-label="Prévia" className="lg:sticky lg:top-4 self-start">
        <p className="text-sm text-muted mb-2">Assim o cliente vê</p>
        <div style={themeStyle(theme)} className="rounded-[24px] border-8 border-[#1b1b1f] bg-canvas text-ink font-brand p-4 shadow-xl">
          <BrandHeader tenant={preview} />
          <div className="flex flex-col gap-2.5">
            {(tenant.services.length ? tenant.services.slice(0, 3) : [{ id: 'x', name: 'Seu serviço', durationMin: 30, priceCents: 5000 }]).map((sv) => (
              <div key={sv.id} className="rounded-ui bg-surface border border-line px-4 py-3 flex justify-between"><span className="font-bold">{sv.name}</span><span className="font-bold">{formatPrice(sv.priceCents)}</span></div>
            ))}
            <div className="grid grid-cols-4 gap-2 mt-1">{['09:00', '09:30', '10:00', '10:30'].map((t, i) => <span key={t} className={cx('rounded-ui border text-center py-2 font-semibold text-sm', i === 1 ? 'bg-brand text-on-brand border-brand' : 'bg-surface border-line')}>{t}</span>)}</div>
            <span className="rounded-ui bg-brand text-on-brand text-center py-3 font-semibold mt-1">Confirmar agendamento</span>
            <span className="rounded-ui bg-accent text-on-accent text-center py-2 text-sm font-semibold">Destaque</span>
          </div>
        </div>
      </aside>
    </form>
  );
}

// ---------------- Equipe ----------------
interface StaffRow { id: string; name: string; role: 'owner' | 'staff'; status: 'invited' | 'active' | 'disabled'; phone: string; inviteExpiresAt: string | null; lastLoginAt: string | null }

function TeamTab({ base, meId }: { base: string; meId: string }) {
  const [rows, setRows] = useState<StaffRow[] | null>(null);
  const [f, setF] = useState({ name: '', phone: '', role: 'staff' as 'owner' | 'staff' });
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [act, setAct] = useState<{ row: StaffRow; action: 'disable' | 'reset-mfa' } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setRows(await api<StaffRow[]>('GET', `${base}/staff`)); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  async function invite() {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ inviteHours: number }>('POST', `${base}/staff`, { name: f.name.trim(), phone: f.phone, role: f.role });
      setMsg({ tone: 'info', text: `Convite criado. A pessoa abre este painel, entra com o celular e ativa o autenticador em até ${r.inviteHours} horas.` });
      setF({ name: '', phone: '', role: 'staff' }); await load();
    } catch (e) { setMsg({ tone: 'error', text: errText(e) }); } finally { setBusy(false); }
  }
  async function run() {
    if (!act) return;
    setBusy(true);
    try { await api('POST', `${base}/staff/${act.row.id}/${act.action}`); await load(); } catch (e) { setMsg({ tone: 'error', text: errText(e) }); }
    finally { setBusy(false); setAct(null); }
  }
  const STATUS = { invited: 'Convite pendente', active: 'Ativo', disabled: 'Desativado' } as const;
  return (
    <div className="grid md:grid-cols-[1fr_360px] gap-6">
      <div className="flex flex-col gap-2">
        <h3 className="text-xl font-bold">Equipe</h3>
        {!rows ? <Spinner /> : (
          <ul className="flex flex-col gap-2">
            {rows.map((r) => (
              <li key={r.id} className={cx('rounded-ui bg-surface border border-line p-4 flex flex-wrap items-center gap-3', r.status === 'disabled' && 'opacity-60')}>
                <span className="flex-1 min-w-[12rem]">
                  <span className="block font-bold">{r.name}{r.id === meId && ' (você)'}</span>
                  <span className="text-sm text-muted">{r.role === 'owner' ? 'Responsável' : 'Equipe'}, {r.phone}, {STATUS[r.status]}</span>
                </span>
                {r.id !== meId && r.status !== 'disabled' && (
                  <span className="flex gap-1">
                    <Button variant="ghost" onClick={() => setAct({ row: r, action: 'reset-mfa' })}>Novo autenticador</Button>
                    <Button variant="ghostDanger" onClick={() => setAct({ row: r, action: 'disable' })}>Desativar</Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void invite(); }}>
        <h3 className="text-xl font-bold">Convidar pessoa</h3>
        <Field id="tm-name" label="Nome"><input id="tm-name" className={inputCls} maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field id="tm-phone" label="Celular com DDD"><input id="tm-phone" className={inputCls} inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field id="tm-role" label="Acesso">
          <select id="tm-role" className={inputCls} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as 'owner' | 'staff' })}>
            <option value="staff">Equipe: vê e atualiza a agenda</option><option value="owner">Responsável: acesso total</option>
          </select>
        </Field>
        {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
        <Button type="submit" busy={busy}>Criar convite</Button>
      </form>
      <Confirm open={Boolean(act)} onOpenChange={(v) => { if (!v) setAct(null); }} busy={busy} onConfirm={() => void run()}
        title={act?.action === 'disable' ? `Desativar ${act.row.name}?` : `Pedir novo autenticador para ${act?.row.name ?? ''}?`}
        body={act?.action === 'disable' ? 'A pessoa sai do painel na hora e não consegue mais entrar.' : 'A pessoa sai do painel e, ao entrar de novo, cadastra o aplicativo autenticador outra vez.'}
        action={act?.action === 'disable' ? 'Desativar' : 'Confirmar'} />
    </div>
  );
}

// ---------------- Segurança (auditoria) ----------------
interface AuditEvent { seq: number; ts: string; actor: string | null; action: string; target: string | null; outcome: string }
const ACTIONS: Record<string, string> = {
  'auth.code_request': 'Pediu código', 'auth.code_verify': 'Confirmou código', 'auth.login': 'Entrou', 'auth.phone_ok': 'Celular confirmado',
  'auth.mfa': 'Código do autenticador', 'auth.mfa_enroll': 'Ativou autenticador', 'appointment.book': 'Agendou', 'appointment.cancel': 'Cancelou',
  'appointment.reschedule': 'Remarcou', 'appointment.status': 'Mudou situação', 'settings.update': 'Mudou configurações', 'settings.logo': 'Trocou logo',
  'staff.invite': 'Convidou pessoa', 'staff.disable': 'Desativou pessoa', 'staff.reset-mfa': 'Pediu novo autenticador',
};
const actorLabel = (a: string | null) => {
  const kind = a?.split(':')[0];
  return kind === 'staff' ? 'Equipe' : kind === 'customer' ? 'Cliente' : 'Visitante (antes de entrar)';
};
function AuditTab({ base }: { base: string }) {
  const [data, setData] = useState<{ integrity: { ok: boolean; checked?: number; brokenAt?: number }; events: AuditEvent[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<typeof data>('GET', `${base}/audit`).then(setData).catch((e) => setError(errText(e))); }, [base]);
  if (error) return <Notice tone="error">{error}</Notice>;
  if (!data) return <Spinner />;
  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-xl font-bold">Registro de atividades</h3>
      {data.integrity.ok
        ? <Notice>O registro está íntegro: nenhuma linha foi alterada ou apagada.</Notice>
        : <Notice tone="error">O registro foi alterado a partir do item {data.integrity.brokenAt}. Procure o suporte técnico.</Notice>}
      <div className="overflow-x-auto rounded-ui border border-line bg-surface">
        <table className="w-full text-sm">
          <thead className="text-left text-muted"><tr><th className="p-3 font-semibold">Quando</th><th className="p-3 font-semibold">O quê</th><th className="p-3 font-semibold">Quem</th><th className="p-3 font-semibold">Resultado</th></tr></thead>
          <tbody>
            {data.events.map((e) => (
              <tr key={e.seq} className="border-t border-line">
                <td className="p-3 whitespace-nowrap tabular-nums">{new Date(e.ts).toLocaleString('pt-BR')}</td>
                <td className="p-3">{ACTIONS[e.action] ?? e.action}</td>
                <td className="p-3 text-muted">{actorLabel(e.actor)}</td>
                <td className={cx('p-3', e.outcome !== 'success' && 'text-danger font-semibold')}>{e.outcome === 'success' ? 'Ok' : e.outcome === 'denied' ? 'Bloqueado' : 'Falhou'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
