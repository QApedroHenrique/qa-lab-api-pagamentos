const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const ambiente = require('./ambiente');

/**
 * Acesso de LEITURA ao banco, usado para validar o estado dos dados com SQL
 * (o que a API responde precisa bater com o que foi gravado). Exceções no fim do arquivo.
 */
const pool = new Pool({ connectionString: ambiente.databaseUrl, max: 3 });

async function consultar(sql, parametros = []) {
  const { rows } = await pool.query(sql, parametros);
  return rows;
}

/** Executa uma das consultas versionadas em /sql (as mesmas que podem ser rodadas no DBeaver/psql). */
async function executarArquivoSql(caminhoRelativo, parametros = []) {
  const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'sql', caminhoRelativo), 'utf8');
  return consultar(sql, parametros);
}

/* ------------------------------------------------------------------------------------------------
 * As duas funções abaixo são as ÚNICAS escritas diretas no banco feitas pela suíte. Elas simulam o
 * que um teste caixa-preta não consegue provocar só por HTTP: outra transação segurando uma conta
 * e a passagem do tempo.
 * ---------------------------------------------------------------------------------------------- */

/**
 * Abre uma transação que trava a linha da conta (como uma transferência demorada faria) e a mantém
 * aberta. Devolve `liberar()`, que desfaz a transação e solta o lock.
 */
async function travarConta(contaId) {
  const cliente = await pool.connect();
  await cliente.query('BEGIN');
  await cliente.query('SELECT id FROM contas WHERE id = $1 FOR UPDATE', [contaId]);
  return async function liberar() {
    try {
      await cliente.query('ROLLBACK');
    } finally {
      cliente.release();
    }
  };
}

/** Quantas sessões do banco estão paradas esperando um lock de linha neste momento. */
async function sessoesEsperandoLock() {
  const [{ quantidade }] = await consultar(
    `SELECT COUNT(*)::int AS quantidade FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`,
  );
  return quantidade;
}

/** Simula a passagem do tempo: a chave de idempotência passa a ter sido criada `horas` atrás. */
async function envelhecerChave(chave, horas) {
  await consultar(
    'UPDATE chaves_idempotencia SET criada_em = now() - make_interval(hours => $2) WHERE chave = $1',
    [chave, horas],
  );
}

async function fechar() {
  await pool.end();
}

module.exports = { consultar, executarArquivoSql, travarConta, sessoesEsperandoLock, envelhecerChave, fechar };
