const { erros } = require('../utils/erros');

// Corpo pronto uma vez só: sob sobrecarga, cada recusa precisa custar o mínimo de CPU.
const CORPO_SOBRECARGA = JSON.stringify(erros.sobrecarga().paraJson());
const ROTAS_FORA_DO_LIMITE = new Set(['/saude']);

/**
 * RN-17: limita as requisições em andamento. Acima do limite, responde 503 na hora, sem ler o
 * corpo nem tocar no banco. Sem isso, a API saturada aceita tudo: a fila cresce, a latência vai
 * a segundos e a memória sobe (achado A-1 do teste de performance).
 */
function limitarRequisicoesSimultaneas(limite) {
  let emAndamento = 0;

  return (req, res, next) => {
    if (ROTAS_FORA_DO_LIMITE.has(req.path)) return next();

    if (emAndamento >= limite) {
      res.status(503).set({ 'Retry-After': '1', 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(CORPO_SOBRECARGA);
    }

    emAndamento += 1;
    let liberada = false;
    const liberar = () => {
      if (liberada) return;
      liberada = true;
      emAndamento -= 1;
    };
    res.on('finish', liberar); // resposta enviada
    res.on('close', liberar); // cliente desistiu antes da resposta
    return next();
  };
}

module.exports = { limitarRequisicoesSimultaneas };
