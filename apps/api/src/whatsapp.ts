// Provedor do código de acesso por WhatsApp.
//  - SimulatedWhatsApp: desenvolvimento e testes. NÃO envia nada a ninguém; guarda o código em memória
//    e a API o devolve na resposta (só fora de produção — config.ts recusa "simulated" em produção).
//  - MetaCloudWhatsApp: WhatsApp Business Platform (Cloud API) com template de AUTENTICAÇÃO aprovado.
//    Só é usado com WHATSAPP_PROVIDER=meta e credenciais reais — e só com autorização do dono do sistema.
import type { Config } from './config.ts';

export interface WhatsAppProvider {
  readonly name: 'simulated' | 'meta';
  /** Envia o código. Lança erro se o provedor recusar (o chamador trata e não revela detalhes). */
  sendAuthCode(toE164: string, code: string): Promise<void>;
}

export class SimulatedWhatsApp implements WhatsAppProvider {
  readonly name = 'simulated' as const;
  readonly outbox: { to: string; code: string; at: number }[] = [];
  failNext = false; // para testes de falha de envio
  async sendAuthCode(toE164: string, code: string): Promise<void> {
    if (this.failNext) { this.failNext = false; throw new Error('falha simulada'); }
    this.outbox.push({ to: toE164, code, at: Date.now() });
    if (this.outbox.length > 100) this.outbox.shift();
  }
  lastCodeFor(toE164: string): string | undefined {
    return this.outbox.filter((m) => m.to === toE164).at(-1)?.code;
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: 'error' }) =>
  Promise<{ ok: boolean; status: number }>;

export class MetaCloudWhatsApp implements WhatsAppProvider {
  readonly name = 'meta' as const;
  private readonly cfg: Config['whatsapp'];
  private readonly fetchImpl: FetchLike;
  constructor(cfg: Config['whatsapp'], fetchImpl: FetchLike = fetch as unknown as FetchLike) {
    this.cfg = cfg;
    this.fetchImpl = fetchImpl;
  }
  /** Endereço fixo do provedor (nada vindo do usuário entra na URL → sem SSRF). */
  endpoint(): string {
    if (!/^v\d{1,3}\.\d$/.test(this.cfg.apiVersion) || !/^\d{5,20}$/.test(this.cfg.phoneNumberId)) throw new Error('configuração inválida');
    return `https://graph.facebook.com/${this.cfg.apiVersion}/${this.cfg.phoneNumberId}/messages`;
  }
  body(toE164: string, code: string): string {
    if (!/^\+\d{8,15}$/.test(toE164) || !/^\d{6}$/.test(code)) throw new Error('parâmetros inválidos');
    // Template de autenticação: o código vai no corpo e no botão "copiar código".
    return JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: toE164.slice(1),
      type: 'template',
      template: {
        name: this.cfg.templateName,
        language: { code: this.cfg.templateLang },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ],
      },
    });
  }
  async sendAuthCode(toE164: string, code: string): Promise<void> {
    const res = await this.fetchImpl(this.endpoint(), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.cfg.accessToken}`, 'content-type': 'application/json' },
      body: this.body(toE164, code),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    if (!res.ok) throw new Error(`WhatsApp Cloud API respondeu ${res.status}`);
  }
}

export function createProvider(cfg: Config): WhatsAppProvider {
  return cfg.whatsapp.provider === 'meta' ? new MetaCloudWhatsApp(cfg.whatsapp) : new SimulatedWhatsApp();
}
