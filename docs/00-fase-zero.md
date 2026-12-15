# Fase Zero: reconhecimento, arquitetura e modelo de ameaças

Projeto novo (sem código legado). Esta fase registra **o que foi construído, por onde os dados passam e o que pode dar errado**, antes do relatório de fases (`docs/02-relatorio-de-fases.md`).

## 1. Arquitetura

| Camada | Tecnologia | Onde |
|---|---|---|
| Interface (navegador e futuro app) | React 19 + Vite 8, PWA, Tailwind 4, Radix | `apps/web` |
| API | Node.js 26 + Fastify 5, TypeScript | `apps/api` |
| Regras comuns (telefone, fuso, tipos, contraste de cores) | TypeScript puro | `packages/shared` |
| Banco | PostgreSQL 17.12 em `E:\PostgreSQL` (só 127.0.0.1) | serviço `postgresql-17` |
| Acesso ao banco | Drizzle ORM (SQL parametrizado) + migrations SQL versionadas | `apps/api/migrations` |
| Código de acesso | Provedor de WhatsApp: **simulado** (dev/testes) ou Meta Cloud API (desligado) | `apps/api/src/whatsapp.ts` |

Decisões principais:

- **Uma única aplicação web** serve navegador e, depois, o app (Capacitor empacota o mesmo `apps/web/dist`). A API serve o build da web na mesma origem, sem CORS.
- **Multiempresa por linha** (`tenant_id` em todas as tabelas) com **Row Level Security** no PostgreSQL. A API conecta com um usuário sem privilégio de ignorar RLS (`agenda_app`, `NOBYPASSRLS`). Cada transação define `app.tenant_id`; sem isso, nenhuma linha aparece.
- **Conflito de horário impedido no banco**: `EXCLUDE USING gist (professional_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE status='booked'`.
- **Sem senha**: cliente entra com código de 6 dígitos pelo WhatsApp; equipe usa o mesmo código **e** um aplicativo autenticador (TOTP).

### Diagrama de componentes

```mermaid
flowchart LR
  subgraph Cliente["Celular / navegador"]
    W[Web app React PWA]
  end
  subgraph Servidor["Computador do Lucas (local)"]
    A[API Fastify\nheaders, CSRF, rate limit,\nsessões, auditoria]
    S[(PostgreSQL 17\nE:\\PostgreSQL\\data\nRLS + EXCLUDE)]
    B[[Backups cifrados\nAES-256-GCM]]
    F[[Âncora da auditoria]]
  end
  M[(WhatsApp Cloud API\nMeta — DESLIGADO)]
  W -- HTTPS em produção / HTTP local\ncookie HttpOnly + cabeçalho anti-CSRF --> A
  A -- usuário agenda_app, sem BYPASSRLS --> S
  A -. só com autorização do Lucas .-> M
  A --> F
  S -- pg_dump --> B
```

## 2. Fluxo de dados

```mermaid
sequenceDiagram
  participant C as Cliente
  participant W as Web
  participant A as API
  participant D as Banco
  participant Z as WhatsApp (simulado)
  C->>W: escolhe serviço, profissional e horário
  W->>A: GET /availability (público, limitado)
  A->>D: horários de trabalho, folgas, agendamentos (RLS da empresa)
  W->>A: POST /pow → desafio assinado
  W->>W: resolve prova de trabalho (SHA-256)
  W->>A: POST /auth/code {telefone, prova}
  A->>D: limites por número, IP, empresa e global; grava HMAC do código
  A->>Z: envia código (simulado: devolve na tela)
  C->>W: digita código
  W->>A: POST /auth/verify → cookie de sessão HttpOnly
  W->>A: POST /appointments
  A->>D: INSERT (EXCLUDE impede horário duplo) + auditoria encadeada
```

Dados pessoais e onde ficam:

| Dado | Onde | Proteção |
|---|---|---|
| Telefone do cliente/equipe | `customers.phone_enc`, `staff.phone_enc` | AES-256-GCM com AAD por empresa; busca por **índice cego** HMAC (`phone_hash`) |
| Nome do cliente | `customers.name` | RLS; apagado em "Apagar minha conta" |
| Código de acesso | `otp_challenges.code_hash` | só HMAC com pimenta; 5 min; 5 tentativas; uso único |
| Segredo TOTP da equipe | `staff.totp_secret_enc` | AES-256-GCM, AAD por pessoa |
| Códigos de recuperação | `staff_recovery_codes.code_hash` | SHA-256, uso único |
| Sessões | `sessions.token_hash` | só SHA-256 do token; cookie HttpOnly, SameSite=Strict |
| IP | `rate_events.key_hash` | só HMAC; apagado pela limpeza periódica |
| Auditoria | `audit_log` | sem telefone em claro; cadeia HMAC + âncora externa |

## 3. Inventário de endpoints

Prefixo das rotas por empresa: `/api/v1/t/:slug`. Toda requisição que altera algo exige o cabeçalho `x-agenda-request: 1` e uma origem permitida.

| Método e rota | Quem | Limite específico |
|---|---|---|
| `GET /health/live`, `/health/ready` | público | global |
| `GET /metrics` | token Bearer (senão 404) | global |
| `POST /api/v1/pow` | público | 30/min por IP |
| `GET /` (vitrine), `GET /availability`, `GET /logo` | público | 120/min (disponibilidade) |
| `POST /auth/code` | público + prova de trabalho | 5/min por IP + limites de negócio |
| `POST /auth/verify` | público | 10/min por IP; 5 tentativas por código |
| `POST /auth/totp`, `/auth/totp/enroll/start`, `/enroll/confirm` | equipe com sessão pré-MFA | 10/min; bloqueio após 5 erros em 15 min |
| `POST /auth/logout` | sessão | global |
| `GET/PUT/DELETE /me`, `GET /me/export` | cliente | global |
| `POST /appointments`, `/appointments/:id/cancel`, `/reschedule` | cliente | global + máx. de horários futuros |
| `GET /admin/me`, `/agenda`, `/today`, `/time-off`; `POST /admin/appointments/:id/status` | equipe (MFA) | global |
| `GET /admin/catalog`, `POST/PUT /services`, `/professionals`, `PUT /professionals/:id/hours`, `POST/DELETE /time-off`, `GET/PUT /settings`, `PUT/DELETE /logo`, `GET/POST /staff`, `POST /staff/:id/disable`, `/reset-mfa`, `GET /audit` | dono (MFA) | global; logo até 256 KB |

## 4. Inventário de dependências (versões fixas, sem `^`)

| Pacote | Versão | Uso | Execução |
|---|---|---|---|
| fastify | 5.12.9 | servidor HTTP | produção |
| @fastify/rate-limit | 11.3.0 | limites por IP | produção |
| @fastify/static | 11.0.0 | servir a web | produção |
| drizzle-orm | 0.45.4 | SQL parametrizado | produção |
| pg | 8.23.1 | driver PostgreSQL | produção |
| otpauth | 9.6.0 | TOTP | produção |
| qrcode | 1.5.4 | QR do autenticador | produção |
| react / react-dom | 19.3.1 | interface | produção (navegador) |
| react-router | 8.5.4 | rotas | produção (navegador) |
| @radix-ui/react-dialog, radio-group, switch, tabs | 1.3.4 / 1.5.4 / 1.4.4 / 1.2.4 | componentes acessíveis | produção (navegador) |
| @fontsource-variable/* | 5.3.x | fontes locais (sem CDN) | produção (navegador) |
| typescript, vite, tailwindcss, vite-plugin-pwa, vitest, playwright, jsdom | ver `package.json` | build e testes | só desenvolvimento |

Integrações externas: **somente** a WhatsApp Cloud API (endpoint fixo `graph.facebook.com`, sem redirecionamento) e **desligada**; em desenvolvimento e testes o provedor é o simulado. Nenhuma CDN, analytics ou fonte externa.

## 5. Modelo de ameaças (STRIDE resumido)

| # | Ameaça | Vetor | Controles implementados | Teste |
|---|---|---|---|---|
| T1 | **Fraude de envio em massa** (WhatsApp pumping) gera custo | robôs pedindo códigos para muitos números | prova de trabalho de uso único; 5/min por IP na rota; por número 5/h e 10/dia; por IP 10/h e 30/dia; cota diária por empresa; teto global diário; só números do Brasil por padrão; espera de 60 s para reenviar; nada é enviado para equipe inexistente | `auth.test.ts` |
| T2 | Adivinhar o código | força bruta | 10⁶ combinações, 5 tentativas, 5 min, uso único, código anterior invalidado ao pedir outro | `auth.test.ts` |
| T3 | **Uma empresa ver dados de outra** | trocar o slug, IDs de outra empresa, cookie de outra empresa | RLS no banco (falha fechada), FKs compostas `(tenant_id, id)`, cookie por empresa, sessão amarrada à empresa | `isolation.test.ts`, e2e |
| T4 | Horário duplicado | dois pedidos simultâneos | constraint `EXCLUDE` + trava por cliente | `booking.test.ts` |
| T5 | Funcionário vira dono / cliente acessa painel | chamar rotas de dono | RBAC no servidor; MFA obrigatória; pré-MFA não acessa nada | `admin.test.ts` |
| T6 | Roubo de sessão / CSRF | site malicioso, XSS | cookie HttpOnly + SameSite=Strict + `__Host-` em HTTPS; cabeçalho obrigatório + Origin + Sec-Fetch-Site; CSP sem script externo | `auth.test.ts`, `ops.test.ts` |
| T7 | Upload malicioso | SVG com script, arquivo disfarçado | só PNG/JPEG/WebP conferidos pelos bytes; 256 KB; servido com `nosniff` | `admin.test.ts` |
| T8 | Apagar rastros | alterar/excluir auditoria | app só faz INSERT/SELECT; cadeia HMAC; âncora externa | `admin.test.ts`, `isolation.test.ts` |
| T9 | Vazamento por backup | arquivo de backup copiado | AES-256-GCM com chave separada; restauração testada em banco à parte | `ops.test.ts` |
| T10 | Vazamento de segredos | commit acidental | `.env*` e `.secrets/` ignorados; senhas aleatórias; ACL na pasta | `git ls-files` |
| T11 | Negação de serviço | muitas requisições | limite global 300/min por IP; JSON até 64 KB; timeouts no banco | `ops.test.ts` |
| T12 | Envio real sem querer | configuração errada | produção recusa o provedor simulado; provedor real exige variáveis explícitas | `unit.test.ts` |

## 6. Matriz de riscos (antes dos controles → residual)

Probabilidade e impacto de 1 (baixo) a 5 (alto). Prioridade = P × I residual.

| Risco | P | I | Residual (P×I) | Prioridade |
|---|---|---|---|---|
| T1 Pumping de WhatsApp | 4 | 4 | 2×3 = 6 | Alta (custo real ao ligar o provedor) |
| T3 Vazamento entre empresas | 3 | 5 | 1×5 = 5 | Alta |
| T6 Sessão / CSRF | 3 | 4 | 1×4 = 4 | Média |
| T4 Horário duplicado | 4 | 3 | 1×3 = 3 | Média |
| T2 Força bruta do código | 3 | 4 | 1×4 = 4 | Média |
| T9 Backup vazado | 2 | 5 | 1×5 = 5 | Média (depende de onde o backup fica) |
| HTTPS ausente em produção | 3 | 5 | ainda não implantado → 3×5 = 15 | **Bloqueia produção** |
| Provedor real de WhatsApp não testado de ponta a ponta | 3 | 3 | 3×3 = 9 | Antes de ligar |

## 7. Relatório inicial de vulnerabilidades

Projeto novo: não havia código anterior. As falhas encontradas **durante** a construção, e as da revisão adversarial, estão no relatório de fases, com o teste que reproduz cada uma.
