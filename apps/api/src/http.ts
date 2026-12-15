// Erros HTTP com mensagem segura para o usuário e utilidades de cookie.

export class HttpError extends Error {
  statusCode: number;
  code: string;
  expose = true;
  retryAfter?: number;
  details?: unknown;
  constructor(statusCode: number, code: string, message: string, extra: { retryAfter?: number; details?: unknown } = {}) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    if (extra.retryAfter !== undefined) this.retryAfter = extra.retryAfter;
    if (extra.details !== undefined) this.details = extra.details;
  }
}

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Cabeçalho que só JavaScript da mesma origem consegue enviar (formulário de outro site não envia). */
export const CSRF_HEADER = 'x-agenda-request';

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export interface CookieOpts { secure: boolean; maxAgeS?: number }
export function serializeCookie(name: string, value: string, o: CookieOpts): string {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (o.secure) parts.push('Secure');
  if (o.maxAgeS !== undefined) parts.push(`Max-Age=${o.maxAgeS}`);
  return parts.join('; ');
}

/**
 * Um cookie por empresa e por tipo de conta: a mesma pessoa pode usar duas empresas no mesmo
 * navegador, e a sessão do cliente nunca se mistura com a da equipe.
 * Com HTTPS usa o prefixo __Host- (exige Secure, Path=/ e proíbe Domain).
 */
export const cookieName = (secure: boolean, kind: 'customer' | 'staff', slug: string): string =>
  `${secure ? '__Host-' : ''}ag_${kind === 'customer' ? 'c' : 's'}_${slug}`;

/**
 * Erro interno para o log SEM dados: erros do banco (Drizzle/pg) trazem a consulta e os PARÂMETROS na mensagem
 * (telefone cifrado, hashes, tokens...). Fica só o tipo, o código SQLSTATE e as linhas de pilha.
 */
export function safeErrorForLog(err: unknown): { type: string; code?: string; stack?: string } {
  const e = err as { name?: string; code?: unknown; cause?: { code?: unknown }; stack?: string };
  const code = typeof e?.cause?.code === 'string' ? e.cause.code : typeof e?.code === 'string' ? e.code : undefined;
  const stack = typeof e?.stack === 'string' ? e.stack.split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 12).join('\n') : undefined;
  return { type: e?.name ?? 'Error', ...(code ? { code } : {}), ...(stack ? { stack } : {}) };
}
