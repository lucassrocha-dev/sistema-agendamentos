# Como abrir e testar

Tudo roda localmente. O WhatsApp fica no modo **simulado**: o código de acesso aparece na própria tela e nenhuma
mensagem é enviada.

## Requisitos

- Node.js 24 ou mais novo.
- PostgreSQL 17 escutando em `127.0.0.1:5432`, com a senha do superusuário em mãos.
  - No Windows, o script abaixo instala o PostgreSQL pelo `winget` e já o deixa ouvindo só em `127.0.0.1`
    (rode como Administrador; use `-Prefix` e `-DataDir` para instalar em outro disco):

    ```powershell
    powershell -ExecutionPolicy Bypass -File scripts\windows\install-postgres.ps1 -PasswordFile .secrets\postgres-admin.env
    ```

    O arquivo `.secrets\postgres-admin.env` (fora do Git) contém uma linha `PGADMIN_PASSWORD=<senha>`.
- Para backup e restauração: `pg_dump` e `pg_restore` da versão 17 no `PATH`, ou a pasta deles em `PG_BIN`.

## Preparar o banco

```powershell
npm ci
npm run db:setup
npm run migrate
npm run seed:demo
```

O `db:setup` lê a senha do superusuário da variável `PGADMIN_PASSWORD` ou de `.secrets/postgres-admin.env`. Ele cria:

- dois papéis: `agenda_owner`, dono do schema e usado só pelas migrations, e `agenda_app`, usado pela API, sem
  `BYPASSRLS`;
- os bancos `agendamentos`, `agendamentos_test` e `agendamentos_restore`;
- os arquivos `apps/api/.env` e `apps/api/.env.test`, com senhas e chaves aleatórias. Esses arquivos ficam fora do Git.

Pode rodar de novo sem medo, porque as senhas e chaves existentes são reaproveitadas.

O `seed:demo` cria duas empresas fictícias:

- **Studio Aurora**: visual claro, rosé, letra "Delicada";
- **Barbearia Norte**: visual escuro, dourado.

## Abrir o sistema

Em dois terminais:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

Abra **`http://localhost:5173`**. Use `localhost` e não `127.0.0.1`, porque a proteção anti-CSRF só aceita a origem
configurada.

| O quê | Endereço |
|---|---|
| Página de apresentação do Studio Aurora | http://localhost:5173/studio-aurora |
| Agendar direto | http://localhost:5173/studio-aurora/agendar |
| Página da Barbearia Norte | http://localhost:5173/barbearia-norte |
| Meus horários | http://localhost:5173/studio-aurora/meus-horarios |
| Painel do Studio Aurora | http://localhost:5173/studio-aurora/painel (dona: `(11) 99000-0001`) |
| Painel da Barbearia Norte | http://localhost:5173/barbearia-norte/painel (dono: `(21) 99000-0002`) |

Para ver como no celular: no Chrome, `F12` e depois o ícone de celular.

## Roteiro de teste manual

1. **Agendar como cliente:** abra o Studio Aurora e toque em **Agendar**. Escolha um serviço, "Tanto faz", um dia e
   um horário.
2. Informe um celular fictício com DDD, por exemplo `(11) 98765-0001`, e toque em **Receber código no WhatsApp**.
   Aparece uma faixa "Modo de teste" com o código; toque em **Usar este código**.
3. Digite o nome, aceite o uso dos dados e confirme. O comprovante aparece em forma de ticket.
4. Em **Meus horários**, teste remarcar e cancelar. Teste também **Baixar meus dados** e **Apagar minha conta**.
5. **Painel:** entre com o telefone da dona. No primeiro acesso, o sistema pede um aplicativo autenticador (Google
   Authenticator, Microsoft Authenticator, 2FAS). Leia o QR e digite o código. Guarde os códigos de recuperação.
6. No painel:
   - a **Agenda** mostra o horário marcado no passo 3;
   - **Marcar horário para um cliente** agenda manualmente;
   - em **Aparência**, troque cores, letra e banner, e veja a prévia mudar na hora;
   - em **Segurança**, veja o registro de atividades.
7. **Isolamento:** com a sessão aberta no Studio Aurora, abra `/barbearia-norte/meus-horarios`. O sistema pede o
   celular de novo, porque uma empresa não enxerga a sessão da outra.

## Testes automáticos

| Comando | O que roda |
|---|---|
| `npm test` | Unidade e integração: regras comuns, API contra o banco `agendamentos_test`, interface |
| `npm run typecheck` | Checagem de tipos dos três pacotes |
| `npm run build` | Build de produção da interface (PWA) |
| `npm run test:e2e` | Fluxos completos com Playwright em tela de celular (Pixel 7) e de computador |

O `test:e2e` precisa do build: rode `npm run build` antes. Ele recria o banco de teste, sobe a API servindo a
interface na porta 3100 e percorre os fluxos.

Não rode `npm test` e `npm run test:e2e` ao mesmo tempo: os dois usam o mesmo banco de teste.

## Outras tarefas

| Tarefa | Comando |
|---|---|
| Desfazer a última migration (pede `--yes` se houver agendamentos) | `npm run migrate:down` |
| Criar uma empresa | `npm run tenant:create -- --slug minha-loja --name "Minha Loja" --owner-name "Fulana" --owner-phone 11999999999` |
| Backup cifrado | `npm run backup` (grava em `backups/`, fora do Git) |
| Restaurar (por padrão no banco `agendamentos_restore`) | `npm run restore -- backups\<arquivo>.agbk` |
| Vulnerabilidades nas dependências | `npm run audit:deps` |
| Lista de componentes (SBOM) | `npm run sbom` |

## Se algo não abrir

- **"Sem conexão" na tela:** a API não está rodando.
- **Erro 403 ao pedir código:** abra por `http://localhost:5173`, não por `127.0.0.1`.
- **Porta ocupada:**
  - a API usa a porta 3300; para mudar, altere `PORT` em `apps/api/.env`;
  - rode a interface com a variável `API_PORT` igual a esse valor.
- **Banco fora do ar (Windows):** `Get-Service postgresql-17` deve mostrar `Running`.

## Ligar o WhatsApp de verdade

Em produção, o sistema não sobe com o provedor simulado. Para usar o envio real:

1. Crie uma conta WhatsApp Business na Meta.
2. Cadastre um número verificado.
3. Peça a aprovação de um modelo de mensagem da categoria autenticação.
4. Preencha `WHATSAPP_PROVIDER=meta`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` e
   `WHATSAPP_TEMPLATE_NAME`.

Cada mensagem tem custo. Antes de ligar, leia os riscos de abuso na seção 5 do
[relatório de fases](02-relatorio-de-fases.md).
