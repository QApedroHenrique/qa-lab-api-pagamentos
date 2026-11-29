const crypto = require('crypto');
const db = require('../helpers/db');
const { apiAutenticada } = require('../helpers/api');
const { criarConta, criarContaComSaldo, transferir, consultarSaldo, novaChave, enviarPix } = require('../helpers/fabricas');
const { aguardarAte } = require('../helpers/esperar');
const { subirInstancia } = require('../helpers/instancia-api');

afterAll(() => db.fechar());

const contarStatus = (respostas) =>
  respostas.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});

/**
 * Testes de condição de corrida: disparam várias requisições AO MESMO TEMPO (Promise.all).
 * São os bugs mais caros em sistemas financeiros (gasto duplo, saldo negativo, cobrança em dobro).
 */
describe('Concorrência', () => {
  test('[CT-CNC-01] 10 transferências simultâneas de R$1,00 numa conta com R$5,00: exatamente 5 passam', async () => {
    const origem = await criarContaComSaldo(500);
    const destino = await criarConta();

    const resultados = await Promise.all(
      Array.from({ length: 10 }, () => transferir({ origem: origem.id, destino: destino.id, valor: 100 })),
    );
    const respostas = resultados.map((r) => r.resposta);

    expect(contarStatus(respostas)).toEqual({ 201: 5, 422: 5 });
    expect(respostas.filter((r) => r.status === 422).every((r) => r.data.erro.codigo === 'SALDO_INSUFICIENTE')).toBe(true);
    expect(await consultarSaldo(origem.id)).toBe(0);
    expect(await consultarSaldo(destino.id)).toBe(500);
  });

  test('[CT-CNC-02] 5 requisições simultâneas com a MESMA Idempotency-Key criam uma única transferência', async () => {
    const origem = await criarContaComSaldo(10000);
    const destino = await criarConta();
    const chave = novaChave();

    const resultados = await Promise.all(
      Array.from({ length: 5 }, () => transferir({ origem: origem.id, destino: destino.id, valor: 3000, chave })),
    );
    const ids = new Set(resultados.map((r) => r.resposta.data.id));

    expect(resultados.every((r) => r.resposta.status === 201)).toBe(true);
    expect(ids.size).toBe(1);
    expect(await consultarSaldo(origem.id)).toBe(7000);

    const [{ quantidade }] = await db.consultar(
      'SELECT COUNT(*)::int AS quantidade FROM transferencias WHERE conta_origem_id = $1',
      [origem.id],
    );
    expect(quantidade).toBe(1);
  });

  test('[CT-CNC-03] estornos simultâneos da mesma transferência: só 1 é aplicado', async () => {
    const api = await apiAutenticada();
    const origem = await criarContaComSaldo(5000);
    const destino = await criarConta();
    const { resposta } = await transferir({ origem: origem.id, destino: destino.id, valor: 2000 });

    const respostas = await Promise.all(
      Array.from({ length: 5 }, () => api.post(`/transferencias/${resposta.data.id}/estorno`)),
    );

    expect(contarStatus(respostas)).toEqual({ 200: 1, 409: 4 });
    expect(await consultarSaldo(origem.id)).toBe(5000);
    expect(await consultarSaldo(destino.id)).toBe(0);
  });

  test('[CT-CNC-04] transferências cruzadas simultâneas (A→B e B→A) terminam sem deadlock', async () => {
    const contaA = await criarContaComSaldo(10000);
    const contaB = await criarContaComSaldo(10000);

    const operacoes = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0
        ? transferir({ origem: contaA.id, destino: contaB.id, valor: 100 })
        : transferir({ origem: contaB.id, destino: contaA.id, valor: 100 }),
    );
    const resultados = await Promise.all(operacoes);

    expect(resultados.every((r) => r.resposta.status === 201)).toBe(true);
    expect((await consultarSaldo(contaA.id)) + (await consultarSaldo(contaB.id))).toBe(20000);
  });

  test('[CT-CNC-05] o mesmo evento PIX enviado 5 vezes ao mesmo tempo credita uma única vez', async () => {
    const conta = await criarConta();
    const eventoId = `pix-${crypto.randomUUID()}`;

    const resultados = await Promise.all(
      Array.from({ length: 5 }, () => enviarPix({ contaId: conta.id, valor: 700, eventoId })),
    );
    const status = resultados.map((r) => r.resposta.data.status).sort();

    expect(status).toEqual(['JA_PROCESSADO', 'JA_PROCESSADO', 'JA_PROCESSADO', 'JA_PROCESSADO', 'PROCESSADO']);
    expect(await consultarSaldo(conta.id)).toBe(700);
  });
});

/**
 * RN-17: proteção contra sobrecarga. Cada teste sobe uma instância separada da API com limites
 * minúsculos e segura uma conta no banco (outra transação com o lock), para que uma transferência
 * fique "presa" de propósito, ocupando a vaga ou a conexão. A espera é por condição: a sessão da
 * API aparece em pg_stat_activity esperando o lock.
 */
describe('Concorrência — proteção contra sobrecarga (RN-17)', () => {
  const corpoTransferencia = (origem, destino, valor) => ({
    conta_origem_id: origem,
    conta_destino_id: destino,
    valor,
  });

  async function prenderUmaTransferencia(api, origem, destino) {
    const liberar = await db.travarConta(origem.id);
    const presa = api.post('/transferencias', corpoTransferencia(origem.id, destino.id, 1000), {
      headers: { 'Idempotency-Key': novaChave() },
    });
    await aguardarAte(db.sessoesEsperandoLock, (n) => n >= 1, { descricao: 'a transferência esperar o lock' });
    return { presa, liberar };
  }

  test('[CT-CNC-06] acima do limite de requisições simultâneas, a API recusa na hora (503 + Retry-After) e a recusa não tem efeito', async () => {
    const { api, encerrar } = await subirInstancia({ MAX_REQUISICOES_SIMULTANEAS: '1' });
    try {
      const origem = await criarContaComSaldo(10000);
      const destino = await criarConta();
      const { presa, liberar } = await prenderUmaTransferencia(api, origem, destino);

      const chave = novaChave();
      const inicio = Date.now();
      const recusada = await api.post('/transferencias', corpoTransferencia(origem.id, destino.id, 2000), {
        headers: { 'Idempotency-Key': chave },
      });
      const tempoDaRecusaMs = Date.now() - inicio;
      const saude = await api.get('/saude');

      await liberar();
      expect((await presa).status).toBe(201);

      expect(recusada.status).toBe(503);
      expect(recusada.headers['retry-after']).toBe('1');
      expect(recusada.data).toEqual({ erro: { codigo: 'SERVICO_SOBRECARREGADO', mensagem: expect.any(String) } });
      expect(tempoDaRecusaMs).toBeLessThan(1000); // recusa na hora, sem esperar a vaga
      expect(saude.status).toBe(200); // /saude fica fora do limite

      // A recusa não gravou nada: a mesma chave cria a transferência agora, e o débito é único
      const novaTentativa = await api.post('/transferencias', corpoTransferencia(origem.id, destino.id, 2000), {
        headers: { 'Idempotency-Key': chave },
      });
      expect(novaTentativa.status).toBe(201);
      expect(novaTentativa.headers['idempotency-replayed']).toBeUndefined();
      expect(await consultarSaldo(origem.id)).toBe(7000);
    } finally {
      await encerrar();
    }
  });

  test('[CT-CNC-07] sem conexão livre com o banco no tempo máximo, a API responde 503 em vez de esperar indefinidamente', async () => {
    const { api, encerrar } = await subirInstancia({ DB_POOL_MAX: '1', ESPERA_MAXIMA_CONEXAO_MS: '300' });
    try {
      const origem = await criarContaComSaldo(10000);
      const destino = await criarConta();
      // A transferência presa segura a única conexão do pool da instância
      const { presa, liberar } = await prenderUmaTransferencia(api, origem, destino);

      const inicio = Date.now();
      const consulta = await api.get(`/contas/${destino.id}`);
      const tempoDeEsperaMs = Date.now() - inicio;

      await liberar();
      expect((await presa).status).toBe(201);

      expect(consulta.status).toBe(503);
      expect(consulta.headers['retry-after']).toBe('1');
      expect(consulta.data.erro.codigo).toBe('SERVICO_SOBRECARREGADO');
      expect(tempoDeEsperaMs).toBeGreaterThanOrEqual(250);
      expect(tempoDeEsperaMs).toBeLessThan(3000);
      expect(JSON.stringify(consulta.data)).not.toMatch(/timeout|pool|at .*\.js/); // nada interno vaza
    } finally {
      await encerrar();
    }
  });
});
