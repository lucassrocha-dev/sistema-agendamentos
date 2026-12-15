// Componentes compartilhados: casca com a marca da empresa, botões, campos, login por celular e confirmação.
import { useEffect, useMemo, useRef, useState, type ReactNode, type ButtonHTMLAttributes } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from 'react-router';
import { normalizePhone, PHONE_ERRORS, type TenantPublicDto } from '@agenda/shared';
import { api, ApiError, tenantPath } from './api.ts';
import { createPowPool, fetchPowToken } from './pow.ts';
import { themeStyle } from './theme.ts';

export function cx(...c: (string | false | null | undefined)[]) { return c.filter(Boolean).join(' '); }

export function Shell({ tenant, children, wide = false }: { tenant: TenantPublicDto | null; children: ReactNode; wide?: boolean }) {
  return (
    <div style={themeStyle(tenant?.theme)} className="min-h-dvh bg-canvas text-ink font-brand">
      <div className={cx('mx-auto px-4 pb-32', wide ? 'max-w-5xl' : 'max-w-[480px]')}>{children}</div>
    </div>
  );
}

export function BrandHeader({ tenant, compact = false, right, children, home }: { tenant: TenantPublicDto; compact?: boolean; right?: ReactNode; children?: ReactNode; home?: string }) {
  const initials = tenant.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  if (!compact) {
    // Abertura: faixa inteira na cor da empresa — a identidade dela é a primeira coisa que o cliente vê.
    // Com banner, a foto da empresa vira o fundo; um degradê escuro garante que o nome continue legível.
    const banner = tenant.bannerUrl;
    return (
      <header className={cx('-mx-4 mb-2 px-5 pt-5 pb-7 rounded-b-[calc(var(--radius)*1.6)] relative overflow-hidden isolate',
        banner ? 'text-white min-h-56 flex flex-col justify-between bg-[#1b1b1f]' : 'bg-brand text-on-brand')}>
        {banner ? (
          <>
            <img src={banner} alt="" className="absolute inset-0 -z-10 size-full object-cover animate-settle" />
            <span aria-hidden className="absolute inset-0 -z-10 bg-gradient-to-t from-black/75 via-black/35 to-black/10" />
          </>
        ) : (
          <>
            <span aria-hidden className="absolute -right-10 -top-12 size-44 rounded-full bg-accent opacity-90 animate-pop [animation-duration:700ms]" />
            <span aria-hidden className="absolute right-16 top-20 size-10 rounded-full border-[3px] border-on-brand/40 animate-pop [animation-delay:160ms]" />
          </>
        )}
        <div className="relative flex items-start justify-between gap-3">
          {tenant.logoUrl
            ? <img src={tenant.logoUrl} alt="" className="size-14 rounded-ui object-cover bg-surface" />
            : <span aria-hidden className="grid place-items-center size-14 rounded-ui bg-on-brand/15 font-extrabold text-lg">{initials}</span>}
          {right && <div className="rounded-full bg-surface text-ink px-4 py-2 text-[0.95rem] font-semibold shadow-sm [&_a]:no-underline">{right}</div>}
        </div>
        <div className="relative">
          <h1 className={cx('mt-6 text-[2.15rem] font-extrabold leading-[1.05] tracking-tight animate-rise', banner && '[text-shadow:0_2px_12px_rgb(0_0_0/0.35)]')}>
            {home ? <Link to={home} className="hover:underline underline-offset-4">{tenant.name}</Link> : tenant.name}
          </h1>
          {tenant.tagline && <p className="mt-2 text-[1.02rem] leading-snug opacity-90 max-w-[30ch] animate-rise [animation-delay:90ms]">{tenant.tagline}</p>}
          {children && <div className="animate-rise [animation-delay:180ms]">{children}</div>}
        </div>
      </header>
    );
  }
  return (
    <header className={cx('flex items-center gap-3', compact ? 'pt-4 pb-2' : 'pt-8 pb-5')}>
      {tenant.logoUrl
        ? <img src={tenant.logoUrl} alt="" className={cx('rounded-ui object-cover bg-surface shrink-0', compact ? 'size-10' : 'size-14')} />
        : <span aria-hidden className={cx('grid place-items-center rounded-ui bg-brand text-on-brand font-bold shrink-0', compact ? 'size-10 text-sm' : 'size-14 text-lg')}>{initials}</span>}
      <div className="min-w-0 flex-1">
        <h1 className={cx('font-extrabold leading-tight tracking-tight truncate', compact ? 'text-lg' : 'text-[1.7rem]')}>
          {home ? <Link to={home} className="hover:underline underline-offset-4" aria-label={`${tenant.name}: página inicial`}>{tenant.name}</Link> : tenant.name}
        </h1>
        {!compact && tenant.tagline && <p className="text-muted text-[0.95rem] leading-snug">{tenant.tagline}</p>}
      </div>
      {right}
    </header>
  );
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger' | 'soft' | 'ghostDanger'; busy?: boolean; block?: boolean };
export function Button({ variant = 'primary', busy, block, className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-ui font-semibold transition-[transform,background-color] active:scale-[0.98] disabled:opacity-55 disabled:active:scale-100',
        'min-h-12 px-5 text-[1rem]',
        variant === 'primary' && 'bg-brand text-on-brand shadow-[0_6px_20px_-8px_var(--brand)]',
        variant === 'soft' && 'bg-brand-soft text-ink',
        variant === 'ghost' && 'bg-transparent text-ink underline-offset-4 hover:underline',
        variant === 'ghostDanger' && 'bg-transparent text-danger underline-offset-4 hover:underline',
        variant === 'danger' && 'bg-danger text-white',
        block && 'w-full',
        className,
      )}
    >
      {busy && <span aria-hidden className="size-4 rounded-full border-2 border-current border-r-transparent animate-spin" />}
      {children}
    </button>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'error' | 'test'; children: ReactNode }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cx('rounded-ui px-4 py-3 text-[0.95rem] leading-snug animate-enter',
      tone === 'error' && 'bg-[#fde8e8] text-[#7a1116]', tone === 'info' && 'bg-brand-soft', tone === 'test' && 'bg-accent text-on-accent')}>
      {children}
    </div>
  );
}

export function Field({ label, hint, error, children, id }: { label: string; hint?: string; error?: string | null; children: ReactNode; id: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-semibold">{label}</label>
      {children}
      {hint && !error && <p id={`${id}-hint`} className="text-sm text-muted">{hint}</p>}
      {error && <p id={`${id}-err`} className="text-sm text-danger font-medium">{error}</p>}
    </div>
  );
}

export const inputCls = 'w-full min-h-12 rounded-ui border border-line bg-surface px-4 text-[1.05rem] text-ink placeholder:text-muted/70 focus:border-brand outline-none';

export function Spinner({ label = 'Carregando' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-16 text-muted">
      <span aria-hidden className="size-5 rounded-full border-2 border-brand border-r-transparent animate-spin" />
      {label}…
    </div>
  );
}

/** "(11) 98765-4321" enquanto digita. */
export function formatTyping(v: string): string {
  const d = v.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export interface VerifyResult { kind: 'customer' | 'staff'; needsProfile?: boolean; name?: string | null; next?: 'totp' | 'enroll' }

/** Número → código no WhatsApp → pronto. Usado pelo cliente e pela equipe. */
export function PhoneLogin({ slug, purpose, onDone, intro }: { slug: string; purpose: 'customer' | 'staff'; onDone: (r: VerifyResult) => void; intro?: ReactNode }) {
  const pool = useMemo(() => createPowPool(), []);
  useEffect(() => { pool.warm(); }, [pool]);
  const [stage, setStage] = useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send() {
    setError(null);
    const p = normalizePhone(phone);
    if (!p.ok) { setError(PHONE_ERRORS[p.reason]); return; }
    setBusy(true);
    try {
      const ask = async (pow: { challenge: string; nonce: string }) =>
        api<{ resendInS: number; devCode?: string }>('POST', `${tenantPath(slug)}/auth/code`, { phone: p.e164, purpose, pow });
      // O desafio anti-robô vale para a rede de quem o pediu. Se a rede mudou (Wi-Fi → dados), tenta 1 vez com um novo.
      const r = await ask(await pool.take()).catch(async (e: unknown) => {
        if (e instanceof ApiError && e.code === 'pow_failed') return ask(await fetchPowToken());
        throw e;
      });
      setDevCode(r.devCode ?? null);
      setWait(r.resendInS);
      setStage('code');
      setCode('');
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não deu certo. Tente de novo.');
      if (e instanceof ApiError && e.retryAfter && e.code === 'rate_limited') setWait(Math.min(e.retryAfter, 3600));
    } finally { setBusy(false); }
  }

  async function verify(value = code) {
    if (!/^\d{6}$/.test(value)) { setError('O código tem 6 números.'); return; }
    setError(null); setBusy(true);
    try {
      const p = normalizePhone(phone);
      const r = await api<VerifyResult>('POST', `${tenantPath(slug)}/auth/verify`, { phone: p.ok ? p.e164 : phone, purpose, code: value });
      onDone(r);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Não deu certo. Tente de novo.');
      setCode('');
      codeRef.current?.focus();
    } finally { setBusy(false); }
  }

  if (stage === 'phone') {
    return (
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {intro}
        <Field id="phone" label="Seu celular com DDD" hint="Vamos mandar um código de 6 números pelo WhatsApp." error={error}>
          <input id="phone" className={inputCls} inputMode="tel" autoComplete="tel-national" placeholder="(11) 98765-4321"
            value={phone} onChange={(e) => setPhone(formatTyping(e.target.value))} aria-invalid={Boolean(error)}
            aria-describedby={error ? 'phone-err' : 'phone-hint'} autoFocus />
        </Field>
        <Button type="submit" busy={busy} block disabled={wait > 0}>
          {wait > 0 ? `Aguarde ${wait}s` : 'Receber código no WhatsApp'}
        </Button>
      </form>
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
      <p className="text-[1.05rem]">Mandamos um código para <strong className="whitespace-nowrap">{phone}</strong> no WhatsApp.</p>
      {devCode && (
        <Notice tone="test">
          <span className="block font-semibold">Modo de teste: nenhuma mensagem foi enviada.</span>
          Seu código é <strong data-testid="dev-code" className="tracking-widest">{devCode}</strong>.{' '}
          <button type="button" className="underline font-semibold" onClick={() => { setCode(devCode); void verify(devCode); }}>Usar este código</button>
        </Notice>
      )}
      <Field id="code" label="Código" error={error}>
        <input id="code" ref={codeRef} className={cx(inputCls, 'text-center text-2xl tracking-[0.5em] font-bold')} inputMode="numeric"
          autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} aria-invalid={Boolean(error)}
          aria-describedby={error ? 'code-err' : undefined}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(v);
            if (v.length === 6) void verify(v);
          }} />
      </Field>
      <Button type="submit" busy={busy} block>Entrar</Button>
      <div className="flex justify-between text-[0.95rem]">
        <button type="button" className="underline text-muted" onClick={() => { setStage('phone'); setError(null); }}>Trocar número</button>
        <button type="button" className="underline text-muted disabled:no-underline" disabled={wait > 0 || busy} onClick={() => void send()}>
          {wait > 0 ? `Reenviar em ${wait}s` : 'Reenviar código'}
        </button>
      </div>
    </form>
  );
}

export function Confirm({ open, onOpenChange, title, body, action, tone = 'danger', onConfirm, busy }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; body: ReactNode; action: string; tone?: 'danger' | 'primary';
  onConfirm: () => void; busy?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/45 animate-overlay" />
        <Dialog.Content className="fixed inset-x-3 bottom-3 sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-[420px] rounded-ui bg-surface text-ink p-6 flex flex-col gap-4 shadow-2xl animate-sheet"
          style={{ fontFamily: 'var(--font)' }}>
          <Dialog.Title className="text-xl font-bold">{title}</Dialog.Title>
          <Dialog.Description asChild><div className="text-muted">{body}</div></Dialog.Description>
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
            <Dialog.Close asChild><Button variant="soft">Voltar</Button></Dialog.Close>
            <Button variant={tone} busy={busy} onClick={onConfirm}>{action}</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Carrega a vitrine da empresa pela URL. */
export function useTenant(slug: string | undefined) {
  const [tenant, setTenant] = useState<TenantPublicDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!slug) return;
    let alive = true;
    api<TenantPublicDto>('GET', `${tenantPath(slug)}/`)
      .then((t) => { if (alive) { setTenant(t); document.title = `${t.name} · Agendar`; } })
      .catch((e) => { if (alive) setError(e instanceof ApiError && e.status === 404 ? 'Não encontramos esta empresa. Confira o link.' : (e as Error).message); });
    return () => { alive = false; };
  }, [slug]);
  return { tenant, error, setTenant };
}

export function FullPageMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <Shell tenant={null}>
      <div className="pt-24 flex flex-col gap-3">
        <h1 className="text-2xl font-extrabold">{title}</h1>
        {children && <div className="text-muted">{children}</div>}
      </div>
    </Shell>
  );
}
