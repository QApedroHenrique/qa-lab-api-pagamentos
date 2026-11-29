const config = require('../config');
const { pool } = require('../db/pool');

const TAMANHO_DO_LOTE = 1000;

/**
 * RN-08: remove as chaves de idempotência mais velhas que a janela de retenção (24 h por padrão).
 * Apaga em lotes curtos para não segurar a tabela por muito tempo, e devolve quantas removeu.
 * Uma transferência em andamento não é afetada: a chave dela ainda não foi confirmada (COMMIT)
 * e, de qualquer forma, foi criada agora.
 */
async function removerChavesExpiradas(retencaoHoras = config.retencaoIdempotenciaHoras) {
  let removidas = 0;
  for (;;) {
    const { rowCount } = await pool.query(
      `DELETE FROM chaves_idempotencia
        WHERE chave IN (
          SELECT chave FROM chaves_idempotencia
           WHERE criada_em < now() - make_interval(secs => $1)
           ORDER BY criada_em
           LIMIT $2)`,
      [retencaoHoras * 3600, TAMANHO_DO_LOTE],
    );
    removidas += rowCount;
    if (rowCount < TAMANHO_DO_LOTE) return removidas;
  }
}

/**
 * Roda a limpeza a cada `intervaloMs` (a primeira, só depois de um intervalo, para não disputar o
 * banco com o start). Uma rodada nunca começa antes de a anterior terminar. Devolve a função que
 * para o agendamento.
 */
function agendarLimpeza(intervaloMs = config.intervaloLimpezaIdempotenciaMs) {
  let emAndamento = false;
  const temporizador = setInterval(async () => {
    if (emAndamento) return;
    emAndamento = true;
    try {
      await removerChavesExpiradas();
    } catch (erro) {
      console.error('Falha na limpeza de chaves de idempotência:', erro.message);
    } finally {
      emAndamento = false;
    }
  }, intervaloMs);
  temporizador.unref(); // não impede o processo de encerrar
  return () => clearInterval(temporizador);
}

module.exports = { removerChavesExpiradas, agendarLimpeza };
