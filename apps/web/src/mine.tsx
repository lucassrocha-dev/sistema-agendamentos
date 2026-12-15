// "Meus horários": próximos e anteriores, cancelar, remarcar, baixar ou apagar meus dados, sair.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatPrice, type AppointmentDto, type MeDto, type SlotDto, type TenantPublicDto } from '@agenda/shared';
import { api, ApiError, tenantPath } from './api.ts';
import { BrandHeader, Button, Confirm, FullPageMessage, Notice, PhoneLogin, Shell, Spinner, useTenant } from './ui.tsx';
import { StickyBar, TimePicker, downloadIcs, fmtDay, fmtTime } from './booking.tsx';

const STATUS: Record<AppointmentDto['status'], string> = { booked: 'Confirmado', cancelled: 'Cancelado', completed: 'Atendido', no_show: 'Não compareceu' };

export default function MinePage() {
  const { slug = '' } = useParams();
  const { tenant, error } = useTenant(slug);
  if (error) return <FullPageMessage title={error} />;
  if (!tenant) return <Shell tenant={null}><Spinner /></Shell>;
  return <Mine tenant={tenant} />;
}

function Mine({ tenant }: { tenant: TenantPublicDto }) {
  const [me, setMe] = useState<MeDto | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'ready'>('loading');
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [moving, setMoving] = useState<AppointmentDto | null>(null);
  const [cancelling, setCancelling] = useState<AppointmentDto | null>(null);
  const [erasing, setErasing] = useState(false);
  const [busy, setBusy] = useState(false);
  const base = tenantPath(tenant.slug);

  const load = useCallback(async () => {
    try { setMe(await api<MeDto>('GET', `${base}/me`)); setState('ready'); }
    catch (e) { if (e instanceof ApiError && e.status === 401) setState('login'); else { setMsg({ tone: 'error', text: (e as Error).message }); setState('ready'); } }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  async function cancel() {
    if (!cancelling) return;
    setBusy(true);
    try { await api('POST', `${base}/appointments/${cancelling.id}/cancel`); setMsg({ tone: 'info', text: 'Agendamento cancelado.' }); await load(); }
    catch (e) { setMsg({ tone: 'error', text: (e as Error).message }); }
    finally { setBusy(false); setCancelling(null); }
  }

  async function erase() {
    setBusy(true);
    try { await api('DELETE', `${base}/me`); setMe(null); setState('login'); setMsg({ tone: 'info', text: 'Seus dados foram apagados. Os horários futuros foram cancelados.' }); }
    catch (e) { setMsg({ tone: 'error', text: (e as Error).message }); }
    finally { setBusy(false); setErasing(false); }
  }

  async function logout() {
    await api('POST', `${base}/auth/logout`, { kind: 'customer' }).catch(() => undefined);
    setMe(null); setState('login'); setMsg(null);
  }

  const header = <BrandHeader tenant={tenant} compact right={<Link to={`/${tenant.slug}/agendar`} className="text-[0.95rem] font-semibold underline underline-offset-4 shrink-0">Agendar</Link>} />;

  if (moving) {
    return <Shell tenant={tenant}>{header}<Reschedule tenant={tenant} appt={moving} onClose={(done) => { setMoving(null); if (done) { setMsg({ tone: 'info', text: 'Horário alterado.' }); void load(); } }} /></Shell>;
  }

  return (
    <Shell tenant={tenant}>
      {header}
      <h2 className="text-2xl font-extrabold pt-2 pb-3">Meus horários</h2>
      {msg && <div className="mb-4"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      {state === 'loading' && <Spinner />}
      {state === 'login' && (
        <PhoneLogin slug={tenant.slug} purpose="customer"
          intro={<p className="text-muted">Entre com seu celular para ver, remarcar ou cancelar.</p>}
          onDone={() => { setMsg(null); setState('loading'); void load(); }} />
      )}
      {state === 'ready' && me && (
        <div className="flex flex-col gap-8">
          <section aria-labelledby="h-next" className="flex flex-col gap-3">
            <h3 id="h-next" className="text-lg font-bold">Próximos</h3>
            {me.upcoming.length === 0 && (
              <div className="rounded-ui bg-brand-soft p-5 flex flex-col gap-3 items-start">
                <p>Você não tem horários marcados.</p>
                <Link to={`/${tenant.slug}/agendar`} className="min-h-12 px-5 rounded-ui bg-brand text-on-brand font-semibold grid place-items-center">Agendar agora</Link>
              </div>
            )}
            {me.upcoming.map((a) => (
              <article key={a.id} className="rounded-ui bg-surface border border-line overflow-hidden" data-testid="upcoming">
                <div className="flex items-stretch">
                  <div className="bg-brand text-on-brand px-4 py-3 flex flex-col justify-center items-center min-w-[5.5rem]">
                    <span className="text-2xl font-extrabold tabular-nums leading-none">{fmtTime(a.startsAt, tenant.timezone)}</span>
                  </div>
                  <div className="px-4 py-3 flex-1 min-w-0">
                    <p className="font-bold">{fmtDay(a.startsAt, tenant.timezone)}</p>
                    <p className="text-muted text-[0.95rem]">{a.serviceName} com {a.professionalName}, {formatPrice(a.priceCents)}</p>
                  </div>
                </div>
                <div className="flex gap-1 border-t border-line px-2 py-1.5">
                  {a.canChange ? (
                    <>
                      <Button variant="ghost" onClick={() => setMoving(a)}>Remarcar</Button>
                      <Button variant="ghostDanger" onClick={() => setCancelling(a)}>Cancelar</Button>
                    </>
                  ) : <p className="text-sm text-muted px-3 py-3 flex-1">Para mudar, fale com {tenant.name}{tenant.contactPhone ? ` pelo ${tenant.contactPhone}` : ''}.</p>}
                  <Button variant="ghost" className="ml-auto" onClick={() => downloadIcs(tenant, a)}>Calendário</Button>
                </div>
              </article>
            ))}
          </section>

          {me.past.length > 0 && (
            <section aria-labelledby="h-past" className="flex flex-col gap-2">
              <h3 id="h-past" className="text-lg font-bold">Anteriores</h3>
              <ul className="flex flex-col divide-y divide-line rounded-ui bg-surface border border-line stagger">
                {me.past.map((a) => (
                  <li key={a.id} className="px-4 py-3 flex justify-between gap-3 text-[0.95rem]">
                    <span><span className="font-semibold">{a.serviceName}</span><span className="block text-muted">{new Intl.DateTimeFormat('pt-BR', { timeZone: tenant.timezone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(a.startsAt))}</span></span>
                    <span className="text-muted shrink-0">{STATUS[a.status]}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="h-data" className="flex flex-col gap-2 text-[0.95rem]">
            <h3 id="h-data" className="text-lg font-bold">Sua conta</h3>
            <p className="text-muted">Entrou como {me.name ?? 'cliente'}, celular {me.phone}.</p>
            <div className="flex flex-wrap gap-2">
              <a href={`${base}/me/export`} download className="min-h-12 px-5 rounded-ui bg-brand-soft font-semibold grid place-items-center">Baixar meus dados</a>
              <Button variant="soft" onClick={() => void logout()}>Sair</Button>
              <Button variant="ghostDanger" onClick={() => setErasing(true)}>Apagar minha conta</Button>
            </div>
          </section>
        </div>
      )}

      <Confirm open={Boolean(cancelling)} onOpenChange={(v) => { if (!v) setCancelling(null); }} title="Cancelar este horário?"
        body={cancelling && <>{cancelling.serviceName}, <span>{fmtDay(cancelling.startsAt, tenant.timezone)}</span> às {fmtTime(cancelling.startsAt, tenant.timezone)}. O horário fica livre para outra pessoa.</>}
        action="Cancelar horário" onConfirm={() => void cancel()} busy={busy} />
      <Confirm open={erasing} onOpenChange={setErasing} title="Apagar sua conta?"
        body="Seu nome e celular serão apagados e os horários futuros, cancelados. Isso não pode ser desfeito."
        action="Apagar tudo" onConfirm={() => void erase()} busy={busy} />
    </Shell>
  );
}

function Reschedule({ tenant, appt, onClose }: { tenant: TenantPublicDto; appt: AppointmentDto; onClose: (done: boolean) => void }) {
  const [slot, setSlot] = useState<SlotDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  async function save() {
    if (!slot) return;
    setBusy(true); setError(null);
    try {
      await api('POST', `${tenantPath(tenant.slug)}/appointments/${appt.id}/reschedule`, { startsAt: slot.startsAt, professionalId: appt.professionalId });
      onClose(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não deu certo.');
      if (e instanceof ApiError && e.code === 'slot_taken') { setSlot(null); setKey((k) => k + 1); }
    } finally { setBusy(false); }
  }
  return (
    <section className="flex flex-col gap-3" aria-labelledby="h-move">
      <button type="button" onClick={() => onClose(false)} className="self-start mt-1 text-[0.95rem] text-muted underline underline-offset-4">Voltar</button>
      <h2 id="h-move" className="text-xl font-bold">Escolha o novo horário</h2>
      <p className="text-muted -mt-2">{appt.serviceName} com {appt.professionalName}. O horário atual só é liberado quando você confirmar o novo.</p>
      {error && <Notice tone="error">{error}</Notice>}
      <TimePicker key={key} tenant={tenant} serviceId={appt.serviceId} professionalId={appt.professionalId} selected={slot} onPick={setSlot} />
      {slot && (
        <StickyBar>
          <p className="text-sm leading-tight"><span className="block font-bold">{fmtDay(slot.startsAt, tenant.timezone)}</span>às {slot.time}</p>
          <Button onClick={() => void save()} busy={busy}>Confirmar troca</Button>
        </StickyBar>
      )}
    </section>
  );
}
