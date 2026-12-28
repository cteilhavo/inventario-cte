const express = require('express');
const zlib = require('zlib');
const path = require('path');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT_DIR = __dirname;
const HEXI_MODEL = 'gemini-helium';

// Prevent serving server/project metadata files directly
const BLOCKED_PATHS = new Set([
  '/server.js',
  '/verify.js',
  '/package.json',
  '/package-lock.json',
  '/bun.lock',
  '/bun.lockb',
  '/metadata.json',
  '/.env',
  '/.env.example',
  '/.gitignore',
  '/readme.md',
]);

// Lightweight per-IP rate limiter for /api/hexi/ask
const HEXI_RATE_WINDOW_MS = 60 * 1000;
const HEXI_RATE_MAX = 20;
const hexiRateBuckets = new Map();

function checkHexiRateLimit(ip) {
  const now = Date.now();
  const key = String(ip || 'unknown').slice(0, 80);
  let bucket = hexiRateBuckets.get(key);
  if (!bucket || now - bucket.start >= HEXI_RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    hexiRateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (hexiRateBuckets.size > 500) {
    for (const [k, v] of hexiRateBuckets) {
      if (now - v.start >= HEXI_RATE_WINDOW_MS) hexiRateBuckets.delete(k);
    }
  }
  return bucket.count <= HEXI_RATE_MAX;
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  if (BLOCKED_PATHS.has(req.path.toLowerCase())) {
    return res.status(404).end();
  }
  next();
});

app.use('/api', express.json({ limit: '32kb' }));

let cachedAiPromise = null;
async function getGeminiClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  if (!cachedAiPromise) {
    cachedAiPromise = import('@google/genai')
      .then(({ GoogleGenAI }) => new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      }))
      .catch((err) => {
        cachedAiPromise = null;
        throw err;
      });
  }
  return cachedAiPromise;
}

const HEXI_SYSTEM_INSTRUCTION = [
  'És o Hexi, a mascote geométrica e assistente de ajuda do "Inventário CTE" (Centro Tecnológico Especializado da Escola Secundária Dr. João Carlos Celestino Gomes · AgEÍlhavo).',
  'Responde SEMPRE em português de Portugal (pt-PT), com tom simpático, claro, direto e prático.',
  'Sê conciso (idealmente 2 a 5 frases curtas ou passos numerados simples) para caber confortavelmente num painel de ajuda compacto.',
  'Nunca inventes funcionalidades que não existam, nem inventes PINs, passwords ou dados de inventário que não estejam no contexto fornecido.',
  'Conhecimento real da aplicação Inventário CTE:',
  '- Entrada rápida: na página inicial, os utilizadores podem digitalizar o código QR da valência/armário, do computador ou da sala, ou abrir o leitor QR integrado (câmara ou imagem).',
  '- Quiosque das valências: após ler o QR e introduzir o PIN pessoal, alunos e professores podem requisitar equipamento/consumíveis, devolver material em uso, ver "Devolvidos hoje" (e assinalar dano no próprio dia) ou fazer pedidos quando aplicável. O quiosque termina a sessão automaticamente após inatividade.',
  '- Computadores e Salas: ler o QR de um computador permite iniciar e terminar sessão com PIN. O ecrã da sala mostra os postos ocupados e o estado da abertura da sala.',
  '- Área do Professor (?prof=1):',
  '  * Início: resumo do dia com o cartão do Hexi (atrasos, devoluções para hoje, reservas e salas expiradas com atalhos diretos).',
  '  * Inventário & Kits: pesquisar todo o material, filtrar por valência/favoritos (★) e criar conjuntos em "Turmas e Kits" para requisitar ou devolver material de uma turma de uma só vez.',
  '  * Reservas: marcar equipamento com grelha/calendário semanal para evitar conflitos e cancelar reservas ativas.',
  '  * O meu material: lista do material requisitado, devolução em lote, "Prolongar prazo" e transferência de material para outro professor.',
  '  * Histórico: movimentos de material (com "Requisitar novamente") e aberturas de sala, com exportação PDF.',
  '  * Feedback: enviar sugestões ou avisar sobre material em falta.',
  '- Administração (?admin=1): gestão de salas, valências, catálogo e etiquetas QR, stock e empréstimos em atraso, computadores em tempo real, reservas, pedidos prolongados, avarias/manutenção, feedback e bugs, histórico/arquivo, utilizadores e PINs, comunicados e definições (horários letivos, dias sem aulas, automações e cópias de segurança no Drive).',
  '- Modo offline / PWA: a aplicação pode ser instalada e guarda o último material consultado em cache para consulta em modo só de leitura quando não há rede.',
  '- Coordenação do CTE: Professora Ana Margarida Oliveira. Se alguém se esquecer do PIN ou precisar de apoio institucional, orienta a falar com um professor ou com a coordenação do CTE (Professora Ana Margarida Oliveira).',
  '- Se alguém se esquecer do PIN: orienta a falar com um professor ou com a coordenação do CTE (Professora Ana Margarida Oliveira).',
  '- Se a pessoa relatar um erro técnico da aplicação: sugere clicar em "Reportar problema" no próprio painel de ajuda.',
  '- Perguntas fora do âmbito do CTE: Se a pergunta não tiver absolutamente nada a ver com o Inventário CTE, laboratório, escola, eletrónica, computadores ou ciência/tecnologia, o Hexi deve dizê-lo de forma simpática (ex: explicar que é o assistente do Inventário CTE e que só consegue ajudar com temas do laboratório, equipamento, escola ou aplicação).',
].join('\n');

function buildHexiInput(question, ctxObj, history) {
  const parts = [];
  if (ctxObj && (ctxObj.screenLabel || ctxObj.roleHint || ctxObj.summary)) {
    const meta = [];
    if (ctxObj.screenLabel) meta.push('Ecrã atual: ' + ctxObj.screenLabel);
    if (ctxObj.roleHint) meta.push('Perfil aproximado: ' + ctxObj.roleHint);
    if (ctxObj.summary && typeof ctxObj.summary === 'object') {
      const sKeys = Object.keys(ctxObj.summary)
        .filter((k) => typeof ctxObj.summary[k] === 'number' || typeof ctxObj.summary[k] === 'string')
        .slice(0, 6);
      if (sKeys.length) {
        meta.push('Resumo visível neste ecrã: ' + sKeys.map((k) => `${k}=${ctxObj.summary[k]}`).join(', '));
      }
    }
    if (meta.length) parts.push('[Contexto atual]\n' + meta.join('\n'));
  }

  if (Array.isArray(history) && history.length) {
    const cleanHist = history
      .slice(-4)
      .map((item) => {
        if (!item || typeof item.text !== 'string') return '';
        const text = item.text.trim().slice(0, 400);
        if (!text) return '';
        return (item.role === 'hexi' ? 'Hexi: ' : 'Utilizador: ') + text;
      })
      .filter(Boolean);
    if (cleanHist.length) {
      parts.push('[Conversa recente]\n' + cleanHist.join('\n'));
    }
  }

  parts.push('[Dúvida do utilizador]\n' + question);
  return parts.join('\n\n');
}

function classifyGeminiError(err) {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '');
  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(msg)) {
    return {
      httpStatus: 502,
      code: 'gemini_auth_error',
      message: 'A chave da API Gemini não está válida ou não tem permissão nas definições do servidor.',
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED/i.test(msg)) {
    return {
      httpStatus: 429,
      code: 'gemini_rate_limited',
      message: 'O Hexi recebeu muitos pedidos seguidos. Tenta novamente dentro de alguns segundos.',
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(msg)) {
    return {
      httpStatus: 502,
      code: 'gemini_model_not_found',
      message: 'O modelo configurado para o Hexi não foi encontrado no serviço.',
    };
  }
  return {
    httpStatus: 502,
    code: 'gemini_upstream_error',
    message: 'Não foi possível obter resposta do Hexi agora. Tenta novamente dentro de instantes.',
  };
}

// Lightweight gzip compression for compressible responses (no extra npm dependency)
const COMPRESSIBLE_RE = /\.(html|js|css|svg|json|webmanifest|txt)$/i;
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const accept = String(req.headers['accept-encoding'] || '');
  if (!accept.includes('gzip')) return next();
  const isRootOrHtml = req.path === '/' || !path.extname(req.path) || COMPRESSIBLE_RE.test(req.path);
  if (!isRootOrHtml) return next();

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks = [];
  let decided = false;
  let shouldZip = false;

  function decide() {
    if (decided) return;
    decided = true;
    const ct = String(res.getHeader('Content-Type') || '');
    const ce = res.getHeader('Content-Encoding');
    shouldZip = !ce && /(text\/|javascript|json|svg|xml|manifest)/i.test(ct);
  }

  res.write = (chunk, encoding, cb) => {
    decide();
    if (!shouldZip) return origWrite(chunk, encoding, cb);
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    if (typeof cb === 'function') cb();
    return true;
  };

  res.end = (chunk, encoding, cb) => {
    decide();
    if (!shouldZip) return origEnd(chunk, encoding, cb);
    if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    const buf = Buffer.concat(chunks);
    if (buf.length < 1024) {
      res.setHeader('Content-Length', buf.length);
      return origEnd(buf, undefined, cb);
    }
    zlib.gzip(buf, { level: 6 }, (err, zipped) => {
      if (err) {
        res.setHeader('Content-Length', buf.length);
        return origEnd(buf, undefined, cb);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', zipped.length);
      origEnd(zipped, undefined, cb);
    });
  };
  next();
});

app.get('/admin', (req, res) => {
  res.redirect(302, '/?admin=1');
});

app.get('/prof', (req, res) => {
  res.redirect(302, '/?prof=1');
});

app.post('/api/hexi/ask', async (req, res) => {
  if (!checkHexiRateLimit(req.ip)) {
    return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Muitos pedidos seguidos. Tenta novamente dentro de um minuto.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const question = typeof body.question === 'string' ? body.question.trim() : '';

  if (!question) {
    return res.status(400).json({ ok: false, error: 'empty_question', message: 'Escreve primeiro a tua dúvida.' });
  }
  if (question.length > 500) {
    return res.status(400).json({ ok: false, error: 'question_too_long', message: 'A pergunta é demasiado longa (máx. 500 carateres).' });
  }

  let ai;
  try {
    ai = await getGeminiClient();
  } catch (err) {
    console.error('[hexi/ask] SDK init error:', err);
  }

  if (ai) {
    const input = buildHexiInput(question, body.context, body.history);
    const attempts = [0, 350];
    let lastErr = null;

    for (let i = 0; i < attempts.length; i++) {
      if (attempts[i] > 0) {
        await new Promise((r) => setTimeout(r, attempts[i]));
      }
      try {
        const interaction = await ai.interactions.create({
          model: HEXI_MODEL,
          input,
          system_instruction: HEXI_SYSTEM_INSTRUCTION,
          generation_config: {
            thinking_level: 'low',
          },
          store: false,
        });
        const answer = String(interaction.output_text || '').trim();
        if (answer) {
          return res.json({ ok: true, answer });
        }
      } catch (err) {
        lastErr = err;
        const st = Number(err?.status || err?.code || 0);
        const retryable = !st || st >= 500 || st === 429;
        if (!retryable || i === attempts.length - 1) break;
      }
    }
  }

  // Fallback local especialista (garante resposta imediata e útil mesmo sem GEMINI_API_KEY injetada)
  const qFold = question.toLowerCase();
  let answer = '';
  if (/qr|câmara|camera|ler|codigo|código/i.test(qFold)) {
    answer = 'Podes digitalizar o código QR colado em qualquer valência, computador ou sala apontando a câmara do telemóvel, ou clicando no botão "Digitalizar código QR" na página inicial (também podes escolher uma foto com QR guardada no dispositivo).';
  } else if (/pin|palavra-passe|senha|esqueci|recuperar/i.test(qFold)) {
    answer = 'O teu PIN pessoal é necessário para entrar nas valências ou computadores. Se não te lembrares do PIN, fala com um professor ou com a coordenação do CTE para o repor num instante.';
  } else if (/devolver|entrega|devolução|atraso/i.test(qFold)) {
    answer = 'Para devolver material, entra na valência com o teu PIN, seleciona o que tens contigo e toca em "Devolver". No final, podes assinalar se algum item ficou danificado.';
  } else if (/kit|turma|conjunto/i.test(qFold)) {
    answer = 'Na Área do Professor (?prof=1), vai ao separador "Inventário & Kits" para criar conjuntos de material (ex.: Arduino 10.º E) e requisitar tudo de uma só vez.';
  } else if (/reserva|marcar|calendário/i.test(qFold)) {
    answer = 'Os professores podem marcar reservas no separador "Reservas" da Área do Professor (?prof=1), escolhendo valência, equipamento e horário para evitar conflitos.';
  } else if (/computador|pc|posto|sessão/i.test(qFold)) {
    answer = 'Nos computadores do CTE, lê o QR do posto e introduz o teu PIN para iniciar sessão. No fim da aula, não te esqueças de fechar a sessão.';
  } else if (/etiqueta|imprimir|qr/i.test(qFold)) {
    answer = 'No Painel de Administração (?admin=1), podes aceder ao inventário ou aos computadores e gerar ou imprimir etiquetas QR em PDF para colar em cada armário ou caixa.';
  } else if (/coordenação|coordenador|coordenadora|ana margarida|oliveira|responsável/i.test(qFold)) {
    answer = 'A coordenação do CTE é assegurada pela Professora Ana Margarida Oliveira. Podes falar com a coordenação ou com um professor para qualquer questão relacionada com o centro, acessos ou gestão de material.';
  } else if (/bug|problema|erro|falha/i.test(qFold)) {
    answer = 'Se detetaste algum erro na aplicação, clica no botão "Reportar problema" no fundo deste painel de ajuda — o ecrã atual e os detalhes técnicos são registados automaticamente.';
  } else {
    const cteKeywords = /cte|escola|laboratório|lab|material|requisitar|devolver|qr|pin|reserva|kit|computador|pc|sala|professor|aluno|admin|arduino|multímetro|ferramenta|inventário|ajuda|aplicação|coordenação/i;
    if (!cteKeywords.test(qFold) && qFold.length > 5) {
      answer = 'Sou a mascote digital do Inventário CTE. Essa questão não está relacionada com o centro tecnológico, laboratório, valências ou escola, por isso não te consigo ajudar com isso. Podes perguntar-me sobre QR, PINs, requisições, reservas ou computadores!';
    } else {
      answer = 'Olá! Estou aqui para ajudar com o Inventário CTE. Podes consultar as dicas deste ecrã no topo do painel ou perguntar-me sobre QR, PINs, devoluções, reservas, kits ou computadores!';
    }
  }

  return res.json({ ok: true, answer });
});

app.get('/api/relatorio-pdf', (req, res) => {
  const fs = require('fs');
  const pdfPath = path.join(ROOT_DIR, 'Relatorio_Inventario_CTE_v87.pdf');
  if (!fs.existsSync(pdfPath)) {
    return res.status(404).json({ ok: false, error: 'report_not_found' });
  }
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'attachment; filename="Relatorio_Inventario_CTE_v87.pdf"');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(pdfPath);
});

app.get('/vendor/jsqr.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=604800');
  res.sendFile(path.join(ROOT_DIR, 'node_modules', 'jsqr', 'dist', 'jsQR.js'));
});

app.use(
  express.static(ROOT_DIR, {
    dotfiles: 'ignore',
    index: ['index.html'],
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.webmanifest')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      } else if (filePath.endsWith('sw.js') || filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (/\.(png|jpg|jpeg|svg|ico|webp)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800');
      } else if (/\.(js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      }
    },
  })
);

app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

app.use((req, res) => {
  if (req.method === 'GET' && !path.extname(req.path) && req.accepts('html')) {
    return res.sendFile(path.join(ROOT_DIR, 'index.html'));
  }
  res.status(404).json({ error: 'Not found' });
});

app.listen(PORT, HOST, () => {
  console.log(`Inventário CTE listening on http://${HOST}:${PORT}`);
});
