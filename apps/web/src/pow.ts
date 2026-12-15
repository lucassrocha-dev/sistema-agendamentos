// Anti-robô invisível: o navegador resolve um desafio de SHA-256 antes de pedir o código.
// Começa a resolver assim que a tela do telefone abre, então a pessoa nunca espera por ele.
import { api } from './api.ts';

export function leadingZeroBits(b: Uint8Array): number {
  let bits = 0;
  for (const byte of b) {
    if (byte === 0) { bits += 8; continue; }
    return bits + Math.clz32(byte) - 24;
  }
  return bits;
}

export async function solvePow(challenge: string, difficulty: number): Promise<string> {
  const enc = new TextEncoder();
  for (let base = 0; base < 50_000_000; base += 256) {
    const batch = await Promise.all(Array.from({ length: 256 }, (_, i) =>
      crypto.subtle.digest('SHA-256', enc.encode(`${challenge}:${base + i}`))));
    for (let i = 0; i < batch.length; i++) {
      if (leadingZeroBits(new Uint8Array(batch[i]!)) >= difficulty) return String(base + i);
    }
  }
  throw new Error('desafio não resolvido');
}

export interface PowToken { challenge: string; nonce: string; expiresAt: number }

export async function fetchPowToken(): Promise<PowToken> {
  const c = await api<{ challenge: string; difficulty: number; expiresAt: number }>('POST', '/api/v1/pow');
  return { challenge: c.challenge, nonce: await solvePow(c.challenge, c.difficulty), expiresAt: c.expiresAt };
}

/** Mantém um desafio já resolvido de reserva (cada um vale uma vez). */
export function createPowPool() {
  let next: Promise<PowToken> | null = null;
  const refill = () => { next = fetchPowToken(); next.catch(() => { next = null; }); };
  return {
    warm: () => { if (!next) refill(); },
    async take(): Promise<{ challenge: string; nonce: string }> {
      let t = await (next ?? fetchPowToken()).catch(() => fetchPowToken());
      if (t.expiresAt - Date.now() < 15_000) t = await fetchPowToken();
      refill();
      return { challenge: t.challenge, nonce: t.nonce };
    },
  };
}
