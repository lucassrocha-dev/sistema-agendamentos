// Cliente da API. O mesmo código serve ao navegador e ao app (Capacitor): VITE_API_BASE aponta a API quando
// o app não roda na mesma origem. Toda requisição leva o cabeçalho anti-CSRF que a API exige.
const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

export class ApiError extends Error {
  status: number; code: string; details: unknown; retryAfter: number | undefined;
  constructor(status: number, code: string, message: string, details?: unknown, retryAfter?: number) {
    super(message);
    this.status = status; this.code = code; this.details = details; this.retryAfter = retryAfter;
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, raw?: { data: Blob; type: string }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'same-origin',
      headers: {
        'x-agenda-request': '1',
        ...(raw ? { 'content-type': raw.type } : body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'Sem conexão. Confira a internet e tente de novo.');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({})) as { error?: string; message?: string; details?: unknown };
  if (!res.ok) {
    throw new ApiError(res.status, data.error ?? 'error', data.message ?? 'Algo deu errado. Tente de novo.', data.details,
      Number(res.headers.get('retry-after')) || undefined);
  }
  return data as T;
}

export const tenantPath = (slug: string) => `/api/v1/t/${encodeURIComponent(slug)}`;
