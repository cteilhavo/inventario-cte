/*
 * Inventário CTE — service worker
 * ------------------------------------------------------------
 * Objetivo: o "casco" da aplicação (HTML, JS, ícones) abre mesmo com Wi-Fi fraco
 * ou sem rede. Os dados continuam a vir sempre do Apps Script (POST cross-origin),
 * que este worker NUNCA interceta.
 *
 * Ao publicar uma alteração aos ficheiros, subir CACHE_VERSAO (ex.: v44 -> v45)
 * e atualizar RELEASE_INFO:
 *   - tipo: 'bugs' -> anuncia apenas "Resolução de bugs e problemas técnicos."
 *   - tipo: 'novidades' -> anuncia apenas as novas funções listadas em novidades[].
 */
const CACHE_VERSAO = 'cte-inventario-v87';
const CACHE = CACHE_VERSAO;
const RELEASE_INFO = {
  versao: 'v87',
  tipo: 'bugs',
  novidades: [
    'Proteção da cache contra respostas HTML em ficheiros JavaScript/CSS.'
  ]
};

const PRECACHE = [
  './',
  './index.html',
  './app.js',
  './config.js',
  './manifest.webmanifest',
  './icon-64.png',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './apple-touch-icon.png',
  './logo-cte.svg',
  './src/assets/images/cte_workshop_lab_1797694912824.jpg',
  './favicon.ico',
  './favicon-32.png',
  './favicon-16.png',
  './redesign.css',
  './privacidade.html',
  './termos.html',
  './icons.js',
  './qrlib.js',
  './jsqr.js'
];
const TEMPO_REDE_MS = 3500;

function formatReleaseSummary_() {
  if (!RELEASE_INFO || RELEASE_INFO.tipo === 'bugs' || !Array.isArray(RELEASE_INFO.novidades) || !RELEASE_INFO.novidades.length) {
    return {
      versao: (RELEASE_INFO && RELEASE_INFO.versao) || CACHE_VERSAO,
      tipo: 'bugs',
      resumo: 'Resolução de bugs e problemas técnicos.',
      novidades: []
    };
  }
  return {
    versao: RELEASE_INFO.versao || CACHE_VERSAO,
    tipo: 'novidades',
    resumo: RELEASE_INFO.novidades.join(' '),
    novidades: RELEASE_INFO.novidades.slice()
  };
}

function respostaValidaParaUrl_(urlStr, resp) {
  if (!resp || !resp.ok || resp.redirected) return false;
  var ct = (resp.headers && resp.headers.get('content-type')) || '';
  if (!ct) return true;
  var p = '';
  try {
    p = new URL(urlStr, self.location.origin).pathname;
  } catch (e) {
    p = String(urlStr || '');
  }
  if (/\.m?js$/i.test(p)) return /javascript|ecmascript/i.test(ct);
  if (/\.css$/i.test(p)) return /text\/css/i.test(ct);
  if (/\.html?$/i.test(p) || p === '/' || !/\.[a-z0-9]+$/i.test(p)) return /text\/html/i.test(ct);
  if (/\.webmanifest$/i.test(p)) return /json|manifest/i.test(ct);
  if (/\.(png|jpe?g|svg|ico|webp)$/i.test(p)) return /image\//i.test(ct);
  return true;
}

self.addEventListener('install', function (evento) {
  evento.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(PRECACHE.map(function (u) {
        return fetch(new Request(u, { cache: 'reload' })).then(function (resp) {
          if (!respostaValidaParaUrl_(u, resp)) throw new Error('precache_fail:' + u);
          return c.put(u, resp);
        });
      }));
    })
  );
});

self.addEventListener('activate', function (evento) {
  evento.waitUntil(
    caches.keys()
      .then(function (chaves) {
        return Promise.all(
          chaves
            .filter(function (k) { return k !== CACHE; })
            .map(function (k) { return caches.delete(k); })
        );
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (evento) {
  var msg = evento.data;
  if (msg === 'SKIP_WAITING' || (msg && msg.type === 'SKIP_WAITING')) {
    self.skipWaiting();
    return;
  }
  if (msg && msg.type === 'GET_RELEASE_INFO' && evento.ports && evento.ports[0]) {
    evento.ports[0].postMessage(formatReleaseSummary_());
  }
});

// Cache primeiro (resposta imediata) + atualização silenciosa em segundo plano (stale-while-revalidate).
// Assim, abrir um QR ou voltar ao site é quase instantâneo mesmo com Wi-Fi fraco.
function cachePrimeiroEAtualiza(pedido, cacheKey, evento, aoFalhar) {
  var chave = cacheKey || pedido;
  var urlCheck = (typeof chave === 'string') ? chave : (chave && chave.url) || pedido.url;
  return caches.open(CACHE).then(function (c) {
    return c.match(chave).then(function (emCache) {
      if (emCache && !respostaValidaParaUrl_(urlCheck, emCache)) {
        c.delete(chave);
        emCache = null;
      }
      var reqRede = pedido;
      try {
        reqRede = (pedido.mode === 'navigate')
          ? new Request(pedido.url, { cache: 'default', redirect: 'follow' })
          : new Request(pedido, { cache: 'default' });
      } catch (e) {
        reqRede = pedido;
      }

      var promRede = fetch(reqRede).then(function (resposta) {
        if (resposta && resposta.redirected && pedido.mode === 'navigate') {
          return emCache || Response.redirect(resposta.url, 302);
        }
        if (respostaValidaParaUrl_(urlCheck, resposta)) {
          c.put(chave, resposta.clone());
        }
        return resposta;
      }).catch(function () {
        return emCache || (aoFalhar ? aoFalhar() : Response.error());
      });

      if (emCache) {
        if (evento && typeof evento.waitUntil === 'function') {
          evento.waitUntil(promRede.then(function () {}, function () {}));
        }
        return emCache;
      }
      return promRede;
    });
  }).catch(function () {
    return aoFalhar ? aoFalhar() : fetch(pedido);
  });
}

self.addEventListener('fetch', function (evento) {
  var pedido = evento.request;

  // Só GET e só same-origin. O Apps Script é outro domínio e exige POST: não se toca.
  if (pedido.method !== 'GET') return;
  var url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return;

  // Nunca servir sw.js, chamadas /api/* nem documentos descarregáveis a partir da cache.
  if (/\/sw\.js$/i.test(url.pathname) || /^\/api\//i.test(url.pathname) || /\.(pdf|docx?|xlsx?|zip|csv)$/i.test(url.pathname)) return;

  if (pedido.mode === 'navigate') {
    // Rotas ?cab=, ?pc=, ?sala=, ?mob=, ?prof=1, ?scan=1 partilham o mesmo index.html em cache.
    var ehDocSecundario = /\/(privacidade|termos)\.html$/i.test(url.pathname);
    var cacheKey = ehDocSecundario ? pedido : './index.html';
    evento.respondWith(
      cachePrimeiroEAtualiza(pedido, cacheKey, evento, function () {
        return caches.open(CACHE).then(function (c) {
          return c.match(cacheKey).then(function (hit) {
            return hit || c.match('./index.html') || Response.error();
          });
        });
      })
    );
    return;
  }

  evento.respondWith(
    cachePrimeiroEAtualiza(pedido, pedido, evento, function () { return Response.error(); })
  );
});
