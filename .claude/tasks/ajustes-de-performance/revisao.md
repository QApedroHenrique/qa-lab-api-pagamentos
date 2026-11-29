# Revisão — ajustes-de-performance

**Veredito:** aprovado com ressalvas. A comprovação de desempenho vem do k6, não da suíte Jest.

## Checklist
1. **Critérios de aceite:** RN-17 → CT-CNC-06/07; RN-08 (janela) → CT-IDE-07/08. Rastreabilidade: 114 casos
   documentados e automatizados (`docs:verificar`).
2. **Pagamentos:**
   - O lock continua sendo `SELECT ... FOR UPDATE` em ordem de id, e acontece antes de qualquer escrita.
   - Os dois `UPDATE contas` da CTE só tocam linhas que já estão travadas.
   - `CHECK (saldo >= 0)` continua no banco.
   - Cada mudança de saldo continua gerando um lançamento, na mesma instrução.
   - CT-CNC-01 a 04 e CT-DAD-01 a 07 cobrem a CTE sem nenhuma mudança.
3. **Idempotência:**
   - A resposta gravada é o mesmo objeto devolvido.
   - `criada_em` vem do `now()` da transação, o mesmo usado na linha da transferência, então
     `GET /transferencias/:id` bate com o POST.
   - A recusa por sobrecarga acontece antes do `BEGIN`, ou não chega a abrir conexão: nada fica gravado
     (CT-CNC-06 refaz o pedido com a mesma chave).
4. **Contrato:**
   - `503` (`Sobrecarga`, com `Retry-After`) em todas as 11 operações da API.
   - Os webhooks de saída ficaram de fora, porque lá quem responde é o parceiro.
   - Versão 1.2.0.
5. **Segurança:**
   - O 503 do pool não vaza a mensagem do `pg`, que tem "timeout" e "pool" (CT-CNC-07).
   - A recusa não lê o corpo da requisição.
6. **Testes:**
   - CT-CNC-06/07 sobem uma instância separada (caixa-preta).
   - Não há espera fixa: a suíte espera por condição em `pg_stat_activity`.
   - `travarConta` e `envelhecerChave` são as únicas escritas diretas no banco, e estão documentadas no helper.

## Verificado localmente (sem Postgres na máquina)
- Limitador: com limite 1, a 2ª requisição recebe 503 + `Retry-After: 1`, `/saude` responde 200 e a vaga é
  liberada depois da resposta.
- Pool com banco que não responde e `ESPERA_MAXIMA_CONEXAO_MS=300`: 503 em ~340 ms, com o corpo padronizado.
- OpenAPI válido para o Ajv; `node --check` em todos os arquivos; `docs:verificar` verde.

## Ressalvas
| Severidade | Ponto |
|---|---|
| 🟡 | A suíte Jest completa (187 testes) só roda no CI, porque a máquina de desenvolvimento não tem Postgres |
| 🟡 | O limite é por processo. Com várias réplicas, cada uma tem o seu (é o comportamento desejado, mas precisa estar documentado na hora de escalar) |
| 🟢 | O estorno também passou para a CTE. Ele não fazia parte de nenhum achado, mas segue o mesmo princípio |
