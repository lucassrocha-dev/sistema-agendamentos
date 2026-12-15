# Como abrir e testar

Tudo roda **no seu computador**. O WhatsApp está no modo **simulado**: o código aparece na própria tela e **nenhuma mensagem é enviada a ninguém**.

## O que já está pronto

- PostgreSQL 17 instalado em `E:\PostgreSQL\17` (dados em `E:\PostgreSQL\data`), como serviço do Windows `postgresql-17`, ouvindo só em `127.0.0.1`.
- Bancos `agendamentos` (uso), `agendamentos_test` (testes) e `agendamentos_restore` (teste de restauração).
- Senhas e chaves geradas ao acaso em `apps/api/.env` e `apps/api/.env.test` (fora do Git). A senha do administrador do PostgreSQL fica em `.secrets/postgres-admin.env`, que só o seu usuário do Windows pode ler.
- Duas empresas de demonstração com dados fictícios: **Studio Aurora** (visual claro, violeta) e **Barbearia Norte** (visual escuro, dourado).

## Abrir o sistema

Abra dois terminais na pasta `E:\PROJETOS\sistema-agendamentos`.

Terminal 1 (API, porta 3300):

```powershell
npm run dev:api
```

Terminal 2 (tela, porta 5173):

```powershell
npm run dev:web
```

Depois abra no navegador **`http://localhost:5173`** (use `localhost`, não `127.0.0.1`: a proteção anti-CSRF só aceita a origem configurada).

| O quê | Endereço |
|---|---|
| Página do Studio Aurora (apresentação) | http://localhost:5173/studio-aurora |
| Agendar direto no Studio Aurora | http://localhost:5173/studio-aurora/agendar |
| Página da Barbearia Norte | http://localhost:5173/barbearia-norte |
| Meus horários | http://localhost:5173/studio-aurora/meus-horarios |
| Painel do Studio Aurora | http://localhost:5173/studio-aurora/painel (dona: `(11) 99000-0001`) |
| Painel da Barbearia Norte | http://localhost:5173/barbearia-norte/painel (dono: `(21) 99000-0002`) |

Para ver como no celular: no Chrome, `F12` e depois o ícone de celular.

## Roteiro de teste manual (5 minutos)

1. **Agendar como cliente**: abra o Studio Aurora, escolha um serviço, "Tanto faz", um dia e um horário, toque em **Continuar**.
2. Digite qualquer celular fictício com DDD (ex.: `(11) 98765-0001`) e toque em **Receber código no WhatsApp**. Aparece uma faixa "Modo de teste" com o código: toque em **Usar este código**.
3. Digite seu nome, marque a concordância e **Confirmar agendamento**. Aparece o comprovante em forma de ticket.
4. Em **Ver meus horários**: teste **Remarcar** e **Cancelar**; veja também **Baixar meus dados** e **Apagar minha conta**.
5. **Painel**: abra `/studio-aurora/painel` e entre com `(11) 99000-0001`. No primeiro acesso ele pede um **aplicativo autenticador** (Google Authenticator, Microsoft Authenticator ou 2FAS): leia o QR com o celular e digite o código. Guarde os códigos de recuperação.
6. No painel, veja a **Agenda** (o agendamento do passo 3 aparece), crie um serviço, marque quem faz em **Profissionais**, mude cores em **Aparência** (a prévia à direita muda na hora) e veja o **Registro de atividades** em **Segurança**.
7. **Isolamento**: depois de entrar no Studio Aurora, abra `/barbearia-norte/meus-horarios`: ele pede o celular de novo, porque uma empresa não enxerga a sessão da outra.

## Testes automáticos

```powershell
npm test
```

Roda os testes de unidade e integração (regras comuns, API com o banco de teste, interface).

```powershell
npm run build
```

```powershell
npm run test:e2e
```

O `test:e2e` usa o build da tela: rode `npm run build` antes. Ele recria o banco de **teste**, sobe a API servindo a tela e testa os fluxos completos em **tela de celular (Pixel 7)** e **de computador**.

```powershell
npm run typecheck
```

## Outras tarefas

| Tarefa | Comando |
|---|---|
| Aplicar migrations | `npm run migrate` |
| Desfazer a última migration (pede `--yes` se houver agendamentos) | `npm run migrate:down` |
| Criar uma empresa nova | `npm run tenant:create -- --slug minha-loja --name "Minha Loja" --owner-name "Fulana" --owner-phone 11999999999` |
| Backup cifrado | `npm run backup` (salva em `backups/`, fora do Git) |
| Restaurar (por padrão no banco `agendamentos_restore`) | `npm run restore -- backups\<arquivo>.agbk` |
| Auditoria de dependências | `npm run audit:deps` |
| Lista de componentes (SBOM) | `npm run sbom` |
| Recriar os arquivos `.env` sem trocar senhas e chaves existentes | `npm run db:setup` (lê a senha de administrador em `.secrets`) |

## Se algo não abrir

- **"Sem conexão"** na tela: a API (terminal 1) não está rodando.
- **Erro 403 ao pedir código**: abra por `http://localhost:5173`, não por `127.0.0.1`.
- **Porta ocupada**: a API usa 3300 para não brigar com o Cofre Digital (3000). Para mudar, altere `PORT` em `apps/api/.env` e rode a tela com a variável `API_PORT` igual.
- **Banco fora do ar**: `Get-Service postgresql-17` deve mostrar `Running`.

## O que NÃO está ligado (de propósito)

- **WhatsApp real**: só com a sua autorização. Requer conta WhatsApp Business, número verificado e um modelo de mensagem de autenticação aprovado pela Meta; depois basta preencher `WHATSAPP_PROVIDER=meta`, `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_ACCESS_TOKEN`. Em produção o sistema **recusa** o modo simulado. Antes de ligar, veja as pendências S2/S3 no relatório de fases.
- **HTTPS / publicação na internet** e **apps nas lojas** (próxima etapa).
