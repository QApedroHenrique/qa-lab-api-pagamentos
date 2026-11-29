# Plano — ajustes-de-performance

| # | Arquivo | Mudança |
|---|---|---|
| 1 | `src/config.js` | `maxRequisicoesSimultaneas`, `tamanhoPoolBanco`, `esperaMaximaConexaoMs`, `retencaoIdempotenciaHoras`, `intervaloLimpezaIdempotenciaMs` |
| 2 | `src/db/pool.js` | Pool com `max` e `connectionTimeoutMillis` da config; `ehEsperaPorConexaoEsgotada(erro)` |
| 3 | `src/middlewares/sobrecarga.js` (novo) | Contador de requisições em andamento; 503 pré-montado, sem criar `Error` (resposta barata sob carga) |
| 4 | `src/app.js` | Limitador logo depois do `X-Request-Id` e **antes** do `express.json` |
| 5 | `src/utils/erros.js`, `src/middlewares/erros.js` | `erros.sobrecarga()`; pool esgotado → 503 com `Retry-After` |
| 6 | `src/servicos/transferencias.js` | Escritas numa CTE; corpo da resposta montado antes, com `criada_em` = `now()` da transação, lido na reserva da chave |
| 7 | `src/servicos/idempotencia.js` (novo) | `removerChavesExpiradas()` em lotes de 1.000; `agendarLimpeza()` com `unref` e sem execuções sobrepostas |
| 8 | `src/server.js` | Agenda a limpeza e a cancela quando o servidor fecha |
| 9 | `src/db/schema.sql` | Índice em `criada_em` |
| 10 | `openapi/openapi.yaml` | Resposta `Sobrecarga` reaproveitada; descrição da janela; versão 1.2.0 |
| 11 | `tests/helpers/instancia-api.js` (novo) | Sobe uma API separada com variáveis próprias (limite 1, pool 1) e devolve a URL |
| 12 | `tests/helpers/db.js` | `travarConta()` (segura o lock de outra transação) e `envelhecerChave()` (simula a passagem do tempo) |
| 13 | `tests/concorrencia`, `tests/funcional/idempotencia` | CT-CNC-06, 07 e CT-IDE-07, 08 |
| 14 | `tests/setup/global-setup.js` | Limpeza a cada 200 ms na suíte |
| 15 | Docs | RN-08, RN-17, casos e matriz, referência, arquitetura (limitação nº 4 resolvida), CHANGELOG 1.2.0, README |

## Decisões
- **Por que limite de requisições em andamento, e não de taxa?** A capacidade depende da máquina; o número de
  requisições em andamento é o que ocupa memória e vira fila. Com 200 em andamento e vazão máxima de ~1.500/s,
  a espera na fila fica em ~130 ms, dentro do SLO de leitura (200 ms).
- **Por que o 503 não cria `Error`?** Sob sobrecarga, cada recusa precisa custar o mínimo de CPU.
- **Por que não um tempo máximo por requisição?** Responder 503 com a transação ainda rodando faria o cliente
  achar que falhou algo que pode ter dado certo. O tempo máximo fica na espera pelo pool, antes do `BEGIN`.
- **Por que "no mínimo 24 h"?** A limpeza é periódica: entre a chave completar 24 h e a próxima limpeza, ela
  ainda vale. É a mesma garantia que gateways de pagamento documentam.
