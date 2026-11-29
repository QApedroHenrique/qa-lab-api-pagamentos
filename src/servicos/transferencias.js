const crypto = require('crypto');
const { pool, emTransacao } = require('../db/pool');
const { erros } = require('../utils/erros');
const webhooks = require('./webhooks');

function formatarTransferencia(linha) {
  return {
    id: linha.id,
    conta_origem_id: linha.conta_origem_id,
    conta_destino_id: linha.conta_destino_id,
    valor: Number(linha.valor),
    descricao: linha.descricao,
    status: linha.status,
    criada_em: linha.criada_em.toISOString(),
    estornada_em: linha.estornada_em ? linha.estornada_em.toISOString() : null,
  };
}

/** Hash estável do corpo: ordem das chaves não muda o resultado. */
function hashCorpo(corpo) {
  const normalizado = JSON.stringify(corpo, Object.keys(corpo).sort());
  return crypto.createHash('sha256').update(normalizado).digest('hex');
}

/**
 * Bloqueia (FOR UPDATE) as contas envolvidas SEMPRE na mesma ordem (por id),
 * o que evita deadlock quando A->B e B->A acontecem ao mesmo tempo.
 */
async function bloquearContas(cliente, ids) {
  const { rows } = await cliente.query(
    'SELECT id, saldo FROM contas WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
    [ids],
  );
  return new Map(rows.map((r) => [r.id, { ...r, saldo: Number(r.saldo) }]));
}

/*
 * Com as contas travadas, cada ida ao banco é tempo em que nenhuma outra transferência da mesma
 * conta anda. Por isso todas as escritas vão numa ÚNICA instrução (achado A-3 do teste de
 * performance: antes eram 7 idas com o lock aberto, agora são 2, a instrução e o COMMIT).
 * Os dois UPDATE não pegam lock novo: as linhas já foram travadas em ordem de id por bloquearContas.
 * Os casts explícitos são necessários porque o mesmo parâmetro aparece com tipos diferentes.
 */
const SQL_GRAVAR_TRANSFERENCIA = `
  WITH nova AS (
    INSERT INTO transferencias (id, conta_origem_id, conta_destino_id, valor, descricao, status)
    VALUES ($1::uuid, $2::uuid, $3::uuid, $4::bigint, $5::text, 'CONCLUIDA')
  ), debito AS (
    UPDATE contas SET saldo = saldo - $4::bigint WHERE id = $2::uuid
  ), credito AS (
    UPDATE contas SET saldo = saldo + $4::bigint WHERE id = $3::uuid
  ), razao AS (
    INSERT INTO lancamentos (conta_id, tipo, origem, valor, referencia_id)
    VALUES ($2::uuid, 'DEBITO', 'TRANSFERENCIA', $4::bigint, $1::text),
           ($3::uuid, 'CREDITO', 'TRANSFERENCIA', $4::bigint, $1::text)
  )
  UPDATE chaves_idempotencia SET status_http = 201, corpo_resposta = $6::jsonb WHERE chave = $7::text`;

// Estorno: o destino devolve o valor para a origem, também numa única instrução.
const SQL_GRAVAR_ESTORNO = `
  WITH debito AS (
    UPDATE contas SET saldo = saldo - $4::bigint WHERE id = $3::uuid
  ), credito AS (
    UPDATE contas SET saldo = saldo + $4::bigint WHERE id = $2::uuid
  ), razao AS (
    INSERT INTO lancamentos (conta_id, tipo, origem, valor, referencia_id)
    VALUES ($3::uuid, 'DEBITO', 'ESTORNO', $4::bigint, $1::text),
           ($2::uuid, 'CREDITO', 'ESTORNO', $4::bigint, $1::text)
  )
  UPDATE transferencias SET status = 'ESTORNADA', estornada_em = now() WHERE id = $1::uuid RETURNING *`;

/**
 * Cria uma transferência entre contas com garantia de idempotência.
 * Retorna { status, corpo, repetida }.
 */
async function transferir(dados, chaveIdempotencia) {
  const hash = hashCorpo(dados);

  const resultado = await emTransacao(async (cliente) => {
    // 1) Reserva a chave. Se outra requisição com a mesma chave estiver em andamento,
    //    o Postgres faz esta linha esperar até a outra terminar.
    //    criada_em = now(), que é FIXO durante a transação: é o mesmo valor que a transferência
    //    vai receber, o que permite montar a resposta antes de gravar.
    const reserva = await cliente.query(
      `INSERT INTO chaves_idempotencia (chave, hash_requisicao) VALUES ($1, $2)
       ON CONFLICT (chave) DO NOTHING RETURNING criada_em`,
      [chaveIdempotencia, hash],
    );

    if (!reserva.rowCount) {
      const { rows } = await cliente.query('SELECT * FROM chaves_idempotencia WHERE chave = $1', [
        chaveIdempotencia,
      ]);
      const existente = rows[0];
      if (existente.hash_requisicao !== hash) {
        throw erros.regraNegocio(
          'CHAVE_IDEMPOTENCIA_REUTILIZADA',
          'Esta Idempotency-Key já foi usada com um corpo de requisição diferente.',
        );
      }
      return { status: existente.status_http, corpo: existente.corpo_resposta, repetida: true };
    }

    // 2) Bloqueia as contas e valida as regras de negócio
    const contas = await bloquearContas(cliente, [dados.conta_origem_id, dados.conta_destino_id]);
    const origem = contas.get(dados.conta_origem_id);
    if (!origem) throw erros.naoEncontrado('Conta de origem');
    if (!contas.get(dados.conta_destino_id)) throw erros.naoEncontrado('Conta de destino');
    if (origem.saldo < dados.valor) {
      throw erros.regraNegocio('SALDO_INSUFICIENTE', 'A conta de origem não tem saldo suficiente.');
    }

    // 3) Grava transferência, saldos, lançamentos (débito e crédito) e a resposta da chave
    //    de uma vez. A resposta guardada é a mesma devolvida agora e em cada repetição.
    const transferencia = formatarTransferencia({
      id: crypto.randomUUID(),
      conta_origem_id: dados.conta_origem_id,
      conta_destino_id: dados.conta_destino_id,
      valor: dados.valor,
      descricao: dados.descricao ?? null,
      status: 'CONCLUIDA',
      criada_em: reserva.rows[0].criada_em,
      estornada_em: null,
    });
    await cliente.query(SQL_GRAVAR_TRANSFERENCIA, [
      transferencia.id,
      transferencia.conta_origem_id,
      transferencia.conta_destino_id,
      transferencia.valor,
      transferencia.descricao,
      transferencia,
      chaveIdempotencia,
    ]);

    return { status: 201, corpo: transferencia, repetida: false };
  });

  if (!resultado.repetida) {
    webhooks.publicarSemBloquear('transferencia.concluida', { transferencia: resultado.corpo });
  }
  return resultado;
}

async function buscarTransferencia(id) {
  const { rows } = await pool.query('SELECT * FROM transferencias WHERE id = $1', [id]);
  if (!rows.length) throw erros.naoEncontrado('Transferência');
  return formatarTransferencia(rows[0]);
}

/** Estorna uma transferência concluída: devolve o valor do destino para a origem. */
async function estornar(id) {
  const transferencia = await emTransacao(async (cliente) => {
    const { rows } = await cliente.query('SELECT * FROM transferencias WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) throw erros.naoEncontrado('Transferência');
    const atual = formatarTransferencia(rows[0]);

    if (atual.status === 'ESTORNADA') {
      throw erros.conflito('TRANSFERENCIA_JA_ESTORNADA', 'Esta transferência já foi estornada.');
    }

    const contas = await bloquearContas(cliente, [atual.conta_origem_id, atual.conta_destino_id]);
    if (contas.get(atual.conta_destino_id).saldo < atual.valor) {
      throw erros.regraNegocio(
        'SALDO_INSUFICIENTE_PARA_ESTORNO',
        'A conta de destino não tem saldo suficiente para devolver o valor.',
      );
    }

    const atualizada = await cliente.query(SQL_GRAVAR_ESTORNO, [
      atual.id,
      atual.conta_origem_id,
      atual.conta_destino_id,
      atual.valor,
    ]);
    return formatarTransferencia(atualizada.rows[0]);
  });

  webhooks.publicarSemBloquear('transferencia.estornada', { transferencia });
  return transferencia;
}

module.exports = { transferir, buscarTransferencia, estornar };
