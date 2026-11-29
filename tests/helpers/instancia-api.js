const path = require('path');
const { spawn } = require('child_process');
const axios = require('axios');
const { obterToken } = require('./api');

const SERVIDOR = path.join(__dirname, '..', '..', 'src', 'server.js');

/**
 * Sobe uma SEGUNDA instância da API, como processo separado e com variáveis próprias (ex.: limite de
 * requisições simultâneas = 1), apontando para o mesmo banco. Continua caixa-preta: o teste só fala
 * com ela por HTTP. Devolve { api, encerrar }, com `api` já autenticado.
 *
 * O token da instância principal vale aqui (mesmo JWT_SECRET). A limpeza de chaves de idempotência
 * fica a cada 1 h, para não disputar o pool, que nesses testes pode ter uma conexão só.
 */
async function subirInstancia(variaveis) {
  const processo = spawn(process.execPath, [SERVIDOR], {
    env: { ...process.env, PORT: '0', IDEMPOTENCIA_LIMPEZA_INTERVALO_MS: '3600000', ...variaveis },
  });

  const url = await new Promise((resolve, reject) => {
    let saida = '';
    const limite = setTimeout(() => {
      processo.kill();
      reject(new Error(`A instância da API não iniciou a tempo. Saída:\n${saida}`));
    }, 15000);
    const ler = (parte) => {
      saida += parte;
      const encontrado = saida.match(/rodando em (http:\/\/localhost:\d+)/);
      if (encontrado) {
        clearTimeout(limite);
        resolve(encontrado[1]);
      }
    };
    processo.stdout.on('data', ler);
    processo.stderr.on('data', ler);
    processo.on('exit', (codigo) => {
      clearTimeout(limite);
      reject(new Error(`A instância da API encerrou (código ${codigo}). Saída:\n${saida}`));
    });
  });

  const api = axios.create({
    baseURL: url,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await obterToken()}` },
    validateStatus: () => true,
    timeout: 10000,
  });

  const encerrar = () =>
    new Promise((resolve) => {
      if (processo.exitCode !== null) return resolve();
      const forcar = setTimeout(() => processo.kill('SIGKILL'), 3000); // se o encerramento educado travar
      processo.once('exit', () => {
        clearTimeout(forcar);
        resolve();
      });
      return processo.kill();
    });

  return { api, encerrar };
}

module.exports = { subirInstancia };
