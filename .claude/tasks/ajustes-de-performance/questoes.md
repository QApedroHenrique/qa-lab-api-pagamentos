# Questões — ajustes-de-performance

| # | Ponto | Impacto | Severidade | Decisão |
|---|---|---|---|---|
| 1 | A resposta agora é montada **antes** de gravar. Se `criada_em` viesse do relógio do Node, a resposta e a linha gravada poderiam divergir | contrato | 🔴 | `criada_em` vem do `now()` do Postgres, que é fixo durante a transação: a reserva da chave devolve esse valor, e a transferência é gravada com o mesmo `now()` |
| 2 | Na CTE, `$1` é usado como `uuid` (transferência) e como `text` (lançamento): o Postgres recusa tipos inconsistentes para o mesmo parâmetro | código | 🔴 | Casts explícitos em todo parâmetro da CTE (`$1::uuid`, `$1::text`, `$4::bigint`) |
| 3 | Dois `UPDATE contas` na mesma instrução poderiam travar linhas fora da ordem fixa e reabrir o risco de deadlock | pagamentos | 🔴 | As duas linhas já estão travadas pelo `SELECT ... FOR UPDATE` em ordem de id antes da CTE: os `UPDATE` não pegam lock novo |
| 4 | A instância de teste herda `IDEMPOTENCIA_LIMPEZA_INTERVALO_MS=200` da suíte: com pool de 1 conexão, a limpeza disputaria a única conexão no CT-CNC-07 | teste | 🟡 | O helper fixa o intervalo em 1 h na instância separada; a primeira limpeza só roda depois de um intervalo, nunca no start |
| 5 | Como saber que a requisição "lenta" já chegou ao banco antes de mandar a segunda, sem `sleep`? | teste | 🟡 | Esperar por condição: `pg_stat_activity` com `wait_event_type = 'Lock'` |
| 6 | Sob sobrecarga, o webhook de saída (publicado depois do COMMIT) também pode esperar demais pelo pool e falhar | pagamentos | 🟡 | Já era a limitação nº 1 (sem outbox): o erro é registrado no log e a transferência não é afetada. Continua documentada |
| 7 | O limite de 200 poderia recusar os testes de concorrência atuais (até 20 simultâneas) ou o teste de idempotência do k6 (100) | uso | 🟢 | Ambos ficam bem abaixo; o limite é configurável |
| 8 | A auditoria SQL do k6 ("transferências = chaves") deixaria de valer depois de 24 h | teste | 🟢 | No CI a bateria dura menos de 1 h; a regra passa a comparar só as transferências dentro da janela |
| 9 | Com a CPU saturada, a fila pode estar no kernel (sockets ainda não lidos), onde o contador não enxerga | performance | 🟡 | O Node lê todos os sockets prontos a cada volta do event loop, então a fila aparece no contador. **Confirmar no estresse do k6**, e não assumir |
