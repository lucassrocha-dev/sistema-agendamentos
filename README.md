# Sistema de Agendamentos

Agendamento online para qualquer empresa (salão, barbearia, clínica, estúdio…), com a cara de cada uma:
logo, cores, fontes e textos próprios. O cliente agenda em poucos toques e entra só com o número do celular —
recebe um código pelo WhatsApp, digita e pronto. Sem senha.

- **Cliente:** escolhe o serviço → o profissional (ou "tanto faz") → o horário livre → confirma com o código.
  Depois pode remarcar, cancelar, baixar o horário para a agenda do celular, exportar os dados ou apagar a conta.
- **Empresa:** painel com agenda do dia, serviços e preços, profissionais e expediente, folgas, aparência
  (com prévia ao vivo), equipe e trilha de auditoria. Dono e funcionários entram com código + aplicativo
  autenticador.
- **Navegador hoje, aplicativo depois:** a interface é um PWA; os apps Android/iOS serão gerados do mesmo código.

## Tecnologia

TypeScript em tudo · React + Vite (PWA) · Tailwind + Radix · Fastify · PostgreSQL 17 com Row Level Security
e constraint de exclusão contra horário duplo · Drizzle · Vitest + Playwright.

## Como abrir e testar

Veja [docs/05-como-abrir-e-testar.md](docs/05-como-abrir-e-testar.md). Em resumo, com o PostgreSQL configurado:

```
npm install
npm run dev:api
npm run dev:web
```

e abra http://localhost:5173. Em desenvolvimento o código de login aparece na tela (provedor simulado) —
nenhuma mensagem é enviada.

## Documentação

| Documento | Conteúdo |
|---|---|
| [docs/00-fase-zero.md](docs/00-fase-zero.md) | Arquitetura, fluxo de dados, inventários, modelo de ameaças, matriz de riscos |
| [docs/02-relatorio-de-fases.md](docs/02-relatorio-de-fases.md) | Estado de cada fase de segurança, revisão adversarial, pendências, parecer |
| [docs/05-como-abrir-e-testar.md](docs/05-como-abrir-e-testar.md) | Passo a passo para rodar, testar e operar |
| [docs/notebooklm/](docs/notebooklm/) | Pacote de fontes e roteiro de vídeo explicativo |
| [docs/evidencias/](docs/evidencias/) | Saídas dos testes, análise de dependências e SBOM |

## Estado

Versão 1 para demonstração e testes locais. **Ainda não está pronta para produção** (falta HTTPS, envio real
pelo WhatsApp e alguns reforços anti-abuso) — detalhes no relatório de fases.

Autor: Lucas Rocha — [github.com/lucassrocha-dev](https://github.com/lucassrocha-dev)
