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
const CACHE_VERSAO = 'cte-inventario-v46';
const CACHE = CACHE_VERSAO;
const RELEASE_INFO = {
  versao: 'v46',
  tipo: 'novidades',
  novidades: [
    'Adicionada navegação completa por teclado e foco automático em todos os modais e janelas flutuantes.',
    'Melhorada a apresentação de listas vazias com opções rápidas de limpeza de filtros e criação de registos.',
    'Adicionados indicadores visuais de carregamento (skeletons) em Stock, Utilizadores e Histórico.',
    'Páginas de Termos e Privacidade redesenhadas com o design system do sistema e sincronização de tema claro/escuro.'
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

self.addEventListener('install', function (evento) {
  evento.waitUntil(
    caches.open(CACHE).then(function (c) {
      return Promise.all(PRECACHE.map(function (u) {
        return fetch(new Request(u, { cache: 'reload' })).then(function (resp) {
          if (!resp || !resp.ok) throw new Error('precache_fail:' + u);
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

// Rede primeiro, com limite de tempo; se falhar, demorar ou devolver erro 5xx, usa a cópia guardada.
function redePrimeiro(pedido, cacheKey, limitarMs, aoFalhar) {
  return new Promise(function (resolver) {
    var terminado = false;
    function usarCache() {
      caches.open(CACHE).then(function (c) {
        return c.match(cacheKey || pedido);
      }).then(function (emCache) {
        if (emCache) { resolver(emCache); return; }
        Promise.resolve(aoFalhar()).then(resolver);
      }).catch(function () {
        Promise.resolve(aoFalhar()).then(resolver);
      });
    }

    var temporizador = setTimeout(function () {
      if (terminado) return;
      terminado = true;
      usarCache();
    }, limitarMs);

    var reqRede = pedido;
    try {
      reqRede = (pedido.mode === 'navigate')
        ? new Request(pedido.url, { cache: 'no-cache', redirect: 'follow' })
        : new Request(pedido, { cache: 'no-cache' });
    } catch (e) {
      reqRede = pedido;
    }

    fetch(reqRede).then(function (resposta) {
      if (terminado) return;
      terminado = true;
      clearTimeout(temporizador);
      if (resposta && resposta.redirected && pedido.mode === 'navigate') {
        resolver(Response.redirect(resposta.url, 302));
        return;
      }
      if (resposta && resposta.ok) {
        var copia = resposta.clone();
        caches.open(CACHE).then(function (c) { c.put(cacheKey || pedido, copia); });
        resolver(resposta);
        return;
      }
      if (resposta && resposta.status >= 500) {
        usarCache();
        return;
      }
      resolver(resposta);
    }).catch(function () {
      if (terminado) return;
      terminado = true;
      clearTimeout(temporizador);
      usarCache();
    });
  });
}

self.addEventListener('fetch', function (evento) {
  var pedido = evento.request;

  // Só GET e só same-origin. O Apps Script é outro domínio e exige POST: não se toca.
  if (pedido.method !== 'GET') return;
  var url = new URL(pedido.url);
  if (url.origin !== self.location.origin) return;

  if (pedido.mode === 'navigate') {
    // Rotas ?cab=, ?pc=, ?sala=, ?prof=1, ?scan=1 partilham o mesmo index.html em cache.
    var ehDocSecundario = /\/(privacidade|termos)\.html$/i.test(url.pathname);
    var cacheKey = ehDocSecundario ? pedido : './index.html';
    evento.respondWith(
      redePrimeiro(pedido, cacheKey, TEMPO_REDE_MS, function () {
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
    redePrimeiro(pedido, pedido, TEMPO_REDE_MS, function () { return Response.error(); })
  );
});
