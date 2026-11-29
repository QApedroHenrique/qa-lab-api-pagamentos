# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/).

## [1.2.0] — 2026-11-28

Ajustes a partir do [teste de performance com k6](https://github.com/QApedroHenrique/qa-lab-performance-k6),
que mediu a versão 1.1.0. Nenhum era defeito funcional: o dinheiro esteve certo o tempo todo.

### Adicionado
- **RN-17 — proteção contra sobrecarga (achado A-1):** com 200 requisições em andamento
  (`MAX_REQUISICOES_SIMULTANEAS`), a próxima recebe na hora 503 `SERVICO_SOBRECARREGADO` com `Retry-After: 1`;
  o mesmo vale para espera por conexão do banco acima de `ESPERA_MAXIMA_CONEXAO_MS` (CT-CNC-06, CT-CNC-07).
  Antes, saturada, a API aceitava tudo: a latência ia a ~6 s e a memória subia de ~170 para 409 MB.
- **RN-08 — janela da `Idempotency-Key` (achado A-2):** a chave vale por no mínimo 24 h e uma limpeza periódica
  remove as antigas, em lotes, com índice em `criada_em` (CT-IDE-07, CT-IDE-08). Antes, a tabela crescia
  ~550 bytes por transferência, para sempre. Resolve a limitação conhecida nº 4.

### Alterado
- **Transferência e estorno gravam numa única instrução SQL (achado A-3):** com as contas travadas, a transferência
  ia 7 vezes ao banco antes do COMMIT; agora vai 1. Menos tempo com o lock aberto = fila menor quando muitas
  transferências disputam a mesma conta. O lock continua em ordem fixa por id; nenhuma regra de saldo mudou.
- Contrato 1.2.0: resposta `503` em todas as operações; janela de 24 h na descrição de `POST /transferencias`.

## [1.1.0] — 2026-11-26

Aplicação de uma revisão externa da arquitetura.

### Segurança
- **RN-15:** com `NODE_ENV=production`, a API não inicia sem `JWT_SECRET`, `API_CLIENT_SECRET` e
  `PIX_WEBHOOK_SECRET` próprios (CT-SEG-11, CT-SEG-12). O `docker compose` de demonstração roda como `development`.
- **RN-16:** `POST /webhooks/assinaturas` recusa URLs para localhost e redes internas (anti-SSRF), com exceções
  em `WEBHOOK_HOSTS_PERMITIDOS` (CT-SEG-13).

### Corrigido
- `emTransacao`: falha no ROLLBACK não mascara mais o erro original e a conexão quebrada é descartada.
- `limparBanco()` recusa bancos não locais (exceto com `PERMITIR_LIMPEZA_BANCO=true`) e produção.
- CT-WHK-07 e CT-WHK-08 esperam a mudança de status da entrega em vez de usar espera fixa.

### Adicionado
- Índices em `transferencias(conta_origem_id)`, `transferencias(conta_destino_id)` e `entregas_webhook(assinatura_id)`.
- Documentação: fluxo de estorno, nota sobre o diagrama ER e a referência polimórfica de `lancamentos`,
  decisão explícita sobre idempotência após erro e seção **Limitações conhecidas e próximos passos**.

## [1.0.0] — 2026-11-26

### Adicionado
- API fictícia de pagamentos: autenticação JWT, contas com CPF mascarado, PIX via webhook assinado (HMAC),
  transferências com `Idempotency-Key`, estornos, extrato (livro-razão) e webhooks de saída com retentativas.
- Contrato OpenAPI 3.1 com documentação interativa em `/docs`.
- Suíte Jest com 171 testes (107 casos): funcionais, contrato, segurança, concorrência e consistência via SQL.
- Coleção Postman encadeada (21 requisições, 114 asserções) executada pelo Newman.
- Pipeline no GitHub Actions com PostgreSQL, Jest, Newman, verificação de rastreabilidade e publicação dos relatórios.
- Documentação de teste: plano, regras de negócio, casos com rastreabilidade, arquitetura, referência da API,
  guia de execução, relatório com teste de mutação e glossário.
