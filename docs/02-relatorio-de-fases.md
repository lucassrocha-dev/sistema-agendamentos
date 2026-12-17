# Relatório de fases e de segurança — Sistema de Agendamentos v1

Data: 17/12/2026. Escopo: o código deste repositório (API, interface web/PWA, banco PostgreSQL).
Ambiente dos testes: Windows 11, PostgreSQL 17 local (só 127.0.0.1), Node 26, provedor de WhatsApp **simulado**.

> Este relatório **não declara o sistema 100% seguro**. Segurança absoluta não pode ser comprovada.
> Abaixo está exatamente o que foi testado, como, e o que ficou de fora.

## 1. Situação geral

- A v1 roda localmente:
  - agendamento pelo cliente (serviço → profissional → horário → código → confirmado);
  - remarcar e cancelar;
  - página de apresentação da empresa como primeira tela (banner trocável, quem somos, serviços, equipe, endereço com mapa);
  - painel da empresa (serviços, preços, profissionais, expediente, folgas, aparência, equipe, auditoria),
    incluindo marcar e cancelar horários manualmente;
  - animações em todo o site e efeito "bolha" em todos os toques, desligados para quem ativa "reduzir movimento";
  - login sem senha por código (provedor simulado) e autenticador (TOTP) para dono e funcionários.
- Todos os testes automatizados passam:
  - 149 testes no total: 8 do pacote compartilhado, 126 da API, 9 da interface e 6 de ponta a ponta;
  - os testes de ponta a ponta rodam em tela de celular e de computador.
- A revisão adversarial teve 2 rodadas:
  - nenhuma falha crítica (S0) ou muito alta (S1) foi encontrada;
  - a única falha alta (S2) foi corrigida, com risco residual documentado.
- **Parecer: não está pronto para produção.** Faltam HTTPS, o envio real pelo WhatsApp (precisa da conta comercial na Meta e de um modelo de mensagem aprovado) e dois riscos S3 aceitos ou parciais (seção 5). Detalhes na seção 10.

## 2. Como cada conclusão foi verificada

| Evidência | Onde está |
|---|---|
| Saída completa dos testes | `docs/evidencias/testes-*.txt` |
| Checagem de tipos | `docs/evidencias/typecheck.txt` (saída 0) |
| Análise de dependências | `docs/evidencias/npm-audit.txt`: 0 vulnerabilidades, produção e desenvolvimento |
| Lista de componentes (SBOM CycloneDX) | `docs/evidencias/sbom-producao.cdx.json`: 134 componentes de produção |
| Arquitetura, fluxo de dados, inventários, ameaças T1–T12, matriz de riscos | [01-arquitetura-e-ameacas.md](01-arquitetura-e-ameacas.md) |
| Testes que reproduzem cada falha da revisão | `apps/api/test/review.test.ts` (25 testes) e `apps/web/src/ui.test.tsx` (.ics) |
| Banco local isolado da rede | `listen_addresses = '127.0.0.1'` e `pg_hba.conf` só com loopback e SCRAM (conferido pela porta 5432 escutando só em 127.0.0.1) |

## 3. Estado de cada fase

Legenda:
- **VERDE**: aprovado com evidência.
- **AMARELO**: pendência de baixo impacto ou risco aceito.
- **VERMELHO**: falha ou requisito não atendido.
- **CINZA**: não testado ou sem evidência suficiente.

| # | Fase | Estado | Evidência / motivo |
|---|---|---|---|
| 0 | Fase Zero (diagnóstico, arquitetura, ameaças, riscos) | VERDE | [01-arquitetura-e-ameacas.md](01-arquitetura-e-ameacas.md); cada ameaça aponta o teste que a cobre |
| 1 | HTTPS e transporte | **AMARELO** | Cabeçalhos testados em toda resposta (CSP com frame-ancestors, nosniff, X-Frame-Options, Referrer-Policy, COOP/CORP) — `ops.test.ts`. HSTS só é enviado com HTTPS ligado e **não tem teste** (CINZA dentro da fase). A configuração de produção recusa origem sem https (`unit.test.ts`). **HTTPS não foi configurado** (só localhost); depende do servidor de produção. |
| 2 | Autenticação (sem senha) e MFA | VERDE | Sem senhas por decisão do projeto. Código de 6 dígitos, 5 min, 5 tentativas, uso único, só hash (`auth.test.ts`). TOTP obrigatório para a equipe, com anti-replay e códigos de recuperação de uso único. Corrida no bloqueio do TOTP corrigida (R6). |
| 3 | Rate limit e anti-abuso | **AMARELO** | Limites por número, IP (IPv6 por /64 e por /48), empresa e global. Anti-robô ligado à rede de quem pediu e com dificuldade que sobe para quem pede muito. Limite de cancelamentos. Só Brasil por padrão (`auth.test.ts`, R1–R4, R2b, R13, R15–R18). Risco aceito S3: bloqueio direcionado (seção 5). |
| 4 | Validação e sanitização | VERDE | Esquemas estritos (`additionalProperties:false`), padrões que recusam HTML, quebras de linha e caracteres invisíveis ou de direção (R7), upload de logo por conteúdo real (`admin.test.ts`, `unit.test.ts`). |
| 5 | SQL e banco | VERDE | Só consultas parametrizadas (Drizzle `sql`). RLS por empresa testado direto no banco, com falha fechada. Constraint de exclusão contra horário duplo, testada sem passar pela API. Usuário da aplicação sem BYPASSRLS e com permissões por coluna (`isolation.test.ts`, `booking.test.ts`). |
| 6 | Migrations e rollback | VERDE | Migrations versionadas com checksum; rollback protegido que exige confirmação se houver dados; reaplicação (`ops.test.ts`). |
| 7 | Controle de acesso e sessões | VERDE | RBAC dono/funcionário, IDOR → 404, isolamento entre empresas pela API e pelo banco. Sessões com expiração por inatividade e absoluta, revogação, anti-fixation. Corrida entre dois donos corrigida (R10). |
| 8 | Secrets | **AMARELO** | Chaves fora do git (`.secrets/`, `.env` ignorados; varredura sem segredos versionados). Rotação de chave de cifra testada. Falta cofre de segredos de produção (depende da hospedagem). |
| 9 | CORS e APIs | VERDE | Sem CORS para outras origens; CSRF por cabeçalho próprio + Origin + Sec-Fetch-Site (`auth.test.ts`). Erros genéricos sem stack (`ops.test.ts`). |
| 10 | Logs e auditoria | VERDE | Trilha de auditoria encadeada por HMAC, adulteração detectada (`admin.test.ts`). Telefone sempre mascarado. Logs de erro sem parâmetros SQL em todos os pontos (R9 e rodada 2). Pedidos negados em massa: no máximo 1 registro por IP a cada 10 min (R19). Pendência S4: verificar a cadeia lê tudo. |
| 11 | Backups | VERDE (local) | Backup cifrado; restauração num banco separado com as mesmas contagens; adulteração e chave errada recusadas; retenção (`ops.test.ts`). Ainda não há agenda automática nem cópia fora da máquina. |
| 12 | Criptografia | VERDE | AES-256-GCM com AAD, HMAC, TOTP (biblioteca `otpauth`); nada de algoritmo próprio (`unit.test.ts`). Telefone cifrado no banco (`booking.test.ts`). |
| 13 | Dependências e SBOM | VERDE | `npm audit`: 0 vulnerabilidades. Versões fixas. Uma correção de `glob` na cadeia do service worker (override, com build e e2e de novo). SBOM gerado. |
| 14 | PMP | **CINZA** | Item da lista de fases ainda sem definição. Não foi avaliado (seção 8). |
| 15 | Monitoramento | **AMARELO** | `/health/live`, `/health/ready` (consulta o banco) e métricas protegidas por token (`ops.test.ts`). Falta alerta externo e painel; depende da hospedagem. |
| 16 | Recuperação de desastres | **AMARELO** | Restauração testada localmente (`ops.test.ts`); guia de restauração em [03-como-abrir-e-testar.md](03-como-abrir-e-testar.md). Faltam RTO/RPO combinados e ensaio completo num servidor novo. |

### Camadas adicionais aplicáveis

| Camada | Estado | Nota |
|---|---|---|
| OWASP Top 10 / API Top 10 / ASVS (itens aplicáveis) | AMARELO | Cobertos pelos testes acima. Não houve verificação formal item a item do ASVS. |
| CWE Top 25 (injeção, XSS, CSRF, IDOR, upload, race) | VERDE | Testes nas fases 4, 5, 7 e 9, e as corridas R3, R6, R10 e corrida de agendamento. |
| Concorrência e race conditions | VERDE | 8 clientes no mesmo horário → 1 consegue; OTP, TOTP e donos em paralelo. |
| Uploads | VERDE | Só PNG/JPEG/WebP reais, tamanho máximo; SVG recusado. Pendência S5: dimensões em pixels. |
| SSRF | VERDE | O único acesso externo é o provedor WhatsApp, com host fixo (`unit.test.ts`). |
| Cache / service worker | VERDE | `index.html` guardado offline com a CSP certa (R9). Arquivos com hash ficam em cache imutável. |
| Cookies | VERDE | HttpOnly, SameSite, separados por empresa. Em produção também `Secure`. |
| LGPD | VERDE | Consentimento antes de agendar, exportar dados, apagar conta (`booking.test.ts`). Telefone cifrado. |
| Negação de serviço | AMARELO | Limites, teto global com espera curta (R13), corpo máximo, anti-robô adaptativo (R16). Risco aceito S3 na seção 5. |
| MASVS (app móvel) | CINZA | O app (Capacitor) ainda não foi gerado. |
| Containers, IaC, DNS, deploy, hardening do SO | CINZA | Não se aplicam ainda: não há servidor de produção. |
| Teste de carga | CINZA | Não executado. Só concorrência pontual nos testes. |

## 4. Revisão adversarial e ciclo de contradição

**Como foi feita:**
- um revisor independente, só com leitura, recebeu o código completo numa versão fixa e procurou falhas;
- ciclo de contradição: cada achado foi confirmado ou refutado lendo o código e escrevendo um teste que tenta reproduzi-lo;
- na 2ª rodada, o revisor recebeu as correções e tentou quebrá-las.

**Limite:** foi um único revisor. Uma revisão com mais pessoas e um pentest externo continuam recomendados.

### Rodada 1: 13 achados

| Achado | Sev. | Resultado | Teste que reproduziu |
|---|---|---|---|
| Limite por IP driblado trocando IPv6 dentro do mesmo /64 | S2 | Confirmado e corrigido (agrupamento /64) | R1 |
| Espera de 60 s gastava a cota do número (bloqueio de 1 h) | S3 | Confirmado e corrigido | R2 |
| Descobrir quem é da equipe pelo tempo de resposta e pelo erro 502 | S3 | Confirmado e corrigido (envio em 2º plano) | R5 |
| Bloqueio do TOTP furado com tentativas simultâneas | S3 | Confirmado e corrigido (trava) | R6 (9 de 20 eram avaliadas) |
| Teto global podia estourar em paralelo | S4 | Não reproduziu com 15 pedidos; trava adicionada como reforço | R3 |
| Falha do provedor devolvia a cota da empresa | S4 | Confirmado e corrigido | R4 |
| Erro do banco gravava parâmetros SQL no log | S4 | Confirmado (**pior** que o relatado: os dados estavam no texto da mensagem) e corrigido | R9 |
| `\r` em nomes injetava linhas no arquivo .ics | S4 | Confirmado e corrigido (API recusa; .ics escapa) | R7 + teste web |
| `/index.html` servido com CSP errada para o app offline | S4 | Confirmado e corrigido | R9 |
| Caracteres invisíveis/de direção nos nomes | S5 | Confirmado e corrigido | R7 |
| Marcar "atendido/faltou" antes do horário | S5 | Confirmado e corrigido | R8 |
| URIError no 404 com URL mal codificada | S5 | **Refutado** (o Fastify recusa antes; teste mostra que não é 500) | R9 |
| Empresa sem dono | S5 | Refutado em sequência; **contestado** na rodada 2 (ver abaixo) | R10 |

### Rodada 2: o revisor tentou quebrar as correções

| Achado | Sev. | Resultado | Teste |
|---|---|---|---|
| Espera de 60 s ainda gastava cota com 5 pedidos **simultâneos** | S3 | Confirmado e corrigido (conferida sob a trava do número) | R2b |
| A nova trava global podia prender todas as conexões do banco | S3 | Confirmado e corrigido (espera máx. 1,5 s → 503; o resto do sistema responde) | R13 |
| Dois donos desativando um ao outro ao mesmo tempo → empresa sem dono | S4 | Confirmado e corrigido (trava de todos os donos) | R10 |
| Falha do envio em 2º plano era silenciosa | S4 | Confirmado e corrigido (log sem dados pessoais e evento de auditoria) | R11 |
| Mais 2 pontos de log com parâmetros SQL (auditoria, limpeza) | S4 | Confirmado e corrigido | revisão de código |
| Envio em 2º plano não era aguardado ao desligar o servidor | S4 | Corrigido depois da rodada 2 (espera até 10 s no `close`) | R14 |
| Desafio anti-robô resolvido numa máquina servia para outra | S3 | Corrigido: o desafio vale só para o bloco de IP que o pediu; a interface tenta 1 vez de novo se a rede mudar | R15 |
| Dificuldade fixa do anti-robô | S3 | Corrigido: +2 a partir de 3 pedidos/h do mesmo bloco, +4 a partir de 6 | R16 |
| Quem tem um /48 IPv6 tinha 65 mil blocos /64 | S3 | Corrigido: limite agregado de 30 pedidos/h por /48 | R17 |
| Reservar e cancelar sem parar para segurar horários | S3 | Corrigido: depois de 6 cancelamentos/remarcações em 24 h, não marca de novo (cancelar continua livre) | R18 |
| Pedidos negados em massa inchavam a auditoria | S3 | Corrigido: 1 registro por IP a cada 10 min | R19 |
| IPv4 mapeado em hexadecimal caía numa chave comum | S5 | Confirmado e corrigido | R12 |
| Mais caracteres invisíveis (U+2028/2029, U+061C, tags…) | S5 | Confirmado e corrigido | R7 |

Depois de cada rodada, a suíte inteira, o typecheck, o build e o e2e rodaram de novo, sem regressão. Os testes da revisão também rodaram 2 vezes seguidas, para checar instabilidade.

## 5. Vulnerabilidades e recomendações pendentes

As recomendações abaixo vêm da revisão e da análise do código. Não houve pesquisa de relatos externos sobre sistemas parecidos.

| Sev. | Recomendação | Por que importa | Decisão |
|---|---|---|---|
| S3 | Bloqueio direcionado: quem sabe o número da vítima pode errar o código 5 vezes, pedir outro código ou gastar a cota de 5 códigos/h do número | Negação de serviço contra uma pessoa (não dá acesso à conta) | **Risco aceito na v1**: é o preço do limite por número, que protege o custo de envio. Mitigam: anti-robô adaptativo, limites por IP//48 e a vítima receber o código novo. Rever com dados reais de uso |
| S3 | Anti-robô ainda não está ligado ao número | O desafio é resolvido enquanto a pessoa digita (para não haver espera); ligar ao número criaria espera de ~1 s | **Decisão de UX**: cada desafio vale 1 vez e só na rede de quem pediu. Se houver abuso real, trocar por CAPTCHA acessível |
| S4 | Conferir a cadeia de auditoria lê a tabela inteira | Tempo de verificação cresce com os anos | Verificar por trechos com âncora; v2 |
| S4 | Recuo progressivo nas tentativas de código | Cerca de 50 palpites/dia por número; chance baixa, mas não zero | v2 |
| S5 | Conferir dimensões em pixels do logo | Imagem enorme em pixels com poucos bytes | v2 |
| S5 | Sessão de cliente longa | Conveniência vs. risco em aparelho compartilhado | Avaliar prazo |
| S5 | Apagar conta durante um agendamento em andamento | Corrida rara | v2 |
| S5 | Horário de verão em casos extremos | O Brasil não usa horário de verão hoje; outros fusos podem usar | Já há teste básico com DST |

## 6. Testes executados (17/12/2026)

| Conjunto | Resultado |
|---|---|
| `packages/shared` (Vitest) | 8/8 |
| `apps/api` (Vitest, PostgreSQL real `agendamentos_test`) | 126/126 em 8 arquivos |
| `apps/web` (Vitest + jsdom) | 9/9 |
| Ponta a ponta (Playwright: celular e computador) | 6/6 |
| `npm run typecheck` | sem erros |
| `npm audit` (produção e desenvolvimento) | 0 vulnerabilidades |

**Não executados:**
- teste de carga;
- HTTPS real;
- envio real pelo WhatsApp (o provedor real fica desligado nos testes);
- app Android/iOS;
- restauração num servidor novo;
- pentest externo.

## 7. Riscos residuais

- **Custo de envio:** com o WhatsApp real, um ataque distribuído ainda pode gastar o orçamento diário da empresa e o teto global. O custo é limitado pelos tetos, mas nesse caso clientes legítimos ficam sem código até o dia seguinte.
- **Infraestrutura:** tudo foi testado numa máquina local. Servidor, TLS, firewall, backups externos e monitoramento ainda não existem.
- **Revisão:** feita por um único revisor (seção 4).

## 8. PMP

A lista de fases usada neste projeto inclui um item "PMP" sem definição. Em vez de supor um significado, a fase
fica **CINZA** até ser definida.

## 9. Próximos passos sugeridos, em ordem

1. Definir o item PMP.
2. Acompanhar o bloqueio direcionado (risco aceito) com dados reais; trocar por CAPTCHA acessível se houver abuso.
3. Escolher a hospedagem: HTTPS, cofre de segredos, backup externo e alertas.
4. Conta WhatsApp Business e modelo de autenticação aprovado; teste real com números próprios antes de abrir para clientes.
5. Nova revisão com mais revisores, pentest externo e teste de carga.
6. Gerar os apps com Capacitor e aplicar o MASVS.

## 10. Parecer de prontidão

**Pronto para demonstração e testes locais. Não pronto para produção.** Os bloqueios são:
- HTTPS e infraestrutura;
- envio real de código;
- a revisão dos riscos aceitos (S3) antes de pagar por mensagens.
