# Ajustes a partir do teste de performance (A-1, A-2, A-3)

## Origem
Achados do [relatório de resultados do qa-lab-performance-k6](https://github.com/QApedroHenrique/qa-lab-performance-k6/blob/main/docs/relatorio-de-resultados.md#4-achados-e-recomendações),
medidos na versão `ecba1ed` (1.1.0). Nenhum é defeito funcional: o dinheiro esteve certo o tempo todo.

| Achado | Observado | Objetivo do ajuste |
|---|---|---|
| A-1 | Saturada (2.400/s), a API aceita tudo: p95 ~6 s, memória de ~170 para 409 MB | Recusar cedo e barato (503 + `Retry-After`) em vez de enfileirar sem limite |
| A-2 | `chaves_idempotencia` cresce ~550 bytes por transferência, para sempre | Expirar chaves depois de uma janela (24 h) |
| A-3 | Conta disputada: p99 2,9× maior (24 ms × 8 ms) | Segurar o lock da conta pelo menor tempo possível |

## Regras de negócio
- **RN-17 (nova) — Proteção contra sobrecarga:**
  - acima de `MAX_REQUISICOES_SIMULTANEAS` (padrão 200) requisições em andamento, a API responde na hora
    **503 `SERVICO_SOBRECARREGADO`** com `Retry-After: 1`, sem ler o corpo nem tocar no banco;
  - esperando conexão do pool por mais de `ESPERA_MAXIMA_CONEXAO_MS` (padrão 2.000), mesma resposta;
  - a requisição recusada **não tem efeito**: nada é gravado, e a mesma `Idempotency-Key` pode ser usada de novo;
  - `GET /saude` fica fora do limite.
- **RN-08 (alterada) — Idempotência com janela:** a chave vale por **no mínimo 24 h** (`IDEMPOTENCIA_RETENCAO_HORAS`).
  Uma limpeza periódica (a cada 10 min, `IDEMPOTENCIA_LIMPEZA_INTERVALO_MS`) remove as mais antigas, em lotes.
  Chave removida é tratada como nova.
- RN-03, RN-07, RN-12: nenhuma mudança. A-3 muda só **como** a transferência é gravada.

## Contrato
- Nova resposta `503` (`SERVICO_SOBRECARREGADO`, header `Retry-After`) em todas as operações, exceto `/saude`,
  que já tinha `503`.
- Descrição de `POST /transferencias`: janela de 24 h da chave. Versão 1.2.0.

## Dados
- Índice `chaves_idempotencia(criada_em)` para a limpeza não varrer a tabela.

## Infra / código interno
- A-3: na transferência e no estorno, todas as escritas com as contas travadas vão numa **única** instrução SQL
  (CTE). Antes: 7 idas ao banco com o lock aberto (transferência). Depois: 2 (a instrução e o COMMIT).
  O lock continua sendo `SELECT ... FOR UPDATE` em ordem fixa por id.

## Critérios de aceite
- CT-CNC-06: com o limite atingido, a próxima requisição recebe 503 + `Retry-After` na hora, `/saude` responde 200,
  e a transferência recusada pode ser refeita com a mesma chave (débito único).
- CT-CNC-07: com o pool esgotado além do tempo máximo, 503 em vez de espera indefinida.
- CT-IDE-07: chave com mais de 24 h é removida pela limpeza e passa a valer como nova.
- CT-IDE-08: chave com menos de 24 h sobrevive à limpeza e continua devolvendo a resposta original.
- Toda a suíte atual (183 testes, incluindo concorrência e consistência SQL) continua verde.
- No qa-lab-performance-k6: estresse com latência limitada e memória estável, contenção com p99 menor,
  auditoria SQL com 0 violação.
