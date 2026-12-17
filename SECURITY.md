# Política de segurança

## Como relatar uma falha

Não abra uma issue pública. Use o relato privado do GitHub: aba **Security → Report a vulnerability** deste
repositório.

Se puder, inclua o commit testado, os passos para reproduzir e o impacto esperado.

## O que esperar

- Confirmação de recebimento em até 7 dias.
- Cada falha confirmada é corrigida junto com um teste que reproduz o ataque. A correção é registrada no
  [relatório de fases](docs/02-relatorio-de-fases.md).

## Escopo

Não há instância pública em produção. Teste apenas numa cópia local, com o provedor de WhatsApp simulado.
Nunca configure o provedor real para enviar mensagens a números de terceiros.

Riscos já conhecidos e aceitos estão na seção 5 do [relatório de fases](docs/02-relatorio-de-fases.md).
