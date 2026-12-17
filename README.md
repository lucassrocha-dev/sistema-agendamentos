# Sistema de Agendamentos

[![CI](https://github.com/lucassrocha-dev/sistema-agendamentos/actions/workflows/ci.yml/badge.svg)](https://github.com/lucassrocha-dev/sistema-agendamentos/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-%E2%89%A524-5a7a71)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4f6d8f)
![Licença](https://img.shields.io/badge/licen%C3%A7a-todos%20os%20direitos%20reservados-8a6f7a)

Agendamento online para salões, barbearias, estúdios e clínicas, com a identidade visual de cada empresa.
O cliente entra só com o celular: recebe um código pelo WhatsApp, digita e marca o horário. Não existe senha.

Uma única instalação atende várias empresas. Cada uma tem o próprio endereço, logo, banner, cores, letra, serviços
e equipe, e nenhuma enxerga os dados da outra. O isolamento é garantido pelo próprio banco e coberto por testes.

<p align="center">
  <img src="docs/img/apresentacao.jpg" alt="Página de apresentação do Studio Aurora no celular" width="32%">
  <img src="docs/img/horarios.jpg" alt="Escolha de dia e horário" width="32%">
  <img src="docs/img/barbearia.jpg" alt="A mesma tela com o visual da Barbearia Norte" width="32%">
</p>

## O que faz

**Para o cliente**
- Página de apresentação da empresa: quem são, serviços com preço, profissionais, endereço com mapa.
- Agendamento em quatro passos: serviço, profissional (ou "tanto faz"), dia e horário, confirmação com o código.
- Remarcar, cancelar, adicionar à agenda do celular, baixar os próprios dados e apagar a conta.

**Para a empresa**
- Agenda do dia, marcação manual para quem liga ou chega no balcão, status de atendido ou faltou.
- Serviços e preços, profissionais e expediente de cada um, folgas.
- Aparência com prévia ao vivo: cores, letra, cantos, logo, banner e texto de apresentação. O sistema avisa quando o
  contraste das cores fica ruim para leitura.
- Registro de atividades com verificação de integridade.

<p align="center">
  <img src="docs/img/painel-aparencia.jpg" alt="Painel da empresa, aba Aparência, com a prévia do que o cliente vê" width="90%">
</p>

## Segurança

| Área | Como foi feito |
|---|---|
| Login sem senha | Código de 6 dígitos com validade de 5 minutos, 5 tentativas e uso único. O banco guarda só o HMAC do código |
| Equipe | Além do código, aplicativo autenticador (TOTP) obrigatório, com proteção contra reuso e códigos de recuperação |
| Custo de envio | Limites por número, por IP (IPv6 agrupado por /64 e /48), por empresa e global; prova de trabalho contra robôs, mais difícil para quem insiste; só números do Brasil por padrão |
| Multiempresa | Row Level Security no PostgreSQL com falha fechada; a API usa um papel sem `BYPASSRLS`; chaves estrangeiras compostas por empresa |
| Horário duplo | Impossível no próprio banco, por uma constraint `EXCLUDE` sobre profissional e intervalo de tempo |
| Dados pessoais | Telefone cifrado com AES-256-GCM e busca por índice cego; consentimento antes do primeiro agendamento; exportação e exclusão da conta (LGPD) |
| Sessões | Token opaco em cookie `HttpOnly` e `SameSite=Strict`, separado por empresa; expiração por inatividade e absoluta |
| Navegador | CSP sem script de terceiros, proteção CSRF por cabeçalho, `Origin` e `Sec-Fetch-Site`; fontes servidas localmente, sem CDN |
| Auditoria | Registro encadeado por HMAC, com âncora externa, que detecta alteração e truncamento |
| Operação | Backup cifrado com restauração testada; migrations versionadas com checksum e rollback protegido |

## Como foi verificado

- **149 testes automatizados**:
  - 126 da API, rodando contra um PostgreSQL real;
  - 8 das regras compartilhadas;
  - 9 da interface;
  - 6 de ponta a ponta com Playwright, em tela de celular e de computador.
- **Revisão adversarial em duas rodadas.** Na segunda, o revisor tentou quebrar as correções da primeira. Cada achado
  confirmado virou um teste que reproduz a falha antes da correção. Detalhes no
  [relatório de fases](docs/02-relatorio-de-fases.md).
- **Dependências** com versões fixas, `npm audit` sem vulnerabilidades e SBOM CycloneDX em
  [docs/evidencias](docs/evidencias).

O relatório também lista o que **não** foi testado e os riscos aceitos. Nenhum sistema é 100% seguro, e este não
afirma ser.

## Rodar localmente

Requisitos: Node.js 24 ou mais novo e PostgreSQL 17.

```powershell
git clone https://github.com/lucassrocha-dev/sistema-agendamentos.git
cd sistema-agendamentos
npm ci
$env:PGADMIN_PASSWORD = "<senha do superusuário do PostgreSQL>"
npm run db:setup
npm run migrate
npm run seed:demo
npm run dev:api
```

Em outro terminal, rode `npm run dev:web` e abra http://localhost:5173/studio-aurora. O WhatsApp fica no modo
simulado: o código aparece na tela e nenhuma mensagem é enviada.

Passo a passo completo, telefones das contas de demonstração e roteiro de teste:
[docs/03-como-abrir-e-testar.md](docs/03-como-abrir-e-testar.md).

## Stack

- **TypeScript** em todo o projeto, em npm workspaces: `apps/api`, `apps/web` e `packages/shared`.
- **API:** Node.js e Fastify 5, Drizzle ORM com SQL parametrizado, `otpauth` para TOTP.
- **Banco:** PostgreSQL 17 com Row Level Security e `btree_gist`.
- **Interface:** React 19 e Vite, como PWA; Tailwind CSS 4 com a identidade de cada empresa em variáveis; Radix
  para os componentes acessíveis.
- **Testes:** Vitest e Playwright.

A interface foi feita para virar aplicativo Android e iOS com Capacitor, a partir do mesmo código.

## Documentação

| Documento | Conteúdo |
|---|---|
| [01-arquitetura-e-ameacas.md](docs/01-arquitetura-e-ameacas.md) | Arquitetura, fluxo de dados, endpoints, dependências, modelo de ameaças e matriz de riscos |
| [02-relatorio-de-fases.md](docs/02-relatorio-de-fases.md) | Estado de cada controle, achados da revisão, riscos aceitos e o que falta para produção |
| [03-como-abrir-e-testar.md](docs/03-como-abrir-e-testar.md) | Instalação, testes, backup e restauração |
| [docs/evidencias](docs/evidencias) | Saída dos testes, checagem de tipos, `npm audit` e SBOM |

## Estado

Pronto para demonstração e testes locais. Para produção ainda faltam:

- hospedagem com HTTPS;
- a conta do WhatsApp Business com o modelo de mensagem aprovado;
- backup fora do servidor e alertas.

Pagamento online e lembretes automáticos ficam para uma versão futura.

## Licença

Código público para consulta. **Todos os direitos reservados**; veja [LICENSE](LICENSE). Para usar comercialmente,
entre em contato.

Autor: Lucas Rocha ([github.com/lucassrocha-dev](https://github.com/lucassrocha-dev))
