
(function(){

/* ---- parâmetros do URL (substituem a injeção do HtmlService) ---- */
// O gerador de QR só é preciso na administração: os telemóveis dos alunos não o descarregam.
if (new URLSearchParams(location.search).get('admin') === '1'){ var _q = document.createElement('script'); _q.src = 'qrlib.js'; document.head.appendChild(_q); }
var _QS = (function(){ try { return new URLSearchParams(window.location.search); } catch (e) { return { get: function(){ return null; } }; } })();
window.__CABINET_ID__ = _QS.get('cab') || '';
window.__IS_ADMIN__ = _QS.get('admin') === '1';
window.__IS_PROF__ = _QS.get('prof') === '1';
window.__PC_ID__ = _QS.get('pc') || '';
window.__SALA_ID__ = _QS.get('sala') || _QS.get('mob') || '';
window.__IS_MOB__ = _QS.get('mob') === '1' || !!_QS.get('mob');
window.__IS_MESA__ = _QS.get('mesa') === '1';
window.__OPEN_SCAN__ = _QS.get('scan') === '1';
window.__OPEN_KIOSK__ = _QS.get('kiosk') === '1';

/* ---------- ponte para o servidor Apps Script ---------- */
var _pendingCount = 0;
var _slowTimer = null;
function _beginPending(){
  _pendingCount++;
  if (!_slowTimer){
    _slowTimer = setTimeout(function(){
      if (_pendingCount > 0){
        var el = document.getElementById('global-loading');
        if (el){ el.classList.remove('hidden'); el.setAttribute('aria-hidden', 'false'); }
      }
    }, 1000); // só mostra o ecrã de carregamento se demorar mais de 1s
  }
}
function _endPending(){
  _pendingCount = Math.max(0, _pendingCount - 1);
  if (_pendingCount === 0){
    clearTimeout(_slowTimer);
    _slowTimer = null;
    var el = document.getElementById('global-loading');
    if (el){ el.classList.add('hidden'); el.setAttribute('aria-hidden', 'true'); }
  }
}
// Ações rápidas do painel (apagar, criar, repor, ativar…) nunca mostram o ecrã de carregamento:
// o ecrã atualiza logo e o pedido segue em segundo plano. Só as operações pesadas o mostram (se demorarem mais de 1 s).
var QUIET_ = {
  api_adminCreateCabinet: 1, api_adminDeleteCabinet: 1, api_adminSetCabinetAtivo: 1, api_adminCreateItem: 1, api_adminDeleteItem: 1, api_adminDeleteItems: 1,
  api_adminRestock: 1, api_adminUpdateItemThreshold: 1, api_adminDeleteUser: 1, api_adminSetUserActive: 1,
  api_adminDeleteMovement: 1, api_adminUpdateMovementQty: 1, api_adminSetDamageStatus: 1, api_adminDecideRequest: 1,
  api_adminGetNotifyLog: 1, api_adminGetNotifySettings: 1, api_adminGetAutomation: 1, api_adminSaveEmailAssinatura: 1,
  api_adminComunicadoInfo: 1, api_adminComunicadoContagem: 1, api_adminPreviewComunicado: 1, api_adminComunicadoHistorico: 1,
  api_adminCreateSala: 1, api_adminRenameSala: 1, api_adminDeleteSala: 1, api_adminMobCreate: 1, api_adminMobUpdate: 1, api_adminMobDelete: 1,
  api_adminSetComputadorEstado: 1, api_adminSetComputadoresEstado: 1,
  api_adminSetFeedbackState: 1, api_adminCancelarReserva: 1, api_profLogin: 1, api_profData: 1, api_profLogout: 1,
  api_profSaveKit: 1, api_profDeleteKit: 1,
  // quiosque: validar o PIN e carregar a valência nunca bloqueiam o ecrã (só registar movimentos e pedidos)
  api_kioskLogin: 1, api_kioskData: 1, api_getCabinetInfo: 1, api_getCabinets: 1
};
/* ---- ponte HTTP (substitui google.script.run) ----
 * text/plain evita o preflight de CORS; credentials:'omit' impede o envio de cookies.
 * NUNCA acrescentar cabeçalhos personalizados. */
var API_URL = String(window.API_URL || '').trim();
var API_TIMEOUT_MS = 30000;
// Tem de coincidir com CODE_REV no Code.gs. Serve só de diagnóstico: se o servidor
// publicado (ou a página em cache) estiver noutra versão, a pré-visualização avisa.
var CODE_REV_ESPERADA = '2026-12-20-a';
(function verificarConfiguracao(){
  if (/^https:\/\/.+/.test(API_URL)) return;
  window.addEventListener('load', function(){
    var av = document.createElement('div');
    av.id = 'aviso-config';
    av.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#F4F4F1;color:#1D2433;' +
      'font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:28px;overflow:auto';
    av.innerHTML = '<h2 style="margin:0 0 10px;font-size:20px">Falta configurar o endereço da aplicação</h2>' +
      '<p style="margin:0 0 10px">Abre o ficheiro <b>config.js</b> e coloca em <code>API_URL</code> o endereço ' +
      'da aplicação Google Apps Script (o que termina em <code>/exec</code>).</p>' +
      '<p style="margin:0;color:#5E6574;font-size:14px">Depois guarda e volta a carregar esta página.</p>';
    document.body.appendChild(av);
  });
})();

// PWA: guarda o "casco" da aplicação para abrir com Wi-Fi fraco e avisa quando há nova versão.
var PWA_UPDATE_STATE = { worker: null, dismissed: false, reloading: false };
function pwaAskReleaseInfo_(worker){
  return new Promise(function(resolve){
    var fallback = { versao: '', tipo: 'bugs', resumo: 'Resolução de bugs e problemas técnicos.', novidades: [] };
    if (!worker || typeof MessageChannel === 'undefined'){ resolve(fallback); return; }
    var done = false;
    var timer = setTimeout(function(){
      if (done) return;
      done = true;
      resolve(fallback);
    }, 700);
    try{
      var ch = new MessageChannel();
      ch.port1.onmessage = function(ev){
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve((ev && ev.data) || fallback);
      };
      worker.postMessage({ type: 'GET_RELEASE_INFO' }, [ch.port2]);
    } catch (e){
      if (!done){ done = true; clearTimeout(timer); resolve(fallback); }
    }
  });
}
function pwaBindUpdateBannerUi_(banner){
  if (!banner || banner.dataset.bound === '1') return;
  banner.dataset.bound = '1';
  var nowBtn = document.getElementById('pwa-update-now');
  var laterBtn = document.getElementById('pwa-update-later');
  var dismissBtn = document.getElementById('pwa-update-dismiss');
  function fechar(){
    PWA_UPDATE_STATE.dismissed = true;
    banner.classList.add('hidden');
  }
  if (laterBtn) laterBtn.addEventListener('click', fechar);
  if (dismissBtn) dismissBtn.addEventListener('click', fechar);
  if (nowBtn) nowBtn.addEventListener('click', function(){
    var w = PWA_UPDATE_STATE.worker;
    if (!w){ location.reload(); return; }
    nowBtn.disabled = true;
    nowBtn.textContent = 'A atualizar…';
    try{ w.postMessage('SKIP_WAITING'); } catch (e){ location.reload(); }
  });
}
function pwaEnsureUpdateBanner_(){
  var banner = document.getElementById('pwa-update-banner');
  if (banner){
    pwaBindUpdateBannerUi_(banner);
    return banner;
  }
  if (!document.body) return null;
  var wrap = document.getElementById('pwa-banners');
  if (!wrap){
    wrap = document.createElement('div');
    wrap.id = 'pwa-banners';
    wrap.className = 'pwa-banners';
    wrap.setAttribute('aria-live', 'polite');
    document.body.appendChild(wrap);
  }
  banner = document.createElement('div');
  banner.id = 'pwa-update-banner';
  banner.className = 'pwa-banner pwa-update hidden';
  banner.setAttribute('role', 'status');
  var hexiBadge = (typeof HEXI_SVG_INNER === 'string')
    ? ('<span class="hexi-avatar pwa-hexi" data-hexi-poke data-mood="welcome" aria-hidden="true">' + HEXI_SVG_INNER + '</span>')
    : '';
  banner.innerHTML =
    '<div class="pwa-banner-head">' +
      '<div class="pwa-banner-title-wrap">' +
        hexiBadge +
        '<span class="pwa-banner-title">Nova versão disponível</span>' +
        '<span class="pwa-ver-badge hidden" id="pwa-update-ver"></span>' +
      '</div>' +
      '<button class="icon-btn pwa-close" id="pwa-update-later" type="button" aria-label="Atualizar mais tarde" title="Mais tarde">✕</button>' +
    '</div>' +
    '<div class="pwa-update-notes" id="pwa-update-notes"></div>' +
    '<div class="pwa-banner-actions">' +
      '<button class="btn" id="pwa-update-now" type="button">Atualizar</button>' +
      '<button class="btn secondary" id="pwa-update-dismiss" type="button">Mais tarde</button>' +
    '</div>';
  wrap.insertBefore(banner, wrap.firstChild);
  pwaBindUpdateBannerUi_(banner);
  return banner;
}
function pwaShowUpdateBanner_(worker){
  var lr = document.getElementById('landing-root');
  if (lr && !lr.classList.contains('hidden')) return;
  if (!worker || PWA_UPDATE_STATE.dismissed) return;
  PWA_UPDATE_STATE.worker = worker;
  pwaAskReleaseInfo_(worker).then(function(info){
    if (PWA_UPDATE_STATE.dismissed) return;
    var banner = pwaEnsureUpdateBanner_();
    var verEl = document.getElementById('pwa-update-ver');
    var notesEl = document.getElementById('pwa-update-notes');
    var nowBtn = document.getElementById('pwa-update-now');
    if (!banner || !notesEl) return;
    if (verEl){
      var v = info && info.versao ? String(info.versao).replace(/^cte-inventario-/i, '') : '';
      verEl.textContent = v;
      verEl.classList.toggle('hidden', !v);
    }
    notesEl.innerHTML = '';
    if (info && info.tipo === 'novidades' && Array.isArray(info.novidades) && info.novidades.length){
      var ul = document.createElement('ul');
      info.novidades.forEach(function(item){
        var li = document.createElement('li');
        li.textContent = String(item || '');
        ul.appendChild(li);
      });
      notesEl.appendChild(ul);
    } else {
      var p = document.createElement('p');
      p.style.margin = '0';
      p.textContent = (info && info.resumo) || 'Resolução de bugs e problemas técnicos.';
      notesEl.appendChild(p);
    }
    if (nowBtn){
      nowBtn.disabled = false;
      nowBtn.textContent = 'Atualizar';
    }
    banner.classList.remove('hidden');
  });
}
(function initPwaUpdateBannerUi_(){
  pwaBindUpdateBannerUi_(document.getElementById('pwa-update-banner'));
})();
(function registarServiceWorker(){
  if (!('serviceWorker' in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return; // file:// não suporta service workers
  navigator.serviceWorker.addEventListener('controllerchange', function(){
    if (PWA_UPDATE_STATE.reloading) return;
    PWA_UPDATE_STATE.reloading = true;
    location.reload();
  });
  function iniciar(){
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function(reg){
      function hasCurrentWorker_(){
        return !!(navigator.serviceWorker.controller || reg.active);
      }
      function watchInstalling_(nw){
        if (!nw || nw.__cteWatched) return;
        nw.__cteWatched = true;
        if (nw.state === 'installed' && hasCurrentWorker_()){
          pwaShowUpdateBanner_(reg.waiting || nw);
          return;
        }
        nw.addEventListener('statechange', function(){
          if (nw.state === 'installed' && hasCurrentWorker_()){
            pwaShowUpdateBanner_(reg.waiting || nw);
          }
        });
      }
      function checkWaiting_(){
        if (reg.waiting && hasCurrentWorker_()){
          pwaShowUpdateBanner_(reg.waiting);
        } else if (reg.installing){
          watchInstalling_(reg.installing);
        }
      }
      checkWaiting_();
      reg.addEventListener('updatefound', function(){
        watchInstalling_(reg.installing);
      });
      var lastCheck = 0;
      function triggerUpdate_(force){
        if (document.hidden || navigator.onLine === false) return;
        checkWaiting_();
        var now = Date.now();
        if (!force && now - lastCheck < 20000) return;
        lastCheck = now;
        reg.update().then(function(){ checkWaiting_(); }).catch(function(){});
      }
      triggerUpdate_(true);
      document.addEventListener('visibilitychange', function(){ if (!document.hidden) triggerUpdate_(false); });
      window.addEventListener('focus', function(){ triggerUpdate_(false); });
      window.addEventListener('online', function(){ triggerUpdate_(true); });
      window.addEventListener('pageshow', function(ev){ triggerUpdate_(!!(ev && ev.persisted)); });
    }).catch(function(){ /* sem PWA: a app funciona na mesma */ });
  }
  if (document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', iniciar);
  } else {
    iniciar();
  }
})();

function isOffline_(){
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}
function _call_(quiet, name, args, timeoutMs){
  if (!quiet) _beginPending();
  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, timeoutMs || API_TIMEOUT_MS) : null;
  function fim(){ if (!quiet) _endPending(); if (timer) clearTimeout(timer); }
  if (!/^https:\/\/.+/.test(API_URL)){ fim(); return Promise.reject(new Error('sem_url')); }
  if (isOffline_()){ fim(); return Promise.reject(new Error('sem_ligacao')); }
  return fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ metodo: name, args: args || [] }),
    credentials: 'omit',
    redirect: 'follow',
    cache: 'no-store',
    signal: ctrl ? ctrl.signal : undefined
  }).then(function(r){
    return r.text().then(function(txt){
      var dados = null;
      try { dados = JSON.parse(txt); } catch (e) { throw new Error('resposta_invalida'); }
      if (!dados || dados.ok !== true) throw new Error((dados && dados.error) || 'erro_api');
      // Sessão expirada no servidor: qualquer ecrã volta ao PIN / entrada, em vez de ficar a falhar em silêncio.
      if (dados.dados && dados.dados.error === 'sessao_invalida') setTimeout(function(){ sessaoInvalidaGlobal_(name); }, 0);
      return dados.dados;
    });
  }).then(function(v){ fim(); return v; }, function(e){ fim(); throw e; });
}
function sessaoInvalidaGlobal_(name){
  try{
    if (/^api_admin/.test(name)){
      var dash = document.getElementById('scr-admin-dash');
      if (adminState.token && dash && !dash.classList.contains('hidden')){
        adminState.token = '';
        clearDashSnapshot_();
        toast('Sessão expirada. Inicia sessão outra vez.');
        showAdmin('scr-admin-login');
      }
    } else if (/^api_prof/.test(name)){
      if (profState.token) profExpired_();
    } else if (/^api_kiosk/.test(name)){
      if (kioskState.token){
        kioskState.token = '';
        toast('Sessão expirada. Introduz o PIN outra vez.');
        logoutKiosk();
      }
    }
  } catch (e) { /* nunca deixa a app presa por causa deste aviso */ }
}
function gsRun(name){ return _call_(!!QUIET_[name], name, Array.prototype.slice.call(arguments, 1)); }
function gsRunQ(name){ return _call_(true, name, Array.prototype.slice.call(arguments, 1)); }
// Operações que podem demorar minutos no Apps Script (importar, comunicados, migrar PINs, cópia).
function gsRunLong_(name){ return _call_(true, name, Array.prototype.slice.call(arguments, 1), 300000); }

/* ---- identificador do dispositivo (limites de tentativas por dispositivo, no servidor) ----
 * UUID aleatório guardado neste browser; enviado como ÚLTIMO argumento das chamadas que validam PIN ou password. */
var _devIdMem = '';
var MSG_ATRASO_GLOBAL = 'Muitas tentativas na escola. Aguarda uns segundos.';
function dispositivoId_(){
  var re = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var id = '';
  try { id = localStorage.getItem('cte-dev') || ''; } catch (e) {}
  if (!re.test(id)){
    id = (_devIdMem && re.test(_devIdMem)) ? _devIdMem : novoPedidoId_();
    try { localStorage.setItem('cte-dev', id); } catch (e) {}
  }
  _devIdMem = id;
  return id;
}
// "45s", "2 min", "15 min": o tempo de espera de um bloqueio, em palavras.
function fmtEspera_(seg){
  seg = Math.max(1, Math.ceil(Number(seg) || 60));
  return seg <= 120 ? seg + 's' : Math.ceil(seg / 60) + ' min';
}
// Atraso global do servidor (sem bloqueio): avisa que a espera é normal.
function avisoAtraso_(res){ if (res && !res.ok && res.atrasoGlobal) toast(MSG_ATRASO_GLOBAL); }

// Pesquisas e filtros: o texto escrito espera 200 ms antes de refazer a tabela; selecionar numa lista é imediato.
function ligarFiltro_(el, fn, ms){
  if (!el) return;
  var t = null;
  el.addEventListener('input', function(){ clearTimeout(t); t = setTimeout(fn, ms || 200); });
  el.addEventListener('change', function(){ clearTimeout(t); fn(); });
}
function toast(msg){
  var t = document.getElementById('toast');
  if (!t) return;
  var txt = String(msg == null ? '' : msg);
  var msgEl = document.getElementById('toast-msg');
  if (msgEl) msgEl.textContent = txt;
  else t.textContent = txt;
  var hx = document.getElementById('toast-hexi');
  if (hx && typeof hexiSetMood_ === 'function'){
    var isErr = /^(erro|não|sem |indica|confirma|atenção|falhou|escolhe|já não|só tens|só há|a data)/i.test(txt.trim());
    hexiSetMood_(hx, isErr ? 'alert' : 'happy', false);
  }
  t.classList.add('show');
  clearTimeout(toast._h);
  toast._h = setTimeout(function(){ t.classList.remove('show'); }, 2800);
}

function iosMorphOpen_(el){
  if (!el) return;
  if (el._iosCloseTimer){ clearTimeout(el._iosCloseTimer); el._iosCloseTimer = 0; }
  if (el._iosCloseEnd){ el.removeEventListener('animationend', el._iosCloseEnd); el._iosCloseEnd = null; }
  el.style.transformOrigin = '';
  el.classList.remove('is-closing');
  el.classList.remove('is-open');
  el.classList.remove('hidden');
  void el.offsetWidth;
  el.classList.add('is-open');
}
function iosMorphClose_(el, onDone, ms){
  if (!el){ if (onDone) onDone(); return; }
  if (el.classList.contains('hidden')){
    el.classList.remove('is-closing');
    el.classList.remove('is-open');
    if (onDone) onDone();
    return;
  }
  var mode = '';
  try{ mode = document.documentElement.getAttribute('data-motion') || 'full'; }catch(e){}
  if (mode === 'reduced'){
    if (el._iosCloseTimer){ clearTimeout(el._iosCloseTimer); el._iosCloseTimer = 0; }
    if (el._iosCloseEnd){ el.removeEventListener('animationend', el._iosCloseEnd); el._iosCloseEnd = null; }
    el.classList.remove('is-open');
    el.classList.remove('is-closing');
    el.classList.add('hidden');
    if (onDone) onDone();
    return;
  }
  if (el.classList.contains('is-closing')) return;
  if (el._iosCloseTimer){ clearTimeout(el._iosCloseTimer); el._iosCloseTimer = 0; }
  if (el._iosCloseEnd){ el.removeEventListener('animationend', el._iosCloseEnd); el._iosCloseEnd = null; }
  el.classList.remove('is-open');
  el.classList.add('is-closing');
  var doneCalled = false;
  var finish = function(){
    if (doneCalled) return;
    doneCalled = true;
    if (el._iosCloseTimer){ clearTimeout(el._iosCloseTimer); el._iosCloseTimer = 0; }
    if (el._iosCloseEnd){ el.removeEventListener('animationend', el._iosCloseEnd); el._iosCloseEnd = null; }
    el.classList.remove('is-closing');
    el.classList.add('hidden');
    if (onDone) onDone();
  };
  el._iosCloseEnd = function(ev){
    if (ev && ev.target !== el) return;
    finish();
  };
  el.addEventListener('animationend', el._iosCloseEnd);
  var dur = mode === 'lite' ? 140 : (ms || 170);
  el._iosCloseTimer = setTimeout(finish, dur);
}

// Os erros de formulário passam a ser anunciados por leitores de ecrã quando aparecem
// (a mensagem é escrita no próprio nó, por isso role=alert é suficiente).
document.querySelectorAll('.error').forEach(function(el){
  if (!el.getAttribute('role')) el.setAttribute('role', 'alert');
});

/* ---- Modais: foco preso dentro da janela e devolvido ao sítio de origem ---- */
var _modalFocoAnterior = {};
function modalFocoGuardar_(id){
  _modalFocoAnterior[id] = document.activeElement || null;
}
function modalFocoRestaurar_(id){
  var a = _modalFocoAnterior[id]; delete _modalFocoAnterior[id];
  if (a && a.focus){ try{ a.focus(); }catch(e){} }
}
function modalFocaveis_(m){
  if (!m) return [];
  return Array.prototype.slice.call(m.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'))
    .filter(function(el){ return !el.hasAttribute('hidden') && (el.offsetWidth > 0 || el.offsetHeight > 0); });
}
document.addEventListener('keydown', function(ev){
  if (ev.key !== 'Tab') return;
  var m = document.querySelector('.em-modal:not(.hidden)');
  if (!m) return;
  var f = modalFocaveis_(m);
  if (!f.length) return;
  var primeiro = f[0], ultimo = f[f.length - 1];
  if (!m.contains(document.activeElement)){ ev.preventDefault(); primeiro.focus(); return; }
  if (ev.shiftKey && document.activeElement === primeiro){ ev.preventDefault(); ultimo.focus(); }
  else if (!ev.shiftKey && document.activeElement === ultimo){ ev.preventDefault(); primeiro.focus(); }
});

/* ============================================================
   TABELAS: botões de ação e janela de detalhes de uma linha
   Regra do projeto: nenhuma tabela tem campos de edição dentro das
   células. Para alterar seja o que for, abre-se a janela de detalhes
   da linha (primeiro botão da coluna de ações) e guarda-se lá.
   ============================================================ */
function actBtn_(glyph, title, cls, onClick){
  var b = document.createElement('button');
  b.type = 'button';
  b.className = 'act' + (cls ? ' ' + cls : '');
  b.textContent = glyph;
  b.title = title;
  b.setAttribute('aria-label', title);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}
function tableActionsCell_(tr, index){
  var td = tr.children[index];
  td.className = 'act-cell';
  td.innerHTML = '';
  var box = document.createElement('div'); box.className = 'table-actions';
  td.appendChild(box);
  return box;
}

var _rowModal = null;
function openRowModal_(cfg){
  var modal = document.getElementById('row-modal');
  if (!modal || !cfg) return;
  _rowModal = cfg;
  document.getElementById('row-modal-kicker').textContent = cfg.kicker || 'Detalhes';
  document.getElementById('row-modal-title').textContent = cfg.title || 'Detalhes';
  var sub = document.getElementById('row-modal-sub');
  sub.textContent = cfg.subtitle || '';
  sub.classList.toggle('hidden', !cfg.subtitle);

  var dl = document.getElementById('row-modal-details');
  dl.innerHTML = '';
  (cfg.details || []).forEach(function(d){
    if (!d || d.value === '' || d.value === undefined || d.value === null) return;
    var row = document.createElement('div');
    row.className = 'row-detail' + (d.wide ? ' wide' : '');
    var dt = document.createElement('dt'); dt.textContent = d.label;
    var dd = document.createElement('dd');
    if (d.html) dd.innerHTML = d.html; else dd.textContent = d.value;
    row.appendChild(dt); row.appendChild(dd);
    dl.appendChild(row);
  });
  dl.classList.toggle('hidden', !dl.children.length);

  var form = document.getElementById('row-modal-form');
  form.innerHTML = '';
  (cfg.fields || []).forEach(function(f){
    var id = 'row-modal-f-' + f.key;
    var wrap = document.createElement('div');
    if (f.half) wrap.className = 'half';
    var lab = document.createElement('label'); lab.setAttribute('for', id); lab.textContent = f.label;
    wrap.appendChild(lab);
    var el;
    if (f.type === 'select'){
      el = document.createElement('select');
      (f.options || []).forEach(function(o){
        var op = document.createElement('option'); op.value = o.value; op.textContent = o.label; el.appendChild(op);
      });
    } else if (f.type === 'textarea'){
      el = document.createElement('textarea');
      if (f.rows) el.rows = f.rows;
    } else {
      el = document.createElement('input');
      el.type = f.type || 'text';
      if (f.type === 'number'){ el.min = f.min != null ? f.min : ''; if (f.step) el.step = f.step; }
      if (f.maxlength) el.maxLength = f.maxlength;
      if (f.placeholder) el.placeholder = f.placeholder;
    }
    el.id = id;
    el.value = f.value == null ? '' : f.value;
    wrap.appendChild(el);
    form.appendChild(wrap);
  });
  form.classList.toggle('hidden', !(cfg.fields && cfg.fields.length));

  var links = document.getElementById('row-modal-links');
  links.innerHTML = '';
  (cfg.actions || []).forEach(function(a){
    if (!a) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = a.className || 'btn secondary';
    b.textContent = a.label;
    if (a.title) b.title = a.title;
    b.addEventListener('click', function(){ a.onClick(); });
    links.appendChild(b);
  });
  links.classList.toggle('hidden', !links.children.length);

  document.getElementById('row-modal-error').textContent = '';
  document.getElementById('row-modal-save').classList.toggle('hidden', !(cfg.fields && cfg.fields.length));
  document.getElementById('row-modal-save').textContent = cfg.saveLabel || 'Guardar';

  modalFocoGuardar_('row-modal');
  iosMorphOpen_(modal);
  document.body.classList.add('em-modal-open');
  var first = document.querySelector('#row-modal-form input, #row-modal-form select, #row-modal-form textarea') || document.getElementById('row-modal-close');
  if (first && first.focus){ try{ first.focus(); }catch(e){} }
}
function closeRowModal_(){
  var modal = document.getElementById('row-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  document.body.classList.remove('em-modal-open');
  _rowModal = null;
  iosMorphClose_(modal, function(){
    modalFocoRestaurar_('row-modal');
  }, 240);
}
function saveRowModal_(){
  var cfg = _rowModal;
  if (!cfg) return;
  var values = {};
  (cfg.fields || []).forEach(function(f){
    var el = document.getElementById('row-modal-f-' + f.key);
    if (!el) return;
    values[f.key] = f.type === 'number' ? Number(el.value) : el.value;
  });
  document.getElementById('row-modal-error').textContent = '';
  var fail = function(msg){ document.getElementById('row-modal-error').textContent = msg || 'Não foi possível guardar.'; };
  if (cfg.onSave) cfg.onSave(values, fail);
  else closeRowModal_();
}
(function bindRowModal_(){
  var modal = document.getElementById('row-modal');
  if (!modal) return;
  document.getElementById('row-modal-close').addEventListener('click', closeRowModal_);
  document.getElementById('row-modal-close-btn').addEventListener('click', closeRowModal_);
  document.getElementById('row-modal-save').addEventListener('click', saveRowModal_);
  modal.addEventListener('click', function(ev){ if (ev.target === modal) closeRowModal_(); });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && !modal.classList.contains('hidden')) closeRowModal_();
  });
})();

// Botão que abre a janela de detalhes: o primeiro (mais à esquerda) da coluna de ações.
function rowModalBtn_(cfg, editable){
  return actBtn_(editable ? '✎' : '🔎', editable ? 'Detalhes e edição' : 'Ver detalhes', editable ? 'primary' : '', function(){ openRowModal_(cfg); });
}

function show(id){
  var kr = document.getElementById('kiosk-root');
  if (kr) kr.classList.remove('hidden');
  var lr = document.getElementById('landing-root');
  if (lr) lr.classList.add('hidden');
  var pr = document.getElementById('prof-root');
  if (pr) pr.classList.add('hidden');
  var ar = document.getElementById('admin-root');
  if (ar) ar.classList.add('hidden');
  ['scr-loading','scr-picker','scr-pin','scr-cab-off','scr-kiosk','scr-done','scr-pc','scr-sala'].forEach(function(s){
    var el = document.getElementById(s);
    if (el) el.classList.toggle('hidden', s !== id);
  });
}
function showAdmin(id){
  var ar = document.getElementById('admin-root');
  if (ar) ar.classList.remove('hidden');
  var kr = document.getElementById('kiosk-root');
  if (kr) kr.classList.add('hidden');
  var lr = document.getElementById('landing-root');
  if (lr) lr.classList.add('hidden');
  var pr = document.getElementById('prof-root');
  if (pr) pr.classList.add('hidden');
  ['scr-admin-setup','scr-admin-login','scr-admin-dash'].forEach(function(s){
    var el = document.getElementById(s);
    if (el) el.classList.toggle('hidden', s !== id);
  });
}

function roleLabel(r){
  if (r === 'professor') return 'professor';
  if (r === 'admin') return 'administração';
  if (r === 'coordenador_junior') return 'coordenador júnior';
  if (r === 'coordenador_cte') return 'coordenação do CTE';
  return 'aluno';
}
function fold(s){ return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function unitLabel(u){ return u === 'ml' ? 'ml' : (u === 'g' ? 'g' : 'un'); }
function fmtQty(n){ var num = Number(n)||0; return (Math.round(num*100)/100).toLocaleString('pt-PT'); }
// Quantidades a 6 casas decimais (evita 0,30000000000000004). Usado nas regras do saldo.
function arredQ_(n){ return Math.round((Number(n) || 0) * 1e6) / 1e6; }
function excedeSaldo_(q, saldo){ return arredQ_(q) > arredQ_(saldo); }
function saldoNeg_(saldo){ return arredQ_(saldo) < 0; }
function semSaldo_(saldo){ return !(arredQ_(saldo) > 0); }
// Mensagem quando o servidor recusa um consumo por falta de stock (res.disponivel = saldo restante).
function msgSemSaldo_(res, unidade){
  var d = Math.max(0, Number(res && res.disponivel) || 0);
  return d > 0
    ? 'Só há ' + fmtQty(d) + ' ' + unitLabel(unidade) + ' disponíveis. Atualizei os valores.'
    : 'Já não há stock suficiente. Atualizei os valores.';
}
function ehRecusaConsumo_(res){ return !!(res && res.error === 'sem_stock' && res.disponivel !== undefined); }
function fmtDateTime(iso){
  try{ var d = new Date(iso); return d.toLocaleString('pt-PT'); } catch(e){ return iso; }
}
function funcLabel(f){ return f === 'sim' ? 'sim' : f === 'parcial' ? 'com problemas' : f === 'nao' ? 'não' : '—'; }
function tipoLabel(t){ return t === 'consumo' ? 'Consumo' : t === 'levantamento' ? 'Requisição' : t === 'reposicao' ? 'Reposição' : 'Devolução'; }

function playConfirmSound(){
  try{
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    var ctx = new Ctx();
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1320, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
    setTimeout(function(){ ctx.close && ctx.close(); }, 400);
  } catch(e){ /* silencioso se o áudio não estiver disponível */ }
  try{
    if (navigator.vibrate) navigator.vibrate(150);
  } catch(e){}
}

/* ============================================================
   ROTEAMENTO — quiosque vs administração
   (chamado no fim do ficheiro, depois de tudo estar definido)
   ============================================================ */

/* ============================================================
   QUIOSQUE
   ============================================================ */
var kioskState = { cabinetId: window.__CABINET_ID__ || '', pin: '', token: '', user: null, cabinet: null, busy: false, returnOnly: false };

var pickerCabs = [];
function fillPicker(q){
  var sel = document.getElementById('picker-select');
  sel.innerHTML = '';
  var f = fold(q).trim();
  var list = pickerCabs.filter(function(c){ return !f || fold(c.nome + ' ' + c.sala).indexOf(f) !== -1; });
  list.forEach(function(c){
    var o = document.createElement('option');
    o.value = c.id; o.textContent = c.nome + ' — ' + c.sala;
    sel.appendChild(o);
  });
  document.getElementById('picker-go').disabled = !list.length;
  document.getElementById('picker-empty').classList.toggle('hidden', !!list.length);
}
document.getElementById('picker-search').addEventListener('input', function(){ fillPicker(this.value); });

// O QR pode apontar para uma valência desativada (ou apagada): nesse caso mostra-se o aviso
// "Valência indisponível" em vez do teclado do PIN.
function showCabOff_(){
  clearAutoLogout();
  kioskState.token = ''; kioskState.user = null; kioskState.cabinet = null; kioskData = null;
  kioskState.returnOnly = false;
  kioskState.pin = '';
  pinBusy = false; setPinControls_(false); renderPinDots();
  show('scr-cab-off');
}

// Mesmo com a valência desativada, quem tem material dela em mãos pode devolvê-lo.
// Este modo só mostra as devoluções: nada de stock, pedidos ou requisições.
document.getElementById('cab-off-return').addEventListener('click', function(){
  if (!kioskState.cabinetId){ toast('Abre o QR da valência onde tens o material.'); return; }
  kioskState.returnOnly = true;
  kioskState.cabLabel = 'Devolução de material';
  goPin();
});

document.getElementById('cab-off-retry').addEventListener('click', function(){
  if (!kioskState.cabinetId){ bootKiosk(); return; }
  show('scr-loading');
  gsRun('api_getCabinetInfo', kioskState.cabinetId).then(function(info){
    if (!info){ showCabOff_(); toast('Esta valência continua indisponível.'); return; }
    kioskState.cabLabel = info.nome + ' — ' + info.sala;
    goPin();
  }).catch(function(){ showCabOff_(); toast('Erro de ligação. Tenta outra vez.'); });
});
document.getElementById('cab-off-picker').addEventListener('click', function(){
  kioskState.cabinetId = null; kioskState.cabLabel = null;
  bootKiosk();
});

function bootKiosk(){
  kioskState.returnOnly = false;
  if (kioskState.cabinetId){
    goPin(); // goPin confirma a valência em segundo plano: o teclado aparece logo
  } else {
    var noteEl = document.getElementById('picker-offline-note');
    var cacheBtn = document.getElementById('picker-cache-btn');
    var mcBoot = loadMaterialCache_();
    var mostrouCache = false;
    if (mcBoot && mcBoot.cabinets && mcBoot.cabinets.length){
      pickerCabs = mcBoot.cabinets;
      fillPicker('');
      show('scr-picker');
      mostrouCache = true;
    }
    (mostrouCache ? gsRunQ('api_getCabinets') : gsRun('api_getCabinets')).then(function(cabs){
      cacheCabinets_(cabs);
      if (noteEl) noteEl.textContent = 'Normalmente chegas aqui digitalizando o QR colado na valência. Podes também escolher manualmente:';
      if (cacheBtn) cacheBtn.classList.add('hidden');
      pickerCabs = cabs;
      fillPicker('');
      show('scr-picker');
    }).catch(function(){
      if (mostrouCache){
        if (noteEl) noteEl.textContent = isOffline_()
          ? 'Sem ligação — a mostrar valências guardadas em cache (só leitura).'
          : 'Não foi possível contactar o servidor. A mostrar valências em cache.';
        if (cacheBtn) cacheBtn.classList.toggle('hidden', !hasMaterialCache_());
        return;
      }
      var mc = loadMaterialCache_();
      if (mc && mc.cabinets && mc.cabinets.length){
        pickerCabs = mc.cabinets;
        fillPicker('');
        if (noteEl) noteEl.textContent = isOffline_()
          ? 'Sem ligação — a mostrar valências guardadas em cache (só leitura).'
          : 'Não foi possível contactar o servidor. A mostrar valências em cache.';
        if (cacheBtn) cacheBtn.classList.toggle('hidden', !hasMaterialCache_());
        show('scr-picker');
        return;
      }
      toast(isOffline_() ? 'Sem ligação e sem valências guardadas em cache.' : 'Não foi possível carregar as valências.');
    });
  }
}
document.getElementById('picker-go').addEventListener('click', function(){
  if (isOffline_()){
    toast('Sem ligação ao servidor. Usa «Ver material em cache» para consultar existências.');
    return;
  }
  kioskState.cabinetId = document.getElementById('picker-select').value;
  goPin();
});
var _pickerCacheBtn = document.getElementById('picker-cache-btn');
if (_pickerCacheBtn) _pickerCacheBtn.addEventListener('click', function(){
  var sel = document.getElementById('picker-select');
  openOfflineCacheModal_(sel && sel.value ? sel.value : '');
});

function pinHintText_(){
  return kioskState.returnOnly
    ? 'Introduz o teu PIN para veres o material que tens para devolver.'
    : 'O teu PIN pessoal identifica-te como professor ou aluno.';
}
function goPin(){
  kioskState.pin = '';
  document.getElementById('pin-error').textContent = isOffline_() ? 'Sem ligação ao servidor. Não é possível validar o PIN agora.' : '';
  document.getElementById('pin-hint').textContent = pinHintText_();
  clearInterval(pinLockInterval);
  setPinControls_(false);
  renderPinDots();
  var pinCacheBtn = document.getElementById('pin-cache-btn');
  if (pinCacheBtn) pinCacheBtn.classList.toggle('hidden', !(isOffline_() && hasMaterialCache_()));
  if (kioskState.returnOnly){
    document.getElementById('pin-cabinet-label').textContent = 'Devolução de material';
  } else if (kioskState.cabLabel){
    document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel;
  } else {
    var mcPin = loadMaterialCache_();
    var cPin = mcPin && ((mcPin.itemsByCab && mcPin.itemsByCab[kioskState.cabinetId]) ||
      (Array.isArray(mcPin.cabinets) && mcPin.cabinets.find(function(x){ return x && x.id === kioskState.cabinetId; })));
    if (cPin && cPin.nome){
      kioskState.cabLabel = cPin.nome + (cPin.sala ? ' — ' + cPin.sala : '');
      document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel;
    }
    gsRun('api_getCabinetInfo', kioskState.cabinetId).then(function(info){
      if (!info){ // valência desativada ou inexistente (ex.: desativada depois de escolhida)
        kioskState.cabLabel = null;
        showCabOff_();
        return;
      }
      cacheCabinetMeta_(info);
      kioskState.cabLabel = info.nome + ' — ' + info.sala;
      document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel;
    }).catch(function(){
      if (!kioskState.cabLabel){
        var mc = loadMaterialCache_();
        var c = mc && mc.itemsByCab && mc.itemsByCab[kioskState.cabinetId];
        if (c && c.nome){
          kioskState.cabLabel = c.nome + (c.sala ? ' — ' + c.sala : '');
          document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel;
        }
      }
    });
  }
  show('scr-pin');
  focusPin_();
}
var _pinCacheBtn = document.getElementById('pin-cache-btn');
if (_pinCacheBtn) _pinCacheBtn.addEventListener('click', function(){
  openOfflineCacheModal_(kioskState.cabinetId || '');
});

var pinInput = document.getElementById('pin-input');
var pinSubmitBtn = document.getElementById('pin-submit');
function renderPinDots(){ pinInput.value = kioskState.pin; }
pinInput.addEventListener('input', function(){
  var v = pinInput.value.replace(/\D/g, '').slice(0, 8);
  if (v !== pinInput.value) pinInput.value = v;
  kioskState.pin = v;
});
pinInput.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); submitPin(); } });
pinSubmitBtn.addEventListener('click', submitPin);
function setPinControls_(disabled){ pinInput.disabled = disabled; pinSubmitBtn.disabled = disabled; }
function focusPin_(){ try{ pinInput.focus(); }catch(e){} }

var pinBusy = false;
function setPinBusy_(b){
  pinBusy = b;
  setPinControls_(b);
  if (!b) focusPin_();
  document.getElementById('pin-hint').textContent = b ? 'A verificar…' : pinHintText_();
}
function submitPin(){
  kioskState.pin = pinInput.value.replace(/\D/g, '');
  if (kioskState.pin.length < 4){ document.getElementById('pin-error').textContent = 'PIN demasiado curto.'; return; }
  document.getElementById('pin-error').textContent = '';
  if (pinBusy) return;
  setPinBusy_(true);
  gsRun('api_kioskLogin', kioskState.pin, kioskState.cabinetId, dispositivoId_(), kioskState.returnOnly).then(function(res){
    avisoAtraso_(res);
    if (res.locked || res.inativo || !res.ok) setPinBusy_(false); // (o bloqueio por tentativas volta a desativar o teclado)
    if (res.locked){
      startPinLock(res.lockSeconds || 60);
      return;
    }
    if (res.inativo){
      document.getElementById('pin-error').textContent = 'Este utilizador está desativado. Fala com o responsável.';
      kioskState.pin = '';
      renderPinDots();
      return;
    }
    if (!res.ok){
      document.getElementById('pin-error').textContent = res.attemptsLeft
        ? 'PIN não reconhecido. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.'
        : 'PIN não reconhecido.';
      kioskState.pin = '';
      renderPinDots();
      return;
    }
    kioskState.token = res.token;
    kioskState.user = { nome: res.nome, role: res.role };
    if (res.data && res.data.ok) applyKioskData_(res.data); else loadKioskData();
  }).catch(function(){ setPinBusy_(false); document.getElementById('pin-error').textContent = 'Erro de ligação. Tenta outra vez.'; });
}

var pinLockInterval = null;
function startPinLock(seconds){
  kioskState.pin = '';
  renderPinDots();
  setPinControls_(true);
  var remaining = seconds;
  var hint = document.getElementById('pin-hint');
  var errorEl = document.getElementById('pin-error');
  clearInterval(pinLockInterval);
  function tick(){
    errorEl.textContent = 'Demasiadas tentativas erradas. Tenta outra vez daqui a ' + fmtEspera_(remaining) + '.';
    hint.textContent = '';
    remaining--;
    if (remaining < 0){
      clearInterval(pinLockInterval);
      errorEl.textContent = '';
      hint.textContent = pinHintText_();
      setPinControls_(false);
      focusPin_();
    }
  }
  tick();
  pinLockInterval = setInterval(tick, 1000);
}

function loadKioskData(){
  var metodo = kioskState.returnOnly ? 'api_kioskDevolucaoDados' : 'api_kioskData';
  gsRun(metodo, kioskState.token).then(applyKioskData_).catch(function(){ toast('Erro de ligação.'); setPinBusy_(false); resetDoneBtn_(); });
}
function applyKioskData_(data){
    resetDoneBtn_();
    if (!data.ok){
      if (data.error === 'armario_indisponivel'){ // a valência foi desativada durante a sessão
        kioskState.token = ''; kioskState.cabLabel = null;
        showCabOff_(); toast('Esta valência foi desativada.'); return;
      }
      if (data.error === 'armario_nao_encontrado'){
        kioskState.token = ''; kioskState.cabLabel = null;
        showCabOff_(); toast('Esta valência já não existe.'); return;
      }
      toast('Não foi possível carregar a valência.'); setPinBusy_(false); goPin(); return;
    }
    kioskState.cabinet = data.cabinet;
    kioskData = data;
    if (!kioskState.returnOnly && data.cabinet && Array.isArray(data.items)){
      cacheCabinetItems_(data.cabinet, data.items);
    }
    document.getElementById('kiosk-cabinet-name').textContent = kioskState.returnOnly
      ? 'Devolução de material'
      : (data.cabinet.nome + ' — ' + data.cabinet.sala);
    document.getElementById('kiosk-user-line').textContent = 'Olá, ' + data.user.nome + ' (' + roleLabel(data.user.role) + ')';
    setPinBusy_(false);
    if (typeof renderKioskHexi_ === 'function') renderKioskHexi_(true);
    if (kioskState.returnOnly) showKioskReturnOnly_(); else showChoice();
    show('scr-kiosk');
    resetAutoLogout();
    if (typeof hexiMaybeIntro_ === 'function') hexiMaybeIntro_('kiosk', data.user && data.user.nome);
}
function refreshKioskBg_(){
  var metodo = kioskState.returnOnly ? 'api_kioskDevolucaoDados' : 'api_kioskData';
  gsRunQ(metodo, kioskState.token).then(function(data){
    if (!data || !data.ok || !kioskState.token) return;
    kioskData = data;
    if (document.getElementById('scr-kiosk').classList.contains('hidden')) return;
    if (typeof renderKioskHexi_ === 'function') renderKioskHexi_(false);
    if (kioskState.returnOnly){ renderReturnItems(); renderReturnedToday_(); }
    else if (!document.getElementById('kiosk-choice').classList.contains('hidden')) renderKioskNotices_();
  }).catch(function(){});
}
function continueKiosk_(){
  clearTimeout(doAction._t);
  resetDoneBtn_();
  if (!kioskState.token) return;
  if (!kioskData){ loadKioskData(); return; }
  if (typeof renderKioskHexi_ === 'function') renderKioskHexi_(false);
  if (kioskState.returnOnly) showKioskReturnOnly_(); else showChoice();
  show('scr-kiosk');
  resetAutoLogout();
  refreshKioskBg_();
}
function resetDoneBtn_(){
  var b = document.getElementById('done-continue');
  b.disabled = false; b.textContent = 'Fazer outro movimento';
}

var kioskData = null;

function isProfKiosk_(){ return !!(kioskState.user && kioskState.user.role === 'professor'); }
function kioskOverdueItems_(){
  return (kioskData && kioskData.holdings || []).filter(function(h){ return h.atraso; });
}
function renderKioskOverdueAlert_(){
  var box = document.getElementById('kiosk-overdue-alert');
  var inline = document.getElementById('kiosk-req-overdue-hint');
  var retBtn = document.getElementById('btn-go-return');
  var late = kioskOverdueItems_();
  if (retBtn){
    retBtn.textContent = late.length
      ? ('↩️ Devolvidos (' + late.length + ' em atraso)')
      : '↩️ Devolvidos';
  }
  if (box){
    box.innerHTML = '';
    if (!late.length){
      box.classList.add('hidden');
    } else {
      var t = document.createElement('p'); t.className = 'kiosk-overdue-title';
      t.textContent = '⚠️ Tens ' + late.length + ' ' + (late.length === 1 ? 'item em atraso' : 'itens em atraso') + ' nesta valência';
      var sub = document.createElement('p'); sub.className = 'kiosk-overdue-sub';
      sub.textContent = 'Devolve este material primeiro antes de fazer novas requisições:';
      var ul = document.createElement('ul'); ul.className = 'kiosk-overdue-list';
      late.forEach(function(h){
        var li = document.createElement('li');
        var b = document.createElement('b');
        b.textContent = fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '"';
        li.appendChild(b);
        if (h.prazo) li.appendChild(document.createTextNode(' — prazo excedido (' + fmtPrazo_(h.prazo) + ')'));
        ul.appendChild(li);
      });
      var cta = document.createElement('button');
      cta.type = 'button'; cta.className = 'btn amber block kiosk-overdue-cta';
      cta.textContent = '↩️ Devolver material em atraso agora';
      cta.addEventListener('click', showReturnView);
      box.appendChild(t); box.appendChild(sub); box.appendChild(ul); box.appendChild(cta);
      box.classList.remove('hidden');
    }
  }
  if (inline){
    inline.innerHTML = '';
    if (!late.length){
      inline.classList.add('hidden');
    } else {
      var span = document.createElement('span');
      span.textContent = '⏰ Atenção: tens ' + late.length + ' ' + (late.length === 1 ? 'item em atraso' : 'itens em atraso') + ' por devolver.';
      var goRet = document.createElement('button');
      goRet.type = 'button'; goRet.className = 'btn amber';
      goRet.textContent = 'Ver devoluções';
      goRet.addEventListener('click', showReturnView);
      inline.appendChild(span); inline.appendChild(goRet);
      inline.classList.remove('hidden');
    }
  }
}
function showChoice(){
  renderKioskNotices_();
  document.getElementById('btn-go-prof').classList.toggle('hidden', !(isProfKiosk_() && kioskData && kioskData.appUrl));
  document.getElementById('kiosk-choice').classList.remove('hidden');
  document.getElementById('kiosk-request').classList.add('hidden');
  document.getElementById('kiosk-return').classList.add('hidden');
  document.getElementById('request-back').classList.remove('hidden');
  document.getElementById('return-back').classList.remove('hidden');
}

// Ecrã de quem só pode devolver (valência desativada): sem escolha, sem requisição.
function showKioskReturnOnly_(){
  document.getElementById('kiosk-choice').classList.add('hidden');
  document.getElementById('kiosk-request').classList.add('hidden');
  document.getElementById('kiosk-return').classList.remove('hidden');
  document.getElementById('request-back').classList.add('hidden');
  document.getElementById('return-back').classList.add('hidden');
  renderReturnItems();
  renderReturnedToday_();
}

function showRequestView(){
  renderKioskOverdueAlert_();
  document.getElementById('kiosk-choice').classList.add('hidden');
  document.getElementById('kiosk-return').classList.add('hidden');
  document.getElementById('kiosk-request').classList.remove('hidden');
  document.getElementById('kiosk-search').value = '';
  renderRequestItems();
}

function showReturnView(){
  document.getElementById('kiosk-choice').classList.add('hidden');
  document.getElementById('kiosk-request').classList.add('hidden');
  document.getElementById('kiosk-return').classList.remove('hidden');
  renderReturnItems();
  renderReturnedToday_();
}

document.getElementById('btn-go-request').addEventListener('click', showRequestView);
document.getElementById('btn-go-prof').addEventListener('click', function(){ if (kioskData && kioskData.appUrl) window.open(kioskData.appUrl + '?prof=1', '_top'); });
document.getElementById('btn-go-return').addEventListener('click', showReturnView);
document.getElementById('request-back').addEventListener('click', showChoice);
document.getElementById('return-back').addEventListener('click', showChoice);

function renderRequestItems(){
  var itemsWrap = document.getElementById('kiosk-request-items');
  itemsWrap.innerHTML = '';
  var items = kioskData.items || [];
  if (!items.length){
    itemsWrap.appendChild(typeof hexiEmptyBlock_ === 'function'
      ? hexiEmptyBlock_('empty', 'Sem material por aqui', 'Esta valência ainda não tem itens configurados.')
      : Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Esta valência ainda não tem itens configurados.' }));
    return;
  }
  items.forEach(function(it){
    var card = document.createElement('div');
    card.className = 'item-card';
    card.dataset.search = fold(it.nome);
    var low = it.categoria === 'consumivel' ? false : it.saldo <= 0;
    card.innerHTML =
      '<div class="row1"><b></b><span class="badge cat"></span></div>' +
      '<div class="saldo"></div>';
    card.querySelector('b').textContent = it.nome;
    card.querySelector('.badge.cat').textContent = it.categoria === 'consumivel' ? 'consumível' : 'equipamento';
    card.querySelector('.saldo').textContent = 'Disponível: ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + (it.indisponivel > 0 ? ' · ' + fmtQty(it.indisponivel) + ' indisponível (danificado)' : '');

    if (it.categoria === 'consumivel'){
      var qr = document.createElement('div');
      qr.className = 'qty-row';
      var input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.step = (it.unidade === 'un' ? '1' : 'any'); input.placeholder = 'Quantidade (' + unitLabel(it.unidade) + ')';
      var btn = document.createElement('button');
      btn.className = 'btn'; btn.type = 'button'; btn.textContent = 'Registar consumo';
      var semStockC = semSaldo_(it.saldo);
      input.max = String(Math.max(0, arredQ_(it.saldo))); // só indica o limite; não bloqueia a escrita
      input.disabled = semStockC; btn.disabled = semStockC;
      btn.addEventListener('click', function(){
        var q = Number(input.value);
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        if (excedeSaldo_(q, it.saldo)){ toast('Só há ' + fmtQty(Math.max(0, it.saldo)) + ' ' + unitLabel(it.unidade) + ' disponíveis.'); return; }
        doAction('api_registerConsumo', it.id, q, 'Registaste ' + fmtQty(q) + ' ' + unitLabel(it.unidade) + ' de "' + it.nome + '".', it.unidade);
      });
      qr.appendChild(input); qr.appendChild(btn);
      card.appendChild(qr);
      if (semStockC){ var wC = document.createElement('p'); wC.className = 'muted'; wC.textContent = 'Sem stock disponível de momento.'; card.appendChild(wC); }
    } else {
      var slots = kioskData.slots || [];
      var prazoWrap = document.createElement('div');
      prazoWrap.style.marginTop = '8px';
      var prazoLab = document.createElement('label');
      prazoLab.textContent = 'Devolver até (' + (kioskData.slotDay || 'hoje') + ')';
      var prazoSel = document.createElement('select');
      // só períodos que ainda não passaram; sugestão = fim do bloco de 90 minutos em curso (às 08:50 → 10:00)
      var live = slots.filter(function(s){ return new Date(s.iso).getTime() > Date.now(); });
      if (!live.length) live = slots;
      var def = live.filter(function(s){ return /fim da aula/.test(s.label); })[0] || live[0];
      live.forEach(function(s){ var o = document.createElement('option'); o.value = s.iso; o.textContent = s.label + (def && s.iso === def.iso ? '  ·  sugerido' : ''); prazoSel.appendChild(o); });
      if (def) prazoSel.value = def.iso;
      prazoSel.disabled = it.saldo <= 0;
      prazoWrap.appendChild(prazoLab); prazoWrap.appendChild(prazoSel);
      // professores: também no quiosque podem requisitar vários dias, sem limite e sem pedido
      var diasIn = null;
      if (isProfKiosk_()){
        var oD = document.createElement('option'); oD.value = 'dias'; oD.textContent = 'Vários dias…'; prazoSel.appendChild(oD);
        var diasWrap = document.createElement('div'); diasWrap.className = 'hidden';
        var diasLab = document.createElement('label'); diasLab.textContent = 'Durante quantos dias? (devolves no fim do dia escolar do último dia)';
        diasIn = document.createElement('input'); diasIn.type = 'number'; diasIn.min = '1'; diasIn.max = '365'; diasIn.step = '1'; diasIn.value = '2';
        diasWrap.appendChild(diasLab); diasWrap.appendChild(diasIn);
        prazoSel.addEventListener('change', function(){ diasWrap.classList.toggle('hidden', prazoSel.value !== 'dias'); });
        prazoWrap.appendChild(diasWrap);
      }
      card.appendChild(prazoWrap);

      var qtyRow2 = document.createElement('div');
      qtyRow2.className = 'qty-row';
      var qInput = document.createElement('input');
      qInput.type = 'number'; qInput.min = '1'; qInput.step = '1';
      qInput.max = String(Math.max(Math.floor(it.saldo), 0));
      qInput.placeholder = 'Quantidade (un)';
      qInput.value = it.saldo > 0 ? '1' : '';
      qInput.disabled = it.saldo <= 0;
      var qBtn = document.createElement('button');
      qBtn.className = 'btn'; qBtn.type = 'button'; qBtn.textContent = 'Requisitar';
      qBtn.disabled = it.saldo <= 0;
      qBtn.addEventListener('click', function(){
        var q = Math.floor(Number(qInput.value));
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        if (q > it.saldo){ toast('Só há ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + ' disponível.'); return; }
        if (!prazoSel.value){ toast('Escolhe até quando precisas do equipamento.'); return; }
        var dias = 0, prazoV = prazoSel.value;
        if (prazoV === 'dias'){
          dias = Math.floor(Number(diasIn.value)); prazoV = '';
          if (!dias || dias < 1 || dias > 365){ toast('Indica um número de dias entre 1 e 365.'); return; }
        }
        doActionWithFlag('api_registerLevantamento', it.id, q, prazoV,
          'Requisitaste ' + fmtQty(q) + ' ' + unitLabel(it.unidade) + ' de "' + it.nome + '". ' + (dias ? 'Devolve no fim do dia escolar, daqui a ' + dias + ' dia' + (dias === 1 ? '' : 's') + '.' : 'Devolve até ' + fmtPrazo_(prazoV) + '.'),
          dias || null);
      });
      qtyRow2.appendChild(qInput); qtyRow2.appendChild(qBtn);
      card.appendChild(qtyRow2);

      // mais do que o dia escolar: pedido ao responsável, a dizer por quantos dias
      var moreBtn = document.createElement('button');
      moreBtn.className = 'btn secondary'; moreBtn.type = 'button'; moreBtn.textContent = 'Preciso de mais tempo…';
      moreBtn.style.marginTop = '10px'; moreBtn.disabled = it.saldo <= 0;
      var loanForm = document.createElement('div');
      loanForm.className = 'loan-form hidden';
      loanForm.innerHTML =
        '<p class="muted" style="margin:0 0 4px">Cada requisição vai, no máximo, até ao fim do dia escolar. Para ficar com o equipamento mais tempo, o responsável tem de aceitar o pedido.</p>' +
        '<label>Durante quantos dias?</label><input type="number" class="loan-dias" min="2" max="30" step="1" value="2">' +
        '<label>Motivo do pedido</label><textarea class="loan-motivo" rows="2" maxlength="300" placeholder="ex.: projeto de robótica da turma"></textarea>' +
        '<button class="btn block loan-send" type="button">Enviar pedido ao responsável</button>';
      moreBtn.addEventListener('click', function(){ loanForm.classList.toggle('hidden'); });
      loanForm.querySelector('.loan-send').addEventListener('click', function(){
        var q = Math.floor(Number(qInput.value));
        var dias = Math.floor(Number(loanForm.querySelector('.loan-dias').value));
        var motivo = loanForm.querySelector('.loan-motivo').value.trim();
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        if (q > it.saldo){ toast('Só há ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + ' disponível.'); return; }
        if (!dias || dias < 2 || dias > 30){ toast('Indica entre 2 e 30 dias.'); return; }
        if (motivo.length < 3){ toast('Escreve o motivo do pedido.'); return; }
        if (kioskState.busy) return;
        kioskState.busy = true;
        gsRun('api_kioskPedido', kioskState.token, it.id, q, dias, motivo, novoPedidoId_()).then(handleLoanRequestResult_)
          .catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
          .then(function(){ kioskState.busy = false; });
      });
      // professores não veem o pedido de mais do que um dia (têm a área do professor, sem limite)
      if (!isProfKiosk_()){ card.appendChild(moreBtn); card.appendChild(loanForm); }
      if (low){ var w = document.createElement('p'); w.className='muted'; w.textContent='Sem stock disponível de momento.'; card.appendChild(w); }
    }

    var missWrap = document.createElement('div');
    missWrap.className = 'kiosk-missing-wrap';
    var missBtn = document.createElement('button');
    missBtn.type = 'button'; missBtn.className = 'kiosk-missing-btn';
    missBtn.textContent = '🔍 Não encontrei este item na valência';
    var missForm = document.createElement('div');
    missForm.className = 'kiosk-missing-form hidden';
    var missInp = document.createElement('input');
    missInp.type = 'text'; missInp.maxLength = 200;
    missInp.placeholder = 'Observação opcional (ex.: caixa vazia ou noutro sítio)';
    var missActs = document.createElement('div');
    missActs.className = 'kiosk-missing-actions';
    var missSend = document.createElement('button');
    missSend.type = 'button'; missSend.className = 'btn amber'; missSend.textContent = 'Relatar ao responsável';
    var missCancel = document.createElement('button');
    missCancel.type = 'button'; missCancel.className = 'btn secondary'; missCancel.textContent = 'Cancelar';
    missActs.appendChild(missSend); missActs.appendChild(missCancel);
    missForm.appendChild(missInp); missForm.appendChild(missActs);

    missBtn.addEventListener('click', function(){
      if (missBtn.disabled) return;
      missForm.classList.toggle('hidden');
      if (!missForm.classList.contains('hidden')) try{ missInp.focus(); }catch(e){}
    });
    missCancel.addEventListener('click', function(){ missForm.classList.add('hidden'); });
    missSend.addEventListener('click', function(){
      if (kioskState.busy) return;
      kioskState.busy = true;
      missSend.disabled = true;
      missSend.textContent = 'A enviar…';
      kioskEnviar_('api_kioskReportMissing', [kioskState.token, it.id, missInp.value.trim()]).then(function(res){
        if (res && (res.ok || res.duplicado)){
          missForm.classList.add('hidden');
          missBtn.disabled = true;
          missBtn.classList.add('is-done');
          missBtn.textContent = '✓ Relatado ao responsável do CTE';
          playConfirmSound();
          toast('Aviso enviado ao responsável do CTE.');
          return;
        }
        if (res && res.error === 'ja_relatado'){
          missForm.classList.add('hidden');
          missBtn.disabled = true;
          missBtn.classList.add('is-done');
          missBtn.textContent = '✓ Já relatado recentemente';
          toast('Este item já foi relatado recentemente.');
          return;
        }
        if (res && res.error === 'sessao_invalida'){
          toast('Sessão expirada.');
          logoutKiosk();
          return;
        }
        toast('Não foi possível enviar o relato. Tenta outra vez.');
      }).catch(function(){
        toast('Erro de ligação. Tenta outra vez.');
      }).then(function(){
        kioskState.busy = false;
        missSend.disabled = false;
        missSend.textContent = 'Relatar ao responsável';
      });
    });

    missWrap.appendChild(missBtn);
    missWrap.appendChild(missForm);
    card.appendChild(missWrap);

    itemsWrap.appendChild(card);
  });
  applyKioskSearch_();
}
function applyKioskSearch_(){
  var q = fold(document.getElementById('kiosk-search').value).trim();
  var any = false;
  document.querySelectorAll('#kiosk-request-items .item-card').forEach(function(c){
    var show = !q || (c.dataset.search || '').indexOf(q) !== -1;
    c.style.display = show ? '' : 'none';
    if (show) any = true;
  });
  var note = document.getElementById('kiosk-search-empty');
  if (!note){
    if (typeof hexiEmptyBlock_ === 'function'){
      note = hexiEmptyBlock_('empty', 'Não encontrei nada', 'Tenta outro nome ou apaga a pesquisa para ver tudo.');
      note.id = 'kiosk-search-empty';
      note.classList.add('hidden');
    } else {
      note = document.createElement('p'); note.id = 'kiosk-search-empty'; note.className = 'muted hidden'; note.textContent = 'Nenhum material encontrado.';
    }
    document.getElementById('kiosk-request-items').appendChild(note);
  }
  var hasCards = document.querySelectorAll('#kiosk-request-items .item-card').length > 0;
  note.classList.toggle('hidden', any || !hasCards);
}
ligarFiltro_(document.getElementById('kiosk-search'), applyKioskSearch_, 120);

function renderReturnItems(){
  var wrap = document.getElementById('kiosk-return-items');
  wrap.innerHTML = '';
  var holdings = kioskData.holdings || [];
  if (!holdings.length){
    wrap.appendChild(typeof hexiEmptyBlock_ === 'function'
      ? hexiEmptyBlock_('happy', 'Tudo em dia!', 'Não tens nenhum material requisitado nesta valência.')
      : Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Não tens nenhum material requisitado nesta valência.' }));
    return;
  }
  holdings.forEach(function(h, idx){
    var row = document.createElement('div');
    row.className = 'hold-card';
    row.style.flexDirection = 'column';
    row.style.alignItems = 'stretch';

    var top = document.createElement('div');
    top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px';
    top.innerHTML = '<span><b></b> — ' + esc(fmtQty(h.qty)) + ' ' + esc(unitLabel(h.unidade)) + '</span>';
    top.querySelector('b').textContent = h.nome;
    var btn = document.createElement('button');
    btn.className = 'btn amber'; btn.type = 'button'; btn.textContent = 'Devolver';
    top.appendChild(btn);
    row.appendChild(top);
    if (h.prazo){
      var pz = document.createElement('div'); pz.className = 'muted'; pz.style.marginTop = '4px';
      pz.textContent = (h.atraso ? '⏰ Em atraso — devia ter sido devolvido até ' : 'Devolver até ') + fmtPrazo_(h.prazo);
      if (h.atraso){ pz.style.color = 'var(--danger)'; pz.style.fontWeight = '600'; }
      row.appendChild(pz);
    }

    // caixa bem visível para assinalar dano
    var dmgLabel = document.createElement('label');
    dmgLabel.className = 'dmg-toggle';
    var dmgCheck = document.createElement('input');
    dmgCheck.type = 'checkbox';
    dmgLabel.appendChild(dmgCheck);
    var dmgText = document.createElement('span');
    dmgText.textContent = '⚠️ Este equipamento está danificado / partido';
    dmgLabel.appendChild(dmgText);
    row.appendChild(dmgLabel);

    var form = makeDamageForm_('r' + idx);
    row.appendChild(form);
    dmgCheck.addEventListener('change', function(){ form.classList.toggle('hidden', !dmgCheck.checked); });

    btn.addEventListener('click', function(){
      var danificado = dmgCheck.checked;
      var detalhes = null;
      if (danificado){ detalhes = form.readDetails(); if (!detalhes) return; }
      var msg = 'Devolveste ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '"' + (danificado ? ' (assinalado como danificado — o responsável vai ser avisado).' : '.');
      doActionWithFlag('api_registerDevolucao', h.id, h.qty, danificado, msg, detalhes);
    });
    wrap.appendChild(row);
  });
}

// questionário de dano (usado ao devolver e ao assinalar depois)
function makeDamageForm_(uid){
  var form = document.createElement('div');
  form.className = 'dmg-form hidden';
  form.innerHTML =
    '<p class="dmg-title">Responde a estas perguntas (obrigatório):</p>' +
    '<label>O equipamento continua funcional?</label>' +
    '<div class="dmg-opts">' +
      '<label class="dmg-opt"><input type="radio" name="dmgf-' + uid + '" value="sim"> Sim</label>' +
      '<label class="dmg-opt"><input type="radio" name="dmgf-' + uid + '" value="parcial"> Com problemas</label>' +
      '<label class="dmg-opt"><input type="radio" name="dmgf-' + uid + '" value="nao"> Não</label>' +
    '</div>' +
    '<label>Como ficou danificado? (que parte, que dano)</label>' +
    '<textarea class="dmg-como" rows="2" maxlength="500" placeholder="ex.: o bico partiu-se; o cabo ficou cortado"></textarea>' +
    '<label>O que aconteceu?</label>' +
    '<textarea class="dmg-ocorr" rows="3" maxlength="500" placeholder="ex.: caiu da bancada durante a aula"></textarea>';
  form.readDetails = function(){
    var sel = form.querySelector('input[type=radio]:checked');
    var como = form.querySelector('.dmg-como').value.trim();
    var ocorr = form.querySelector('.dmg-ocorr').value.trim();
    if (!sel){ toast('Indica se o equipamento continua funcional.'); return null; }
    if (como.length < 3){ toast('Descreve como ficou danificado.'); return null; }
    if (ocorr.length < 3){ toast('Conta o que aconteceu.'); return null; }
    return { funcional: sel.value, como: como, ocorrencia: ocorr };
  };
  return form;
}
function fmtHora_(iso){
  try{ return new Date(iso).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }); } catch(e){ return ''; }
}
function renderReturnedToday_(){
  var wrap = document.getElementById('kiosk-returned-today');
  wrap.innerHTML = '';
  var list = (kioskData && kioskData.devolvidosHoje) || [];
  if (!list.length){
    wrap.appendChild(typeof hexiEmptyBlock_ === 'function'
      ? hexiEmptyBlock_('empty', 'Sem devoluções hoje', 'Quando devolveres material nesta valência, aparece aqui.')
      : Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Ainda não há devoluções tuas hoje nesta valência.' }));
    return;
  }
  list.forEach(function(d, idx){
    var card = document.createElement('div'); card.className = 'item-card';
    var top = document.createElement('div'); top.className = 'row1';
    var b = document.createElement('b'); b.textContent = d.itemNome + ' — ' + fmtQty(d.quantidade) + ' ' + unitLabel(d.unidade);
    top.appendChild(b);
    if (d.estado === 'danificado'){ var bd = document.createElement('span'); bd.className = 'badge low'; bd.textContent = 'danificado'; top.appendChild(bd); }
    card.appendChild(top);
    var how = d.origem === 'admin' ? 'Registado como devolvido pelo administrador' : 'Devolvido por ti';
    var info = document.createElement('div'); info.className = 'saldo';
    info.textContent = how + ' às ' + fmtHora_(d.timestamp) + (d.estado === 'danificado' ? ' · assinalado como danificado' + (d.marcadoEm ? ' às ' + fmtHora_(d.marcadoEm) : '') : '');
    card.appendChild(info);
    if (d.estado !== 'danificado'){
      var open = document.createElement('button'); open.type = 'button'; open.className = 'btn secondary'; open.style.marginTop = '8px';
      open.textContent = '⚠️ Assinalar como danificado';
      var form = makeDamageForm_('t' + idx);
      var send = document.createElement('button'); send.type = 'button'; send.className = 'btn block'; send.textContent = 'Confirmar dano';
      form.appendChild(send);
      open.addEventListener('click', function(){ form.classList.toggle('hidden'); });
      send.addEventListener('click', function(){
        var det = form.readDetails(); if (!det) return;
        gsRun('api_kioskDanoDepois', kioskState.token, d.id, det).then(handleDamageLaterResult_)
          .catch(function(){ toast('Erro de ligação. Tenta outra vez.'); });
      });
      card.appendChild(open); card.appendChild(form);
    }
    wrap.appendChild(card);
  });
}
function handleDamageLaterResult_(res){
  if (!res.ok){
    var m = { ja_danificado: 'Este equipamento já está assinalado como danificado.', fora_do_dia: 'Só podes assinalar no próprio dia da devolução.',
              nao_encontrado: 'Não encontrei esta devolução.', detalhes_em_falta: 'Preenche as perguntas sobre o dano.', utilizador_inativo: 'O teu acesso está desativado.' };
    toast(m[res.error] || 'Não foi possível registar. Tenta outra vez.');
    if (res.error === 'ja_danificado' || res.error === 'nao_encontrado') loadKioskData();
    return;
  }
  handleActionResult({ ok: true }, 'O equipamento ficou assinalado como danificado e o responsável vai ser avisado.');
  if (typeof hexiUpdateDone_ === 'function') hexiUpdateDone_('dano');
  else document.getElementById('done-msg').textContent = 'Dano registado!';
}

var KIOSK_METODOS = { api_registerConsumo: 'api_kioskConsumo', api_registerLevantamento: 'api_kioskLevantamento', api_registerDevolucao: 'api_kioskDevolucao' };

// Identificador único por gesto: se o mesmo pedido chegar duas vezes ao servidor (duplo toque,
// rede lenta, reenvio), o servidor devolve o resultado anterior em vez de registar outro movimento.
function novoPedidoId_(){
  try{ if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID(); }catch(e){}
  var a = [];
  for (var i = 0; i < 16; i++) a.push(Math.floor(Math.random() * 256));
  a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
  var h = a.map(function(b){ return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  return h.slice(0,8) + '-' + h.slice(8,12) + '-' + h.slice(12,16) + '-' + h.slice(16,20) + '-' + h.slice(20);
}

// Se o servidor estiver ocupado (muitos alunos ao mesmo tempo), repete sozinho com o MESMO pedidoId (não duplica).
function kioskEnviar_(metodo, args, ok){
  var pid = novoPedidoId_();
  function tentar(n){
    return gsRun(metodo, args.concat([pid])).then(function(res){
      if (res && res.error === 'ocupado' && n < 3){
        return new Promise(function(r){ setTimeout(r, 1000 + Math.random() * 1000); }).then(function(){ return tentar(n + 1); });
      }
      return res;
    });
  }
  return tentar(0);
}
function doAction(fnName, itemId, qty, successMsg, unidade){
  if (kioskState.busy) return;
  kioskState.busy = true;
  kioskEnviar_(KIOSK_METODOS[fnName] || fnName, [kioskState.token, itemId, qty]).then(function(res){
    if (res.ok) applyKioskOptimistic_(fnName, itemId, qty);
    handleActionResult(res, successMsg, unidade, fnName);
  }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
    .then(function(){ kioskState.busy = false; });
}

function doActionWithFlag(fnName, itemId, qty, flag, successMsg, detalhes){
  if (kioskState.busy) return;
  kioskState.busy = true;
  kioskEnviar_(KIOSK_METODOS[fnName] || fnName, [kioskState.token, itemId, qty, flag, detalhes || null]).then(function(res){
    if (res.ok) applyKioskOptimistic_(fnName, itemId, qty);
    handleActionResult(res, successMsg, null, fnName);
  }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
    .then(function(){ kioskState.busy = false; });
}

// Atualiza kioskData localmente para o ecrã seguinte já vir correto,
// sem esperar por um novo pedido ao servidor.
function applyKioskOptimistic_(fnName, itemId, qty){
  if (!kioskData) return;
  var tipoMap = { api_registerConsumo: 'consumo', api_registerLevantamento: 'levantamento', api_registerDevolucao: 'devolucao' };
  var tipo = tipoMap[fnName];
  if (!tipo) return;
  var it = kioskData.items.find(function(x){ return x.id === itemId; });
  if (it) it.saldo += (tipo === 'devolucao' ? qty : -qty);

  if (tipo === 'levantamento'){
    var h = kioskData.holdings.find(function(x){ return x.id === itemId; });
    if (h) h.qty += qty;
    else kioskData.holdings.push({ id: itemId, nome: it ? it.nome : '', unidade: it ? it.unidade : 'un', qty: qty });
  } else if (tipo === 'devolucao'){
    var h2 = kioskData.holdings.find(function(x){ return x.id === itemId; });
    if (h2){
      h2.qty -= qty;
      if (h2.qty <= 0) kioskData.holdings = kioskData.holdings.filter(function(x){ return x !== h2; });
    }
  }
}

function handleActionResult(res, successMsg, unidade, fnName){
  if (!res.ok){
    var msg = ehRecusaConsumo_(res) ? msgSemSaldo_(res, unidade)
      : res.error === 'excede_posse' ? 'Não tens essa quantidade na tua posse.'
      : res.error === 'detalhes_em_falta' ? 'Preenche as perguntas sobre o dano.'
      : res.error === 'sem_stock' ? 'Já não há equipamento suficiente disponível.'
      : res.error === 'prazo_invalido' ? 'O prazo escolhido já passou. Escolhe outro.'
      : res.error === 'reservado' ? 'Este equipamento está reservado por um professor nesse período. Escolhe um prazo mais curto.'
      : res.error === 'ocupado' ? 'O sistema está a registar outro movimento. Tenta outra vez dentro de instantes.'
      : res.error === 'item_fora_da_valencia' ? 'Este material não pertence a esta valência. Atualiza a página e tenta de novo.'
      : 'Não foi possível registar. Tenta outra vez.';
    toast(msg);
    if (res.error === 'prazo_invalido' || res.error === 'sem_stock' || res.error === 'item_fora_da_valencia') loadKioskData();
    return;
  }
  var kind = fnName === 'api_registerDevolucao' ? 'devolucao'
    : fnName === 'api_registerConsumo' ? 'consumo'
    : fnName === 'api_registerLevantamento' ? 'levantamento' : 'movimento';
  if (typeof hexiUpdateDone_ === 'function') hexiUpdateDone_(kind);
  else document.getElementById('done-msg').textContent = 'Movimento registado!';
  document.getElementById('done-sub').textContent = successMsg;
  clearAutoLogout();
  show('scr-done');
  playConfirmSound();
  clearTimeout(doAction._t);
  doAction._t = setTimeout(continueKiosk_, 6000);
}

document.getElementById('done-continue').addEventListener('click', continueKiosk_);

document.getElementById('kiosk-logout').addEventListener('click', function(){ logoutKiosk(false); });
function logoutKiosk(autoClosed){
  if (kioskState.token) gsRunQ('api_kioskLogout', kioskState.token);
  kioskState.pin = ''; kioskState.token=''; kioskState.user=null;
  clearAutoLogout();
  if (autoClosed) toast('Sessão fechada automaticamente por inatividade.');
  if (kioskState.returnOnly){
    kioskState.returnOnly = false; kioskState.cabLabel = null;
    showCabOff_();
    return;
  }
  goPin();
}

var KIOSK_IDLE_MS = 45000;
var kioskIdleTimer = null;
var kioskIdleTouchAt = 0;
function resetAutoLogout(){
  if (!kioskState.token) return;
  kioskIdleTouchAt = Date.now();
  clearAutoLogout();
  kioskIdleTimer = setTimeout(function(){
    var intro = document.getElementById('hexi-intro-modal');
    if (intro && !intro.classList.contains('hidden')){
      resetAutoLogout();
      return;
    }
    var scr = document.getElementById('scr-kiosk');
    if (scr && !scr.classList.contains('hidden') && kioskState.token){
      logoutKiosk(true);
    }
  }, KIOSK_IDLE_MS);
}
function clearAutoLogout(){
  if (kioskIdleTimer){ clearTimeout(kioskIdleTimer); kioskIdleTimer = null; }
}
['click','touchstart','keydown','input','change'].forEach(function(evt){
  document.addEventListener(evt, function(){
    var scr = document.getElementById('scr-kiosk');
    if (scr && !scr.classList.contains('hidden') && kioskState.token){
      if (Date.now() - kioskIdleTouchAt > 300) resetAutoLogout();
    }
  });
});

/* ============================================================
   ADMINISTRAÇÃO
   ============================================================ */
var adminState = { token: '' };

function bootAdmin(){
  gsRun('api_adminNeedsSetup').then(function(needs){
    if (needs) showAdmin('scr-admin-setup');
    else showAdmin('scr-admin-login');
    var el = document.getElementById(needs ? 'setup-pw1' : 'login-pw');
    if (el && el.focus) { try { el.focus(); } catch (e) {} }
  }).catch(function(){
    toast(isOffline_() ? 'Sem ligação ao servidor. A administração requer ligação à internet.' : 'Erro de ligação.');
  });
}

/* Enter submete em qualquer campo de entrada.
 * Nota: antes não havia tratamento nenhum — o Enter só "funcionava" porque o botão
 * ficava com o foco depois do primeiro clique. Agora é explícito e igual em todo o lado. */
function enterSubmete_(inputId, btnId){
  var inp = document.getElementById(inputId);
  if (!inp) return;
  inp.addEventListener('keydown', function(e){
    if (e.key !== 'Enter') return;
    e.preventDefault();
    var b = document.getElementById(btnId);
    if (b && !b.disabled) b.click();
  });
}
enterSubmete_('login-pw', 'login-submit');
enterSubmete_('setup-pw1', 'setup-submit');
enterSubmete_('setup-pw2', 'setup-submit');
enterSubmete_('settings-pw-current', 'settings-pw-submit');
enterSubmete_('settings-pw-new', 'settings-pw-submit');
enterSubmete_('settings-pw-confirm', 'settings-pw-submit');

document.getElementById('setup-submit').addEventListener('click', function(){
  var btn = this;
  var p1 = document.getElementById('setup-pw1').value.trim();
  var p2 = document.getElementById('setup-pw2').value.trim();
  var err = document.getElementById('setup-error');
  err.textContent = '';
  if (p1.length < 8){ err.textContent = 'A password tem de ter pelo menos 8 carateres.'; return; }
  if (p1 !== p2){ err.textContent = 'As passwords não coincidem.'; return; }
  btn.disabled = true; // evita dois pedidos com Enter repetido
  gsRun('api_adminSetup', p1, dispositivoId_()).then(function(res){
    if (!res.ok){ btn.disabled = false; err.textContent = 'Não foi possível definir a password.'; return; }
    adminState.token = res.token;
    enterDashboard();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});

document.getElementById('login-submit').addEventListener('click', function(){
  var btn = this;
  var pw = document.getElementById('login-pw').value.trim();
  var err = document.getElementById('login-error');
  err.textContent = '';
  if (!pw){ err.textContent = 'Escreve a password.'; return; }
  btn.disabled = true;
  gsRun('api_adminLogin', pw, dispositivoId_()).then(function(res){
    avisoAtraso_(res);
    if (!res.ok){
      btn.disabled = false;
      if (res.locked){ err.textContent = 'Demasiadas tentativas erradas. Tenta outra vez daqui a ' + fmtEspera_(res.lockSeconds || 300) + '.'; return; }
      err.textContent = res.attemptsLeft ? 'Password incorreta. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.' : 'Password incorreta.';
      return;
    }
    adminState.token = res.token;
    enterDashboard();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});

function enterDashboard(){
  document.body.classList.add('has-bottom-nav');
  showAdmin('scr-admin-dash');
  var tb = document.getElementById('theme-toggle'), slot = document.getElementById('nav-theme-slot');
  if (slot && tb.parentNode !== slot){ slot.appendChild(tb); tb.classList.add('in-menu'); }
  initNav_();
  restoreAdminNavState_();
  loadAutomation_();
  var cached = loadDashSnapshot_();
  if (cached && cached.data){
    dashCache = cached.data;
    _dashSavedAt = cached.savedAt || 0;
    renderAllAdminTabs();
    setHomeSyncState_(true, _dashSavedAt);
    refreshDashboard(true);
  } else {
    renderHomeSkeleton_();
    setHomeSyncState_(true, 0);
    refreshDashboard(false);
  }
}
var _prefetchAdminAt = 0;
// Carrega em segundo plano (escalonado) o que as Definições vão precisar.
function prefetchAdmin_(){
  if (!adminState.token) return;
  _prefetchAdminAt = Date.now();
  [loadNotifySettings_, renderNotifyLog_, loadHorarios_, loadCalendario_, loadResumos_, loadArquivo_].forEach(function(f, i){
    setTimeout(function(){ if (adminState.token) f(); }, i * 700);
  });
}

/* ==================== MODELOS DE EMAIL E ASSINATURA (admin) ==================== */

var EMAIL_MODELOS_CACHE = null;
var EMAIL_PIN_ENVELOPE = {
  assunto: 'O teu acesso ao Inventário CTE',
  intro: 'Olá, {{nome}}!\n\nFoi criado o teu acesso ao Inventário CTE (Centro Tecnológico Especializado · AgEÍlhavo).\n\nO teu PIN pessoal é:\n{{pin}}\nO PIN é pessoal — não o partilhes com ninguém.',
  assinatura: 'Coordenação CTE\nMensagem automática do Inventário CTE'
};
var EMAIL_PIN_PADRAO = {
  aluno: '**Como usar:**\n1. Lê o QR code da valência.\n2. Introduz o PIN no teclado do ecrã.\n3. Escolhe Requisitar ou Devolvidos.',
  professor: '**Como usar**\n1. Lê o QR code da valência.\n2. Introduz o PIN no teclado do ecrã.\n3. Escolhe Requisitar ou Devolvidos.\n\n**Na área do professor** (telemóvel ou computador)\nAbre {{link}} e entra com o PIN.',
  atraso: 'Olá, **{{nome}}**.\n\nTens material por devolver, já fora do prazo:\n\n{{itens}}\n\nDevolve-o assim que possível, no quiosque da valência, ou fala com o responsável se precisares de mais tempo.',
  prazo_proximo: 'Olá, **{{nome}}**.\n\nLembrete preventivo: tens material cujo prazo de devolução termina em breve:\n\n{{itens}}\n\nDevolve no quiosque da valência, na Área do Professor, ou prolonga o prazo se ainda precisares dele.',
  pedido_aceite: 'Olá, **{{nome}}**!\n\nO teu pedido de requisição prolongada foi aceite.\n\n- **Pedido:** {{quantidade}} un de "{{item}}" ({{valencia}}) durante {{dias}} dias.\n- **Devolução até:** {{prazo}}\n\n{{nota}}\n\nPodes levantar o equipamento na respetiva valência.',
  pedido_recusado: 'Olá, **{{nome}}**.\n\nNão foi possível aceitar o teu pedido de requisição prolongada.\n\n- **Pedido:** {{quantidade}} un de "{{item}}" ({{valencia}}) durante {{dias}} dias.\n\n{{nota}}',
  danificado: '{{intro}}\n\n- **Item:** {{item}}\n- **Valência:** {{valencia}} ({{sala}})\n- **Quantidade:** {{quantidade}}\n- **Devolvido por:** {{utilizador}} ({{perfil}})\n- **Data/hora:** {{data}}\n\n**Detalhes do dano**\n- **Continua funcional?** {{funcional}}\n- **Como ficou danificado:** {{como}}\n- **O que aconteceu:** {{ocorrencia}}'
};

var EMAIL_TIPOS_META = {
  aluno: {
    tab: 'PIN — Aluno',
    plural: 'alunos (PIN)',
    pinIntro: true,
    vars: ['{{nome}}', '{{link}}', '{{perfil}}'],
    assuntoPadrao: 'O teu acesso ao Inventário CTE'
  },
  professor: {
    tab: 'PIN — Professor',
    plural: 'professores (PIN)',
    pinIntro: true,
    vars: ['{{nome}}', '{{link}}', '{{perfil}}'],
    assuntoPadrao: 'O teu acesso ao Inventário CTE'
  },
  atraso: {
    tab: 'Material em atraso',
    plural: 'avisos de material em atraso',
    pinIntro: false,
    vars: ['{{nome}}', '{{itens}}', '{{link}}'],
    assuntoPadrao: '⏰ Material em atraso — Inventário CTE'
  },
  prazo_proximo: {
    tab: 'Aviso preventivo',
    plural: 'avisos preventivos de prazo',
    pinIntro: false,
    vars: ['{{nome}}', '{{itens}}', '{{link}}'],
    assuntoPadrao: '⏳ Prazo de devolução a terminar — Inventário CTE'
  },
  pedido_aceite: {
    tab: 'Pedido aceite',
    plural: 'pedidos aceites',
    pinIntro: false,
    vars: ['{{nome}}', '{{item}}', '{{valencia}}', '{{quantidade}}', '{{dias}}', '{{prazo}}', '{{nota}}'],
    assuntoPadrao: '✅ O teu pedido foi aceite — {{item}}'
  },
  pedido_recusado: {
    tab: 'Pedido recusado',
    plural: 'pedidos recusados',
    pinIntro: false,
    vars: ['{{nome}}', '{{item}}', '{{valencia}}', '{{quantidade}}', '{{dias}}', '{{nota}}'],
    assuntoPadrao: '❌ O teu pedido foi recusado — {{item}}'
  },
  danificado: {
    tab: 'Dano registado',
    plural: 'avisos de equipamento danificado',
    pinIntro: false,
    vars: ['{{intro}}', '{{item}}', '{{valencia}}', '{{sala}}', '{{quantidade}}', '{{utilizador}}', '{{perfil}}', '{{data}}', '{{funcional}}', '{{estado_curto}}', '{{como}}', '{{ocorrencia}}'],
    assuntoPadrao: '⚠️ Equipamento danificado — {{item}}{{estado_curto}}'
  }
};
var EMAIL_TIPOS_ORDEM = ['aluno', 'professor', 'atraso', 'prazo_proximo', 'pedido_aceite', 'pedido_recusado', 'danificado'];

// Estado do editor: rascunho independente para cada um dos 7 tipos.
var EMAIL_UI = (function(){
  var drafts = {}, baseline = {}, status = {}, saving = {}, error = {};
  EMAIL_TIPOS_ORDEM.forEach(function(t){
    drafts[t] = null; baseline[t] = null; status[t] = 'saved'; saving[t] = false; error[t] = '';
  });
  return { tipo: 'aluno', drafts: drafts, baseline: baseline, status: status, saving: saving, error: error, lastInputId: 'em-corpo', sigBound: false };
})();

function emailEnvelope_(){
  var e = (EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.envelope) || {};
  return {
    assunto: e.assunto || EMAIL_PIN_ENVELOPE.assunto,
    intro: e.intro || EMAIL_PIN_ENVELOPE.intro,
    assinatura: (EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.assinatura) || e.assinatura || EMAIL_PIN_ENVELOPE.assinatura,
    introHtml: e.introHtml || '',
    assinaturaHtml: e.assinaturaHtml || ''
  };
}
function emailPadraoAssunto_(tipo){
  var a = EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.assuntosPadrao && EMAIL_MODELOS_CACHE.assuntosPadrao[tipo];
  if (typeof a === 'string' && a.trim()) return a;
  var meta = EMAIL_TIPOS_META[tipo] || EMAIL_TIPOS_META.aluno;
  return meta.assuntoPadrao || EMAIL_PIN_ENVELOPE.assunto;
}
function emailPadraoCorpo_(tipo){
  var p = EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.padroes && EMAIL_MODELOS_CACHE.padroes[tipo];
  if (typeof p === 'string' && p.trim()) return p;
  if (p && typeof p === 'object'){
    var t = p.corpoVariavel || p.corpoPadrao || p.corpo || '';
    if (t) return t;
  }
  return EMAIL_PIN_PADRAO[tipo] || EMAIL_PIN_PADRAO.aluno;
}

function esc(s){ return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function safeHttpUrl_(u){
  var s = String(u || '').trim();
  return /^https?:\/\/\S+$/i.test(s) ? s : '';
}
function sanitizeEmailHtml_(raw){
  var html = String(raw || '');
  if (!html) return '';
  if (typeof DOMParser !== 'function') return esc(html);
  try{
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var blocked = doc.querySelectorAll('script,iframe,object,embed,applet,meta,base,link,form,input,button,textarea,select,svg,math');
    for (var i = 0; i < blocked.length; i++){
      if (blocked[i].parentNode) blocked[i].parentNode.removeChild(blocked[i]);
    }
    var all = doc.body.querySelectorAll('*');
    for (var j = 0; j < all.length; j++){
      var el = all[j];
      var attrs = Array.prototype.slice.call(el.attributes);
      for (var k = 0; k < attrs.length; k++){
        var name = attrs[k].name.toLowerCase();
        var val = String(attrs[k].value || '').trim();
        if (name.indexOf('on') === 0 || name === 'srcdoc' || name === 'formaction'){
          el.removeAttribute(attrs[k].name);
        } else if ((name === 'href' || name === 'src' || name === 'action' || name === 'background') && val){
          if (/^(javascript|vbscript|data):/i.test(val) || !/^(https?:\/\/|mailto:|#)/i.test(val)){
            el.removeAttribute(attrs[k].name);
          } else if (name === 'href' && el.tagName === 'A'){
            el.setAttribute('rel', 'noopener noreferrer');
          }
        }
      }
    }
    return doc.body.innerHTML;
  }catch(e){
    return esc(html);
  }
}
function emailModeloBodyPre_(corpo){
  var t = String(corpo || '').replace(/\s+/g,' ').trim();
  return esc(t.length > 90 ? t.slice(0,90)+'…' : t || '(sem conteúdo específico)');
}
function emMeta_(tipo){ return EMAIL_TIPOS_META[tipo] || EMAIL_TIPOS_META.aluno; }
function emTipoLabel_(tipo){ return emMeta_(tipo).plural; }
function emTabLabel_(tipo){ return emMeta_(tipo).tab; }
function emEhPin_(tipo){ return !!emMeta_(tipo).pinIntro; }
function emClone_(d){
  if (!d) return null;
  return { id: d.id || '', nome: d.nome || '', assunto: d.assunto || '', corpo: d.corpo || '', novo: !!d.novo };
}
function emSameDraft_(a, b){
  if (!a || !b) return false;
  return a.id === b.id && a.nome === b.nome && a.assunto === b.assunto && a.corpo === b.corpo && !!a.novo === !!b.novo;
}
function emSelectedId_(tipo){
  var c = EMAIL_MODELOS_CACHE || {};
  if (c.selecoes && c.selecoes[tipo]) return c.selecoes[tipo];
  if (tipo === 'professor') return c.selProfessor || 'padrao';
  if (tipo === 'aluno') return c.selAluno || 'padrao';
  return 'padrao';
}
function emModelsOf_(tipo){
  return ((EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.modelos) || []).filter(function(m){ return m.tipo === tipo; });
}
function emFindModel_(tipo, id){
  var found = null;
  emModelsOf_(tipo).forEach(function(m){ if (m.id === id) found = m; });
  return found;
}
function emDraftFromServer_(tipo){
  var id = emSelectedId_(tipo);
  var m = id !== 'padrao' ? emFindModel_(tipo, id) : null;
  var defAssunto = emailPadraoAssunto_(tipo);
  if (m){
    return {
      id: m.id,
      nome: m.nome || '',
      assunto: m.assunto || defAssunto,
      corpo: m.corpoVariavel !== undefined ? (m.corpoVariavel || '') : (m.corpo || ''),
      novo: false
    };
  }
  return {
    id: '',
    nome: '',
    assunto: defAssunto,
    corpo: emailPadraoCorpo_(tipo),
    novo: false
  };
}
function emSyncDrafts_(){
  EMAIL_TIPOS_ORDEM.forEach(function(tipo){
    if (!EMAIL_UI.drafts[tipo] || EMAIL_UI.status[tipo] === 'saved'){
      var base = emDraftFromServer_(tipo);
      EMAIL_UI.baseline[tipo] = emClone_(base);
      EMAIL_UI.drafts[tipo] = emClone_(base);
      EMAIL_UI.status[tipo] = 'saved';
      EMAIL_UI.error[tipo] = '';
    }
  });
}
function emNewName_(tipo){
  var base = 'Modelo · ' + emTabLabel_(tipo);
  var used = {};
  emModelsOf_(tipo).forEach(function(m){ used[String(m.nome || '').toLowerCase()] = true; });
  if (!used[base.toLowerCase()]) return base;
  var i = 2;
  while (used[(base + ' (' + i + ')').toLowerCase()]) i++;
  return base + ' (' + i + ')';
}
function emErrorText_(code){
  var map = {
    nome_invalido: 'O nome do modelo é inválido.',
    assunto_invalido: 'O assunto está vazio ou tem mais de 150 caracteres.',
    corpo_invalido: 'O conteúdo é obrigatório para avisos e não pode ter mais de 5000 caracteres.',
    limite_modelos: 'Atingiste o limite de modelos guardados.',
    tipo_invalido: 'O tipo de e-mail é inválido.',
    assinatura_invalida: 'A assinatura não pode ter mais de 500 caracteres.',
    nao_encontrado: 'O modelo já não existe. Atualiza a página.',
    sessao_invalida: 'Sessão expirada. Inicia sessão novamente.',
    sem_url: 'Falta configurar o endereço da aplicação.',
    erro_api: 'O servidor devolveu um erro. Tenta novamente.',
    resposta_invalida: 'Resposta inválida do servidor. Tenta novamente.'
  };
  return map[String(code || '')] || '';
}
function emFetchError_(err, fallback){
  var raw = String((err && err.message) || '');
  var mapped = emErrorText_(raw);
  if (mapped) return mapped;
  if (err && err.userMessage) return String(err.userMessage);
  return fallback || 'Não foi possível concluir a operação. Tenta novamente.';
}

function emStatusText_(st){
  return st === 'dirty' ? 'Alterações por guardar' : st === 'saving' ? 'A guardar…' : st === 'error' ? 'Erro' : 'Guardado';
}
function emUpdateStatus_(){
  var tipo = EMAIL_UI.tipo;
  var st = EMAIL_UI.saving[tipo] ? 'saving' : (EMAIL_UI.status[tipo] === 'error' ? 'error' : (EMAIL_UI.status[tipo] === 'dirty' ? 'dirty' : 'saved'));
  var pill = document.getElementById('em-status');
  if (pill){ pill.setAttribute('data-state', st); pill.textContent = emStatusText_(st); }
  var err = document.getElementById('em-error');
  if (err) err.textContent = EMAIL_UI.error[tipo] || '';
  var saving = !!EMAIL_UI.saving[tipo];
  ['em-save', 'em-preview', 'em-cancel'].forEach(function(id){
    var b = document.getElementById(id);
    if (b) b.disabled = saving;
  });
  var save = document.getElementById('em-save');
  if (save) save.textContent = saving ? 'A guardar…' : 'Guardar modelo';
}
function emSyncInputs_(){
  var tipo = EMAIL_UI.tipo;
  var d = EMAIL_UI.drafts[tipo];
  if (!d) return;
  var n = document.getElementById('em-nome'), a = document.getElementById('em-assunto'), c = document.getElementById('em-corpo');
  if (n) d.nome = n.value;
  if (a) d.assunto = a.value;
  if (c) d.corpo = c.value;
}
function emOnInput_(){
  var tipo = EMAIL_UI.tipo;
  var d = EMAIL_UI.drafts[tipo];
  if (!d) return;
  emSyncInputs_();
  EMAIL_UI.error[tipo] = '';
  EMAIL_UI.status[tipo] = emSameDraft_(d, EMAIL_UI.baseline[tipo]) ? 'saved' : 'dirty';
  var note = document.getElementById('em-model-note');
  if (note) note.innerHTML = emModelNote_(tipo);
  emUpdateStatus_();
}
function emFillForm_(){
  var tipo = EMAIL_UI.tipo;
  var d = EMAIL_UI.drafts[tipo];
  var n = document.getElementById('em-nome'), a = document.getElementById('em-assunto'), c = document.getElementById('em-corpo');
  if (n) n.value = d ? d.nome : '';
  if (a) a.value = d ? d.assunto : '';
  if (c) c.value = d ? d.corpo : '';
  emUpdateStatus_();
}
function emDirty_(tipo){ return EMAIL_UI.status[tipo] === 'dirty' || EMAIL_UI.status[tipo] === 'error'; }
function emValidateDraft_(d, tipo){
  var nome = String((d && d.nome) || '').trim();
  var assunto = String((d && d.assunto) || '').replace(/[\r\n]+/g, ' ').trim();
  var corpo = String((d && d.corpo) || '').trim();
  if (d && d.id && !nome) return 'Dá um nome ao modelo.';
  if (nome.length > 60) return 'O nome do modelo não pode ter mais de 60 caracteres.';
  if (!assunto) return 'Escreve o assunto do e-mail.';
  if (assunto.length > 150) return 'O assunto não pode ter mais de 150 caracteres.';
  if (!emEhPin_(tipo) && !corpo) return 'Escreve o conteúdo da mensagem.';
  if (String((d && d.corpo) || '').length > 5000) return 'O conteúdo não pode ter mais de 5000 caracteres.';
  return '';
}
function emModelNote_(tipo){
  var d = EMAIL_UI.drafts[tipo];
  if (!d) return '';
  if (d.novo) return '<b>Novo modelo ainda não guardado.</b> Ao guardar, passa a ser o modelo em uso para ' + emTipoLabel_(tipo) + '.';
  if (!d.id) return 'Estás a editar o conteúdo base (Padrão). Ao guardar, é criado um modelo próprio para ' + emTipoLabel_(tipo) + '.';
  return 'A editar «' + esc(d.nome || 'modelo') + '».';
}
function emTabBtn_(tipo){
  var active = EMAIL_UI.tipo === tipo;
  return '<button class="em-tab' + (active ? ' active' : '') + '" type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-em-tab="' + tipo + '">' +
    '<span class="em-tab-dot"></span>' +
    '<span>' + esc(emTabLabel_(tipo)) + '</span>' +
    '</button>';
}
function emIntroFallbackHtml_(){
  return '<p style="margin:0 0 14px 0">Olá, <b>Nome do destinatário</b>!</p>' +
    '<p style="margin:0 0 14px 0">Foi criado o teu acesso ao <b>Inventário CTE (Centro Tecnológico Especializado · AgEÍlhavo)</b>.</p>' +
    '<p style="margin:0 0 6px 0">O teu PIN pessoal é:</p>' +
    '<p style="margin:0 0 6px 0;font-size:36px;line-height:1.2;font-weight:bold;letter-spacing:8px;font-family:Consolas,monospace;color:#4F5BD5">4827</p>' +
    '<p style="margin:0 0 18px 0;color:#6B7280">O PIN é pessoal — não o partilhes com ninguém.</p>';
}
function emSignatureFallbackHtml_(){
  return '<p style="margin:0;padding-top:14px;border-top:1px solid #E5E7EB">' +
    '<b style="color:#1a1a1a">Coordenação CTE</b><br>' +
    '<span style="color:#8A8F98;font-size:12px">Mensagem automática do Inventário CTE</span></p>';
}
function emListHtml_(tipo){
  var modelos = emModelsOf_(tipo);
  if (!modelos.length){
    return '<p class="em-hint">Ainda não há modelos guardados para ' + emTipoLabel_(tipo) + '. Enquanto não guardares um, é usado o conteúdo base (Padrão).</p>';
  }
  var sel = emSelectedId_(tipo);
  return modelos.map(function(m){
    var emUso = m.id === sel;
    var corpo = m.corpoVariavel !== undefined ? (m.corpoVariavel || '') : (m.corpo || '');
    return '<div class="em-list-item">' +
      '<div class="em-list-main">' +
      '<div class="em-list-title"><b>' + esc(m.nome) + '</b>' + (emUso ? '<span class="em-badge">em uso</span>' : '') + '</div>' +
      '<p class="em-hint">' + esc(m.assunto || '') + ' · ' + emailModeloBodyPre_(corpo) + '</p>' +
      '</div>' +
      '<div class="em-list-actions">' +
      '<button class="btn secondary" type="button" data-em-action="abrir" data-tipo="' + tipo + '" data-id="' + esc(m.id) + '">' + (emUso ? 'Editar' : 'Usar e editar') + '</button>' +
      '<button class="btn secondary" type="button" data-em-action="preview" data-tipo="' + tipo + '" data-id="' + esc(m.id) + '">Pré-visualizar</button>' +
      '<button class="btn danger" type="button" data-em-action="eliminar" data-tipo="' + tipo + '" data-id="' + esc(m.id) + '">Eliminar</button>' +
      '</div></div>';
  }).join('');
}
function emInsertVar_(tok){
  var id = EMAIL_UI.lastInputId || 'em-corpo';
  var el = document.getElementById(id) || document.getElementById('em-corpo');
  if (!el) return;
  var ini = el.selectionStart != null ? el.selectionStart : el.value.length;
  var fim = el.selectionEnd != null ? el.selectionEnd : el.value.length;
  var val = String(el.value || '');
  el.value = val.slice(0, ini) + tok + val.slice(fim);
  var pos = ini + tok.length;
  if (el.focus) el.focus();
  if (el.setSelectionRange) el.setSelectionRange(pos, pos);
  emOnInput_();
}

function emBindSignature_(){
  if (EMAIL_UI.sigBound) return;
  var save = document.getElementById('em-sig-save'), reset = document.getElementById('em-sig-reset'), inp = document.getElementById('em-sig-input');
  if (!save || !reset || !inp) return;
  EMAIL_UI.sigBound = true;
  inp.addEventListener('input', function(){
    var err = document.getElementById('em-sig-error');
    if (err) err.textContent = '';
  });
  save.addEventListener('click', function(){
    emSaveSignature_(inp.value);
  });
  reset.addEventListener('click', function(){
    var padrao = (EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.assinaturaPadrao) || EMAIL_PIN_ENVELOPE.assinatura;
    if (!confirm('Repor a assinatura padrão em todos os e-mails?')) return;
    inp.value = padrao;
    emSaveSignature_('');
  });
}
function emSaveSignature_(texto){
  var save = document.getElementById('em-sig-save'), reset = document.getElementById('em-sig-reset'), err = document.getElementById('em-sig-error'), inp = document.getElementById('em-sig-input');
  var val = String(texto == null ? '' : texto).replace(/\r/g, '').trim();
  if (val.length > 500){
    if (err) err.textContent = 'A assinatura não pode ter mais de 500 caracteres.';
    return;
  }
  if (err) err.textContent = '';
  if (save){ save.disabled = true; save.textContent = 'A guardar…'; }
  if (reset) reset.disabled = true;
  gsRun('api_adminSaveEmailAssinatura', adminState.token, val).then(function(res){
    if (save){ save.disabled = false; save.textContent = 'Guardar assinatura'; }
    if (reset) reset.disabled = false;
    if (!res || !res.ok){
      if (err) err.textContent = emErrorText_(res && res.error) || 'Não foi possível guardar a assinatura.';
      return;
    }
    if (inp) inp.value = res.assinatura || '';
    if (EMAIL_MODELOS_CACHE){
      EMAIL_MODELOS_CACHE.assinatura = res.assinatura || '';
      if (!EMAIL_MODELOS_CACHE.envelope) EMAIL_MODELOS_CACHE.envelope = {};
      EMAIL_MODELOS_CACHE.envelope.assinatura = res.assinatura || '';
      EMAIL_MODELOS_CACHE.envelope.assinaturaHtml = res.assinaturaHtml || '';
    }
    if (CM_UI && CM_UI.info){
      CM_UI.info.assinaturaHtml = res.assinaturaHtml || '';
      cmRenderInfo_();
    }
    renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
    toast('Assinatura guardada.');
  }).catch(function(e){
    if (save){ save.disabled = false; save.textContent = 'Guardar assinatura'; }
    if (reset) reset.disabled = false;
    if (err) err.textContent = emFetchError_(e, 'Não foi possível guardar a assinatura.');
  });
}

function initEmailModelos_() {
  if (!window.__IS_ADMIN__) return;
  emBindPreviewModal_();
  emBindSignature_();
  loadEmailModelos_();
}

function loadEmailModelos_() {
  gsRun('api_adminGetEmailModelos', adminState.token).then(function(res){
    if (!res || !res.ok){ toast('Não foi possível carregar os modelos.'); return; }
    EMAIL_MODELOS_CACHE = res;
    var inp = document.getElementById('em-sig-input');
    if (inp){
      var sigTxt = res.assinatura || (res.envelope && res.envelope.assinatura) || EMAIL_PIN_ENVELOPE.assinatura;
      inp.value = sigTxt;
    }
    emSyncDrafts_();
    renderEmailModelos_(res);
  }).catch(function(){ toast('Erro ao carregar modelos.'); });
}

function renderEmailModelos_(res){
  var el = document.getElementById('email-modelos');
  if (!el) return;
  var tipo = EMAIL_UI.tipo;
  var meta = emMeta_(tipo);
  var env = emailEnvelope_();
  var sel = emSelectedId_(tipo);
  var opts = '<option value="padrao"' + (sel === 'padrao' ? ' selected' : '') + '>Padrão (conteúdo base)</option>';
  emModelsOf_(tipo).forEach(function(m){
    opts += '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(m.nome) + '</option>';
  });
  var introHtml = env.introHtml || emIntroFallbackHtml_();
  var assinaturaHtml = env.assinaturaHtml || emSignatureFallbackHtml_();
  var draftNovo = !!(EMAIL_UI.drafts[tipo] && EMAIL_UI.drafts[tipo].novo);
  var tabsHtml = EMAIL_TIPOS_ORDEM.map(emTabBtn_).join('');
  var varsHtml = (meta.vars || []).map(function(v){
    return '<button type="button" class="em-var-chip" data-em-var="' + esc(v) + '" title="Inserir variável">' + esc(v) + '</button>';
  }).join('');
  el.innerHTML =
    '<div class="em-wrap">' +
      '<div class="em-top">' +
        '<div class="em-tabs" role="tablist" aria-label="Tipo de e-mail">' + tabsHtml + '</div>' +
        '<span class="em-status" id="em-status" data-state="saved" role="status" aria-live="polite">Guardado</span>' +
      '</div>' +
      '<div class="em-modelbar">' +
        '<div class="em-modelbar-main"><label for="em-modelo-select">Modelo em uso</label><select id="em-modelo-select">' + opts + '</select></div>' +
        '<button class="btn secondary em-new" id="em-novo" type="button">Novo modelo</button>' +
      '</div>' +
      '<p class="em-hint" id="em-model-note">' + emModelNote_(tipo) + '</p>' +
      '<details class="em-name"' + (draftNovo ? ' open' : '') + '>' +
        '<summary>Nome do modelo <span class="em-hint" style="display:inline">(opcional)</span></summary>' +
        '<input id="em-nome" type="text" maxlength="60" autocomplete="off" aria-label="Nome do modelo" placeholder="ex.: ' + esc(emNewName_(tipo)) + '">' +
      '</details>' +
      '<label for="em-assunto">Assunto do e-mail</label>' +
      '<input id="em-assunto" type="text" maxlength="150" autocomplete="off" placeholder="ex.: ' + esc(emailPadraoAssunto_(tipo)) + '">' +
      '<label for="em-corpo">' + (meta.pinIntro ? 'Conteúdo específico da mensagem (opcional)' : 'Corpo da mensagem') + '</label>' +
      '<textarea id="em-corpo" rows="9" maxlength="5000" placeholder="' + (meta.pinIntro ? 'Acrescenta aqui só o que é próprio deste modelo. Podes deixar vazio.' : 'Escreve aqui o corpo do aviso…') + '"></textarea>' +
      '<div class="em-vars-row"><span class="em-hint" style="margin:0">Variáveis:</span>' + varsHtml + '</div>' +
      '<p class="em-hint">Clica numa variável acima para inserir no cursor. Formatação: <code>- </code> = lista, <code>1. </code> = lista numerada, <code>**negrito**</code>. Uma linha em branco separa parágrafos.</p>' +
      (meta.pinIntro ? (
        '<div class="em-fixed">' +
          '<div class="em-fixed-head"><span class="em-fixed-title">Introdução fixa — incluída automaticamente nos e-mails de PIN</span><span class="em-auto">Automático</span></div>' +
          '<div class="em-fixed-body"><div class="em-mail-paper">' + introHtml + '</div>' +
            '<p class="em-hint" style="margin:6px 0 0">Exemplo com nome e PIN fictícios. No envio são usados os dados reais do destinatário.</p>' +
          '</div>' +
        '</div>'
      ) : '') +
      '<div class="em-fixed">' +
        '<div class="em-fixed-head"><span class="em-fixed-title">Assinatura — configurável acima</span><span class="em-auto">Automático</span></div>' +
        '<div class="em-fixed-body"><div class="em-mail-paper em-signature">' + assinaturaHtml + '</div></div>' +
      '</div>' +
      '<div class="em-actions">' +
        '<button class="btn secondary" id="em-preview" type="button">Pré-visualizar</button>' +
        '<button class="btn" id="em-save" type="button">Guardar modelo</button>' +
        '<button class="btn secondary" id="em-cancel" type="button">Cancelar</button>' +
      '</div>' +
      '<div class="error" id="em-error" role="alert"></div>' +
      '<details class="em-models">' +
        '<summary>Modelos guardados — ' + esc(emTabLabel_(tipo)) + ' (' + emModelsOf_(tipo).length + ')</summary>' +
        '<div class="em-list">' + emListHtml_(tipo) + '</div>' +
      '</details>' +
    '</div>';
  emFillForm_();
  el.querySelectorAll('[data-em-tab]').forEach(function(b){
    b.addEventListener('click', function(){ emSwitchTab_(b.getAttribute('data-em-tab')); });
  });
  el.querySelectorAll('[data-em-var]').forEach(function(b){
    b.addEventListener('click', function(){ emInsertVar_(b.getAttribute('data-em-var')); });
  });
  var selEl = document.getElementById('em-modelo-select');
  if (selEl) selEl.addEventListener('change', function(){ emSelectModel_(selEl.value); });
  var novo = document.getElementById('em-novo');
  if (novo) novo.addEventListener('click', emNewModel_);
  var nome = document.getElementById('em-nome');
  if (nome) nome.addEventListener('input', emOnInput_);
  var assunto = document.getElementById('em-assunto');
  if (assunto){
    assunto.addEventListener('focus', function(){ EMAIL_UI.lastInputId = 'em-assunto'; });
    assunto.addEventListener('input', emOnInput_);
  }
  var corpo = document.getElementById('em-corpo');
  if (corpo){
    corpo.addEventListener('focus', function(){ EMAIL_UI.lastInputId = 'em-corpo'; });
    corpo.addEventListener('input', emOnInput_);
  }
  var prev = document.getElementById('em-preview');
  if (prev) prev.addEventListener('click', emPreview_);
  var save = document.getElementById('em-save');
  if (save) save.addEventListener('click', emSave_);
  var cancel = document.getElementById('em-cancel');
  if (cancel) cancel.addEventListener('click', emCancel_);
  el.querySelectorAll('[data-em-action]').forEach(function(b){
    b.addEventListener('click', function(){
      var act = b.getAttribute('data-em-action'), t = b.getAttribute('data-tipo'), id = b.getAttribute('data-id');
      if (act === 'abrir') emOpenModel_(t, id);
      else if (act === 'preview') emPreviewModel_(t, id);
      else if (act === 'eliminar') emDeleteModel_(t, id);
    });
  });
}

function emSwitchTab_(tipo){
  if (EMAIL_UI.tipo === tipo || !EMAIL_TIPOS_META[tipo]) return;
  emSyncInputs_();
  EMAIL_UI.tipo = tipo;
  EMAIL_UI.lastInputId = 'em-corpo';
  renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
}

function emSelectModel_(id){
  var tipo = EMAIL_UI.tipo;
  if (id === emSelectedId_(tipo)){ renderEmailModelos_(EMAIL_MODELOS_CACHE || {}); return; }
  if (emDirty_(tipo) && !confirm('Há alterações por guardar neste modelo. Descartar e mudar de modelo?')){
    renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
    return;
  }
  EMAIL_UI.drafts[tipo] = null;
  EMAIL_UI.status[tipo] = 'saved';
  EMAIL_UI.error[tipo] = '';
  gsRun('api_adminSelectEmailModelo', adminState.token, tipo, id).then(function(res){
    if (!res || !res.ok){
      toast(emErrorText_(res && res.error) || 'Não foi possível escolher o modelo.');
      loadEmailModelos_();
      return;
    }
    loadEmailModelos_();
    toast('Modelo em uso atualizado.');
  }).catch(function(err){
    toast(emFetchError_(err, 'Não foi possível escolher o modelo.'));
    loadEmailModelos_();
  });
}

function emNewModel_(){
  var tipo = EMAIL_UI.tipo;
  if (EMAIL_UI.saving[tipo]) return;
  if (emDirty_(tipo) && !confirm('Substituir as alterações atuais por um novo modelo?')) return;
  var cur = EMAIL_UI.drafts[tipo] || emDraftFromServer_(tipo);
  EMAIL_UI.drafts[tipo] = {
    id: '',
    nome: '',
    assunto: cur.assunto || emailPadraoAssunto_(tipo),
    corpo: typeof cur.corpo === 'string' ? cur.corpo : emailPadraoCorpo_(tipo),
    novo: true
  };
  EMAIL_UI.status[tipo] = 'dirty';
  EMAIL_UI.error[tipo] = '';
  renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
}

function emCancel_(){
  var tipo = EMAIL_UI.tipo;
  if (EMAIL_UI.saving[tipo]) return;
  var tinhaAlteracoes = emDirty_(tipo) || !!EMAIL_UI.error[tipo];
  if (tinhaAlteracoes && !confirm('Descartar as alterações por guardar deste modelo?')) return;
  EMAIL_UI.drafts[tipo] = emClone_(EMAIL_UI.baseline[tipo]) || emDraftFromServer_(tipo);
  EMAIL_UI.status[tipo] = 'saved';
  EMAIL_UI.error[tipo] = '';
  emFillForm_();
  if (tinhaAlteracoes) toast('Alterações descartadas.');
}

function emSave_(){
  var tipo = EMAIL_UI.tipo;
  if (EMAIL_UI.saving[tipo]) return;
  emSyncInputs_();
  var d = EMAIL_UI.drafts[tipo];
  if (!d) return;
  var problema = emValidateDraft_(d, tipo);
  if (problema){
    EMAIL_UI.status[tipo] = 'error';
    EMAIL_UI.error[tipo] = problema;
    emUpdateStatus_();
    return;
  }
  var novo = !d.id;
  var nome = d.nome || (novo ? emNewName_(tipo) : '');
  var assunto = String(d.assunto || '').replace(/[\r\n]+/g, ' ').trim();
  var payload = { nome: nome, tipo: tipo, assunto: assunto, corpoVariavel: d.corpo };
  if (d.id) payload.id = d.id;
  EMAIL_UI.saving[tipo] = true;
  EMAIL_UI.error[tipo] = '';
  emUpdateStatus_();
  var savedId = d.id;
  gsRun('api_adminSaveEmailModelo', adminState.token, payload).then(function(res){
    if (!res || !res.ok){
      var msgErro = emErrorText_(res && res.error) || 'Não foi possível guardar o modelo.';
      var e = new Error(msgErro);
      e.userMessage = msgErro;
      throw e;
    }
    savedId = res.id || savedId;
    d.id = savedId;
    d.nome = nome;
    if (novo && savedId){
      return gsRun('api_adminSelectEmailModelo', adminState.token, tipo, savedId).then(function(sel){
        if (!sel || !sel.ok){
          var msgSel = 'O modelo foi guardado, mas não foi possível ativá-lo. ' + (emErrorText_(sel && sel.error) || 'Tenta novamente.');
          var eSel = new Error(msgSel);
          eSel.userMessage = msgSel;
          throw eSel;
        }
        return savedId;
      });
    }
    return savedId;
  }).then(function(id){
    d.id = id || d.id;
    d.nome = nome;
    d.novo = false;
    EMAIL_UI.saving[tipo] = false;
    EMAIL_UI.status[tipo] = 'saved';
    EMAIL_UI.error[tipo] = '';
    EMAIL_UI.baseline[tipo] = emClone_(d);
    toast('Modelo guardado.');
    loadEmailModelos_();
  }).catch(function(err){
    EMAIL_UI.saving[tipo] = false;
    EMAIL_UI.status[tipo] = 'error';
    EMAIL_UI.error[tipo] = emFetchError_(err, 'Não foi possível guardar o modelo.');
    emUpdateStatus_();
    toast(EMAIL_UI.error[tipo]);
  });
}

function emPreview_(){
  var tipo = EMAIL_UI.tipo;
  if (EMAIL_UI.saving[tipo]) return;
  emSyncInputs_();
  var d = EMAIL_UI.drafts[tipo];
  if (!d) return;
  var problema = emValidateDraft_(d, tipo);
  if (problema){
    EMAIL_UI.status[tipo] = 'error';
    EMAIL_UI.error[tipo] = problema;
    emUpdateStatus_();
    return;
  }
  var btn = document.getElementById('em-preview');
  if (btn) btn.disabled = true;
  gsRun('api_adminPreviewEmailModelo', adminState.token, {
    tipo: tipo,
    assunto: String(d.assunto || '').replace(/[\r\n]+/g, ' ').trim(),
    corpoVariavel: d.corpo
  }).then(function(res){
    if (btn) btn.disabled = !!EMAIL_UI.saving[tipo];
    if (!res || !res.ok){
      EMAIL_UI.error[tipo] = emErrorText_(res && res.error) || 'Não foi possível pré-visualizar.';
      emUpdateStatus_();
      return;
    }
    EMAIL_UI.error[tipo] = '';
    if (EMAIL_UI.status[tipo] === 'error'){
      EMAIL_UI.status[tipo] = emSameDraft_(d, EMAIL_UI.baseline[tipo]) ? 'saved' : 'dirty';
    }
    emUpdateStatus_();
    var notaPrev = emEhPin_(tipo)
      ? 'Nome e PIN de exemplo. No envio são usados os dados reais do destinatário.'
      : 'Pré-visualização com dados fictícios. No envio são usados os dados reais da ocorrência.';
    openEmailPreviewModal_(res.assunto, res.html, notaPrev, res.rev);
  }).catch(function(err){
    if (btn) btn.disabled = false;
    EMAIL_UI.error[tipo] = emFetchError_(err, 'Não foi possível pré-visualizar.');
    emUpdateStatus_();
  });
}

function emOpenModel_(tipo, id){
  if (tipo !== EMAIL_UI.tipo){
    if (emDirty_(EMAIL_UI.tipo) && !confirm('Há alterações por guardar no outro modelo. Descartar e abrir este?')) return;
    EMAIL_UI.tipo = tipo;
  }
  if (emSelectedId_(tipo) !== id){
    var modelo = emFindModel_(tipo, id);
    if (!modelo){ toast('Modelo não encontrado.'); return; }
    if (!confirm('O modelo «' + (modelo.nome || '') + '» passa a ser o modelo em uso para ' + emTipoLabel_(tipo) + '. Continuar?')) return;
    if (emDirty_(tipo) && !confirm('Há alterações por guardar neste modelo. Descartar e abrir outro?')){
      renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
      return;
    }
    EMAIL_UI.drafts[tipo] = null;
    EMAIL_UI.status[tipo] = 'saved';
    EMAIL_UI.error[tipo] = '';
    gsRun('api_adminSelectEmailModelo', adminState.token, tipo, id).then(function(res){
      if (!res || !res.ok){
        toast(emErrorText_(res && res.error) || 'Não foi possível abrir o modelo.');
        return;
      }
      loadEmailModelos_();
    }).catch(function(err){ toast(emFetchError_(err, 'Não foi possível abrir o modelo.')); });
  } else {
    renderEmailModelos_(EMAIL_MODELOS_CACHE || {});
  }
}

function emPreviewModel_(tipo, id){
  var m = emFindModel_(tipo, id);
  if (!m){ toast('Modelo não encontrado.'); return; }
  gsRun('api_adminPreviewEmailModelo', adminState.token, {
    tipo: tipo,
    assunto: m.assunto || '',
    corpoVariavel: m.corpoVariavel !== undefined ? (m.corpoVariavel || '') : (m.corpo || '')
  }).then(function(res){
    if (!res || !res.ok){ toast(emErrorText_(res && res.error) || 'Não foi possível pré-visualizar.'); return; }
    var notaPrev = emEhPin_(tipo)
      ? 'Nome e PIN de exemplo. No envio são usados os dados reais do destinatário.'
      : 'Pré-visualização com dados fictícios. No envio são usados os dados reais da ocorrência.';
    openEmailPreviewModal_(res.assunto, res.html, notaPrev, res.rev);
  }).catch(function(err){ toast(emFetchError_(err, 'Não foi possível pré-visualizar.')); });
}

function emDeleteModel_(tipo, id){
  var m = emFindModel_(tipo, id);
  var nome = m ? m.nome : '';
  if (!confirm('Eliminar o modelo' + (nome ? ' «' + nome + '»' : '') + '? Se estiver em uso, volta ao Padrão.')) return;
  gsRun('api_adminDeleteEmailModelo', adminState.token, id).then(function(res){
    if (!res || !res.ok){ toast(emErrorText_(res && res.error) || 'Não foi possível eliminar.'); return; }
    EMAIL_TIPOS_ORDEM.forEach(function(t){
      if (EMAIL_UI.drafts[t] && EMAIL_UI.drafts[t].id === id){
        EMAIL_UI.drafts[t] = null;
        EMAIL_UI.status[t] = 'saved';
        EMAIL_UI.error[t] = '';
      }
    });
    loadEmailModelos_();
    toast('Modelo eliminado.');
  }).catch(function(err){ toast(emFetchError_(err, 'Não foi possível eliminar.')); });
}

var _emModalBound = false;
function emBindPreviewModal_(){
  if (_emModalBound) return;
  var modal = document.getElementById('em-preview-modal');
  if (!modal) return;
  _emModalBound = true;
  var close = document.getElementById('em-preview-close');
  if (close) close.addEventListener('click', closeEmailPreviewModal_);
  modal.addEventListener('click', function(ev){ if (ev.target === modal) closeEmailPreviewModal_(); });
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape' && !modal.classList.contains('hidden')) closeEmailPreviewModal_();
  });
}
function openEmailPreviewModal_(assunto, html, nota, rev){
  var modal = document.getElementById('em-preview-modal');
  if (!modal) return;
  var titulo = document.getElementById('em-preview-title');
  var body = document.getElementById('em-preview-body');
  var hint = document.getElementById('em-preview-note');
  if (titulo) titulo.textContent = assunto || 'Sem assunto';
  if (body) body.innerHTML = sanitizeEmailHtml_(html || '');
  // Nota genérica por omissão (modelos de PIN); os comunicados passam a sua própria nota.
  if (hint){
    if (rev !== CODE_REV_ESPERADA){
      // O HTML vem do servidor: se o Apps Script publicado estiver numa versão antiga,
      // as alterações ao email não aparecem. É melhor dizer isto do que parecer avaria.
      hint.textContent = '⚠️ A página e o servidor não estão na mesma versão do código (servidor: ' + (rev || 'desconhecida') + '). A pré-visualização pode estar desatualizada: publica o Code.gs numa nova versão da implantação e recarrega a página (Ctrl+F5).';
      hint.style.color = '#B45309';
      hint.style.fontWeight = '600';
    } else {
      hint.textContent = nota || 'Nome e PIN de exemplo. No envio são usados os dados reais do destinatário.';
      hint.style.color = '';
      hint.style.fontWeight = '';
    }
  }
  modalFocoGuardar_('em-preview-modal');
  iosMorphOpen_(modal);
  document.body.classList.add('em-modal-open');
  var close = document.getElementById('em-preview-close');
  if (close && close.focus) close.focus();
}
function closeEmailPreviewModal_(){
  var modal = document.getElementById('em-preview-modal');
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, function(){
    modalFocoRestaurar_('em-preview-modal');
  }, 240);
}


var ADMIN_NAV_STATE_KEY = 'cte-admin-nav-state-v1';
function saveAdminNavState_(tab, sub){
  try {
    var cur = loadAdminNavState_() || {};
    var nextTab = tab || cur.tab || activeTab_();
    var nextSub = sub !== undefined ? sub : (SUB_STATE.admin['tab-' + nextTab] || '');
    sessionStorage.setItem(ADMIN_NAV_STATE_KEY, JSON.stringify({ tab: nextTab, sub: nextSub }));
  } catch (e) {}
}
function loadAdminNavState_(){
  try {
    var raw = sessionStorage.getItem(ADMIN_NAV_STATE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function clearAdminNavState_(){
  try { sessionStorage.removeItem(ADMIN_NAV_STATE_KEY); } catch (e) {}
}
function restoreAdminNavState_(){
  var st = loadAdminNavState_();
  if (!st || !st.tab || st.tab === 'home') return;
  var btn = document.querySelector('#admin-root .tab-btn[data-tab="' + st.tab + '"]');
  if (!btn) return;
  goTab_(st.tab, st.sub || '');
}

document.querySelectorAll('#admin-root .tab-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    document.querySelectorAll('#admin-root .tab-btn').forEach(function(b){ b.classList.toggle('active', b===btn); });
    var panel = document.getElementById('tab-' + btn.dataset.tab);
    document.querySelectorAll('#admin-root .panel').forEach(function(p){ p.classList.toggle('active', p === panel); });
    var title = document.getElementById('page-title'); if (title) title.textContent = btn.dataset.label || btn.textContent.trim();
    if (btn.scrollIntoView) btn.scrollIntoView({ block: 'nearest', inline: 'center' });
    if (window.scrollTo) window.scrollTo(0, 0);
    renderSubmenu_('admin', panel);
    saveAdminNavState_(btn.dataset.tab, SUB_STATE.admin['tab-' + btn.dataset.tab] || '');
    if (_dirty && _dirty[btn.dataset.tab]) renderTab_(btn.dataset.tab);
  });
});

document.getElementById('admin-refresh-all').addEventListener('click', function(){
  refreshDashboard();
});
function adminLogout_(){
  var tok = adminState.token;
  adminState.token = '';
  dashCache = null;
  document.body.classList.remove('has-bottom-nav');
  clearDashSnapshot_();
  clearAdminNavState_();
  var rb = document.getElementById('rev-banner'); if (rb) rb.classList.add('hidden');
  var pw = document.getElementById('admin-pw');
  if (pw) pw.value = '';
  showAdmin('scr-admin-login');
  toast('Sessão terminada.');
  if (tok) gsRunQ('api_adminLogout', tok).catch(function(){});
}
var _adminLogoutBtn = document.getElementById('admin-logout');
if (_adminLogoutBtn) _adminLogoutBtn.addEventListener('click', adminLogout_);

var DASH_SNAP_KEY = 'cte-admin-dash-cache-v1';
var DASH_SNAP_MAX_AGE = 12 * 60 * 60 * 1000;
var _dashSavedAt = 0;
var _dashPrefetchDone = false;
var dashCache = null;
var _lastHistRows = []; // ids dos movimentos atualmente filtrados na tabela de histórico

function sanitizeDashForCache_(data){
  if (!data || typeof data !== 'object') return null;
  try{
    var copy = Object.assign({}, data);
    if (Array.isArray(data.users)){
      copy.users = data.users.map(function(u){
        if (!u || typeof u !== 'object') return u;
        var safe = Object.assign({}, u);
        delete safe.pin;
        return safe;
      });
    }
    return copy;
  } catch (e){ return null; }
}
function saveDashSnapshot_(data){
  try{
    var safe = sanitizeDashForCache_(data);
    if (!safe) return;
    _dashSavedAt = Date.now();
    sessionStorage.setItem(DASH_SNAP_KEY, JSON.stringify({ savedAt: _dashSavedAt, data: safe }));
  } catch (e){ /* sem espaço ou sessionStorage bloqueado */ }
}
function loadDashSnapshot_(){
  try{
    var raw = sessionStorage.getItem(DASH_SNAP_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.data || !parsed.savedAt) return null;
    if (Date.now() - parsed.savedAt > DASH_SNAP_MAX_AGE){ clearDashSnapshot_(); return null; }
    return parsed;
  } catch (e){ return null; }
}
function clearDashSnapshot_(){
  _dashSavedAt = 0;
  try{ sessionStorage.removeItem(DASH_SNAP_KEY); } catch (e){}
}
function setHomeSyncState_(loading, savedAt){
  var meta = document.getElementById('home-sync-meta');
  var btn1 = document.getElementById('home-sync-btn');
  var btn2 = document.getElementById('admin-refresh-all');
  if (btn1){ btn1.disabled = !!loading; btn1.classList.toggle('is-syncing', !!loading); btn1.textContent = loading ? 'A atualizar…' : 'Atualizar'; }
  if (btn2){ btn2.classList.toggle('is-syncing', !!loading); }
  if (!meta) return;
  if (isOffline_()){
    meta.textContent = savedAt
      ? ('Sem ligação · a mostrar dados em cache (' + fmtHora_(savedAt) + ')')
      : 'Sem ligação ao servidor';
  } else if (loading && savedAt){
    meta.textContent = 'A atualizar… (a mostrar dados de ' + fmtHora_(savedAt) + ')';
  } else if (loading){
    meta.textContent = 'A carregar dados da folha de cálculo…';
  } else if (savedAt){
    meta.textContent = 'Atualizado às ' + fmtHora_(savedAt);
  } else {
    meta.textContent = 'Pronto para sincronizar';
  }
}
function renderHomeSkeleton_(){
  var wrap = document.getElementById('home-list');
  if (!wrap) return;
  wrap.innerHTML = '<div class="home-skel-list" aria-busy="true" aria-label="A carregar pendências">' +
    '<div class="home-skel"></div><div class="home-skel short"></div><div class="home-skel"></div><div class="home-skel med"></div></div>';
}

function refreshDashboard(quiet){
  setHomeSyncState_(true, _dashSavedAt);
  (quiet ? gsRunQ : gsRun)('api_adminDashboard', adminState.token).then(function(data){
    if (!data.ok){
      clearDashSnapshot_();
      setHomeSyncState_(false, 0);
      toast('Sessão expirada. Inicia sessão outra vez.');
      showAdmin('scr-admin-login');
      return;
    }
    dashCache = data;
    saveDashSnapshot_(data);
    cacheAdminMaterials_(data.cabinets, data.items);
    setHomeSyncState_(false, _dashSavedAt);
    var rb = document.getElementById('rev-banner');
    if (rb){
      if (data.rev && data.rev !== CODE_REV_ESPERADA){
        rb.textContent = '⚠️ O servidor publicado (Google Apps Script) está numa versão diferente da página (servidor: ' + data.rev + ' · página: ' + CODE_REV_ESPERADA + '). Copia o Code.gs atualizado e publica uma nova versão para evitar erros.';
        rb.classList.remove('hidden');
      } else {
        rb.classList.add('hidden');
        rb.textContent = '';
      }
    }
    var pl = document.getElementById('prof-link'); if (pl) pl.textContent = (data.appUrl || '') + '?prof=1';
    renderAllAdminTabs();
    if (!_dashPrefetchDone){
      _dashPrefetchDone = true;
      setTimeout(prefetchAdmin_, 800);
    }
  }).catch(function(){
    setHomeSyncState_(false, _dashSavedAt);
    if (!dashCache){
      var wrap = document.getElementById('home-list');
      if (wrap) wrap.innerHTML = '<p class="muted">Não foi possível carregar os dados agora. Tenta novamente com o botão Atualizar.</p>';
    }
    toast('Erro de ligação.');
  });
}

// Só se desenha o separador que está à vista; os outros ficam "sujos" e desenham-se quando se abrem.
// Assim, apagar ou criar algo não obriga a refazer histórico, gráficos, tabelas… (muito mais rápido).
var TAB_RENDER = {
  home: function(){ renderHomeTab(); },
  cabs: function(){ renderCabsTab(dashCache); },
  users: function(){ renderUsersTab(dashCache); },
  stock: function(){ renderStockTab(); renderOutstandingTab(); },
  req: function(){ renderRequestsTab(); },
  dmg: function(){ renderDamagedTab(); renderDmgHistoryTab_(); },
  fb: function(){ renderFbTab_(); },
  rsv: function(){ renderRsvTab_(); },
  hist: function(){ renderHistTab(); },
  pcs: function(){ renderPcsTab(dashCache); },
  charts: function(){ renderChartsTab(); },
  settings: function(){ initEmailModelos_(); if (Date.now() - _prefetchAdminAt < 90000) return; loadNotifySettings_(); renderNotifyLog_(); loadResumos_(); loadArquivo_(); loadHorarios_(); loadCalendario_(); },
  comunicados: function(){ initComunicados_(); }
};
var _dirty = {};
function activeTab_(){
  var p = document.querySelector('#admin-root .panel.active');
  return p ? p.id.replace('tab-', '') : 'home';
}
function renderTab_(t){
  if (!dashCache) return;
  var f = TAB_RENDER[t];
  if (f) f();
  _dirty[t] = false;
}
function renderAllAdminTabs(skipActive){
  if (!dashCache) return;
  fillHistCabinetFilter(dashCache);
  updateNavCounters_();
  Object.keys(TAB_RENDER).forEach(function(k){ _dirty[k] = true; });
  if (!skipActive) renderTab_(activeTab_());
}

// Atualização "otimista": o ecrã muda já; se o servidor falhar, repõe-se o estado real.
function newClientId_(){
  try{ if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch(e){}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c){ var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
}
function syncDashboard_(){ refreshDashboard(true); }
function bgRun_(){
  var args = Array.prototype.slice.call(arguments);
  return gsRunQ.apply(null, args).then(function(res){
    if (!res || !res.ok){ toast('Não foi possível guardar — a repor o estado real.'); syncDashboard_(); }
    return res;
  }).catch(function(){ toast('Sem ligação — a repor o estado real.'); syncDashboard_(); });
}
function removeItemsLocal_(ids){
  var set = {}; ids.forEach(function(i){ set[i] = true; });
  dashCache.items = dashCache.items.filter(function(x){ return !set[x.id]; });
  dashCache.stock = dashCache.stock.filter(function(x){ return !set[x.id]; });
  dashCache.outstanding = (dashCache.outstanding || []).filter(function(x){ return !set[x.itemId]; });
  (dashCache.requests || []).forEach(function(r){ if (set[r.itemId] && r.estado === 'pendente'){ r.estado = 'recusado'; r.nota = 'Equipamento eliminado'; } });
}
function deleteItems_(ids, msg){
  removeItemsLocal_(ids);
  renderAllAdminTabs();
  toast(msg);
  bgRun_('api_adminDeleteItems', adminState.token, ids);
}
function confirmDeleteItems_(ids){
  var nomes = ids.map(function(id){ return (dashCache.items.filter(function(x){ return x.id === id; })[0] || {}).nome; }).filter(Boolean);
  var fora = (dashCache.outstanding || []).filter(function(o){ return ids.indexOf(o.itemId) !== -1; }).length;
  var pReq = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente' && ids.indexOf(r.itemId) !== -1; }).length;
  var msg = ids.length === 1 ? 'Eliminar o item "' + (nomes[0] || '') + '"?' : 'Eliminar ' + ids.length + ' itens?\n\n' + nomes.slice(0, 8).join(', ') + (nomes.length > 8 ? '…' : '');
  msg += '\n\nO histórico mantém-se.';
  if (fora) msg += '\nAtenção: há ' + fora + ' linha(s) de material por devolver destes itens; deixam de aparecer em "Material por devolver".';
  if (pReq) msg += '\nAtenção: há ' + pReq + ' pedido(s) pendente(s) que serão recusados automaticamente.';
  if (!confirm(msg)) return;
  deleteItems_(ids, ids.length === 1 ? 'Item eliminado.' : ids.length + ' itens eliminados.');
}
// barra "selecionar todos / eliminar selecionados" de cada valência
function buildSelBar_(itemsList){
  var bar = document.createElement('div');
  bar.className = 'sel-bar';
  bar.style.cssText = 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:4px 0 8px';
  var lab = document.createElement('label');
  lab.style.cssText = 'display:flex;align-items:center;gap:8px;margin:0;font-weight:500';
  var all = document.createElement('input'); all.type = 'checkbox'; all.style.width = 'auto'; all.className = 'it-sel-all';
  lab.appendChild(all); lab.appendChild(document.createTextNode('Selecionar todos'));
  var btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'btn danger'; btn.style.cssText = 'margin:0;padding:6px 12px;font-size:12px'; btn.disabled = true; btn.textContent = 'Eliminar selecionados (0)';
  function boxes(){
    return Array.prototype.slice.call(itemsList.querySelectorAll('.it-sel')).filter(function(b){ var r = b.closest('[data-item]'); return !r || r.style.display !== 'none'; });
  }
  function update(){
    var vis = boxes(), sel = vis.filter(function(b){ return b.checked; });
    itemsList.querySelectorAll('.it-sel').forEach(function(b){ if (vis.indexOf(b) === -1) b.checked = false; }); // o que está escondido pela pesquisa não conta
    btn.disabled = !sel.length;
    btn.textContent = 'Eliminar selecionados (' + sel.length + ')';
    all.checked = vis.length > 0 && sel.length === vis.length;
  }
  bar._update = update;
  all.addEventListener('change', function(){ boxes().forEach(function(b){ b.checked = all.checked; }); update(); });
  itemsList.addEventListener('change', function(e){ if (e.target && e.target.classList && e.target.classList.contains('it-sel')) update(); });
  btn.addEventListener('click', function(){
    var ids = boxes().filter(function(b){ return b.checked; }).map(function(b){ return b.dataset.id; });
    if (ids.length) confirmDeleteItems_(ids);
  });
  bar.appendChild(lab); bar.appendChild(btn);
  return bar;
}

// Ajusta o saldo em cache sem precisar de reler tudo do servidor.
function adjustStockSaldo_(itemId, delta){
  if (!dashCache) return;
  var s = dashCache.stock.find(function(x){ return x.id === itemId; });
  if (s) s.saldo += delta;
}
// devolução/reposição somam ao saldo; consumo/levantamento subtraem
function movementSign_(tipo){ return (tipo === 'devolucao' || tipo === 'reposicao') ? 1 : -1; }

function fillHistCabinetFilter(data){
  var sel = document.getElementById('hist-filter-cabinet');
  var prev = sel.value;
  sel.innerHTML = '<option value="">Todas</option>';
  data.cabinets.forEach(function(c){
    var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome;
    sel.appendChild(o);
  });
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
}

function renderCabsTab(data){
  if (!data) return;
  invFillFilters_(data);
  invFillAdd_(data);
  renderMobTab_();
  renderInvTable_(invFiltrar_(invRows_(data), invFiltros_()));
  renderInvSalas_(data);
}

/* ============================================================
   INVENTÁRIO: tabela única, salas e valências, adicionar,
   adicionar em massa (escondido) e exportação PDF / CSV
   ============================================================ */
var INV = { limite: 100, pend: null };
function invEl_(id){ return document.getElementById(id); }
function invByNome_(a, b){ return fold(a.nome).localeCompare(fold(b.nome)); }
function invSalas_(d){ return (d.salas || []).slice().sort(invByNome_); }
function invSel_(el, opts, prev){
  el.innerHTML = '';
  opts.forEach(function(o){ var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; el.appendChild(op); });
  el.value = opts.some(function(o){ return o[0] === prev; }) ? prev : opts[0][0];
}
function invTipoLabel_(r){ return r.kind === 'mob' ? 'Mobiliário' : (r.cat === 'consumivel' ? 'Consumível' : 'Equipamento'); }

function invRows_(d){
  var cabs = {}, out = [];
  d.cabinets.forEach(function(c){ cabs[c.id] = c; });
  d.stock.forEach(function(it){
    var c = cabs[it.armarioId]; if (!c) return;
    out.push({ kind: 'item', salaId: c.salaId || '', sala: c.sala || '—', cabId: c.id, cab: c.nome, ativa: c.ativo !== false, it: it, nome: it.nome, cat: it.categoria, low: isLowStock_(it) });
  });
  (d.mobiliario || []).forEach(function(m){
    out.push({ kind: 'mob', salaId: m.salaId || '', sala: m.sala || '—', cabId: '', cab: 'Mobiliário', ativa: true, m: m, nome: m.nome, cat: 'mobiliario', low: m.estado === 'mau' });
  });
  out.sort(function(a, b){
    return fold(a.sala).localeCompare(fold(b.sala)) || (a.kind === b.kind ? 0 : (a.kind === 'item' ? -1 : 1)) ||
      fold(a.cab).localeCompare(fold(b.cab)) || fold(a.nome).localeCompare(fold(b.nome));
  });
  return out;
}
function invFiltros_(){
  return { q: fold(invEl_('inv-search').value).trim(), sala: invEl_('inv-sala').value, cab: invEl_('inv-cab').value, tipo: invEl_('inv-tipo').value, baixo: invEl_('inv-baixo').checked };
}
function invFiltrar_(rows, f){
  return rows.filter(function(r){
    if (f.sala && r.salaId !== f.sala) return false;
    if (f.cab && r.cabId !== f.cab) return false;
    if (f.tipo && r.cat !== f.tipo) return false;
    if (f.baixo && !r.low) return false;
    if (f.q && fold(r.nome + ' ' + r.cab + ' ' + r.sala).indexOf(f.q) === -1) return false;
    return true;
  });
}
function invFillFilters_(d){
  var P = INV.pend || {}; INV.pend = null;
  var ss = invEl_('inv-sala'), cs = invEl_('inv-cab');
  invSel_(ss, [['', 'Todas as salas']].concat(invSalas_(d).map(function(s){ return [s.id, s.nome]; })), P.sala !== undefined ? P.sala : ss.value);
  invSel_(cs, [['', 'Todas as valências']].concat(d.cabinets.filter(function(c){ return !ss.value || c.salaId === ss.value; }).sort(invByNome_).map(function(c){ return [c.id, c.nome]; })), P.cab !== undefined ? P.cab : cs.value);
  if (P.tipo !== undefined) invEl_('inv-tipo').value = P.tipo;
  if (P.q !== undefined) invEl_('inv-search').value = P.q;
  if (P.baixo !== undefined) invEl_('inv-baixo').checked = !!P.baixo;
}
function invFillSalaCab_(salaId, cabId, d, cabFirst){
  var ss = invEl_(salaId), cs = invEl_(cabId);
  fillSalaSelect_(ss, invSalas_(d), '');
  var prev = cs.value;
  cs.innerHTML = cabFirst ? '<option value="">' + esc(cabFirst) + '</option>' : '';
  d.cabinets.filter(function(c){ return c.salaId === ss.value; }).sort(invByNome_).forEach(function(c){
    var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome; cs.appendChild(o);
  });
  if (prev && Array.prototype.some.call(cs.options, function(o){ return o.value === prev; })) cs.value = prev;
}
function invFillAdd_(d){
  invFillSalaCab_('add-sala', 'add-cab', d, '');
  invFillSalaCab_('bulk-sala', 'bulk-cab', d, '— indicada em cada linha (1.ª coluna) —');
}
// Salta para a lista com filtros já aplicados.
function invIr_(o){
  INV.pend = Object.assign({ sala: '', cab: '', tipo: '', baixo: false, q: '' }, o || {});
  INV.limite = 100;
  goTab_('cabs', 'geral');
  if (dashCache) renderCabsTab(dashCache);
}

function invBadge_(td, cls, txt){
  var b = document.createElement('span'); b.className = 'badge ' + cls; b.textContent = txt; b.style.marginRight = '4px'; td.appendChild(b);
}
function renderInvTable_(rows){
  var tb = document.querySelector('#inv-table tbody'); tb.innerHTML = '';
  var nIt = 0, nBaixo = 0, uMob = 0;
  rows.forEach(function(r){
    if (r.kind === 'item') nIt++; else uMob += Number(r.m.quantidade) || 0;
    if (r.low) nBaixo++;
  });
  invEl_('inv-summary').textContent = rows.length + ' linha' + (rows.length === 1 ? '' : 's') + ' · ' + nIt + ' ite' + (nIt === 1 ? 'm' : 'ns') +
    ' · ' + fmtQty(uMob) + ' un. de mobiliário' + (nBaixo ? ' · ' + nBaixo + ' a precisar de atenção' : '');
  if (!rows.length){
    tb.appendChild(hexiEmptyRow_(7, 'search', 'Sem resultados com estes filtros', 'Ajusta a pesquisa, a valência ou limpa os filtros ativos.')); return;
  }
  rows.slice(0, INV.limite).forEach(function(r){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.className = (r.low ? 'low' : '') + (r.ativa ? '' : ' inactive');
    tr.children[0].textContent = r.sala;
    tr.children[1].textContent = r.cab;
    tr.children[2].textContent = r.nome;
    tr.children[3].textContent = invTipoLabel_(r);
    var ac = tableActionsCell_(tr, 6);
    if (r.kind === 'item'){
      var it = r.it;
      tr.children[4].textContent = fmtQty(it.saldo) + ' ' + unitLabel(it.unidade);
      if (r.low) invBadge_(tr.children[5], 'low', 'stock baixo');
      if (!r.ativa) invBadge_(tr.children[5], 'off', 'valência desativada');
      if (it.indisponivel > 0) tr.children[5].appendChild(document.createTextNode(fmtQty(it.indisponivel) + ' danificado(s)'));
      if (!tr.children[5].childNodes.length) tr.children[5].textContent = '—';
      ac.appendChild(rowModalBtn_(invItemCfg_(r), true));
      ac.appendChild(actBtn_('＋', 'Repor stock', 'primary', function(){
        var v = prompt('Repor quanto de "' + it.nome + '" (' + unitLabel(it.unidade) + ')?', '');
        if (v === null) return;
        var q = Number(String(v).replace(',', '.'));
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        invRepor_(it, q);
      }));
      ac.appendChild(actBtn_('✕', 'Eliminar item', 'danger', function(){ confirmDeleteItems_([it.id]); }));
    } else {
      var m = r.m;
      tr.children[4].textContent = fmtQty(m.quantidade);
      tr.children[5].textContent = MOB_LABELS[m.estado] || m.estado;
      ac.appendChild(rowModalBtn_(invMobCfg_(m), true));
      ac.appendChild(actBtn_('✕', 'Eliminar móvel', 'danger', function(){ invMobDel_(m); }));
    }
    tb.appendChild(tr);
  });
  if (rows.length > INV.limite){
    var trm = document.createElement('tr'), tdm = document.createElement('td'); tdm.colSpan = 7; tdm.style.textAlign = 'center';
    var bm = document.createElement('button'); bm.type = 'button'; bm.className = 'btn secondary';
    bm.textContent = 'Mostrar mais (' + Math.min(100, rows.length - INV.limite) + ' de ' + (rows.length - INV.limite) + ' restantes)';
    bm.addEventListener('click', function(){ INV.limite += 100; renderCabsTab(dashCache); });
    tdm.appendChild(bm); trm.appendChild(tdm); tb.appendChild(trm);
  }
}

function invRepor_(it, q){
  adjustStockSaldo_(it.id, q);
  dashCache.movements.unshift({
    id: 'tmp-' + Date.now(), timestamp: new Date().toISOString(), armarioId: it.armarioId, armarioNome: it.armarioNome,
    itemId: it.id, itemNome: it.nome, categoria: it.categoria, unidade: it.unidade,
    nomeUser: 'Administração', role: 'admin', tipo: 'reposicao', quantidade: q, estado: ''
  });
  renderAllAdminTabs();
  toast('Stock reposto: +' + fmtQty(q) + ' ' + unitLabel(it.unidade) + '.');
  bgRun_('api_adminRestock', adminState.token, it.id, q);
}
function invItemCfg_(r){
  var it = r.it, un = unitLabel(it.unidade);
  var valorTxt = (it.valor !== undefined && it.valor !== null && it.valor !== '') ? (Number(it.valor).toFixed(2).replace('.', ',') + ' €') : '';
  return {
    kicker: 'Inventário · ' + r.sala,
    title: it.nome,
    subtitle: r.cab + ' · ' + (it.categoria === 'consumivel' ? 'consumível' : 'equipamento'),
    details: [
      { label: 'Sala', value: r.sala }, { label: 'Valência', value: r.cab },
      { label: 'Categoria', value: it.categoria === 'consumivel' ? 'Consumível' : 'Equipamento' }, { label: 'Unidade', value: un },
      { label: 'Existência inicial', value: fmtQty(it.stockInicial) + ' ' + un }, { label: 'Saldo atual', value: fmtQty(it.saldo) + ' ' + un },
      { label: 'Indisponível', value: it.indisponivel > 0 ? fmtQty(it.indisponivel) + ' ' + un + ' (danificado)' : '' },
      { label: 'Marca / modelo', value: it.marcaModelo || '' },
      { label: 'N.º de série', value: it.numSerie || '' },
      { label: 'Aquisição', value: it.dataAquisicao || '' },
      { label: 'Fim de garantia', value: it.fimGarantia || '' },
      { label: 'Valor', value: valorTxt },
      { label: 'Fornecedor', value: it.fornecedor || '' }
    ],
    fields: [
      { key: 'repor', label: 'Repor stock (+' + un + ')', type: 'number', value: '', min: 0, step: 'any', placeholder: '0' },
      { key: 'nome', label: 'Nome', type: 'text', value: it.nome, maxlength: 150 },
      { key: 'limite', label: 'Limite mínimo (0 desliga o aviso)', type: 'number', value: it.limiteMinimo || 0, min: 0, step: 'any' },
      { key: 'marcaModelo', label: 'Marca / modelo (opcional)', type: 'text', value: it.marcaModelo || '', maxlength: 150, placeholder: 'ex.: Bambu Lab A1' },
      { key: 'numSerie', label: 'N.º de série (opcional)', type: 'text', value: it.numSerie || '', maxlength: 100 },
      { key: 'dataAquisicao', label: 'Data de aquisição (opcional)', type: 'date', value: it.dataAquisicao || '' },
      { key: 'fimGarantia', label: 'Fim de garantia (opcional)', type: 'date', value: it.fimGarantia || '' },
      { key: 'valor', label: 'Valor em € (opcional)', type: 'number', value: (it.valor !== undefined && it.valor !== null && it.valor !== '') ? it.valor : '', min: 0, step: '0.01', placeholder: '0.00' },
      { key: 'fornecedor', label: 'Fornecedor (opcional)', type: 'text', value: it.fornecedor || '', maxlength: 150 }
    ],
    saveLabel: 'Guardar',
    onSave: function(v, fail){
      var nome = String(v.nome || '').trim(), lim = Number(v.limite) || 0, rep = Number(v.repor) || 0;
      if (!nome){ fail('O nome não pode ficar vazio.'); return; }
      if (lim < 0 || rep < 0){ fail('Valores inválidos.'); return; }
      if (dashCache.stock.some(function(x){ return x.id !== it.id && x.armarioId === it.armarioId && fold(x.nome) === fold(nome); })){ fail('Já existe um item com esse nome nesta valência.'); return; }
      var rawVal = String(v.valor == null ? '' : v.valor).trim().replace(',', '.');
      var numVal = rawVal === '' ? '' : Number(rawVal);
      if (rawVal !== '' && (!isFinite(numVal) || numVal < 0)){ fail('Valor em € inválido.'); return; }
      var meta = {
        marcaModelo: String(v.marcaModelo || '').trim(),
        numSerie: String(v.numSerie || '').trim(),
        dataAquisicao: String(v.dataAquisicao || '').trim(),
        fimGarantia: String(v.fimGarantia || '').trim(),
        valor: rawVal === '' ? '' : Math.round(numVal * 100) / 100,
        fornecedor: String(v.fornecedor || '').trim()
      };
      var valAntes = (it.valor !== undefined && it.valor !== null && it.valor !== '') ? Number(it.valor) : '';
      var mudou = nome !== it.nome || lim !== (Number(it.limiteMinimo) || 0) ||
        meta.marcaModelo !== (it.marcaModelo || '') ||
        meta.numSerie !== (it.numSerie || '') ||
        meta.dataAquisicao !== (it.dataAquisicao || '') ||
        meta.fimGarantia !== (it.fimGarantia || '') ||
        meta.valor !== valAntes ||
        meta.fornecedor !== (it.fornecedor || '');
      if (mudou){
        it.nome = nome; it.limiteMinimo = lim;
        Object.assign(it, meta);
        var base = dashCache.items.filter(function(x){ return x.id === it.id; })[0];
        if (base){ base.nome = nome; base.limiteMinimo = lim; Object.assign(base, meta); }
        bgRun_('api_adminUpdateItem', adminState.token, it.id, nome, lim, meta);
      }
      closeRowModal_();
      if (rep > 0) invRepor_(it, rep);
      else { renderAllAdminTabs(); toast(mudou ? 'Item guardado.' : 'Sem alterações.'); }
    },
    actions: [
      { label: '📄 PDF desta valência', onClick: function(){ closeRowModal_(); invExportar_(invRows_(dashCache).filter(function(x){ return x.cabId === r.cabId; }), 'Inventário — ' + r.cab + ' (' + r.sala + ')'); } },
      { label: '✕ Eliminar item', className: 'btn danger', onClick: function(){ closeRowModal_(); confirmDeleteItems_([it.id]); } }
    ]
  };
}
function invMobDel_(m){
  if (!confirm('Eliminar "' + m.nome + '" (' + m.sala + ' · ' + fmtQty(m.quantidade) + ' un.)?\n\nEsta remoção é imediata na lista de mobiliário.')) return;
  dashCache.mobiliario = dashCache.mobiliario.filter(function(x){ return x.id !== m.id; });
  renderAllAdminTabs(); toast('Eliminado.');
  bgRun_('api_adminMobDelete', adminState.token, [m.id]);
}
function invMobCfg_(m){
  return {
    kicker: 'Mobiliário · ' + m.sala,
    title: m.nome,
    subtitle: fmtQty(m.quantidade) + ' unidade' + (Number(m.quantidade) === 1 ? '' : 's') + ' · ' + (MOB_LABELS[m.estado] || m.estado),
    details: [
      { label: 'Sala', value: m.sala, wide: true }, { label: 'Quantidade', value: fmtQty(m.quantidade) },
      { label: 'Estado', value: MOB_LABELS[m.estado] || m.estado }, { label: 'Registado em', value: m.criadoEm ? fmtDateTime(m.criadoEm) : '' },
      { label: 'Notas', value: m.notas || '—', wide: true }
    ],
    fields: [
      { key: 'salaId', label: 'Sala', type: 'select', value: m.salaId, options: invSalas_(dashCache).map(function(s){ return { value: s.id, label: s.nome }; }) },
      { key: 'nome', label: 'Móvel / equipamento', type: 'text', value: m.nome, maxlength: 150 },
      { key: 'quantidade', label: 'Quantidade', type: 'number', value: m.quantidade, min: 1, step: 1 },
      { key: 'estado', label: 'Estado', type: 'select', value: m.estado, options: Object.keys(MOB_LABELS).map(function(k){ return { value: k, label: MOB_LABELS[k] }; }) },
      { key: 'notas', label: 'Notas', type: 'textarea', value: m.notas || '', maxlength: 300 }
    ],
    onSave: function(v, fail){
      var sala = (dashCache.salas || []).filter(function(s){ return s.id === v.salaId; })[0];
      var nome = String(v.nome || '').trim(), qtd = Math.floor(Number(v.quantidade));
      if (!sala){ fail('Escolhe a sala.'); return; }
      if (!nome){ fail('O nome não pode ficar vazio.'); return; }
      if (!qtd || qtd < 1){ fail('Indica uma quantidade válida.'); return; }
      m.salaId = sala.id; m.sala = sala.nome; m.nome = nome; m.quantidade = qtd; m.estado = v.estado; m.notas = String(v.notas || '').trim();
      closeRowModal_(); renderAllAdminTabs(); toast('Guardado.');
      mobSave_(m);
    },
    actions: [{ label: '✕ Eliminar', className: 'btn danger', onClick: function(){ closeRowModal_(); invMobDel_(m); } }]
  };
}

/* ---- salas e valências ---- */
function invBtn_(box, txt, cls, fn){
  var b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls; b.textContent = txt;
  b.style.cssText = 'margin:0;padding:6px 12px;font-size:12px'; b.addEventListener('click', fn); box.appendChild(b); return b;
}
function invCabToggle_(c){
  var publicar = c.ativo === false;
  c.ativo = publicar;
  renderAllAdminTabs();
  toast(publicar ? 'Valência publicada.' : 'Valência desativada — só a administração a vê.');
  bgRun_('api_adminSetCabinetAtivo', adminState.token, c.id, publicar);
}
function invCabDelete_(c){
  var itsC = dashCache.items.filter(function(i){ return i.armarioId === c.id; });
  var fora = (dashCache.outstanding || []).filter(function(o){ return o.armarioId === c.id; }).length;
  var pReq = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente' && r.armarioId === c.id; }).length;
  var msg = 'Eliminar "' + c.nome + '" (' + c.sala + ')' + (itsC.length ? ' e os seus ' + itsC.length + ' item' + (itsC.length === 1 ? '' : 's') : '') + '?\n\nO histórico mantém-se.';
  if (fora) msg += '\nAtenção: há ' + fora + ' linha(s) de material por devolver nesta valência; deixam de aparecer em "Material por devolver".';
  if (pReq) msg += '\nAtenção: há ' + pReq + ' pedido(s) pendente(s) nesta valência.';
  if (!confirm(msg)) return;
  removeItemsLocal_(itsC.map(function(i){ return i.id; }));
  dashCache.cabinets = dashCache.cabinets.filter(function(x){ return x.id !== c.id; });
  renderAllAdminTabs(); toast('Valência eliminada.');
  bgRun_('api_adminDeleteCabinet', adminState.token, c.id);
}
function invCabQr_(tr, c){
  var ex = tr.nextElementSibling;
  if (ex && ex.classList.contains('pc-qrow')){ ex.parentNode.removeChild(ex); return; }
  var linha = document.createElement('tr'); linha.className = 'pc-qrow';
  var cel = document.createElement('td'); cel.colSpan = 5;
  var box = document.createElement('div'); box.className = 'qr-box open'; box.textContent = 'A gerar…';
  cel.appendChild(box); linha.appendChild(cel); tr.parentNode.insertBefore(linha, tr.nextSibling);
  gsRun('api_adminCabinetUrl', adminState.token, c.id).then(function(url){
    if (!url){ box.textContent = 'Sessão expirada.'; return; }
    box.innerHTML = '';
    try{ box.insertAdjacentHTML('afterbegin', pcQrSvg_(url, 5)); }catch(e){ box.textContent = 'Não foi possível gerar o QR.'; return; }
    var link = document.createElement('div'); link.className = 'link'; link.textContent = url; box.appendChild(link);
    var pr = document.createElement('button'); pr.type = 'button'; pr.className = 'btn'; pr.textContent = '🖨 Imprimir etiqueta';
    pr.addEventListener('click', function(){ pcImprimirEtiquetas_([{ nome: c.nome, sub: c.sala, url: url }]); });
    box.appendChild(pr);
  }).catch(function(){ box.textContent = 'Erro de ligação.'; });
}
function invExportCab_(c){
  invExportar_(invRows_(dashCache).filter(function(r){ return r.cabId === c.id; }), 'Inventário — ' + c.nome + ' (' + c.sala + ')');
}
function invCabCfg_(c, nItens){
  return {
    kicker: 'Valência · ' + c.sala,
    title: c.nome,
    subtitle: nItens + ' item' + (nItens === 1 ? '' : 's') + (c.ativo === false ? ' · desativada' : ''),
    details: [
      { label: 'Sala', value: c.sala }, { label: 'Itens', value: String(nItens) },
      { label: 'Estado', value: c.ativo === false ? 'Desativada (invisível para os utilizadores)' : 'Ativa', wide: true }
    ],
    actions: [
      { label: 'Ver itens', className: 'btn', onClick: function(){ closeRowModal_(); invIr_({ sala: c.salaId, cab: c.id }); } },
      { label: '📄 PDF', onClick: function(){ closeRowModal_(); invExportCab_(c); } },
      { label: c.ativo === false ? 'Publicar' : 'Desativar', onClick: function(){ closeRowModal_(); invCabToggle_(c); } },
      { label: 'Eliminar', className: 'btn danger', onClick: function(){ closeRowModal_(); invCabDelete_(c); } }
    ]
  };
}
function invSalaRename_(s){
  var nome = prompt('Novo nome da sala:', s.nome); if (nome === null) return;
  nome = nome.trim(); if (!nome){ toast('O nome não pode ficar vazio.'); return; }
  if ((dashCache.salas || []).some(function(x){ return x.id !== s.id && fold(x.nome) === fold(nome); })){ toast('Já existe uma sala com esse nome.'); return; }
  s.nome = nome;
  dashCache.cabinets.forEach(function(c){ if (c.salaId === s.id) c.sala = nome; });
  (dashCache.mobiliario || []).forEach(function(m){ if (m.salaId === s.id) m.sala = nome; });
  renderAllAdminTabs(); toast('Sala renomeada.');
  bgRun_('api_adminRenameSala', adminState.token, s.id, nome);
}
function invSalaDelete_(s, vazia){
  if (!vazia){ toast('Só se elimina uma sala vazia. Remove primeiro as valências e o mobiliário.'); return; }
  var pcsS = ((dashCache && dashCache.computadores) || []).filter(function(p){ return p.salaId === s.id; }).length;
  var msg = 'Eliminar a sala vazia "' + s.nome + '"?';
  if (pcsS) msg += '\n\nAtenção: existem ' + pcsS + ' computador(es) associados a esta sala.';
  if (!confirm(msg)) return;
  dashCache.salas = dashCache.salas.filter(function(x){ return x.id !== s.id; });
  renderAllAdminTabs(); toast('Sala eliminada.');
  bgRun_('api_adminDeleteSala', adminState.token, s.id);
}
function renderInvSalas_(d){
  var wrap = invEl_('inv-salas'); wrap.innerHTML = '';
  var all = invRows_(d);
  invSalas_(d).forEach(function(s){
    var cabs = d.cabinets.filter(function(c){ return c.salaId === s.id; }).sort(invByNome_);
    var rs = all.filter(function(r){ return r.salaId === s.id; });
    var nIt = rs.filter(function(r){ return r.kind === 'item'; }).length, nMob = rs.length - nIt;
    var sec = document.createElement('div'); sec.className = 'card';
    var head = document.createElement('div'); head.className = 'sala-head';
    var tt = document.createElement('div');
    var h2 = document.createElement('h2'); h2.textContent = '🏫 ' + s.nome;
    var cnt = document.createElement('div'); cnt.className = 'muted';
    cnt.textContent = cabs.length + ' valência' + (cabs.length === 1 ? '' : 's') + ' · ' + nIt + ' ite' + (nIt === 1 ? 'm' : 'ns') + ' · ' + nMob + ' linha' + (nMob === 1 ? '' : 's') + ' de mobiliário';
    tt.appendChild(h2); tt.appendChild(cnt); head.appendChild(tt);
    var acts = document.createElement('div'); acts.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap';
    invBtn_(acts, 'Ver inventário', '', function(){ invIr_({ sala: s.id }); });
    invBtn_(acts, 'Ver mobiliário', 'secondary', function(){ invIr_({ sala: s.id, tipo: 'mobiliario' }); });
    invBtn_(acts, '📄 PDF da sala', 'secondary', function(){ invExportar_(rs, 'Inventário — ' + s.nome); });
    invBtn_(acts, '✎ Renomear', 'secondary', function(){ invSalaRename_(s); });
    invBtn_(acts, 'Eliminar', 'danger', function(){ invSalaDelete_(s, !cabs.length && !nMob); });
    head.appendChild(acts); sec.appendChild(head);

    var nw = document.createElement('div'); nw.className = 'sala-new';
    var ni = document.createElement('input'); ni.type = 'text'; ni.maxLength = 150; ni.placeholder = 'Nova valência nesta sala (ex.: Impressão 3D)'; ni.setAttribute('aria-label', 'Nome da nova valência em ' + s.nome);
    var nb = document.createElement('button'); nb.type = 'button'; nb.className = 'btn'; nb.textContent = '+ Criar valência';
    nb.addEventListener('click', function(){
      var nome = ni.value.trim(); if (!nome){ toast('Escreve o nome da valência.'); return; }
      if (cabs.some(function(c){ return fold(c.nome) === fold(nome); })){ toast('Já existe uma valência com esse nome nesta sala.'); return; }
      dashCache.cabinets.push({ id: newClientId_(), nome: nome, sala: s.nome, salaId: s.id, ativo: true });
      var nid = dashCache.cabinets[dashCache.cabinets.length - 1].id;
      renderAllAdminTabs(); toast('Valência criada em ' + s.nome + '.');
      bgRun_('api_adminCreateCabinet', adminState.token, nome, s.id, nid);
    });
    ni.addEventListener('keydown', function(e){ if (e.key === 'Enter') nb.click(); });
    nw.appendChild(ni); nw.appendChild(nb); sec.appendChild(nw);

    var tw = document.createElement('div'); tw.className = 'table-wrap';
    var tbl = document.createElement('table');
    tbl.innerHTML = '<thead><tr><th>Valência</th><th>Itens</th><th>Stock baixo</th><th>Estado</th><th aria-label="Ações"></th></tr></thead><tbody></tbody>';
    var tb = tbl.querySelector('tbody');
    if (!cabs.length){
      tb.appendChild(hexiEmptyRow_(5, 'empty', 'Ainda sem valências nesta sala', 'Adiciona uma valência acima para começar a organizar o material.'));
    }
    cabs.forEach(function(c){
      var its = rs.filter(function(r){ return r.cabId === c.id; }), low = its.filter(function(r){ return r.low; }).length;
      var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
      if (c.ativo === false) tr.className = 'inactive';
      tr.children[0].textContent = c.nome;
      tr.children[1].textContent = String(its.length);
      tr.children[2].textContent = low ? String(low) : '—';
      tr.children[3].textContent = c.ativo === false ? 'Desativada' : 'Ativa';
      var ac = tableActionsCell_(tr, 4);
      ac.appendChild(rowModalBtn_(invCabCfg_(c, its.length), false));
      ac.appendChild(actBtn_('▦', 'QR da valência', '', function(){ invCabQr_(tr, c); }));
      ac.appendChild(actBtn_('📄', 'PDF desta valência', '', function(){ invExportCab_(c); }));
      ac.appendChild(actBtn_('✕', 'Eliminar valência', 'danger', function(){ invCabDelete_(c); }));
      tb.appendChild(tr);
    });
    tw.appendChild(tbl); sec.appendChild(tw);
    wrap.appendChild(sec);
  });
}

document.getElementById('sal-create').addEventListener('click', function(){
  var inp = document.getElementById('sal-name'), err = document.getElementById('sal-error');
  err.textContent = '';
  var nome = inp.value.trim();
  if (!nome){ err.textContent = 'Escreve o nome da sala.'; return; }
  if ((dashCache.salas || []).some(function(s){ return fold(s.nome) === fold(nome); })){ err.textContent = 'Já existe uma sala com esse nome.'; return; }
  var newId = newClientId_();
  inp.value = '';
  if (!dashCache.salas) dashCache.salas = [];
  dashCache.salas.push({ id: newId, nome: nome });
  renderAllAdminTabs();
  toast('Sala criada. Agora cria lá as valências.');
  bgRun_('api_adminCreateSala', adminState.token, nome, newId);
});
document.getElementById('sal-name').addEventListener('keydown', function(e){ if (e.key === 'Enter') document.getElementById('sal-create').click(); });

/* ---- filtros ---- */
['inv-search', 'inv-sala', 'inv-cab', 'inv-tipo', 'inv-baixo'].forEach(function(id){
  ligarFiltro_(invEl_(id), function(){ INV.limite = 100; if (dashCache) renderCabsTab(dashCache); });
});

/* ---- adicionar item ---- */
invEl_('add-sala').addEventListener('change', function(){ invFillSalaCab_('add-sala', 'add-cab', dashCache, ''); });
invEl_('bulk-sala').addEventListener('change', function(){ invFillSalaCab_('bulk-sala', 'bulk-cab', dashCache, '— indicada em cada linha (1.ª coluna) —'); });
invEl_('add-cat').addEventListener('change', function(){
  var u = invEl_('add-unit');
  if (this.value === 'equipamento'){ u.value = 'un'; u.disabled = true; } else { u.disabled = false; u.value = 'g'; }
});
invEl_('add-btn').addEventListener('click', function(){
  var err = invEl_('add-error'); err.textContent = '';
  var cab = dashCache.cabinets.filter(function(c){ return c.id === invEl_('add-cab').value; })[0];
  var nome = invEl_('add-nome').value.trim().slice(0, 150), cat = invEl_('add-cat').value, qty = invEl_('add-qty').value;
  var lim = Number(invEl_('add-limite').value) || 0;
  var un = cat === 'equipamento' ? 'un' : invEl_('add-unit').value;
  if (!cab){ err.textContent = 'Escolhe a sala e a valência.'; return; }
  if (!nome || qty === ''){ err.textContent = 'Preenche o nome e a existência inicial.'; return; }
  var q = cat === 'equipamento' ? Math.floor(Number(qty)) : Number(qty);
  if (!isFinite(q) || q < 0 || lim < 0){ err.textContent = 'Valores inválidos.'; return; }
  if (dashCache.items.some(function(i){ return i.armarioId === cab.id && fold(i.nome) === fold(nome); })){ err.textContent = 'Já existe um item com esse nome nesta valência.'; return; }
  var id = newClientId_();
  dashCache.items.push({ id: id, armarioId: cab.id, nome: nome, categoria: cat, unidade: un, stockInicial: q, limiteMinimo: lim });
  dashCache.stock.push({ id: id, armarioId: cab.id, nome: nome, categoria: cat, unidade: un, stockInicial: q, limiteMinimo: lim, saldo: q, indisponivel: 0, armarioNome: cab.nome });
  invEl_('add-nome').value = ''; invEl_('add-qty').value = ''; invEl_('add-limite').value = '';
  renderAllAdminTabs();
  toast('Item adicionado a ' + cab.nome + '.');
  bgRun_('api_adminCreateItem', adminState.token, cab.id, nome, cat, q, lim, un, id);
  invEl_('add-nome').focus();
});
['add-nome', 'add-qty', 'add-limite'].forEach(function(id){
  invEl_(id).addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); invEl_('add-btn').click(); } });
});

/* ---- adicionar em massa (opções avançadas) ---- */
var BULK = { rows: [] };
function invBulkParse_(text, salaId, cabId){
  var d = dashCache, cabsSala = d.cabinets.filter(function(c){ return c.salaId === salaId; });
  var fixa = cabId ? (cabsSala.filter(function(c){ return c.id === cabId; })[0] || null) : null;
  var vistos = {}; d.items.forEach(function(i){ vistos[i.armarioId + '|' + fold(i.nome)] = true; });
  var out = [], first = true;
  String(text || '').split(/\r?\n/).forEach(function(line){
    if (!line.trim()) return;
    var sep = line.indexOf('\t') !== -1 ? '\t' : (line.indexOf(';') !== -1 ? ';' : ',');
    var p = line.split(sep).map(function(x){ return x.trim(); });
    if (first){ first = false; if (/^(valencia|nome)$/.test(fold(p[0]))) return; }
    var num = function(x){ var s = String(x == null ? '' : x).trim(); if (s === '') return null; if (sep !== ',') s = s.replace(',', '.'); var n = Number(s); return isFinite(n) ? n : NaN; };
    var r = { cab: fixa, cabTxt: fixa ? fixa.nome : '', nome: '', cat: '', unidade: '', qty: NaN, lim: 0, erro: '' };
    if (!fixa){
      r.cabTxt = p.shift() || '';
      r.cab = cabsSala.filter(function(c){ return fold(c.nome) === fold(r.cabTxt); })[0] || null;
    }
    r.nome = (p[0] || '').slice(0, 150);
    var f = fold(p[1] || '');
    r.cat = f.indexOf('equip') === 0 ? 'equipamento' : (f.indexOf('cons') === 0 ? 'consumivel' : '');
    var u = fold(p[2] || '');
    r.unidade = r.cat === 'equipamento' ? 'un' : ((u === 'g' || u === 'ml' || u === 'un') ? u : (u ? '' : 'un'));
    var q = num(p[3]), l = num(p[4]);
    r.qty = q === null ? NaN : (r.cat === 'equipamento' ? Math.floor(q) : q);
    r.lim = l === null ? 0 : l;
    if (!r.cab) r.erro = 'Valência não encontrada nesta sala.';
    else if (!r.nome) r.erro = 'Falta o nome.';
    else if (!r.cat) r.erro = 'Categoria inválida (consumível ou equipamento).';
    else if (!r.unidade) r.erro = 'Unidade inválida (g, ml ou un).';
    else if (!isFinite(r.qty) || r.qty < 0) r.erro = 'Existência inválida.';
    else if (!isFinite(r.lim) || r.lim < 0) r.erro = 'Limite inválido.';
    else if (vistos[r.cab.id + '|' + fold(r.nome)]) r.erro = 'Já existe (ignorado).';
    else vistos[r.cab.id + '|' + fold(r.nome)] = true;
    out.push(r);
  });
  return out;
}
invEl_('bulk-preview').addEventListener('click', function(){
  var err = invEl_('bulk-error'); err.textContent = ''; invEl_('bulk-result').textContent = '';
  var box = invEl_('bulk-box');
  var rows = invBulkParse_(invEl_('bulk-text').value, invEl_('bulk-sala').value, invEl_('bulk-cab').value);
  BULK.rows = rows;
  if (!rows.length){ box.classList.add('hidden'); err.textContent = 'Cola primeiro a lista.'; return; }
  if (rows.length > 500){ box.classList.add('hidden'); err.textContent = 'No máximo 500 linhas de cada vez.'; return; }
  var tb = document.querySelector('#bulk-table tbody'); tb.innerHTML = '';
  rows.forEach(function(r){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.cab ? r.cab.nome : (r.cabTxt || '—');
    tr.children[1].textContent = r.nome || '—';
    tr.children[2].textContent = r.cat === 'equipamento' ? 'Equipamento' : (r.cat ? 'Consumível' : '—');
    tr.children[3].textContent = r.unidade || '—';
    tr.children[4].textContent = isFinite(r.qty) ? fmtQty(r.qty) : '—';
    tr.children[5].textContent = r.lim > 0 ? fmtQty(r.lim) : '—';
    tr.children[6].textContent = r.erro ? '❌ ' + r.erro : '✅ pronto';
    if (r.erro) tr.className = 'low';
    tb.appendChild(tr);
  });
  var ok = rows.filter(function(r){ return !r.erro; }).length;
  var go = invEl_('bulk-go'); go.textContent = 'Importar ' + ok + ' ite' + (ok === 1 ? 'm' : 'ns'); go.disabled = ok === 0;
  box.classList.remove('hidden');
});
invEl_('bulk-go').addEventListener('click', function(){
  var ok = BULK.rows.filter(function(r){ return !r.erro; });
  if (!ok.length) return;
  if (!confirm('Importar ' + ok.length + ' item(ns)?')) return;
  var lista = ok.map(function(r){
    return { id: newClientId_(), armarioId: r.cab.id, nome: r.nome, categoria: r.cat, unidade: r.unidade, stockInicial: r.qty, limiteMinimo: r.lim };
  });
  lista.forEach(function(it, i){
    dashCache.items.push(Object.assign({}, it));
    dashCache.stock.push(Object.assign({}, it, { saldo: it.stockInicial, indisponivel: 0, armarioNome: ok[i].cab.nome }));
  });
  invEl_('bulk-text').value = ''; invEl_('bulk-box').classList.add('hidden'); BULK.rows = [];
  renderAllAdminTabs();
  invEl_('bulk-result').textContent = '✅ ' + lista.length + ' ite' + (lista.length === 1 ? 'm' : 'ns') + ' adicionado(s). A guardar no servidor…';
  gsRunLong_('api_adminCreateItems', adminState.token, lista).then(function(res){
    if (!res || !res.ok){ invEl_('bulk-result').textContent = '⚠️ Não foi possível guardar. A repor o estado real.'; syncDashboard_(); return; }
    invEl_('bulk-result').textContent = '✅ ' + res.criados + ' guardado(s) no servidor' + (res.ignorados ? ' · ' + res.ignorados + ' ignorado(s)' : '') + '.';
    syncDashboard_();
  }).catch(function(){ invEl_('bulk-result').textContent = '⚠️ Sem resposta do servidor. Confirma na lista antes de repetir.'; syncDashboard_(); });
});

/* ---- exportação ---- */
function invTituloFiltro_(f, d){
  var sala = (d.salas || []).filter(function(s){ return s.id === f.sala; })[0];
  var cab = d.cabinets.filter(function(c){ return c.id === f.cab; })[0];
  if (cab) return 'Inventário — ' + cab.nome + (sala ? ' (' + sala.nome + ')' : '');
  if (sala) return 'Inventário — ' + sala.nome;
  return 'Inventário do CTE';
}
function invDescFiltro_(f){
  var out = [], t = invEl_('inv-tipo');
  if (f.tipo) out.push('Tipo: ' + t.options[t.selectedIndex].textContent);
  if (f.baixo) out.push('Só stock baixo / a substituir');
  var q = invEl_('inv-search').value.trim(); if (q) out.push('Pesquisa: "' + q + '"');
  return out;
}
function invExportar_(rows, titulo, filtros){
  if (!rows.length){ toast('Não há nada para exportar.'); return; }
  var bytes;
  try{ bytes = pdfBytes_(buildInventoryPdf_(rows, { titulo: titulo, filtros: filtros || [] })); }
  catch(e){ toast('Não foi possível gerar o PDF.'); return; }
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  a.download = (fold(titulo).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'inventario') + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  toast('PDF gerado.');
}
invEl_('inv-pdf').addEventListener('click', function(){
  var f = invFiltros_();
  invExportar_(invFiltrar_(invRows_(dashCache), f), invTituloFiltro_(f, dashCache), invDescFiltro_(f));
});
invEl_('inv-pdf-tudo').addEventListener('click', function(){
  invExportar_(invRows_(dashCache), 'Inventário completo do CTE');
});
function invCabUrl_(id){
  return (dashCache && dashCache.appUrl ? dashCache.appUrl : '') + '?cab=' + encodeURIComponent(id);
}
var _invQrFiltBtn = invEl_('inv-qr-filt');
if (_invQrFiltBtn){
  _invQrFiltBtn.addEventListener('click', function(){
    if (!dashCache) return;
    var rows = invFiltrar_(invRows_(dashCache), invFiltros_());
    var seenCab = {}, seenMobSala = {}, etiquetasCabs = [], etiquetasMob = [];
    rows.forEach(function(r){
      if (r.kind === 'item' && r.cabId && !seenCab[r.cabId]){
        seenCab[r.cabId] = true;
        etiquetasCabs.push({ nome: r.cab, sub: r.sala, url: invCabUrl_(r.cabId) });
      } else if (r.kind !== 'item' && r.salaId && !seenMobSala[r.salaId]){
        seenMobSala[r.salaId] = true;
        etiquetasMob.push({ nome: 'Mobiliário', sub: r.sala, url: pcUrlMobiliario_(r.salaId) });
      }
    });
    var etiquetas = etiquetasCabs.slice();
    if (etiquetasCabs.length && etiquetasMob.length) etiquetas.push({ quebra: true });
    etiquetas = etiquetas.concat(etiquetasMob);
    if (!etiquetas.length){ toast('Não há valências ou mobiliário para gerar QR com estes filtros.'); return; }
    pcImprimirEtiquetas_(etiquetas);
  });
}
var _invQrAllBtn = invEl_('inv-imprimir-qrs');
if (_invQrAllBtn){
  _invQrAllBtn.addEventListener('click', function(){
    if (!dashCache) return;
    var cabs = (dashCache.cabinets || []).slice().sort(function(a, b){
      return String(a.sala || '').localeCompare(String(b.sala || '')) || String(a.nome || '').localeCompare(String(b.nome || ''));
    });
    if (!cabs.length){ toast('Ainda não existem valências criadas.'); return; }
    pcImprimirEtiquetas_(cabs.map(function(c){
      return { nome: c.nome, sub: c.sala || '', url: invCabUrl_(c.id) };
    }));
  });
}
invEl_('inv-csv').addEventListener('click', function(){
  var rows = invFiltrar_(invRows_(dashCache), invFiltros_());
  if (!rows.length){ toast('Não há nada para exportar.'); return; }
  var out = [['Sala', 'Valência / local', 'Nome', 'Tipo', 'Unidade', 'Existência inicial', 'Saldo / quantidade', 'Limite mínimo', 'Estado / notas', 'Marca / modelo', 'N.º de série', 'Data aquisição', 'Fim garantia', 'Valor (€)', 'Fornecedor']];
  rows.forEach(function(r){
    if (r.kind === 'item'){
      var it = r.it;
      out.push([r.sala, r.cab + (r.ativa ? '' : ' (desativada)'), it.nome, invTipoLabel_(r), unitLabel(it.unidade), it.stockInicial, it.saldo, it.limiteMinimo || '', (r.low ? 'stock baixo' : 'ok') + (it.indisponivel > 0 ? '; ' + it.indisponivel + ' danificado(s)' : ''), it.marcaModelo || '', it.numSerie || '', it.dataAquisicao || '', it.fimGarantia || '', it.valor !== undefined && it.valor !== null && it.valor !== '' ? it.valor : '', it.fornecedor || '']);
    } else {
      out.push([r.sala, 'Mobiliário', r.m.nome, 'Mobiliário', 'un', '', r.m.quantidade, '', (MOB_LABELS[r.m.estado] || r.m.estado) + (r.m.notas ? ' — ' + r.m.notas : '')]);
    }
  });
  var csv = '\uFEFF' + out.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'inventario-cte-' + new Date().toISOString().slice(0, 10) + '.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
});

/* ---- PDF do inventário (A4 horizontal) ---- */
function buildInventoryPdf_(rows, meta){
  meta = meta || {};
  var PW = 842, PH = 595, M = 36, CW = PW - 2 * M, FOOT = PH - 44;
  var doc = new PdfDoc_(PW, PH), gen = pdfDate_(new Date().toISOString());
  var title = meta.titulo || 'Inventário do CTE';
  var y = 0;
  function frame(first){
    doc.addPage();
    doc.rect(0, 0, PW, first ? 8 : 4, PDF_C.accent);
    if (first){
      doc.text(M, 34, 'INVENTÁRIO CTE', { size: 9, bold: true, color: PDF_C.accent });
      doc.text(M, 58, title, { size: 22, bold: true });
      doc.text(M, 74, 'CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 9, color: PDF_C.soft });
      doc.text(PW - M, 34, 'Situação em ' + gen, { size: 8.5, color: PDF_C.soft, align: 'right' });
      return 90;
    }
    doc.text(M, 24, 'Inventário CTE — ' + title, { size: 8.5, bold: true, color: PDF_C.soft });
    doc.text(PW - M, 24, 'Situação em ' + gen, { size: 8, color: PDF_C.soft, align: 'right' });
    return 36;
  }
  function table(cols, data, flags){
    var tot = cols.reduce(function(s, c){ return s + c[1]; }, 0), k = CW / tot, xs = [], pw = [], acc = M;
    cols.forEach(function(c){ xs.push(acc); pw.push(c[1] * k); acc += c[1] * k; });
    var PAD = 5, FS = 8.5, LH = 11;
    var dir = function(i){ return cols[i][2] === 'right' ? 'right' : 'left'; };
    var tx = function(i){ return cols[i][2] === 'right' ? xs[i] + pw[i] - PAD : xs[i] + PAD; };
    function head(){
      doc.rect(M, y, CW, 18, PDF_C.head);
      cols.forEach(function(c, i){ doc.text(tx(i), y + 12.5, c[0], { size: 8.5, bold: true, color: '#FFFFFF', align: dir(i) }); });
      y += 18;
    }
    if (y + 50 > FOOT) y = frame(false);
    head();
    data.forEach(function(r, idx){
      var wr = r.map(function(v, i){ return pdfWrap_(v, false, FS, pw[i] - 2 * PAD); });
      var n = Math.max.apply(null, wr.map(function(a){ return a.length; }));
      var rh = n * LH + 8;
      if (y + rh > FOOT){ y = frame(false); head(); }
      var warn = !!(flags && flags[idx]);
      if (warn) doc.rect(M, y, CW, rh, '#FCE6EC'); else if (idx % 2) doc.rect(M, y, CW, rh, PDF_C.zebra);
      wr.forEach(function(lines, i){
        lines.forEach(function(l, j){
          doc.text(tx(i), y + 12 + j * LH, l, { size: FS, align: dir(i), color: (warn && i === cols.length - 1) ? PDF_C.danger : undefined });
        });
      });
      doc.line(M, y + rh, M + CW, y + rh, PDF_C.line, 0.4);
      y += rh;
    });
  }

  // agrupar: sala -> grupos (valências e mobiliário)
  var salas = {}, ordem = [], cabsUn = {}, tot = { itens: 0, mobU: 0, baixo: 0 };
  rows.forEach(function(r){
    var k = r.salaId || r.sala;
    if (!salas[k]){ salas[k] = { nome: r.sala, grupos: {}, ordem: [], itens: 0, mobL: 0, mobU: 0, baixo: 0, cabs: {} }; ordem.push(k); }
    var s = salas[k], gk = r.kind === 'mob' ? '~mob' : r.cabId;
    if (!s.grupos[gk]){ s.grupos[gk] = { titulo: r.kind === 'mob' ? 'Mobiliário' : 'Valência: ' + r.cab + (r.ativa ? '' : ' (desativada)'), mob: r.kind === 'mob', rows: [] }; s.ordem.push(gk); }
    s.grupos[gk].rows.push(r);
    if (r.kind === 'item'){ s.itens++; tot.itens++; s.cabs[r.cabId] = true; cabsUn[r.cabId] = true; }
    else { s.mobL++; s.mobU += Number(r.m.quantidade) || 0; tot.mobU += Number(r.m.quantidade) || 0; }
    if (r.low){ s.baixo++; tot.baixo++; }
  });

  y = frame(true);
  if (meta.filtros && meta.filtros.length){
    doc.text(M, y + 10, 'Filtros: ' + meta.filtros.join(' · '), { size: 8.5, color: PDF_C.soft }); y += 18;
  }
  var nCabs = Object.keys(cabsUn).length;
  var boxes = [['Salas', ordem.length, PDF_C.accent], ['Valências', nCabs, '#4F5BD5'], ['Itens', tot.itens, '#0B6B4F'], ['Mobiliário (un.)', tot.mobU, '#9A5B00'], ['A precisar de atenção', tot.baixo, tot.baixo ? PDF_C.danger : '#434B5E']];
  var gap = 8, bw = (CW - gap * 4) / 5;
  boxes.forEach(function(b, i){
    var bx = M + i * (bw + gap);
    doc.rect(bx, y, bw, 40, PDF_C.zebra); doc.rect(bx, y, 3, 40, b[2]);
    doc.text(bx + 12, y + 20, String(b[1]), { size: 16, bold: true, color: b[2] });
    doc.text(bx + 12, y + 33, b[0], { size: 8, color: PDF_C.soft });
  });
  y += 56;
  if (ordem.length > 1){
    var linhas = ordem.map(function(k){ var s = salas[k]; return [s.nome, String(Object.keys(s.cabs).length), String(s.itens), String(s.mobL), fmtQty(s.mobU), String(s.baixo)]; });
    linhas.push(['Total', String(nCabs), String(tot.itens), '', fmtQty(tot.mobU), String(tot.baixo)]);
    table([['Resumo por sala', 34], ['Valências', 12, 'right'], ['Itens', 12, 'right'], ['Linhas de mobiliário', 16, 'right'], ['Mobiliário (un.)', 14, 'right'], ['Atenção', 12, 'right']], linhas);
    y += 6;
  }

  ordem.forEach(function(k, si){
    var s = salas[k];
    if (si > 0 || ordem.length > 1 || y + 150 > FOOT) y = frame(false); else y += 14;
    doc.rect(M, y, CW, 22, '#1B2236');
    doc.text(M + 10, y + 15, s.nome, { size: 12, bold: true, color: '#FFFFFF' });
    doc.text(PW - M - 10, y + 15, Object.keys(s.cabs).length + ' valências · ' + s.itens + ' itens · ' + fmtQty(s.mobU) + ' un. de mobiliário', { size: 8.5, color: '#C9D0EC', align: 'right' });
    y += 32;
    s.ordem.forEach(function(gk){
      var g = s.grupos[gk];
      if (y + 70 > FOOT) y = frame(false);
      doc.text(M, y + 10, g.titulo + ' (' + g.rows.length + ')', { size: 10, bold: true });
      y += 16;
      var flags = g.rows.map(function(r){ return r.low; });
      if (g.mob){
        table([['Móvel / equipamento', 40], ['Qtd.', 8, 'right'], ['Estado', 16], ['Notas', 36]],
          g.rows.map(function(r){ return [r.m.nome, fmtQty(r.m.quantidade), MOB_LABELS[r.m.estado] || r.m.estado, r.m.notas || '']; }), flags);
      } else {
        table([['Item', 34], ['Categoria', 13], ['Existência inicial', 14, 'right'], ['Saldo atual', 13, 'right'], ['Limite mín.', 12, 'right'], ['Estado', 20]],
          g.rows.map(function(r){
            var it = r.it, u = unitLabel(it.unidade), est = [];
            if (r.low) est.push('Stock baixo');
            if (it.indisponivel > 0) est.push(fmtQty(it.indisponivel) + ' danificado(s)');
            return [it.nome, it.categoria === 'consumivel' ? 'Consumível' : 'Equipamento', fmtQty(it.stockInicial) + ' ' + u, fmtQty(it.saldo) + ' ' + u, it.limiteMinimo > 0 ? fmtQty(it.limiteMinimo) + ' ' + u : '—', est.length ? est.join('; ') : 'OK'];
          }), flags);
      }
      y += 12;
    });
  });

  if (y + 80 > FOOT) y = frame(false);
  y += 30;
  doc.line(M, y + 30, M + 250, y + 30, PDF_C.soft, 0.6);
  doc.text(M, y + 43, 'Responsável pelo inventário', { size: 8.5, color: PDF_C.soft });
  doc.line(PW - M - 250, y + 30, PW - M, y + 30, PDF_C.soft, 0.6);
  doc.text(PW - M - 250, y + 43, 'Direção', { size: 8.5, color: PDF_C.soft });

  var N = doc.pages.length;
  doc.pages.forEach(function(pg, i){
    doc.line(M, PH - 32, PW - M, PH - 32, PDF_C.line, 0.6, pg);
    doc.text(M, PH - 20, 'Inventário CTE · CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 7.5, color: PDF_C.soft }, pg);
    doc.text(PW - M, PH - 20, 'Página ' + (i + 1) + ' de ' + N, { size: 8, bold: true, color: PDF_C.soft, align: 'right' }, pg);
  });
  return doc.build(title + ' - Inventario CTE');
}


var usersState = { limite: 100 };
function usersFiltrados_(data){
  var q = fold((document.getElementById('users-search') || {}).value || '').trim();
  if (!q) return data.users;
  return data.users.filter(function(u){ return fold((u.nome || '') + ' ' + (u.email || '') + ' ' + roleLabel(u.role)).indexOf(q) !== -1; });
}
function renderUsersTab(data){
  var tbody = document.querySelector('#users-table tbody');
  tbody.innerHTML = '';
  var todos = usersFiltrados_(data);
  var sumU = document.getElementById('users-summary');
  if (sumU) sumU.textContent = todos.length + ' de ' + data.users.length + ' utilizador' + (data.users.length === 1 ? '' : 'es') + (todos.length > usersState.limite ? ' — a mostrar os primeiros ' + usersState.limite : '');
  todos.slice(0, usersState.limite).forEach(function(u){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = u.nome;
    if (u.ativo === false){
      tr.className = 'inactive';
      var off = document.createElement('span'); off.className = 'badge off'; off.textContent = 'desativado'; off.style.marginLeft = '8px';
      tr.children[0].appendChild(off);
    }
    tr.children[1].textContent = roleLabel(u.role);
    if (u.pin){
      var pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'pin-pill pin-toggle masked';
      pinBtn.textContent = '••••';
      pinBtn.title = 'Mostrar PIN';
      pinBtn.setAttribute('aria-label', 'Mostrar PIN de ' + u.nome);
      pinBtn.setAttribute('aria-pressed', 'false');
      pinBtn.addEventListener('click', function(ev){
        ev.stopPropagation();
        var vis = pinBtn.getAttribute('aria-pressed') === 'true';
        if (vis){
          pinBtn.textContent = '••••';
          pinBtn.title = 'Mostrar PIN';
          pinBtn.setAttribute('aria-label', 'Mostrar PIN de ' + u.nome);
          pinBtn.setAttribute('aria-pressed', 'false');
          pinBtn.classList.add('masked');
        } else {
          pinBtn.textContent = u.pin;
          pinBtn.title = 'Ocultar PIN';
          pinBtn.setAttribute('aria-label', 'Ocultar PIN de ' + u.nome);
          pinBtn.setAttribute('aria-pressed', 'true');
          pinBtn.classList.remove('masked');
        }
      });
      tr.children[2].appendChild(pinBtn);
    } else {
      tr.children[2].textContent = '—';
    }
    tr.children[3].textContent = u.email || '—';
    if (_newUserHash && u.pinHash === _newUserHash && u.ativo !== false) tr.className = 'new-user';

    var ac = tableActionsCell_(tr, 4);
    tr.children[1].style.whiteSpace = 'nowrap';

    // Os comandos sobre a conta vivem na janela de detalhes; a linha só tem detalhes + eliminar.
    var comandos = [];
    if (u.pin){
      comandos.push({
        label: '✉ Enviar PIN',
        title: 'Enviar (ou reenviar) o PIN por email',
        onClick: function(){
          var to = u.email || '';
          if (!to){
            var r = prompt('Email de ' + u.nome + ' para enviar o PIN:', '');
            if (r === null) return;
            to = r.trim();
            if (!to){ toast('Indica um email.'); return; }
          }
          gsRun('api_adminSendPin', adminState.token, u.pinHash, to).then(function(res){
            if (res.email) u.email = res.email;
            if (res.ok) toast('PIN enviado para ' + res.email + '.');
            else toast(res.error === 'email_invalido' ? 'Email inválido.' : 'Não foi possível enviar o email. Vê o registo em Definições.');
            closeRowModal_();
            renderAllAdminTabs();
            renderNotifyLog_();
          }).catch(function(){ toast('Erro de ligação.'); });
        }
      });
    } else {
      // Registo antigo sem PIN visível: gerar um PIN novo é a forma de o tornar utilizável
      // e de garantir que não colide com nenhum outro.
      comandos.push({
        label: '🔄 Novo PIN',
        title: 'Gerar um PIN novo e único para este utilizador',
        onClick: function(){
          if (!confirm('Gerar um PIN novo para "' + u.nome + '"?\n\nO PIN antigo deixa de funcionar.')) return;
          gsRun('api_adminNovoPin', adminState.token, u.pinHash).then(function(res){
            if (!res || !res.ok){
              toast(res && res.error === 'pin_partilhado'
                ? 'Este PIN é partilhado com outra pessoa e já tem histórico: resolve em «Verificar PINs».'
                : 'Não foi possível gerar o PIN.');
              return;
            }
            u.pin = res.pin; u.pinHash = res.pinHash;
            closeRowModal_();
            renderAllAdminTabs();
            toast('PIN novo de ' + u.nome + ': ' + res.pin + (res.emailStatus === 'enviado' ? ' (enviado por email)' : ''));
          }).catch(function(){ toast('Erro de ligação.'); });
        }
      });
    }
    // Promover / rebaixar aluno <-> coordenador júnior
    if (u.role === 'aluno' || u.role === 'coordenador_junior'){
      var subir = u.role === 'aluno';
      comandos.push({
        label: subir ? '↑ C. Júnior' : '↓ Aluno',
        title: subir ? 'Passar este aluno a coordenador júnior' : 'Voltar a tratar como aluno',
        onClick: function(){
          var novo = subir ? 'coordenador_junior' : 'aluno';
          u.role = novo;
          closeRowModal_();
          renderAllAdminTabs();
          toast(subir ? u.nome + ' é agora coordenador júnior.' : u.nome + ' voltou a ser aluno.');
          bgRun_('api_adminSetUserRole', adminState.token, u.pinHash, novo);
        }
      });
    }

    comandos.push({
      label: u.ativo === false ? 'Reativar' : 'Desativar',
      className: u.ativo === false ? 'btn secondary' : 'btn danger',
      title: u.ativo === false ? 'Devolver o acesso a este utilizador' : 'Impedir o acesso, mantendo o histórico',
      onClick: function(){
        var ativar = u.ativo === false;
        if (!ativar && !confirm('Desativar "' + u.nome + '"? Deixa de poder entrar no quiosque, mas o histórico mantém-se. Se ainda tiver material por devolver, continua na lista "Material por devolver".')) return;
        u.ativo = ativar;
        closeRowModal_();
        renderAllAdminTabs();
        toast(ativar ? 'Utilizador reativado.' : 'Utilizador desativado.');
        bgRun_('api_adminSetUserActive', adminState.token, u.pinHash, ativar);
      }
    });

    ac.appendChild(rowModalBtn_({
      kicker: 'Utilizadores',
      title: u.nome,
      subtitle: roleLabel(u.role) + (u.ativo === false ? ' · desativado' : ''),
      details: [
        { label: 'Nome', value: u.nome, wide: true },
        { label: 'Tipo', value: roleLabel(u.role) },
        { label: 'Estado', value: u.ativo === false ? 'Desativado' : 'Ativo' },
        { label: 'PIN', value: u.pin || 'Sem PIN visível' },
        { label: 'Email', value: u.email || '—', wide: true }
      ],
      actions: comandos
    }, false));

    ac.appendChild(actBtn_('✕', 'Eliminar utilizador', 'danger', function(){
      var foraU = ((dashCache && dashCache.outstanding) || []).filter(function(o){ return o.pinHash === u.pinHash; }).length;
      var pReqU = ((dashCache && dashCache.requests) || []).filter(function(r){ return r.estado === 'pendente' && r.pinHash === u.pinHash; }).length;
      var msgU = 'Eliminar utilizador "' + u.nome + '" (' + roleLabel(u.role) + ')? Perde o acesso com este PIN.';
      if (foraU) msgU += '\n\nAtenção: tem ' + foraU + ' linha(s) de material por devolver.';
      if (pReqU) msgU += '\nAtenção: tem ' + pReqU + ' pedido(s) pendente(s).';
      if (!confirm(msgU)) return;
      dashCache.users = dashCache.users.filter(function(x){ return x.pinHash !== u.pinHash; });
      renderAllAdminTabs();
      toast('Utilizador eliminado.');
      bgRun_('api_adminDeleteUser', adminState.token, u.pinHash);
    }));
    tbody.appendChild(tr);
  });
  if (todos.length > usersState.limite){
    var trm = document.createElement('tr'), tdm = document.createElement('td'); tdm.colSpan = 5; tdm.style.textAlign = 'center';
    var bm = document.createElement('button'); bm.type = 'button'; bm.className = 'btn secondary';
    bm.textContent = 'Mostrar mais (' + Math.min(100, todos.length - usersState.limite) + ' de ' + (todos.length - usersState.limite) + ' restantes)';
    bm.addEventListener('click', function(){ usersState.limite += 100; renderUsersTab(data); });
    tdm.appendChild(bm); trm.appendChild(tdm); tbody.appendChild(trm);
  }
}
ligarFiltro_(document.getElementById('users-search'), function(){ usersState.limite = 100; if (dashCache) renderUsersTab(dashCache); });

/* ---- Verificação de unicidade dos PINs ---- */
var _pinAudit = null;
function pinAuditResumo_(res){
  var el = document.getElementById('pin-audit-summary');
  if (!el) return;
  if (!res){
    el.textContent = 'Confirma que nenhum PIN está repetido. A verificação não altera nada.';
    return;
  }
  var partes = [res.total + ' utilizador' + (res.total === 1 ? '' : 'es'), res.comPin + ' com PIN visível'];
  if (res.duplicados.length) partes.push(res.duplicados.length + ' PIN(s) repetido(s)');
  if (res.incoerentes.length) partes.push(res.incoerentes.length + ' incoerência(s)');
  if (res.semPin.length) partes.push(res.semPin.length + ' sem PIN visível');
  if (res.fracos.length) partes.push(res.fracos.length + ' fácil(eis) de adivinhar');
  el.textContent = partes.join(' · ') + '.';
}
function pinAuditLista_(box, titulo, itens){
  if (!itens || !itens.length) return;
  var h = document.createElement('h3'); h.textContent = titulo; h.style.marginTop = '14px';
  box.appendChild(h);
  var ul = document.createElement('ul');
  ul.style.margin = '4px 0 0';
  itens.forEach(function(t){ var li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
  box.appendChild(ul);
}
function pinAuditRender_(res){
  _pinAudit = res;
  pinAuditResumo_(res);
  var box = document.getElementById('pin-audit-results');
  if (!box) return;
  box.innerHTML = '';
  var temProblema = res.duplicados.length > 0 || res.incoerentes.length > 0;
  var fix = document.getElementById('pin-audit-fix');
  if (fix) fix.classList.toggle('hidden', !temProblema);
  if (!temProblema){
    var ok = document.createElement('p');
    ok.className = 'muted'; ok.style.margin = '10px 0 0';
    ok.textContent = '✅ Todos os PINs são únicos.';
    box.appendChild(ok);
  }
  pinAuditLista_(box, 'PINs repetidos', res.duplicados.map(function(d){
    return (d.soHash ? 'Mesmo hash' : 'PIN ' + d.pin) + ': ' + d.nomes.join(', ');
  }));
  pinAuditLista_(box, 'Registos incoerentes', res.incoerentes.map(function(x){ return x.nome + ' — ' + x.motivo; }));
  if (res.semPin.length){
    pinAuditLista_(box, 'Sem PIN visível (registos antigos)', res.semPin.map(function(x){ return x.nome; }));
  }
  if (res.fracos.length){
    pinAuditLista_(box, 'PINs fáceis de adivinhar', res.fracos);
  }
}
function pinAuditCorrer_(silent){
  var btn = document.getElementById('pin-audit-btn');
  if (btn){ btn.disabled = true; btn.textContent = 'A verificar…'; }
  gsRunQ('api_adminPinsAudit', adminState.token).then(function(res){
    if (btn){ btn.disabled = false; btn.textContent = '🔎 Verificar PINs'; }
    if (!res || !res.ok){
      if (!silent) toast(res && res.error === 'sessao_invalida' ? 'Sessão expirada. Entra outra vez.' : 'Não foi possível verificar os PINs.');
      return;
    }
    pinAuditRender_(res);
    if (!silent) toast(res.unico ? 'Todos os PINs são únicos.' : 'Encontrei PINs repetidos ou incoerentes.');
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = '🔎 Verificar PINs'; }
    if (!silent) toast('Erro de ligação.');
  });
}
function pinAuditCorrigir_(){
  if (!confirm('Corrigir os PINs repetidos?\n\nMantém o PIN do utilizador mais antigo de cada grupo e dá um PIN novo aos restantes. Os PINs novos são enviados por email a quem tiver email; os outros aparecem aqui.')) return;
  var btn = document.getElementById('pin-audit-fix');
  if (btn){ btn.disabled = true; btn.textContent = 'A corrigir…'; }
  gsRunLong_('api_adminPinsCorrigir', adminState.token).then(function(res){
    if (btn){ btn.disabled = false; btn.textContent = 'Corrigir PINs duplicados'; }
    if (!res || !res.ok){
      toast(res && res.error === 'sessao_invalida' ? 'Sessão expirada. Entra outra vez.' : 'Não foi possível corrigir os PINs.');
      return;
    }
    var box = document.getElementById('pin-audit-results');
    box.innerHTML = '';
    if (res.alterados.length){
      var h = document.createElement('h3'); h.textContent = 'PINs novos'; h.style.marginTop = '12px'; box.appendChild(h);
      var ul = document.createElement('ul'); ul.style.margin = '4px 0 0';
      res.alterados.forEach(function(a){
        var li = document.createElement('li');
        var religados = a.migrados ? ' · ' + a.migrados + ' registo(s) religado(s)' : '';
        if (a.tipo === 'hash'){
          li.textContent = a.nome + ' — hash corrigido; o PIN ' + a.pin + ' mantém-se' + religados;
        } else {
          li.textContent = a.nome + ' — novo PIN ' + a.pin + religados +
            (a.emailStatus === 'enviado' ? ' (enviado por email)' : a.emailStatus === 'erro' ? ' (email falhou: usa «Enviar PIN»)' : ' (sem email: comunica-o tu)');
        }
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    if (res.falhas.length){
      var hf = document.createElement('h3'); hf.textContent = 'Não foi possível corrigir'; hf.style.marginTop = '12px'; box.appendChild(hf);
      var ulf = document.createElement('ul');
      res.falhas.forEach(function(n){ var li = document.createElement('li'); li.textContent = n; ulf.appendChild(li); });
      box.appendChild(ulf);
    }
    var sum = document.getElementById('pin-audit-summary');
    if (sum) sum.textContent = 'Correção concluída. Volta a clicar em «Verificar PINs» para confirmar.';
    toast(res.alterados.length ? res.alterados.length + ' alteração(ões) feita(s).' : 'Não havia nada a corrigir.');
    refreshDashboard(true);
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = 'Corrigir PINs duplicados'; }
    toast('Erro de ligação.');
  });
}
(function pinAuditBind_(){
  var b = document.getElementById('pin-audit-btn');
  if (b) b.addEventListener('click', function(){ pinAuditCorrer_(false); });
  var f = document.getElementById('pin-audit-fix');
  if (f) f.addEventListener('click', pinAuditCorrigir_);
})();

var _newUserHash = '';
document.getElementById('user-create').addEventListener('click', function(){
  var btn = this;
  var name = document.getElementById('user-name').value.trim();
  var role = document.getElementById('user-role').value;
  var email = document.getElementById('user-email').value.trim();
  var err = document.getElementById('user-error');
  var box = document.getElementById('user-created');
  err.textContent = '';
  if (!name){ err.textContent = 'Preenche o nome.'; return; }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ err.textContent = 'Email inválido.'; return; }
  btn.disabled = true; // evita criar o mesmo utilizador duas vezes por toque duplo
  // PIN vazio => o servidor gera um PIN novo, único e fácil de digitar; com email, envia-o logo
  gsRun('api_adminCreateUser', adminState.token, '', name, role, email).then(function(res){
    btn.disabled = false;
    if (!res.ok){
      err.textContent = res.error === 'sem_pin_livre' ? 'Não foi possível gerar um PIN livre. Tenta outra vez.'
        : res.error === 'email_invalido' ? 'Email inválido.' : 'Não foi possível criar o utilizador.';
      return;
    }
    document.getElementById('user-name').value = '';
    document.getElementById('user-email').value = '';
    _newUserHash = res.pinHash;
    dashCache.users.push({ nome: name, role: role, pin: res.pin, pinHash: res.pinHash, email: res.email || '', ativo: true });
    box.classList.remove('hidden');
    box.textContent = '';
    box.appendChild(document.createTextNode('✅ ' + name + ' (' + roleLabel(role) + ') criado(a) — PIN: '));
    var pill = document.createElement('span'); pill.className = 'pin-pill'; pill.textContent = res.pin;
    box.appendChild(pill);
    var st = document.createElement('div'); st.style.marginTop = '6px';
    if (res.emailStatus === 'enviado') st.textContent = '✉️ PIN enviado por email para ' + res.email + '.';
    else if (res.emailStatus === 'erro') st.textContent = '⚠️ Utilizador criado, mas o email não saiu (' + (res.emailError || 'erro') + '). Depois de resolver, usa "Enviar PIN" na lista.';
    else st.textContent = 'Sem email indicado — o PIN não foi enviado a ninguém.';
    box.appendChild(st);
    renderAllAdminTabs();
    if (res.email) renderNotifyLog_();
    toast('PIN gerado: ' + res.pin);
  }).catch(function(){
    btn.disabled = false;
    err.textContent = 'Erro de ligação. Confirma na lista se o utilizador foi criado antes de repetir.';
  });
});

// Considera o limite mínimo definido no item quando existe;
// caso contrário usa a heurística antiga (15% para consumíveis, 0 para equipamento).
function isLowStock_(it){
  if (it.limiteMinimo > 0) return it.saldo <= it.limiteMinimo;
  return it.categoria === 'consumivel' ? (it.saldo < it.stockInicial * 0.15) : (it.saldo <= 0);
}

function renderStockTab(){
  if (!dashCache) return;
  var tbody = document.querySelector('#stock-table tbody');
  tbody.innerHTML = '';
  var search = (document.getElementById('stock-search').value || '').toLowerCase().trim();
  var cat = document.getElementById('stock-filter-cat').value;
  var onlyLow = document.getElementById('stock-filter-low').checked;

  var rows = dashCache.stock.filter(function(it){
    var low = isLowStock_(it);
    if (cat && it.categoria !== cat) return false;
    if (onlyLow && !low) return false;
    if (search){
      var hay = (it.nome + ' ' + it.armarioNome).toLowerCase();
      if (hay.indexOf(search) === -1) return false;
    }
    return true;
  });

  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(7, 'search', 'Sem resultados neste filtro', 'Limpa a pesquisa ou muda a valência selecionada.'));
    return;
  }

  rows.forEach(function(it){
    var low = isLowStock_(it);
    var tr = document.createElement('tr');
    if (low) tr.className = 'low';
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = it.armarioNome;
    tr.children[1].textContent = it.nome;
    tr.children[2].textContent = it.categoria === 'consumivel' ? 'consumível' : 'equipamento';
    tr.children[3].textContent = fmtQty(it.stockInicial) + ' ' + unitLabel(it.unidade);
    tr.children[4].textContent = it.limiteMinimo > 0 ? (fmtQty(it.limiteMinimo) + ' ' + unitLabel(it.unidade)) : '—';
    tr.children[5].textContent = fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + (saldoNeg_(it.saldo) ? ' ⚠️ saldo negativo' : (low ? ' ⚠️' : '')) + (it.indisponivel > 0 ? ' (' + fmtQty(it.indisponivel) + ' indisponível)' : '');
    tableActionsCell_(tr, 6).appendChild(rowModalBtn_({
      kicker: 'Stock',
      title: it.nome,
      subtitle: it.armarioNome,
      details: [
        { label: 'Valência', value: it.armarioNome, wide: true },
        { label: 'Item', value: it.nome, wide: true },
        { label: 'Categoria', value: it.categoria === 'consumivel' ? 'Consumível' : 'Equipamento' },
        { label: 'Unidade', value: unitLabel(it.unidade) },
        { label: 'Existência inicial', value: fmtQty(it.stockInicial) + ' ' + unitLabel(it.unidade) },
        { label: 'Limite mínimo', value: it.limiteMinimo > 0 ? fmtQty(it.limiteMinimo) + ' ' + unitLabel(it.unidade) : 'Sem aviso' },
        { label: 'Saldo atual', value: fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + (saldoNeg_(it.saldo) ? ' ⚠️ saldo negativo — corrige com uma reposição ou corrigindo o movimento' : (low ? ' ⚠️ abaixo do limite' : '')) },
        { label: 'Indisponível', value: it.indisponivel > 0 ? fmtQty(it.indisponivel) + ' ' + unitLabel(it.unidade) + ' (danificado)' : '—' }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}
['stock-search','stock-filter-cat','stock-filter-low'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderStockTab);
});

function renderOutstandingTab(){
  if (!dashCache) return;
  var tbody = document.querySelector('#outstanding-table tbody');
  tbody.innerHTML = '';
  var list = dashCache.outstanding || [];
  document.getElementById('outstanding-select-all').checked = false;

  if (!list.length){
    tbody.appendChild(hexiEmptyRow_(7, 'happy', 'Nada por devolver neste momento', 'Todo o equipamento requisitado já foi entregue.'));
    return;
  }
  list.slice().sort(function(x, y){ return (y.atraso ? 1 : 0) - (x.atraso ? 1 : 0); }).forEach(function(o){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    if (o.atraso) tr.className = 'low';
    var chk = document.createElement('input'); chk.type = 'checkbox'; chk.style.width = 'auto';
    chk.dataset.key = o.itemId + '|' + o.pinHash;
    tr.children[0].appendChild(chk);
    tr.children[1].textContent = o.armarioNome;
    tr.children[2].textContent = o.itemNome;
    tr.children[3].textContent = o.nomeUser + ' (' + roleLabel(o.role) + ')';
    tr.children[4].textContent = fmtQty(o.qty) + ' ' + unitLabel(o.unidade);
    if (o.prazo){
      tr.children[5].textContent = fmtPrazo_(o.prazo) + ' ';
      if (o.atraso){ var b = document.createElement('span'); b.className = 'badge low'; b.textContent = 'em atraso'; tr.children[5].appendChild(b); }
    } else tr.children[5].textContent = '—';
    tableActionsCell_(tr, 6).appendChild(rowModalBtn_({
      kicker: 'Material por devolver',
      title: o.itemNome,
      subtitle: o.armarioNome,
      details: [
        { label: 'Valência', value: o.armarioNome, wide: true },
        { label: 'Item', value: o.itemNome, wide: true },
        { label: 'Pessoa', value: o.nomeUser },
        { label: 'Perfil', value: roleLabel(o.role) },
        { label: 'Quantidade', value: fmtQty(o.qty) + ' ' + unitLabel(o.unidade) },
        { label: 'Prazo de devolução', value: o.prazo ? fmtPrazo_(o.prazo) : 'Sem prazo' },
        { label: 'Estado', value: o.atraso ? 'Em atraso' : 'Dentro do prazo' }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}

document.getElementById('outstanding-select-all').addEventListener('change', function(){
  var checked = this.checked;
  document.querySelectorAll('#outstanding-table tbody input[type=checkbox]').forEach(function(c){ c.checked = checked; });
});

function doReturnOutstanding_(keys, confirmMsg){
  if (!confirm(confirmMsg)) return;
  gsRun('api_adminReturnAllOutstanding', adminState.token, keys || []).then(function(res){
    if (!res.ok){ toast('Não foi possível concluir.'); return; }
    toast(res.count + ' movimento(s) marcado(s) como devolvido(s).');
    refreshDashboard(true);
  }).catch(function(){ toast('Erro de ligação.'); });
}

document.getElementById('outstanding-return-selected').addEventListener('click', function(){
  var keys = Array.prototype.slice.call(document.querySelectorAll('#outstanding-table tbody input[type=checkbox]:checked')).map(function(c){ return c.dataset.key; });
  if (!keys.length){ toast('Seleciona pelo menos uma linha.'); return; }
  doReturnOutstanding_(keys, 'Confirmas que já verificaste que ' + keys.length + ' item(ns) selecionado(s) foram mesmo devolvidos?');
});

document.getElementById('outstanding-return-all').addEventListener('click', function(){
  var total = (dashCache && dashCache.outstanding) ? dashCache.outstanding.length : 0;
  if (!total){ toast('Não há nada por devolver.'); return; }
  doReturnOutstanding_(null, 'Confirmas que já verificaste FISICAMENTE que TODO o material por devolver (' + total + ' linha(s)) já está de volta? Esta ação não distingue linhas — marca tudo.');
});

var histState = { rows: [], cursor: null, seq: 0, local: false, aCarregar: false };
function histFiltros_(){
  return {
    q: (document.getElementById('hist-search').value || '').trim(),
    de: document.getElementById('hist-filter-from').value,
    ate: document.getElementById('hist-filter-to').value,
    armarioId: document.getElementById('hist-filter-cabinet').value,
    tipo: document.getElementById('hist-filter-tipo').value,
    soDanificados: document.getElementById('hist-filter-danificado').checked,
    arquivo: !!(document.getElementById('hist-filter-arquivo') && document.getElementById('hist-filter-arquivo').checked)
  };
}
// Versão antiga do servidor (sem api_adminMovimentos): filtra aqui o que veio no painel.
function histFiltrarLocal_(){
  var f = histFiltros_(), search = f.q.toLowerCase();
  return dashCache.movements.filter(function(m){
    if (f.armarioId && m.armarioId !== f.armarioId) return false;
    if (f.soDanificados && m.estado !== 'danificado') return false;
    if (f.tipo && m.tipo !== f.tipo) return false;
    if (f.de && (m.timestamp || '') < f.de) return false;
    if (f.ate && (m.timestamp || '') > (f.ate + 'T23:59:59')) return false;
    if (search){
      var hay = (m.itemNome + ' ' + m.armarioNome + ' ' + m.nomeUser + ' ' + (m.danoComo || '') + ' ' + (m.danoOcorrencia || '')).toLowerCase();
      if (hay.indexOf(search) === -1) return false;
    }
    return true;
  });
}
function renderHistTab(){
  if (!dashCache) return;
  histState.arq = histFiltros_().arquivo;
  if (histState.local){ histState.rows = histFiltrarLocal_(); histState.cursor = null; histPintar_(); return; }
  histCarregar_(false);
}
function histCarregar_(maisUm){
  var seq = ++histState.seq;
  var cursor = maisUm ? histState.cursor : null;
  histState.aCarregar = true;
  document.getElementById('hist-summary').textContent = 'A carregar…';
  gsRunQ('api_adminMovimentos', adminState.token, histFiltros_(), cursor, 100).then(function(res){
    if (seq !== histState.seq) return; // chegou uma resposta de uma pesquisa antiga
    histState.aCarregar = false;
    if (!res || !res.ok){
      if (res && res.error === 'sessao_invalida') return;
      toast('Não foi possível carregar o histórico.'); return;
    }
    histState.rows = maisUm ? histState.rows.concat(res.linhas) : res.linhas;
    histState.cursor = res.proximo;
    histPintar_();
  }).catch(function(e){
    if (seq !== histState.seq) return;
    histState.aCarregar = false;
    if (e && e.message === 'metodo_desconhecido'){ histState.local = true; renderHistTab(); return; }
    document.getElementById('hist-summary').textContent = 'Erro de ligação.';
  });
}
function histPintar_(){
  var tbody = document.querySelector('#hist-table tbody');
  tbody.innerHTML = '';
  var rows = histState.rows;
  var sum = document.getElementById('hist-summary');
  sum.textContent = (histState.arq ? '📦 Arquivo (só consulta) · ' : '') + rows.length + ' registo' + (rows.length === 1 ? '' : 's') + (histState.cursor ? ' carregados (há mais antigos)' : '') + (histState.local ? ' — modo compatível (servidor antigo)' : '');

  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(9, 'search', 'Sem movimentos encontrados', 'Experimenta alargar o intervalo de datas ou limpar os filtros.'));
    _lastHistRows = [];
    return;
  }
  _lastHistRows = rows.map(function(m){ return m.id; });

  rows.forEach(function(m){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(m.timestamp);
    tr.children[1].textContent = m.armarioNome;
    tr.children[2].textContent = m.itemNome;
    tr.children[3].textContent = tipoLabel(m.tipo);
    tr.children[4].textContent = fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade);
    tr.children[5].textContent = m.nomeUser;
    tr.children[6].textContent = roleLabel(m.role);
    var est = tr.children[7];
    if (m.estado === 'danificado'){
      est.innerHTML = '<span class="badge low">danificado</span>';
      if (m.danoFuncional || m.danoComo || m.danoOcorrencia){
        var det = document.createElement('div');
        det.className = 'muted';
        det.style.cssText = 'margin-top:4px;max-width:300px;white-space:normal';
        det.textContent = 'Funcional: ' + funcLabel(m.danoFuncional) + ' · Como: ' + (m.danoComo || '—') + ' · O que aconteceu: ' + (m.danoOcorrencia || '—') + (m.danoMarcadoEm ? ' · assinalado às ' + fmtHora_(m.danoMarcadoEm) + ' (devolução ' + (m.devolucaoOrigem === 'admin' ? 'feita pelo administrador' : 'normal') + ' às ' + fmtHora_(m.timestamp) + ')' : '');
        est.appendChild(det);
      }
    } else if (m.estado === 'transferido'){
      est.innerHTML = '<span class="badge cat">transferido</span>';
      if (m.nota){
        var detT = document.createElement('div'); detT.className = 'muted'; detT.style.cssText = 'margin-top:4px;max-width:260px;white-space:normal';
        detT.textContent = m.nota; est.appendChild(detT);
      }
    } else if (m.estado === 'reposto_admin'){ est.innerHTML = '<span class="badge cat">reposto pelo admin</span>'; }
    else if (m.tipo === 'levantamento' && m.prazo){ est.textContent = 'até ' + fmtPrazo_(m.prazo); }
    else { est.textContent = (m.tipo === 'devolucao' ? 'ok' : '—'); }

    var ac = tableActionsCell_(tr, 8);
    ac.appendChild(rowModalBtn_({
      kicker: 'Histórico de movimentos',
      title: m.itemNome,
      subtitle: m.armarioNome + ' · ' + tipoLabel(m.tipo),
      details: [
        { label: 'Data/Hora', value: fmtDateTime(m.timestamp) },
        { label: 'Tipo', value: tipoLabel(m.tipo) },
        { label: 'Valência', value: m.armarioNome },
        { label: 'Item', value: m.itemNome },
        { label: 'Quantidade', value: fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade) },
        { label: 'Pessoa', value: m.nomeUser },
        { label: 'Perfil', value: roleLabel(m.role) },
        { label: 'Estado', value: m.estado === 'danificado' ? 'Danificado' : (m.estado === 'transferido' ? (m.nota || 'Transferido') : (m.estado === 'reposto_admin' ? 'Reposto pelo admin' : (m.estado || '—'))) },
        { label: 'Prazo de devolução', value: m.prazo ? fmtPrazo_(m.prazo) : '—' },
        { label: 'Nota', value: m.nota || '', wide: true },
        { label: 'Funcional?', value: m.danoFuncional ? funcLabel(m.danoFuncional) : '' },
        { label: 'Como aconteceu', value: m.danoComo || '', wide: true },
        { label: 'O que aconteceu', value: m.danoOcorrencia || '', wide: true },
        { label: 'Danificado assinalado em', value: m.danoMarcadoEm ? fmtDateTime(m.danoMarcadoEm) : '' },
        { label: 'Origem da devolução', value: m.devolucaoOrigem === 'admin' ? 'Feita pelo administrador' : (m.devolucaoOrigem ? 'Normal' : '') },
        { label: 'Categoria', value: m.categoria === 'consumivel' ? 'Consumível' : (m.categoria ? 'Equipamento' : '') }
      ],
      fields: histState.arq ? [] : [
        { key: 'quantidade', label: 'Corrigir quantidade (' + unitLabel(m.unidade) + ')', type: 'number', value: m.quantidade, min: 0, step: 'any' }
      ],
      saveLabel: 'Guardar correção',
      onSave: function(v, fail){
        var q = Number(v.quantidade);
        if (!q || q <= 0){ fail('Indica uma quantidade válida.'); return; }
        // O servidor decide primeiro: aumentar um consumo/requisição que deixe o saldo abaixo de 0 é recusado.
        gsRun('api_adminUpdateMovementQty', adminState.token, m.id, q).then(function(res){
          if (!res || !res.ok){
            if (res && res.error === 'saldo_negativo'){
              fail('Esta correção deixaria o saldo em ' + fmtQty(res.saldoDepois) + ' ' + unitLabel(m.unidade) + '. O máximo para este movimento é ' + fmtQty(res.maximo) + ' ' + unitLabel(m.unidade) + '. Repõe stock primeiro, se for preciso.');
            } else if (res && res.error === 'nao_encontrado'){
              fail('Este movimento já não existe. Atualiza a página.');
            } else fail('Não foi possível guardar a correção.');
            return;
          }
          var delta = q - m.quantidade;
          adjustStockSaldo_(m.itemId, movementSign_(m.tipo) * delta);
          m.quantidade = q;
          closeRowModal_();
          renderAllAdminTabs(true);
          toast(res.negativo ? '⚠️ Movimento corrigido, mas o saldo ficou em ' + fmtQty(res.saldoDepois) + ' ' + unitLabel(m.unidade) + '. Repõe stock ou corrige o movimento.' : 'Movimento corrigido.');
        }).catch(function(){ fail('Erro de ligação. Confirma o movimento antes de repetir.'); });
      },
      actions: [
        { label: '📄 PDF deste movimento', onClick: function(){ exportPdf_([m], 'movimento-cte', true); } }
      ]
    }, true));
    ac.appendChild(actBtn_('📄', 'Exportar só este movimento em PDF', '', function(){ exportPdf_([m], 'movimento-cte', true); }));
    var btnDel_ = actBtn_('✕', 'Eliminar movimento', 'danger', function(){
      if (!confirm('Eliminar este movimento? O saldo é recalculado automaticamente.')) return;
      adjustStockSaldo_(m.itemId, -movementSign_(m.tipo) * m.quantidade);
      var stEl_ = dashCache.stock.filter(function(x){ return x.id === m.itemId; })[0];
      var ficouNeg_ = !!(stEl_ && movementSign_(m.tipo) > 0 && saldoNeg_(stEl_.saldo));
      dashCache.movements = dashCache.movements.filter(function(x){ return x.id !== m.id; });
      _lastHistRows = _lastHistRows.filter(function(id){ return id !== m.id; });
      histState.rows = histState.rows.filter(function(x){ return x.id !== m.id; });
      if (tr.parentNode) tr.parentNode.removeChild(tr);
      renderAllAdminTabs(true);
      toast(ficouNeg_ ? '⚠️ Movimento eliminado, mas o saldo de "' + m.itemNome + '" ficou em ' + fmtQty(stEl_.saldo) + ' ' + unitLabel(m.unidade) + '. Repõe stock ou corrige.' : 'Movimento eliminado.');
      bgRun_('api_adminDeleteMovement', adminState.token, m.id);
    });
    if (!histState.arq) ac.appendChild(btnDel_);
    tbody.appendChild(tr);
  });
  if (histState.cursor){
    var trm = document.createElement('tr'), tdm = document.createElement('td'); tdm.colSpan = 9; tdm.style.textAlign = 'center';
    var bm = document.createElement('button'); bm.type = 'button'; bm.className = 'btn secondary'; bm.textContent = 'Mostrar mais (movimentos mais antigos)';
    bm.addEventListener('click', function(){ bm.disabled = true; histCarregar_(true); });
    tdm.appendChild(bm); trm.appendChild(tdm); tbody.appendChild(trm);
  }
}
['hist-search','hist-filter-from','hist-filter-to','hist-filter-cabinet','hist-filter-tipo','hist-filter-danificado','hist-filter-arquivo'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderHistTab);
});

document.getElementById('hist-export').addEventListener('click', function(){
  gsRunLong_('api_adminExportCsv', adminState.token).then(function(res){
    if (!res.ok){ toast('Não foi possível exportar.'); return; }
    var blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'movimentos-cte.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  });
});

// O PDF gera-se aqui, no browser, com os dados que já estão no ecrã: instantâneo e sem depender do conversor do Google.
function describeHistFilters_(){
  var f = [];
  function dt(v){ return v ? v.split('-').reverse().join('/') : ''; }
  var cab = document.getElementById('hist-filter-cabinet'), tipo = document.getElementById('hist-filter-tipo');
  if (cab.value) f.push('Valência: ' + cab.options[cab.selectedIndex].textContent);
  if (tipo.value) f.push('Tipo: ' + tipo.options[tipo.selectedIndex].textContent);
  var from = document.getElementById('hist-filter-from').value, to = document.getElementById('hist-filter-to').value;
  if (from && to) f.push('Período: ' + dt(from) + ' a ' + dt(to)); else if (from) f.push('Desde ' + dt(from)); else if (to) f.push('Até ' + dt(to));
  var q = document.getElementById('hist-search').value.trim();
  if (q) f.push('Pesquisa: "' + q + '"');
  if (document.getElementById('hist-filter-danificado').checked) f.push('Só danificados');
  if (document.getElementById('hist-filter-arquivo') && document.getElementById('hist-filter-arquivo').checked) f.push('Arquivo (movimentos antigos)');
  return f;
}
function exportPdf_(movementIds, filename, ficha){
  // movementIds: lista de registos (objetos de movimento), já carregados do servidor
  var recs = (movementIds || []).filter(function(m){ return m && typeof m === 'object'; })
    .sort(function(x, y){ return String(x.timestamp).localeCompare(String(y.timestamp)); });
  var bytes;
  try{ bytes = pdfBytes_(buildHistoryPdf_(recs, { filters: ficha ? [] : describeHistFilters_(), ficha: !!ficha })); }
  catch(e){ toast('Não foi possível gerar o PDF.'); return; }
  var name = (filename || 'movimentos-cte.pdf').replace(/\.pdf$/, '') + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  var blob = new Blob([bytes], { type: 'application/pdf' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  toast('PDF gerado.');
}

function downloadBase64Pdf_(base64, filename){
  var binary = atob(base64);
  var bytes = new Uint8Array(binary.length);
  for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  var blob = new Blob([bytes], { type: 'application/pdf' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

// Traz do servidor TODOS os registos que cumprem os filtros (2000 de cada vez) e gera o PDF aqui.
document.getElementById('hist-export-pdf').addEventListener('click', function(){
  var btn = this, f = histFiltros_(), todos = [], n = 0;
  if (histState.local){
    if (!histState.rows.length){ toast('Não há registos para exportar com estes filtros.'); return; }
    exportPdf_(histState.rows, 'movimentos-cte'); return;
  }
  btn.disabled = true; toast('A reunir os registos…');
  function passo(cursor){
    return gsRunLong_('api_adminMovimentos', adminState.token, f, cursor, 2000).then(function(res){
      if (!res || !res.ok) throw new Error('falha');
      todos = todos.concat(res.linhas); n++;
      if (res.proximo && n < 100 && todos.length < 100000) return passo(res.proximo);
    });
  }
  passo(null).then(function(){
    btn.disabled = false;
    if (!todos.length){ toast('Não há registos para exportar com estes filtros.'); return; }
    exportPdf_(todos, 'movimentos-cte');
  }).catch(function(){ btn.disabled = false; toast('Não foi possível reunir os registos para o PDF.'); });
});

document.getElementById('settings-notify-submit').addEventListener('click', function(){
  var emailDmg = document.getElementById('settings-email-danificado').value.trim();
  var emailStock = document.getElementById('settings-email-stock').value.trim();
  var emailPed = document.getElementById('settings-email-pedidos').value.trim();
  var emailBugs = document.getElementById('settings-email-bugs').value.trim();
  var err = document.getElementById('settings-notify-error');
  err.textContent = '';
  gsRun('api_adminSetNotifySettings', adminState.token, emailDmg, emailStock, emailPed, emailBugs).then(function(res){
    if (!res.ok){ err.textContent = 'Não foi possível guardar.'; return; }
    toast('Emails de aviso guardados.');
  }).catch(function(){ err.textContent = 'Erro de ligação.'; });
});

function renderNotifyLog_(){
  gsRun('api_adminGetNotifyLog', adminState.token).then(function(res){
    var tbody = document.querySelector('#notify-log-table tbody');
    tbody.innerHTML = '';
    if (!res.ok) return;
    if (!res.log.length){
      tbody.appendChild(hexiEmptyRow_(6, 'empty', 'Ainda sem registos de envio', 'Os emails automáticos e avisos enviados vão aparecer aqui.')); return;
    }
    var tipos = { danificado: 'danificado', stock_baixo: 'stock baixo', teste: 'teste', pin: 'PIN', resumo: 'resumo semanal', backup: 'cópia de segurança', pedido: 'pedido de requisição', atraso: 'lembrete de atraso', feedback: 'feedback de professor', bug: 'bug do sistema', seguranca: 'segurança', horario: 'alteração de horário', sistema: 'sistema (reserva duradoura)' };
    var resultados = { enviado: '✅ enviado', erro: '❌ erro', ignorado: '⚠️ ignorado' };
    res.log.forEach(function(l){
      var tr = document.createElement('tr');
      tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
      tr.children[0].textContent = fmtDateTime(l.timestamp);
      tr.children[1].textContent = tipos[l.tipo] || l.tipo;
      tr.children[2].textContent = l.destinatario || '—';
      tr.children[3].textContent = resultados[l.resultado] || l.resultado;
      tr.children[4].textContent = l.detalhe || '';
      tableActionsCell_(tr, 5).appendChild(rowModalBtn_({
        kicker: 'Registo de envios',
        title: tipos[l.tipo] || l.tipo,
        subtitle: fmtDateTime(l.timestamp),
        details: [
          { label: 'Data/Hora', value: fmtDateTime(l.timestamp) },
          { label: 'Tipo', value: tipos[l.tipo] || l.tipo },
          { label: 'Destinatário', value: l.destinatario || '—', wide: true },
          { label: 'Resultado', value: resultados[l.resultado] || l.resultado },
          { label: 'Detalhe', value: l.detalhe || '—', wide: true }
        ]
      }, false));
      tbody.appendChild(tr);
    });
  }).catch(function(){});
}
document.getElementById('notify-log-refresh').addEventListener('click', renderNotifyLog_);

document.getElementById('settings-notify-test').addEventListener('click', function(){
  var btn = this;
  var emailDmg = document.getElementById('settings-email-danificado').value.trim();
  var emailStock = document.getElementById('settings-email-stock').value.trim();
  var emailPed = document.getElementById('settings-email-pedidos').value.trim();
  var emailBugs = document.getElementById('settings-email-bugs').value.trim();
  var err = document.getElementById('settings-notify-error');
  var out = document.getElementById('settings-notify-test-result');
  err.textContent = ''; out.textContent = '';
  if (!emailDmg && !emailStock && !emailPed && !emailBugs){ err.textContent = 'Preenche pelo menos um email para testar.'; return; }
  btn.disabled = true;
  // guarda primeiro o que está nos campos, para o teste usar exatamente isso
  gsRun('api_adminSetNotifySettings', adminState.token, emailDmg, emailStock, emailPed, emailBugs).then(function(sv){
    if (!sv.ok){ btn.disabled = false; err.textContent = 'Não foi possível guardar.'; return; }
    return gsRun('api_adminSendTestEmail', adminState.token).then(function(res){
      btn.disabled = false;
      if (!res.ok){ err.textContent = 'Não foi possível enviar o teste.'; return; }
      var needsAuth = false;
      res.results.forEach(function(r){
        var line = document.createElement('div');
        line.style.marginTop = '4px';
        if (r.ok){
          line.textContent = '✅ Teste enviado para ' + r.to + ' (' + r.label + '). Confirma a caixa de entrada e o spam.';
        } else {
          line.textContent = '❌ Falhou para ' + r.to + ' (' + r.label + '): ' + r.error;
          if (/autoriz|authoriz|permiss|permission/i.test(r.error)) needsAuth = true;
        }
        out.appendChild(line);
      });
      if (needsAuth){
        var tip = document.createElement('div');
        tip.style.cssText = 'margin-top:8px;padding:10px 12px;border:1px solid var(--amber);border-radius:6px;background:var(--amber-dim)';
        tip.textContent = 'Falta autorizar o envio de emails. No editor de Apps Script, escolhe a função autorizarEmails na lista junto ao botão Executar, clica em Executar e aceita as permissões (Rever permissões → a tua conta → Avançadas → Permitir). Depois volta a testar aqui.';
        out.appendChild(tip);
      }
      if (typeof res.quota === 'number'){
        var q = document.createElement('div'); q.className = 'muted'; q.style.marginTop = '6px';
        q.textContent = 'Emails que ainda podes enviar hoje: ' + res.quota;
        out.appendChild(q);
      }
      renderNotifyLog_();
    });
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});

function loadNotifySettings_(){
  gsRun('api_adminGetNotifySettings', adminState.token).then(function(res){
    if (!res.ok) return;
    document.getElementById('settings-email-danificado').value = res.emailDanificado || '';
    document.getElementById('settings-email-stock').value = res.emailStockBaixo || '';
    document.getElementById('settings-email-pedidos').value = res.emailPedidos || '';
    document.getElementById('settings-email-bugs').value = res.emailBugs || '';
  }).catch(function(){});
}

document.getElementById('settings-pw-submit').addEventListener('click', function(){
  var cur = document.getElementById('settings-pw-current').value.trim();
  var pw1 = document.getElementById('settings-pw-new').value.trim();
  var pw2 = document.getElementById('settings-pw-confirm').value.trim();
  var err = document.getElementById('settings-pw-error');
  err.textContent = '';
  if (!cur){ err.textContent = 'Indica a password atual.'; return; }
  if (pw1.length < 8){ err.textContent = 'A nova password tem de ter pelo menos 8 carateres.'; return; }
  if (pw1 !== pw2){ err.textContent = 'As passwords novas não coincidem.'; return; }
  gsRun('api_adminChangePassword', adminState.token, cur, pw1).then(function(res){
    if (!res.ok){
      err.textContent = res.error === 'password_atual_incorreta' ? 'A password atual está incorreta.' : 'Não foi possível alterar a password.';
      return;
    }
    if (res.token) adminState.token = res.token; // a versão mudou: esta sessão recebe um token novo
    document.getElementById('settings-pw-current').value = '';
    document.getElementById('settings-pw-new').value = '';
    document.getElementById('settings-pw-confirm').value = '';
    toast('Password alterada. As outras sessões de administração foram terminadas.');
  }).catch(function(){ err.textContent = 'Erro de ligação.'; });
});

/* ============================================================
   IMPORTAR UTILIZADORES
   ============================================================ */
var _importRows = [];
var _lastImportResults = [];
function parseRole_(t){
  var f = fold(t || '').trim().replace(/\s+/g, ' ');
  if (!f) return 'aluno';
  // "coord. júnior", "coordenador junior" e "coordenador do cte" (os acentos já foram removidos pelo fold)
  if (f.indexOf('coord') === 0){
    if (f.indexOf('junior') !== -1) return 'coordenador_junior';
    return 'coordenador_cte';
  }
  if (f.indexOf('prof') === 0) return 'professor';
  if (f.indexOf('alun') === 0 || f === 'a') return 'aluno';
  return null;
}
function isEmail_(e){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function parseImportText_(text){
  var out = [], seenEmail = {}, first = true;
  String(text || '').split(/\r?\n/).forEach(function(line){
    if (!line.trim()) return;
    var sep = line.indexOf('\t') !== -1 ? '\t' : (line.indexOf(';') !== -1 ? ';' : ',');
    var p = line.split(sep).map(function(x){ return x.trim(); });
    if (first){ first = false; if (fold(p[0]) === 'nome') return; } // cabeçalho
    var row = { nome: p[0] || '', tipo: p[1] || '', email: p[2] || '', role: parseRole_(p[1]), erro: '' };
    if (!row.nome) row.erro = 'Falta o nome.';
    else if (!row.role) row.erro = 'Tipo inválido (aluno, professor, coordenador júnior ou coordenação CTE).';
    else if (row.email && !isEmail_(row.email)) row.erro = 'Email inválido.';
    else if (row.email && seenEmail[row.email.toLowerCase()]) row.erro = 'Email repetido na lista.';
    if (row.email && !row.erro) seenEmail[row.email.toLowerCase()] = true;
    out.push(row);
  });
  return out;
}
document.getElementById('import-preview').addEventListener('click', function(){
  var err = document.getElementById('import-error'); err.textContent = '';
  document.getElementById('import-result').classList.add('hidden');
  _importRows = parseImportText_(document.getElementById('import-text').value);
  var box = document.getElementById('import-preview-box');
  if (!_importRows.length){ box.classList.add('hidden'); err.textContent = 'Cola primeiro a lista.'; return; }
  if (_importRows.length > 300){ box.classList.add('hidden'); err.textContent = 'No máximo 300 pessoas de cada vez.'; return; }
  var tbody = document.querySelector('#import-table tbody'); tbody.innerHTML = '';
  _importRows.forEach(function(r){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.nome || '—';
    tr.children[1].textContent = r.role ? roleLabel(r.role) : (r.tipo || '—');
    tr.children[2].textContent = r.email || '—';
    tr.children[3].textContent = r.erro ? '❌ ' + r.erro : '✅ pronto';
    if (r.erro) tr.className = 'low';
    tbody.appendChild(tr);
  });
  var ok = _importRows.filter(function(r){ return !r.erro; }).length;
  var go = document.getElementById('import-go');
  go.textContent = 'Importar ' + ok + ' utilizador' + (ok === 1 ? '' : 'es');
  go.disabled = ok === 0;
  box.classList.remove('hidden');
});
document.getElementById('import-go').addEventListener('click', function(){
  var btn = this;
  var valid = _importRows.filter(function(r){ return !r.erro; });
  if (!valid.length) return;
  var send = document.getElementById('import-send').checked;
  var comEmail = valid.filter(function(r){ return r.email; }).length;
  if (!confirm('Importar ' + valid.length + ' utilizador(es)?' + (send && comEmail ? '\nSerão enviados ' + comEmail + ' email(s) com o PIN.' : ''))) return;
  btn.disabled = true;
  gsRunLong_('api_adminImportUsers', adminState.token, valid.map(function(r){ return { nome: r.nome, role: r.role, email: r.email }; }), send).then(function(res){
    btn.disabled = false;
    if (!res.ok){ document.getElementById('import-error').textContent = res.error === 'lista_grande' ? 'No máximo 300 pessoas de cada vez.' : 'Não foi possível importar.'; return; }
    _lastImportResults = res.results;
    var tbody = document.querySelector('#import-result-table tbody'); tbody.innerHTML = '';
    res.results.forEach(function(r){
      var tr = document.createElement('tr');
      tr.innerHTML = '<td></td><td></td><td></td><td></td>';
      tr.children[0].textContent = r.nome;
      tr.children[1].textContent = roleLabel(r.role);
      if (r.pin){ var pill = document.createElement('span'); pill.className = 'pin-pill'; pill.textContent = r.pin; tr.children[2].appendChild(pill); } else tr.children[2].textContent = '—';
      var st;
      if (r.estado !== 'criado') st = '⚠️ ignorado — ' + r.motivo;
      else if (r.emailStatus === 'enviado') st = '✅ criado · email enviado';
      else if (r.emailStatus === 'erro') st = '✅ criado · ❌ email falhou (' + (r.emailError || 'erro') + ')';
      else if (r.emailStatus === 'nao_enviado') st = '✅ criado · email não enviado (opção desligada)';
      else st = '✅ criado · sem email';
      tr.children[3].textContent = st;
      tbody.appendChild(tr);
    });
    document.getElementById('import-result').classList.remove('hidden');
    document.getElementById('import-preview-box').classList.add('hidden');
    document.getElementById('import-text').value = '';
    toast(res.criados + ' utilizador(es) criado(s).');
    refreshDashboard(true);
  }).catch(function(){ btn.disabled = false; document.getElementById('import-error').textContent = 'Erro de ligação. Confirma na lista quem foi criado antes de repetir.'; });
});
document.getElementById('import-csv').addEventListener('click', function(){
  var rows = [['Nome', 'Tipo', 'Email', 'PIN', 'Estado']];
  _lastImportResults.forEach(function(r){ rows.push([r.nome, roleLabel(r.role), r.email, r.pin, r.estado === 'criado' ? 'criado' : ('ignorado: ' + r.motivo)]); });
  var csv = '\uFEFF' + rows.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'utilizadores-importados.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
});

/* ============================================================
   DANIFICADOS (estado de reparação)
   ============================================================ */
var DMG_LABELS = { por_avaliar: 'Por avaliar', em_reparacao: 'Em reparação', reparado: 'Reparado', libertado: 'Libertado (utilizável)', abatido: 'Abatido' };
function isDmgOpen_(d){ return d.estadoReparacao === 'por_avaliar' || d.estadoReparacao === 'em_reparacao'; }

function renderDamagedTab(){
  if (!dashCache) return;
  var tbody = document.querySelector('#dmg-table tbody');
  tbody.innerHTML = '';
  var list = dashCache.damaged || [];
  var fEstado = document.getElementById('dmg-filter-estado').value;
  var q = fold(document.getElementById('dmg-search').value).trim();
  var open = list.filter(isDmgOpen_).length;
  document.getElementById('dmg-summary').textContent = open + ' por tratar · ' + list.length + ' no total';
  var rows = list.filter(function(d){
    if (fEstado === 'pend' && !isDmgOpen_(d)) return false;
    if (fEstado && fEstado !== 'pend' && d.estadoReparacao !== fEstado) return false;
    if (q && fold([d.itemNome, d.armarioNome, d.nomeUser, d.danoComo, d.danoOcorrencia, d.nota].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(10, list.length ? 'search' : 'happy', list.length ? 'Sem avarias neste filtro' : 'Sem equipamento danificado', list.length ? 'Ajusta o filtro de estado ou pesquisa por outro item.' : 'Tudo operacional no laboratório neste momento!')); return;
  }
  rows.forEach(function(d){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    if (isDmgOpen_(d)) tr.className = 'low';
    tr.children[0].textContent = fmtDateTime(d.timestamp);
    tr.children[1].textContent = d.armarioNome;
    tr.children[2].textContent = d.itemNome;
    tr.children[3].textContent = fmtQty(d.quantidade) + ' ' + unitLabel(d.unidade);
    tr.children[4].textContent = d.nomeUser;
    tr.children[5].textContent = d.danoFuncional ? funcLabel(d.danoFuncional) : '—';
    var desc = (d.danoComo || '—') + (d.danoOcorrencia ? ' · ' + d.danoOcorrencia : '') + (d.marcadoEm ? ' — assinalado às ' + fmtHora_(d.marcadoEm) + ', depois da devolução ' + (d.origem === 'admin' ? 'feita pelo administrador' : 'normal') + ' às ' + fmtHora_(d.timestamp) : '');
    tr.children[6].textContent = desc;
    tr.children[6].style.cssText = 'max-width:320px;white-space:normal';

    tr.children[7].textContent = DMG_LABELS[d.estadoReparacao] || d.estadoReparacao;
    tr.children[8].innerHTML = '';
    var notaSpan = document.createElement('div');
    notaSpan.textContent = d.nota || (d.anexoUrl ? '' : '—');
    tr.children[8].appendChild(notaSpan);
    if (d.anexoUrl && /^https?:\/\//i.test(d.anexoUrl)){
      var linkA = document.createElement('a');
      linkA.href = d.anexoUrl;
      linkA.target = '_blank';
      linkA.rel = 'noopener noreferrer';
      linkA.className = 'dmg-anexo-link';
      linkA.textContent = '📎 Abrir anexo';
      tr.children[8].appendChild(linkA);
    }
    tr.children[8].style.cssText = 'max-width:220px;white-space:normal';

    // Estado, nota e anexo de reparação alteram-se na janela de detalhes.
    tableActionsCell_(tr, 9).appendChild(rowModalBtn_({
      kicker: 'Equipamento danificado',
      title: d.itemNome,
      subtitle: d.armarioNome + ' · ' + (DMG_LABELS[d.estadoReparacao] || d.estadoReparacao),
      details: [
        { label: 'Devolvido em', value: fmtDateTime(d.timestamp) },
        { label: 'Estado da reparação', value: DMG_LABELS[d.estadoReparacao] || d.estadoReparacao },
        { label: 'Valência', value: d.armarioNome },
        { label: 'Item', value: d.itemNome },
        { label: 'Quantidade', value: fmtQty(d.quantidade) + ' ' + unitLabel(d.unidade) },
        { label: 'Devolvido por', value: d.nomeUser },
        { label: 'Funcional?', value: d.danoFuncional ? funcLabel(d.danoFuncional) : '—' },
        { label: 'Como aconteceu', value: d.danoComo || '—', wide: true },
        { label: 'O que aconteceu', value: d.danoOcorrencia || '—', wide: true },
        { label: 'Assinalado em', value: d.marcadoEm ? fmtDateTime(d.marcadoEm) : '' },
        { label: 'Origem', value: d.origem === 'admin' ? 'Devolução feita pelo administrador' : 'Devolução normal' },
        { label: 'Nota do responsável', value: d.nota || '—', wide: true },
        { label: 'Anexo / foto', value: d.anexoUrl || '—', wide: true }
      ],
      fields: [
        { key: 'estado', label: 'Estado da reparação', type: 'select', value: d.estadoReparacao,
          options: Object.keys(DMG_LABELS).map(function(k){ return { value: k, label: DMG_LABELS[k] }; }) },
        { key: 'nota', label: 'Nota do responsável', type: 'textarea', value: d.nota || '', maxlength: 300, placeholder: 'ex.: enviado para reparação, peça encomendada' },
        { key: 'anexoUrl', label: 'Link para foto / anexo (Drive, etc.)', type: 'text', value: d.anexoUrl || '', maxlength: 500, placeholder: 'https://drive.google.com/…' }
      ],
      actions: [
        {
          label: 'Ver histórico deste equipamento',
          className: 'btn secondary',
          onClick: function(){
            closeRowModal_();
            var grp = dmgHistoryGroups_().filter(function(g){
              return g.key === dmgEquipKey_(d.armarioNome, d.itemNome);
            })[0];
            if (grp) openDmgTimelineModal_(grp);
            else toast('Sem histórico adicional para este equipamento.');
          }
        }
      ].concat(d.anexoUrl && /^https?:\/\//i.test(d.anexoUrl) ? [{
        label: '📎 Abrir anexo',
        className: 'btn secondary',
        onClick: function(){ window.open(d.anexoUrl, '_blank', 'noopener,noreferrer'); }
      }] : []),
      onSave: function(v, fail){
        var url = String(v.anexoUrl || '').trim();
        if (url && !/^https?:\/\/\S+$/i.test(url)){
          if (fail) fail('O link deve começar por https:// ou http://');
          else toast('O link deve começar por https:// ou http://');
          return;
        }
        if (v.estado === 'abatido' && d.estadoReparacao !== 'abatido' && !confirm('Abater "' + d.itemNome + '"? Deixa de contar para o stock disponível.')) return;
        closeRowModal_();
        setDamageStatus_(d, v.estado, v.nota, url);
      }
    }, true));
    tbody.appendChild(tr);
  });
}
function setDamageStatus_(d, estado, nota, anexoUrl){
  d.estadoReparacao = estado;
  if (nota !== null && nota !== undefined) d.nota = nota;
  if (anexoUrl !== null && anexoUrl !== undefined) d.anexoUrl = anexoUrl;
  renderAllAdminTabs();
  toast('Estado atualizado.');
  bgRun_('api_adminSetDamageStatus', adminState.token, d.id, estado, nota, anexoUrl).then(function(res){
    if (res && res.ok) syncDashboard_(); // a disponibilidade no stock também muda
  });
}
['dmg-filter-estado', 'dmg-search'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderDamagedTab);
});

/* ---- Histórico de manutenção por equipamento (agrupado a partir de dashCache.damaged) ---- */
function dmgEquipKey_(armario, item){
  return fold(String(armario || '').trim()) + '||' + fold(String(item || '').trim());
}
function dmgHistoryGroups_(){
  var map = {}, out = [];
  ((dashCache && dashCache.damaged) || []).forEach(function(d){
    var key = dmgEquipKey_(d.armarioNome, d.itemNome);
    if (!map[key]){
      map[key] = {
        key: key,
        armarioNome: d.armarioNome || '—',
        itemNome: d.itemNome || '—',
        events: [],
        abertas: 0,
        reparadas: 0,
        abatidas: 0,
        ultimaTs: 0,
        ultimoEstado: ''
      };
      out.push(map[key]);
    }
    var g = map[key];
    g.events.push(d);
    if (isDmgOpen_(d)) g.abertas++;
    else if (d.estadoReparacao === 'reparado' || d.estadoReparacao === 'libertado') g.reparadas++;
    else if (d.estadoReparacao === 'abatido') g.abatidas++;
    var t = new Date(d.marcadoEm || d.timestamp).getTime() || 0;
    if (t >= g.ultimaTs){ g.ultimaTs = t; g.ultimoEstado = d.estadoReparacao; }
  });
  out.forEach(function(g){
    g.events.sort(function(a, b){
      return (new Date(b.marcadoEm || b.timestamp).getTime() || 0) - (new Date(a.marcadoEm || a.timestamp).getTime() || 0);
    });
  });
  out.sort(function(a, b){
    if (b.abertas !== a.abertas) return b.abertas - a.abertas;
    if (b.events.length !== a.events.length) return b.events.length - a.events.length;
    return b.ultimaTs - a.ultimaTs;
  });
  return out;
}
function openDmgTimelineModal_(g){
  if (!g) return;
  var html = '<div class="dmg-timeline">' + g.events.map(function(ev){
    var estado = DMG_LABELS[ev.estadoReparacao] || ev.estadoReparacao || '—';
    var openCls = isDmgOpen_(ev) ? ' is-open' : (ev.estadoReparacao === 'abatido' ? ' is-retired' : ' is-done');
    var causa = [ev.danoComo || '', ev.danoOcorrencia || ''].filter(Boolean).join(' · ');
    return '<div class="dmg-tl-item' + openCls + '">' +
      '<div class="dmg-tl-head"><strong>' + esc(estado) + '</strong><span>' + esc(fmtDateTime(ev.timestamp)) + '</span></div>' +
      '<div class="dmg-tl-meta">' + esc(fmtQty(ev.quantidade) + ' ' + unitLabel(ev.unidade)) + ' · ' + esc(ev.nomeUser || '—') + (ev.danoFuncional ? ' · ' + esc(funcLabel(ev.danoFuncional)) : '') + '</div>' +
      (causa ? '<div class="dmg-tl-desc">' + esc(causa) + '</div>' : '') +
      (ev.nota ? '<div class="dmg-tl-note"><b>Nota:</b> ' + esc(ev.nota) + '</div>' : '') +
    '</div>';
  }).join('') + '</div>';

  openRowModal_({
    kicker: 'Histórico de manutenção',
    title: g.itemNome,
    subtitle: g.armarioNome + ' · ' + g.events.length + ' registo' + (g.events.length === 1 ? '' : 's'),
    details: [
      { label: 'Ocorrências', value: String(g.events.length) },
      { label: 'Em aberto', value: String(g.abertas) },
      { label: 'Reparadas / libertadas', value: String(g.reparadas) },
      { label: 'Abatidas', value: String(g.abatidas) },
      { label: 'Linha temporal', html: html, wide: true }
    ],
    actions: [
      {
        label: 'Abrir nos registos',
        className: 'btn',
        onClick: function(){
          closeRowModal_();
          document.getElementById('dmg-filter-estado').value = '';
          var s = document.getElementById('dmg-search');
          s.value = g.itemNome;
          renderDamagedTab();
          goTab_('dmg', 'registos');
        }
      }
    ]
  });
}
function renderDmgHistoryTab_(){
  if (!dashCache) return;
  var tbody = document.querySelector('#dmg-hist-table tbody');
  var sumEl = document.getElementById('dmg-hist-summary');
  if (!tbody || !sumEl) return;
  tbody.innerHTML = '';
  var all = dmgHistoryGroups_();
  var f = (document.getElementById('dmg-hist-filter') || {}).value || '';
  var q = fold((document.getElementById('dmg-hist-search') || {}).value || '').trim();
  var repeat = all.filter(function(g){ return g.events.length >= 2; }).length;
  sumEl.textContent = all.length + ' equipamento' + (all.length === 1 ? '' : 's') + ' · ' + repeat + ' reincidente' + (repeat === 1 ? '' : 's');
  var rows = all.filter(function(g){
    if (f === 'open' && g.abertas === 0) return false;
    if (f === 'repeat' && g.events.length < 2) return false;
    if (f === 'abatido' && g.abatidas === 0) return false;
    if (q){
      var hay = [g.armarioNome, g.itemNome].concat(g.events.map(function(e){ return (e.danoComo || '') + ' ' + (e.danoOcorrencia || '') + ' ' + (e.nota || ''); })).join(' ');
      if (fold(hay).indexOf(q) === -1) return false;
    }
    return true;
  });
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(9, all.length ? 'search' : 'happy', all.length ? 'Sem equipamentos neste filtro' : 'Ainda sem registos de manutenção', all.length ? 'Tenta limpar a pesquisa ou selecionar outro estado.' : 'Nenhum equipamento precisou de reparação até agora.')); return;
  }
  rows.forEach(function(g){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    if (g.abertas > 0) tr.className = 'low';
    tr.children[0].textContent = g.armarioNome;
    tr.children[1].textContent = g.itemNome;
    tr.children[2].textContent = String(g.events.length) + (g.events.length >= 2 ? ' (reincidente)' : '');
    tr.children[3].textContent = String(g.abertas);
    tr.children[4].textContent = String(g.reparadas);
    tr.children[5].textContent = String(g.abatidas);
    tr.children[6].textContent = g.ultimaTs ? fmtDateTime(g.ultimaTs) : '—';
    tr.children[7].textContent = g.abertas > 0 ? 'Com pendências' : (DMG_LABELS[g.ultimoEstado] || '—');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'act primary';
    btn.textContent = 'Linha temporal';
    btn.addEventListener('click', function(){ openDmgTimelineModal_(g); });
    tableActionsCell_(tr, 8).appendChild(btn);
    tbody.appendChild(tr);
  });
}
['dmg-hist-filter', 'dmg-hist-search'].forEach(function(id){
  var el = document.getElementById(id);
  if (el) ligarFiltro_(el, renderDmgHistoryTab_);
});

/* ============================================================
   GRÁFICOS (sem bibliotecas: barras em HTML/CSS, seguem o tema)
   ============================================================ */
var MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function lastMonths_(n){
  var out = [], now = new Date();
  for (var i = n - 1; i >= 0; i--){
    var x = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(x.getFullYear() + '-' + ('0' + (x.getMonth() + 1)).slice(-2));
  }
  return out;
}
function monthLabel_(k){ var p = k.split('-'); return MESES[Number(p[1]) - 1] + ' ' + p[0].slice(2); }
function vbarsInto_(el, labels, values){
  el.innerHTML = '';
  var total = values.reduce(function(a, b){ return a + b; }, 0);
  if (!total){ var e = document.createElement('div'); e.className = 'chart-empty'; e.textContent = 'Sem dados neste período.'; el.appendChild(e); return; }
  var max = Math.max.apply(null, values.concat([1]));
  var wrap = document.createElement('div'); wrap.className = 'vbars';
  values.forEach(function(v, i){
    var col = document.createElement('div'); col.className = 'vbar';
    var plot = document.createElement('div'); plot.className = 'plot';
    var pct = Math.round(v / max * 88);
    var fill = document.createElement('div'); fill.className = 'fill'; fill.style.height = pct + '%';
    var val = document.createElement('div'); val.className = 'val'; val.style.bottom = 'calc(' + pct + '% + 3px)'; val.textContent = v ? fmtQty(v) : '';
    plot.appendChild(fill); plot.appendChild(val);
    var lbl = document.createElement('div'); lbl.className = 'lbl'; lbl.textContent = labels[i];
    col.appendChild(plot); col.appendChild(lbl); wrap.appendChild(col);
  });
  el.appendChild(wrap);
}
// rows: [{label, value, suffix}]
function hbarsInto_(el, rows, max){
  el.innerHTML = '';
  if (!rows.length){ var e = document.createElement('div'); e.className = 'chart-empty'; e.textContent = 'Sem dados neste período.'; el.appendChild(e); return; }
  var top = Math.max.apply(null, rows.map(function(r){ return r.value; }).concat([1]));
  rows.slice(0, max || 8).forEach(function(r){
    var row = document.createElement('div'); row.className = 'hrow';
    var l = document.createElement('div'); l.className = 'hlabel'; l.textContent = r.label; l.title = r.label;
    var tr = document.createElement('div'); tr.className = 'htrack';
    var f = document.createElement('div'); f.className = 'hfill'; f.style.width = Math.round(r.value / top * 100) + '%'; tr.appendChild(f);
    var v = document.createElement('div'); v.className = 'hval'; v.textContent = fmtQty(r.value) + (r.suffix ? ' ' + r.suffix : '');
    row.appendChild(l); row.appendChild(tr); row.appendChild(v); el.appendChild(row);
  });
}
function groupSum_(movs, keyFn, valFn){
  var map = {};
  movs.forEach(function(m){ var k = keyFn(m); map[k] = (map[k] || 0) + valFn(m); });
  return Object.keys(map).map(function(k){ return { label: k, value: map[k] }; }).sort(function(a, b){ return b.value - a.value; });
}
function renderChartsLocal_(){
  if (!dashCache) return;
  var selCab = document.getElementById('chart-cabinet');
  var prev = selCab.value;
  selCab.innerHTML = '<option value="">Todas</option>';
  dashCache.cabinets.forEach(function(c){ var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome; selCab.appendChild(o); });
  if (prev && dashCache.cabinets.some(function(c){ return c.id === prev; })) selCab.value = prev;
  var n = Number(document.getElementById('chart-period').value) || 6;
  var months = lastMonths_(n), first = months[0], cab = selCab.value;
  var movs = dashCache.movements.filter(function(m){
    return String(m.timestamp || '').slice(0, 7) >= first && (!cab || m.armarioId === cab);
  });
  var uso = movs.filter(function(m){ return m.tipo === 'consumo' || m.tipo === 'levantamento'; });
  var labels = months.map(monthLabel_);
  vbarsInto_(document.getElementById('chart-month'), labels, months.map(function(k){
    return uso.filter(function(m){ return String(m.timestamp).slice(0, 7) === k; }).length;
  }));
  vbarsInto_(document.getElementById('chart-damage'), labels, months.map(function(k){
    return movs.filter(function(m){ return m.estado === 'danificado' && m.tipo === 'devolucao' && String(m.timestamp).slice(0, 7) === k; }).length;
  }));
  hbarsInto_(document.getElementById('chart-cab'), groupSum_(uso, function(m){ return m.armarioNome || '—'; }, function(){ return 1; }), 8);
  hbarsInto_(document.getElementById('chart-equip'),
    groupSum_(movs.filter(function(m){ return m.tipo === 'levantamento'; }), function(m){ return m.itemNome; }, function(){ return 1; }), 8);
  var consWrap = document.getElementById('chart-cons'); consWrap.innerHTML = '';
  var cons = movs.filter(function(m){ return m.tipo === 'consumo'; });
  var units = [];
  cons.forEach(function(m){ var u = unitLabel(m.unidade); if (units.indexOf(u) === -1) units.push(u); });
  if (!units.length){ var e = document.createElement('div'); e.className = 'chart-empty'; e.textContent = 'Sem consumos neste período.'; consWrap.appendChild(e); }
  units.forEach(function(u){
    var box = document.createElement('div');
    var t = document.createElement('div'); t.className = 'muted'; t.style.fontWeight = '600';
    t.textContent = u === 'g' ? 'Em gramas (g)' : u === 'ml' ? 'Em mililitros (ml)' : 'Em unidades (un)';
    box.appendChild(t);
    var body = document.createElement('div'); box.appendChild(body); consWrap.appendChild(box);
    var rows = groupSum_(cons.filter(function(m){ return unitLabel(m.unidade) === u; }), function(m){ return m.itemNome; }, function(m){ return Number(m.quantidade) || 0; });
    rows.forEach(function(r){ r.suffix = u; });
    hbarsInto_(body, rows, 8);
  });
  renderOccCharts_(null);
}
var _occLastData = null;
function fmtDataCurta_(iso){
  var p = String(iso || '').split('-');
  if (p.length !== 3) return String(iso || '');
  var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  if (isNaN(dt.getTime())) return String(iso || '');
  return ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][dt.getDay()] + ' ' + p[2] + '/' + p[1] + '/' + p[0];
}
function renderOccCharts_(occ){
  var kpis = document.getElementById('chart-occ-kpis');
  var elSalas = document.getElementById('chart-occ-salas');
  var elDow = document.getElementById('chart-occ-dow');
  var elDates = document.getElementById('chart-occ-dates');
  var elPcs = document.getElementById('chart-occ-pcs');
  var btnCsv = document.getElementById('chart-occ-csv');
  if (!kpis || !elSalas || !elDow || !elDates || !elPcs) return;
  _occLastData = occ || null;
  if (btnCsv) btnCsv.disabled = !occ;
  if (!occ){
    kpis.innerHTML = '';
    elSalas.innerHTML = '<div class="chart-empty">Atualiza o Code.gs para ver a taxa de ocupação das salas e PCs.</div>';
    elDow.innerHTML = '';
    elDates.innerHTML = '';
    elPcs.innerHTML = '';
    return;
  }
  var r = occ.resumo || {};
  kpis.innerHTML = '';
  [
    { v: String(r.totalSessoes || 0), l: 'Sessões de PC' },
    { v: fmtQty(r.totalHoras || 0) + ' h', l: 'Horas de utilização' },
    { v: String(r.totalAberturas || 0), l: 'Aberturas de sala' },
    { v: r.salaMaisUsada || '—', l: 'Sala mais usada' },
    { v: r.diaPico || '—', l: 'Dia de pico' }
  ].forEach(function(k){
    var box = document.createElement('div'); box.className = 'pc-kpi';
    var b = document.createElement('b'); b.textContent = k.v; b.style.fontSize = k.v.length > 12 ? '15px' : '';
    var s = document.createElement('small'); s.textContent = k.l;
    box.appendChild(b); box.appendChild(s);
    kpis.appendChild(box);
  });

  var salaRows = (occ.porSala || []).map(function(s){
    var taxaTxt = s.taxaOcupacao != null ? ' (' + fmtQty(s.taxaOcupacao) + '%)' : '';
    return {
      label: s.nome + taxaTxt,
      value: s.horasUsadas || 0,
      suffix: 'h · ' + (s.sessoes || 0) + ' sess.'
    };
  });
  hbarsInto_(elSalas, salaRows, 12);

  var dow = occ.diasSemana || [];
  vbarsInto_(elDow, dow.map(function(d){ return d.label; }), dow.map(function(d){ return d.sessoes || 0; }));

  elDates.innerHTML = '';
  var pico = occ.datasPico || [];
  if (pico.length){
    var h = document.createElement('div');
    h.className = 'muted';
    h.style.cssText = 'font-weight:600;margin-bottom:6px;font-size:12px';
    h.textContent = 'Datas com maior utilização';
    elDates.appendChild(h);
    var list = document.createElement('div');
    list.className = 'occ-dates-list';
    pico.forEach(function(d){
      var row = document.createElement('div'); row.className = 'occ-date-row';
      var l = document.createElement('span'); l.textContent = fmtDataCurta_(d.data);
      var v = document.createElement('strong'); v.textContent = d.sessoes + ' sess. · ' + fmtQty(d.horas) + ' h';
      row.appendChild(l); row.appendChild(v);
      list.appendChild(row);
    });
    elDates.appendChild(list);
  }

  var pcRows = (occ.pcsMaisUsados || []).map(function(p){
    return { label: p.label, value: p.value || 0, suffix: 'h (' + (p.sessoes || 0) + ' sess.)' };
  });
  hbarsInto_(elPcs, pcRows, 12);
}

var _chartSeq = 0;
function renderChartsTab(){
  if (!dashCache) return;
  var selCab = document.getElementById('chart-cabinet'), prev = selCab.value;
  selCab.innerHTML = '<option value="">Todas</option>';
  dashCache.cabinets.forEach(function(c){ var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome; selCab.appendChild(o); });
  if (prev && dashCache.cabinets.some(function(c){ return c.id === prev; })) selCab.value = prev;
  var n = Number(document.getElementById('chart-period').value) || 6;
  var months = lastMonths_(n), seq = ++_chartSeq;
  gsRunQ('api_adminGraficos', adminState.token, months, selCab.value).then(function(res){
    if (seq !== _chartSeq) return;
    if (!res || !res.ok){ renderChartsLocal_(); return; }
    var labels = months.map(monthLabel_);
    vbarsInto_(document.getElementById('chart-month'), labels, res.uso);
    vbarsInto_(document.getElementById('chart-damage'), labels, res.dano);
    hbarsInto_(document.getElementById('chart-cab'), res.porValencia, 8);
    hbarsInto_(document.getElementById('chart-equip'), res.equipamento, 8);
    var consWrap = document.getElementById('chart-cons'); consWrap.innerHTML = '';
    if (!res.consumos.length){ var e = document.createElement('div'); e.className = 'chart-empty'; e.textContent = 'Sem consumos neste período.'; consWrap.appendChild(e); }
    res.consumos.forEach(function(g){
      var box = document.createElement('div');
      var t = document.createElement('div'); t.className = 'muted'; t.style.fontWeight = '600';
      t.textContent = g.unidade === 'g' ? 'Em gramas (g)' : g.unidade === 'ml' ? 'Em mililitros (ml)' : 'Em unidades (un)';
      box.appendChild(t);
      var body = document.createElement('div'); box.appendChild(body); consWrap.appendChild(box);
      g.linhas.forEach(function(r){ r.suffix = g.unidade; });
      hbarsInto_(body, g.linhas, 8);
    });
    renderOccCharts_(res.ocupacaoSalas || null);
  }).catch(function(e){
    if (seq !== _chartSeq) return;
    if (e && e.message === 'metodo_desconhecido') renderChartsLocal_(); else toast('Erro de ligação.');
  });
}
['chart-period', 'chart-cabinet'].forEach(function(id){ document.getElementById(id).addEventListener('change', renderChartsTab); });
(function bindOccCsv_(){
  var btn = document.getElementById('chart-occ-csv');
  if (!btn) return;
  btn.addEventListener('click', function(){
    if (!_occLastData){ toast('Sem dados de ocupação para exportar.'); return; }
    var linhas = [['Secção', 'Nome / Dia / Data', 'PCs ativos / Sala', 'Aberturas', 'Sessões', 'Horas usadas', 'Capacidade estimada (h)', 'Taxa ocupação (%)']];
    (_occLastData.porSala || []).forEach(function(s){
      linhas.push(['Sala', s.nome, s.pcsAtivos, s.aberturas, s.sessoes, s.horasUsadas, s.capacidadeHoras, s.taxaOcupacao != null ? s.taxaOcupacao : '']);
    });
    (_occLastData.diasSemana || []).forEach(function(d){
      linhas.push(['Dia da semana', d.label, '', '', d.sessoes, d.horas, '', '']);
    });
    (_occLastData.datasPico || []).forEach(function(d){
      linhas.push(['Data de pico', d.data, '', '', d.sessoes, d.horas, '', '']);
    });
    (_occLastData.pcsMaisUsados || []).forEach(function(p){
      linhas.push(['Computador', p.nome || p.label, p.sala || '', '', p.sessoes, p.value, '', '']);
    });
    var csv = '\uFEFF' + linhas.map(function(r){
      return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'ocupacao-salas-pcs-' + (document.getElementById('chart-period').value || '6') + 'm.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  });
})();


/* ============================================================
   AUTOMAÇÕES: RESUMO SEMANAL E CÓPIAS DE SEGURANÇA
   ============================================================ */
function authHint_(msg){
  var m = String(msg || 'erro');
  if (/autoriz|authoriz|permiss|permission/i.test(m))
    return 'Falta autorizar o Drive. No editor de Apps Script, escolhe a função ativarAutomacoes, clica em Executar e aceita as permissões (Rever permissões → a tua conta → Avançadas → Permitir); depois faz Implementar → Gerir implementações → ✏️ → Nova versão.';
  return 'A cópia falhou: ' + m;
}
var DIAS = ['Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado', 'Domingo'];
function fillSelect_(id, options){
  var sel = document.getElementById(id); sel.innerHTML = '';
  options.forEach(function(o){ var op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
}
function initAutomationSelects_(){
  var dias = DIAS.map(function(d, i){ return [String(i + 1), d]; });
  var horas = []; for (var h = 0; h < 24; h++) horas.push([String(h), ('0' + h).slice(-2) + ':00']);
  fillSelect_('dg-dia', dias); fillSelect_('bk-dia', dias);
  fillSelect_('dg-hora', horas); fillSelect_('bk-hora', horas);
}
initAutomationSelects_();
function syncBackupDayVisibility_(){
  document.getElementById('bk-dia-wrap').classList.toggle('hidden', document.getElementById('bk-freq').value !== 'semanal');
}
document.getElementById('bk-freq').addEventListener('change', syncBackupDayVisibility_);

var _automation = null;
function loadAutomation_(){
  gsRun('api_adminGetAutomation', adminState.token).then(function(res){
    if (!res.ok) return;
    _automation = res;
    document.getElementById('dg-ativo').checked = !!res.digest.ativo;
    document.getElementById('dg-dia').value = String(res.digest.dia);
    document.getElementById('dg-hora').value = String(res.digest.hora);
    document.getElementById('dg-email').value = res.digest.email || '';
    document.getElementById('dg-atraso').checked = !res.atraso || res.atraso.ativo !== false;
    document.getElementById('bk-ativo').checked = !!res.backup.ativo;
    document.getElementById('bk-freq').value = res.backup.freq;
    document.getElementById('bk-dia').value = String(res.backup.dia);
    document.getElementById('bk-hora').value = String(res.backup.hora);
    document.getElementById('bk-email').value = res.backup.email || '';
    document.getElementById('dg-tz').textContent = 'Horas no fuso horário do projeto: ' + (res.tz || '—') + '. O envio acontece na primeira verificação (de 10 em 10 minutos) a partir da hora escolhida.';
    syncBackupDayVisibility_();
    renderBackupStatus_(res);
    updateBackupBanner_(res);
    renderHomeTab();
  }).catch(function(){});
}
function daysSince_(iso){ var t = new Date(iso).getTime(); return isNaN(t) ? null : Math.floor((Date.now() - t) / 86400000); }
function renderBackupStatus_(res){
  var st = document.getElementById('bk-status'); st.innerHTML = '';
  function line(txt, cls){ var d = document.createElement('div'); d.textContent = txt; if (cls) d.className = cls; st.appendChild(d); }
  if (res.triggers === true) line('✅ Automações ativas (verificação de 10 em 10 minutos).', 'state-ok');
  else if (res.triggers === 'antigo') line('⚠️ O gatilho é de uma versão antiga (pode ser de hora a hora). Clica em "Ativar automações" para o passar a 10 em 10 minutos.', 'state-bad');
  else if (res.triggers === false) line('⚠️ As automações ainda não estão ativas: clica em "Ativar automações".', 'state-bad');
  else line('⚠️ Não foi possível confirmar se as automações estão ativas. Corre a função ativarAutomacoes no editor de Apps Script.', 'state-bad');
  if (/autoriz|authoriz|permiss|permission/i.test(res.backup.lastResult || '')) line(authHint_(res.backup.lastResult), 'state-bad');
  if (res.backup.lastAt) line('Última cópia: ' + fmtDateTime(res.backup.lastAt) + ' — ' + (res.backup.lastResult || '—'), /^ok/.test(res.backup.lastResult || '') ? '' : 'state-bad');
  else line('Ainda não há nenhuma cópia de segurança.', 'state-bad');
  var tbody = document.querySelector('#bk-table tbody'); tbody.innerHTML = '';
  if (!res.backups.length){
    tbody.appendChild(hexiEmptyRow_(3, 'empty', 'Ainda sem cópias no Drive', 'Cria a primeira cópia manual ou ativa as automações acima.')); return;
  }
  res.backups.forEach(function(b){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td>';
    tr.children[0].textContent = b.name; tr.children[1].textContent = fmtDateTime(b.date);
    var ac = tableActionsCell_(tr, 2);
    var safeUrl = safeHttpUrl_(b.url);
    ac.appendChild(rowModalBtn_({
      kicker: 'Cópias de segurança',
      title: b.name,
      subtitle: fmtDateTime(b.date),
      details: [
        { label: 'Cópia', value: b.name, wide: true },
        { label: 'Data', value: fmtDateTime(b.date) }
      ],
      actions: safeUrl ? [{ label: '↗ Abrir no Drive', onClick: function(){ window.open(safeUrl, '_blank', 'noopener,noreferrer'); } }] : []
    }, false));
    if (safeUrl){
      var a = document.createElement('a'); a.href = safeUrl; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Abrir'; a.style.cssText = 'margin-left:8px;color:var(--mint);font-size:12.5px';
      tr.children[2].appendChild(a);
    }
    tbody.appendChild(tr);
  });
}
function updateBackupBanner_(res){
  var el = document.getElementById('backup-banner'), msg = '';
  if (res.triggers === 'antigo') msg = 'O gatilho das automações é de uma versão antiga. Vai a Definições e clica em "Ativar automações" para o atualizar.';
  else if (res.triggers !== true) msg = 'As automações (cópias de segurança e resumo semanal) ainda não estão ativas. Vai a Definições e clica em "Ativar automações".';
  else if (!res.backup.ativo) msg = 'As cópias de segurança automáticas estão desligadas.';
  else if (!res.backup.lastAt) msg = 'Ainda não há nenhuma cópia de segurança.';
  else {
    var d = daysSince_(res.backup.lastAt), limite = res.backup.freq === 'semanal' ? 9 : 2;
    if (d !== null && d > limite) msg = 'A última cópia de segurança foi há ' + d + ' dias.';
  }
  el.textContent = msg ? '⚠️ ' + msg : '';
  el.classList.toggle('hidden', !msg);
  var cs = document.getElementById('cnt-settings');
  if (cs){ cs.textContent = '!'; cs.classList.toggle('hidden', !msg); }
}
function collectAutomation_(){
  return {
    atraso: { ativo: document.getElementById('dg-atraso').checked },
    digest: { ativo: document.getElementById('dg-ativo').checked, dia: Number(document.getElementById('dg-dia').value), hora: Number(document.getElementById('dg-hora').value), email: document.getElementById('dg-email').value.trim() },
    backup: { ativo: document.getElementById('bk-ativo').checked, freq: document.getElementById('bk-freq').value, dia: Number(document.getElementById('bk-dia').value),
              hora: Number(document.getElementById('bk-hora').value), email: document.getElementById('bk-email').value.trim() }
  };
}
function saveAutomation_(errId, done){
  var err = document.getElementById(errId); err.textContent = '';
  gsRun('api_adminSetAutomation', adminState.token, collectAutomation_()).then(function(res){
    if (!res.ok){
      var m = { resumo_dia_hora: 'Escolhe o dia e a hora do resumo.', email_resumo_invalido: 'O email do resumo é inválido.', resumo_sem_email: 'Indica o email de destino do resumo.',
                backup_invalido: 'Definições das cópias inválidas.', email_backup_invalido: 'O email das cópias é inválido.' };
      err.textContent = m[res.error] || 'Não foi possível guardar.'; return;
    }
    toast('Definições guardadas.');
    if (done) done(); else loadAutomation_();
  }).catch(function(){ err.textContent = 'Erro de ligação.'; });
}
document.getElementById('dg-save').addEventListener('click', function(){ saveAutomation_('dg-error'); });
document.getElementById('bk-save').addEventListener('click', function(){ saveAutomation_('bk-error'); });
document.getElementById('dg-now').addEventListener('click', function(){
  var btn = this, out = document.getElementById('dg-result'), err = document.getElementById('dg-error');
  out.textContent = ''; err.textContent = '';
  saveAutomation_('dg-error', function(){
    btn.disabled = true;
    gsRun('api_adminSendDigestNow', adminState.token).then(function(res){
      btn.disabled = false;
      if (res.ok) out.textContent = '✅ Resumo enviado para ' + res.to + '. Confirma a caixa de entrada e o spam.';
      else err.textContent = res.error === 'sem_email' ? 'Indica o email de destino.' : 'Falhou o envio: ' + res.error;
      renderNotifyLog_();
    }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
  });
});
document.getElementById('bk-now').addEventListener('click', function(){
  var btn = this, err = document.getElementById('bk-error');
  err.textContent = '';
  saveAutomation_('bk-error', function(){
    btn.disabled = true; btn.textContent = 'A copiar…';
    gsRunLong_('api_adminBackupNow', adminState.token).then(function(res){
      btn.disabled = false; btn.textContent = '💾 Fazer cópia agora';
      if (res.ok) toast('Cópia feita: ' + res.name);
      else err.textContent = authHint_(res.error || res.emailError);
      loadAutomation_(); renderNotifyLog_();
    }).catch(function(){ btn.disabled = false; btn.textContent = '💾 Fazer cópia agora'; err.textContent = 'Erro de ligação.'; });
  });
});
document.getElementById('bk-activate').addEventListener('click', function(){
  var btn = this, err = document.getElementById('bk-error'); err.textContent = '';
  btn.disabled = true;
  gsRun('api_adminEnsureTriggers', adminState.token).then(function(res){
    if (!res.ok){ btn.disabled = false; err.textContent = 'Não foi possível ativar aqui (' + res.error + '). No editor de Apps Script, escolhe a função ativarAutomacoes, clica em Executar e aceita as permissões.'; return; }
    // faz logo a primeira cópia: assim qualquer problema de permissões aparece já, e não só às 02:00
    return gsRunLong_('api_adminBackupNow', adminState.token).then(function(b){
      btn.disabled = false;
      if (b.ok) toast('Automações ativas e primeira cópia feita.'); else err.textContent = authHint_(b.error || b.emailError);
      loadAutomation_(); renderNotifyLog_();
    });
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});


/* ============================================================
   MENU RETRÁTIL, INÍCIO E "IR PARA…"
   ============================================================ */
var NAV_KEY = 'cte-nav';
function setNavCollapsed_(c, persist){
  var shell = document.getElementById('scr-admin-dash');
  shell.classList.toggle('collapsed', c);
  document.getElementById('nav-collapse').setAttribute('aria-expanded', c ? 'false' : 'true');
  if (persist){ try{ localStorage.setItem(NAV_KEY, c ? 'collapsed' : 'open'); } catch(e){} }
}
function initNav_(){
  var saved = null;
  try{ saved = localStorage.getItem(NAV_KEY); } catch(e){}
  setNavCollapsed_(saved ? saved === 'collapsed' : window.innerWidth < 1100, false);
  renderSubmenu_('admin', document.querySelector('#admin-root .panel.active'));
}
document.getElementById('nav-collapse').addEventListener('click', function(){
  setNavCollapsed_(!document.getElementById('scr-admin-dash').classList.contains('collapsed'), true);
});

/* ============================================================
   SUBMENUS DE PÁGINA
   Cada cartão de um menu com vários cartões passa a ser um
   submenu. A barra é construída a partir dos [data-sub] do
   painel ativo; só a secção escolhida fica visível.
   ============================================================ */
var SUB_STATE = { admin: {}, prof: {} };
/* Ao abrir a página, mostra a lista/visão geral em vez do formulário de criação. */
var SUB_DEFAULT = { 'tab-cabs': 'geral', 'tab-users': 'lista', 'tab-pcs': 'lista' };

function subSections_(panel){
  return panel ? Array.prototype.filter.call(panel.children, function(el){
    return !!(el && el.getAttribute && el.getAttribute('data-sub'));
  }) : [];
}
function subIds_(panel){
  var ids = [], seen = {};
  subSections_(panel).forEach(function(el){
    var id = el.getAttribute('data-sub');
    if (id && !seen[id]){ seen[id] = true; ids.push(id); }
  });
  return ids;
}
function subLabel_(panel, id){
  var label = '';
  subSections_(panel).forEach(function(el){
    if (!label && el.getAttribute('data-sub') === id) label = el.getAttribute('data-sub-label') || '';
  });
  return label || id;
}
function subBar_(scope){
  return document.getElementById(scope === 'prof' ? 'prof-submenu' : 'admin-submenu');
}
function showSub_(scope, panel, id){
  if (!panel) return;
  var ids = subIds_(panel);
  if (ids.length < 2) return;
  if (ids.indexOf(id) === -1) id = ids[0];
  subSections_(panel).forEach(function(el){
    el.classList.toggle('sub-hidden', el.getAttribute('data-sub') !== id);
  });
  panel.setAttribute('data-sub-active', id);
  SUB_STATE[scope][panel.id] = id;
  if (scope === 'admin' && typeof saveAdminNavState_ === 'function'){
    saveAdminNavState_(panel.id.replace('tab-', ''), id);
  }
  var bar = subBar_(scope);
  if (bar){
    var activeBtn = null;
    Array.prototype.forEach.call(bar.querySelectorAll('.submenu-btn'), function(b){
      var on = b.getAttribute('data-sub') === id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
      if (on) activeBtn = b;
    });
    if (activeBtn){
      var br = bar.getBoundingClientRect(), ar = activeBtn.getBoundingClientRect();
      if (ar.left < br.left || ar.right > br.right){
        bar.scrollLeft += (ar.left - br.left) - (br.width - ar.width) / 2;
      }
    }
  }
}
function renderSubmenu_(scope, panel){
  var bar = subBar_(scope);
  if (!bar) return;
  bar.innerHTML = '';
  var ids = subIds_(panel);
  if (ids.length < 2){
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  var active = SUB_STATE[scope][panel.id];
  if (!active || ids.indexOf(active) === -1) active = panel.getAttribute('data-sub-active');
  if (!active || ids.indexOf(active) === -1) active = SUB_DEFAULT[panel.id];
  if (!active || ids.indexOf(active) === -1) active = ids[0];
  ids.forEach(function(id){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'submenu-btn';
    b.setAttribute('data-sub', id);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', 'false');
    b.textContent = subLabel_(panel, id);
    b.addEventListener('click', function(){ showSub_(scope, panel, id); });
    b.addEventListener('keydown', function(e){
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      var all = Array.prototype.slice.call(bar.querySelectorAll('.submenu-btn'));
      var i = all.indexOf(b);
      var next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length];
      if (next){ next.focus(); next.click(); }
    });
    bar.appendChild(b);
  });
  showSub_(scope, panel, active);
}

function goTab_(name, sub){
  var b = document.querySelector('#admin-root .tab-btn[data-tab="' + name + '"]');
  if (!b) return;
  b.click();
  if (sub) showSub_('admin', document.getElementById('tab-' + name), sub);
}
function setCnt_(id, n){
  var el = document.getElementById(id);
  if (!el) return;
  el.textContent = n > 99 ? '99+' : String(n);
  el.classList.toggle('hidden', !n);
}
function updateNavCounters_(){
  if (!dashCache) return;
  var lowN = dashCache.stock.filter(isLowStock_).length;
  var fbN = (dashCache.feedback || []).filter(function(f){ return f.estado === 'novo'; }).length;
  var dmgN = (dashCache.damaged || []).filter(isDmgOpen_).length;
  var reqN = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente'; }).length;
  setCnt_('cnt-stock', lowN);
  setCnt_('cnt-fb', fbN);
  setCnt_('cnt-dmg', dmgN);
  setCnt_('cnt-req', reqN);
  setCnt_('cnt-more', fbN);
  var sheet = document.getElementById('admin-more-sheet');
  if (sheet && !sheet.classList.contains('hidden')) renderAdminMoreSheet_();
}

function adminFecharSala_(aberturaId, salaId, salaNome, sessoesCount, btn){
  var n = Number(sessoesCount) || 0;
  var msg = 'Fechar a sala "' + (salaNome || 'Sala') + '"?' +
    (n > 0 ? '\n\nTodas as ' + n + ' sessão(ões) ativa(s) de PC desta sala serão encerradas de imediato.' : '\n\nA abertura de sala será marcada como fechada.');
  if (!confirm(msg)) return;
  if (btn) btn.disabled = true;
  gsRun('api_adminFecharSala', adminState.token, aberturaId || '', salaId || '').then(function(res){
    if (btn) btn.disabled = false;
    if (!res || !res.ok){ toast('Não foi possível fechar a sala.'); return; }
    if (dashCache){
      if (aberturaId) dashCache.aberturasAtivas = (dashCache.aberturasAtivas || []).filter(function(a){ return a.id !== aberturaId; });
      if (salaId) dashCache.aberturasAtivas = (dashCache.aberturasAtivas || []).filter(function(a){ return a.salaId !== salaId; });
      if (salaId) dashCache.sessoesAtivas = (dashCache.sessoesAtivas || []).filter(function(s){ return s.salaId !== salaId; });
      dashCache.aberturasExpiradas = (dashCache.aberturasExpiradas || []).filter(function(x){
        return (aberturaId && x.id === aberturaId) || (salaId && x.salaId === salaId) ? false : true;
      });
      renderAllAdminTabs();
    }
    var fech = Number(res.sessoesFechadas) || 0;
    toast((salaNome || 'Sala') + ' fechada' + (fech ? ' · ' + fech + ' sessão(ões) terminada(s).' : '.'));
    refreshDashboard(true);
  }).catch(function(){
    if (btn) btn.disabled = false;
    toast('Erro de ligação.');
  });
}

function renderHomeRoomExpAlert_(exps){
  var card = document.getElementById('home-room-exp-card');
  if (!card) return;
  if (!exps || !exps.length){
    card.classList.add('hidden');
    card.innerHTML = '';
    return;
  }
  card.classList.remove('hidden');
  card.innerHTML = '';
  var h = document.createElement('h2');
  h.textContent = '⚠️ Salas que passaram da hora com PCs em sessão';
  card.appendChild(h);
  var p = document.createElement('p');
  p.className = 'muted';
  p.textContent = 'As aberturas abaixo ultrapassaram a hora prevista de fecho enquanto havia computadores com sessão ativa.';
  card.appendChild(p);
  exps.forEach(function(x){
    var row = document.createElement('div'); row.className = 'room-exp-item';
    var info = document.createElement('div');
    var b = document.createElement('b');
    b.textContent = (x.salaNome || 'Sala') + (x.expiradaAtiva ? ' — Ainda aberta após o fim previsto' : ' — Fechada automaticamente hoje');
    var sm = document.createElement('small');
    sm.textContent = (x.motivo ? x.motivo + ' · ' : '') + 'Fim previsto: ' + fmtHora_(x.fimPrevisto) +
      ' · Aberta por ' + (x.abertoPorNome || '—') +
      ' · ' + x.pcsCount + ' PC(s): ' + ((x.pcsNomes && x.pcsNomes.length) ? x.pcsNomes.join(', ') : '—');
    info.appendChild(b); info.appendChild(sm);
    row.appendChild(info);
    var act = document.createElement('button');
    act.type = 'button';
    if (x.expiradaAtiva){
      act.className = 'btn danger';
      act.style.margin = '0';
      act.textContent = '🔒 Fechar sala + PCs';
      act.addEventListener('click', function(){ adminFecharSala_(x.id, x.salaId, x.salaNome, x.pcsCount, act); });
    } else {
      act.className = 'btn secondary';
      act.style.margin = '0';
      act.textContent = 'Ver utilização';
      act.addEventListener('click', function(){ goTab_('pcs', 'utilizacao'); });
    }
    row.appendChild(act);
    card.appendChild(row);
  });
}

var _homeFilter = 'all';
function renderHomeTab(){
  if (!dashCache) return;
  var low = dashCache.stock.filter(isLowStock_);
  var neg = dashCache.stock.filter(function(i){ return saldoNeg_(i.saldo); });
  var out = dashCache.outstanding || [];
  var dmg = (dashCache.damaged || []).filter(isDmgOpen_);
  document.getElementById('home-low').textContent = low.length;
  document.getElementById('home-out').textContent = out.length;
  document.getElementById('home-dmg').textContent = dmg.length;
  var bk = (_automation && _automation.backup && _automation.backup.lastAt) ? fmtDateTime(_automation.backup.lastAt) : '—';
  document.getElementById('home-bk').textContent = bk;
  var late = out.filter(function(o){ return o.atraso; });
  var preq = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente'; });
  document.getElementById('home-late').textContent = late.length;
  document.getElementById('home-req').textContent = preq.length;
  document.getElementById('home-late').parentNode.classList.toggle('warn', late.length > 0);
  document.getElementById('home-req').parentNode.classList.toggle('warn', preq.length > 0);
  document.querySelector('[data-go="stock"][data-low]').classList.toggle('warn', low.length > 0);
  document.querySelector('[data-go="dmg"]').classList.toggle('warn', dmg.length > 0);

  var aberturasAtivas = dashCache.aberturasAtivas || [];
  var sessoesAtivas = dashCache.sessoesAtivas || [];
  var aberturasExp = dashCache.aberturasExpiradas || [];
  if (typeof renderAdminHexi_ === 'function') renderAdminHexi_(low, out, dmg, late, preq, aberturasExp, sessoesAtivas, aberturasAtivas);
  if (typeof hexiMaybeIntro_ === 'function') hexiMaybeIntro_('admin');
  renderHomeRoomExpAlert_(aberturasExp);

  var sessPorSala = {};
  sessoesAtivas.forEach(function(s){
    var sid = String(s.salaId || '');
    sessPorSala[sid] = (sessPorSala[sid] || 0) + 1;
  });

  var groups = [
    { key: 'salas_expiradas', label: 'Salas expiradas com PCs', sev: 'crit', items: aberturasExp.map(function(x){
      return {
        title: (x.salaNome || 'Sala') + ' — ' + x.pcsCount + ' PC(s) (' + ((x.pcsNomes && x.pcsNomes.length) ? x.pcsNomes.join(', ') : '—') + ')',
        meta: (x.expiradaAtiva ? 'Passou do fim previsto (' + fmtHora_(x.fimPrevisto) + ')' : 'Fechou automaticamente após ' + fmtHora_(x.fimPrevisto)) + ' · Prof.: ' + (x.abertoPorNome || '—'),
        sev: x.expiradaAtiva ? 'crit' : 'warn',
        action: 'Ver salas',
        quickLabel: x.expiradaAtiva ? 'Fechar sala + PCs' : '',
        quick: x.expiradaAtiva ? function(){ adminFecharSala_(x.id, x.salaId, x.salaNome, x.pcsCount); } : null,
        go: function(){ goTab_('pcs', 'tempo_real'); }
      };
    }) },
    { key: 'late', label: 'Atrasos', sev: 'crit', items: late.map(function(o){
      return {
        title: o.itemNome + ' — ' + o.nomeUser,
        meta: 'Prazo: ' + fmtPrazo_(o.prazo) + ' · ' + fmtQty(o.qty) + ' ' + unitLabel(o.unidade),
        action: 'Ver devoluções',
        quickLabel: 'Marcar devolvido',
        quick: function(){
          doReturnOutstanding_([o.itemId + '|' + o.pinHash], 'Confirmas que verificaste fisicamente a devolução de "' + o.itemNome + '" (' + fmtQty(o.qty) + ' ' + unitLabel(o.unidade) + ') por ' + o.nomeUser + '?');
        },
        go: function(){ goTab_('stock', 'devolver'); var el = document.getElementById('outstanding-card'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      };
    }) },
    { key: 'req', label: 'Pedidos', sev: 'warn', items: preq.map(function(r){
      return {
        title: r.itemNome + ' — ' + r.nomeUser,
        meta: r.dias + ' dia' + (r.dias === 1 ? '' : 's') + (r.quantidade ? ' · ' + fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade) : ''),
        action: 'Decidir',
        go: function(){ goTab_('req'); }
      };
    }) },
    { key: 'dmg', label: 'Avarias', sev: 'warn', items: dmg.map(function(d){
      return {
        title: d.itemNome + ' — ' + d.armarioNome,
        meta: (DMG_LABELS[d.estadoReparacao] || '') + ' · ' + (d.nomeUser || '—'),
        action: 'Tratar',
        go: function(){
          document.getElementById('dmg-filter-estado').value = 'pend';
          var s = document.getElementById('dmg-search'); if (s) s.value = d.itemNome;
          goTab_('dmg', 'registos');
          renderDamagedTab();
        }
      };
    }) },
    { key: 'low', label: 'Stock baixo', sev: 'crit', items: neg.concat(low.filter(function(i){ return !saldoNeg_(i.saldo); })).map(function(i){
      var isNeg = saldoNeg_(i.saldo);
      var sug = Math.max(1, Math.ceil((Number(i.limiteMinimo) || 1) - (Number(i.saldo) || 0)));
      var un = unitLabel(i.unidade);
      return {
        title: i.nome + ' — ' + i.armarioNome,
        meta: (isNeg ? 'Saldo negativo: ' : 'Saldo atual: ') + fmtQty(i.saldo) + ' ' + un + (i.limiteMinimo ? ' · mín. ' + fmtQty(i.limiteMinimo) : ''),
        sev: isNeg ? 'crit' : 'warn',
        action: 'Ver stock',
        quickLabel: 'Repor +' + fmtQty(sug),
        quick: function(){
          var v = prompt('Repor quanto de "' + i.nome + '" (' + un + ')?', String(sug));
          if (v === null) return;
          var q = Number(String(v).replace(',', '.'));
          if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
          invRepor_(i, q);
        },
        go: function(){
          goTab_('stock', 'atual');
          var chk = document.getElementById('stock-filter-low'); if (chk) chk.checked = true;
          renderStockTab();
        }
      };
    }) },
    { key: 'salas_abertas', label: 'Salas abertas', sev: 'info', items: aberturasAtivas.map(function(a){
      var nSess = a.sessoesAtivasCount != null ? a.sessoesAtivasCount : (sessPorSala[String(a.salaId || '')] || 0);
      return {
        title: (a.salaNome || 'Sala') + (a.motivo ? ' — ' + a.motivo : ''),
        meta: 'Aberta por ' + (a.abertoPorNome || '—') + (a.fimPrevisto ? ' · fecha às ' + fmtHora_(a.fimPrevisto) : '') + (nSess ? ' · ' + nSess + ' PC(s) em uso' : ''),
        sev: a.expirada ? 'crit' : 'info',
        action: 'Ver tempo real',
        quickLabel: 'Fechar sala' + (nSess ? ' (+' + nSess + ' PCs)' : ''),
        quick: function(){ adminFecharSala_(a.id, a.salaId, a.salaNome, nSess); },
        go: function(){ goTab_('pcs', 'tempo_real'); }
      };
    }) },
    { key: 'pcs_ativos', label: 'PCs em uso', sev: 'info', items: sessoesAtivas.map(function(s){
      return {
        title: (s.computadorNome || 'PC') + ' — ' + (s.alunoNome || '—'),
        meta: (s.salaNome || '—') + (s.inicio ? ' · desde ' + fmtHora_(s.inicio) : ''),
        action: 'Ver tempo real',
        go: function(){ goTab_('pcs', 'tempo_real'); }
      };
    }) },
    { key: 'out', label: 'Por devolver', sev: 'info', items: out.filter(function(o){ return !o.atraso; }).map(function(o){
      return {
        title: o.itemNome + ' — ' + o.nomeUser,
        meta: fmtQty(o.qty) + ' ' + unitLabel(o.unidade) + (o.prazo ? ' · até ' + fmtPrazo_(o.prazo) : ''),
        action: 'Abrir',
        quickLabel: 'Marcar devolvido',
        quick: function(){
          doReturnOutstanding_([o.itemId + '|' + o.pinHash], 'Confirmas que verificaste fisicamente a devolução de "' + o.itemNome + '" (' + fmtQty(o.qty) + ' ' + unitLabel(o.unidade) + ') por ' + o.nomeUser + '?');
        },
        go: function(){ goTab_('stock', 'devolver'); var el = document.getElementById('outstanding-card'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
      };
    }) }
  ];

  var totalCount = groups.reduce(function(acc, g){ return acc + g.items.length; }, 0);
  if (_homeFilter !== 'all'){
    var matchGrp = groups.filter(function(g){ return g.key === _homeFilter; })[0];
    if (!matchGrp || !matchGrp.items.length) _homeFilter = 'all';
  }

  var filterBar = document.getElementById('home-filters');
  if (filterBar){
    filterBar.innerHTML = '';
    var chips = [{ key: 'all', label: 'Tudo', count: totalCount }].concat(
      groups.filter(function(g){ return g.items.length > 0; }).map(function(g){ return { key: g.key, label: g.label, count: g.items.length }; })
    );
    filterBar.classList.toggle('hidden', totalCount === 0);
    chips.forEach(function(c){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'home-filter-chip' + (_homeFilter === c.key ? ' active' : '');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', _homeFilter === c.key ? 'true' : 'false');
      b.innerHTML = esc(c.label) + ' <span class="home-chip-n">' + c.count + '</span>';
      b.addEventListener('click', function(){ _homeFilter = c.key; renderHomeTab(); });
      filterBar.appendChild(b);
    });
  }

  var wrap = document.getElementById('home-list');
  wrap.innerHTML = '';
  groups.forEach(function(g){
    if (!g.items.length) return;
    if (_homeFilter !== 'all' && _homeFilter !== g.key) return;
    var h = document.createElement('h3');
    h.textContent = g.label + ' (' + g.items.length + ')';
    wrap.appendChild(h);
    var limit = _homeFilter === 'all' ? 5 : 50;
    g.items.slice(0, limit).forEach(function(item){
      var row = document.createElement('div');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.className = 'home-row is-interactive sev-' + (item.sev || g.sev);
      var left = document.createElement('span');
      left.className = 'home-row-main';
      var t = document.createElement('strong'); t.textContent = item.title;
      var m = document.createElement('small'); m.textContent = item.meta;
      left.appendChild(t); left.appendChild(m);
      var right = document.createElement('span');
      right.className = 'home-row-right';
      if (item.quick && item.quickLabel){
        var qb = document.createElement('button');
        qb.type = 'button';
        qb.className = 'home-row-quick';
        qb.textContent = item.quickLabel;
        qb.addEventListener('click', function(ev){ ev.stopPropagation(); item.quick(); });
        right.appendChild(qb);
      }
      var act = document.createElement('span');
      act.className = 'home-row-act';
      act.textContent = item.action + ' →';
      right.appendChild(act);
      row.appendChild(left); row.appendChild(right);
      row.addEventListener('click', item.go);
      row.addEventListener('keydown', function(ev){ if (ev.key === 'Enter' || ev.key === ' '){ ev.preventDefault(); item.go(); } });
      wrap.appendChild(row);
    });
    if (g.items.length > limit){
      var moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'home-more-link';
      moreBtn.textContent = 'Ver mais ' + (g.items.length - limit) + ' em ' + g.label.toLowerCase();
      moreBtn.addEventListener('click', function(){ _homeFilter = g.key; renderHomeTab(); });
      wrap.appendChild(moreBtn);
    }
  });
  if (!wrap.children.length){
    var ok = document.createElement('p');
    ok.className = 'home-empty muted';
    ok.textContent = 'Tudo em ordem. Nada pendente para hoje.';
    wrap.appendChild(ok);
  }

  /* Reservas ativas hoje */
  var rsvCard = document.getElementById('home-rsv-card');
  var rsvList = document.getElementById('home-rsv-list');
  if (rsvCard && rsvList){
    var todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
    var todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
    var todayRsv = (dashCache.reservas || []).filter(function(r){
      if (r.estado !== 'ativa') return false;
      var ini = new Date(r.inicio).getTime(), fim = new Date(r.fim).getTime();
      return fim >= todayStart.getTime() && ini <= todayEnd.getTime();
    });
    rsvCard.classList.toggle('hidden', !todayRsv.length);
    rsvList.innerHTML = '';
    todayRsv.slice(0, 5).forEach(function(r){
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'home-row is-interactive sev-info';
      var left = document.createElement('span'); left.className = 'home-row-main';
      var t = document.createElement('strong'); t.textContent = r.itemNome + ' — ' + r.nomeUser;
      var m = document.createElement('small'); m.textContent = fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim) + (r.motivo ? ' · ' + r.motivo : '');
      left.appendChild(t); left.appendChild(m);
      var act = document.createElement('span'); act.className = 'home-row-act'; act.textContent = 'Ver →';
      row.appendChild(left); row.appendChild(act);
      row.addEventListener('click', function(){ goTab_('rsv'); });
      rsvList.appendChild(row);
    });
  }
}
(function(){
  var syncBtn = document.getElementById('home-sync-btn');
  if (syncBtn) syncBtn.addEventListener('click', function(){ refreshDashboard(false); });
  var rsvGo = document.getElementById('home-rsv-go');
  if (rsvGo) rsvGo.addEventListener('click', function(){ goTab_('rsv'); });
})();
document.querySelectorAll('.home-tile').forEach(function(t){
  t.addEventListener('click', function(){
    var sub = t.dataset.sub || '';
    if (t.dataset.scroll){
      var target = document.getElementById(t.dataset.scroll);
      if (target && target.getAttribute('data-sub')) sub = target.getAttribute('data-sub');
    }
    goTab_(t.dataset.go, sub);
    if (t.dataset.go === 'stock'){
      document.getElementById('stock-filter-low').checked = !!t.dataset.low;
      renderStockTab();
    }
    if (t.dataset.scroll){
      var el = document.getElementById(t.dataset.scroll);
      if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
});

/* ---- "Ir para…" ---- */
var GOTO_PAGES = [
  ['home', 'Início'],
  ['stock', 'Stock atual'],
  ['stock', 'Stock atual · Por devolver', 'devolver'],
  ['req', 'Pedidos'],
  ['dmg', 'Danificados'],
  ['dmg', 'Danificados · Histórico por equipamento', 'historico'],
  ['fb', 'Feedback'],
  ['rsv', 'Reservas'],
  ['hist', 'Histórico'],
  ['users', 'Utilizadores'],
  ['users', 'Utilizadores · Lista', 'lista'],
  ['cabs', 'Inventário'],
  ['cabs', 'Inventário · Salas e valências', 'salas'],
  ['cabs', 'Inventário · Adicionar', 'adicionar'],
  ['cabs', 'Mobiliário (no Inventário)', 'geral'],
  ['pcs', 'Computadores'],
  ['pcs', 'Computadores · Criar', 'criar'],
  ['pcs', 'Computadores · Utilização', 'utilizacao'],
  ['pcs', 'Computadores · Aberturas de sala', 'aberturas'],
  ['pcs', 'Computadores · QR da mesa', 'qr'],
  ['charts', 'Gráficos'],
  ['comunicados', 'Comunicados por e-mail'],
  ['settings', 'Definições'],
  ['settings', 'Definições · Avisos por email', 'avisos'],
  ['settings', 'Definições · Modelos do PIN', 'modelos'],
  ['settings', 'Definições · Horários das salas', 'horarios'],
  ['settings', 'Definições · Dias sem aulas', 'semaulas'],
  ['settings', 'Definições · Resumo semanal', 'resumo'],
  ['settings', 'Definições · Cópias de segurança', 'copias'],
  ['settings', 'Definições · Arquivo de movimentos', 'arquivo']
];
function gotoCandidates_(q){
  var f = fold(q).trim(), out = [];
  if (!f) return out;
  GOTO_PAGES.forEach(function(p){ if (fold(p[1]).indexOf(f) !== -1) out.push({ label: p[1], hint: p[2] ? 'submenu' : 'página', tab: p[0], sub: p[2] || '' }); });
  if (dashCache){
    dashCache.cabinets.forEach(function(c){ if (fold(c.nome + ' ' + c.sala).indexOf(f) !== -1) out.push({ label: c.nome, hint: c.ativo === false ? 'valência (desativada)' : 'valência', tab: 'cabs', sub: 'geral', search: c.nome }); });
    dashCache.items.forEach(function(i){
      if (fold(i.nome).indexOf(f) === -1) return;
      var cab = dashCache.cabinets.filter(function(c){ return c.id === i.armarioId; })[0];
      out.push({ label: i.nome, hint: 'item · ' + (cab ? cab.nome : ''), tab: 'cabs', sub: 'geral', search: i.nome });
    });
    (dashCache.damaged || []).forEach(function(d){ if (fold(d.itemNome + ' ' + d.nomeUser).indexOf(f) !== -1) out.push({ label: d.itemNome + ' — ' + d.nomeUser, hint: 'danificado', tab: 'dmg', dmg: d.itemNome }); });
    (dashCache.salas || []).forEach(function(s){ if (fold(s.nome).indexOf(f) !== -1) out.push({ label: s.nome, hint: 'sala', tab: 'cabs', sub: 'geral', search: s.nome }); });
    dashCache.users.forEach(function(u){ if (fold(u.nome).indexOf(f) !== -1) out.push({ label: u.nome, hint: 'utilizador', tab: 'users', sub: 'lista' }); });
    (dashCache.mobiliario || []).forEach(function(m){ if (fold(m.nome + ' ' + m.sala).indexOf(f) !== -1) out.push({ label: m.nome, hint: 'mobiliário · ' + m.sala, tab: 'cabs', sub: 'geral', search: m.nome }); });
  }
  return out.slice(0, 8);
}
function gotoPick_(c){
  goTab_(c.tab, c.sub);
  if (c.search) invIr_({ q: c.search });
  if (c.dmg){ goTab_('dmg', 'registos'); document.getElementById('dmg-filter-estado').value = ''; var d = document.getElementById('dmg-search'); d.value = c.dmg; d.dispatchEvent(new Event('input')); }
  var inp = document.getElementById('goto-input'); inp.value = ''; iosMorphClose_(document.getElementById('goto-results'), null, 200); inp.blur();
}
function renderGoto_(){
  var box = document.getElementById('goto-results'), list = gotoCandidates_(document.getElementById('goto-input').value);
  if (!list.length){ iosMorphClose_(box, null, 200); return; }
  box.innerHTML = '';
  list.forEach(function(c){
    var b = document.createElement('button'); b.type = 'button';
    b.appendChild(document.createTextNode(c.label));
    var s = document.createElement('small'); s.textContent = c.hint; b.appendChild(s);
    b.addEventListener('mousedown', function(e){ e.preventDefault(); gotoPick_(c); });
    box.appendChild(b);
  });
  if (box.classList.contains('hidden') || box.classList.contains('is-closing') || !box.classList.contains('is-open')){
    iosMorphOpen_(box);
  }
}
(function(){
  var inp = document.getElementById('goto-input');
  inp.addEventListener('input', renderGoto_);
  inp.addEventListener('blur', function(){ setTimeout(function(){ iosMorphClose_(document.getElementById('goto-results'), null, 200); }, 120); });
  inp.addEventListener('keydown', function(e){
    if (e.key === 'Enter'){ var l = gotoCandidates_(inp.value); if (l.length) gotoPick_(l[0]); e.preventDefault(); }
    else if (e.key === 'Escape'){ inp.value = ''; iosMorphClose_(document.getElementById('goto-results'), null, 200); inp.blur(); }
  });
  document.addEventListener('keydown', function(e){
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.getElementById('scr-admin-dash').classList.contains('hidden')) return;
    var t = (e.target && e.target.tagName) || '';
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
    e.preventDefault(); inp.focus();
  });
})();


/* ============================================================
   PRAZOS DE DEVOLUÇÃO E PEDIDOS DE REQUISIÇÃO PROLONGADA
   ============================================================ */
function fmtPrazo_(iso){
  try{
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    var hm = d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === new Date().toDateString()) return 'hoje às ' + hm;
    return d.toLocaleDateString('pt-PT', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ' às ' + hm;
  } catch(e){ return String(iso); }
}

function renderKioskNotices_(){
  renderKioskOverdueAlert_();
  var box = document.getElementById('kiosk-notices');
  box.innerHTML = '';
  if (!kioskData) return;
  function notice(text, cls){
    var n = document.createElement('div'); n.className = 'notice' + (cls ? ' ' + cls : ''); n.textContent = text; box.appendChild(n);
  }
  (kioskData.pedidos || []).forEach(function(p){
    var base = fmtQty(p.quantidade) + ' ' + unitLabel(p.unidade) + ' de "' + p.itemNome + '" durante ' + p.dias + ' dias';
    if (p.estado === 'pendente') notice('⏳ Pedido pendente: ' + base + '. O responsável ainda não respondeu.');
    else if (p.estado === 'aceite') notice('✅ Pedido aceite: ' + base + '. Devolve até ' + fmtPrazo_(p.prazo) + '.' + (p.nota ? ' Nota: ' + p.nota : ''));
    else notice('❌ Pedido recusado: ' + base + '.' + (p.nota ? ' Nota: ' + p.nota : ''));
  });
}

function handleLoanRequestResult_(res){
  if (!res.ok){
    var m = { ja_pendente: 'Já tens um pedido pendente para este equipamento.', sem_stock: 'Não há equipamento suficiente disponível.',
              dias_invalidos: 'Indica entre 2 e 30 dias.', detalhes_em_falta: 'Escreve o motivo do pedido.', quantidade_invalida: 'Indica uma quantidade válida.' };
    toast(m[res.error] || 'Não foi possível enviar o pedido. Tenta outra vez.');
    return;
  }
  handleActionResult({ ok: true }, 'O responsável vai analisar o pedido. Quando voltares a entrar, vês aqui a resposta.');
  if (typeof hexiUpdateDone_ === 'function') hexiUpdateDone_('pedido');
  else document.getElementById('done-msg').textContent = 'Pedido enviado!';
}

/* ---- painel: pedidos ---- */
var REQ_LABELS = { pendente: 'Pendente', aceite: 'Aceite', recusado: 'Recusado' };
function renderRequestsTab(){
  if (!dashCache) return;
  var tbody = document.querySelector('#req-table tbody');
  tbody.innerHTML = '';
  var list = dashCache.requests || [];
  var f = document.getElementById('req-filter-estado').value;
  var q = fold(document.getElementById('req-search').value).trim();
  var pend = list.filter(function(r){ return r.estado === 'pendente'; }).length;
  document.getElementById('req-summary').textContent = pend + ' pendente' + (pend === 1 ? '' : 's') + ' · ' + list.length + ' no total';
  var rows = list.filter(function(r){
    if (f && r.estado !== f) return false;
    if (q && fold([r.nomeUser, r.itemNome, r.armarioNome, r.motivo, r.nota].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(8, list.length ? 'search' : 'happy', list.length ? 'Sem pedidos neste filtro' : 'Ainda não há pedidos', list.length ? 'Muda o estado filtrado ou limpa a pesquisa.' : 'Não existem pedidos pendentes de aprovação.')); return;
  }
  rows.forEach(function(r){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    if (r.estado === 'pendente') tr.className = 'low';
    tr.children[0].textContent = fmtDateTime(r.criadoEm);
    tr.children[1].textContent = r.nomeUser + ' (' + roleLabel(r.role) + ')';
    tr.children[2].textContent = r.itemNome + ' — ' + r.armarioNome;
    tr.children[3].textContent = fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade);
    tr.children[4].textContent = r.dias + ' dias';
    tr.children[5].textContent = r.motivo;
    tr.children[5].style.cssText = 'max-width:280px;white-space:normal';
    var st = document.createElement('div'); st.textContent = REQ_LABELS[r.estado] || r.estado; st.style.fontWeight = '600';
    tr.children[6].appendChild(st);
    if (r.estado === 'aceite' && r.prazo){ var p = document.createElement('div'); p.className = 'muted'; p.textContent = 'devolver até ' + fmtPrazo_(r.prazo); tr.children[6].appendChild(p); }
    if (r.nota){ var n = document.createElement('div'); n.className = 'muted'; n.style.whiteSpace = 'normal'; n.textContent = 'Nota: ' + r.nota; tr.children[6].appendChild(n); }
    function aceitarPedido_(){
      if (!confirm('Aceitar o pedido de ' + r.nomeUser + '?\nFica registada a requisição de ' + fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade) + ' de "' + r.itemNome + '", a devolver até ' + fmtPrazo_(r.prazoPrevisto) + '.')) return;
      closeRowModal_();
      decideRequest_(r, true, '');
    }
    function recusarPedido_(){
      var nota = prompt('Motivo da recusa (opcional — a pessoa recebe-o por email, se tiver email):', '');
      if (nota === null) return;
      closeRowModal_();
      decideRequest_(r, false, nota);
    }

    var ac = tableActionsCell_(tr, 7);
    var comandos = [];
    if (r.estado === 'pendente'){
      comandos.push({ label: '✓ Aceitar', className: 'btn', onClick: aceitarPedido_ });
      comandos.push({ label: '✕ Recusar', className: 'btn danger', onClick: recusarPedido_ });
    }
    ac.appendChild(rowModalBtn_({
      kicker: 'Pedidos de requisição',
      title: r.itemNome,
      subtitle: r.nomeUser + ' · ' + (REQ_LABELS[r.estado] || r.estado),
      details: [
        { label: 'Pedido em', value: fmtDateTime(r.criadoEm) },
        { label: 'Estado', value: REQ_LABELS[r.estado] || r.estado },
        { label: 'Pessoa', value: r.nomeUser },
        { label: 'Perfil', value: roleLabel(r.role) },
        { label: 'Equipamento', value: r.itemNome, wide: true },
        { label: 'Valência', value: r.armarioNome, wide: true },
        { label: 'Quantidade', value: fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade) },
        { label: 'Tempo pedido', value: r.dias + ' dias' },
        { label: 'Motivo', value: r.motivo, wide: true },
        { label: 'Decidido em', value: r.decididoEm ? fmtDateTime(r.decididoEm) : '' },
        { label: 'Prazo de devolução', value: r.prazo ? fmtPrazo_(r.prazo) : '' },
        { label: 'Nota da decisão', value: r.nota || '', wide: true }
      ],
      actions: comandos
    }, false));
    if (r.estado === 'pendente'){
      ac.appendChild(actBtn_('✓', 'Aceitar pedido', 'primary', aceitarPedido_));
      ac.appendChild(actBtn_('✕', 'Recusar pedido', 'danger', recusarPedido_));
    }
    tbody.appendChild(tr);
  });
}
function decideRequest_(r, aceitar, nota){
  r.estado = aceitar ? 'aceite' : 'recusado'; r.nota = nota || '';
  renderAllAdminTabs();
  toast(aceitar ? 'Pedido aceite: requisição registada.' : 'Pedido recusado.');
  gsRunQ('api_adminDecideRequest', adminState.token, r.id, aceitar, nota).then(function(res){
    if (!res.ok){
      var m = { sem_stock: 'Já não há equipamento suficiente disponível.', ja_decidido: 'Este pedido já foi decidido.', utilizador_inativo: 'O utilizador está desativado.' };
      toast(m[res.error] || 'Não foi possível concluir.');
    }
    syncDashboard_(); // traz o prazo e o stock reais
  }).catch(function(){ toast('Sem ligação — a repor o estado real.'); syncDashboard_(); });
}
['req-filter-estado', 'req-search'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderRequestsTab);
});


/* PDF-START */
/* ============================================================
   PDF DOS MOVIMENTOS (gerado no browser, sem serviços externos)
   A4 horizontal, tipo de letra Helvetica (embutido em qualquer leitor de PDF)
   ============================================================ */
var PDF_W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
var PDF_W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
function pdfCharW_(ch, bold){
  var c = ch.charCodeAt(0), t = bold ? PDF_W_BOLD : PDF_W_REG;
  if (c >= 32 && c <= 126) return t[c - 32];
  if (ch === '\u2014') return 1000;
  if (ch === '\u2013') return 556;
  if (ch === '\u00B7') return 278;
  if (ch === '\u2022') return 350;
  if (ch === '\u2026') return 1000;
  var b = ch.normalize ? ch.normalize('NFD').charAt(0) : ch; // á → a (as larguras são iguais às da letra base)
  var bc = b.charCodeAt(0);
  if (bc >= 32 && bc <= 126) return t[bc - 32];
  return 556;
}
function pdfStrW_(s, bold, size){ var w = 0; for (var i = 0; i < s.length; i++) w += pdfCharW_(s.charAt(i), bold); return w * size / 1000; }
var PDF_WINANSI = { '\u20AC': 128, '\u2026': 133, '\u2018': 145, '\u2019': 146, '\u201C': 147, '\u201D': 148, '\u2022': 149, '\u2013': 150, '\u2014': 151 };
function pdfEnc_(s){
  var out = '';
  for (var i = 0; i < s.length; i++){
    var ch = s.charAt(i), c = s.charCodeAt(i);
    if (PDF_WINANSI[ch]) out += String.fromCharCode(PDF_WINANSI[ch]);
    else if (c >= 32 && c <= 126 || c >= 160 && c <= 255) out += ch;
    else out += '?';
  }
  return out;
}
function pdfEsc_(s){ return pdfEnc_(s).replace(/([\\()])/g, '\\$1'); }
function pdfNum_(n){ return (Math.round(n * 100) / 100).toString(); }
function pdfRgb_(hex){
  var h = hex.replace('#', '');
  return pdfNum_(parseInt(h.substr(0, 2), 16) / 255) + ' ' + pdfNum_(parseInt(h.substr(2, 2), 16) / 255) + ' ' + pdfNum_(parseInt(h.substr(4, 2), 16) / 255);
}
function pdfWrap_(s, bold, size, maxW){
  var lines = [], words = String(s == null ? '' : s).replace(/\s+/g, ' ').trim().split(' '), cur = '';
  if (words.length === 1 && words[0] === '') return [''];
  words.forEach(function(w){
    while (pdfStrW_(w, bold, size) > maxW){          // palavra maior do que a coluna: parte-a
      var k = w.length; while (k > 1 && pdfStrW_(w.substr(0, k), bold, size) > maxW) k--;
      if (cur){ lines.push(cur); cur = ''; }
      lines.push(w.substr(0, k)); w = w.substr(k);
    }
    var t = cur ? cur + ' ' + w : w;
    if (pdfStrW_(t, bold, size) <= maxW) cur = t; else { lines.push(cur); cur = w; }
  });
  if (cur) lines.push(cur);
  return lines;
}

function PdfDoc_(w, h){ this.w = w; this.h = h; this.pages = []; this.cur = null; }
PdfDoc_.prototype.addPage = function(){ this.cur = []; this.pages.push(this.cur); return this.cur; };
PdfDoc_.prototype.rect = function(x, y, w, h, fill, page){
  (page || this.cur).push(pdfRgb_(fill) + ' rg ' + pdfNum_(x) + ' ' + pdfNum_(this.h - y - h) + ' ' + pdfNum_(w) + ' ' + pdfNum_(h) + ' re f');
};
PdfDoc_.prototype.line = function(x1, y1, x2, y2, color, width, page){
  (page || this.cur).push(pdfRgb_(color) + ' RG ' + pdfNum_(width || 0.5) + ' w ' + pdfNum_(x1) + ' ' + pdfNum_(this.h - y1) + ' m ' + pdfNum_(x2) + ' ' + pdfNum_(this.h - y2) + ' l S');
};
// y = linha de base (a contar do topo). align: 'left' | 'right' | 'center'
PdfDoc_.prototype.text = function(x, y, s, o, page){
  o = o || {}; var size = o.size || 9, bold = !!o.bold;
  var w = pdfStrW_(s, bold, size), px = x;
  if (o.align === 'right') px = x - w; else if (o.align === 'center') px = x - w / 2;
  (page || this.cur).push('BT /' + (bold ? 'F2' : 'F1') + ' ' + pdfNum_(size) + ' Tf ' + pdfRgb_(o.color || '#1D2433') + ' rg ' + pdfNum_(px) + ' ' + pdfNum_(this.h - y) + ' Td (' + pdfEsc_(s) + ') Tj ET');
};
PdfDoc_.prototype.build = function(title){
  var objs = [], n = this.pages.length, kids = [];
  var firstPage = 6;
  for (var i = 0; i < n; i++) kids.push((firstPage + 2 * i) + ' 0 R');
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  var d = new Date(), p2 = function(x){ return (x < 10 ? '0' : '') + x; };
  objs[5] = '<< /Title (' + pdfEsc_(title) + ') /Producer (Inventario CTE) /CreationDate (D:' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + ') >>';
  for (var j = 0; j < n; j++){
    var content = this.pages[j].join('\n');
    objs[firstPage + 2 * j] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + this.w + ' ' + this.h + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + (firstPage + 2 * j + 1) + ' 0 R >>';
    objs[firstPage + 2 * j + 1] = '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream';
  }
  var out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', offs = [];
  for (var k = 1; k < objs.length; k++){ offs[k] = out.length; out += k + ' 0 obj\n' + objs[k] + '\nendobj\n'; }
  var xref = out.length;
  out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
  for (var m = 1; m < objs.length; m++) out += ('0000000000' + offs[m]).slice(-10) + ' 00000 n \n';
  out += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R /Info 5 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return out;
};

var PDF_C = { accent: '#4F5BD5', ink: '#1D2433', soft: '#5E6574', line: '#DADFEA', zebra: '#F3F5FB', head: '#4F5BD5', danger: '#B3341E', ok: '#0B6B4F', warn: '#9A5B00' };
function pdfDate_(iso){
  var d = new Date(iso); if (isNaN(d.getTime())) return '—';
  var p = function(x){ return (x < 10 ? '0' : '') + x; };
  return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function pdfQty_(n, u){ return (Math.round((Number(n) || 0) * 100) / 100).toString().replace('.', ',') + ' ' + (u === 'ml' ? 'ml' : u === 'g' ? 'g' : 'un'); }
function pdfTipo_(t){ return t === 'consumo' ? 'Consumo' : t === 'levantamento' ? 'Requisição' : t === 'reposicao' ? 'Reposição' : 'Devolução'; }
function pdfTipoCor_(t){ return t === 'consumo' ? '#9A5B00' : t === 'levantamento' ? '#4F5BD5' : t === 'reposicao' ? '#0B6B4F' : '#434B5E'; }
function pdfHora_(iso){ var d = new Date(iso); if (isNaN(d.getTime())) return ''; var q = function(x){ return (x < 10 ? '0' : '') + x; }; return q(d.getHours()) + ':' + q(d.getMinutes()); }
function pdfOrigem_(o){ return o === 'admin' ? 'feita pelo administrador' : 'normal'; }
function pdfPerfil_(r){
  if (r === 'professor') return 'Professor';
  if (r === 'admin') return 'Administração';
  if (r === 'coordenador_junior') return 'Coordenador Júnior';
  if (r === 'coordenador_cte') return 'Coordenação CTE';
  return 'Aluno';
}
function pdfFunc_(f){ return f === 'sim' ? 'continua funcional' : f === 'parcial' ? 'funciona com problemas' : f === 'nao' ? 'deixou de funcionar' : ''; }

// recs: movimentos (mais antigos primeiro). meta: { filters: [texto...], ficha: bool }
function buildHistoryPdf_(recs, meta){
  meta = meta || {};
  var PW = 842, PH = 595, M = 36, CW = PW - 2 * M;
  var doc = new PdfDoc_(PW, PH);
  var gen = pdfDate_(new Date().toISOString());
  var title = meta.title || (meta.ficha ? 'Ficha de movimento' : 'Histórico de movimentos');
  var FOOT = PH - 40;

  function frame(first){
    doc.addPage();
    doc.rect(0, 0, PW, first ? 8 : 4, PDF_C.accent);
    if (first){
      doc.text(M, 34, 'INVENTÁRIO CTE', { size: 9, bold: true, color: PDF_C.accent });
      doc.text(M, 58, title, { size: 22, bold: true });
      doc.text(M, 74, 'CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 9, color: PDF_C.soft });
      doc.text(PW - M, 34, 'Gerado em ' + gen, { size: 8.5, color: PDF_C.soft, align: 'right' });
      return 90;
    }
    doc.text(M, 24, 'Inventário CTE — ' + title, { size: 8.5, bold: true, color: PDF_C.soft });
    doc.text(PW - M, 24, 'Gerado em ' + gen, { size: 8, color: PDF_C.soft, align: 'right' });
    return 36;
  }

  var y = frame(true);

  /* ---------- ficha de um só movimento ---------- */
  if (meta.ficha && recs.length === 1){
    var m = recs[0];
    var campos = [
      ['Data e hora', pdfDate_(m.timestamp)], ['Tipo de movimento', pdfTipo_(m.tipo)], ['Valência', m.armarioNome || '—'], ['Item', m.itemNome || '—'],
      ['Quantidade', pdfQty_(m.quantidade, m.unidade)], ['Pessoa', (m.nomeUser || '—') + ' (' + pdfPerfil_(m.role) + ')']
    ];
    if (m.tipo === 'levantamento' && m.prazo) campos.push(['Devolver até', pdfDate_(m.prazo)]);
    if (m.estado === 'danificado'){
      campos.push(['Estado', 'Danificado']);
      if (m.danoMarcadoEm) campos.push(['Assinalado', 'às ' + pdfHora_(m.danoMarcadoEm) + ', depois da devolução ' + pdfOrigem_(m.devolucaoOrigem) + ' das ' + pdfHora_(m.timestamp)]);
      campos.push(['Continua funcional?', pdfFunc_(m.danoFuncional) || '—']);
      campos.push(['Como ficou danificado', m.danoComo || '—']);
      campos.push(['O que aconteceu', m.danoOcorrencia || '—']);
    } else if (m.estado === 'transferido') campos.push(['Estado', m.nota || 'Transferido entre professores']);
    else if (m.estado === 'reposto_admin') campos.push(['Estado', 'Reposto pelo administrador']);
    else if (m.tipo === 'devolucao') campos.push(['Estado', 'Devolvido normalmente']);
    y += 8;
    campos.forEach(function(c, i){
      var lines = pdfWrap_(c[1], false, 12, CW - 190);
      var h = Math.max(30, lines.length * 15 + 14);
      if (i % 2 === 0) doc.rect(M, y, CW, h, PDF_C.zebra);
      doc.text(M + 14, y + 19, c[0], { size: 10, bold: true, color: PDF_C.soft });
      lines.forEach(function(l, k){ doc.text(M + 190, y + 20 + k * 15, l, { size: 12, bold: i === 1 || (c[0] === 'Estado' && c[1] === 'Danificado'), color: (c[0] === 'Estado' && c[1] === 'Danificado') ? PDF_C.danger : PDF_C.ink }); });
      doc.line(M, y + h, M + CW, y + h, PDF_C.line, 0.5);
      y += h;
    });
  } else {
    /* ---------- filtros e resumo ---------- */
    var fl = pdfWrap_('Filtros: ' + ((meta.filters && meta.filters.length) ? meta.filters.join(' · ') : 'nenhum (todos os movimentos)'), false, 8.5, CW);
    fl.forEach(function(l, i){ doc.text(M, y + 10 + i * 11, l, { size: 8.5, color: PDF_C.soft }); });
    y += fl.length * 11 + 8;
    var cnt = function(t){ return recs.filter(function(r){ return r.tipo === t; }).length; };
    var dmg = recs.filter(function(r){ return r.estado === 'danificado'; }).length;
    var boxes = [['Total', recs.length, PDF_C.accent], ['Consumos', cnt('consumo'), '#9A5B00'], ['Requisições', cnt('levantamento'), '#4F5BD5'], ['Devoluções', cnt('devolucao'), '#434B5E'], ['Reposições', cnt('reposicao'), '#0B6B4F'], ['Danificados', dmg, dmg ? PDF_C.danger : '#434B5E']];
    var gap = 8, bw = (CW - gap * 5) / 6;
    boxes.forEach(function(b, i){
      var bx = M + i * (bw + gap);
      doc.rect(bx, y, bw, 40, PDF_C.zebra); doc.rect(bx, y, 3, 40, b[2]);
      doc.text(bx + 12, y + 20, String(b[1]), { size: 16, bold: true, color: b[2] });
      doc.text(bx + 12, y + 33, b[0], { size: 8, color: PDF_C.soft });
    });
    y += 40 + 14;

    /* ---------- tabela ---------- */
    var cols = [['Data e hora', 78], ['Valência', 88], ['Item', 122], ['Tipo', 62], ['Quantidade', 58], ['Pessoa', 104], ['Perfil', 56], ['Estado / detalhes', 202]];
    var tot = cols.reduce(function(s, c){ return s + c[1]; }, 0), k = CW / tot, xs = [], acc = M;
    cols.forEach(function(c){ xs.push(acc); acc += c[1] * k; c.w = c[1] * k; });
    var PAD = 5, FS = 8, LH = 10;
    var drawHead = function(){
      doc.rect(M, y, CW, 20, PDF_C.head);
      cols.forEach(function(c, i){ doc.text(xs[i] + PAD, y + 13.5, c[0], { size: 8.5, bold: true, color: '#FFFFFF' }); });
      y += 20;
    };
    drawHead();
    if (!recs.length){
      doc.text(M + PAD, y + 22, 'Sem registos para os critérios escolhidos.', { size: 10, color: PDF_C.soft });
    }
    recs.forEach(function(r, idx){
      // texto de cada coluna (várias linhas se for preciso)
      var est = [];
      if (r.estado === 'danificado'){
        est.push({ t: 'Danificado', bold: true, color: PDF_C.danger, size: FS });
        if (r.danoMarcadoEm) pdfWrap_('Assinalado às ' + pdfHora_(r.danoMarcadoEm) + ' (devolução ' + pdfOrigem_(r.devolucaoOrigem) + ' às ' + pdfHora_(r.timestamp) + ')', false, 7, cols[7].w - 2 * PAD).forEach(function(l){ est.push({ t: l, size: 7, color: PDF_C.soft }); });
        if (r.danoFuncional) pdfWrap_('Funcional: ' + pdfFunc_(r.danoFuncional), false, 7, cols[7].w - 2 * PAD).forEach(function(l){ est.push({ t: l, size: 7, color: PDF_C.soft }); });
        if (r.danoComo) pdfWrap_('Dano: ' + r.danoComo, false, 7, cols[7].w - 2 * PAD).forEach(function(l){ est.push({ t: l, size: 7, color: PDF_C.soft }); });
        if (r.danoOcorrencia) pdfWrap_('O que aconteceu: ' + r.danoOcorrencia, false, 7, cols[7].w - 2 * PAD).forEach(function(l){ est.push({ t: l, size: 7, color: PDF_C.soft }); });
      } else if (r.estado === 'transferido'){
        est.push({ t: r.nota || 'Transferido entre colegas', bold: true, color: PDF_C.accent, size: FS });
        if (r.tipo === 'levantamento' && r.prazo) est.push({ t: 'Devolver até ' + pdfDate_(r.prazo), color: PDF_C.soft, size: 7 });
      } else if (r.estado === 'reposto_admin') est.push({ t: 'Reposto pelo administrador', color: PDF_C.ok, size: FS });
      else if (r.tipo === 'levantamento' && r.prazo) est.push({ t: 'Devolver até ' + pdfDate_(r.prazo), color: PDF_C.soft, size: FS });
      else est.push({ t: r.tipo === 'devolucao' ? 'ok' : '—', color: PDF_C.soft, size: FS });
      var cells = [
        [{ t: pdfDate_(r.timestamp), size: FS }],
        pdfWrap_(r.armarioNome || '—', false, FS, cols[1].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; }),
        pdfWrap_(r.itemNome || '—', false, FS, cols[2].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; }),
        [{ t: pdfTipo_(r.tipo), size: FS, bold: true, color: pdfTipoCor_(r.tipo) }],
        [{ t: pdfQty_(r.quantidade, r.unidade), size: FS }],
        pdfWrap_(r.nomeUser || '—', false, FS, cols[5].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; }),
        [{ t: pdfPerfil_(r.role), size: FS, color: PDF_C.soft }],
        est
      ];
      var lines = Math.max.apply(null, cells.map(function(c){ return c.reduce(function(s, x){ return s + (x.size < FS ? 9 : LH); }, 0); }));
      var rh = lines + 2 * PAD - 1;
      if (y + rh > FOOT){ frame(false); y = 36; drawHead(); }
      if (idx % 2 === 1) doc.rect(M, y, CW, rh, PDF_C.zebra);
      cells.forEach(function(c, i){
        var cy = y + PAD + 7;
        c.forEach(function(x){ doc.text(xs[i] + PAD, cy, x.t, { size: x.size, bold: x.bold, color: x.color }); cy += (x.size < FS ? 9 : LH); });
      });
      doc.line(M, y + rh, M + CW, y + rh, PDF_C.line, 0.4);
      y += rh;
    });
  }

  /* ---------- rodapé com "Página x de y" em todas as páginas ---------- */
  var N = doc.pages.length;
  doc.pages.forEach(function(pg, i){
    doc.line(M, PH - 32, PW - M, PH - 32, PDF_C.line, 0.6, pg);
    doc.text(M, PH - 20, 'Inventário CTE · CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 7.5, color: PDF_C.soft }, pg);
    doc.text(PW - M, PH - 20, 'Página ' + (i + 1) + ' de ' + N, { size: 8, bold: true, color: PDF_C.soft, align: 'right' }, pg);
  });
  return doc.build(title + ' - Inventario CTE');
}
function buildAberturasPdf_(recs, meta){
  meta = meta || {};
  var PW = 842, PH = 595, M = 36, CW = PW - 2 * M, FOOT = PH - 40;
  var doc = new PdfDoc_(PW, PH);
  var gen = pdfDate_(new Date().toISOString());
  var title = meta.title || 'Histórico de aberturas de sala';
  function frame(first){
    doc.addPage();
    doc.rect(0, 0, PW, first ? 8 : 4, PDF_C.accent);
    if (first){
      doc.text(M, 34, 'INVENTÁRIO CTE', { size: 9, bold: true, color: PDF_C.accent });
      doc.text(M, 58, title, { size: 20, bold: true });
      doc.text(M, 74, 'CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 9, color: PDF_C.soft });
      doc.text(PW - M, 34, 'Gerado em ' + gen, { size: 8.5, color: PDF_C.soft, align: 'right' });
      return 90;
    }
    doc.text(M, 24, 'Inventário CTE — ' + title, { size: 8.5, bold: true, color: PDF_C.soft });
    doc.text(PW - M, 24, 'Gerado em ' + gen, { size: 8, color: PDF_C.soft, align: 'right' });
    return 36;
  }
  var y = frame(true);
  var fl = pdfWrap_('Filtros: ' + ((meta.filters && meta.filters.length) ? meta.filters.join(' · ') : 'nenhum (todas as aberturas)'), false, 8.5, CW);
  fl.forEach(function(l, i){ doc.text(M, y + 10 + i * 11, l, { size: 8.5, color: PDF_C.soft }); });
  y += fl.length * 11 + 12;
  var cols = [['Início', 96], ['Sala', 110], ['Motivo', 220], ['Fim previsto', 96], ['Fim efetivo', 96], ['Estado / fecho', 152]];
  var tot = cols.reduce(function(s, c){ return s + c[1]; }, 0), k = CW / tot, xs = [], acc = M;
  cols.forEach(function(c){ xs.push(acc); acc += c[1] * k; c.w = c[1] * k; });
  var PAD = 5, FS = 8, LH = 10;
  function drawHead(){
    doc.rect(M, y, CW, 20, PDF_C.head);
    cols.forEach(function(c, i){ doc.text(xs[i] + PAD, y + 13.5, c[0], { size: 8.5, bold: true, color: '#FFFFFF' }); });
    y += 20;
  }
  drawHead();
  recs.forEach(function(a, idx){
    var est = a.estado === 'aberta' ? 'Aberta' : (a.estado === 'fechada' ? 'Fechada' : (a.estado || '—'));
    if (a.fechadoPorNome) est += ' (por ' + a.fechadoPorNome + ')';
    var cells = [
      [{ t: pdfDate_(a.inicio), size: FS }],
      pdfWrap_(a.sala || '—', false, FS, cols[1].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; }),
      pdfWrap_(a.motivo || '—', false, FS, cols[2].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; }),
      [{ t: a.fimPrevisto ? pdfDate_(a.fimPrevisto) : '—', size: FS }],
      [{ t: a.fimEfetivo ? pdfDate_(a.fimEfetivo) : '—', size: FS }],
      pdfWrap_(est, false, FS, cols[5].w - 2 * PAD).map(function(l){ return { t: l, size: FS }; })
    ];
    var lines = Math.max.apply(null, cells.map(function(c){ return c.length * LH; }));
    var rh = Math.max(18, lines + 2 * PAD - 1);
    if (y + rh > FOOT){ frame(false); y = 36; drawHead(); }
    if (idx % 2 === 1) doc.rect(M, y, CW, rh, PDF_C.zebra);
    cells.forEach(function(c, i){
      var cy = y + PAD + 7;
      c.forEach(function(x){ doc.text(xs[i] + PAD, cy, x.t, { size: x.size }); cy += LH; });
    });
    doc.line(M, y + rh, M + CW, y + rh, PDF_C.line, 0.4);
    y += rh;
  });
  var N = doc.pages.length;
  doc.pages.forEach(function(pg, i){
    doc.line(M, PH - 32, PW - M, PH - 32, PDF_C.line, 0.6, pg);
    doc.text(M, PH - 20, 'Inventário CTE · CTE — Centro Tecnológico Especializado · AgEÍlhavo', { size: 7.5, color: PDF_C.soft }, pg);
    doc.text(PW - M, PH - 20, 'Página ' + (i + 1) + ' de ' + N, { size: 8, bold: true, color: PDF_C.soft, align: 'right' }, pg);
  });
  return doc.build(title + ' - Inventario CTE');
}
function pdfBytes_(str){ var b = new Uint8Array(str.length); for (var i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 255; return b; }
/* PDF-END */

/* ============================================================
   FEEDBACK (painel de administração)
   ============================================================ */
var FB_TIPOS = { bug: 'Bug do sistema', danificado: 'Equipamento danificado', em_falta: 'Item não encontrado na valência', melhoria: 'Sugestão de melhoria', aquisicao: 'Sugestão de aquisição', outro: 'Outro' };
var FB_ESTADOS = { novo: 'Novo', visto: 'Visto', tratado: 'Tratado' };
var BUG_SEV_LABELS = { baixa: 'Baixa', media: 'Média', alta: 'Alta' };


function renderFbTab_(){
  if (!dashCache) return;
  var tbody = document.querySelector('#fb-table tbody');
  tbody.innerHTML = '';
  var list = dashCache.feedback || [];
  var tipo = document.getElementById('fb-filter-tipo').value;
  var f = document.getElementById('fb-filter-estado').value;
  var q = fold(document.getElementById('fb-search').value).trim();
  var novos = list.filter(function(x){ return x.estado === 'novo'; }).length;
  var bugs = list.filter(function(x){ return x.tipo === 'bug'; }).length;
  document.getElementById('fb-summary').textContent = novos + ' novo' + (novos === 1 ? '' : 's') + ' · ' + bugs + ' bug' + (bugs === 1 ? '' : 's') + ' · ' + list.length + ' no total';
  var rows = list.filter(function(x){
    if (tipo === 'bug' && x.tipo !== 'bug') return false;
    if (tipo === 'em_falta' && x.tipo !== 'em_falta') return false;
    if (tipo === 'feedback' && (x.tipo === 'bug' || x.tipo === 'em_falta')) return false;
    if (f && x.estado !== f) return false;
    if (q && fold([x.nomeUser, x.itemNome, x.armarioNome, x.mensagem, x.origem, x.contacto, x.contexto, FB_TIPOS[x.tipo]].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(7, list.length ? 'search' : 'happy', list.length ? 'Sem registos neste filtro' : 'Sem feedback nem bugs', list.length ? 'Experimenta limpar o filtro ou a pesquisa.' : 'Tudo calmo — ainda não houve envios para rever.')); return;
  }
  rows.forEach(function(x){
    var isBug = x.tipo === 'bug';
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    if (x.estado === 'novo') tr.className = 'low';
    tr.children[0].textContent = fmtDateTime(x.criadoEm);
    tr.children[1].textContent = x.nomeUser || '—';
    tr.children[2].textContent = isBug
      ? '🐞 Bug · ' + (BUG_SEV_LABELS[x.severidade] || 'Média')
      : (FB_TIPOS[x.tipo] || x.tipo);
    tr.children[3].textContent = isBug ? (x.origem || '—') : ([x.armarioNome, x.itemNome].filter(Boolean).join(' — ') || '—');
    tr.children[4].textContent = x.mensagem;
    tr.children[4].style.cssText = 'max-width:360px;white-space:normal';
    tr.children[5].textContent = FB_ESTADOS[x.estado] || x.estado;

    // O estado muda-se na janela de detalhes, nunca na linha.
    tableActionsCell_(tr, 6).appendChild(rowModalBtn_({
      kicker: isBug ? 'Bug do sistema' : 'Feedback',
      title: x.nomeUser || 'Sem nome',
      subtitle: isBug ? ('🐞 Bug · ' + (BUG_SEV_LABELS[x.severidade] || 'Média')) : (FB_TIPOS[x.tipo] || x.tipo),
      details: [
        { label: 'Data', value: fmtDateTime(x.criadoEm) },
        { label: 'Pessoa', value: x.nomeUser || '—' },
        { label: 'Tipo', value: isBug ? ('Bug · ' + (BUG_SEV_LABELS[x.severidade] || 'Média')) : (FB_TIPOS[x.tipo] || x.tipo) },
        { label: 'Onde', value: isBug ? (x.origem || '—') : ([x.armarioNome, x.itemNome].filter(Boolean).join(' — ') || '—') },
        { label: 'Contacto', value: x.contacto || '' },
        { label: 'Estado', value: FB_ESTADOS[x.estado] || x.estado },
        { label: 'Mensagem', value: x.mensagem, wide: true },
        { label: 'Contexto técnico', value: x.contexto || '', wide: true }
      ],
      fields: [
        { key: 'estado', label: 'Estado', type: 'select', value: x.estado, options: Object.keys(FB_ESTADOS).map(function(k){ return { value: k, label: FB_ESTADOS[k] }; }) }
      ],
      onSave: function(v){
        x.estado = v.estado;
        closeRowModal_();
        renderAllAdminTabs();
        toast('Estado atualizado.');
        bgRun_('api_adminSetFeedbackState', adminState.token, x.id, x.estado);
      }
    }, true));
    tbody.appendChild(tr);
  });
}
['fb-filter-tipo', 'fb-filter-estado', 'fb-search'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderFbTab_);
});
function fmtDia_(iso){ try{ return new Date(iso).toLocaleDateString('pt-PT'); }catch(e){ return String(iso || ''); } }
function arqTextoSimulacao_(r){
  var t = r.porTipo || {};
  return 'Movimentos anteriores a ' + fmtDia_(r.corte) + ': serão arquivados ' + r.arquivar + ' de ' + r.movimentos + ' (' + (t.consumo || 0) + ' consumos, ' + (t.reposicao || 0) + ' reposições, ' + (t.levantamento || 0) + ' requisições e ' + (t.devolucao || 0) + ' devoluções). Ficam sempre em Movimentos os pares ainda em aberto ou com danificados (' + r.paresBloqueados + ').';
}
function loadArquivo_(){
  var el = document.getElementById('arq-estado');
  if (!el) return;
  gsRunQ('api_adminArquivo', adminState.token, 'estado').then(function(r){
    if (!r || !r.ok){ el.textContent = ''; return; }
    var u = r.ultimo ? ' · último arquivo: ' + fmtDateTime(r.ultimo.quando) + ' (' + r.ultimo.arquivados + ' movimentos com mais de ' + r.ultimo.anos + ' anos)' : '';
    el.textContent = 'Em Movimentos: ' + r.movimentos + ' · No arquivo: ' + r.arquivo + u;
    document.getElementById('arq-concluir').classList.toggle('hidden', !r.emCurso);
    if (r.emCurso) document.getElementById('arq-resultado').textContent = '⚠️ Há um arquivo interrompido a meio. Os saldos continuam certos; a aplicação recupera-o sozinha ao fim de ~20 minutos, ou clica em «Concluir arquivo interrompido».';
  }).catch(function(){ el.textContent = 'Esta versão do servidor ainda não tem arquivo (publica o Code.js novo).'; });
}
(function(){
  var sim = document.getElementById('arq-simular'), exe = document.getElementById('arq-executar'), con = document.getElementById('arq-concluir');
  if (!sim) return;
  var anos = function(){ return Number(document.getElementById('arq-anos').value); };
  var msg = function(t){ document.getElementById('arq-resultado').textContent = t; };
  sim.addEventListener('click', function(){
    sim.disabled = true;
    gsRunLong_('api_adminArquivo', adminState.token, 'simular', anos()).then(function(r){
      sim.disabled = false;
      msg(r && r.ok ? arqTextoSimulacao_(r) : 'Não foi possível simular.');
    }).catch(function(){ sim.disabled = false; msg('Erro de ligação.'); });
  });
  exe.addEventListener('click', function(){
    var a = anos();
    if (!confirm('Arquivar os movimentos com mais de ' + a + ' anos?\n\n1. É feita primeiro uma cópia de segurança completa. Se falhar, nada é alterado.\n2. Os movimentos passam para a folha MovimentosArquivo (continuam consultáveis no Histórico, em «Ver o arquivo»).\n3. Os saldos não mudam.\n\nDemora alguns minutos e, durante esse tempo, o quiosque pode pedir para tentar outra vez. Faz isto fora das horas de utilização.')) return;
    if (!confirm('Confirmas mesmo? Esta ação só se desfaz restaurando a cópia de segurança.')) return;
    exe.disabled = true; sim.disabled = true; exe.textContent = 'A arquivar… (não feches a página)';
    msg('A fazer a cópia de segurança e a arquivar. Pode demorar alguns minutos…');
    gsRunLong_('api_adminArquivo', adminState.token, 'executar', a, true).then(function(r){
      exe.disabled = false; sim.disabled = false; exe.textContent = '📦 Arquivar agora';
      if (r && r.ok){ msg('✅ Arquivados ' + r.arquivados + ' movimentos; ficam ' + r.restantes + ' em Movimentos.' + (r.copia ? ' Cópia de segurança: ' + r.copia + '.' : '')); toast('Arquivo concluído.'); refreshDashboard(true); }
      else {
        var m = { copia_falhou: 'A cópia de segurança falhou, por isso NADA foi alterado. Verifica as autorizações do Drive (ver «Cópias de segurança»).', arquivo_em_curso: 'Há um arquivo interrompido: clica em «Concluir arquivo interrompido».',
                  interrompido: 'O arquivo foi interrompido a meio. Os saldos continuam certos e a aplicação recupera-o sozinha em ~20 minutos (ou clica em «Concluir arquivo interrompido»).', ocupado: 'O sistema está ocupado. Tenta outra vez dentro de instantes.', anos_invalidos: 'Escolhe entre 2 e 10 anos.' };
        msg('⚠️ ' + (m[r && r.error] || 'Não foi possível arquivar.'));
      }
      loadArquivo_();
    }).catch(function(){ exe.disabled = false; sim.disabled = false; exe.textContent = '📦 Arquivar agora'; msg('Sem resposta do servidor. NÃO repitas já: espera uns minutos e vê o estado acima (o arquivo, se interrompido, recupera-se sozinho).'); loadArquivo_(); });
  });
  con.addEventListener('click', function(){
    con.disabled = true;
    gsRunLong_('api_adminArquivo', adminState.token, 'concluir').then(function(r){
      con.disabled = false; msg(r && r.ok ? '✅ Arquivo concluído (' + r.removidos + ' linha(s) retirada(s) de Movimentos).' : 'Sistema ocupado. Tenta outra vez.');
      loadArquivo_(); refreshDashboard(true);
    }).catch(function(){ con.disabled = false; msg('Erro de ligação.'); });
  });
})();
function loadResumos_(){
  var el = document.getElementById('res-estado');
  if (!el) return;
  gsRunQ('api_adminResumos', adminState.token).then(function(r){
    if (!r || !r.ok){ el.textContent = ''; return; }
    el.textContent = r.estado === 'ativo'
      ? '✅ Ativos. Construídos em ' + fmtDateTime(r.construidoEm) + (r.ultimaVerificacao ? ' · última verificação automática: ' + String(r.ultimaVerificacao).replace('dia ', '') : '') + '.'
      : '⚠️ Ainda não estão ativos: a app usa o cálculo completo (mais lento). São construídos automaticamente em ≤10 min, ou clica em «Reconstruir».';
  }).catch(function(){ el.textContent = 'Esta versão do servidor ainda não tem resumos (publica o Code.js novo).'; });
}
(function(){
  var rb = document.getElementById('res-rebuild'), vb = document.getElementById('res-verify');
  if (rb) rb.addEventListener('click', function(){
    rb.disabled = true; rb.textContent = 'A reconstruir…';
    gsRunLong_('api_adminResumos', adminState.token, 'reconstruir').then(function(r){
      rb.disabled = false; rb.textContent = '🔄 Reconstruir resumos';
      toast(r && r.ok ? 'Resumos reconstruídos (' + r.itens + ' itens, ' + r.movimentos + ' movimentos).' : 'Sistema ocupado. Tenta outra vez.');
      loadResumos_(); refreshDashboard(true);
    }).catch(function(){ rb.disabled = false; rb.textContent = '🔄 Reconstruir resumos'; toast('Erro de ligação.'); });
  });
  if (vb) vb.addEventListener('click', function(){
    vb.disabled = true; vb.textContent = 'A verificar…';
    gsRunLong_('api_adminResumos', adminState.token, 'verificar').then(function(r){
      vb.disabled = false; vb.textContent = '🔎 Verificar agora';
      var out = document.getElementById('res-resultado');
      if (!r || !r.ok){ out.textContent = 'Sistema ocupado. Tenta outra vez.'; return; }
      out.textContent = r.coincide ? '✅ Os resumos coincidem com o cálculo completo.' : '⚠️ Diferenças: ' + r.diferencas.slice(0, 5).join(' | ') + ' — clica em «Reconstruir resumos».';
    }).catch(function(){ vb.disabled = false; vb.textContent = '🔎 Verificar agora'; toast('Erro de ligação.'); });
  });
})();
document.getElementById('prof-link-copy').addEventListener('click', function(){
  var t = document.getElementById('prof-link').textContent;
  try{ navigator.clipboard.writeText(t).then(function(){ toast('Link copiado.'); }, function(){ toast('Seleciona e copia o link manualmente.'); }); }
  catch(e){ toast('Seleciona e copia o link manualmente.'); }
});

/* ============================================================
   ÁREA DO PROFESSOR (?prof=1)
   ============================================================ */
var profState = { token: '', loginNome: '', data: null, busy: false };
var profIdleTimer = null;
var profHistPre_ = false;
var PROF_SNAP_KEY = 'cte-prof-data-cache-v1';
var PROF_SNAP_MAX_AGE = 12 * 60 * 60 * 1000;
function saveProfSnapshot_(d){
  try { sessionStorage.setItem(PROF_SNAP_KEY, JSON.stringify({ ts: Date.now(), data: d })); } catch (e) {}
}
function loadProfSnapshot_(){
  try {
    var raw = sessionStorage.getItem(PROF_SNAP_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.data || (Date.now() - (parsed.ts || 0)) > PROF_SNAP_MAX_AGE) return null;
    return parsed.data;
  } catch (e) { return null; }
}
function clearProfSnapshot_(){
  try { sessionStorage.removeItem(PROF_SNAP_KEY); } catch (e) {}
}
function profResetIdle_(){ clearTimeout(profIdleTimer); if (profState.token) profIdleTimer = setTimeout(profLogout_, 20 * 60 * 1000); }
['click', 'touchstart', 'keydown'].forEach(function(evt){ document.addEventListener(evt, function(){ if (profState.token) profResetIdle_(); }); });

function bootProf_(){
  document.getElementById('kiosk-root').classList.add('hidden');
  document.getElementById('prof-root').classList.remove('hidden');
  var p = document.getElementById('prof-pin');
  if (p && p.focus) { try { p.focus(); } catch (e) {} }
}
function profLogout_(){
  var t = profState.token;
  profState.token = ''; profState.loginNome = ''; profState.data = null; clearTimeout(profIdleTimer); profHistPre_ = false;
  document.body.classList.remove('has-bottom-nav');
  clearProfSnapshot_();
  if (t) gsRunQ('api_profLogout', t).catch(function(){});
  document.getElementById('scr-prof-dash').classList.add('hidden');
  document.getElementById('scr-prof-login').classList.remove('hidden');
  var pi = document.getElementById('prof-pin');
  pi.value = '';
  if (pi.focus) { try { pi.focus(); } catch (e) {} }
}
function profExpired_(){ toast('Sessão expirada. Entra outra vez.'); profLogout_(); }

function profLogin_(){
  var pinEl = document.getElementById('prof-pin'), err = document.getElementById('prof-login-error'), btn = document.getElementById('prof-login-submit');
  var pin = pinEl.value.trim();
  err.textContent = '';
  if (pin.length < 4){ err.textContent = 'PIN demasiado curto.'; return; }
  btn.disabled = true;
  gsRun('api_profLogin', pin, dispositivoId_()).then(function(res){
    avisoAtraso_(res);
    btn.disabled = false;
    if (res.locked){ err.textContent = 'Demasiadas tentativas erradas. Tenta outra vez daqui a ' + fmtEspera_(res.lockSeconds || 60) + '.'; return; }
    if (res.inativo){ err.textContent = 'Este utilizador está desativado. Fala com o responsável.'; pinEl.value = ''; return; }
    if (res.naoProfessor){ err.textContent = 'Esta área é só para professores.'; pinEl.value = ''; return; }
    if (!res.ok){
      err.textContent = res.attemptsLeft ? 'PIN não reconhecido. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.' : 'PIN não reconhecido.';
      pinEl.value = ''; return;
    }
    profState.token = res.token;
    profState.loginNome = res.nome || '';
    pinEl.value = '';
    document.body.classList.add('has-bottom-nav');
    document.getElementById('scr-prof-login').classList.add('hidden');
    document.getElementById('scr-prof-dash').classList.remove('hidden');
    renderSubmenu_('prof', document.querySelector('#prof-root .panel.active'));
    var tb = document.getElementById('theme-toggle'), slot = document.getElementById('prof-theme-slot');
    if (slot && tb.parentNode !== slot){ slot.appendChild(tb); tb.classList.add('in-menu'); }
    profResetIdle_();
    loadProf_();
  }).catch(function(e){
    btn.disabled = false;
    err.textContent = (e && e.message === 'sem_ligacao') || isOffline_()
      ? 'Sem ligação à internet. A entrada requer ligação ao servidor.'
      : 'Erro de ligação. Tenta outra vez.';
  });
}
document.getElementById('prof-login-submit').addEventListener('click', profLogin_);
document.getElementById('prof-pin').addEventListener('input', function(){
  var v = this.value.replace(/\D/g, '').slice(0, 8);
  if (v !== this.value) this.value = v;
});
document.getElementById('prof-pin').addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); profLogin_(); } });
document.getElementById('prof-logout').addEventListener('click', profLogout_);

document.querySelectorAll('#prof-root .tab-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    document.querySelectorAll('#prof-root .tab-btn').forEach(function(b){ b.classList.toggle('active', b === btn); });
    var panel = document.getElementById('ptab-' + btn.dataset.tab);
    document.querySelectorAll('#prof-root .panel').forEach(function(p){ p.classList.toggle('active', p === panel); });
    document.getElementById('prof-title').textContent = btn.dataset.label || '';
    renderSubmenu_('prof', panel);
    if (btn.dataset.tab === 'hist') loadProfHist_();
    if (window.scrollTo) window.scrollTo(0, 0);
  });
});

function loadProf_(){
  if (!profState.data){
    var snap = loadProfSnapshot_();
    if (snap && snap.user && snap.user.nome && snap.user.nome === profState.loginNome){
      profState.data = snap;
      document.getElementById('prof-user').textContent = 'Olá, ' + snap.user.nome;
      renderProfHome_(); renderProfInv_(); renderProfKits_(); renderProfRes_(); renderProfMine_(); renderProfDmg_(); renderProfFb_();
    }
  }
  return gsRunQ('api_profData', profState.token).then(function(d){
    if (!d.ok){ profExpired_(); return; }
    profState.data = d;
    saveProfSnapshot_(d);
    cacheAdminMaterials_(d.cabinets, d.items);
    document.getElementById('prof-user').textContent = 'Olá, ' + d.user.nome;
    renderProfHome_(); renderProfInv_(); renderProfKits_(); renderProfRes_(); renderProfMine_(); renderProfDmg_(); renderProfFb_();
    if (!profHistPre_){ profHistPre_ = true; setTimeout(function(){ if (profState.token) loadProfHist_(); }, 1500); }
  }).catch(function(){
    toast(isOffline_() && profState.data
      ? 'Sem ligação — a mostrar material em cache (ações no servidor indisponíveis).'
      : 'Erro de ligação.');
  });
}

function profGoTab_(name, sub){
  var b = document.querySelector('#prof-root .tab-btn[data-tab="' + name + '"]');
  if (!b) return;
  b.click();
  if (sub) showSub_('prof', document.getElementById('ptab-' + name), sub);
}
function renderProfInv_(){
  var d = profState.data; if (!d) return;
  var selCab = document.getElementById('prof-cab'), prev = selCab.value;
  selCab.innerHTML = '<option value="">Todas as valências</option>';
  d.cabinets.forEach(function(c){ var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome + ' — ' + c.sala; selCab.appendChild(o); });
  if (prev && d.cabinets.some(function(c){ return c.id === prev; })) selCab.value = prev;
  var q = fold(document.getElementById('prof-search').value).trim();
  var cat = document.getElementById('prof-cat').value, cab = selCab.value;
  var onlyAv = document.getElementById('prof-avail').checked, onlyFav = document.getElementById('prof-fav').checked;
  var favs = {}; d.favoritos.forEach(function(i){ favs[i] = true; });
  var list = d.items.filter(function(it){
    if (cab && it.armarioId !== cab) return false;
    if (cat && it.categoria !== cat) return false;
    if (onlyAv && it.saldo <= 0) return false;
    if (onlyFav && !favs[it.id]) return false;
    if (q && fold(it.nome + ' ' + it.armarioNome + ' ' + it.sala).indexOf(q) === -1) return false;
    return true;
  }).sort(function(a, b){ return ((favs[b.id] ? 1 : 0) - (favs[a.id] ? 1 : 0)) || fold(a.nome).localeCompare(fold(b.nome)); });
  document.getElementById('prof-summary').textContent = list.length + ' resultado' + (list.length === 1 ? '' : 's') + (list.length > 100 ? ' — a mostrar os primeiros 100; refina a pesquisa.' : '');

  var rec = document.getElementById('prof-recent'); rec.innerHTML = '';
  if (!q && !cat && !cab && !onlyAv && !onlyFav && d.recentes.length){
    var g = document.createElement('div'); g.className = 'prof-grid';
    d.recentes.forEach(function(r){
      var it = d.items.filter(function(x){ return x.id === r.itemId; })[0];
      if (it) g.appendChild(buildProfCard_(it, d, r.qty));
    });
    if (g.children.length){
      var h = document.createElement('h3'); h.textContent = 'Requisitar de novo'; rec.appendChild(h); rec.appendChild(g);
      var h2 = document.createElement('h3'); h2.textContent = 'Todo o inventário'; rec.appendChild(h2);
    }
  }
  var wrap = document.getElementById('prof-items');
  wrap.innerHTML = '';
  if (!list.length){ wrap.appendChild(hexiEmptyBlock_('search', 'Nenhum item encontrado', 'Experimenta limpar os filtros ou procurar por outro termo.')); return; }
  list.slice(0, 100).forEach(function(it){ wrap.appendChild(buildProfCard_(it, d)); });
}
['prof-fav'].forEach(function(id){
  document.getElementById(id).addEventListener('change', renderProfInv_);
});

function profAfterMove_(res, okMsg, unidade){
  if (!res.ok){
    if (res.error === 'sessao_invalida'){ profExpired_(); return; }
    var who = res.itemNome ? ' ("' + res.itemNome + '")' : '';
    var m = { sem_stock: 'Já não há equipamento suficiente disponível' + who + '.', prazo_invalido: 'A hora escolhida já passou. Escolhe outra.', dias_invalidos: 'Indica um número de dias válido.',
              quantidade_invalida: 'Indica uma quantidade válida.', utilizador_inativo: 'O teu acesso está desativado.',
              excede_posse: 'Não tens essa quantidade na tua posse.', detalhes_em_falta: 'Preenche as perguntas sobre o dano.',
              reservado: 'Este equipamento está reservado por outra pessoa nesse período' + who + '.', nada_por_devolver: 'Já não tens este material por devolver.',
              colega_invalido: 'Professor de destino não encontrado ou inativo.', mesmo_utilizador: 'Não podes transferir material para ti próprio.',
              ocupado: 'O sistema está a registar outro movimento. Tenta outra vez dentro de instantes.', item_fora_da_valencia: 'Este material já não pertence a essa valência. Atualiza a página.' };
    toast(ehRecusaConsumo_(res) ? msgSemSaldo_(res, unidade) : (m[res.error] || 'Não foi possível registar. Tenta outra vez.'));
    if (res.error === 'sem_stock' || res.error === 'prazo_invalido' || res.error === 'excede_posse') loadProf_();
    return;
  }
  toast(okMsg);
  playConfirmSound();
  loadProf_();
}

function buildProfCard_(it, d, defQty){
  var card = document.createElement('div');
  card.className = 'item-card'; card.style.margin = '0';
  card.innerHTML = '<div class="row1"><b></b><span class="badge cat"></span></div><div class="muted loc"></div><div class="saldo"></div>';
  card.querySelector('b').textContent = it.nome;
  card.querySelector('.badge').textContent = it.categoria === 'consumivel' ? 'consumível' : 'equipamento';
  card.querySelector('.loc').textContent = '📍 ' + it.armarioNome + ' — ' + it.sala;
  card.querySelector('.saldo').textContent = 'Disponível: ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + (it.indisponivel > 0 ? ' · ' + fmtQty(it.indisponivel) + ' indisponível (danificado)' : '');

  var fav = document.createElement('button'); fav.type = 'button'; fav.className = 'btn secondary';
  fav.style.cssText = 'margin:0;padding:2px 9px;font-size:16px;min-height:0';
  var isFav = d.favoritos.indexOf(it.id) !== -1;
  var pref = (d.prefsPorItem && d.prefsPorItem[it.id]) || null;
  fav.textContent = isFav ? '★' : '☆'; fav.title = isFav ? 'Retirar dos favoritos' : 'Adicionar aos favoritos'; fav.setAttribute('aria-label', fav.title);
  fav.addEventListener('click', function(){
    gsRunQ('api_profToggleFavorito', profState.token, it.id).then(function(res){
      if (!res.ok){ if (res.error === 'sessao_invalida') profExpired_(); else toast('Não foi possível guardar o favorito.'); return; }
      var k = d.favoritos.indexOf(it.id);
      if (res.fav && k === -1) d.favoritos.push(it.id); else if (!res.fav && k !== -1) d.favoritos.splice(k, 1);
      renderProfInv_();
    }).catch(function(){ toast('Erro de ligação.'); });
  });
  card.querySelector('.row1').appendChild(fav);
  (it.reservas || []).forEach(function(r){
    var l = document.createElement('div'); l.className = 'muted';
    l.textContent = '📅 Reservado' + (r.meu ? ' (por ti)' : '') + ': ' + fmtQty(r.qty) + ' un · ' + fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim);
    card.appendChild(l);
  });

  if (it.categoria === 'consumivel'){
    var row = document.createElement('div'); row.className = 'qty-row';
    var inp = document.createElement('input'); inp.type = 'number'; inp.min = '0'; inp.step = (it.unidade === 'un' ? '1' : 'any'); inp.placeholder = 'Quantidade (' + unitLabel(it.unidade) + ')';
    var b = document.createElement('button'); b.className = 'btn'; b.type = 'button'; b.textContent = 'Registar consumo';
    var semStockP = semSaldo_(it.saldo);
    inp.max = String(Math.max(0, arredQ_(it.saldo))); // só indica o limite; não bloqueia a escrita
    if (!semStockP && (defQty || (pref && pref.qty > 0))){
      inp.value = String(Math.min(arredQ_(defQty || pref.qty), arredQ_(it.saldo)));
    }
    inp.disabled = semStockP; b.disabled = semStockP;
    function enviarConsumo_(q){
      if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
      if (excedeSaldo_(q, it.saldo)){ toast('Só há ' + fmtQty(Math.max(0, it.saldo)) + ' ' + unitLabel(it.unidade) + ' disponíveis.'); return; }
      if (profState.busy) return;
      profState.busy = true;
      gsRun('api_profConsumo', profState.token, it.id, q, novoPedidoId_()).then(function(res){
        profAfterMove_(res, 'Registaste ' + fmtQty(q) + ' ' + unitLabel(it.unidade) + ' de "' + it.nome + '".', it.unidade);
      }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
        .then(function(){ profState.busy = false; });
    }
    b.addEventListener('click', function(){ enviarConsumo_(Number(inp.value)); });
    row.appendChild(inp); row.appendChild(b); card.appendChild(row);
    if (isFav && !semStockP){
      var qHabC = arredQ_((pref && pref.qty > 0) ? Math.min(pref.qty, it.saldo) : Math.min(1, it.saldo));
      if (qHabC > 0){
        var qbC = document.createElement('button'); qbC.type = 'button'; qbC.className = 'btn secondary quick-req-btn';
        qbC.textContent = '⚡ Requisitar habitual (' + fmtQty(qHabC) + ' ' + unitLabel(it.unidade) + ')';
        qbC.addEventListener('click', function(){ enviarConsumo_(qHabC); });
        card.appendChild(qbC);
      }
    }
    if (semStockP){ var wP = document.createElement('p'); wP.className = 'muted'; wP.textContent = 'Sem stock disponível de momento.'; card.appendChild(wP); }
    return card;
  }

  var slots = (d.slots || []).filter(function(s){ return new Date(s.iso).getTime() > Date.now(); });
  if (!slots.length) slots = d.slots || [];
  var def = slots.filter(function(s){ return /fim da aula/.test(s.label); })[0] || slots[0];
  var lab = document.createElement('label'); lab.textContent = 'Devolver';
  var sel = document.createElement('select');
  slots.forEach(function(s){ var o = document.createElement('option'); o.value = s.iso; o.textContent = (d.slotDay || 'hoje') + ' · ' + s.label + (def && s.iso === def.iso ? '  ·  sugerido' : ''); sel.appendChild(o); });
  var oD = document.createElement('option'); oD.value = 'dias'; oD.textContent = 'Vários dias…'; sel.appendChild(oD);
  if (def) sel.value = def.iso;
  sel.disabled = it.saldo <= 0;
  var diasWrap = document.createElement('div'); diasWrap.className = 'hidden';
  var diasLab = document.createElement('label'); diasLab.textContent = 'Durante quantos dias? (devolves no fim do dia escolar do último dia)';
  var diasIn = document.createElement('input'); diasIn.type = 'number'; diasIn.min = '1'; diasIn.max = '365'; diasIn.step = '1';
  diasIn.value = String((pref && pref.dias >= 1) ? pref.dias : 2);
  diasWrap.appendChild(diasLab); diasWrap.appendChild(diasIn);
  if (pref && pref.dias >= 1){ sel.value = 'dias'; diasWrap.classList.remove('hidden'); }
  sel.addEventListener('change', function(){ diasWrap.classList.toggle('hidden', sel.value !== 'dias'); });
  card.appendChild(lab); card.appendChild(sel); card.appendChild(diasWrap);

  var row2 = document.createElement('div'); row2.className = 'qty-row';
  var qIn = document.createElement('input'); qIn.type = 'number'; qIn.min = '1'; qIn.step = '1'; qIn.max = String(Math.max(Math.floor(it.saldo), 0));
  var qBase = defQty || (pref && pref.qty) || 1;
  qIn.placeholder = 'Quantidade (un)'; qIn.value = it.saldo > 0 ? String(Math.max(1, Math.min(Math.floor(qBase), Math.floor(it.saldo)))) : ''; qIn.disabled = it.saldo <= 0;
  var qBtn = document.createElement('button'); qBtn.className = 'btn'; qBtn.type = 'button'; qBtn.textContent = 'Requisitar'; qBtn.disabled = it.saldo <= 0;
  function enviarEq_(q, prazoVal, diasVal){
    if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
    if (q > it.saldo){ toast('Só há ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + ' disponível.'); return; }
    if (profState.busy) return;
    profState.busy = true;
    gsRun('api_profRequisitar', profState.token, it.id, q, prazoVal, diasVal, novoPedidoId_()).then(function(res){
      profAfterMove_(res, 'Requisitaste ' + fmtQty(q) + ' un de "' + it.nome + '". Devolve até ' + fmtPrazo_(res.prazo || prazoVal) + '.');
    }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
      .then(function(){ profState.busy = false; });
  }
  qBtn.addEventListener('click', function(){
    var q = Math.floor(Number(qIn.value));
    var dias = 0, prazo = sel.value;
    if (sel.value === 'dias'){
      dias = Math.floor(Number(diasIn.value)); prazo = '';
      if (!dias || dias < 1 || dias > 365){ toast('Indica um número de dias entre 1 e 365.'); return; }
    } else if (!prazo){ toast('Escolhe até quando precisas do equipamento.'); return; }
    enviarEq_(q, prazo, dias);
  });
  row2.appendChild(qIn); row2.appendChild(qBtn); card.appendChild(row2);
  if (isFav && it.saldo > 0){
    var qHab = Math.max(1, Math.min(Math.floor(qBase), Math.floor(it.saldo)));
    var diasHab = (pref && pref.dias >= 1) ? pref.dias : 0;
    var prazoHab = diasHab ? '' : ((def && def.iso) || (slots[0] && slots[0].iso) || '');
    var prazoDesc = diasHab ? (diasHab + ' dia' + (diasHab === 1 ? '' : 's')) : (def ? def.label : 'sugerido');
    var qb = document.createElement('button'); qb.type = 'button'; qb.className = 'btn secondary quick-req-btn';
    qb.textContent = '⚡ Requisitar habitual (' + fmtQty(qHab) + ' un · ' + prazoDesc + ')';
    qb.addEventListener('click', function(){
      if (!prazoHab && !diasHab){ toast('Sem horário escolar sugerido disponível agora.'); return; }
      enviarEq_(qHab, prazoHab, diasHab);
    });
    card.appendChild(qb);
  }
  var rsvBtn = document.createElement('button'); rsvBtn.type = 'button'; rsvBtn.className = 'btn secondary'; rsvBtn.style.marginTop = '10px';
  rsvBtn.textContent = '📅 Reservar para outra data';
  rsvBtn.addEventListener('click', function(){ document.getElementById('pres-item').value = it.id; updateProfResConflict_(); profGoTab_('res', 'reservar'); });
  card.appendChild(rsvBtn);
  if (it.saldo <= 0){ var w = document.createElement('p'); w.className = 'muted'; w.textContent = 'Sem stock disponível de momento.'; card.appendChild(w); }
  return card;
}
['prof-search', 'prof-cab', 'prof-cat', 'prof-avail'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderProfInv_);
});

/* ---- modo turma / kits de material ---- */
var profKitEditor = { open: false, id: '', itens: [] };

function populateProfKitItemSelect_(){
  var d = profState.data; if (!d) return;
  var sel = document.getElementById('pkit-add-item'); if (!sel) return;
  var prev = sel.value;
  sel.innerHTML = '';
  d.items.slice().sort(function(a, b){ return fold(a.nome).localeCompare(fold(b.nome)); }).forEach(function(it){
    var o = document.createElement('option');
    o.value = it.id;
    o.textContent = it.nome + ' — ' + it.armarioNome + ' (' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + ')';
    sel.appendChild(o);
  });
  if (prev && d.items.some(function(x){ return x.id === prev; })) sel.value = prev;
}

function renderProfKitEditorItems_(){
  var d = profState.data; if (!d) return;
  var box = document.getElementById('pkit-ed-items'); if (!box) return;
  box.innerHTML = '';
  if (!profKitEditor.itens.length){
    var p = document.createElement('p'); p.className = 'muted'; p.style.margin = '4px 0';
    p.textContent = 'Adiciona pelo menos um item ao kit.';
    box.appendChild(p); return;
  }
  profKitEditor.itens.forEach(function(line, idx){
    var it = d.items.filter(function(x){ return x.id === line.itemId; })[0];
    var row = document.createElement('div'); row.className = 'kit-ed-row';
    var nameSpan = document.createElement('span');
    nameSpan.style.flex = '1';
    nameSpan.textContent = it ? (it.nome + ' (' + it.armarioNome + ')') : ('Item removido (' + line.itemId + ')');
    var qIn = document.createElement('input'); qIn.type = 'number';
    qIn.min = (it && it.categoria === 'consumivel') ? '0.1' : '1';
    qIn.step = (it && it.categoria === 'consumivel' && it.unidade !== 'un') ? 'any' : '1';
    qIn.value = String(line.qty);
    qIn.addEventListener('change', function(){
      var v = Number(qIn.value);
      if (v > 0) line.qty = (it && it.categoria === 'equipamento') ? Math.floor(v) : v;
    });
    var rm = document.createElement('button'); rm.type = 'button'; rm.className = 'btn danger';
    rm.style.cssText = 'margin:0;padding:4px 9px;min-height:30px';
    rm.textContent = '✕'; rm.title = 'Remover do kit';
    rm.addEventListener('click', function(){ profKitEditor.itens.splice(idx, 1); renderProfKitEditorItems_(); });
    row.appendChild(nameSpan); row.appendChild(qIn); row.appendChild(rm);
    box.appendChild(row);
  });
}

function openProfKitEditor_(kit){
  var ed = document.getElementById('pkit-editor'); if (!ed) return;
  populateProfKitItemSelect_();
  profKitEditor = {
    open: true,
    id: kit ? kit.id : '',
    itens: kit ? (kit.itens || []).map(function(x){ return { itemId: x.itemId, qty: x.qty }; }) : []
  };
  document.getElementById('pkit-ed-title').textContent = kit ? ('Editar kit: ' + kit.nome) : 'Novo kit / turma';
  document.getElementById('pkit-nome').value = kit ? (kit.nome || '') : '';
  document.getElementById('pkit-turma').value = kit ? (kit.turma || '') : '';
  document.getElementById('pkit-error').textContent = '';
  ed.classList.remove('hidden');
  renderProfKitEditorItems_();
}

function renderProfKits_(){
  var d = profState.data; if (!d) return;
  populateProfKitItemSelect_();
  var wrap = document.getElementById('pkit-list'); if (!wrap) return;
  wrap.innerHTML = '';
  var kits = d.kits || [];
  if (!kits.length){
    wrap.appendChild(hexiEmptyBlock_('welcome', 'Ainda não tens kits guardados', 'Clica em "+ Novo kit / turma" para juntar material recorrente das tuas aulas.'));
    return;
  }
  var byId = {}; d.items.forEach(function(it){ byId[it.id] = it; });
  var heldById = {}; d.holdings.forEach(function(h){ heldById[h.id] = h.qty; });
  var slots = (d.slots || []).filter(function(s){ return new Date(s.iso).getTime() > Date.now(); });
  if (!slots.length) slots = d.slots || [];
  var def = slots.filter(function(s){ return /fim da aula/.test(s.label); })[0] || slots[0];

  kits.forEach(function(kit){
    var card = document.createElement('div'); card.className = 'item-card kit-card';
    var top = document.createElement('div'); top.className = 'row1';
    var b = document.createElement('b'); b.textContent = kit.nome;
    var badge = document.createElement('span'); badge.className = 'badge cat';
    badge.textContent = kit.turma ? kit.turma : (kit.itens.length + ' itens');
    top.appendChild(b); top.appendChild(badge); card.appendChild(top);

    var ul = document.createElement('ul'); ul.className = 'kit-items';
    var allAvailable = kit.itens.length > 0, hasEq = false, anyHeld = false;
    kit.itens.forEach(function(line){
      var it = byId[line.itemId];
      var li = document.createElement('li'); li.className = 'kit-line';
      var lbl = document.createElement('span');
      var st = document.createElement('span'); st.className = 'kit-line-status';
      if (!it){
        lbl.textContent = 'Item indisponível (' + line.qty + ')';
        st.textContent = 'indisponível'; st.classList.add('bad');
        allAvailable = false;
      } else {
        if (it.categoria === 'equipamento') hasEq = true;
        if (it.categoria === 'equipamento' && (heldById[it.id] || 0) > 0) anyHeld = true;
        var ok = it.categoria === 'consumivel' ? !excedeSaldo_(line.qty, it.saldo) : (it.saldo >= line.qty);
        if (!ok) allAvailable = false;
        lbl.textContent = fmtQty(line.qty) + ' ' + unitLabel(it.unidade) + ' · ' + it.nome + ' (' + it.armarioNome + ')';
        st.textContent = ok ? ('disp: ' + fmtQty(it.saldo)) : ('faltam ' + fmtQty(Math.max(0, line.qty - it.saldo)));
        st.classList.add(ok ? 'ok' : 'bad');
      }
      li.appendChild(lbl); li.appendChild(st); ul.appendChild(li);
    });
    card.appendChild(ul);

    var prazoVal = '', diasWrap = null, diasIn = null, sel = null;
    if (hasEq){
      var lab = document.createElement('label'); lab.textContent = 'Devolver equipamento até';
      sel = document.createElement('select');
      slots.forEach(function(s){
        var o = document.createElement('option'); o.value = s.iso;
        o.textContent = (d.slotDay || 'hoje') + ' · ' + s.label + (def && s.iso === def.iso ? ' · sugerido' : '');
        sel.appendChild(o);
      });
      var oD = document.createElement('option'); oD.value = 'dias'; oD.textContent = 'Vários dias…'; sel.appendChild(oD);
      if (def) sel.value = def.iso;
      diasWrap = document.createElement('div'); diasWrap.className = 'hidden';
      diasWrap.innerHTML = '<label>Durante quantos dias?</label>';
      diasIn = document.createElement('input'); diasIn.type = 'number'; diasIn.min = '1'; diasIn.max = '365'; diasIn.step = '1'; diasIn.value = '1';
      diasWrap.appendChild(diasIn);
      sel.addEventListener('change', function(){ diasWrap.classList.toggle('hidden', sel.value !== 'dias'); });
      card.appendChild(lab); card.appendChild(sel); card.appendChild(diasWrap);
    }

    var btns = document.createElement('div'); btns.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px';
    var reqBtn = document.createElement('button'); reqBtn.type = 'button'; reqBtn.className = 'btn'; reqBtn.style.margin = '0';
    reqBtn.textContent = '📦 Requisitar kit'; reqBtn.disabled = !allAvailable;
    reqBtn.addEventListener('click', function(){
      var dias = 0; prazoVal = '';
      if (hasEq && sel){
        if (sel.value === 'dias'){
          dias = Math.floor(Number(diasIn.value));
          if (!dias || dias < 1 || dias > 365){ toast('Indica entre 1 e 365 dias.'); return; }
        } else {
          prazoVal = sel.value;
          if (!prazoVal){ toast('Escolhe um prazo de devolução.'); return; }
        }
      }
      if (profState.busy) return;
      profState.busy = true;
      gsRun('api_profRequisitarKit', profState.token, kit.id, prazoVal, dias, novoPedidoId_()).then(function(res){
        profAfterMove_(res, 'Kit "' + kit.nome + '" requisitado (' + (res.feitos || kit.itens.length) + ' itens).' + (res.prazo ? ' Devolve até ' + fmtPrazo_(res.prazo) + '.' : ''));
      }).catch(function(){ toast('Erro de ligação.'); }).then(function(){ profState.busy = false; });
    });
    btns.appendChild(reqBtn);

    if (anyHeld){
      var retBtn = document.createElement('button'); retBtn.type = 'button'; retBtn.className = 'btn amber'; retBtn.style.margin = '0';
      retBtn.textContent = '↩️ Devolver kit';
      retBtn.addEventListener('click', function(){
        if (!confirm('Devolver agora todos os equipamentos do kit "' + kit.nome + '" que estão em teu nome?')) return;
        if (profState.busy) return;
        profState.busy = true;
        gsRun('api_profDevolverKit', profState.token, kit.id, novoPedidoId_()).then(function(res){
          profAfterMove_(res, 'Devolvido o kit "' + kit.nome + '" (' + (res.feitos || 0) + ' linhas).');
        }).catch(function(){ toast('Erro de ligação.'); }).then(function(){ profState.busy = false; });
      });
      btns.appendChild(retBtn);
    }

    var edBtn = document.createElement('button'); edBtn.type = 'button'; edBtn.className = 'btn secondary'; edBtn.style.margin = '0';
    edBtn.textContent = '✏️ Editar';
    edBtn.addEventListener('click', function(){ openProfKitEditor_(kit); });
    btns.appendChild(edBtn);

    var delBtn = document.createElement('button'); delBtn.type = 'button'; delBtn.className = 'btn danger'; delBtn.style.margin = '0';
    delBtn.textContent = '🗑 Apagar';
    delBtn.addEventListener('click', function(){
      if (!confirm('Apagar o kit "' + kit.nome + '" (' + kit.itens.length + ' itens)? Esta ação não afeta requisições já feitas.')) return;
      gsRunQ('api_profDeleteKit', profState.token, kit.id).then(function(res){
        if (!res.ok){ if (res.error === 'sessao_invalida') profExpired_(); else toast('Não foi possível apagar o kit.'); return; }
        toast('Kit apagado.'); loadProf_();
      }).catch(function(){ toast('Erro de ligação.'); });
    });
    btns.appendChild(delBtn);

    card.appendChild(btns);
    wrap.appendChild(card);
  });
}

(function bindKitEditorEvents_(){
  var btnNew = document.getElementById('pkit-new');
  if (btnNew) btnNew.addEventListener('click', function(){ openProfKitEditor_(null); });
  var btnCancel = document.getElementById('pkit-cancel');
  if (btnCancel) btnCancel.addEventListener('click', function(){
    profKitEditor.open = false;
    document.getElementById('pkit-editor').classList.add('hidden');
  });
  var btnAdd = document.getElementById('pkit-add-btn');
  if (btnAdd) btnAdd.addEventListener('click', function(){
    var d = profState.data; if (!d) return;
    var itemId = document.getElementById('pkit-add-item').value;
    var q = Number(document.getElementById('pkit-add-qty').value);
    var it = d.items.filter(function(x){ return x.id === itemId; })[0];
    if (!it || !q || q <= 0){ toast('Escolhe um item e uma quantidade válida.'); return; }
    if (it.categoria === 'equipamento') q = Math.floor(q);
    if (q <= 0){ toast('Quantidade inválida.'); return; }
    var existing = profKitEditor.itens.filter(function(x){ return x.itemId === itemId; })[0];
    if (existing) existing.qty += q;
    else profKitEditor.itens.push({ itemId: itemId, qty: q });
    document.getElementById('pkit-add-qty').value = '1';
    renderProfKitEditorItems_();
  });
  var btnSave = document.getElementById('pkit-save');
  if (btnSave) btnSave.addEventListener('click', function(){
    var err = document.getElementById('pkit-error'); err.textContent = '';
    var nome = document.getElementById('pkit-nome').value.trim();
    var turma = document.getElementById('pkit-turma').value.trim();
    if (nome.length < 2){ err.textContent = 'Indica um nome para o kit.'; return; }
    if (!profKitEditor.itens.length){ err.textContent = 'Adiciona pelo menos um item ao kit.'; return; }
    btnSave.disabled = true;
    gsRunQ('api_profSaveKit', profState.token, { id: profKitEditor.id, nome: nome, turma: turma, itens: profKitEditor.itens }).then(function(res){
      btnSave.disabled = false;
      if (!res.ok){
        if (res.error === 'sessao_invalida'){ profExpired_(); return; }
        err.textContent = res.error === 'nome_curto' ? 'Nome demasiado curto.' : 'Não foi possível guardar o kit.';
        return;
      }
      profKitEditor.open = false;
      document.getElementById('pkit-editor').classList.add('hidden');
      toast('Kit guardado.');
      loadProf_();
    }).catch(function(){ btnSave.disabled = false; err.textContent = 'Erro de ligação.'; });
  });
})();

/* ==========================================================================
   UTILITÁRIOS E FERRAMENTAS PEDAGÓGICAS (CTE)
   ========================================================================== */
function escapeHtml_(s){
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function profBatchProlongar_(itemsList, dias){
  if (!itemsList || !itemsList.length || !profState.token) return;
  if (profState.busy) return;
  profState.busy = true;
  var promises = itemsList.map(function(h){
    return gsRun('api_profProlongar', profState.token, h.id, dias || 7).catch(function(){ return null; });
  });
  Promise.all(promises).then(function(results){
    var okCount = results.filter(function(r){ return r && r.ok; }).length;
    if (okCount === 0){
      toast('Não foi possível prolongar os prazos selecionados.');
    } else if (okCount < itemsList.length){
      toast('Prazos prolongados em ' + (dias || 7) + ' dias (' + okCount + ' de ' + itemsList.length + ' itens).');
    } else {
      toast('Prazos prolongados em ' + (dias || 7) + ' dias (' + okCount + ' itens).');
    }
    loadProf_();
  }).catch(function(){
    toast('Erro ao prolongar prazos.');
  }).then(function(){
    profState.busy = false;
  });
}

/* ==========================================================================
   LEITOR CONTÍNUO DE CÓDIGOS QR EM LOTE
   ========================================================================== */
var MSCAN = {
  active: false,
  stream: null,
  raf: 0,
  cooldown: 0,
  lastCode: '',
  detector: null,
  items: {}
};

function openMultiScan_(){
  var modal = document.getElementById('multi-scan-modal');
  if (!modal) return;
  unlockQrAudio_();
  MSCAN.active = true;
  MSCAN.items = {};
  MSCAN.cooldown = 0;
  MSCAN.lastCode = '';
  renderMultiScanBasket_();
  iosMorphOpen_(modal);
  document.body.classList.add('em-modal-open');
  startMultiScanCamera_();
}

function closeMultiScan_(){
  MSCAN.active = false;
  if (MSCAN.raf) { cancelAnimationFrame(MSCAN.raf); MSCAN.raf = 0; }
  if (MSCAN.stream){
    MSCAN.stream.getTracks().forEach(function(t){ t.stop(); });
    MSCAN.stream = null;
  }
  var v = document.getElementById('mscan-video');
  if (v) v.srcObject = null;
  var modal = document.getElementById('multi-scan-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, null, 240);
}

function startMultiScanCamera_(){
  var v = document.getElementById('mscan-video');
  var st = document.getElementById('mscan-status');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    if (st) st.textContent = 'Câmara não suportada neste dispositivo.';
    return;
  }
  if (st) st.textContent = 'A iniciar câmara para leitura contínua…';
  navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
  }).then(function(stream){
    if (!MSCAN.active){ stream.getTracks().forEach(function(t){ t.stop(); }); return; }
    MSCAN.stream = stream;
    if (v){
      v.srcObject = stream;
      v.play().catch(function(){});
    }
    if (st) st.textContent = 'Aponta a câmara sucessivamente aos códigos QR.';
    MSCAN.raf = requestAnimationFrame(scanMultiLoop_);
  }).catch(function(err){
    if (st) st.textContent = 'Não foi possível aceder à câmara (permissão recusada).';
  });
}

function scanMultiLoop_(){
  if (!MSCAN.active) return;
  var v = document.getElementById('mscan-video');
  var c = document.getElementById('mscan-canvas');
  if (!v || !c || v.readyState < 2){
    MSCAN.raf = requestAnimationFrame(scanMultiLoop_);
    return;
  }
  var checkCode = function(raw){
    if (!raw) return;
    var now = Date.now();
    if (raw === MSCAN.lastCode && (now - MSCAN.cooldown) < 1800) return;
    MSCAN.lastCode = raw;
    MSCAN.cooldown = now;
    handleMultiScanDetected_(raw);
  };

  if (window.BarcodeDetector){
    if (!MSCAN.detector){
      try { MSCAN.detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch(e){}
    }
    if (MSCAN.detector){
      MSCAN.detector.detect(v).then(function(codes){
        if (!MSCAN.active) return;
        if (codes && codes.length && codes[0].rawValue){
          checkCode(codes[0].rawValue);
        }
        MSCAN.raf = requestAnimationFrame(scanMultiLoop_);
      }).catch(function(){
        if (MSCAN.active) MSCAN.raf = requestAnimationFrame(scanMultiLoop_);
      });
      return;
    }
  }

  if (typeof window.jsQR === 'function'){
    var w = Math.min(v.videoWidth || 640, 640);
    var h = Math.round((v.videoHeight || 480) * (w / (v.videoWidth || 640)));
    c.width = w; c.height = h;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    var imgData = ctx.getImageData(0, 0, w, h);
    var res = window.jsQR(imgData.data, w, h, { inversionAttempts: 'dontInvert' });
    if (res && res.data){
      checkCode(res.data);
    }
  }
  MSCAN.raf = requestAnimationFrame(scanMultiLoop_);
}

function handleMultiScanDetected_(raw){
  var holdings = (profState && profState.data && profState.data.holdings) || [];
  var qStr = fold(String(raw || '')).trim();
  if (!qStr) return;

  var st = document.getElementById('mscan-status');
  // Match strictly against teacher's active holdings
  var matchedIt = null;
  for (var i = 0; i < holdings.length; i++){
    var h = holdings[i];
    var hId = fold(h.id || '').trim();
    var hNome = fold(h.nome || '').trim();
    if ((hId && qStr.indexOf(hId) !== -1) || (hNome && (qStr.indexOf(hNome) !== -1 || hNome.indexOf(qStr) !== -1))){
      matchedIt = h; break;
    }
  }

  if (!matchedIt){
    if (st) st.textContent = 'Código QR não corresponde a nenhum material em tua posse.';
    toast('Código QR não corresponde a material em tua posse.');
    return;
  }

  var id = matchedIt.id;
  if (!MSCAN.items[id]){
    MSCAN.items[id] = { id: id, nome: matchedIt.nome, qty: 1, maxQty: matchedIt.qty || 1 };
  } else {
    if (MSCAN.items[id].qty < (matchedIt.qty || 999)){
      MSCAN.items[id].qty += 1;
    }
  }

  playQrSuccessFeedback_();
  var badge = document.getElementById('mscan-flash-badge');
  if (badge){
    badge.classList.remove('hidden');
    void badge.offsetWidth;
    badge.textContent = '✓ ' + matchedIt.nome.slice(0, 20);
    clearTimeout(badge._t);
    badge._t = setTimeout(function(){ badge.classList.add('hidden'); }, 1400);
  }

  if (st) st.textContent = 'Adicionado ao cesto: ' + matchedIt.nome + ' (Qtd: ' + MSCAN.items[id].qty + ')';
  renderMultiScanBasket_();
}

function renderMultiScanBasket_(){
  var listEl = document.getElementById('mscan-basket-list');
  var countBadge = document.getElementById('mscan-count-badge');
  var submitBtn = document.getElementById('mscan-submit-btn');
  if (!listEl) return;
  var keys = Object.keys(MSCAN.items);
  var totalCount = 0;
  keys.forEach(function(k){ totalCount += MSCAN.items[k].qty; });

  if (countBadge) countBadge.textContent = totalCount + (totalCount === 1 ? ' item lido' : ' itens lidos');
  if (submitBtn){
    submitBtn.disabled = totalCount === 0;
    submitBtn.textContent = '↩️ Confirmar devolução (' + totalCount + ')';
  }

  listEl.innerHTML = '';
  if (!keys.length){
    var p = document.createElement('p'); p.className = 'muted'; p.id = 'mscan-basket-empty';
    p.style.cssText = 'margin:8px 0;text-align:center;font-size:13px';
    p.textContent = 'Nenhum item digitalizado ainda. Aponta a câmara a um código QR.';
    listEl.appendChild(p);
    return;
  }

  keys.forEach(function(k){
    var it = MSCAN.items[k];
    var row = document.createElement('div'); row.className = 'mscan-basket-item';
    var nameSpan = document.createElement('span'); nameSpan.className = 'm-name';
    nameSpan.textContent = it.nome;

    var stepper = document.createElement('div'); stepper.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
    var qSpan = document.createElement('b'); qSpan.textContent = String(it.qty);
    var minus = document.createElement('button'); minus.type = 'button'; minus.className = 'icon-btn';
    minus.textContent = '-';
    minus.addEventListener('click', function(){
      if (it.qty > 1) it.qty -= 1;
      else delete MSCAN.items[k];
      renderMultiScanBasket_();
    });
    var plus = document.createElement('button'); plus.type = 'button'; plus.className = 'icon-btn';
    plus.textContent = '+';
    plus.addEventListener('click', function(){
      if (it.qty < (it.maxQty || 99)) it.qty += 1;
      renderMultiScanBasket_();
    });
    var rm = document.createElement('button'); rm.type = 'button'; rm.className = 'icon-btn';
    rm.textContent = '✕';
    rm.addEventListener('click', function(){
      delete MSCAN.items[k];
      renderMultiScanBasket_();
    });

    stepper.appendChild(minus); stepper.appendChild(qSpan); stepper.appendChild(plus); stepper.appendChild(rm);
    row.appendChild(nameSpan); row.appendChild(stepper);
    listEl.appendChild(row);
  });
}

(function initMultiScanUi_(){
  var closeBtn = document.getElementById('mscan-close');
  var cancelBtn = document.getElementById('mscan-cancel-btn');
  var clearBtn = document.getElementById('mscan-clear-btn');
  var submitBtn = document.getElementById('mscan-submit-btn');

  if (closeBtn) closeBtn.addEventListener('click', closeMultiScan_);
  if (cancelBtn) cancelBtn.addEventListener('click', closeMultiScan_);
  if (clearBtn) clearBtn.addEventListener('click', function(){
    MSCAN.items = {};
    renderMultiScanBasket_();
  });
  if (submitBtn) submitBtn.addEventListener('click', function(){
    var keys = Object.keys(MSCAN.items);
    if (!keys.length) return;
    var total = 0, lista = [];
    keys.forEach(function(k){
      total += MSCAN.items[k].qty;
      lista.push({ itemId: k, quantidade: MSCAN.items[k].qty, danificado: false, detalhes: null, pedidoId: novoPedidoId_() });
    });
    if (!profState || !profState.token){
      toast('Sessão expirada. Inicia sessão novamente para devolver material.');
      closeMultiScan_();
      return;
    }
    if (profState.busy) return;
    if (!confirm('Confirmar a devolução de ' + total + ' itens lidos pela câmara?')) return;
    closeMultiScan_();
    profState.busy = true;
    var promises = lista.map(function(item){
      return gsRun('api_profDevolver', profState.token, item.itemId, item.quantidade, false, null, item.pedidoId).catch(function(){ return null; });
    });
    Promise.all(promises).then(function(resList){
      var ok = resList.filter(function(r){ return r && r.ok; }).length;
      if (ok === 0){
        toast('Não foi possível registar a devolução. Tenta novamente.');
      } else if (ok < lista.length){
        toast('Devolução parcial concluída (' + ok + ' de ' + lista.length + ' movimentos registados).');
      } else {
        toast('Devolução contínua concluída (' + ok + ' movimentos registados)!');
      }
      loadProf_();
    }).catch(function(){ toast('Erro na devolução.'); }).then(function(){ profState.busy = false; });
  });
})();

function renderProfMine_(){
  var d = profState.data; if (!d) return;
  var wrap = document.getElementById('prof-mine'); wrap.innerHTML = '';
  var bar = document.getElementById('prof-mine-bar');
  var kitsBar = document.getElementById('prof-mine-kits');
  var cnt = document.getElementById('pcnt-mine');
  cnt.textContent = String(d.holdings.length); cnt.classList.toggle('hidden', !d.holdings.length);

  var mscanBtn = document.getElementById('pm-continuous-scan');
  if (mscanBtn && !mscanBtn._bound){
    mscanBtn._bound = true;
    mscanBtn.addEventListener('click', openMultiScan_);
  }
  if (kitsBar){
    kitsBar.innerHTML = '';
    var heldMap = {}; d.holdings.forEach(function(h){ heldMap[h.id] = h.qty; });
    var activeKits = (d.kits || []).filter(function(k){
      return (k.itens || []).some(function(x){ return (heldMap[x.itemId] || 0) > 0; });
    });
    kitsBar.classList.toggle('hidden', !activeKits.length);
    if (activeKits.length){
      var lblK = document.createElement('span'); lblK.className = 'muted'; lblK.style.marginRight = '8px';
      lblK.textContent = 'Devolver kit completo:';
      kitsBar.appendChild(lblK);
      activeKits.forEach(function(k){
        var kb = document.createElement('button'); kb.type = 'button'; kb.className = 'btn secondary';
        kb.style.cssText = 'margin:4px 6px 4px 0;padding:6px 12px;min-height:34px;font-size:12.5px';
        kb.textContent = '↩️ ' + k.nome + (k.turma ? ' (' + k.turma + ')' : '');
        kb.addEventListener('click', function(){
          if (!confirm('Devolver de uma vez todos os equipamentos do kit "' + k.nome + '"?')) return;
          if (profState.busy) return;
          profState.busy = true;
          gsRun('api_profDevolverKit', profState.token, k.id, novoPedidoId_()).then(function(res){
            profAfterMove_(res, 'Kit "' + k.nome + '" devolvido (' + (res.feitos || 0) + ' linhas).');
          }).catch(function(){ toast('Erro de ligação.'); }).then(function(){ profState.busy = false; });
        });
        kitsBar.appendChild(kb);
      });
    }
  }
  if (!d.holdings.length){
    bar.classList.add('hidden');
    wrap.appendChild(hexiEmptyBlock_('happy', 'Não tens material requisitado', 'Quando requisitares equipamento ou consumíveis, aparecem logo aqui.')); return;
  }
  bar.classList.remove('hidden');
  var states = [], groups = {}, order = [];
  d.holdings.forEach(function(h){ if (!groups[h.armarioNome]){ groups[h.armarioNome] = []; order.push(h.armarioNome); } groups[h.armarioNome].push(h); });

  var allCb = document.getElementById('pm-all'), batchBtn = document.getElementById('pm-batch');
  function updateBar(){
    var n = states.filter(function(s){ return s.cb.checked; }).length;
    batchBtn.disabled = !n; batchBtn.textContent = '↩️ Devolver selecionados (' + n + ')';
    allCb.checked = n > 0 && n === states.length;
  }
  allCb.checked = false;
  allCb.onchange = function(){ states.forEach(function(s){ s.cb.checked = allCb.checked; }); updateBar(); };
  batchBtn.onclick = function(){
    var sel = states.filter(function(s){ return s.cb.checked; }), lista = [];
    if (!sel.length) return;
    for (var i = 0; i < sel.length; i++){
      var s = sel[i], q = Math.floor(Number(s.qIn.value));
      if (!q || q <= 0 || q > s.h.qty){ toast('Confirma a quantidade de "' + s.h.nome + '".'); return; }
      var dano = s.dmgCheck.checked, det = null;
      if (dano){ det = s.form.readDetails(); if (!det) return; }
      lista.push({ itemId: s.h.id, quantidade: q, danificado: dano, detalhes: det, pedidoId: novoPedidoId_() });
    }
    if (!confirm('Devolver ' + lista.length + ' item(ns)?' + (lista.some(function(x){ return x.danificado; }) ? '\nOs assinalados como danificados avisam o responsável.' : ''))) return;
    if (profState.busy) return;
    profState.busy = true;
    gsRun('api_profDevolverVarios', profState.token, lista).then(function(res){
      if (!res.ok){ if (res.error === 'sessao_invalida') profExpired_(); else toast('Não foi possível devolver.'); return; }
      var falhas = res.results.filter(function(r){ return !r.ok; }).length;
      toast(res.feitos + ' devolvido(s)' + (falhas ? ' · ' + falhas + ' falharam (confirma a lista).' : '.'));
      if (res.feitos) playConfirmSound();
      loadProf_();
    }).catch(function(){ toast('Erro de ligação. Confirma a lista antes de repetir.'); })
      .then(function(){ profState.busy = false; });
  };

  var colegas = d.colegas || [];

  order.forEach(function(name){
    var groupStates = [];
    var gh = document.createElement('label');
    gh.style.cssText = 'display:flex;align-items:center;gap:8px;margin:16px 0 4px;font-weight:600;text-transform:none;font-size:14px';
    var gcb = document.createElement('input'); gcb.type = 'checkbox'; gcb.style.width = 'auto';
    gh.appendChild(gcb); gh.appendChild(document.createTextNode('📍 ' + name + ' — selecionar todas'));
    wrap.appendChild(gh);
    groups[name].forEach(function(h, idx){
      var st = { h: h };
      var row = document.createElement('div'); row.className = 'hold-card';
      row.style.flexDirection = 'column'; row.style.alignItems = 'stretch';
      var top = document.createElement('label'); top.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin:0;text-transform:none;font-size:14px;font-weight:400;color:var(--ink)';
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.style.cssText = 'width:auto;margin-top:4px'; cb.addEventListener('change', updateBar);
      st.cb = cb; top.appendChild(cb);
      var box = document.createElement('div');
      var b = document.createElement('b'); b.textContent = h.nome;
      box.appendChild(b); box.appendChild(document.createTextNode(' — ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade)));
      if (h.prazo){
        var pz = document.createElement('div'); pz.className = 'muted';
        pz.textContent = (h.atraso ? '⏰ Em atraso — devia ter sido devolvido até ' : 'Devolver até ') + fmtPrazo_(h.prazo);
        if (h.atraso){ pz.style.color = 'var(--danger)'; pz.style.fontWeight = '600'; }
        box.appendChild(pz);
      }
      top.appendChild(box); row.appendChild(top);

      var qr = document.createElement('div'); qr.className = 'qty-row';
      var qIn = document.createElement('input'); qIn.type = 'number'; qIn.min = '1'; qIn.step = '1'; qIn.max = String(Math.floor(h.qty)); qIn.value = String(Math.floor(h.qty));
      qIn.setAttribute('aria-label', 'Quantidade a devolver ou transferir'); st.qIn = qIn;
      var btn = document.createElement('button'); btn.className = 'btn amber'; btn.type = 'button'; btn.textContent = '↩️ Devolver';
      var ext = document.createElement('button'); ext.className = 'btn secondary'; ext.type = 'button'; ext.textContent = '⏱ Prolongar';
      var trf = document.createElement('button'); trf.className = 'btn secondary'; trf.type = 'button'; trf.textContent = '🤝 Passar a colega';
      if (!colegas.length){ trf.disabled = true; trf.title = 'Não há outros professores ativos registados'; }
      qr.appendChild(qIn); qr.appendChild(btn); qr.appendChild(ext); qr.appendChild(trf); row.appendChild(qr);

      var extForm = document.createElement('div'); extForm.className = 'loan-form hidden';
      extForm.innerHTML = '<label>Acrescentar quantos dias? (1 a 365)</label><input type="number" class="ext-dias" min="1" max="365" step="1" value="1"><button class="btn block ext-ok" type="button">Confirmar prolongamento</button>';
      ext.addEventListener('click', function(){ extForm.classList.toggle('hidden'); if (trfForm) trfForm.classList.add('hidden'); });
      extForm.querySelector('.ext-ok').addEventListener('click', function(){
        var dias = Math.floor(Number(extForm.querySelector('.ext-dias').value));
        if (!dias || dias < 1 || dias > 365){ toast('Indica entre 1 e 365 dias.'); return; }
        gsRun('api_profProlongar', profState.token, h.id, dias).then(function(res){
          profAfterMove_(res, 'Prazo prolongado até ' + fmtPrazo_(res.prazo) + '.');
        }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); });
      });
      row.appendChild(extForm);

      var trfForm = document.createElement('div'); trfForm.className = 'loan-form hidden';
      var colOpts = colegas.map(function(c){ return '<option value="' + escapeHtml_(c.id) + '">' + escapeHtml_(c.nome) + '</option>'; }).join('');
      trfForm.innerHTML = '<label>Passar a que professor(a)?</label><select class="trf-col">' + colOpts + '</select><p class="muted" style="margin:6px 0;font-size:12px">Passa a responsabilidade e o prazo atual para o colega (sem precisar de devolver à valência).</p><button class="btn block trf-ok" type="button">Confirmar passagem de turno</button>';
      trf.addEventListener('click', function(){ trfForm.classList.toggle('hidden'); extForm.classList.add('hidden'); });
      trfForm.querySelector('.trf-ok').addEventListener('click', function(){
        var q = Math.floor(Number(qIn.value));
        var cid = trfForm.querySelector('.trf-col').value;
        if (!cid){ toast('Escolhe um(a) colega.'); return; }
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        if (q > h.qty){ toast('Só tens ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + ' em teu nome.'); return; }
        var colNome = trfForm.querySelector('.trf-col').selectedOptions[0] ? trfForm.querySelector('.trf-col').selectedOptions[0].textContent : 'o colega';
        if (!confirm('Passar ' + fmtQty(q) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '" para ' + colNome + '?')) return;
        if (profState.busy) return;
        profState.busy = true;
        gsRun('api_profTransferir', profState.token, cid, h.id, q, novoPedidoId_()).then(function(res){
          profAfterMove_(res, 'Transferiste ' + fmtQty(q) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '" para ' + (res.destNome || colNome) + '.');
        }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
          .then(function(){ profState.busy = false; });
      });
      row.appendChild(trfForm);

      var dmgLabel = document.createElement('label'); dmgLabel.className = 'dmg-toggle';
      var dmgCheck = document.createElement('input'); dmgCheck.type = 'checkbox'; dmgLabel.appendChild(dmgCheck);
      var dmgText = document.createElement('span'); dmgText.textContent = '⚠️ Este equipamento está danificado / partido'; dmgLabel.appendChild(dmgText);
      row.appendChild(dmgLabel);
      var form = makeDamageForm_('p' + name.length + '-' + idx + '-' + h.id.slice(0, 4)); row.appendChild(form);
      dmgCheck.addEventListener('change', function(){ form.classList.toggle('hidden', !dmgCheck.checked); });
      st.dmgCheck = dmgCheck; st.form = form;

      btn.addEventListener('click', function(){
        var q = Math.floor(Number(qIn.value));
        if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
        if (q > h.qty){ toast('Só tens ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + ' em teu nome.'); return; }
        var dano = dmgCheck.checked, det = null;
        if (dano){ det = form.readDetails(); if (!det) return; }
        if (profState.busy) return;
        profState.busy = true;
        gsRun('api_profDevolver', profState.token, h.id, q, dano, det, novoPedidoId_()).then(function(res){
          profAfterMove_(res, 'Devolveste ' + fmtQty(q) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '"' + (dano ? ' (assinalado como danificado — o responsável vai ser avisado).' : '.'));
        }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
          .then(function(){ profState.busy = false; });
      });
      states.push(st); groupStates.push(st);
      wrap.appendChild(row);
    });
    gcb.addEventListener('change', function(){ groupStates.forEach(function(s){ s.cb.checked = gcb.checked; }); updateBar(); });
  });
  updateBar();
}

function renderProfDmg_(){
  var d = profState.data; if (!d) return;
  var tbody = document.querySelector('#pdmg-table tbody'); tbody.innerHTML = '';
  if (!d.danificados.length){
    tbody.appendChild(hexiEmptyRow_(6, 'happy', 'Sem equipamentos danificados assinalados', 'Tudo em bom estado nos registos feitos por ti.')); return;
  }
  d.danificados.forEach(function(x){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(x.timestamp);
    tr.children[1].textContent = x.itemNome + ' — ' + x.armarioNome;
    tr.children[2].textContent = fmtQty(x.quantidade) + ' ' + unitLabel(x.unidade);
    tr.children[3].textContent = DMG_LABELS[x.estadoReparacao] || x.estadoReparacao;
    tr.children[4].textContent = x.nota || '—'; tr.children[4].style.cssText = 'max-width:260px;white-space:normal';
    tableActionsCell_(tr, 5).appendChild(rowModalBtn_({
      kicker: 'Equipamento danificado',
      title: x.itemNome,
      subtitle: x.armarioNome + ' · ' + (DMG_LABELS[x.estadoReparacao] || x.estadoReparacao),
      details: [
        { label: 'Devolvido em', value: fmtDateTime(x.timestamp) },
        { label: 'Estado da reparação', value: DMG_LABELS[x.estadoReparacao] || x.estadoReparacao },
        { label: 'Valência', value: x.armarioNome },
        { label: 'Item', value: x.itemNome },
        { label: 'Quantidade', value: fmtQty(x.quantidade) + ' ' + unitLabel(x.unidade) },
        { label: 'Nota do responsável', value: x.nota || '—', wide: true }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}

/* ---- início do professor ---- */
function renderProfHome_(){
  var d = profState.data; if (!d) return;
  var now = Date.now(), today = new Date().toDateString();
  var late = d.holdings.filter(function(h){ return h.atraso; });
  var todayList = d.holdings.filter(function(h){ return !h.atraso && h.prazo && new Date(h.prazo).toDateString() === today; });
  var res = d.reservas.filter(function(r){ return r.estado === 'ativa' && new Date(r.fim).getTime() > now; }).sort(function(a, b){ return String(a.inicio).localeCompare(String(b.inicio)); });
  document.getElementById('phome-late').textContent = late.length;
  document.getElementById('phome-today').textContent = todayList.length;
  document.getElementById('phome-res').textContent = res.length;
  document.getElementById('phome-mine').textContent = d.holdings.length;
  document.getElementById('phome-late').parentNode.classList.toggle('warn', late.length > 0);

  var expBox = document.getElementById('phome-room-alerts');
  var expSalas = d.aberturasExpiradas || [];
  if (typeof renderProfHexi_ === 'function') renderProfHexi_(d, late, todayList, res, expSalas);
  if (typeof hexiMaybeIntro_ === 'function') hexiMaybeIntro_('prof', (d.user && d.user.nome) || (profState && profState.loginNome) || '');
  if (expBox){
    if (!expSalas.length){
      expBox.className = 'hidden';
      expBox.innerHTML = '';
    } else {
      expBox.className = 'card acc-rust';
      expBox.innerHTML = '';
      var h = document.createElement('h2');
      h.textContent = '⚠️ Abertura de sala expirada com PCs em sessão';
      expBox.appendChild(h);
      var sub = document.createElement('p');
      sub.className = 'muted';
      sub.textContent = 'Uma abertura de sala que iniciaste atingiu a hora prevista de fecho enquanto ainda havia alunos ligados.';
      expBox.appendChild(sub);
      var baseSalaUrl = String(d.appUrl || (location.origin + location.pathname));
      expSalas.forEach(function(x){
        var item = document.createElement('div'); item.className = 'room-exp-item';
        var info = document.createElement('div');
        var b = document.createElement('b');
        b.textContent = (x.salaNome || 'Sala') + (x.expiradaAtiva ? ' — Ainda aberta após as ' + fmtHora_(x.fimPrevisto) : ' — Fechou automaticamente às ' + fmtHora_(x.fimEfetivo || x.fimPrevisto));
        var sm = document.createElement('small');
        sm.textContent = (x.motivo ? x.motivo + ' · ' : '') + x.pcsCount + ' PC(s) afetado(s): ' + ((x.pcsNomes && x.pcsNomes.length) ? x.pcsNomes.join(', ') : '—');
        info.appendChild(b); info.appendChild(sm);
        item.appendChild(info);
        if (x.expiradaAtiva && x.salaId){
          var lnk = document.createElement('a');
          lnk.className = 'btn danger';
          lnk.style.margin = '0';
          lnk.href = baseSalaUrl + '?sala=' + encodeURIComponent(x.salaId) + '&mesa=1';
          lnk.textContent = 'Abrir ecrã da sala';
          item.appendChild(lnk);
        }
        expBox.appendChild(item);
      });
    }
  }

  var wrap = document.getElementById('phome-list'); wrap.innerHTML = '';
  function section(title, lines){
    if (!lines.length) return;
    var h = document.createElement('h3'); h.textContent = title; wrap.appendChild(h);
    lines.slice(0, 6).forEach(function(l){
      var r = document.createElement('div'); r.className = 'home-row';
      var a = document.createElement('span'); a.textContent = l[0];
      var b = document.createElement('em'); b.textContent = l[1];
      r.appendChild(a); r.appendChild(b); wrap.appendChild(r);
    });
  }
  var recente = function(iso){ var t = new Date(iso).getTime(); return iso && !isNaN(t) && now - t < 14 * 86400000; };
  section('Salas que abriram e expiraram com PCs', expSalas.map(function(x){
    return [(x.salaNome || 'Sala') + ' · ' + x.pcsCount + ' PC(s)', x.expiradaAtiva ? 'expirada às ' + fmtHora_(x.fimPrevisto) : 'fecho automático'];
  }));
  section('Material em atraso', late.map(function(h){ return [h.nome + ' — ' + h.armarioNome, 'desde ' + fmtPrazo_(h.prazo)]; }));
  section('Termina hoje', todayList.map(function(h){ return [h.nome + ' — ' + h.armarioNome, fmtPrazo_(h.prazo)]; }));
  section('Reservas', res.map(function(r){ return [fmtQty(r.quantidade) + ' un de ' + r.itemNome, fmtDateTime(r.inicio)]; }));
  section('Equipamento danificado: novidades', d.danificados.filter(function(x){ return x.estadoReparacao !== 'por_avaliar' && recente(x.atualizadoEm); })
    .map(function(x){ return [x.itemNome, DMG_LABELS[x.estadoReparacao] || x.estadoReparacao]; }));
  section('O teu feedback: novidades', d.feedback.filter(function(f){ return f.estado !== 'novo' && recente(f.atualizadoEm); })
    .map(function(f){ return [(FB_TIPOS[f.tipo] || f.tipo) + (f.itemNome ? ' — ' + f.itemNome : ''), FB_ESTADOS[f.estado] || f.estado]; }));
  if (!wrap.children.length){
    wrap.appendChild(typeof hexiEmptyBlock_ === 'function'
      ? hexiEmptyBlock_('happy', 'Tudo tranquilo por aqui!', 'Sem atrasos, alertas ou novidades pendentes. Bom trabalho!')
      : Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Tudo em ordem. Nada precisa de atenção.' }));
  }
}
document.querySelectorAll('#prof-root .home-tile').forEach(function(t){ t.addEventListener('click', function(){ profGoTab_(t.dataset.pgo, t.dataset.psub || ''); }); });

/* ---- reservas do professor + conflitos e calendário visual ---- */
var profCalState = { mode: 'month', anchor: new Date(), selectedDay: '' };

function profResCapacityInfo_(it, iniMs, fimMs){
  var cap = (it.capacidade != null) ? Number(it.capacidade) : Number(it.saldo || 0);
  var fora = 0;
  (it.emprestimos || []).forEach(function(e){
    var pt = e.prazo ? new Date(e.prazo).getTime() : 0;
    if (pt && pt > iniMs) fora += Number(e.qty) || 0;
  });
  var reservado = 0, overlaps = [];
  (it.reservas || []).forEach(function(r){
    var ri = new Date(r.inicio).getTime(), rf = new Date(r.fim).getTime();
    if (ri < fimMs && rf > iniMs){
      reservado += Number(r.qty) || 0;
      overlaps.push(r);
    }
  });
  var livres = Math.max(0, cap - fora - reservado);
  return { cap: cap, fora: fora, reservado: reservado, livres: livres, overlaps: overlaps };
}

function updateProfResConflict_(){
  var d = profState.data;
  var box = document.getElementById('pres-conflict-box');
  if (!box) return;
  if (!d){ box.classList.add('hidden'); return; }
  var itemId = document.getElementById('pres-item').value;
  var qty = Math.floor(Number(document.getElementById('pres-qty').value)) || 1;
  var ini = document.getElementById('pres-ini').value, fim = document.getElementById('pres-fim').value;
  var it = d.items.filter(function(x){ return x.id === itemId; })[0];
  if (!it || !ini || !fim){
    if (it && (it.reservas || []).length){
      box.className = 'res-conflict is-ok';
      box.innerHTML = 'Este equipamento tem <b>' + esc(it.reservas.length) + '</b> reserva(s) ativa(s) futura(s). Escolhe início e fim para verificar conflitos.' +
        '<small>' + esc(it.reservas.slice(0, 3).map(function(r){ return (r.meu ? 'Tua reserva' : 'Reservado') + ': ' + fmtQty(r.qty) + ' un · ' + fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim); }).join(' · ')) + '</small>';
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
    return;
  }
  var di = new Date(ini), df = new Date(fim);
  if (isNaN(di.getTime()) || isNaN(df.getTime()) || df <= di){ box.classList.add('hidden'); return; }
  var info = profResCapacityInfo_(it, di.getTime(), df.getTime());
  box.classList.remove('hidden');
  var det = [];
  if (info.reservado > 0) det.push(fmtQty(info.reservado) + ' un em reserva(s) nesse período');
  if (info.fora > 0) det.push(fmtQty(info.fora) + ' un emprestada(s) até depois do início');
  var ovTxt = info.overlaps.slice(0, 3).map(function(r){ return (r.meu ? 'Tua reserva' : 'Colega') + ': ' + fmtQty(r.qty) + ' un (' + fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim) + ')'; }).join(' · ');
  var smallHtml = (det.length || ovTxt) ? '<small>' + esc([det.join(' · '), ovTxt].filter(Boolean).join(' — ')) + '</small>' : '';

  if (qty > info.livres){
    box.className = 'res-conflict is-danger';
    box.innerHTML = '⚠️ Conflito de disponibilidade: só ficam livres <b>' + esc(fmtQty(info.livres)) + '</b> de ' + esc(fmtQty(info.cap)) + ' ' + esc(unitLabel(it.unidade)) + ' (pediste ' + esc(fmtQty(qty)) + ').' + smallHtml;
  } else if (info.reservado > 0 || info.fora > 0){
    box.className = 'res-conflict is-warn';
    box.innerHTML = '⚡ Atenção: há sobreposição parcial, mas ainda ficam livres <b>' + esc(fmtQty(info.livres)) + '</b> de ' + esc(fmtQty(info.cap)) + ' ' + esc(unitLabel(it.unidade)) + '.' + smallHtml;
  } else {
    box.className = 'res-conflict is-ok';
    box.innerHTML = '✓ Sem conflitos neste horário: <b>' + esc(fmtQty(info.livres)) + '</b> de ' + esc(fmtQty(info.cap)) + ' ' + esc(unitLabel(it.unidade)) + ' disponíveis.';
  }
}

function pad2_(n){ return n < 10 ? '0' + n : String(n); }
function ymdOfDate_(dt){ return dt.getFullYear() + '-' + pad2_(dt.getMonth() + 1) + '-' + pad2_(dt.getDate()); }

function renderProfResCalendar_(){
  var d = profState.data;
  var grid = document.getElementById('pres-cal-grid');
  var titleEl = document.getElementById('pres-cal-title');
  var detEl = document.getElementById('pres-cal-detail');
  if (!d || !grid || !titleEl) return;

  var calSel = document.getElementById('pres-cal-item');
  var eqItems = d.items.filter(function(i){ return i.categoria === 'equipamento'; })
    .sort(function(a, b){ return fold(a.nome).localeCompare(fold(b.nome)); });
  var prevCal = calSel.value;
  calSel.innerHTML = '<option value="">Todos os equipamentos</option>';
  eqItems.forEach(function(i){
    var o = document.createElement('option');
    o.value = i.id; o.textContent = i.nome + ' — ' + i.armarioNome;
    calSel.appendChild(o);
  });
  if (prevCal && eqItems.some(function(i){ return i.id === prevCal; })) calSel.value = prevCal;

  var focusItemId = calSel.value;
  var focusItem = focusItemId ? eqItems.filter(function(x){ return x.id === focusItemId; })[0] : null;
  var anchor = new Date(profCalState.anchor.getFullYear(), profCalState.anchor.getMonth(), profCalState.anchor.getDate());
  var todayYmd = ymdOfDate_(new Date());

  // Agrega todas as reservas ativas visíveis ao professor
  var allRes = [];
  eqItems.forEach(function(it){
    if (focusItemId && it.id !== focusItemId) return;
    (it.reservas || []).forEach(function(r){
      allRes.push({
        item: it,
        inicio: r.inicio,
        fim: r.fim,
        iniMs: new Date(r.inicio).getTime(),
        fimMs: new Date(r.fim).getTime(),
        qty: r.qty,
        meu: r.meu
      });
    });
  });

  var days = [], labelMes = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
  if (profCalState.mode === 'week'){
    var dow = (anchor.getDay() + 6) % 7; // 0 = Seg
    var mon = new Date(anchor); mon.setDate(anchor.getDate() - dow);
    var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    titleEl.textContent = mon.getDate() + ' ' + labelMes[mon.getMonth()].slice(0, 3) + ' – ' + sun.getDate() + ' ' + labelMes[sun.getMonth()].slice(0, 3) + ' ' + sun.getFullYear();
    for (var i = 0; i < 7; i++){
      var curW = new Date(mon); curW.setDate(mon.getDate() + i);
      days.push({ date: curW, out: false });
    }
  } else {
    var y = anchor.getFullYear(), m = anchor.getMonth();
    titleEl.textContent = labelMes[m] + ' ' + y;
    var first = new Date(y, m, 1);
    var startOff = (first.getDay() + 6) % 7;
    var lastDay = new Date(y, m + 1, 0).getDate();
    var totalCells = Math.ceil((startOff + lastDay) / 7) * 7;
    for (var c = 0; c < totalCells; c++){
      var curM = new Date(y, m, 1 - startOff + c);
      days.push({ date: curM, out: curM.getMonth() !== m });
    }
  }

  grid.innerHTML = '';
  ['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'].forEach(function(n){
    var h = document.createElement('div'); h.className = 'cal-dow'; h.textContent = n; grid.appendChild(h);
  });

  days.forEach(function(entry){
    var dt = entry.date, ymd = ymdOfDate_(dt);
    var dayStart = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 0, 0, 0).getTime();
    var dayEnd = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 23, 59, 59).getTime();
    var evs = allRes.filter(function(r){ return r.iniMs <= dayEnd && r.fimMs >= dayStart; });

    var cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cal-cell' + (entry.out ? ' is-out' : '') + (ymd === todayYmd ? ' is-today' : '') + (ymd === profCalState.selectedDay ? ' is-selected' : '');

    var dayFull = false, dayTight = false;
    if (focusItem && evs.length){
      var capInfo = profResCapacityInfo_(focusItem, dayStart + 8 * 3600000, dayStart + 18 * 3600000);
      if (capInfo.livres <= 0) dayFull = true;
      else if (capInfo.livres < capInfo.cap) dayTight = true;
    } else if (evs.length){
      evs.forEach(function(ev){
        var ci = profResCapacityInfo_(ev.item, dayStart + 8 * 3600000, dayStart + 18 * 3600000);
        if (ci.livres <= 0) dayFull = true;
        else if (ci.livres < ci.cap) dayTight = true;
      });
    }
    if (dayFull) cell.classList.add('is-danger');
    else if (dayTight) cell.classList.add('is-warn');

    var top = document.createElement('div'); top.className = 'cal-cell-top';
    var num = document.createElement('span'); num.textContent = String(dt.getDate());
    top.appendChild(num);
    if (evs.length){
      var cntBadge = document.createElement('span'); cntBadge.className = 'cal-more';
      cntBadge.textContent = evs.length + '×';
      top.appendChild(cntBadge);
    }
    cell.appendChild(top);

    evs.slice(0, profCalState.mode === 'week' ? 6 : 2).forEach(function(ev){
      var tag = document.createElement('span');
      var ciItem = profResCapacityInfo_(ev.item, ev.iniMs, ev.fimMs);
      tag.className = 'cal-ev' + (ev.meu ? ' is-mine' : (ciItem.livres <= 0 ? ' is-full' : ''));
      tag.textContent = (focusItem ? (fmtQty(ev.qty) + ' un · ' + fmtHora_(ev.inicio)) : ev.item.nome);
      cell.appendChild(tag);
    });
    if (evs.length > (profCalState.mode === 'week' ? 6 : 2)){
      var more = document.createElement('span'); more.className = 'cal-more';
      more.textContent = '+' + (evs.length - (profCalState.mode === 'week' ? 6 : 2)) + ' mais';
      cell.appendChild(more);
    }

    cell.addEventListener('click', function(){
      profCalState.selectedDay = ymd;
      renderProfResCalendar_();
    });
    grid.appendChild(cell);
  });

  if (!profCalState.selectedDay){ detEl.classList.add('hidden'); return; }
  var selParts = profCalState.selectedDay.split('-');
  var selDt = new Date(Number(selParts[0]), Number(selParts[1]) - 1, Number(selParts[2]));
  var sStart = selDt.getTime(), sEnd = sStart + 86399000;
  var dayEvs = allRes.filter(function(r){ return r.iniMs <= sEnd && r.fimMs >= sStart; });

  detEl.classList.remove('hidden');
  detEl.innerHTML = '';
  var head = document.createElement('div'); head.className = 'res-cal-detail-head';
  var ttl = document.createElement('strong');
  ttl.textContent = 'Dia ' + selParts[2] + '/' + selParts[1] + '/' + selParts[0] + (focusItem ? ' · ' + focusItem.nome : '');
  var useBtn = document.createElement('button'); useBtn.type = 'button'; useBtn.className = 'btn'; useBtn.style.margin = '0';
  useBtn.textContent = '📅 Reservar para este dia';
  useBtn.addEventListener('click', function(){
    if (focusItem) document.getElementById('pres-item').value = focusItem.id;
    document.getElementById('pres-ini').value = profCalState.selectedDay + 'T08:30';
    document.getElementById('pres-fim').value = profCalState.selectedDay + 'T17:30';
    updateProfResConflict_();
    showSub_('prof', document.getElementById('ptab-res'), 'reservar');
  });
  head.appendChild(ttl); head.appendChild(useBtn); detEl.appendChild(head);

  if (focusItem){
    var infoDay = profResCapacityInfo_(focusItem, sStart + 8 * 3600000, sStart + 18 * 3600000);
    var pCap = document.createElement('p'); pCap.className = 'muted'; pCap.style.margin = '0 0 8px';
    pCap.textContent = 'Capacidade estimada no horário escolar (08:30–17:30): ' + fmtQty(infoDay.livres) + ' de ' + fmtQty(infoDay.cap) + ' ' + unitLabel(focusItem.unidade) + ' livres.';
    detEl.appendChild(pCap);
  }
  if (!dayEvs.length){
    var okP = document.createElement('p'); okP.className = 'muted'; okP.style.margin = '0';
    okP.textContent = 'Sem reservas ativas neste dia.';
    detEl.appendChild(okP);
    return;
  }
  var listBox = document.createElement('div'); listBox.className = 'res-cal-detail-list';
  dayEvs.forEach(function(ev){
    var row = document.createElement('div'); row.className = 'res-cal-detail-item';
    var left = document.createElement('span');
    left.textContent = ev.item.nome + ' (' + ev.item.armarioNome + ') — ' + fmtQty(ev.qty) + ' un · ' + fmtDateTime(ev.inicio) + ' → ' + fmtDateTime(ev.fim);
    var badge = document.createElement('span'); badge.className = 'badge ' + (ev.meu ? 'cat' : 'low');
    badge.textContent = ev.meu ? 'A tua reserva' : 'Reservado por colega';
    row.appendChild(left); row.appendChild(badge);
    listBox.appendChild(row);
  });
  detEl.appendChild(listBox);
}

(function bindProfCalendarEvents_(){
  ['pres-item', 'pres-qty', 'pres-ini', 'pres-fim'].forEach(function(id){
    var el = document.getElementById(id);
    if (el){
      el.addEventListener('change', updateProfResConflict_);
      el.addEventListener('input', updateProfResConflict_);
    }
  });
  var openCalBtn = document.getElementById('pres-open-cal');
  if (openCalBtn) openCalBtn.addEventListener('click', function(){
    var calSel = document.getElementById('pres-cal-item'), itemSel = document.getElementById('pres-item');
    if (calSel && itemSel && itemSel.value) calSel.value = itemSel.value;
    renderProfResCalendar_();
    showSub_('prof', document.getElementById('ptab-res'), 'calendario');
  });
  var calItem = document.getElementById('pres-cal-item');
  if (calItem) calItem.addEventListener('change', renderProfResCalendar_);
  document.querySelectorAll('#ptab-res [data-calmode]').forEach(function(b){
    b.addEventListener('click', function(){
      profCalState.mode = b.getAttribute('data-calmode') === 'week' ? 'week' : 'month';
      document.querySelectorAll('#ptab-res [data-calmode]').forEach(function(x){
        var on = x === b;
        x.classList.toggle('active', on);
        x.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderProfResCalendar_();
    });
  });
  var prev = document.getElementById('pres-cal-prev'), next = document.getElementById('pres-cal-next'), today = document.getElementById('pres-cal-today');
  if (prev) prev.addEventListener('click', function(){
    var a = profCalState.anchor;
    if (profCalState.mode === 'week') a.setDate(a.getDate() - 7);
    else a.setMonth(a.getMonth() - 1);
    renderProfResCalendar_();
  });
  if (next) next.addEventListener('click', function(){
    var a = profCalState.anchor;
    if (profCalState.mode === 'week') a.setDate(a.getDate() + 7);
    else a.setMonth(a.getMonth() + 1);
    renderProfResCalendar_();
  });
  if (today) today.addEventListener('click', function(){
    profCalState.anchor = new Date();
    profCalState.selectedDay = ymdOfDate_(new Date());
    renderProfResCalendar_();
  });
})();

function renderProfRes_(){
  var d = profState.data; if (!d) return;
  var sel = document.getElementById('pres-item'), prev = sel.value;
  sel.innerHTML = '';
  d.items.filter(function(i){ return i.categoria === 'equipamento'; }).sort(function(a, b){ return fold(a.nome).localeCompare(fold(b.nome)); }).forEach(function(i){
    var o = document.createElement('option'); o.value = i.id; o.textContent = i.nome + ' — ' + i.armarioNome; sel.appendChild(o);
  });
  if (prev && d.items.some(function(i){ return i.id === prev; })) sel.value = prev;
  updateProfResConflict_();
  renderProfResCalendar_();

  var tbody = document.querySelector('#pres-table tbody'); tbody.innerHTML = '';
  if (!d.reservas.length){
    tbody.appendChild(hexiEmptyRow_(5, 'empty', 'Ainda não tens reservas', 'Escolhe o equipamento e o horário acima para reservar para uma aula.')); return;
  }
  d.reservas.forEach(function(r){
    var ef = (r.estado === 'ativa' && new Date(r.fim).getTime() < Date.now()) ? 'terminada' : r.estado;
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.itemNome + ' — ' + r.armarioNome;
    tr.children[1].textContent = fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade);
    tr.children[2].textContent = fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim);
    tr.children[3].textContent = ef.charAt(0).toUpperCase() + ef.slice(1);
    function cancelar_(){
      if (!confirm('Cancelar a reserva de "' + r.itemNome + '"?')) return;
      closeRowModal_();
      gsRun('api_profCancelarReserva', profState.token, r.id).then(function(res){
        if (!res.ok){ if (res.error === 'sessao_invalida') profExpired_(); else toast('Não foi possível cancelar.'); return; }
        toast('Reserva cancelada.'); loadProf_();
      }).catch(function(){ toast('Erro de ligação.'); });
    }
    var ac = tableActionsCell_(tr, 4);
    ac.appendChild(rowModalBtn_({
      kicker: 'As minhas reservas',
      title: r.itemNome,
      subtitle: r.armarioNome + ' · ' + ef.charAt(0).toUpperCase() + ef.slice(1),
      details: [
        { label: 'Equipamento', value: r.itemNome, wide: true },
        { label: 'Valência', value: r.armarioNome, wide: true },
        { label: 'Quantidade', value: fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade) },
        { label: 'Estado', value: ef.charAt(0).toUpperCase() + ef.slice(1) },
        { label: 'Início', value: fmtDateTime(r.inicio) },
        { label: 'Fim', value: fmtDateTime(r.fim) },
        { label: 'Motivo', value: r.motivo || '—', wide: true }
      ],
      actions: ef === 'ativa' ? [{ label: '✕ Cancelar reserva', className: 'btn danger', onClick: cancelar_ }] : []
    }, false));
    if (ef === 'ativa') ac.appendChild(actBtn_('✕', 'Cancelar reserva', 'danger', cancelar_));
    tbody.appendChild(tr);
  });
}
document.getElementById('pres-send').addEventListener('click', function(){
  var btn = this, err = document.getElementById('pres-error'); err.textContent = '';
  var item = document.getElementById('pres-item').value, qty = Math.floor(Number(document.getElementById('pres-qty').value));
  var ini = document.getElementById('pres-ini').value, fim = document.getElementById('pres-fim').value;
  if (!item){ err.textContent = 'Escolhe o equipamento.'; return; }
  if (!qty || qty <= 0){ err.textContent = 'Indica uma quantidade válida.'; return; }
  if (!ini || !fim){ err.textContent = 'Indica o início e o fim da reserva.'; return; }
  var di = new Date(ini), df = new Date(fim);
  if (isNaN(di.getTime()) || isNaN(df.getTime()) || df <= di){ err.textContent = 'O fim tem de ser depois do início.'; return; }
  btn.disabled = true;
  gsRun('api_profReservar', profState.token, item, qty, di.toISOString(), df.toISOString(), document.getElementById('pres-motivo').value.trim()).then(function(res){
    btn.disabled = false;
    if (!res.ok){
      if (res.error === 'sessao_invalida'){ profExpired_(); return; }
      var m = { sem_disponibilidade: 'Não há unidades suficientes nesse período (livres: ' + (res.livres || 0) + ').', inicio_passado: 'O início já passou.',
                datas_invalidas: 'Datas inválidas (a reserva pode ir até 1 ano).', quantidade_invalida: 'Indica uma quantidade válida.', so_equipamento: 'Só se reserva equipamento.' };
      err.textContent = m[res.error] || 'Não foi possível reservar. Tenta outra vez.'; return;
    }
    document.getElementById('pres-motivo').value = '';
    toast('Reserva registada.'); loadProf_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação. Confirma em "As minhas reservas" antes de repetir.'; });
});

/* ---- histórico pessoal (movimentos + aberturas de sala) ---- */
var profHist = [];
var profHistAberturas = [];
var profHistAberturasOk = false; // false = backend antigo, sem a lista de aberturas
var profHistView = 'mov';        // 'mov' | 'aberturas'

function loadProfHist_(){
  gsRunQ('api_profHistory', profState.token).then(function(res){
    if (!res.ok){ profExpired_(); return; }
    profHist = res.movimentos || [];
    profHistAberturas = res.aberturas || [];
    profHistAberturasOk = Object.prototype.toString.call(res.aberturas) === '[object Array]';
    renderProfHist_();
  }).catch(function(){ toast('Erro de ligação.'); });
}
function profHistFiltered_(){
  var q = fold(document.getElementById('phist-search').value).trim();
  var from = document.getElementById('phist-from').value, to = document.getElementById('phist-to').value, tipo = document.getElementById('phist-tipo').value;
  return profHist.filter(function(m){
    if (tipo && m.tipo !== tipo) return false;
    if (from && (m.timestamp || '') < from) return false;
    if (to && (m.timestamp || '') > to + 'T23:59:59') return false;
    if (q && fold(m.itemNome + ' ' + m.armarioNome + ' ' + (m.nota || '')).indexOf(q) === -1) return false;
    return true;
  });
}
function profAberturasFiltered_(){
  var q = fold(document.getElementById('phist-search').value).trim();
  var from = document.getElementById('phist-from').value, to = document.getElementById('phist-to').value;
  return profHistAberturas.filter(function(a){
    if (from && (a.inicio || '') < from) return false;
    if (to && (a.inicio || '') > to + 'T23:59:59') return false;
    if (q && fold([a.sala, a.motivo, a.fechadoPorNome].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
}
function profRequisitarDeHistorico_(m){
  var d = profState.data;
  if (!d){ toast('A carregar o inventário… tenta novamente.'); return; }
  var it = null;
  if (m.itemId) it = d.items.filter(function(x){ return x.id === m.itemId; })[0];
  if (!it) it = d.items.filter(function(x){ return x.nome === m.itemNome && x.armarioNome === m.armarioNome; })[0];
  if (!it){ toast('Este item já não está ativo no inventário.'); return; }

  var qty = Number(m.quantidade) || 1;
  if (it.categoria === 'consumivel'){
    if (excedeSaldo_(qty, it.saldo)){
      toast('Stock insuficiente (' + fmtQty(Math.max(0, it.saldo)) + ' ' + unitLabel(it.unidade) + ' disponíveis). Ajusta no catálogo.');
      document.getElementById('prof-search').value = it.nome;
      renderProfInv_();
      profGoTab_('inv', 'catalogo');
      return;
    }
    if (profState.busy) return;
    profState.busy = true;
    gsRun('api_profConsumo', profState.token, it.id, qty, novoPedidoId_()).then(function(res){
      profAfterMove_(res, 'Requisitaste novamente ' + fmtQty(qty) + ' ' + unitLabel(it.unidade) + ' de "' + it.nome + '".', it.unidade);
    }).catch(function(){ toast('Erro de ligação.'); }).then(function(){ profState.busy = false; });
    return;
  }

  qty = Math.floor(qty);
  if (it.saldo < qty){
    toast('Só há ' + fmtQty(Math.max(0, it.saldo)) + ' ' + unitLabel(it.unidade) + ' disponíveis. Ajusta no catálogo.');
    document.getElementById('prof-search').value = it.nome;
    renderProfInv_();
    profGoTab_('inv', 'catalogo');
    return;
  }
  var dias = 0, prazo = '';
  if (m.prazo && m.timestamp){
    var d1 = ymdOfDate_(new Date(m.timestamp)), d2 = ymdOfDate_(new Date(m.prazo));
    var diff = Math.round((new Date(d2).getTime() - new Date(d1).getTime()) / 86400000);
    if (diff >= 1 && diff <= 365) dias = diff;
  }
  if (!dias){
    var slots = (d.slots || []).filter(function(s){ return new Date(s.iso).getTime() > Date.now(); });
    if (!slots.length) slots = d.slots || [];
    var def = slots.filter(function(s){ return /fim da aula/.test(s.label); })[0] || slots[0];
    prazo = def ? def.iso : '';
    if (!prazo) dias = 1;
  }
  if (profState.busy) return;
  profState.busy = true;
  gsRun('api_profRequisitar', profState.token, it.id, qty, prazo, dias, novoPedidoId_()).then(function(res){
    profAfterMove_(res, 'Requisitado novamente: ' + fmtQty(qty) + ' un de "' + it.nome + '". Devolve até ' + fmtPrazo_(res.prazo || prazo) + '.');
  }).catch(function(){ toast('Erro de ligação.'); }).then(function(){ profState.busy = false; });
}

function renderProfHist_(){
  var mov = profHistView !== 'aberturas';
  var movWrap = document.getElementById('phist-mov-wrap');
  var abWrap = document.getElementById('phist-aberturas-wrap');
  if (movWrap) movWrap.classList.toggle('hidden', !mov);
  if (abWrap) abWrap.classList.toggle('hidden', mov);
  var tipo = document.getElementById('phist-tipo');
  if (tipo) tipo.disabled = !mov; // o tipo só existe nos movimentos
  var tipoRow = document.getElementById('phist-tipo-row');
  if (tipoRow) tipoRow.classList.toggle('hidden', !mov);
  document.querySelectorAll('#ptab-hist [data-hist]').forEach(function(b){
    var on = (b.getAttribute('data-hist') === 'aberturas') === !mov;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (mov) renderProfHistMov_(); else renderProfHistAberturas_();
}
function renderProfHistMov_(){
  var rows = profHistFiltered_();
  document.getElementById('phist-summary').textContent = rows.length + ' registo' + (rows.length === 1 ? '' : 's') + (rows.length > 300 ? ' (a mostrar os 300 mais recentes; a exportação leva todos)' : '');
  var tbody = document.querySelector('#phist-table tbody'); tbody.innerHTML = '';
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(7, 'empty', 'Sem movimentos neste período', 'Ajusta os filtros ou muda o separador para consultar aberturas.')); return;
  }
  rows.slice(0, 300).forEach(function(m){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(m.timestamp);
    tr.children[1].textContent = m.armarioNome; tr.children[2].textContent = m.itemNome;
    tr.children[3].textContent = m.estado === 'transferido' ? 'Transferência' : tipoLabel(m.tipo);
    tr.children[4].textContent = fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade);
    if (m.estado === 'danificado') tr.children[5].innerHTML = '<span class="badge low">danificado</span>';
    else if (m.estado === 'transferido'){
      tr.children[5].innerHTML = '<span class="badge cat">transferido</span>';
      if (m.nota){
        var sn = document.createElement('div'); sn.className = 'muted'; sn.style.fontSize = '11px'; sn.textContent = m.nota;
        tr.children[5].appendChild(sn);
      }
    }
    else if (m.tipo === 'levantamento' && m.prazo) tr.children[5].textContent = 'até ' + fmtPrazo_(m.prazo);
    else tr.children[5].textContent = m.tipo === 'devolucao' ? 'ok' : '—';
    var podeRepetir = (m.tipo === 'levantamento' || m.tipo === 'consumo') && m.estado !== 'transferido';
    var ac = tableActionsCell_(tr, 6);
    ac.appendChild(rowModalBtn_({
      kicker: 'O meu histórico',
      title: m.itemNome,
      subtitle: m.armarioNome + ' · ' + (m.estado === 'transferido' ? 'Transferência' : tipoLabel(m.tipo)),
      details: [
        { label: 'Data/Hora', value: fmtDateTime(m.timestamp) },
        { label: 'Tipo', value: m.estado === 'transferido' ? 'Transferência' : tipoLabel(m.tipo) },
        { label: 'Valência', value: m.armarioNome },
        { label: 'Item', value: m.itemNome },
        { label: 'Quantidade', value: fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade) },
        { label: 'Estado', value: m.estado === 'danificado' ? 'Danificado' : (m.estado === 'transferido' ? (m.nota || 'Transferido') : (m.estado || '—')) },
        { label: 'Devolver até', value: m.prazo ? fmtPrazo_(m.prazo) : '—' },
        { label: 'Nota', value: m.nota || '', wide: true },
        { label: 'Como aconteceu', value: m.danoComo || '', wide: true },
        { label: 'O que aconteceu', value: m.danoOcorrencia || '', wide: true }
      ],
      actions: podeRepetir ? [{ label: '↻ Requisitar novamente', className: 'btn', onClick: function(){ closeRowModal_(); profRequisitarDeHistorico_(m); } }] : []
    }, false));
    if (podeRepetir){
      ac.appendChild(actBtn_('↻', 'Requisitar novamente (' + fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade) + ')', '', function(){ profRequisitarDeHistorico_(m); }));
    }
    tbody.appendChild(tr);
  });
}
function renderProfHistAberturas_(){
  var rows = profAberturasFiltered_();
  document.getElementById('phist-summary').textContent = rows.length + ' abertura' + (rows.length === 1 ? '' : 's') + ' de sala' + (rows.length > 300 ? ' (a mostrar as 300 mais recentes; a exportação leva todas)' : '');
  var tbody = document.querySelector('#phist-aberturas-table tbody'); tbody.innerHTML = '';
  if (!profHistAberturasOk){
    var trE = document.createElement('tr'), tdE = document.createElement('td');
    tdE.colSpan = 7; tdE.className = 'muted';
    tdE.textContent = 'Ainda não há dados de aberturas nesta versão do servidor. Reimplanta o Code.gs (nova versão do Web App).';
    trE.appendChild(tdE); tbody.appendChild(trE);
    document.getElementById('phist-summary').textContent = 'Aberturas indisponíveis';
    return;
  }
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(7, profHistAberturas.length ? 'search' : 'empty', profHistAberturas.length ? 'Sem aberturas com estes filtros' : 'Ainda não abriste nenhuma sala', profHistAberturas.length ? 'Experimenta limpar a pesquisa ou as datas.' : 'As tuas sessões de abertura de sala aparecem aqui.')); return;
  }
  rows.slice(0, 300).forEach(function(a){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(a.inicio);
    tr.children[1].textContent = a.sala || '—';
    tr.children[2].textContent = a.motivo || '—';
    tr.children[3].textContent = a.fimPrevisto ? fmtDateTime(a.fimPrevisto) : '—';
    tr.children[4].textContent = a.fimEfetivo ? fmtDateTime(a.fimEfetivo) : '—';
    if (a.estado === 'aberta') tr.children[5].innerHTML = '<span class="badge cat">aberta</span>';
    else {
      var st = document.createElement('div');
      st.textContent = a.estado === 'fechada' ? 'fechada' : (a.estado || '—');
      if (a.fechadoPorNome) {
        var sub = document.createElement('div');
        sub.className = 'muted'; sub.style.fontSize = '11px';
        sub.textContent = 'por ' + a.fechadoPorNome;
        st.appendChild(sub);
      }
      tr.children[5].appendChild(st);
    }
    tableActionsCell_(tr, 6).appendChild(rowModalBtn_({
      kicker: 'O meu histórico · aberturas de sala',
      title: a.sala || 'Sala',
      subtitle: a.motivo || '—',
      details: [
        { label: 'Início', value: fmtDateTime(a.inicio) },
        { label: 'Sala', value: a.sala || '—' },
        { label: 'Motivo', value: a.motivo || '—', wide: true },
        { label: 'Fim previsto', value: a.fimPrevisto ? fmtDateTime(a.fimPrevisto) : '—' },
        { label: 'Fim efetivo', value: a.fimEfetivo ? fmtDateTime(a.fimEfetivo) : '—' },
        { label: 'Estado', value: a.estado === 'aberta' ? 'Aberta' : (a.estado || '—') },
        { label: 'Fechada por', value: a.fechadoPorNome || '—' }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}
function profAberturasCsv_(){
  var rows = profAberturasFiltered_();
  if (!rows.length){ toast('Não há aberturas para exportar.'); return; }
  var out = [['Início', 'Sala', 'Motivo', 'Fim previsto', 'Fim efetivo', 'Estado', 'Fechada por']];
  rows.slice().reverse().forEach(function(a){
    out.push([a.inicio, a.sala, a.motivo, a.fimPrevisto, a.fimEfetivo, a.estado, a.fechadoPorNome]);
  });
  var csv = '\uFEFF' + out.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var el = document.createElement('a');
  el.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  el.download = 'minhas-aberturas-sala.csv';
  document.body.appendChild(el); el.click(); document.body.removeChild(el);
}
document.querySelectorAll('#ptab-hist [data-hist]').forEach(function(b){
  b.addEventListener('click', function(){
    profHistView = b.getAttribute('data-hist') === 'aberturas' ? 'aberturas' : 'mov';
    renderProfHist_();
  });
});
document.querySelectorAll('#phist-presets [data-preset]').forEach(function(b){
  b.addEventListener('click', function(){
    var p = b.getAttribute('data-preset'), now = new Date();
    var fromEl = document.getElementById('phist-from'), toEl = document.getElementById('phist-to');
    if (p === 'tudo'){ fromEl.value = ''; toEl.value = ''; }
    else if (p === '7d'){
      var d7 = new Date(now); d7.setDate(now.getDate() - 6);
      fromEl.value = ymdOfDate_(d7); toEl.value = ymdOfDate_(now);
    } else if (p === 'mes'){
      fromEl.value = ymdOfDate_(new Date(now.getFullYear(), now.getMonth(), 1));
      toEl.value = ymdOfDate_(now);
    } else if (p === 'ano'){
      var yrIni = now.getMonth() >= 8 ? now.getFullYear() : (now.getFullYear() - 1);
      fromEl.value = yrIni + '-09-01'; toEl.value = ymdOfDate_(now);
    }
    renderProfHist_();
  });
});
['phist-search', 'phist-from', 'phist-to', 'phist-tipo'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderProfHist_);
});
document.getElementById('phist-csv').addEventListener('click', function(){
  if (profHistView === 'aberturas'){ profAberturasCsv_(); return; }
  var rows = profHistFiltered_();
  if (!rows.length){ toast('Não há registos para exportar.'); return; }
  var out = [['Data/Hora', 'Valência', 'Item', 'Tipo', 'Quantidade', 'Unidade', 'Estado', 'Devolver até', 'Nota']];
  rows.slice().reverse().forEach(function(m){ out.push([m.timestamp, m.armarioNome, m.itemNome, m.estado === 'transferido' ? 'Transferência' : tipoLabel(m.tipo), m.quantidade, unitLabel(m.unidade), m.estado || '', m.prazo || '', m.nota || '']); });
  var csv = '\uFEFF' + out.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'meu-historico-cte.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
});
document.getElementById('phist-pdf').addEventListener('click', function(){
  var f = [], dt = function(v){ return v ? v.split('-').reverse().join('/') : ''; };
  var from = document.getElementById('phist-from').value, to = document.getElementById('phist-to').value, tp = document.getElementById('phist-tipo');
  var nomeProf = (profState.data && profState.data.user && profState.data.user.nome) ? profState.data.user.nome : (profState.loginNome || '');
  if (profHistView === 'aberturas'){
    var abRows = profAberturasFiltered_();
    if (!abRows.length){ toast('Não há aberturas para exportar.'); return; }
    if (from && to) f.push('Período: ' + dt(from) + ' a ' + dt(to)); else if (from) f.push('Desde ' + dt(from)); else if (to) f.push('Até ' + dt(to));
    var qa = document.getElementById('phist-search').value.trim(); if (qa) f.push('Pesquisa: "' + qa + '"');
    var bytesA;
    try{ bytesA = pdfBytes_(buildAberturasPdf_(abRows.slice().reverse(), { title: 'Aberturas de sala' + (nomeProf ? ' · ' + nomeProf : ''), filters: f })); }
    catch(e){ toast('Não foi possível gerar o PDF.'); return; }
    var aa = document.createElement('a');
    aa.href = URL.createObjectURL(new Blob([bytesA], { type: 'application/pdf' }));
    aa.download = 'minhas-aberturas-sala-' + new Date().toISOString().slice(0, 10) + '.pdf';
    document.body.appendChild(aa); aa.click(); document.body.removeChild(aa);
    toast('PDF gerado.');
    return;
  }
  var rows = profHistFiltered_();
  if (!rows.length){ toast('Não há registos para exportar.'); return; }
  if (tp.value) f.push('Tipo: ' + tp.options[tp.selectedIndex].textContent);
  if (from && to) f.push('Período: ' + dt(from) + ' a ' + dt(to)); else if (from) f.push('Desde ' + dt(from)); else if (to) f.push('Até ' + dt(to));
  var q = document.getElementById('phist-search').value.trim(); if (q) f.push('Pesquisa: "' + q + '"');
  var bytes;
  try{ bytes = pdfBytes_(buildHistoryPdf_(rows.slice().reverse(), { title: 'O meu histórico' + (nomeProf ? ' · ' + nomeProf : ''), filters: f, ficha: false })); }
  catch(e){ toast('Não foi possível gerar o PDF.'); return; }
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  a.download = 'meu-historico-cte-' + new Date().toISOString().slice(0, 10) + '.pdf';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  toast('PDF gerado.');
});

/* ---- painel de administração: reservas ---- */
function renderRsvTab_(){
  if (!dashCache) return;
  var tbody = document.querySelector('#rsv-table tbody'); tbody.innerHTML = '';
  var list = (dashCache.reservas || []).map(function(r){
    r._ef = (r.estado === 'ativa' && new Date(r.fim).getTime() < Date.now()) ? 'terminada' : r.estado; return r;
  });
  var f = document.getElementById('rsv-filter-estado').value, q = fold(document.getElementById('rsv-search').value).trim();
  var ativas = list.filter(function(r){ return r._ef === 'ativa'; }).length;
  document.getElementById('rsv-summary').textContent = ativas + ' ativa' + (ativas === 1 ? '' : 's') + ' · ' + list.length + ' no total';
  var rows = list.filter(function(r){
    if (f && r._ef !== f) return false;
    if (q && fold([r.nomeUser, r.itemNome, r.armarioNome, r.motivo].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
  if (!rows.length){
    tbody.appendChild(hexiEmptyRow_(7, list.length ? 'search' : 'empty', list.length ? 'Sem reservas neste filtro' : 'Ainda não há reservas', list.length ? 'Muda o estado ou pesquisa por outro docente/item.' : 'As reservas feitas pelos professores aparecem aqui.')); return;
  }
  rows.forEach(function(r){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.nomeUser;
    tr.children[1].textContent = r.itemNome + ' — ' + r.armarioNome;
    tr.children[2].textContent = fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade);
    tr.children[3].textContent = fmtDateTime(r.inicio) + ' → ' + fmtDateTime(r.fim);
    tr.children[4].textContent = r.motivo || '—'; tr.children[4].style.cssText = 'max-width:240px;white-space:normal';
    tr.children[5].textContent = r._ef.charAt(0).toUpperCase() + r._ef.slice(1);
    function cancelarReserva_(){
      if (!confirm('Cancelar a reserva de ' + r.nomeUser + ' (' + r.itemNome + ')?')) return;
      closeRowModal_();
      r.estado = 'cancelada';
      renderAllAdminTabs();
      toast('Reserva cancelada.');
      bgRun_('api_adminCancelarReserva', adminState.token, r.id);
    }
    var ac = tableActionsCell_(tr, 6);
    ac.appendChild(rowModalBtn_({
      kicker: 'Reservas',
      title: r.itemNome,
      subtitle: r.nomeUser + ' · ' + (r._ef.charAt(0).toUpperCase() + r._ef.slice(1)),
      details: [
        { label: 'Professor', value: r.nomeUser },
        { label: 'Estado', value: r._ef.charAt(0).toUpperCase() + r._ef.slice(1) },
        { label: 'Equipamento', value: r.itemNome, wide: true },
        { label: 'Valência', value: r.armarioNome, wide: true },
        { label: 'Quantidade', value: fmtQty(r.quantidade) + ' ' + unitLabel(r.unidade) },
        { label: 'Pedida em', value: fmtDateTime(r.criadoEm) },
        { label: 'Início', value: fmtDateTime(r.inicio) },
        { label: 'Fim', value: fmtDateTime(r.fim) },
        { label: 'Motivo', value: r.motivo || '—', wide: true }
      ],
      actions: r._ef === 'ativa' ? [{ label: '✕ Cancelar reserva', className: 'btn danger', onClick: cancelarReserva_ }] : []
    }, false));
    if (r._ef === 'ativa') ac.appendChild(actBtn_('✕', 'Cancelar reserva', 'danger', cancelarReserva_));
    tbody.appendChild(tr);
  });
}
['rsv-filter-estado', 'rsv-search'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderRsvTab_);
});

function renderProfFb_(){
  var d = profState.data; if (!d) return;
  var sel = document.getElementById('pfb-cab'), prev = sel.value;
  sel.innerHTML = '<option value="">—</option>';
  d.cabinets.forEach(function(c){ var o = document.createElement('option'); o.value = c.id; o.textContent = c.nome + ' — ' + c.sala; sel.appendChild(o); });
  if (prev && d.cabinets.some(function(c){ return c.id === prev; })) sel.value = prev;
  var tbody = document.querySelector('#pfb-table tbody'); tbody.innerHTML = '';
  if (!d.feedback.length){
    tbody.appendChild(hexiEmptyRow_(6, 'empty', 'Ainda não enviaste feedback', 'Se precisares de reportar uma falha ou sugerir melhorias, usa o formulário acima.')); return;
  }
  d.feedback.forEach(function(x){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(x.criadoEm);
    tr.children[1].textContent = FB_TIPOS[x.tipo] || x.tipo;
    tr.children[2].textContent = x.tipo === 'bug' ? (x.origem || '—') : ([x.armarioNome, x.itemNome].filter(Boolean).join(' — ') || '—');
    tr.children[3].textContent = x.mensagem; tr.children[3].style.cssText = 'max-width:320px;white-space:normal';
    tr.children[4].textContent = FB_ESTADOS[x.estado] || x.estado;
    tableActionsCell_(tr, 5).appendChild(rowModalBtn_({
      kicker: 'Os meus envios',
      title: FB_TIPOS[x.tipo] || x.tipo,
      subtitle: fmtDateTime(x.criadoEm),
      details: [
        { label: 'Data', value: fmtDateTime(x.criadoEm) },
        { label: 'Assunto', value: FB_TIPOS[x.tipo] || x.tipo },
        { label: 'Onde', value: x.tipo === 'bug' ? (x.origem || '—') : ([x.armarioNome, x.itemNome].filter(Boolean).join(' — ') || '—'), wide: true },
        { label: 'Estado', value: FB_ESTADOS[x.estado] || x.estado },
        { label: 'Mensagem', value: x.mensagem, wide: true }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}
document.getElementById('pfb-send').addEventListener('click', function(){
  var btn = this, err = document.getElementById('pfb-error');
  var msg = document.getElementById('pfb-msg').value.trim();
  err.textContent = '';
  if (msg.length < 5){ err.textContent = 'Escreve a mensagem (mínimo 5 carateres).'; return; }
  btn.disabled = true;
  gsRun('api_profSendFeedback', profState.token, document.getElementById('pfb-tipo').value, document.getElementById('pfb-cab').value,
        document.getElementById('pfb-item').value.trim(), msg).then(function(res){
    btn.disabled = false;
    if (!res.ok){
      if (res.error === 'sessao_invalida'){ profExpired_(); return; }
      err.textContent = res.error === 'mensagem_curta' ? 'Escreve a mensagem (mínimo 5 carateres).' : 'Não foi possível enviar. Tenta outra vez.';
      return;
    }
    document.getElementById('pfb-msg').value = ''; document.getElementById('pfb-item').value = '';
    toast('Feedback enviado. Obrigado!');
    loadProf_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação. Confirma em "Os meus envios" antes de repetir.'; });
});

/* ============================================================
   MOBILIÁRIO (inventário fixo — só administração), organizado por sala
   ============================================================ */
var MOB_LABELS = { bom: 'Bom', razoavel: 'Razoável', mau: 'Mau / a substituir' };
function mobSave_(m){
  bgRun_('api_adminMobUpdate', adminState.token, m.id, m.salaId, m.nome, m.quantidade, m.estado, m.notas || '');
}
function fillSalaSelect_(sel, salas, firstLabel){
  var prev = sel.value;
  sel.innerHTML = firstLabel ? '<option value="">' + firstLabel + '</option>' : '';
  salas.forEach(function(s){ var o = document.createElement('option'); o.value = s.id; o.textContent = s.nome; sel.appendChild(o); });
  if (prev && salas.some(function(s){ return s.id === prev; })) sel.value = prev;
}
function renderMobTab_(){
  var salas = invSalas_(dashCache);
  fillSalaSelect_(document.getElementById('mob-sala'), salas, '');
  document.getElementById('mob-add').disabled = !salas.length;
  var err = document.getElementById('mob-error');
  if (!salas.length) err.textContent = 'Ainda não há salas. Cria primeiro uma sala em "Salas e valências".'; else if (/Cria primeiro/.test(err.textContent)) err.textContent = '';
}

document.getElementById('mob-add').addEventListener('click', function(){
  var err = document.getElementById('mob-error'); err.textContent = '';
  var salaId = document.getElementById('mob-sala').value, nome = document.getElementById('mob-nome').value.trim();
  var qty = Math.floor(Number(document.getElementById('mob-qty').value));
  var est = document.getElementById('mob-estado').value, notas = document.getElementById('mob-notas').value.trim();
  var sala = (dashCache.salas || []).filter(function(s){ return s.id === salaId; })[0];
  if (!sala){ err.textContent = 'Escolhe a sala (cria-a primeiro em "Inventário").'; return; }
  if (!nome){ err.textContent = 'Escreve o nome do móvel.'; return; }
  if (!qty || qty < 1){ err.textContent = 'Indica uma quantidade válida.'; return; }
  var id = newClientId_();
  if (!dashCache.mobiliario) dashCache.mobiliario = [];
  dashCache.mobiliario.push({ id: id, salaId: sala.id, sala: sala.nome, nome: nome, quantidade: qty, estado: est, notas: notas, criadoEm: new Date().toISOString() });
  document.getElementById('mob-nome').value = ''; document.getElementById('mob-qty').value = '1'; document.getElementById('mob-notas').value = '';
  renderAllAdminTabs(); toast('Adicionado a ' + sala.nome + '.');
  bgRun_('api_adminMobCreate', adminState.token, sala.id, nome, qty, est, notas, id);
});
/* ============================================================
   COMPUTADORES — postos de trabalho e etiquetas QR (Fase 3)
   ============================================================ */
var PC_ESTADOS_LABEL = { ativo: 'Ativo', inativo: 'Inativo', manutencao: 'Em manutenção' };

function pcUrlComputador_(id){ return (dashCache && dashCache.appUrl ? dashCache.appUrl : '') + '?pc=' + encodeURIComponent(id); }
function pcUrlSala_(id){ return (dashCache && dashCache.appUrl ? dashCache.appUrl : '') + '?sala=' + encodeURIComponent(id) + '&mesa=1'; }
function pcUrlMobiliario_(id){ return (dashCache && dashCache.appUrl ? dashCache.appUrl : '') + '?sala=' + encodeURIComponent(id) + '&mob=1'; }

function pcQrSvg_(url, cellSize){
  var qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createSvgTag(cellSize || 4, 0);
}

// Monta as etiquetas na área de impressão e chama a caixa de diálogo de impressão.
// itens: [{ nome, sub, url, grande? } | { quebra: true }]
function pcImprimirEtiquetas_(itens){
  if (!itens || !itens.length){ toast('Não há nada para imprimir.'); return; }
  if (typeof qrcode !== 'function'){ toast('O gerador de QR ainda está a carregar. Tenta dentro de segundos.'); return; }
  var area = document.getElementById('print-area');
  area.innerHTML = '';
  itens.forEach(function(it){
    if (it && it.quebra){
      var br = document.createElement('div');
      br.className = 'pc-row-break';
      area.appendChild(br);
      return;
    }
    var d = document.createElement('div'); d.className = 'pc-label' + (it.grande ? ' grande' : '');
    var n = document.createElement('div'); n.className = 'nome'; n.textContent = it.nome; d.appendChild(n);
    var q = document.createElement('div'); q.className = 'qr';
    try{ q.innerHTML = pcQrSvg_(it.url, 4); }catch(e){ /* sem QR: a etiqueta sai só com o nome */ }
    d.appendChild(q);
    var s = document.createElement('div'); s.className = 'sub'; s.textContent = it.sub || ''; d.appendChild(s);
    area.appendChild(d);
  });
  window.print();
}

function pcFillSalas_(id, comTodas, salas){
  var el = document.getElementById(id);
  if (!el) return;
  var atual = el.value;
  el.innerHTML = '';
  if (comTodas){ var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Todas'; el.appendChild(o0); }
  (salas || []).forEach(function(s){
    var o = document.createElement('option'); o.value = s.id; o.textContent = s.nome; el.appendChild(o);
  });
  if (atual && (salas || []).some(function(s){ return s.id === atual; })) el.value = atual;
}

function pcFiltrados_(){
  var q = fold(document.getElementById('pc-search').value).trim();
  var sala = document.getElementById('pc-filter-sala').value;
  var est = document.getElementById('pc-filter-estado').value;
  return ((dashCache && dashCache.computadores) || []).filter(function(c){
    if (sala && c.salaId !== sala) return false;
    if (est && c.estado !== est) return false;
    if (q && fold(c.nome + ' ' + c.sala).indexOf(q) === -1) return false;
    return true;
  });
}

var pcSelectedIds = {};

function pcModalCfg_(c, sess){
  var det = [
    { label: 'Computador', value: c.nome, wide: true },
    { label: 'Sala', value: c.sala || '—', wide: true },
    { label: 'Estado', value: PC_ESTADOS_LABEL[c.estado] || c.estado },
    { label: 'Criado em', value: c.criadoEm ? fmtDateTime(c.criadoEm) : '' }
  ];
  if (sess){
    det.push({ label: 'Sessão ativa', value: (sess.alunoNome || 'Aluno') + (sess.inicio ? ' (desde ' + fmtHora_(sess.inicio) + ')' : ''), wide: true });
    if (sess.fimPrevisto) det.push({ label: 'Fim previsto', value: fmtHora_(sess.fimPrevisto) });
  }
  return {
    kicker: 'Computadores',
    title: c.nome,
    subtitle: (c.sala || 'Sem sala') + ' · ' + (sess ? 'Ocupado por ' + (sess.alunoNome || 'aluno') : (PC_ESTADOS_LABEL[c.estado] || c.estado)),
    details: det,
    fields: [
      { key: 'estado', label: 'Estado do posto', type: 'select', value: c.estado,
        options: Object.keys(PC_ESTADOS_LABEL).map(function(k){ return { value: k, label: PC_ESTADOS_LABEL[k] }; }) }
    ],
    onSave: function(v){
      c.estado = v.estado;
      closeRowModal_();
      renderAllAdminTabs();
      toast('Estado atualizado.');
      bgRun_('api_adminSetComputadorEstado', adminState.token, c.id, v.estado);
    }
  };
}

function renderPcLiveGrid_(data){
  var kpisEl = document.getElementById('pc-live-kpis');
  var roomsEl = document.getElementById('pc-live-rooms');
  var expAlert = document.getElementById('pc-exp-alert');
  if (!kpisEl || !roomsEl) return;

  var exps = (data && data.aberturasExpiradas) || [];
  if (expAlert){
    if (!exps.length){
      expAlert.classList.add('hidden');
      expAlert.innerHTML = '';
    } else {
      expAlert.classList.remove('hidden');
      expAlert.innerHTML = '';
      var t = document.createElement('strong');
      t.textContent = '⚠️ Abertura(s) expirada(s) com PCs em sessão:';
      expAlert.appendChild(t);
      exps.forEach(function(x){
        var item = document.createElement('div'); item.className = 'room-exp-item';
        var info = document.createElement('div');
        var b = document.createElement('b');
        b.textContent = (x.salaNome || 'Sala') + ' (' + x.pcsCount + ' PCs: ' + ((x.pcsNomes && x.pcsNomes.length) ? x.pcsNomes.join(', ') : '—') + ')';
        var sm = document.createElement('small');
        sm.textContent = (x.expiradaAtiva ? 'Aberta após as ' : 'Fecho automático às ') + fmtHora_(x.fimPrevisto) + ' · Prof.: ' + (x.abertoPorNome || '—');
        info.appendChild(b); info.appendChild(sm); item.appendChild(info);
        if (x.expiradaAtiva){
          var fb = document.createElement('button'); fb.type = 'button'; fb.className = 'btn danger'; fb.style.margin = '0';
          fb.textContent = '🔒 Fechar sala + PCs';
          fb.addEventListener('click', function(){ adminFecharSala_(x.id, x.salaId, x.salaNome, x.pcsCount, fb); });
          item.appendChild(fb);
        }
        expAlert.appendChild(item);
      });
    }
  }

  var pcs = (data && data.computadores) || [];
  var sessoes = (data && data.sessoesAtivas) || [];
  var aberturas = (data && data.aberturasAtivas) || [];
  var sessByPc = {}, sessBySala = {}, abBySala = {};
  sessoes.forEach(function(s){
    sessByPc[String(s.computadorId)] = s;
    var sid = String(s.salaId || '');
    (sessBySala[sid] = sessBySala[sid] || []).push(s);
  });
  aberturas.forEach(function(a){ abBySala[String(a.salaId || '')] = a; });

  var cFree = 0, cBusy = 0, cMaint = 0, cOff = 0;
  pcs.forEach(function(c){
    if (c.estado === 'inativo') cOff++;
    else if (c.estado === 'manutencao') cMaint++;
    else if (sessByPc[String(c.id)]) cBusy++;
    else cFree++;
  });
  kpisEl.innerHTML = '';
  [
    { cls: '', v: pcs.length, l: 'Total de postos' },
    { cls: 'is-free', v: cFree, l: 'Livres' },
    { cls: 'is-busy', v: cBusy, l: 'Ocupados agora' },
    { cls: 'is-maint', v: cMaint, l: 'Em manutenção' },
    { cls: '', v: cOff, l: 'Inativos' }
  ].forEach(function(k){
    var box = document.createElement('div'); box.className = 'pc-kpi' + (k.cls ? ' ' + k.cls : '');
    var b = document.createElement('b'); b.textContent = String(k.v);
    var s = document.createElement('small'); s.textContent = k.l;
    box.appendChild(b); box.appendChild(s);
    kpisEl.appendChild(box);
  });

  var groups = {}, order = [];
  ((data && data.salas) || []).forEach(function(s){
    var sid = String(s.id);
    if (!groups[sid]){ groups[sid] = { id: sid, nome: s.nome || sid, pcs: [] }; order.push(sid); }
  });
  pcs.forEach(function(c){
    var sid = String(c.salaId || '_sem_sala');
    if (!groups[sid]){ groups[sid] = { id: sid, nome: c.sala || 'Sem sala', pcs: [] }; order.push(sid); }
    groups[sid].pcs.push(c);
  });
  aberturas.forEach(function(a){
    var sid = String(a.salaId || '');
    if (sid && !groups[sid]){ groups[sid] = { id: sid, nome: a.salaNome || sid, pcs: [] }; order.push(sid); }
  });

  roomsEl.innerHTML = '';
  var renderedAny = false;
  order.forEach(function(sid){
    var g = groups[sid];
    var ab = abBySala[sid] || null;
    var sList = sessBySala[sid] || [];
    if (!g.pcs.length && !ab && !sList.length) return;
    renderedAny = true;

    var block = document.createElement('div');
    block.className = 'pc-room-block' + (ab && ab.expirada ? ' is-expired' : '');

    var head = document.createElement('div'); head.className = 'pc-room-head';
    var titleWrap = document.createElement('div'); titleWrap.className = 'pc-room-title';
    var h3 = document.createElement('h3'); h3.textContent = g.nome;
    titleWrap.appendChild(h3);

    var pill = document.createElement('span');
    if (ab && ab.expirada){
      pill.className = 'pc-room-status is-exp';
      pill.textContent = '⚠️ Expirada às ' + fmtHora_(ab.fimPrevisto) + ' · ' + (ab.abertoPorNome || '—');
    } else if (ab){
      pill.className = 'pc-room-status is-open';
      pill.textContent = 'Aberta por ' + (ab.abertoPorNome || '—') + (ab.fimPrevisto ? ' · até ' + fmtHora_(ab.fimPrevisto) : '');
    } else if (sList.length){
      pill.className = 'pc-room-status is-open';
      pill.textContent = sList.length + ' PC(s) em sessão';
    } else {
      pill.className = 'pc-room-status';
      pill.textContent = 'Sala fechada';
    }
    titleWrap.appendChild(pill);
    head.appendChild(titleWrap);

    if (ab || sList.length){
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = (ab && ab.expirada) ? 'btn danger' : 'btn secondary';
      closeBtn.style.margin = '0';
      closeBtn.textContent = ab
        ? ('🔒 Fechar sala' + (sList.length ? ' (+' + sList.length + ' PCs)' : ''))
        : ('⏹ Terminar ' + sList.length + ' sessão(ões)');
      closeBtn.addEventListener('click', function(){ adminFecharSala_(ab ? ab.id : '', sid, g.nome, sList.length, closeBtn); });
      head.appendChild(closeBtn);
    }
    block.appendChild(head);

    if (!g.pcs.length){
      var empty = document.createElement('p'); empty.className = 'muted'; empty.style.margin = '0';
      empty.textContent = 'Sem computadores registados nesta sala.';
      block.appendChild(empty);
    } else {
      var grid = document.createElement('div'); grid.className = 'pc-room-grid';
      g.pcs.forEach(function(c){
        var sess = sessByPc[String(c.id)] || null;
        var stCls = c.estado === 'inativo' ? 'is-off' : (c.estado === 'manutencao' ? 'is-maint' : (sess ? 'is-busy' : 'is-free'));
        var tile = document.createElement('button');
        tile.type = 'button';
        tile.className = 'pc-tile ' + stCls;
        tile.title = c.nome + ' — ' + (sess ? 'Ocupado por ' + (sess.alunoNome || 'aluno') : (PC_ESTADOS_LABEL[c.estado] || c.estado));
        var top = document.createElement('div'); top.className = 'pc-tile-top';
        var nm = document.createElement('span'); nm.textContent = c.nome;
        var dot = document.createElement('i'); dot.className = 'pc-dot ' + stCls;
        top.appendChild(nm); top.appendChild(dot);
        var sub = document.createElement('div'); sub.className = 'pc-tile-sub';
        if (sess){
          sub.textContent = (sess.alunoNome || 'Aluno') + (sess.fimPrevisto ? ' · ' + fmtHora_(sess.fimPrevisto) : '');
        } else {
          sub.textContent = c.estado === 'ativo' ? 'Livre' : (PC_ESTADOS_LABEL[c.estado] || c.estado);
        }
        tile.appendChild(top); tile.appendChild(sub);
        tile.addEventListener('click', function(){ openRowModal_(pcModalCfg_(c, sess)); });
        grid.appendChild(tile);
      });
      block.appendChild(grid);
    }
    roomsEl.appendChild(block);
  });

  if (!renderedAny){
    roomsEl.innerHTML = '<p class="muted">Ainda não existem salas com computadores configurados.</p>';
  }
}

function updatePcBulkUi_(lista){
  var vis = lista || pcFiltrados_();
  var visSelected = vis.filter(function(c){ return !!pcSelectedIds[c.id]; }).length;
  var allSelected = Object.keys(pcSelectedIds).filter(function(id){ return !!pcSelectedIds[id]; }).length;
  var selAll = document.getElementById('pc-select-all');
  if (selAll){
    selAll.checked = vis.length > 0 && visSelected === vis.length;
    selAll.indeterminate = visSelected > 0 && visSelected < vis.length;
  }
  var btnApply = document.getElementById('pc-bulk-apply');
  if (btnApply){
    btnApply.disabled = allSelected === 0;
    btnApply.textContent = 'Aplicar aos selecionados (' + allSelected + ')';
  }
  var salaFiltro = document.getElementById('pc-filter-sala') ? document.getElementById('pc-filter-sala').value : '';
  var btnRoom = document.getElementById('pc-bulk-room');
  if (btnRoom){
    var salaObj = ((dashCache && dashCache.salas) || []).filter(function(s){ return s.id === salaFiltro; })[0];
    var pcsSala = salaFiltro ? ((dashCache && dashCache.computadores) || []).filter(function(c){ return c.salaId === salaFiltro; }) : [];
    if (salaFiltro && pcsSala.length){
      btnRoom.classList.remove('hidden');
      btnRoom.textContent = 'Aplicar a toda a sala (' + (salaObj ? salaObj.nome : pcsSala.length + ' PCs') + ')';
    } else {
      btnRoom.classList.add('hidden');
    }
  }
}

function pcApplyBulkEstado_(ids, novoEstado, scopeLabel){
  if (!ids || !ids.length){ toast('Seleciona pelo menos um computador.'); return; }
  var labelEst = PC_ESTADOS_LABEL[novoEstado] || novoEstado;
  var ativas = ((dashCache && dashCache.sessoesAtivas) || []).filter(function(s){ return ids.indexOf(s.computadorId) !== -1; });
  var msg = 'Alterar o estado de ' + ids.length + ' computador(es)' + (scopeLabel ? ' (' + scopeLabel + ')' : '') + ' para "' + labelEst + '"?';
  if (ativas.length && novoEstado !== 'ativo'){
    msg += '\n\nNota: ' + ativas.length + ' destes computadores têm sessão ativa neste momento (as sessões atuais continuam até terminarem ou fechares a sala).';
  }
  if (!confirm(msg)) return;
  var idSet = {};
  ids.forEach(function(id){ idSet[id] = true; });
  (dashCache.computadores || []).forEach(function(c){ if (idSet[c.id]) c.estado = novoEstado; });
  pcSelectedIds = {};
  renderAllAdminTabs();
  toast(ids.length + ' computador(es) atualizados para "' + labelEst + '".');
  bgRun_('api_adminSetComputadoresEstado', adminState.token, ids, novoEstado);
}

function renderPcsTab(data){
  if (!data) return;

  // Aviso: QR gerados a partir do link de teste (/dev) não abrem em telemóveis.
  var base = String(data.appUrl || '');
  var aviso = document.getElementById('pc-aviso');
  if (/\/dev(\?|$)/.test(base)){
    aviso.className = 'notice late';
    aviso.innerHTML = '⚠️ <b>Os QR estão a apontar para o link de teste (<code>/dev</code>)</b>, que só abre na tua conta Google. Abre o painel pelo link publicado (termina em <code>/exec</code>) e volta a gerar/imprimir — ou preenche <b>appUrlBase</b> na folha <b>Config</b> com o link publicado.';
  } else if (!base){
    aviso.className = 'notice late';
    aviso.textContent = '⚠️ Não foi possível determinar o link da aplicação. Os QR podem não abrir noutros dispositivos.';
  } else {
    aviso.className = 'notice hidden';
    aviso.textContent = '';
  }
  var lb = document.getElementById('pc-link-base');
  if (lb) lb.textContent = base ? ('Link que vai dentro dos QR: ' + base) : '';

  pcFillSalas_('pc-sala', false, data.salas);
  pcFillSalas_('pc-filter-sala', true, data.salas);
  pcFillSalas_('pc-mesa-sala', false, data.salas);

  renderPcLiveGrid_(data);

  var validIds = {};
  (data.computadores || []).forEach(function(c){ validIds[c.id] = true; });
  Object.keys(pcSelectedIds).forEach(function(id){ if (!validIds[id]) delete pcSelectedIds[id]; });

  var sessByPc = {};
  (data.sessoesAtivas || []).forEach(function(s){ sessByPc[s.computadorId] = s; });

  var lista = pcFiltrados_();
  var tbody = document.querySelector('#pc-table tbody');
  tbody.innerHTML = '';

  lista.forEach(function(c){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
    var chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.style.width = 'auto';
    chk.checked = !!pcSelectedIds[c.id];
    chk.setAttribute('aria-label', 'Selecionar ' + c.nome);
    chk.addEventListener('change', function(){
      if (chk.checked) pcSelectedIds[c.id] = true; else delete pcSelectedIds[c.id];
      updatePcBulkUi_(lista);
    });
    tr.children[0].appendChild(chk);
    tr.children[1].textContent = c.nome;
    tr.children[2].textContent = c.sala || '—';

    var sess = sessByPc[c.id] || null;
    tr.children[3].textContent = (PC_ESTADOS_LABEL[c.estado] || c.estado) + (sess ? ' · em uso (' + (sess.alunoNome || 'aluno') + ')' : '');

    var ac = tableActionsCell_(tr, 4);
    ac.appendChild(rowModalBtn_(pcModalCfg_(c, sess), true));

    var qrBtn = actBtn_('▦', 'Ver / imprimir o QR deste computador', '', function(){
      var existe = tr.nextElementSibling;
      if (existe && existe.classList.contains('pc-qrow')){ existe.parentNode.removeChild(existe); return; }
      var linha = document.createElement('tr'); linha.className = 'pc-qrow';
      var cel = document.createElement('td'); cel.colSpan = 5;
      var url = pcUrlComputador_(c.id);
      var box = document.createElement('div'); box.className = 'qr-box open';
      try{ box.insertAdjacentHTML('afterbegin', pcQrSvg_(url, 5)); }catch(e){ box.textContent = 'Não foi possível gerar o QR.'; }
      var link = document.createElement('div'); link.className = 'link'; link.textContent = url; box.appendChild(link);
      var pr = document.createElement('button'); pr.type = 'button'; pr.className = 'btn'; pr.textContent = '🖨 Imprimir esta etiqueta';
      pr.addEventListener('click', function(){ pcImprimirEtiquetas_([{ nome: c.nome, sub: c.sala, url: url }]); });
      box.appendChild(pr);
      cel.appendChild(box); linha.appendChild(cel);
      tr.parentNode.insertBefore(linha, tr.nextSibling);
    });
    ac.appendChild(qrBtn);

    ac.appendChild(actBtn_('✕', 'Eliminar computador', 'danger', function(){
      var atv = sessByPc[c.id] || null;
      var msgPc = 'Eliminar "' + c.nome + '" (' + (c.sala || 'sem sala') + ')?\n\nO histórico de utilizações mantém-se.';
      if (atv) msgPc += '\n\nAtenção: este computador tem uma sessão ativa de ' + (atv.alunoNome || 'um utilizador') + '.';
      if (!confirm(msgPc)) return;
      delete pcSelectedIds[c.id];
      dashCache.computadores = dashCache.computadores.filter(function(x){ return x.id !== c.id; });
      renderAllAdminTabs();
      bgRun_('api_adminDeleteComputador', adminState.token, c.id);
    }));

    tbody.appendChild(tr);
  });

  updatePcBulkUi_(lista);

  var total = (data.computadores || []).length;
  document.getElementById('pc-summary').textContent = lista.length + ' de ' + total + ' computador(es)' +
    (total === 0 ? ' — cria os postos no cartão acima.' : '.');

  pcHistInit_();
}

(function bindPcLiveAndBulk_(){
  var ref = document.getElementById('pc-live-refresh');
  if (ref) ref.addEventListener('click', function(){ refreshDashboard(true); toast('A atualizar estado das salas…'); });

  var selAll = document.getElementById('pc-select-all');
  if (selAll) selAll.addEventListener('change', function(){
    var lista = pcFiltrados_();
    lista.forEach(function(c){
      if (selAll.checked) pcSelectedIds[c.id] = true;
      else delete pcSelectedIds[c.id];
    });
    renderPcsTab(dashCache);
  });

  var btnApply = document.getElementById('pc-bulk-apply');
  if (btnApply) btnApply.addEventListener('click', function(){
    var ids = Object.keys(pcSelectedIds).filter(function(id){ return !!pcSelectedIds[id]; });
    var est = document.getElementById('pc-bulk-estado').value;
    pcApplyBulkEstado_(ids, est, '');
  });

  var btnRoom = document.getElementById('pc-bulk-room');
  if (btnRoom) btnRoom.addEventListener('click', function(){
    var salaFiltro = document.getElementById('pc-filter-sala').value;
    if (!salaFiltro) return;
    var pcsSala = ((dashCache && dashCache.computadores) || []).filter(function(c){ return c.salaId === salaFiltro; });
    var salaObj = ((dashCache && dashCache.salas) || []).filter(function(s){ return s.id === salaFiltro; })[0];
    var est = document.getElementById('pc-bulk-estado').value;
    pcApplyBulkEstado_(pcsSala.map(function(c){ return c.id; }), est, 'toda a sala ' + (salaObj ? salaObj.nome : ''));
  });
})();

/* ---- histórico de utilização e aberturas ---- */
var pcHist = { de: '', ate: '', sessoes: [], aberturas: [], carregado: false, aCarregar: false };
var PC_MOTIVO_FIM = {
  horario: 'Fim do período', mudou_computador: 'Mudou de computador',
  outro_aluno: 'Outro aluno', manual: 'Terminada pelo aluno', fecho_sala: 'Fecho da sala'
};

function pcDataISO_(d){
  var p = function(n){ return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function pcHistInit_(){
  var de = document.getElementById('pch-de'), ate = document.getElementById('pch-ate');
  if (!de || !ate) return;
  if (!de.value){
    // setDate (em vez de subtrair milissegundos) para não errar um dia nas mudanças de hora.
    var hoje = new Date();
    var inicio = new Date();
    inicio.setDate(inicio.getDate() - 6);
    de.value = pcDataISO_(inicio);
    ate.value = pcDataISO_(hoje);
  }
  if (!pcHist.carregado && !pcHist.aCarregar) pcHistCarregar_();
}

function pcHistCarregar_(){
  var de = document.getElementById('pch-de').value, ate = document.getElementById('pch-ate').value;
  if (!de || !ate) return;
  if (ate < de){ toast('A data final é anterior à inicial.'); return; }
  pcHist.aCarregar = true;
  document.getElementById('pch-resumo').textContent = 'A carregar…';
  gsRunQ('api_adminPcHistorico', adminState.token, de, ate).then(function(res){
    pcHist.aCarregar = false;
    if (!res || !res.ok){ document.getElementById('pch-resumo').textContent = 'Não foi possível carregar o histórico.'; return; }
    pcHist.de = res.de; pcHist.ate = res.ate;
    pcHist.sessoes = res.sessoes || [];
    pcHist.aberturas = res.aberturas || [];
    pcHist.carregado = true;
    pcHistPreencherFiltros_();
    pcHistRender_();
  }).catch(function(){
    pcHist.aCarregar = false;
    document.getElementById('pch-resumo').textContent = 'Erro de ligação.';
  });
}

function pcHistPreencherFiltros_(){
  [['pch-sala', 'sala', 'Todas'], ['pch-pc', 'computador', 'Todos']].forEach(function(cfg){
    var el = document.getElementById(cfg[0]);
    if (!el) return;
    var atual = el.value;
    var vals = {};
    pcHist.sessoes.forEach(function(s){ if (s[cfg[1]]) vals[s[cfg[1]]] = true; });
    el.innerHTML = '<option value="">' + cfg[2] + '</option>';
    Object.keys(vals).sort().forEach(function(v){
      var o = document.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o);
    });
    el.value = atual;
  });
}

function pcHistFiltradas_(){
  var q = fold(document.getElementById('pch-q').value).trim();
  var sala = document.getElementById('pch-sala').value;
  var pc = document.getElementById('pch-pc').value;
  var est = document.getElementById('pch-estado').value;
  return pcHist.sessoes.filter(function(s){
    if (sala && s.sala !== sala) return false;
    if (pc && s.computador !== pc) return false;
    if (est && s.estado !== est) return false;
    if (q && fold(s.aluno + ' ' + s.computador + ' ' + s.sala).indexOf(q) === -1) return false;
    return true;
  });
}

function pcHoraCurta_(iso){
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  var p = function(n){ return (n < 10 ? '0' : '') + n; };
  return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function pcHistRender_(){
  var tb = document.querySelector('#pch-table tbody');
  var lista = pcHistFiltradas_();
  tb.innerHTML = '';
  lista.forEach(function(s){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = pcHoraCurta_(s.inicio).split(' ')[0];
    tr.children[1].textContent = pcHoraCurta_(s.inicio).split(' ')[1] || '';
    tr.children[2].textContent = s.fim ? pcHoraCurta_(s.fim).split(' ')[1] : (s.estado === 'ativa' ? 'em curso' : '—');
    tr.children[3].textContent = s.aluno;
    tr.children[4].textContent = s.computador;
    tr.children[5].textContent = s.sala;
    tr.children[6].textContent = s.estado === 'ativa' ? '—' : (PC_MOTIVO_FIM[s.motivoFim] || s.motivoFim || '—');
    if (s.estado === 'ativa') tr.className = 'new-user';
    tableActionsCell_(tr, 7).appendChild(rowModalBtn_({
      kicker: 'Utilização de computadores',
      title: s.aluno || 'Sessão',
      subtitle: s.computador + ' · ' + s.sala,
      details: [
        { label: 'Data', value: pcHoraCurta_(s.inicio).split(' ')[0] },
        { label: 'Início', value: pcHoraCurta_(s.inicio).split(' ')[1] || '—' },
        { label: 'Fim previsto', value: s.fimPrevisto ? pcHoraCurta_(s.fimPrevisto).split(' ')[1] : '—' },
        { label: 'Fim efetivo', value: s.fim ? pcHoraCurta_(s.fim).split(' ')[1] : (s.estado === 'ativa' ? 'Em curso' : '—') },
        { label: 'Aluno', value: s.aluno || '—' },
        { label: 'Perfil', value: roleLabel(s.alunoRole) },
        { label: 'Computador', value: s.computador },
        { label: 'Sala', value: s.sala },
        { label: 'Estado', value: s.estado === 'ativa' ? 'Em curso' : (s.estado || '—') },
        { label: 'Terminou por', value: s.estado === 'ativa' ? '—' : (PC_MOTIVO_FIM[s.motivoFim] || s.motivoFim || '—') },
        { label: 'Origem', value: s.origem || '—' },
        { label: 'Iniciada por', value: s.iniciadoPor ? s.iniciadoPor + ' (em nome do aluno)' : '' }
      ]
    }, false));
    tb.appendChild(tr);
  });
  var ativas = lista.filter(function(s){ return s.estado === 'ativa'; }).length;
  document.getElementById('pch-resumo').textContent =
    lista.length + ' sessão(ões) entre ' + pcHist.de + ' e ' + pcHist.ate +
    (ativas ? ' · ' + ativas + ' em curso' : '') +
    (pcHist.sessoes.length >= 3000 ? ' · limite de 3000 registos atingido' : '') + '.';

  var tab = document.querySelector('#pab-table tbody');
  tab.innerHTML = '';
  pcHist.aberturas.forEach(function(a){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = pcHoraCurta_(a.inicio).split(' ')[0];
    tr.children[1].textContent = a.sala;
    tr.children[2].textContent = a.motivo || '—';
    tr.children[3].textContent = a.abriu || '—';
    tr.children[4].textContent = pcHoraCurta_(a.inicio).split(' ')[1] || '';
    tr.children[5].textContent = a.fimPrevisto ? pcHoraCurta_(a.fimPrevisto).split(' ')[1] : '—';
    tr.children[6].textContent = a.fimEfetivo ? pcHoraCurta_(a.fimEfetivo).split(' ')[1] : (a.estado === 'aberta' ? 'em aberto' : '—');
    tableActionsCell_(tr, 7).appendChild(rowModalBtn_({
      kicker: 'Aberturas de sala',
      title: a.sala,
      subtitle: a.motivo || '—',
      details: [
        { label: 'Data', value: pcHoraCurta_(a.inicio).split(' ')[0] },
        { label: 'Sala', value: a.sala },
        { label: 'Motivo', value: a.motivo || '—', wide: true },
        { label: 'Abriu', value: a.abriu || '—' },
        { label: 'Perfil de quem abriu', value: roleLabel(a.abriuRole) },
        { label: 'Início', value: pcHoraCurta_(a.inicio).split(' ')[1] || '—' },
        { label: 'Fecho previsto', value: a.fimPrevisto ? pcHoraCurta_(a.fimPrevisto).split(' ')[1] : '—' },
        { label: 'Fecho efetivo', value: a.fimEfetivo ? pcHoraCurta_(a.fimEfetivo).split(' ')[1] : 'Ainda aberta' },
        { label: 'Estado', value: a.estado === 'aberta' ? 'Aberta' : (a.estado || '—') },
        { label: 'Fechou', value: a.fechou || '—' },
        { label: 'Perfil de quem fechou', value: roleLabel(a.fechouRole) }
      ]
    }, false));
    tab.appendChild(tr);
  });
  document.getElementById('pab-resumo').textContent = pcHist.aberturas.length + ' abertura(s) no mesmo período.';
}

function pcHistCsv_(){
  var lista = pcHistFiltradas_();
  if (!lista.length){ toast('Não há registos para exportar.'); return; }
  var linhas = [['Data', 'Início', 'Fim', 'Aluno', 'Perfil', 'Computador', 'Sala', 'Estado', 'Terminou por']];
  lista.forEach(function(s){
    linhas.push([
      pcHoraCurta_(s.inicio).split(' ')[0],
      pcHoraCurta_(s.inicio).split(' ')[1] || '',
      s.fim ? pcHoraCurta_(s.fim).split(' ')[1] : '',
      s.aluno, s.alunoRole, s.computador, s.sala,
      s.estado === 'ativa' ? 'em curso' : 'terminada',
      s.estado === 'ativa' ? '' : (PC_MOTIVO_FIM[s.motivoFim] || s.motivoFim || '')
    ]);
  });
  var csv = '\uFEFF' + linhas.map(function(r){
    return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
  }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'utilizacao-computadores-' + pcHist.de + '_' + pcHist.ate + '.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

['pch-de', 'pch-ate'].forEach(function(id){
  document.getElementById(id).addEventListener('change', function(){ pcHist.carregado = false; pcHistCarregar_(); });
});
['pch-q', 'pch-sala', 'pch-pc', 'pch-estado'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), function(){ if (pcHist.carregado) pcHistRender_(); });
});
document.getElementById('pch-csv').addEventListener('click', pcHistCsv_);

document.getElementById('pc-criar').addEventListener('click', function(){
  var btn = this;
  var err = document.getElementById('pc-error');
  var res = document.getElementById('pc-resultado');
  err.textContent = ''; res.textContent = '';
  var salaId = document.getElementById('pc-sala').value;
  var prefixo = document.getElementById('pc-prefixo').value;
  var digitos = document.getElementById('pc-digitos').value;
  var de = document.getElementById('pc-de').value;
  var ate = document.getElementById('pc-ate').value;
  if (!salaId){ err.textContent = 'Escolhe a sala.'; return; }
  btn.disabled = true;
  gsRun('api_adminCreateComputadores', adminState.token, salaId, prefixo, de, ate, digitos).then(function(r){
    btn.disabled = false;
    if (!r.ok){
      err.textContent = r.error === 'intervalo_invalido' ? 'Intervalo inválido: inteiros, “De” ≤ “Até” e no máximo 200 de cada vez.' :
        r.error === 'sala_invalida' ? 'Sala inválida.' : 'Não foi possível criar os computadores.';
      return;
    }
    res.textContent = r.criados + ' computador(es) criado(s)' +
      (r.ignorados && r.ignorados.length ? ' · já existiam: ' + r.ignorados.join(', ') : '') + '.';
    toast(r.criados + ' computador(es) criado(s).');
    refreshDashboard(true);
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});

['pc-search', 'pc-filter-sala', 'pc-filter-estado'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), function(){ renderPcsTab(dashCache); });
});

document.getElementById('pc-imprimir-lista').addEventListener('click', function(){
  var lista = pcFiltrados_();
  var chkMesa = document.getElementById('pc-incluir-mesa');
  var incluirMesa = !!(chkMesa && chkMesa.checked);
  var etiquetas = [];

  if (incluirMesa){
    var salasLista = (dashCache && dashCache.salas) || [];
    var nomesPorId = {};
    salasLista.forEach(function(s){ nomesPorId[s.id] = s.nome; });
    var salasIncluidas = {};
    var salasIds = [];

    if (lista.length){
      lista.forEach(function(c){
        if (!c.salaId || salasIncluidas[c.salaId]) return;
        salasIncluidas[c.salaId] = true;
        if (!nomesPorId[c.salaId]) nomesPorId[c.salaId] = c.sala || c.salaId;
        salasIds.push(c.salaId);
      });
      // Ordenar segundo a ordem oficial das salas
      var ordem = {};
      salasLista.forEach(function(s, idx){ ordem[s.id] = idx; });
      salasIds.sort(function(a, b){
        var oa = ordem[a] !== undefined ? ordem[a] : 9999;
        var ob = ordem[b] !== undefined ? ordem[b] : 9999;
        return oa - ob;
      });
    } else {
      var salaFiltro = document.getElementById('pc-filter-sala').value;
      if (salaFiltro && nomesPorId[salaFiltro]) salasIds.push(salaFiltro);
    }

    salasIds.forEach(function(sid){
      etiquetas.push({ nome: 'Mesa do professor', sub: nomesPorId[sid], url: pcUrlSala_(sid), grande: true });
    });
    if (etiquetas.length && lista.length) etiquetas.push({ quebra: true });
  }

  lista.forEach(function(c){
    etiquetas.push({ nome: c.nome, sub: c.sala, url: pcUrlComputador_(c.id) });
  });

  if (!etiquetas.length){ toast('Não há computadores para imprimir com estes filtros.'); return; }
  pcImprimirEtiquetas_(etiquetas);
});

document.getElementById('pc-mesa-gerar').addEventListener('click', function(){
  var err = document.getElementById('pc-mesa-error'); err.textContent = '';
  var salaId = document.getElementById('pc-mesa-sala').value;
  var sala = ((dashCache && dashCache.salas) || []).filter(function(s){ return s.id === salaId; })[0];
  if (!sala){ err.textContent = 'Escolhe a sala (cria-a primeiro em “Inventário”).'; return; }
  var url = pcUrlSala_(sala.id);
  var box = document.getElementById('pc-mesa-box');
  box.classList.add('open');
  box.innerHTML = '';
  try{ box.insertAdjacentHTML('afterbegin', pcQrSvg_(url, 6)); }catch(e){ box.textContent = 'Não foi possível gerar o QR.'; }
  var link = document.createElement('div'); link.className = 'link'; link.textContent = url; box.appendChild(link);
  var hint = document.createElement('p');
  hint.style.cssText = 'color:#1b2430;font-size:11px;margin-top:6px';
  hint.textContent = 'Imprime e cola na mesa do professor da ' + sala.nome + '.';
  box.appendChild(hint);
  var pr = document.createElement('button'); pr.type = 'button'; pr.className = 'btn'; pr.textContent = '🖨 Imprimir etiqueta';
  pr.addEventListener('click', function(){ pcImprimirEtiquetas_([{ nome: 'Mesa do professor', sub: sala.nome, url: url, grande: true }]); });
  box.appendChild(pr);
});

/* ============================================================
   ECRÃ DO POSTO DE TRABALHO (?pc=…)
   ============================================================ */
var pcState = { id: window.__PC_ID__ || '', info: null, pin: '', busy: false, sessao: null };

function pcHora_(iso){
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  var p = function(n){ return (n < 10 ? '0' : '') + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

function pcPintarDots_(){
  var i = document.getElementById('pc-pin-input');
  if (i) i.value = pcState.pin;
}

function pcBloquearTeclado_(b){
  pcState.busy = b;
  var i = document.getElementById('pc-pin-input'), bt = document.getElementById('pc-pin-submit');
  if (i) i.disabled = b;
  if (bt) bt.disabled = b;
  if (!b && i){ try{ i.focus(); }catch(e){} }
  var h = document.getElementById('pc-pin-hint');
  if (h) h.textContent = b ? 'A verificar…' : 'Introduz o teu PIN para começar.';
}

function pcBuildTeclado_(){
  var i = document.getElementById('pc-pin-input');
  if (!i || i.dataset.pronto) return;
  i.addEventListener('input', function(){
    var v = i.value.replace(/\D/g, '').slice(0, 8);
    if (v !== i.value) i.value = v;
    pcState.pin = v;
  });
  i.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); pcSubmeter_(); } });
  document.getElementById('pc-pin-submit').addEventListener('click', pcSubmeter_);
  i.dataset.pronto = '1';
}

function pcEstadoTexto_(info){
  var partes = [];
  if (info.semAulas) partes.push('Hoje não há aulas' + (info.semAulas.motivo ? ' (' + info.semAulas.motivo + ')' : '') + '.');
  if (info.periodo){
    var et = (info.periodo.etiquetas || []).join(' · ');
    partes.push((info.periodo.origem === 'clube' ? 'Clube em curso' : 'Aula em curso') + ' até ' + info.periodo.fim + (et ? ' (' + et + ')' : ''));
  } else if (info.aberta){
    partes.push('Sala aberta até ' + pcHora_(info.fimPrevisto));
  } else {
    partes.push('Sala fechada — pede a um professor ou ao coordenador do CTE para abrir.');
  }
  if (info.ocupadoPor) partes.push('Em uso por ' + info.ocupadoPor + '.');
  return partes.join(' ');
}

var PC_CACHE_KEY = 'cte-pc-cache-v1';
function loadPcCache_(id){
  try {
    var all = JSON.parse(localStorage.getItem(PC_CACHE_KEY) || '{}');
    var e = all && all[id];
    if (e && e.computador && e.savedAt && (Date.now() - e.savedAt < 7 * 86400000)) return e;
  } catch (err) {}
  return null;
}
function savePcCache_(id, comp){
  if (!id || !comp) return;
  try {
    var all = JSON.parse(localStorage.getItem(PC_CACHE_KEY) || '{}') || {};
    all[id] = { computador: comp, savedAt: Date.now() };
    localStorage.setItem(PC_CACHE_KEY, JSON.stringify(all));
  } catch (err) {}
}

function pcBoot_(){
  show('scr-pc');
  var cached = loadPcCache_(pcState.id);
  document.getElementById('pc-ok').classList.add('hidden');
  document.getElementById('pc-prof-bloco').classList.add('hidden');
  if (cached){
    document.getElementById('pc-nome').textContent = cached.computador.nome || 'Computador';
    document.getElementById('pc-sala-nome').textContent = cached.computador.sala || '';
    document.getElementById('pc-pin-bloco').classList.remove('hidden');
    document.getElementById('pc-erro').textContent = '';
    pcState.pin = '';
    pcPintarDots_();
    pcBuildTeclado_();
    pcBloquearTeclado_(false);
  } else {
    document.getElementById('pc-nome').textContent = 'A carregar…';
    document.getElementById('pc-sala-nome').textContent = '';
    document.getElementById('pc-pin-bloco').classList.add('hidden'); // só aparece depois de ler o posto
  }
  var est0 = document.getElementById('pc-estado'); est0.className = 'notice'; est0.textContent = 'A atualizar o estado da sala…';
  gsRunQ('api_pcInfo', pcState.id).then(function(info){
    if (!info || !info.ok){
      document.getElementById('pc-nome').textContent = 'Computador';
      var est = document.getElementById('pc-estado');
      est.className = 'notice late';
      est.textContent = (info && info.error === 'computador_nao_encontrado') ? 'Este QR não corresponde a nenhum computador conhecido.'
        : (info && info.error === 'modulo_inativo') ? 'O registo de utilização está desligado.'
        : 'Não foi possível ler este posto. Tenta outra vez.';
      document.getElementById('pc-pin-bloco').classList.add('hidden');
      document.getElementById('pc-ok').classList.add('hidden');
      if (typeof hexiUpdatePc_ === 'function') hexiUpdatePc_('alert', 'Não consegui confirmar este posto. Verifica se o QR é válido.');
      return;
    }
    pcState.info = info;
    savePcCache_(pcState.id, info.computador);
    document.getElementById('pc-nome').textContent = info.computador.nome;
    document.getElementById('pc-sala-nome').textContent = info.computador.sala || '';
    var est2 = document.getElementById('pc-estado');
    est2.textContent = pcEstadoTexto_(info);
    est2.className = 'notice' + ((!info.periodo && !info.aberta) ? ' late' : '');
    if (typeof hexiUpdatePc_ === 'function'){
      if (!info.periodo && !info.aberta) hexiUpdatePc_('attentive', 'A sala está fechada agora — pede a um professor para a abrir primeiro.');
      else if (info.ocupadoPor) hexiUpdatePc_('alert', 'Posto ocupado por ' + info.ocupadoPor + '. Se entrares, a sessão anterior termina.');
      else hexiUpdatePc_('welcome', 'Tudo pronto neste posto! Introduz o teu PIN pessoal para iniciar.');
    }
    document.getElementById('pc-ok').classList.add('hidden');
    if (!cached){
      document.getElementById('pc-pin-bloco').classList.remove('hidden');
      document.getElementById('pc-erro').textContent = '';
      pcState.pin = '';
      pcPintarDots_();
      pcBuildTeclado_();
      pcBloquearTeclado_(false);
    }
  }).catch(function(){
    if (!cached) document.getElementById('pc-nome').textContent = 'Computador';
    var est3 = document.getElementById('pc-estado');
    est3.className = 'notice late';
    est3.textContent = 'Erro de ligação. Tenta outra vez.';
    if (typeof hexiUpdatePc_ === 'function') hexiUpdatePc_('alert', 'Sem ligação ao servidor neste momento.');
  });
}

function pcSubmeter_(){
  if (pcState.busy) return;
  var pi = document.getElementById('pc-pin-input'); if (pi) pcState.pin = pi.value.replace(/\D/g, '');
  var erro = document.getElementById('pc-erro');
  erro.textContent = '';
  if (pcState.pin.length < 4){ erro.textContent = 'PIN demasiado curto.'; return; }
  var info = pcState.info || {};
  if (info.ocupadoPor && !confirm('Este computador está a ser usado por ' + info.ocupadoPor + '.\n\nContinuar? A sessão dessa pessoa termina.')) return;
  pcBloquearTeclado_(true);
  gsRun('api_pcAbrirSessao', pcState.id, pcState.pin, dispositivoId_()).then(function(res){
    avisoAtraso_(res);
    pcBloquearTeclado_(false);
    if (!res.ok){
      pcState.pin = ''; pcPintarDots_();
      if (res.locked){ erro.textContent = 'Demasiadas tentativas. Tenta daqui a ' + fmtEspera_(res.lockSeconds || 60) + '.'; return; }
      if (res.attemptsLeft){ erro.textContent = 'PIN não reconhecido. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.'; return; }
      var m = {
        sem_periodo: 'Esta sala está fechada. Pede a um professor ou ao coordenador do CTE para abrir a sala.',
        sem_janela: 'O período autorizado já terminou.',
        computador_indisponivel: 'Este computador está fora de serviço.',
        perfil_sem_sessao: 'Só os alunos registam a utilização do computador.',
        ocupado: 'O sistema está ocupado. Tenta outra vez.',
        modulo_inativo: 'O registo de utilização está desligado.'
      };
      erro.textContent = m[res.error] || 'Não foi possível iniciar a sessão.';
      return;
    }
    pcState.sessao = res.sessao;
    document.getElementById('pc-pin-bloco').classList.add('hidden');
    document.getElementById('pc-ok').classList.remove('hidden');
    document.getElementById('pc-ok-msg').textContent = res.renovada ? 'Sessão renovada.' : 'Sessão iniciada.';
    document.getElementById('pc-terminar').classList.remove('hidden');
    document.getElementById('pc-prof-nota').classList.add('hidden');
    document.getElementById('pc-prof-sair-ok').classList.add('hidden');
    var sub = 'Termina automaticamente às ' + pcHora_(res.sessao.fimPrevisto) + '.';
    if (res.encerradas && res.encerradas.length) sub += ' A tua sessão anterior noutro computador foi fechada.';
    document.getElementById('pc-ok-sub').textContent = sub;
    if (typeof hexiSetMood_ === 'function') hexiSetMood_(document.getElementById('pc-ok-hexi'), 'happy', true);
    playConfirmSound();
  }).catch(function(){
    pcBloquearTeclado_(false);
    erro.textContent = 'Erro de ligação. Tenta outra vez.';
  });
}

function pcTerminar_(){
  var btn = document.getElementById('pc-terminar');
  if (!pcState.pin){ pcBoot_(); return; }
  btn.disabled = true;
  gsRun('api_pcFecharSessao', pcState.id, pcState.pin, dispositivoId_()).then(function(){
    btn.disabled = false;
    pcState.pin = '';
    pcBoot_();
  }).catch(function(){ btn.disabled = false; });
}

document.getElementById('pc-terminar').addEventListener('click', pcTerminar_);

/* ---- professor: iniciar sessão em nome de um aluno ----
 * O professor lê o QR do computador, entra com o PIN e escolhe o aluno pelo nome.
 * A sessão abre exatamente como se o aluno tivesse introduzido o PIN (mesmas regras de horário).
 * Fica identificado 10 minutos neste dispositivo, para ler vários QR seguidos. */
var PCPROF_KEY = 'cte-pcprof';
var PCPROF_TTL_MS = 10 * 60 * 1000;
var pcProf = { token: '', nome: '', alunos: null, busy: false };

function pcProfGuardar_(){
  try{ localStorage.setItem(PCPROF_KEY, JSON.stringify({ token: pcProf.token, nome: pcProf.nome, exp: Date.now() + PCPROF_TTL_MS })); }catch(e){}
}
function pcProfLer_(){
  try{
    var o = JSON.parse(localStorage.getItem(PCPROF_KEY) || 'null');
    if (o && o.token && o.exp > Date.now()){ pcProf.token = o.token; pcProf.nome = o.nome || ''; return true; }
    localStorage.removeItem(PCPROF_KEY);
  }catch(e){}
  return false;
}
function pcProfLimpar_(){
  var t = pcProf.token;
  pcProf.token = ''; pcProf.nome = ''; pcProf.alunos = null;
  try{ localStorage.removeItem(PCPROF_KEY); }catch(e){}
  if (t) gsRunQ('api_pcProfLogout', t).catch(function(){});
}
// parte: 'login' | 'alunos' | null (volta ao PIN do aluno)
function pcProfMostrar_(parte){
  document.getElementById('pc-prof-bloco').classList.toggle('hidden', !parte);
  document.getElementById('pc-prof-login').classList.toggle('hidden', parte !== 'login');
  document.getElementById('pc-prof-alunos').classList.toggle('hidden', parte !== 'alunos');
  document.getElementById('pc-pin-bloco').classList.toggle('hidden', !!parte || !pcState.info);
  document.getElementById('pc-ok').classList.add('hidden');
  document.getElementById('pc-prof-erro').textContent = '';
  document.getElementById('pc-prof-erro2').textContent = '';
}
function pcProfAbrir_(){
  if (pcProf.token || pcProfLer_()) pcProfEntrar_();
  else {
    pcProfMostrar_('login');
    var i = document.getElementById('pc-prof-pin'); i.value = '';
    try{ i.focus(); }catch(e){}
  }
}
function pcProfExpirou_(){
  pcProfLimpar_();
  pcProfMostrar_('login');
  document.getElementById('pc-prof-erro').textContent = 'Sessão de professor expirada. Introduz o PIN outra vez.';
}
function pcProfEntrar_(){
  pcProfMostrar_('alunos');
  document.getElementById('pc-prof-quem').textContent = (pcProf.nome ? 'Professor: ' + pcProf.nome + '. ' : '') + 'Escolhe o aluno que vai usar este computador.';
  var s = document.getElementById('pc-prof-search'); s.value = '';
  if (pcProf.alunos){ pcProfRenderLista_(); try{ s.focus(); }catch(e){} return; }
  document.getElementById('pc-prof-lista').innerHTML = '<p class="muted">A carregar alunos…</p>';
  gsRunQ('api_pcProfAlunos', pcProf.token).then(function(res){
    if (!res || !res.ok){
      if (res && res.error === 'sessao_invalida'){ pcProfExpirou_(); return; }
      document.getElementById('pc-prof-lista').innerHTML = '';
      document.getElementById('pc-prof-erro2').textContent = 'Não foi possível carregar os alunos.';
      return;
    }
    pcProf.alunos = res.alunos || [];
    pcProfGuardar_();
    pcProfRenderLista_();
    try{ s.focus(); }catch(e){}
  }).catch(function(){
    document.getElementById('pc-prof-lista').innerHTML = '';
    document.getElementById('pc-prof-erro2').textContent = 'Erro de ligação. Tenta outra vez.';
  });
}
function pcProfRenderLista_(){
  var box = document.getElementById('pc-prof-lista');
  box.innerHTML = '';
  var termos = fold(document.getElementById('pc-prof-search').value).trim().split(/\s+/).filter(Boolean);
  var lista = (pcProf.alunos || []).filter(function(a){
    var n = fold(a.nome);
    return termos.every(function(t){ return n.indexOf(t) !== -1; });
  });
  var MAX = 40;
  lista.slice(0, MAX).forEach(function(a){
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'btn secondary pc-aluno';
    var n = document.createElement('span'); n.textContent = a.nome; b.appendChild(n);
    if (a.role === 'coordenador_junior'){ var s = document.createElement('small'); s.textContent = 'coord. júnior'; b.appendChild(s); }
    b.addEventListener('click', function(){ pcProfIniciar_(a); });
    box.appendChild(b);
  });
  var nota = document.createElement('p'); nota.className = 'muted';
  if (!lista.length) nota.textContent = (pcProf.alunos || []).length ? 'Nenhum aluno encontrado.' : 'Não há alunos registados.';
  else if (lista.length > MAX) nota.textContent = 'A mostrar ' + MAX + ' de ' + lista.length + '. Escreve mais letras do nome.';
  else nota.textContent = lista.length + ' aluno' + (lista.length === 1 ? '' : 's') + '.';
  box.appendChild(nota);
}
function pcProfLogin_(){
  if (pcProf.busy) return;
  var inp = document.getElementById('pc-prof-pin'), erro = document.getElementById('pc-prof-erro');
  var pin = inp.value.replace(/\D/g, '');
  erro.textContent = '';
  if (pin.length < 4){ erro.textContent = 'PIN demasiado curto.'; return; }
  pcProf.busy = true; inp.disabled = true; document.getElementById('pc-prof-pin-submit').disabled = true;
  function livre(){ pcProf.busy = false; inp.disabled = false; document.getElementById('pc-prof-pin-submit').disabled = false; }
  gsRun('api_pcProfLogin', pcState.id, pin, dispositivoId_()).then(function(res){
    avisoAtraso_(res);
    livre();
    if (!res.ok){
      inp.value = '';
      if (res.locked){ erro.textContent = 'Demasiadas tentativas. Tenta daqui a ' + fmtEspera_(res.lockSeconds || 60) + '.'; return; }
      if (res.inativo){ erro.textContent = 'Este utilizador está desativado.'; return; }
      if (res.error === 'perfil_sem_permissao'){ erro.textContent = 'Só professores e a coordenação do CTE podem iniciar sessões em nome de alunos.'; return; }
      if (res.attemptsLeft){ erro.textContent = 'PIN não reconhecido. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.'; return; }
      erro.textContent = 'Não foi possível entrar.';
      return;
    }
    inp.value = '';
    pcProf.token = res.token; pcProf.nome = res.nome || ''; pcProf.alunos = null;
    pcProfGuardar_();
    pcProfEntrar_();
  }).catch(function(){ livre(); erro.textContent = 'Erro de ligação. Tenta outra vez.'; });
}
function pcProfIniciar_(a){
  if (pcProf.busy) return;
  var info = pcState.info || {};
  var pcNome = info.computador ? info.computador.nome : 'este computador';
  var aviso = 'Iniciar a sessão de ' + a.nome + ' em ' + pcNome + '?';
  if (info.ocupadoPor) aviso += '\n\nAtenção: o computador está a ser usado por ' + info.ocupadoPor + '. Essa sessão termina.';
  if (!confirm(aviso)) return;
  var erro = document.getElementById('pc-prof-erro2');
  erro.textContent = '';
  pcProf.busy = true;
  gsRun('api_pcProfAbrirSessao', pcProf.token, pcState.id, a.id).then(function(res){
    pcProf.busy = false;
    if (!res.ok){
      if (res.error === 'sessao_invalida'){ pcProfExpirou_(); return; }
      if (res.error === 'aluno_nao_encontrado'){ pcProf.alunos = null; pcProfEntrar_(); document.getElementById('pc-prof-erro2').textContent = 'Esse aluno já não está disponível. Lista atualizada.'; return; }
      var m = {
        sem_periodo: 'Esta sala está fechada. Abre-a primeiro pelo QR da mesa do professor.',
        sem_janela: 'O período autorizado já terminou.',
        computador_indisponivel: 'Este computador está fora de serviço.',
        ocupado: 'O sistema está ocupado. Tenta outra vez.',
        modulo_inativo: 'O registo de utilização está desligado.'
      };
      erro.textContent = m[res.error] || 'Não foi possível iniciar a sessão.';
      return;
    }
    pcProfGuardar_();
    document.getElementById('pc-prof-bloco').classList.add('hidden');
    document.getElementById('pc-pin-bloco').classList.add('hidden');
    document.getElementById('pc-ok').classList.remove('hidden');
    document.getElementById('pc-ok-msg').textContent = 'Sessão de ' + a.nome + ' iniciada.';
    var sub = 'Termina automaticamente às ' + pcHora_(res.sessao.fimPrevisto) + '.';
    if (res.encerradas && res.encerradas.length) sub += ' Uma sessão anterior foi fechada.';
    document.getElementById('pc-ok-sub').textContent = sub;
    document.getElementById('pc-terminar').classList.add('hidden');
    document.getElementById('pc-prof-nota').classList.remove('hidden');
    document.getElementById('pc-prof-sair-ok').classList.remove('hidden');
    if (typeof hexiSetMood_ === 'function') hexiSetMood_(document.getElementById('pc-ok-hexi'), 'happy', true);
    playConfirmSound();
  }).catch(function(){ pcProf.busy = false; erro.textContent = 'Erro de ligação. Confirma se a sessão abriu antes de repetir.'; });
}
function pcProfSair_(){
  pcProfLimpar_();
  pcBoot_();
}
document.getElementById('pc-prof-abrir').addEventListener('click', pcProfAbrir_);
document.getElementById('pc-prof-pin-submit').addEventListener('click', pcProfLogin_);
document.getElementById('pc-prof-pin').addEventListener('input', function(){
  var v = this.value.replace(/\D/g, '').slice(0, 8);
  if (v !== this.value) this.value = v;
});
document.getElementById('pc-prof-pin').addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); pcProfLogin_(); } });
document.getElementById('pc-prof-search').addEventListener('input', pcProfRenderLista_);
document.getElementById('pc-prof-voltar').addEventListener('click', function(){ pcProfMostrar_(null); });
document.getElementById('pc-prof-sair').addEventListener('click', pcProfSair_);
document.getElementById('pc-prof-sair-ok').addEventListener('click', pcProfSair_);

/* ============================================================
   ECRÃ DA MESA DO PROFESSOR (?sala=…)
   ============================================================ */
var salaState = { id: window.__SALA_ID__ || '', info: null, pin: '', token: '', busy: false, login: null };

function salaPintarDots_(){
  var i = document.getElementById('sala-pin-input');
  if (i) i.value = salaState.pin;
}

function salaBuildTeclado_(){
  var i = document.getElementById('sala-pin-input');
  if (!i || i.dataset.pronto) return;
  i.addEventListener('input', function(){
    var v = i.value.replace(/\D/g, '').slice(0, 8);
    if (v !== i.value) i.value = v;
    salaState.pin = v;
  });
  i.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); salaSubmeter_(); } });
  document.getElementById('sala-pin-submit').addEventListener('click', salaSubmeter_);
  i.dataset.pronto = '1';
}

var SALA_MOTIVOS_TXT = {
  aula_em_curso: 'Há uma aula a decorrer nesta sala — não é preciso abrir.',
  fora_do_horario: 'Fora do horário permitido para o teu perfil.',
  fora_do_clube: 'Os coordenadores júnior só abrem a sala durante clubes/oficinas.',
  fim_de_semana: 'Ao fim de semana só a coordenação do CTE abre a sala.',
  sem_janela: 'Já não há tempo útil para abrir a sala.',
  sem_permissao: 'O teu perfil não pode abrir salas.',
  modulo_inativo: 'O módulo está desligado.'
};

function salaEstadoTexto_(info){
  var p = [];
  if (info.semAulas) p.push('Hoje não há aulas' + (info.semAulas.motivo ? ' (' + info.semAulas.motivo + ')' : '') + '.');
  if (info.aberta){
    p.push('Aberta por ' + (info.abertura.por || '—') + (info.abertura.motivo ? ' (' + info.abertura.motivo + ')' : '') +
      ' até ' + pcHora_(info.abertura.fimPrevisto) + '.');
  } else if (info.periodo){
    var et = (info.periodo.etiquetas || []).join(' · ');
    p.push((info.periodo.origem === 'clube' ? 'Clube em curso' : 'Aula em curso') + ' até ' + info.periodo.fim + (et ? ' (' + et + ')' : '') + '.');
  } else {
    p.push('Sala fechada.');
  }
  return p.join(' ');
}

// Sessões ativas da sala: uma linha por computador (quem está a usar, desde quando e até quando).
function salaSessoesPintar_(info){
  var bloco = document.getElementById('sala-sessoes');
  var corpo = document.querySelector('#sala-sessoes-tabela tbody');
  var titulo = document.getElementById('sala-sessoes-titulo');
  if (!bloco || !corpo || !titulo) return;
  var lista = ((info && info.sessoes) || []).slice().sort(function(a, b){
    return String(a.computador || '').localeCompare(String(b.computador || ''), 'pt', { numeric: true });
  });
  titulo.textContent = 'Computadores em uso' + (lista.length ? ' (' + lista.length + ')' : '');
  corpo.innerHTML = '';
  if (!lista.length){
    var vazia = document.createElement('tr');
    var cel = document.createElement('td');
    cel.colSpan = 4; cel.className = 'sala-vazio'; cel.textContent = 'Nenhum computador em uso nesta sala.';
    vazia.appendChild(cel); corpo.appendChild(vazia);
  } else {
    lista.forEach(function(s){
      var tr = document.createElement('tr');
      [s.computador || '—', s.aluno || '—', salaHora_(s.inicio), salaHora_(s.fimPrevisto)].forEach(function(v, i){
        var td = document.createElement('td');
        td.textContent = v;
        if (i > 1) td.className = 'muted';
        tr.appendChild(td);
      });
      corpo.appendChild(tr);
    });
  }
  bloco.classList.remove('hidden');
}

// Hora curta (HH:MM) de um instante ISO; '—' quando o servidor ainda não envia o campo.
function salaHora_(iso){
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  var p = function(n){ return (n < 10 ? '0' : '') + n; };
  return p(d.getHours()) + ':' + p(d.getMinutes());
}

function salaSwitchView_(view){
  salaState.currentTab = view;
  var viewMob = document.getElementById('sala-view-mob');
  var viewMesa = document.getElementById('sala-view-mesa');
  var tag = document.getElementById('sala-tag');
  if (view === 'mesa'){
    if (viewMob) viewMob.classList.add('hidden');
    if (viewMesa) viewMesa.classList.remove('hidden');
    if (tag) tag.textContent = 'mesa do professor';
    if (typeof hexiUpdateSala_ === 'function') hexiUpdateSala_('attentive', 'Acompanha os computadores ativos ou usa o teu PIN para abrir/fechar a sala.');
    var si = document.getElementById('sala-pin-input');
    if (si && si.focus) { try { si.focus(); } catch (e) {} }
  } else {
    if (viewMob) viewMob.classList.remove('hidden');
    if (viewMesa) viewMesa.classList.add('hidden');
    if (tag) tag.textContent = 'mobiliário da sala';
    if (typeof hexiUpdateSala_ === 'function') hexiUpdateSala_('idle', 'Consulta aqui o mobiliário e o estado registado nesta sala.');
  }
}

function salaPintarMobiliario_(lista, nomeSala){
  var tb = document.querySelector('#sala-mob-tabela tbody');
  var vazio = document.getElementById('sala-mob-vazio');
  var sub = document.getElementById('sala-mob-sub');
  if (!tb) return;
  tb.innerHTML = '';
  var itens = (lista || []).slice().sort(function(a, b){
    return String(a.nome || '').localeCompare(String(b.nome || ''), 'pt', { numeric: true });
  });
  if (sub){
    var totalQtd = itens.reduce(function(s, x){ return s + (Number(x.quantidade) || 0); }, 0);
    sub.textContent = itens.length
      ? (itens.length + (itens.length === 1 ? ' registo de mobiliário' : ' registos de mobiliário') + ' (' + totalQtd + ' unidades no total)')
      : 'Sem mobiliário registado nesta sala.';
  }
  if (!itens.length){
    if (vazio) { vazio.textContent = 'Nenhum mobiliário registado nesta sala.'; vazio.classList.remove('hidden'); }
    return;
  }
  if (vazio) vazio.classList.add('hidden');
  itens.forEach(function(m){
    var tr = document.createElement('tr');

    var tdNome = document.createElement('td');
    tdNome.setAttribute('data-label', 'Móvel / Equipamento');
    var strong = document.createElement('strong');
    strong.textContent = m.nome || '—';
    tdNome.appendChild(strong);
    tr.appendChild(tdNome);

    var tdQtd = document.createElement('td');
    tdQtd.setAttribute('data-label', 'Qtd');
    tdQtd.textContent = fmtQty(m.quantidade);
    tr.appendChild(tdQtd);

    var tdEstado = document.createElement('td');
    tdEstado.setAttribute('data-label', 'Estado');
    var badge = document.createElement('span');
    var estKey = String(m.estado || 'bom').toLowerCase();
    var cls = estKey === 'mau' ? 'badge low' : (estKey === 'razoavel' ? 'badge mob-razoavel' : 'badge cat');
    badge.className = cls;
    badge.textContent = (typeof MOB_LABELS !== 'undefined' && MOB_LABELS[estKey]) ? MOB_LABELS[estKey] : (m.estado || 'Bom');
    tdEstado.appendChild(badge);
    tr.appendChild(tdEstado);

    var tdNotas = document.createElement('td');
    tdNotas.setAttribute('data-label', 'Notas');
    tdNotas.className = 'muted';
    tdNotas.textContent = m.notas ? m.notas : '—';
    tr.appendChild(tdNotas);

    tb.appendChild(tr);
  });
}

var SALA_CACHE_KEY = 'cte-sala-cache-v1';
function loadSalaCache_(id){
  try {
    var all = JSON.parse(localStorage.getItem(SALA_CACHE_KEY) || '{}');
    var e = all && all[id];
    if (e && e.sala && e.savedAt && (Date.now() - e.savedAt < 7 * 86400000)) return e;
  } catch (err) {}
  return null;
}
function saveSalaCache_(id, sala, mobiliario){
  if (!id || !sala) return;
  try {
    var all = JSON.parse(localStorage.getItem(SALA_CACHE_KEY) || '{}') || {};
    var prev = all[id] || {};
    all[id] = {
      sala: sala,
      mobiliario: Array.isArray(mobiliario) ? mobiliario : (prev.mobiliario || []),
      savedAt: Date.now()
    };
    localStorage.setItem(SALA_CACHE_KEY, JSON.stringify(all));
  } catch (err) {}
}

function salaBoot_(){
  show('scr-sala');
  salaState.id = window.__SALA_ID__ || '';
  salaState.pin = '';
  salaState.token = '';
  document.getElementById('sala-form').classList.add('hidden');
  document.getElementById('sala-ok').classList.add('hidden');
  document.getElementById('sala-sessoes').classList.add('hidden');
  document.getElementById('sala-erro').textContent = '';

  var qMesa = window.__IS_MESA__ || (_QS && _QS.get('mesa') === '1');
  salaSwitchView_(qMesa ? 'mesa' : 'mob');

  var cached = loadSalaCache_(salaState.id);
  if (cached){
    document.getElementById('sala-nome').textContent = cached.sala.nome || 'Sala';
    if (Array.isArray(cached.mobiliario) && cached.mobiliario.length){
      salaPintarMobiliario_(cached.mobiliario, cached.sala.nome || '');
    }
    if (qMesa){
      document.getElementById('sala-pin-bloco').classList.remove('hidden');
      salaPintarDots_();
      salaBuildTeclado_();
      salaState.busy = false;
    } else {
      document.getElementById('sala-pin-bloco').classList.add('hidden');
    }
  } else {
    document.getElementById('sala-nome').textContent = 'A carregar…';
    document.getElementById('sala-pin-bloco').classList.add('hidden'); // só aparece depois de ler a sala
  }
  var est0 = document.getElementById('sala-estado'); est0.className = 'notice'; est0.textContent = 'A atualizar o estado da sala…';

  gsRunQ('api_salaInfo', salaState.id, qMesa ? '' : 'mob').then(function(info){
    if (!info || !info.ok){
      document.getElementById('sala-nome').textContent = 'Sala';
      var errTxt = 'Não foi possível ler a sala.';
      if (info && info.error === 'sala_invalida') errTxt = 'Este QR não corresponde a nenhuma sala.';
      else if (info && info.error === 'modulo_inativo') errTxt = 'O módulo de salas e computadores está desativado nas Definições da administração.';
      document.getElementById('sala-estado').textContent = errTxt;
      document.getElementById('sala-estado').className = 'notice late';
      var sub = document.getElementById('sala-mob-sub');
      if (sub) sub.textContent = errTxt;
      var vazio = document.getElementById('sala-mob-vazio');
      if (vazio) { vazio.textContent = errTxt; vazio.classList.remove('hidden'); }
      document.getElementById('sala-pin-bloco').classList.add('hidden');
      document.getElementById('sala-sessoes').classList.add('hidden');
      if (typeof hexiUpdateSala_ === 'function') hexiUpdateSala_('alert', errTxt);
      return;
    }
    salaState.info = info;
    if (info.sala) saveSalaCache_(salaState.id, info.sala, info.mobiliario);
    document.getElementById('sala-nome').textContent = (info.sala && info.sala.nome) ? info.sala.nome : 'Sala';

    if (Array.isArray(info.mobiliario)){
      salaPintarMobiliario_(info.mobiliario, info.sala ? info.sala.nome : '');
    }

    if (info.modo !== 'mob'){
      var est = document.getElementById('sala-estado');
      est.textContent = salaEstadoTexto_(info);
      est.className = 'notice' + (info.aberta ? '' : ' late');
      salaSessoesPintar_(info);
      if (typeof hexiUpdateSala_ === 'function'){
        var nSess = (info.sessoes && info.sessoes.length) || 0;
        if (info.aberta) hexiUpdateSala_('welcome', 'Sala aberta até às ' + pcHora_(info.abertura.fimPrevisto) + (nSess ? (' · ' + nSess + ' PC(s) em uso.') : '.'));
        else if (info.periodo) hexiUpdateSala_('attentive', 'Aula ou clube em curso' + (nSess ? (' · ' + nSess + ' PC(s) em uso.') : '.'));
        else hexiUpdateSala_('attentive', 'Sala fechada de momento. Introduz o teu PIN para a abrir.');
      }
      if (!cached || !qMesa){
        document.getElementById('sala-pin-bloco').classList.remove('hidden');
        salaPintarDots_();
        salaBuildTeclado_();
        salaState.busy = false;
      }
      if (salaState.currentTab === 'mesa' && !cached){
        var si = document.getElementById('sala-pin-input');
        if (si && si.focus) { try { si.focus(); } catch (e) {} }
      }
    } else if (typeof hexiUpdateSala_ === 'function'){
      var qtdMob = Array.isArray(info.mobiliario) ? info.mobiliario.length : 0;
      hexiUpdateSala_(qtdMob ? 'happy' : 'empty', qtdMob ? (qtdMob + ' registo(s) de mobiliário nesta sala.') : 'Ainda não há mobiliário registado nesta sala.');
    }
  }).catch(function(){
    if (!cached) document.getElementById('sala-nome').textContent = 'Sala';
    document.getElementById('sala-estado').textContent = 'Erro de ligação.';
    document.getElementById('sala-estado').className = 'notice late';
    var sub = document.getElementById('sala-mob-sub');
    if (sub && !cached) sub.textContent = 'Erro de ligação ao servidor.';
    if (typeof hexiUpdateSala_ === 'function') hexiUpdateSala_('alert', 'Erro de ligação ao servidor.');
  });
}

function salaSubmeter_(){
  if (salaState.busy) return;
  var si = document.getElementById('sala-pin-input'); if (si) salaState.pin = si.value.replace(/\D/g, '');
  var erro = document.getElementById('sala-erro');
  erro.textContent = '';
  if (salaState.pin.length < 4){ erro.textContent = 'PIN demasiado curto.'; return; }
  salaState.busy = true;
  gsRun('api_salaLogin', salaState.id, salaState.pin, dispositivoId_()).then(function(res){
    avisoAtraso_(res);
    salaState.busy = false;
    if (!res.ok){
      salaState.pin = ''; salaPintarDots_();
      if (res.locked){ erro.textContent = 'Demasiadas tentativas. Tenta daqui a ' + fmtEspera_(res.lockSeconds || 60) + '.'; return; }
      if (res.attemptsLeft){ erro.textContent = 'PIN não reconhecido. Restam ' + res.attemptsLeft + ' tentativa' + (res.attemptsLeft === 1 ? '' : 's') + '.'; return; }
      erro.textContent = 'Não foi possível entrar.';
      return;
    }
    salaState.token = res.token;
    salaState.login = res;
    var info = salaState.info || {};
    var pode = res.podeAbrir;
    var aberta = !!(info.aberta);
    if (!pode && !aberta){
      erro.textContent = SALA_MOTIVOS_TXT[res.motivo] || 'Não podes abrir a sala agora.';
      salaState.pin = ''; salaPintarDots_();
      return;
    }
    document.getElementById('sala-pin-bloco').classList.add('hidden');
    document.getElementById('sala-form').classList.remove('hidden');
    document.getElementById('sala-form-erro').textContent = '';

    // lista de motivos
    var sel = document.getElementById('sala-motivo');
    sel.innerHTML = '';
    (info.motivos || []).forEach(function(m){ var o = document.createElement('option'); o.value = m; o.textContent = m; sel.appendChild(o); });

    // horas de fecho: de 15 em 15 min, do próximo quarto de hora até ao limite
    var selH = document.getElementById('sala-fecho');
    selH.innerHTML = '';
    var agora = pcMinutos_(res.agoraLocal);
    var max = pcMinutos_(res.fimMaximo);
    var marcado = false;
    function addHora(min){
      var o = document.createElement('option');
      o.value = pcHHMM_(min); o.textContent = pcHHMM_(min);
      if (!marcado && min >= agora + 60){ o.selected = true; marcado = true; }
      selH.appendChild(o);
    }
    for (var t = Math.ceil((agora + 1) / 15) * 15; t <= max; t += 15) addHora(t);
    // O limite pode não cair num quarto de hora (ex.: 23:59) — acrescenta-o.
    if (!selH.options.length || pcMinutos_(selH.options[selH.options.length - 1].value) < max) addHora(max);
    if (!marcado) selH.options[selH.options.length - 1].selected = true;

    document.getElementById('sala-abrir').classList.toggle('hidden', !pode);
    document.getElementById('sala-fechar').classList.toggle('hidden', !aberta);
    document.getElementById('sala-form-info').textContent = aberta
      ? 'A sala já está aberta. Podes fechá-la agora ou substituir a abertura.'
      : 'Podes abrir até às ' + res.fimMaximo + '.';
  }).catch(function(){
    salaState.busy = false;
    erro.textContent = 'Erro de ligação. Tenta outra vez.';
  });
}

function pcMinutos_(h){ var m = /^(\d{1,2}):(\d{2})$/.exec(String(h || '')); return m ? (Number(m[1]) * 60 + Number(m[2])) : 0; }
function pcHHMM_(min){ var p = function(n){ return (n < 10 ? '0' : '') + n; }; return p(Math.floor(min / 60)) + ':' + p(min % 60); }

function salaAbrir_(){
  var btn = document.getElementById('sala-abrir');
  var erro = document.getElementById('sala-form-erro');
  erro.textContent = '';
  btn.disabled = true;
  var motivo = document.getElementById('sala-motivo').value;
  var fecho = document.getElementById('sala-fecho').value;
  gsRun('api_salaAbrir', salaState.token, motivo, fecho).then(function(res){
    btn.disabled = false;
    if (!res.ok){
      var m = {
        motivo_em_falta: 'Escolhe o motivo.',
        motivo_invalido: 'Motivo inválido.',
        fecho_no_passado: 'A hora de fecho já passou.',
        fecho_demasiado_tarde: 'A hora de fecho é depois do limite' + (res.fimMaximo ? ' (' + res.fimMaximo + ')' : '') + '.',
        aula_em_curso: 'Há uma aula a decorrer — a sala já está em utilização.',
        fora_do_horario: 'Fora do horário permitido.',
        fora_do_clube: 'Só durante clubes/oficinas.',
        sem_permissao: 'O teu perfil não pode abrir salas.',
        sessao_invalida: 'Sessão expirada. Introduz o PIN outra vez.',
        ocupado: 'O sistema está ocupado. Tenta outra vez.'
      };
      erro.textContent = m[res.error] || 'Não foi possível abrir a sala.';
      if (res.error === 'sessao_invalida') salaBoot_();
      return;
    }
    document.getElementById('sala-form').classList.add('hidden');
    document.getElementById('sala-ok').classList.remove('hidden');
    document.getElementById('sala-ok-msg').textContent = 'Sala aberta.';
    document.getElementById('sala-ok-sub').textContent = res.abertura.motivo + ' · fecha às ' + pcHora_(res.abertura.fimPrevisto) + '. Podes fechar antes, voltando a ler este QR.';
    if (typeof hexiSetMood_ === 'function') hexiSetMood_(document.getElementById('sala-ok-hexi'), 'happy', true);
    playConfirmSound();
  }).catch(function(){ btn.disabled = false; erro.textContent = 'Erro de ligação. Tenta outra vez.'; });
}

function salaFechar_(){
  var btn = document.getElementById('sala-fechar');
  var erro = document.getElementById('sala-form-erro');
  erro.textContent = '';
  if (!confirm('Fechar a sala agora? As sessões ativas terminam.')) return;
  btn.disabled = true;
  gsRun('api_salaFechar', salaState.token).then(function(res){
    btn.disabled = false;
    if (!res.ok){
      erro.textContent = res.error === 'sem_permissao_fechar' ? 'Só quem abriu a sala (ou a coordenação) a pode fechar.'
        : res.error === 'sem_abertura' ? 'A sala já não está aberta.' : 'Não foi possível fechar.';
      return;
    }
    document.getElementById('sala-form').classList.add('hidden');
    document.getElementById('sala-ok').classList.remove('hidden');
    document.getElementById('sala-ok-msg').textContent = 'Sala fechada.';
    document.getElementById('sala-ok-sub').textContent = res.sessoesFechadas
      ? res.sessoesFechadas + ' sessão(ões) terminada(s).'
      : 'Não havia sessões ativas.';
    if (typeof hexiSetMood_ === 'function') hexiSetMood_(document.getElementById('sala-ok-hexi'), 'attentive', true);
  }).catch(function(){ btn.disabled = false; erro.textContent = 'Erro de ligação. Tenta outra vez.'; });
}

document.getElementById('sala-abrir').addEventListener('click', salaAbrir_);
document.getElementById('sala-fechar').addEventListener('click', salaFechar_);
document.getElementById('sala-voltar').addEventListener('click', salaBoot_);

/* ============================================================
   REPORTAR BUGS — disponível em todos os ecrãs
   ============================================================ */
function bugVisivel_(id){
  var el = document.getElementById(id);
  return !!(el && !el.classList.contains('hidden'));
}
function bugTabLabel_(rootSel, panelPrefix){
  var p = document.querySelector(rootSel + ' .panel.active');
  if (!p) return '';
  var tab = p.id.replace(panelPrefix, '');
  var b = document.querySelector(rootSel + ' .tab-btn[data-tab="' + tab + '"]');
  var label = b ? (b.dataset.label || b.textContent.trim()) : '';
  var sub = p.getAttribute('data-sub-active');
  if (label && sub && subIds_(p).length > 1) label += ' · ' + subLabel_(p, sub);
  return label;
}
function bugOrigem_(){
  if (window.__IS_ADMIN__){
    if (bugVisivel_('scr-admin-setup')) return 'Administração · primeira configuração';
    if (bugVisivel_('scr-admin-login')) return 'Administração · entrar';
    return 'Administração · ' + (bugTabLabel_('#admin-root', 'tab-') || 'painel');
  }
  if (window.__IS_PROF__){
    if (!bugVisivel_('scr-prof-dash')) return 'Área do professor · entrar';
    return 'Área do professor · ' + (bugTabLabel_('#prof-root', 'ptab-') || 'início');
  }
  if (window.__PC_ID__){
    var pc = pcState && pcState.info && pcState.info.computador;
    var nomePc = pc ? pc.nome : (pcState && pcState.id) || 'posto';
    var salaPc = pc && pc.sala ? ' · ' + pc.sala : '';
    return 'Posto de trabalho · ' + nomePc + salaPc + (bugVisivel_('pc-ok') ? ' · sessão aberta' : '');
  }
  if (window.__SALA_ID__){
    var sl = salaState && salaState.info && salaState.info.sala;
    var nomeSala = sl ? sl.nome : (salaState && salaState.id) || 'sala';
    return (salaState && salaState.currentTab === 'mesa' ? 'Mesa do professor · ' : 'Mobiliário da sala · ') + nomeSala;
  }
  var cab = (kioskState && (kioskState.cabLabel || (kioskState.cabinet && (kioskState.cabinet.nome + ' — ' + kioskState.cabinet.sala)))) || '';
  if (bugVisivel_('scr-picker')) return 'Quiosque · escolher valência';
  if (bugVisivel_('scr-pin')) return 'Quiosque · identificação' + (cab ? ' · ' + cab : '');
  if (bugVisivel_('scr-kiosk')) return 'Quiosque · valência' + (cab ? ' · ' + cab : '');
  if (bugVisivel_('scr-done')) return 'Quiosque · confirmação' + (cab ? ' · ' + cab : '');
  return 'Quiosque';
}
// Traduz o "user agent" para palavras normais: "Chrome 157, em Windows 10 ou 11 (computador)".
function bugNavegador_(){
  var ua = String(navigator.userAgent || '');
  if (!ua) return '—';
  var m, nome = 'Browser desconhecido', ver = '';
  if ((m = /Edg(?:e|A|iOS)?\/(\d+)/.exec(ua))){ nome = 'Microsoft Edge'; ver = m[1]; }
  else if ((m = /OPR\/(\d+)/.exec(ua))){ nome = 'Opera'; ver = m[1]; }
  else if ((m = /SamsungBrowser\/(\d+)/.exec(ua))){ nome = 'Samsung Internet'; ver = m[1]; }
  else if ((m = /(?:Firefox|FxiOS)\/(\d+)/.exec(ua))){ nome = 'Firefox'; ver = m[1]; }
  else if ((m = /(?:Chrome|CriOS)\/(\d+)/.exec(ua))){ nome = 'Chrome'; ver = m[1]; }
  else if ((m = /Version\/(\d+).*Safari/.exec(ua))){ nome = 'Safari'; ver = m[1]; }
  var so = 'sistema desconhecido';
  if (/Windows NT 10\.0/.test(ua)) so = 'Windows 10 ou 11';
  else if (/Windows NT/.test(ua)) so = 'Windows (versão antiga)';
  else if ((m = /Android (\d+)/.exec(ua))) so = 'Android ' + m[1];
  else if (/Android/.test(ua)) so = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) so = 'iOS (Apple)';
  else if (/Mac OS X/.test(ua)) so = 'macOS (Mac)';
  else if (/CrOS/.test(ua)) so = 'Chromebook';
  else if (/Linux/.test(ua)) so = 'Linux';
  var tipo = /iPad|Tablet/i.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet'
    : (/Mobi|iPhone|iPod|Android/.test(ua) ? 'telemóvel' : 'computador');
  return nome + (ver ? ' ' + ver : '') + ', em ' + so + ' (' + tipo + ')';
}
function bugContexto_(){
  return [
    'Endereço: ' + location.origin + location.pathname + location.search,
    'Ecrã: ' + bugOrigem_(),
    'Browser: ' + bugNavegador_(),
    'Detalhe técnico: ' + (navigator.userAgent || '—'),
    'Idioma: ' + (navigator.language || '—'),
    'Janela: ' + window.innerWidth + '×' + window.innerHeight + ' (densidade ' + (window.devicePixelRatio || 1) + 'x)',
    'Tema: ' + currentTheme(),
    'Hora local: ' + new Date().toLocaleString('pt-PT')
  ].join('\n');
}
function bugSessao_(){
  return {
    adminToken: (typeof adminState !== 'undefined' && adminState.token) || '',
    profToken: (typeof profState !== 'undefined' && profState.token) || '',
    kioskToken: (typeof kioskState !== 'undefined' && kioskState.token) || '',
    deviceId: dispositivoId_()
  };
}

var bugLastFocus = null;
var bugPedidoId = '';
function bugHexi_(mood, text, isErr){
  var bar = document.getElementById('bug-hexi-mini');
  var av = document.getElementById('bug-hexi-avatar');
  var p = document.getElementById('bug-hexi-text');
  if (bar) bar.classList.toggle('is-err', !!isErr);
  if (av && typeof hexiSetMood_ === 'function') hexiSetMood_(av, mood || 'attentive', !!isErr);
  if (p && text) p.textContent = text;
}
function bugAbrir_(){
  if (typeof hexiCloseHelp_ === 'function') hexiCloseHelp_();
  // Em browsers que não focam botões ao clicar (ex.: Safari), o foco fica no body:
  // guarda o botão flutuante de ajuda, para o devolver ao fechar.
  bugLastFocus = (document.activeElement && document.activeElement !== document.body && document.activeElement.id !== 'bug-fab')
    ? document.activeElement
    : (document.getElementById('hexi-fab') || document.getElementById('bug-fab'));
  bugPedidoId = newClientId_();
  document.getElementById('bug-error').textContent = '';
  bugHexi_('attentive', 'Conta-me o que falhou — registo o ecrã atual automaticamente para ajudar a resolver depressa.', false);
  iosMorphOpen_(document.getElementById('bug-modal'));
  document.body.classList.add('em-modal-open');
  var t = document.getElementById('bug-msg');
  if (t && t.focus) t.focus();
}
function bugFechar_(){
  var modal = document.getElementById('bug-modal');
  var terminado = !document.getElementById('bug-success').classList.contains('hidden');
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, function(){
    if (terminado) bugReset_();
    if (bugLastFocus && bugLastFocus.focus){ try{ bugLastFocus.focus(); }catch(e){} }
  }, 240);
}
function bugReset_(){
  document.getElementById('bug-msg').value = '';
  document.getElementById('bug-contacto').value = '';
  document.getElementById('bug-sev').value = 'media';
  document.getElementById('bug-error').textContent = '';
  document.getElementById('bug-success-ref').textContent = '';
  document.getElementById('bug-success').classList.add('hidden');
  document.getElementById('bug-form-wrap').classList.remove('hidden');
  bugHexi_('attentive', 'Conta-me o que falhou — registo o ecrã atual automaticamente para ajudar a resolver depressa.', false);
  var btn = document.getElementById('bug-send'); btn.disabled = false; btn.textContent = 'Enviar relatório';
}
function bugEnviar_(){
  var btn = document.getElementById('bug-send');
  var err = document.getElementById('bug-error');
  var msg = document.getElementById('bug-msg').value.trim();
  err.textContent = '';
  if (msg.length < 10){
    err.textContent = 'Descreve o problema com pelo menos 10 carateres.';
    bugHexi_('alert', 'Preciso de pelo menos 10 carateres para perceber bem o que aconteceu.', true);
    document.getElementById('bug-msg').focus();
    return;
  }
  btn.disabled = true; btn.textContent = 'A enviar…';
  bugHexi_('attentive', 'A enviar o relatório para a coordenação…', false);
  var dados = {
    pedidoId: bugPedidoId,
    mensagem: msg,
    severidade: document.getElementById('bug-sev').value,
    contacto: document.getElementById('bug-contacto').value.trim(),
    origem: bugOrigem_(),
    contexto: bugContexto_()
  };
  gsRun('api_reportBug', dados, bugSessao_()).then(function(res){
    btn.disabled = false; btn.textContent = 'Enviar relatório';
    if (!res || !res.ok){
      err.textContent = (res && res.error === 'mensagem_curta') ? 'Descreve o problema com pelo menos 10 carateres.'
        : (res && res.error === 'demasiado_rapido') ? 'Foram enviados demasiados relatórios nos últimos segundos. Tenta daqui a um minuto.'
        : 'Não foi possível enviar o relatório. Tenta outra vez.';
      bugHexi_('alert', 'Não consegui enviar agora — verifica a mensagem e tenta outra vez.', true);
      return;
    }
    document.getElementById('bug-form-wrap').classList.add('hidden');
    document.getElementById('bug-success').classList.remove('hidden');
    document.getElementById('bug-success-ref').textContent = res.duplicado ? 'Este relatório já tinha sido recebido.' : '';
    var okHx = document.getElementById('bug-ok-hexi');
    if (okHx && typeof hexiSetMood_ === 'function') hexiSetMood_(okHx, 'happy', true);
    var b = document.getElementById('bug-success-close'); if (b && b.focus) b.focus();
  }).catch(function(){
    btn.disabled = false; btn.textContent = 'Enviar relatório';
    err.textContent = 'Erro de ligação. O relatório não foi enviado.';
    bugHexi_('alert', 'Sem ligação para enviar — tenta novamente daqui a pouco.', true);
  });
}
document.getElementById('bug-fab').addEventListener('click', bugAbrir_);
document.getElementById('bug-close').addEventListener('click', bugFechar_);
document.getElementById('bug-cancel').addEventListener('click', bugFechar_);
document.getElementById('bug-send').addEventListener('click', bugEnviar_);
document.getElementById('bug-success-close').addEventListener('click', bugFechar_);
document.getElementById('bug-modal').addEventListener('click', function(e){ if (e.target === this) bugFechar_(); });
document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape') return;
  if (bugVisivel_('bug-modal')){ bugFechar_(); }
});

/* ============================================================
   HORÁRIOS DAS SALAS E DIAS SEM AULAS (Definições)
   Fonte única: folha HorarioSalas. Cada alteração aparece logo no ecrã
   (atualização otimista) e é enviada ao servidor em segundo plano.
   ============================================================ */
var HZ = { salas: [], blocos: [], escola: null, origem: [], sala: '', renderizado: false, previa: [] };
var HZ_DIAS = ['Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira'];
var HZ_DIAS_CURTO = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'];
var HZ_ERROS = {
  sala_invalida: 'Escolhe a sala.', dia_invalido: 'O dia tem de ser de segunda a sexta.',
  hora_invalida: 'Hora inválida (usa HH:MM).', fim_antes_inicio: 'O fim tem de ser depois do início.',
  tipo_invalido: 'O tipo tem de ser aula ou clube.', etiqueta_longa: 'A etiqueta não pode ter mais de 60 carateres.',
  duplicado: 'Já existe um bloco igual (mesma sala, dia, horas e tipo).', nao_encontrado: 'O bloco já não existe. A atualizar…',
  ocupado: 'O sistema está ocupado. Tenta outra vez dentro de instantes.', sem_origem: 'Esta sala não tem horário de origem.',
  sem_confirmacao: 'Falta a confirmação.', mesma_sala: 'Escolhe duas salas diferentes.', sem_destino: 'Escolhe pelo menos um dia de destino.',
  nada_a_importar: 'Nenhuma linha válida para importar.', nada_a_copiar: 'A origem não tem blocos válidos para copiar.',
  lista_vazia: 'Não há nada para processar.', lista_grande: 'No máximo 300 linhas de cada vez.',
  datas_invalidas: 'Datas inválidas (a data final não pode ser anterior à inicial).', intervalo_grande: 'O intervalo não pode passar de 366 dias.',
  motivo_em_falta: 'Escreve o motivo.', tipo_nao_suportado: 'Tipo de dia não suportado.', sessao_invalida: 'Sessão expirada. Inicia sessão outra vez.'
};
function hzErro_(c){ return HZ_ERROS[c] || 'Não foi possível concluir a operação.'; }
function hzMin_(t){
  var s = String(t == null ? '' : t).trim().replace(/\s+/g, '');
  var m = /^(\d{1,2})(?:[:h.](\d{2})(?::\d{2})?|h)$/i.exec(s);
  if (!m) return null;
  var h = Number(m[1]), mi = m[2] != null ? Number(m[2]) : 0;
  return (h > 23 || mi > 59) ? null : h * 60 + mi;
}
function hzHHMM_(min){ return ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + (min % 60)).slice(-2); }
function hzSalaNome_(id){
  for (var i = 0; i < HZ.salas.length; i++) if (HZ.salas[i].id === id) return HZ.salas[i].nome;
  return '—';
}
function hzEl_(id){ return document.getElementById(id); }

// Mesmas regras do servidor (que volta a validar tudo). lista = blocos existentes a comparar (por omissão, os do ecrã).
function hzValidar_(b, ignoreId, lista){
  if (!b.salaId || !HZ.salas.some(function(s){ return s.id === b.salaId; })) return { error: 'sala_invalida' };
  var dia = Number(b.dia);
  if (!(dia >= 1 && dia <= 5 && Math.floor(dia) === dia)) return { error: 'dia_invalido' };
  var ini = hzMin_(b.inicio), fim = hzMin_(b.fim);
  if (ini === null || fim === null) return { error: 'hora_invalida' };
  if (fim <= ini) return { error: 'fim_antes_inicio' };
  var tipo = String(b.tipo || '');
  if (tipo !== 'aula' && tipo !== 'clube') return { error: 'tipo_invalido' };
  var et = String(b.etiqueta == null ? '' : b.etiqueta).replace(/[\r\n]+/g, ' ').trim();
  if (et.length > 60) return { error: 'etiqueta_longa' };
  var bloco = { id: b.id || '', salaId: String(b.salaId), dia: dia, inicio: hzHHMM_(ini), fim: hzHHMM_(fim), tipo: tipo, etiqueta: et };
  var avisos = [], dup = false;
  (lista || HZ.blocos).forEach(function(r){
    if (r.invalido || (ignoreId && r.id === ignoreId) || r.salaId !== bloco.salaId || r.dia !== dia) return;
    var ri = hzMin_(r.inicio), rf = hzMin_(r.fim);
    if (r.tipo === tipo && ri === ini && rf === fim){ dup = true; return; }
    if (r.tipo === tipo && ini < rf && ri < fim) avisos.push('Sobrepõe-se a ' + (r.etiqueta ? '«' + r.etiqueta + '» ' : '') + '(' + r.inicio + '–' + r.fim + '), do mesmo tipo.');
  });
  if (dup) return { error: 'duplicado' };
  return { bloco: bloco, avisos: avisos };
}
function hzAvisos_(lista){
  var el = hzEl_('hz-aviso');
  if (!el) return;
  el.textContent = lista && lista.length ? '⚠️ ' + lista.join(' ') + ' (o bloco foi guardado na mesma.)' : '';
  el.classList.toggle('hidden', !(lista && lista.length));
}
// Envia em segundo plano; se o servidor recusar ou falhar, repõe o estado real.
function hzSend_(nome, payload){
  gsRunQ(nome, adminState.token, payload).then(function(res){
    if (!res || !res.ok){ toast(hzErro_(res && res.error)); loadHorarios_(); return; }
    if (res.avisos && res.avisos.length) hzAvisos_(res.avisos);
  }).catch(function(){ toast('Sem ligação — a repor o estado real.'); loadHorarios_(); });
}

function loadHorarios_(){
  gsRunQ('api_adminHorariosLer', adminState.token).then(function(res){
    if (!res || !res.ok) return;
    HZ.salas = res.salas || []; HZ.blocos = res.blocos || []; HZ.escola = res.escola || null; HZ.origem = res.origem || [];
    hzRender_();
  }).catch(function(){
    var el = hzEl_('hz-resumo');
    if (el) el.textContent = 'Esta versão do servidor ainda não tem horários editáveis (publica o Code.js novo).';
  });
}
function hzRender_(){
  var salas = HZ.salas;
  if (!HZ.sala || !salas.some(function(s){ return s.id === HZ.sala; })) HZ.sala = salas.length ? salas[0].id : '';
  ['hz-sala', 'hz-n-sala', 'hz-c-orig', 'hz-c-dest', 'hz-i-sala'].forEach(function(id){
    var el = hzEl_(id); if (!el) return;
    if (id === 'hz-i-sala'){
      fillSalaSelect_(el, salas, 'Detetar pela coluna «Sala» (CSV multi-salas)');
      if (!HZ.renderizado) el.value = HZ.sala;
      return;
    }
    fillSalaSelect_(el, salas, '');
    if (id === 'hz-sala' || (id !== 'hz-c-dest' && !HZ.renderizado)) el.value = HZ.sala;
    else if (id === 'hz-c-dest' && !HZ.renderizado && salas.length > 1) el.value = salas[1].id;
  });
  HZ.renderizado = true;
  var e = HZ.escola;
  hzEl_('hz-escola').textContent = e
    ? 'Dia escolar: ' + e.inicio + ' às ' + e.fim + ' · aulas de ' + e.aula + ' min (2 × ' + e.meia + ') · intervalos de ' + e.intervalo + ' min'
    : '—';
  var meus = HZ.blocos.filter(function(b){ return b.salaId === HZ.sala; });
  var na = meus.filter(function(b){ return b.tipo === 'aula'; }).length, nc = meus.filter(function(b){ return b.tipo === 'clube'; }).length;
  hzEl_('hz-resumo').textContent = meus.length + ' bloco' + (meus.length === 1 ? '' : 's') + ' nesta sala (' + na + ' aula' + (na === 1 ? '' : 's') + ' · ' + nc + ' clube' + (nc === 1 ? '' : 's') + ').';
  hzEl_('hz-repor').disabled = HZ.origem.indexOf(HZ.sala) === -1;
  hzRenderGrelha_(meus); hzRenderTabela_(meus);
}

// Grelha semanal proporcional (Segunda a Sexta) partilhada pela vista principal e pela pré-visualização CSV.
function hzBuildTimeline_(box, blocos, opts){
  if (!box) return;
  opts = opts || {};
  box.innerHTML = '';
  var validos = (blocos || []).filter(function(b){
    if (b.invalido) return false;
    var mi = hzMin_(b.inicio), mf = hzMin_(b.fim);
    return mi !== null && mf !== null && mf > mi;
  });
  var minM = 8 * 60, maxM = 19 * 60;
  validos.forEach(function(b){
    var mi = hzMin_(b.inicio), mf = hzMin_(b.fim);
    if (mi < minM) minM = Math.floor(mi / 60) * 60;
    if (mf > maxM) maxM = Math.ceil(mf / 60) * 60;
  });
  var pxPerMin = 0.8; // 48px / hora
  var bodyH = Math.max(240, Math.round((maxM - minM) * pxPerMin));

  var tl = document.createElement('div');
  tl.className = 'hz-timeline';
  var corner = document.createElement('div'); corner.className = 'hz-tl-corner'; corner.textContent = 'Hora';
  tl.appendChild(corner);
  for (var d = 1; d <= 5; d++){
    var head = document.createElement('div'); head.className = 'hz-tl-head';
    head.textContent = HZ_DIAS[d - 1];
    tl.appendChild(head);
  }

  var hoursCol = document.createElement('div');
  hoursCol.className = 'hz-tl-hours';
  hoursCol.style.height = bodyH + 'px';
  for (var m = minM; m <= maxM; m += 60){
    var mark = document.createElement('div');
    mark.className = 'hz-tl-hmark';
    mark.style.top = Math.round((m - minM) * pxPerMin) + 'px';
    if (m === minM) mark.style.transform = 'translateY(2px)';
    else if (m === maxM) mark.style.transform = 'translateY(-100%)';
    mark.textContent = hzHHMM_(m);
    hoursCol.appendChild(mark);
  }
  tl.appendChild(hoursCol);

  for (var dia = 1; dia <= 5; dia++){
    var col = document.createElement('div');
    col.className = 'hz-tl-day';
    col.style.height = bodyH + 'px';
    for (var hm = minM + 60; hm < maxM; hm += 60){
      var ln = document.createElement('div'); ln.className = 'hz-tl-line';
      ln.style.top = Math.round((hm - minM) * pxPerMin) + 'px';
      col.appendChild(ln);
    }

    var doDia = validos.filter(function(b){ return Number(b.dia) === dia; })
      .map(function(b){ return { b: b, s: hzMin_(b.inicio), e: hzMin_(b.fim), lane: 0, lanes: 1 }; })
      .sort(function(x, y){ return (x.s - y.s) || (x.e - y.e); });

    // Calcular pistas paralelas para blocos sobrepostos não se taparem
    var laneEnds = [];
    doDia.forEach(function(it){
      var placed = false;
      for (var li = 0; li < laneEnds.length; li++){
        if (laneEnds[li] <= it.s){ it.lane = li; laneEnds[li] = it.e; placed = true; break; }
      }
      if (!placed){ it.lane = laneEnds.length; laneEnds.push(it.e); }
    });
    doDia.forEach(function(it){
      var maxL = it.lane + 1;
      doDia.forEach(function(ot){
        if (ot.s < it.e && it.s < ot.e && ot.lane + 1 > maxL) maxL = ot.lane + 1;
      });
      it.lanes = maxL;
    });

    doDia.forEach(function(it){
      var b = it.b;
      var top = Math.round((it.s - minM) * pxPerMin) + 1;
      var hPx = Math.max(22, Math.round((it.e - it.s) * pxPerMin) - 2);
      var wPct = 100 / it.lanes;
      var lPct = it.lane * wPct;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'hz-tl-block ' + b.tipo + (b._warn ? ' is-warn' : '');
      btn.style.top = top + 'px';
      btn.style.height = hPx + 'px';
      btn.style.left = 'calc(' + lPct.toFixed(2) + '% + 2px)';
      btn.style.width = 'calc(' + wPct.toFixed(2) + '% - 4px)';
      btn.title = b.inicio + '–' + b.fim + ' · ' + (b.etiqueta || (b.tipo === 'clube' ? 'Clube / oficina' : 'Aula')) + (b._warn ? ' (' + b._warn + ')' : '');
      var tb = document.createElement('b'); tb.textContent = b.inicio + '–' + b.fim;
      var sp = document.createElement('span'); sp.textContent = b.etiqueta || (b.tipo === 'clube' ? 'Clube / oficina' : 'Aula');
      btn.appendChild(tb); btn.appendChild(sp);
      if (opts.onBlockClick) btn.addEventListener('click', function(){ opts.onBlockClick(b); });
      col.appendChild(btn);
    });
    tl.appendChild(col);
  }
  box.appendChild(tl);
}

function hzRenderGrelha_(meus){
  hzBuildTimeline_(hzEl_('hz-grid'), meus, {
    onBlockClick: function(b){ openRowModal_(hzModalCfg_(b)); }
  });
}
function hzRenderTabela_(meus){
  var tbody = document.querySelector('#hz-table tbody'); tbody.innerHTML = '';
  if (!meus.length){
    tbody.appendChild(hexiEmptyRow_(6, 'empty', 'Esta sala não tem blocos de horário', 'Adiciona um bloco acima ou importa um ficheiro CSV de horários.')); return;
  }
  meus.slice().sort(function(x, y){ return (x.dia - y.dia) || (hzMin_(x.inicio) - hzMin_(y.inicio)); }).forEach(function(b){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
    if (b.invalido) tr.className = 'low';
    tr.children[0].textContent = HZ_DIAS[b.dia - 1] || ('dia ' + b.dia);
    tr.children[1].textContent = b.inicio; tr.children[2].textContent = b.fim;
    tr.children[3].textContent = (b.tipo === 'clube' ? 'Clube / oficina' : b.tipo === 'aula' ? 'Aula' : b.tipo) + (b.invalido ? ' ⚠️ inválido (ignorado)' : '');
    tr.children[4].textContent = b.etiqueta || '—';
    var ac = tableActionsCell_(tr, 5);
    ac.appendChild(rowModalBtn_(hzModalCfg_(b), true));
    ac.appendChild(actBtn_('✕', 'Apagar bloco', 'danger', function(){ hzApagar_(b); }));
    tbody.appendChild(tr);
  });
}
function hzModalCfg_(b){
  var diaOpts = HZ_DIAS.map(function(n, i){ return { value: i + 1, label: n }; });
  var salaOpts = HZ.salas.map(function(s){ return { value: s.id, label: s.nome }; });
  return {
    kicker: 'Horários',
    title: hzSalaNome_(b.salaId) + ' · ' + (HZ_DIAS[b.dia - 1] || 'dia ' + b.dia),
    subtitle: b.inicio + '–' + b.fim + ' · ' + (b.tipo === 'clube' ? 'clube / oficina' : 'aula') + (b.etiqueta ? ' · ' + b.etiqueta : ''),
    details: [
      { label: 'Sala', value: hzSalaNome_(b.salaId) }, { label: 'Dia', value: HZ_DIAS[b.dia - 1] || String(b.dia) },
      { label: 'Início', value: b.inicio }, { label: 'Fim', value: b.fim },
      { label: 'Tipo', value: b.tipo === 'clube' ? 'Clube / oficina' : 'Aula' }, { label: 'Etiqueta', value: b.etiqueta || '—', wide: true }
    ],
    fields: [
      { key: 'salaId', label: 'Sala', type: 'select', value: b.salaId, options: salaOpts, half: true },
      { key: 'dia', label: 'Dia', type: 'select', value: b.dia, options: diaOpts, half: true },
      { key: 'inicio', label: 'Início', type: 'time', value: b.inicio, half: true },
      { key: 'fim', label: 'Fim', type: 'time', value: b.fim, half: true },
      { key: 'tipo', label: 'Tipo', type: 'select', value: b.tipo, options: [{ value: 'aula', label: 'Aula' }, { value: 'clube', label: 'Clube / oficina' }] },
      { key: 'etiqueta', label: 'Etiqueta', type: 'text', value: b.etiqueta, maxlength: 60 }
    ],
    onSave: function(v, fail){
      var r = hzValidar_({ id: b.id, salaId: v.salaId, dia: v.dia, inicio: v.inicio, fim: v.fim, tipo: v.tipo, etiqueta: v.etiqueta }, b.id);
      if (r.error){ fail(hzErro_(r.error)); return; }
      var novo = r.bloco; novo.id = b.id; novo.invalido = false;
      HZ.blocos = HZ.blocos.map(function(x){ return x.id === b.id ? novo : x; });
      HZ.sala = novo.salaId; hzEl_('hz-sala').value = HZ.sala;
      closeRowModal_(); hzRender_(); hzAvisos_(r.avisos); toast('Bloco guardado.');
      hzSend_('api_adminHorarioGuardar', { id: b.id, editar: true, salaId: novo.salaId, dia: novo.dia, inicio: novo.inicio, fim: novo.fim, tipo: novo.tipo, etiqueta: novo.etiqueta });
    },
    actions: [{ label: '✕ Apagar bloco', className: 'btn danger', onClick: function(){ hzApagar_(b); } }]
  };
}
function hzApagar_(b){
  if (!confirm('Apagar este bloco?\n\n' + hzSalaNome_(b.salaId) + ' · ' + (HZ_DIAS[b.dia - 1] || '') + ' ' + b.inicio + '–' + b.fim + (b.etiqueta ? ' · ' + b.etiqueta : '') + '\n\nAs sessões já abertas não são afetadas.')) return;
  closeRowModal_();
  HZ.blocos = HZ.blocos.filter(function(x){ return x.id !== b.id; });
  hzRender_(); toast('Bloco apagado.');
  hzSend_('api_adminHorarioApagar', b.id);
}

hzEl_('hz-sala').addEventListener('change', function(){ HZ.sala = this.value; hzEl_('hz-n-sala').value = HZ.sala; hzAvisos_([]); hzRender_(); });
hzEl_('hz-add').addEventListener('click', function(){
  var err = hzEl_('hz-add-erro'); err.textContent = '';
  var b = { id: newClientId_(), salaId: hzEl_('hz-n-sala').value, dia: Number(hzEl_('hz-n-dia').value), inicio: hzEl_('hz-n-ini').value, fim: hzEl_('hz-n-fim').value, tipo: hzEl_('hz-n-tipo').value, etiqueta: hzEl_('hz-n-et').value };
  var r = hzValidar_(b, '');
  if (r.error){ err.textContent = hzErro_(r.error); return; }
  var novo = r.bloco; novo.id = b.id; novo.invalido = false;
  HZ.blocos.push(novo); HZ.sala = novo.salaId; hzEl_('hz-sala').value = HZ.sala;
  hzEl_('hz-n-et').value = '';
  hzRender_(); hzAvisos_(r.avisos); toast('Bloco adicionado.');
  hzSend_('api_adminHorarioGuardar', { id: novo.id, salaId: novo.salaId, dia: novo.dia, inicio: novo.inicio, fim: novo.fim, tipo: novo.tipo, etiqueta: novo.etiqueta });
});

/* ---- copiar ---- */
function hzCopiar_(o, msgConfirm, okMsg){
  var err = hzEl_('hz-c-erro'); err.textContent = '';
  if (!confirm(msgConfirm)) return;
  gsRun('api_adminHorarioCopiar', adminState.token, o).then(function(res){
    if (!res || !res.ok){ err.textContent = hzErro_(res && res.error); return; }
    toast(okMsg(res)); loadHorarios_();
  }).catch(function(){ err.textContent = 'Erro de ligação.'; });
}
hzEl_('hz-c-sala').addEventListener('click', function(){
  var o = hzEl_('hz-c-orig').value, d = hzEl_('hz-c-dest').value, sub = hzEl_('hz-c-subst').checked;
  if (!o || !d || o === d){ hzEl_('hz-c-erro').textContent = hzErro_('mesma_sala'); return; }
  hzCopiar_({ modo: 'sala', salaOrigem: o, salaDestino: d, substituir: sub },
    'Copiar o horário de ' + hzSalaNome_(o) + ' para ' + hzSalaNome_(d) + '?' + (sub ? '\n\nATENÇÃO: os blocos que ' + hzSalaNome_(d) + ' já tem serão apagados e substituídos.' : '\n\nOs blocos que já existirem iguais são ignorados.'),
    function(r){ return r.criados + ' bloco(s) copiado(s)' + (r.removidos ? ', ' + r.removidos + ' substituído(s)' : '') + (r.ignorados ? ', ' + r.ignorados + ' já existia(m)' : '') + '.'; });
});
hzEl_('hz-d-copiar').addEventListener('click', function(){
  var dest = [];
  document.querySelectorAll('#hz-d-dest input:checked').forEach(function(c){ dest.push(Number(c.value)); });
  var dOrig = Number(hzEl_('hz-d-orig').value), sub = hzEl_('hz-d-subst').checked;
  dest = dest.filter(function(d){ return d !== dOrig; });
  if (!dest.length){ hzEl_('hz-c-erro').textContent = hzErro_('sem_destino'); return; }
  hzCopiar_({ modo: 'dia', salaOrigem: HZ.sala, diaOrigem: dOrig, diasDestino: dest, substituir: sub },
    'Copiar ' + HZ_DIAS[dOrig - 1] + ' de ' + hzSalaNome_(HZ.sala) + ' para ' + dest.map(function(d){ return HZ_DIAS[d - 1]; }).join(', ') + '?' + (sub ? '\n\nATENÇÃO: os blocos desses dias serão apagados e substituídos.' : ''),
    function(r){ return r.criados + ' bloco(s) copiado(s)' + (r.removidos ? ', ' + r.removidos + ' substituído(s)' : '') + '.'; });
});

/* ---- importar (CSV flexível + pré-visualização semanal) ---- */
function hzDiaDe_(t){
  var f = fold(t).replace(/[ªº.\s-]/g, '').trim();
  if (/^[1-5]$/.test(f)) return Number(f);
  if (/^2f|^2a?$/.test(f)) return 1;
  if (/^3f|^3a?$/.test(f)) return 2;
  if (/^4f|^4a?$/.test(f)) return 3;
  if (/^5f|^5a?$/.test(f)) return 4;
  if (/^6f|^6a?$/.test(f)) return 5;
  var p3 = f.slice(0, 3);
  var m = { seg: 1, ter: 2, qua: 3, qui: 4, sex: 5, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5 }[p3];
  return m || null;
}
function hzTipoDe_(t){
  var f = fold(t).trim();
  if (f.indexOf('aula') === 0) return 'aula';
  if (f.indexOf('clube') === 0 || f.indexOf('oficina') === 0) return 'clube';
  return null;
}
function hzSalaDe_(t){
  var raw = String(t == null ? '' : t).trim();
  if (!raw) return null;
  var f = fold(raw).replace(/\s+/g, ' ').trim();
  for (var i = 0; i < HZ.salas.length; i++){
    if (String(HZ.salas[i].id) === raw || fold(HZ.salas[i].nome).replace(/\s+/g, ' ').trim() === f) return HZ.salas[i].id;
  }
  return null;
}
function hzSplitCsvLine_(line, sep){
  var out = [], cur = '', inQ = false;
  for (var i = 0; i < line.length; i++){
    var ch = line.charAt(i);
    if (inQ){
      if (ch === '"' && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
      else if (ch === '"'){ inQ = false; }
      else cur += ch;
    } else {
      if (ch === '"'){ inQ = true; }
      else if (ch === sep){ out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}
function hzParse_(texto, salaPadrao, substituir){
  var clean = String(texto || '').replace(/^\uFEFF/, '');
  var rawLines = clean.split(/\r?\n/).filter(function(l){ return l.trim(); });
  if (!rawLines.length) return [];

  var sample = rawLines[0];
  var sep = sample.indexOf('\t') !== -1 ? '\t' : (sample.indexOf(';') !== -1 ? ';' : ',');
  var rows = rawLines.map(function(l){ return hzSplitCsvLine_(l, sep); });

  // Detetar cabeçalho flexível (qualquer ordem de colunas)
  var colMap = null;
  var headFold = rows[0].map(function(c){ return fold(c).replace(/[^a-z0-9]/g, ''); });
  if (headFold.some(function(h){ return h === 'dia' || h === 'inicio' || h === 'fim' || h === 'sala'; })){
    colMap = { sala: -1, dia: -1, inicio: -1, fim: -1, tipo: -1, etiqueta: -1 };
    headFold.forEach(function(h, idx){
      if (h === 'sala' || h === 'espaco') colMap.sala = idx;
      else if (h === 'dia' || h === 'diasemana') colMap.dia = idx;
      else if (h === 'inicio' || h === 'hora' || h === 'de') colMap.inicio = idx;
      else if (h === 'fim' || h === 'ate') colMap.fim = idx;
      else if (h === 'tipo') colMap.tipo = idx;
      else if (h === 'etiqueta' || h === 'turma' || h === 'disciplina' || h === 'descricao' || h === 'notas') colMap.etiqueta = idx;
    });
    rows = rows.slice(1);
  }

  var tmpBySala = {};
  var getTmp = function(sid){
    if (!tmpBySala[sid]) tmpBySala[sid] = substituir ? [] : HZ.blocos.filter(function(b){ return b.salaId === sid; }).slice();
    return tmpBySala[sid];
  };

  var out = [];
  rows.forEach(function(p){
    var salaTxt = '', diaTxt = '', inicio = '', fim = '', tipoTxt = '', etiqueta = '';
    if (colMap){
      salaTxt = colMap.sala >= 0 ? (p[colMap.sala] || '') : '';
      diaTxt = colMap.dia >= 0 ? (p[colMap.dia] || '') : '';
      inicio = colMap.inicio >= 0 ? (p[colMap.inicio] || '') : '';
      fim = colMap.fim >= 0 ? (p[colMap.fim] || '') : '';
      tipoTxt = colMap.tipo >= 0 ? (p[colMap.tipo] || '') : '';
      etiqueta = colMap.etiqueta >= 0 ? (p[colMap.etiqueta] || '') : '';
    } else if (p.length >= 6 && !hzDiaDe_(p[0]) && hzDiaDe_(p[1])){
      salaTxt = p[0] || ''; diaTxt = p[1] || ''; inicio = p[2] || ''; fim = p[3] || ''; tipoTxt = p[4] || ''; etiqueta = p.slice(5).join(' ').trim();
    } else {
      diaTxt = p[0] || ''; inicio = p[1] || ''; fim = p[2] || ''; tipoTxt = p[3] || ''; etiqueta = p.slice(4).join(' ').trim();
    }

    var targetSalaId = salaTxt ? hzSalaDe_(salaTxt) : salaPadrao;
    var row = {
      salaTxt: salaTxt || (targetSalaId ? hzSalaNome_(targetSalaId) : ''),
      diaTxt: diaTxt, inicio: inicio, fim: fim, tipoTxt: tipoTxt, etiqueta: etiqueta, erro: '', aviso: ''
    };
    var dia = hzDiaDe_(diaTxt), tipo = hzTipoDe_(tipoTxt);
    if (salaTxt && !targetSalaId) row.erro = 'Sala "' + salaTxt + '" não encontrada.';
    else if (!targetSalaId) row.erro = 'Escolhe a sala ou inclui a coluna Sala.';
    else if (!dia) row.erro = 'Dia inválido (segunda a sexta).';
    else if (hzMin_(inicio) === null || hzMin_(fim) === null) row.erro = 'Hora inválida (ex.: 08:30 ou 8h30).';
    else if (!tipo) row.erro = 'Tipo inválido (aula ou clube).';
    else {
      var tmp = getTmp(targetSalaId);
      var r = hzValidar_({ salaId: targetSalaId, dia: dia, inicio: inicio, fim: fim, tipo: tipo, etiqueta: etiqueta }, '', tmp);
      if (r.error) row.erro = hzErro_(r.error);
      else {
        row.bloco = r.bloco;
        row.aviso = r.avisos[0] || '';
        if (row.aviso) row.bloco._warn = row.aviso;
        tmp.push(r.bloco);
      }
    }
    out.push(row);
  });
  return out;
}

function hzRenderPreviewGrid_(){
  var gridEl = hzEl_('hz-i-grid');
  var salaSel = hzEl_('hz-i-grid-sala');
  if (!gridEl) return;
  var blocosOk = HZ.previa.filter(function(r){ return !r.erro && r.bloco; }).map(function(r){ return r.bloco; });
  if (!blocosOk.length){
    gridEl.innerHTML = '<p class="muted" style="padding:8px 0">Sem blocos válidos para pré-visualizar na grelha.</p>';
    if (salaSel) salaSel.classList.add('hidden');
    return;
  }
  var salasUnicas = [];
  blocosOk.forEach(function(b){ if (salasUnicas.indexOf(b.salaId) === -1) salasUnicas.push(b.salaId); });
  var selSala = salasUnicas[0];
  if (salaSel){
    if (salasUnicas.length > 1){
      var prev = salaSel.value;
      salaSel.innerHTML = '';
      salasUnicas.forEach(function(sid){
        var o = document.createElement('option'); o.value = sid; o.textContent = hzSalaNome_(sid);
        salaSel.appendChild(o);
      });
      if (prev && salasUnicas.indexOf(prev) !== -1) selSala = prev;
      salaSel.value = selSala;
      salaSel.classList.remove('hidden');
    } else {
      salaSel.classList.add('hidden');
    }
  }
  hzBuildTimeline_(gridEl, blocosOk.filter(function(b){ return b.salaId === selSala; }), {
    onBlockClick: function(b){ toast(hzSalaNome_(b.salaId) + ' · ' + b.inicio + '–' + b.fim + (b.etiqueta ? ' · ' + b.etiqueta : '')); }
  });
}
if (hzEl_('hz-i-grid-sala')) hzEl_('hz-i-grid-sala').addEventListener('change', hzRenderPreviewGrid_);

hzEl_('hz-i-prev').addEventListener('click', function(){
  var err = hzEl_('hz-i-erro'); err.textContent = ''; hzEl_('hz-i-resumo').textContent = '';
  var sala = hzEl_('hz-i-sala').value, sub = hzEl_('hz-i-subst').checked;
  HZ.previa = hzParse_(hzEl_('hz-i-text').value, sala, sub);
  var box = hzEl_('hz-i-box');
  if (!HZ.previa.length){ box.classList.add('hidden'); err.textContent = 'Cola primeiro a lista ou carrega um ficheiro CSV.'; return; }
  if (HZ.previa.length > 300){ box.classList.add('hidden'); err.textContent = 'No máximo 300 linhas de cada vez.'; return; }
  var tbody = document.querySelector('#hz-i-table tbody'); tbody.innerHTML = '';
  HZ.previa.forEach(function(r){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.bloco ? hzSalaNome_(r.bloco.salaId) : (r.salaTxt || '—');
    tr.children[1].textContent = r.bloco ? HZ_DIAS[r.bloco.dia - 1] : (r.diaTxt || '—');
    tr.children[2].textContent = r.bloco ? r.bloco.inicio : (r.inicio || '—');
    tr.children[3].textContent = r.bloco ? r.bloco.fim : (r.fim || '—');
    tr.children[4].textContent = r.bloco ? (r.bloco.tipo === 'clube' ? 'Clube / oficina' : 'Aula') : (r.tipoTxt || '—');
    tr.children[5].textContent = r.etiqueta || '—';
    tr.children[6].textContent = r.erro ? '❌ ' + r.erro : (r.aviso ? '⚠️ pronto — ' + r.aviso : '✅ pronto');
    if (r.erro) tr.className = 'low';
    tbody.appendChild(tr);
  });
  hzRenderPreviewGrid_();
  var validRows = HZ.previa.filter(function(r){ return !r.erro; });
  var ok = validRows.length;
  var nomesSalas = [];
  validRows.forEach(function(r){ var n = hzSalaNome_(r.bloco.salaId); if (nomesSalas.indexOf(n) === -1) nomesSalas.push(n); });
  var destLabel = nomesSalas.length ? nomesSalas.join(', ') : (sala ? hzSalaNome_(sala) : '—');
  var go = hzEl_('hz-i-go');
  go.textContent = 'Importar ' + ok + ' bloco' + (ok === 1 ? '' : 's') + ' para ' + destLabel;
  go.disabled = ok === 0;
  box.classList.remove('hidden');
});
hzEl_('hz-i-go').addEventListener('click', function(){
  var btn = this, sala = hzEl_('hz-i-sala').value, sub = hzEl_('hz-i-subst').checked, err = hzEl_('hz-i-erro'); err.textContent = '';
  var validRows = HZ.previa.filter(function(r){ return !r.erro; });
  var validos = validRows.map(function(r){ return { salaId: r.bloco.salaId, dia: r.bloco.dia, inicio: r.bloco.inicio, fim: r.bloco.fim, tipo: r.bloco.tipo, etiqueta: r.bloco.etiqueta }; });
  if (!validos.length) return;
  var salasDest = [];
  validos.forEach(function(v){ var n = hzSalaNome_(v.salaId); if (salasDest.indexOf(n) === -1) salasDest.push(n); });
  if (!confirm('Importar ' + validos.length + ' bloco(s) para ' + salasDest.join(', ') + '?' + (sub ? '\n\nATENÇÃO: os blocos atuais destas salas serão apagados e substituídos.' : ''))) return;
  btn.disabled = true;
  gsRun('api_adminHorarioImportar', adminState.token, sala || validos[0].salaId, validos, sub).then(function(res){
    btn.disabled = false;
    if (!res || !res.ok){ err.textContent = hzErro_(res && res.error); return; }
    hzEl_('hz-i-resumo').textContent = '✅ ' + res.criados + ' criado(s)' + (res.ignorados ? ' · ' + res.ignorados + ' ignorado(s)' : '') + (res.removidos ? ' · ' + res.removidos + ' substituído(s)' : '') + '.';
    hzEl_('hz-i-box').classList.add('hidden'); hzEl_('hz-i-text').value = ''; HZ.previa = [];
    toast(res.criados + ' bloco(s) importado(s).');
    if (validos[0] && validos[0].salaId) HZ.sala = validos[0].salaId;
    loadHorarios_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação. Confirma o horário antes de repetir.'; });
});

if (hzEl_('hz-i-file')) hzEl_('hz-i-file').addEventListener('change', function(ev){
  var f = ev.target.files && ev.target.files[0];
  if (!f) return;
  var reader = new FileReader();
  reader.onload = function(){
    hzEl_('hz-i-text').value = String(reader.result || '');
    hzEl_('hz-i-prev').click();
  };
  reader.readAsText(f, 'UTF-8');
  ev.target.value = '';
});
if (hzEl_('hz-csv-tpl')) hzEl_('hz-csv-tpl').addEventListener('click', function(){
  var s1 = HZ.salas[0] ? HZ.salas[0].nome : 'Sala 1';
  var s2 = HZ.salas[1] ? HZ.salas[1].nome : s1;
  var linhas = [
    ['Sala', 'Dia', 'Início', 'Fim', 'Tipo', 'Etiqueta'],
    [s1, 'Segunda', '08:30', '10:00', 'aula', 'Exemplo Disciplina 10.º A'],
    [s2, 'Quarta', '14:30', '16:00', 'clube', 'Clube Robótica']
  ];
  var csv = '\uFEFF' + linhas.map(function(r){ return r.join(';'); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'modelo-horarios-cte.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
});

/* ---- exportar CSV e repor ---- */
function hzCsv_(todas){
  var lista = HZ.blocos.filter(function(b){ return todas || b.salaId === HZ.sala; });
  if (!lista.length){ toast('Não há blocos para exportar.'); return; }
  var linhas = [['Sala', 'Dia', 'Início', 'Fim', 'Tipo', 'Etiqueta']];
  lista.slice().sort(function(x, y){ return fold(hzSalaNome_(x.salaId)).localeCompare(fold(hzSalaNome_(y.salaId))) || (x.dia - y.dia) || (hzMin_(x.inicio) - hzMin_(y.inicio)); })
    .forEach(function(b){ linhas.push([hzSalaNome_(b.salaId), HZ_DIAS[b.dia - 1] || b.dia, b.inicio, b.fim, b.tipo, b.etiqueta]); });
  var csv = '\uFEFF' + linhas.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'horarios-' + (todas ? 'todas-as-salas' : fold(hzSalaNome_(HZ.sala)).replace(/[^a-z0-9]+/g, '-')) + '.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}
hzEl_('hz-csv-sala').addEventListener('click', function(){ hzCsv_(false); });
hzEl_('hz-csv-todas').addEventListener('click', function(){ hzCsv_(true); });
hzEl_('hz-repor').addEventListener('click', function(){
  var sala = HZ.sala, nome = hzSalaNome_(sala), err = hzEl_('hz-r-erro'); err.textContent = '';
  if (HZ.origem.indexOf(sala) === -1){ err.textContent = hzErro_('sem_origem'); return; }
  if (!confirm('Repor os horários de origem de ' + nome + '?\n\nTodos os blocos atuais desta sala serão apagados e substituídos pelos de arranque (os do código original).')) return;
  if (!confirm('Confirmas mesmo? Só se desfaz restaurando a cópia de segurança. As sessões já abertas não são afetadas.')) return;
  gsRun('api_adminHorarioRepor', adminState.token, sala, true).then(function(res){
    if (!res || !res.ok){ err.textContent = hzErro_(res && res.error); return; }
    toast('Horários de origem repostos (' + res.criados + ' blocos).'); loadHorarios_();
  }).catch(function(){ err.textContent = 'Erro de ligação.'; });
});

/* ---- dias sem aulas ---- */
var CAL = { salas: [], dias: [], hoje: '', sel: {} };
function calFmt_(d){
  var p = String(d).split('-'); if (p.length !== 3) return d;
  var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  return ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'][dt.getDay()] + ' ' + p[2] + '/' + p[1] + '/' + p[0];
}
function calHoje_(){ var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
function loadCalendario_(){
  gsRunQ('api_adminCalendarioLer', adminState.token).then(function(res){
    if (!res || !res.ok) return;
    CAL.salas = res.salas || []; CAL.dias = res.dias || []; CAL.hoje = calHoje_(); CAL.sel = {};
    calRender_();
  }).catch(function(){
    var el = hzEl_('cal-resumo');
    if (el) el.textContent = 'Esta versão do servidor ainda não tem dias sem aulas (publica o Code.js novo).';
  });
}
function calRender_(){
  fillSalaSelect_(hzEl_('cal-sala'), CAL.salas, 'Todas as salas');
  var soFuturos = hzEl_('cal-futuros').checked;
  var lista = CAL.dias.filter(function(d){ return !soFuturos || d.data >= CAL.hoje; });
  hzEl_('cal-resumo').textContent = lista.length + ' dia' + (lista.length === 1 ? '' : 's') + (soFuturos ? ' de hoje em diante' : ' no total') + '.';
  var tbody = document.querySelector('#cal-table tbody'); tbody.innerHTML = '';
  hzEl_('cal-todos').checked = false;
  if (!lista.length){
    tbody.appendChild(hexiEmptyRow_(5, 'empty', 'Não há dias sem aulas marcados', 'Marca pausas letivas ou feriados para ajustar os prazos automáticos.')); calAtualizaBarra_(); return;
  }
  lista.forEach(function(d){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
    var cb = document.createElement('input'); cb.type = 'checkbox'; cb.style.width = 'auto'; cb.dataset.id = d.id; cb.checked = !!CAL.sel[d.id];
    cb.setAttribute('aria-label', 'Selecionar ' + d.data);
    cb.addEventListener('change', function(){ if (cb.checked) CAL.sel[d.id] = true; else delete CAL.sel[d.id]; calAtualizaBarra_(); });
    tr.children[0].appendChild(cb);
    tr.children[1].textContent = calFmt_(d.data);
    tr.children[2].textContent = d.salaId ? d.sala : 'Todas as salas';
    tr.children[3].textContent = d.motivo || '—';
    var ac = tableActionsCell_(tr, 4);
    ac.appendChild(rowModalBtn_({
      kicker: 'Dias sem aulas', title: calFmt_(d.data), subtitle: d.salaId ? d.sala : 'Todas as salas',
      details: [{ label: 'Data', value: calFmt_(d.data) }, { label: 'Sala', value: d.salaId ? d.sala : 'Todas as salas' }, { label: 'Motivo', value: d.motivo || '—', wide: true }, { label: 'Tipo', value: 'Sem aulas' }],
      actions: [{ label: '✕ Apagar este dia', className: 'btn danger', onClick: function(){ closeRowModal_(); calApagar_([d.id]); } }]
    }, false));
    ac.appendChild(actBtn_('✕', 'Apagar dia', 'danger', function(){ calApagar_([d.id]); }));
    tbody.appendChild(tr);
  });
  calAtualizaBarra_();
}
function calAtualizaBarra_(){
  var n = Object.keys(CAL.sel).length, b = hzEl_('cal-apagar-sel');
  b.disabled = !n; b.textContent = 'Apagar selecionados (' + n + ')';
}
function calApagar_(ids){
  if (!ids.length) return;
  if (!confirm('Apagar ' + (ids.length === 1 ? 'este dia' : ids.length + ' dias') + ' sem aulas?\n\nA sala volta a seguir o horário normal nesses dias.')) return;
  var set = {}; ids.forEach(function(i){ set[i] = true; delete CAL.sel[i]; });
  CAL.dias = CAL.dias.filter(function(d){ return !set[d.id]; });
  calRender_(); toast(ids.length === 1 ? 'Dia apagado.' : ids.length + ' dias apagados.');
  gsRunQ('api_adminCalendarioApagar', adminState.token, ids).then(function(res){
    if (!res || !res.ok){ toast(hzErro_(res && res.error)); loadCalendario_(); }
  }).catch(function(){ toast('Sem ligação — a repor o estado real.'); loadCalendario_(); });
}
hzEl_('cal-futuros').addEventListener('change', calRender_);
hzEl_('cal-todos').addEventListener('change', function(){
  var on = this.checked;
  document.querySelectorAll('#cal-table tbody input[type=checkbox]').forEach(function(c){ c.checked = on; if (on) CAL.sel[c.dataset.id] = true; else delete CAL.sel[c.dataset.id]; });
  calAtualizaBarra_();
});
hzEl_('cal-apagar-sel').addEventListener('click', function(){ calApagar_(Object.keys(CAL.sel)); });
hzEl_('cal-add').addEventListener('click', function(){
  var err = hzEl_('cal-erro'), btn = this; err.textContent = '';
  var de = hzEl_('cal-de').value, ate = hzEl_('cal-ate').value || de, motivo = hzEl_('cal-motivo').value.trim();
  if (!de){ err.textContent = 'Escolhe a data (ou a data inicial).'; return; }
  if (ate < de){ err.textContent = hzErro_('datas_invalidas'); return; }
  if (!motivo){ err.textContent = hzErro_('motivo_em_falta'); return; }
  btn.disabled = true;
  gsRun('api_adminCalendarioGuardar', adminState.token, { de: de, ate: ate, salaId: hzEl_('cal-sala').value, motivo: motivo, tipo: 'sem_aulas' }).then(function(res){
    btn.disabled = false;
    if (!res || !res.ok){ err.textContent = hzErro_(res && res.error); return; }
    hzEl_('cal-motivo').value = ''; hzEl_('cal-de').value = ''; hzEl_('cal-ate').value = '';
    toast(res.criados + ' dia(s) marcado(s)' + (res.ignorados ? ' · ' + res.ignorados + ' já estava(m) marcado(s)' : '') + '.');
    loadCalendario_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação.'; });
});

/* ============================================================
   CACHE OFFLINE DE MATERIAL (SÓ LEITURA, SEM DADOS PESSOAIS)
   ============================================================ */
var MAT_CACHE_KEY = 'cte-material-cache-v1';
var MAT_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;

function loadMaterialCache_(){
  try{
    var raw = localStorage.getItem(MAT_CACHE_KEY);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    if (!parsed || !parsed.savedAt) return null;
    if (Date.now() - parsed.savedAt > MAT_CACHE_MAX_AGE){
      localStorage.removeItem(MAT_CACHE_KEY);
      return null;
    }
    return parsed;
  } catch (e){ return null; }
}
function saveMaterialCache_(cache){
  try{
    if (!cache) return;
    cache.savedAt = Date.now();
    localStorage.setItem(MAT_CACHE_KEY, JSON.stringify(cache));
  } catch (e){}
}
function sanitizeCachedItem_(it){
  return {
    id: String(it.id || ''),
    nome: String(it.nome || ''),
    categoria: String(it.categoria || 'equipamento'),
    unidade: String(it.unidade || 'un'),
    saldo: Number(it.saldo) || 0,
    indisponivel: Number(it.indisponivel) || 0
  };
}
function cacheCabinets_(cabs){
  if (!Array.isArray(cabs) || !cabs.length) return;
  var cur = loadMaterialCache_() || { cabinets: [], itemsByCab: {} };
  cur.cabinets = cabs.map(function(c){ return { id: String(c.id || ''), nome: String(c.nome || ''), sala: String(c.sala || '') }; });
  saveMaterialCache_(cur);
}
function cacheCabinetMeta_(info){
  if (!info || !info.id) return;
  var cur = loadMaterialCache_() || { cabinets: [], itemsByCab: {} };
  var found = false;
  cur.cabinets = (cur.cabinets || []).map(function(c){
    if (c.id === info.id){ found = true; return { id: info.id, nome: String(info.nome || c.nome), sala: String(info.sala || c.sala) }; }
    return c;
  });
  if (!found) cur.cabinets.push({ id: String(info.id), nome: String(info.nome || ''), sala: String(info.sala || '') });
  saveMaterialCache_(cur);
}
function cacheCabinetItems_(cab, items){
  if (!cab || !cab.id || !Array.isArray(items)) return;
  var cur = loadMaterialCache_() || { cabinets: [], itemsByCab: {} };
  if (!cur.itemsByCab) cur.itemsByCab = {};
  cacheCabinetMeta_(cab);
  cur = loadMaterialCache_() || cur;
  if (!cur.itemsByCab) cur.itemsByCab = {};
  cur.itemsByCab[cab.id] = {
    id: String(cab.id),
    nome: String(cab.nome || ''),
    sala: String(cab.sala || ''),
    savedAt: Date.now(),
    items: items.map(sanitizeCachedItem_)
  };
  saveMaterialCache_(cur);
}
function cacheAdminMaterials_(cabinets, items){
  if (!Array.isArray(cabinets) || !Array.isArray(items)) return;
  var cur = { cabinets: [], itemsByCab: {} };
  var byCab = {};
  cabinets.forEach(function(c){
    if (!c || c.ativo === false || !c.id) return;
    var mc = { id: String(c.id), nome: String(c.nome || ''), sala: String(c.sala || '') };
    cur.cabinets.push(mc);
    byCab[mc.id] = { id: mc.id, nome: mc.nome, sala: mc.sala, savedAt: Date.now(), items: [] };
  });
  items.forEach(function(it){
    var cid = String(it.armarioId || '');
    if (!cid || !byCab[cid]) return;
    byCab[cid].items.push(sanitizeCachedItem_(it));
  });
  cur.itemsByCab = byCab;
  saveMaterialCache_(cur);
}
function hasMaterialCache_(){
  var mc = loadMaterialCache_();
  if (!mc || !mc.itemsByCab) return false;
  var ids = Object.keys(mc.itemsByCab);
  for (var i = 0; i < ids.length; i++){
    var entry = mc.itemsByCab[ids[i]];
    if (entry && Array.isArray(entry.items) && entry.items.length) return true;
  }
  return false;
}

function openOfflineCacheModal_(preCabId){
  var modal = document.getElementById('offline-cache-modal');
  if (!modal) return;
  var mc = loadMaterialCache_();
  var sel = document.getElementById('offline-cache-cab');
  var search = document.getElementById('offline-cache-search');
  var meta = document.getElementById('offline-cache-meta');
  if (sel){
    sel.innerHTML = '<option value="">Todas as valências</option>';
    var cabMap = {};
    ((mc && mc.cabinets) || []).forEach(function(c){ cabMap[c.id] = c; });
    Object.keys((mc && mc.itemsByCab) || {}).forEach(function(id){
      var e = mc.itemsByCab[id];
      if (e && !cabMap[id]) cabMap[id] = { id: id, nome: e.nome || id, sala: e.sala || '' };
    });
    Object.keys(cabMap).sort(function(a, b){
      return fold(cabMap[a].nome).localeCompare(fold(cabMap[b].nome));
    }).forEach(function(id){
      var c = cabMap[id];
      if (!(mc && mc.itemsByCab && mc.itemsByCab[id] && mc.itemsByCab[id].items && mc.itemsByCab[id].items.length)) return;
      var o = document.createElement('option');
      o.value = id;
      o.textContent = c.nome + (c.sala ? ' — ' + c.sala : '');
      sel.appendChild(o);
    });
    sel.value = preCabId && cabMap[preCabId] ? preCabId : '';
  }
  if (search) search.value = '';
  if (meta){
    meta.textContent = (mc && mc.savedAt)
      ? ('Última atualização em cache: ' + fmtDateTime(mc.savedAt) + ' · Consulta em modo só de leitura.')
      : 'Ainda não há material guardado em cache neste dispositivo.';
  }
  renderOfflineCache_();
  iosMorphOpen_(modal);
  document.body.classList.add('em-modal-open');
}
function closeOfflineCacheModal_(){
  var modal = document.getElementById('offline-cache-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, null, 240);
}
function renderOfflineCache_(){
  var box = document.getElementById('offline-cache-list');
  if (!box) return;
  var mc = loadMaterialCache_();
  var cabId = (document.getElementById('offline-cache-cab') || {}).value || '';
  var q = fold((document.getElementById('offline-cache-search') || {}).value || '').trim();
  box.innerHTML = '';
  var offAv = document.getElementById('offline-hexi-avatar');
  var offTxt = document.getElementById('offline-hexi-text');
  if (!mc || !mc.itemsByCab){
    if (offAv && typeof hexiSetMood_ === 'function') hexiSetMood_(offAv, 'alert', false);
    if (offTxt) offTxt.textContent = 'Ainda não guardei nenhuma valência offline neste dispositivo.';
    box.appendChild(hexiEmptyBlock_('empty', 'Sem material guardado em cache', 'Quando consultares valências com internet, os dados ficam guardados aqui para consulta offline.', { compact: true }));
    return;
  }
  var rows = [];
  Object.keys(mc.itemsByCab).forEach(function(id){
    if (cabId && id !== cabId) return;
    var cab = mc.itemsByCab[id];
    if (!cab || !Array.isArray(cab.items)) return;
    cab.items.forEach(function(it){
      if (q && fold(it.nome + ' ' + cab.nome + ' ' + cab.sala).indexOf(q) === -1) return;
      rows.push({ cab: cab, it: it });
    });
  });
  rows.sort(function(a, b){ return fold(a.it.nome).localeCompare(fold(b.it.nome)); });
  if (!rows.length){
    if (offAv && typeof hexiSetMood_ === 'function') hexiSetMood_(offAv, 'search', false);
    if (offTxt) offTxt.textContent = 'Não encontrei itens na cache com esse filtro.';
    box.appendChild(hexiEmptyBlock_('search', 'Nenhum item encontrado na cache', 'Experimenta escolher outra valência ou limpar a pesquisa.', { compact: true }));
    return;
  }
  if (offAv && typeof hexiSetMood_ === 'function') hexiSetMood_(offAv, 'attentive', false);
  if (offTxt) offTxt.textContent = 'Modo offline ativo: a mostrar ' + rows.length + ' ' + (rows.length === 1 ? 'item guardado' : 'itens guardados') + ' neste dispositivo.';
  rows.slice(0, 150).forEach(function(r){
    var row = document.createElement('div'); row.className = 'offline-cache-item';
    var left = document.createElement('div');
    var b = document.createElement('b'); b.textContent = r.it.nome;
    var sub = document.createElement('span'); sub.className = 'offline-cache-sub';
    sub.textContent = (r.cab.nome || 'Valência') + (r.cab.sala ? ' — ' + r.cab.sala : '') + ' · ' + (r.it.categoria === 'consumivel' ? 'consumível' : 'equipamento');
    left.appendChild(b); left.appendChild(sub);
    var qty = document.createElement('span'); qty.className = 'offline-cache-qty';
    qty.textContent = fmtQty(r.it.saldo) + ' ' + unitLabel(r.it.unidade) + ' disp.';
    row.appendChild(left); row.appendChild(qty);
    box.appendChild(row);
  });
}

function updateOfflineUi_(){
  var offline = isOffline_();
  document.body.classList.toggle('is-offline', offline);
  var lpBanner = document.getElementById('lp-offline-banner');
  if (lpBanner) lpBanner.classList.toggle('hidden', !offline);
  var hasCache = hasMaterialCache_();
  var lpBtn = document.getElementById('lp-offline-cache-btn');
  var lpEmpty = document.getElementById('lp-offline-empty-hint');
  if (lpBtn) lpBtn.classList.toggle('hidden', !hasCache);
  if (lpEmpty) lpEmpty.classList.toggle('hidden', hasCache);
  document.querySelectorAll('[data-requires-online]').forEach(function(el){
    el.classList.toggle('is-offline-action', offline);
    var chip = el.querySelector('[data-offline-chip]');
    if (chip) chip.classList.toggle('hidden', !offline);
  });
  var pinCacheBtn = document.getElementById('pin-cache-btn');
  if (pinCacheBtn) pinCacheBtn.classList.toggle('hidden', !(offline && hasCache));
  var pickerCacheBtn = document.getElementById('picker-cache-btn');
  if (pickerCacheBtn) pickerCacheBtn.classList.toggle('hidden', !(offline && hasCache));
  if (typeof setHomeSyncState_ === 'function' && window.__IS_ADMIN__ && adminState && adminState.token){
    setHomeSyncState_(false, _dashSavedAt);
  }
}

(function initOfflineUi_(){
  var lpBtn = document.getElementById('lp-offline-cache-btn');
  var closeBtn = document.getElementById('offline-cache-close');
  var doneBtn = document.getElementById('offline-cache-done');
  var modal = document.getElementById('offline-cache-modal');
  var sel = document.getElementById('offline-cache-cab');
  var search = document.getElementById('offline-cache-search');
  if (lpBtn) lpBtn.addEventListener('click', function(){ openOfflineCacheModal_(''); });
  if (closeBtn) closeBtn.addEventListener('click', closeOfflineCacheModal_);
  if (doneBtn) doneBtn.addEventListener('click', closeOfflineCacheModal_);
  if (modal) modal.addEventListener('click', function(e){ if (e.target === modal) closeOfflineCacheModal_(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') closeOfflineCacheModal_(); });
  if (sel) sel.addEventListener('change', renderOfflineCache_);
  if (search) search.addEventListener('input', renderOfflineCache_);

  document.querySelectorAll('[data-requires-online]').forEach(function(el){
    el.addEventListener('click', function(e){
      if (!isOffline_()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var nome = el.getAttribute('data-requires-online') || 'Esta ação';
      toast('Sem ligação — «' + nome + '» depende do servidor.');
    }, true);
  });

  window.addEventListener('online', function(){
    updateOfflineUi_();
    toast('Ligação restabelecida.');
  });
  window.addEventListener('offline', updateOfflineUi_);
  updateOfflineUi_();
})();

/* ============================================================
   INSTALAÇÃO DISCRETA DA PWA (+ GUIA SAFARI iOS / iPadOS)
   ============================================================ */
(function initPwaInstall_(){
  var DISMISS_KEY = 'cte-pwa-install-dismissed';
  var DISMISS_MS = 14 * 24 * 60 * 60 * 1000;
  var deferredPrompt = null;

  function isStandalone_(){
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }
  function isIos_(){
    var ua = (window.navigator && window.navigator.userAgent) || '';
    return /iphone|ipad|ipod/i.test(ua) ||
      (window.navigator && window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  }
  function isDismissed_(){
    try{
      var ts = Number(localStorage.getItem(DISMISS_KEY) || 0);
      return ts > 0 && (Date.now() - ts) < DISMISS_MS;
    } catch (e){ return false; }
  }
  function renderInstallBanner_(){
    var banner = document.getElementById('pwa-install-banner');
    var title = document.getElementById('pwa-install-title');
    var desc = document.getElementById('pwa-install-desc');
    var go = document.getElementById('pwa-install-go');
    if (!banner || !go) return;
    if (isStandalone_() || isDismissed_()){
      banner.classList.add('hidden');
      return;
    }
    if (deferredPrompt){
      if (title) title.textContent = 'Instalar aplicação';
      if (desc) desc.textContent = 'Acesso rápido no ecrã inicial, mesmo com Wi-Fi fraco.';
      go.textContent = 'Instalar';
      banner.classList.remove('hidden');
      return;
    }
    if (isIos_()){
      if (title) title.textContent = 'Instalar no iPhone / iPad';
      if (desc) desc.textContent = 'No Safari, toca em Partilhar e escolhe «Adicionar ao ecrã principal».';
      go.textContent = 'Ver passos';
      banner.classList.remove('hidden');
      return;
    }
    banner.classList.add('hidden');
  }

  var closeBtn = document.getElementById('pwa-install-close');
  var goBtn = document.getElementById('pwa-install-go');
  var iosModal = document.getElementById('pwa-ios-modal');
  var iosClose = document.getElementById('pwa-ios-close');
  var iosDone = document.getElementById('pwa-ios-done');
  function closeIos(){
    if (!iosModal || iosModal.classList.contains('hidden')) return;
    document.body.classList.remove('em-modal-open');
    iosMorphClose_(iosModal, null, 240);
  }

  if (closeBtn) closeBtn.addEventListener('click', function(){
    try{ localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e){}
    var b = document.getElementById('pwa-install-banner');
    if (b) b.classList.add('hidden');
  });
  if (goBtn) goBtn.addEventListener('click', function(){
    if (deferredPrompt){
      var p = deferredPrompt;
      deferredPrompt = null;
      p.prompt();
      if (p.userChoice) p.userChoice.then(function(res){
        if (!res || res.outcome !== 'accepted') renderInstallBanner_();
      }).catch(function(){});
      var b = document.getElementById('pwa-install-banner');
      if (b) b.classList.add('hidden');
      return;
    }
    if (iosModal){
      iosMorphOpen_(iosModal);
      document.body.classList.add('em-modal-open');
    }
  });
  if (iosClose) iosClose.addEventListener('click', closeIos);
  if (iosDone) iosDone.addEventListener('click', closeIos);
  if (iosModal) iosModal.addEventListener('click', function(e){ if (e.target === iosModal) closeIos(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') closeIos(); });

  window.addEventListener('beforeinstallprompt', function(e){
    e.preventDefault();
    deferredPrompt = e;
    renderInstallBanner_();
  });
  window.addEventListener('appinstalled', function(){
    deferredPrompt = null;
    var b = document.getElementById('pwa-install-banner');
    if (b) b.classList.add('hidden');
    toast('Aplicação instalada.');
  });
  renderInstallBanner_();
})();

/* ============================================================
   ARRANQUE — só agora, com tudo já definido acima
   ============================================================ */
// Telemóveis dos alunos: UMA chamada leve ao abrir (e ao voltar ao separador), sem temporizadores nem gasto de bateria.
function iniciarAquecimento_(){
  var ultimo = 0;
  function aquecer(){
    if (document.hidden || isOffline_() || Date.now() - ultimo < 120000) return;
    ultimo = Date.now();
    gsRunQ('api_aquecer').catch(function(){});
  }
  aquecer();
  document.addEventListener('visibilitychange', aquecer);
}
var ICON_SUN = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
var ICON_MOON = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 13a9 9 0 11-10-10 7 7 0 0010 10z"/></svg>';
function currentTheme(){ return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
function applyTheme(t){
  document.documentElement.setAttribute('data-theme', t);
  try{ localStorage.setItem('cte-theme', t); } catch(e){ /* sem armazenamento: vale só nesta sessão */ }
  var iconHtml = (t === 'dark' ? ICON_MOON : ICON_SUN);
  var lblText = 'Tema ' + (t === 'dark' ? 'escuro' : 'claro');
  var title = t === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro';
  ['theme-toggle', 'lp-theme-toggle'].forEach(function(id){
    var b = document.getElementById(id);
    if (!b) return;
    var sw = b.querySelector('.sw');
    var lbl = b.querySelector('.lbl');
    var ic = b.querySelector('.ic');
    if (!sw || !lbl || !ic){
      b.innerHTML = iconHtml + '<span class="lbl">' + lblText + '</span><span class="sw"></span>';
    } else {
      ic.outerHTML = iconHtml;
      lbl.textContent = lblText;
    }
    b.title = title;
    b.setAttribute('aria-label', title);
    b.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
  });
}
applyTheme(currentTheme());
document.getElementById('theme-toggle').addEventListener('click', function(){
  applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
});
(function initLandingMenu_(){
  var btn = document.getElementById('lp-menu-btn');
  var drawer = document.getElementById('lp-menu-drawer');
  var lpTheme = document.getElementById('lp-theme-toggle');
  if (lpTheme){
    lpTheme.addEventListener('click', function(){
      applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
    });
  }
  if (!btn || !drawer) return;
  function setOpen(open){
    if (open){
      iosMorphOpen_(drawer);
    } else {
      iosMorphClose_(drawer, null, 170);
    }
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
  }
  btn.addEventListener('click', function(e){
    e.stopPropagation();
    var isClosed = drawer.classList.contains('hidden') || drawer.classList.contains('is-closing');
    setOpen(isClosed);
  });
  drawer.addEventListener('click', function(e){
    if (e.target && e.target.closest && e.target.closest('a')) setOpen(false);
  });
  document.addEventListener('click', function(e){
    if (drawer.classList.contains('hidden') || drawer.classList.contains('is-closing')) return;
    if (!drawer.contains(e.target) && !btn.contains(e.target)) setOpen(false);
  });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !drawer.classList.contains('hidden') && !drawer.classList.contains('is-closing')) setOpen(false);
  });
})();

if (window.__IS_ADMIN__){
  var _lr = document.getElementById('landing-root'); if (_lr) _lr.classList.add('hidden');
  var _kr = document.getElementById('kiosk-root'); if (_kr) _kr.classList.add('hidden');
  var _ar = document.getElementById('admin-root'); if (_ar) _ar.classList.remove('hidden');
  bootAdmin();
} else if (window.__IS_PROF__){
  var _lr = document.getElementById('landing-root'); if (_lr) _lr.classList.add('hidden');
  var _kr = document.getElementById('kiosk-root'); if (_kr) _kr.classList.add('hidden');
  var _pr = document.getElementById('prof-root'); if (_pr) _pr.classList.remove('hidden');
  bootProf_();
} else if (window.__PC_ID__){
  var _lr = document.getElementById('landing-root'); if (_lr) _lr.classList.add('hidden');
  var _kr = document.getElementById('kiosk-root'); if (_kr) _kr.classList.remove('hidden');
  pcBoot_();
} else if (window.__SALA_ID__){
  var _lr = document.getElementById('landing-root'); if (_lr) _lr.classList.add('hidden');
  var _kr = document.getElementById('kiosk-root'); if (_kr) _kr.classList.remove('hidden');
  salaBoot_();
} else if (window.__CABINET_ID__ || window.__OPEN_KIOSK__){
  var _lr = document.getElementById('landing-root'); if (_lr) _lr.classList.add('hidden');
  var _kr = document.getElementById('kiosk-root'); if (_kr) _kr.classList.remove('hidden');
  bootKiosk();
} else {
  var _lr = document.getElementById('landing-root');
  var _kr = document.getElementById('kiosk-root');
  if (_kr) _kr.classList.add('hidden');
  if (_lr) _lr.classList.remove('hidden');
  if (window.__OPEN_SCAN__ && !isOffline_()){
    setTimeout(function(){ if (typeof openQrScanner_ === 'function') openQrScanner_(); }, 60);
  }
}
if (!window.__IS_ADMIN__ && !window.__IS_PROF__) iniciarAquecimento_();


/* ============================================================
   COMUNICADOS GERAIS POR E-MAIL
   Módulo independente dos modelos de PIN. Escreve assunto,
   introdução e corpo; a assinatura é fixa e vem do servidor.
   ============================================================ */
var CM_UI = { info: null, sending: false, bound: false, filtro: null, destinatarios: 0, mode: 'now', historico: [], triggers: null, tz: '' };

function cmEl_(id){ return document.getElementById(id); }

function initComunicados_(){
  if (!window.__IS_ADMIN__) return;
  cmBindOnce_();
  cmLoadInfo_();
}

function cmLocalInputStr_(dt){
  var d = dt instanceof Date ? dt : new Date(dt);
  if (isNaN(d.getTime())) return '';
  var p2 = function(n){ return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + 'T' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}
function cmDefaultScheduleStr_(){
  var d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 10) * 10, 0, 0);
  return cmLocalInputStr_(d);
}
function cmSetMode_(mode){
  CM_UI.mode = mode === 'schedule' ? 'schedule' : 'now';
  var bNow = cmEl_('cm-mode-now'), bSch = cmEl_('cm-mode-schedule'), wrap = cmEl_('cm-schedule-wrap'), send = cmEl_('cm-send');
  if (bNow){ bNow.classList.toggle('active', CM_UI.mode === 'now'); bNow.setAttribute('aria-pressed', CM_UI.mode === 'now' ? 'true' : 'false'); }
  if (bSch){ bSch.classList.toggle('active', CM_UI.mode === 'schedule'); bSch.setAttribute('aria-pressed', CM_UI.mode === 'schedule' ? 'true' : 'false'); }
  if (wrap) wrap.classList.toggle('hidden', CM_UI.mode !== 'schedule');
  if (CM_UI.mode === 'schedule'){
    var inp = cmEl_('cm-schedule-at');
    if (inp){
      inp.min = cmLocalInputStr_(new Date());
      if (!inp.value) inp.value = cmDefaultScheduleStr_();
    }
    cmUpdateTriggerWarn_();
  }
  if (send && !CM_UI.sending) send.textContent = CM_UI.mode === 'schedule' ? 'Agendar comunicado' : 'Enviar comunicado';
}
function cmUpdateTriggerWarn_(){
  var w = cmEl_('cm-trigger-warn');
  if (!w) return;
  var bad = CM_UI.triggers === false || CM_UI.triggers === 'antigo';
  w.classList.toggle('hidden', !bad);
}

function cmBindOnce_(){
  if (CM_UI.bound) return;
  var send = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  if (!send || !prev || !clear) return;
  CM_UI.bound = true;
  prev.addEventListener('click', cmPreview_);
  send.addEventListener('click', cmSend_);
  clear.addEventListener('click', cmClear_);
  var editSig = cmEl_('cm-edit-sig');
  if (editSig) editSig.addEventListener('click', function(){
    goTab_('settings', 'modelos');
    setTimeout(function(){
      var card = document.getElementById('em-sig-card');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      var inp = document.getElementById('em-sig-input');
      if (inp && inp.focus) inp.focus();
    }, 80);
  });
  var bNow = cmEl_('cm-mode-now'), bSch = cmEl_('cm-mode-schedule');
  if (bNow) bNow.addEventListener('click', function(){ cmSetMode_('now'); });
  if (bSch) bSch.addEventListener('click', function(){ cmSetMode_('schedule'); });
  var fixTrig = cmEl_('cm-fix-trigger');
  if (fixTrig) fixTrig.addEventListener('click', function(){
    fixTrig.disabled = true;
    fixTrig.textContent = 'A ativar…';
    gsRun('api_adminEnsureTriggers', adminState.token).then(function(res){
      fixTrig.disabled = false;
      fixTrig.textContent = 'Ativar gatilho agora';
      if (!res || !res.ok){ toast('Não foi possível ativar o gatilho.'); return; }
      CM_UI.triggers = true;
      cmUpdateTriggerWarn_();
      toast('Gatilho de 10 minutos ativo.');
    }).catch(function(){
      fixTrig.disabled = false;
      fixTrig.textContent = 'Ativar gatilho agora';
      toast('Erro ao ativar o gatilho.');
    });
  });
  var hRef = cmEl_('cm-hist-refresh');
  if (hRef) hRef.addEventListener('click', cmLoadHistorico_);
  document.querySelectorAll('#tab-comunicados [data-cm-fmt]').forEach(function(b){
    b.addEventListener('click', function(){ cmFormat_(b.getAttribute('data-cm-fmt')); });
  });
  ['cm-assunto', 'cm-intro', 'cm-corpo', 'cm-schedule-at'].forEach(function(id){
    var el = cmEl_(id);
    if (el) el.addEventListener('input', cmOnInput_);
  });
  var corpo = cmEl_('cm-corpo');
  if (corpo) corpo.addEventListener('keydown', function(ev){
    if (!(ev.ctrlKey || ev.metaKey)) return;
    var k = String(ev.key || '').toLowerCase();
    if (k === 'b'){ ev.preventDefault(); cmFormat_('bold'); }
    else if (k === 'i'){ ev.preventDefault(); cmFormat_('italic'); }
  });
  var chips = cmEl_('cm-grupos');
  if (chips) chips.addEventListener('click', function(ev){
    var b = ev.target && ev.target.closest ? ev.target.closest('[data-cm-grupo]') : null;
    if (!b) return;
    cmToggleGrupo_(b.getAttribute('data-cm-grupo'));
  });
  var plist = cmEl_('cm-people-list');
  if (plist) plist.addEventListener('change', function(ev){
    var cb = ev.target;
    if (!cb || cb.type !== 'checkbox' || !cb.getAttribute('data-cm-pessoa')) return;
    cmTogglePessoa_(cb.getAttribute('data-cm-pessoa'), !!cb.checked);
  });
  var psearch = cmEl_('cm-people-search');
  if (psearch) psearch.addEventListener('input', cmRenderPessoas_);
  var pall = cmEl_('cm-people-all');
  if (pall) pall.addEventListener('click', function(){ cmSelecionarTudo_(true); });
  var pnone = cmEl_('cm-people-none');
  if (pnone) pnone.addEventListener('click', function(){ cmSelecionarTudo_(false); });
}

function cmLoadInfo_(){
  gsRun('api_adminComunicadoInfo', adminState.token).then(function(res){
    if (!res || !res.ok){
      cmInfoErro_('Não foi possível contar os destinatários. Usa «Atualizar» para tentar de novo.');
      return;
    }
    CM_UI.info = res;
    if (res.triggers !== undefined) CM_UI.triggers = res.triggers;
    if (res.tz) CM_UI.tz = res.tz;
    if (Array.isArray(res.historico)) CM_UI.historico = res.historico;
    var temPessoas = Object.prototype.toString.call(res.pessoas) === '[object Array]';
    var destBox = cmEl_('cm-dest');
    if (destBox) destBox.classList.toggle('hidden', !temPessoas);
    if (temPessoas){
      if (!CM_UI.filtro) cmFiltroInicial_(); else cmFiltroSanitizar_();
      CM_UI.destinatarios = cmContagemLocal_();
      cmRenderGrupos_();
      cmRenderPessoas_();
    } else {
      CM_UI.filtro = null;
      CM_UI.destinatarios = Number(res.destinatarios) || 0;
    }
    cmRenderInfo_();
    cmUpdateTriggerWarn_();
    cmRenderHistorico_();
  }).catch(function(){
    cmInfoErro_('Não foi possível contar os destinatários. Usa «Atualizar» para tentar de novo.');
  });
}

function cmLoadHistorico_(){
  var btn = cmEl_('cm-hist-refresh');
  if (btn){ btn.disabled = true; btn.textContent = 'A atualizar…'; }
  gsRun('api_adminComunicadoHistorico', adminState.token).then(function(res){
    if (btn){ btn.disabled = false; btn.textContent = 'Atualizar'; }
    if (!res || !res.ok){ toast('Não foi possível atualizar o histórico.'); return; }
    CM_UI.historico = res.historico || [];
    if (res.triggers !== undefined) CM_UI.triggers = res.triggers;
    cmUpdateTriggerWarn_();
    cmRenderHistorico_();
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = 'Atualizar'; }
    toast('Erro ao carregar o histórico.');
  });
}

/* ---- filtro de destinatários (grupos + pessoas) ---- */
function cmFiltroInicial_(){
  var g = {};
  ((CM_UI.info && CM_UI.info.grupos) || []).forEach(function(x){ g[x.role] = true; });
  CM_UI.filtro = { grupos: g, incluir: {}, excluir: {} };
}
function cmFiltroSanitizar_(){
  var f = CM_UI.filtro;
  if (!f) return;
  var g = {};
  ((CM_UI.info && CM_UI.info.grupos) || []).forEach(function(x){ g[x.role] = f.grupos[x.role] !== false; });
  f.grupos = g;
  var ids = {};
  ((CM_UI.info && CM_UI.info.pessoas) || []).forEach(function(p){ if (p.id) ids[p.id] = true; });
  ['incluir', 'excluir'].forEach(function(k){
    Object.keys(f[k] || {}).forEach(function(id){ if (!ids[id]) delete f[k][id]; });
  });
  if (!f.incluir) f.incluir = {};
  if (!f.excluir) f.excluir = {};
}
function cmPessoaPorId_(id){
  var list = (CM_UI.info && CM_UI.info.pessoas) || [];
  for (var i = 0; i < list.length; i++){ if (list[i].id === id) return list[i]; }
  return null;
}
function cmPessoaIncluida_(p){
  var f = CM_UI.filtro;
  if (!p || !f) return true;
  if (p.id && f.excluir[p.id]) return false;
  return f.grupos[p.role] !== false || !!(p.id && f.incluir[p.id]);
}
function cmContagemLocal_(){
  var n = 0;
  ((CM_UI.info && CM_UI.info.pessoas) || []).forEach(function(p){ if (cmPessoaIncluida_(p)) n++; });
  return n;
}
function cmFiltroPayload_(){
  var f = CM_UI.filtro;
  if (!f) return null;
  return {
    grupos: Object.keys(f.grupos).filter(function(r){ return f.grupos[r]; }),
    incluir: Object.keys(f.incluir || {}),
    excluir: Object.keys(f.excluir || {})
  };
}
function cmRoleCurto_(role){
  return role === 'professor' ? 'Professor'
    : role === 'coordenador_junior' ? 'Coord. júnior'
      : role === 'coordenador_cte' ? 'Coordenação'
        : 'Aluno';
}
function cmRenderGrupos_(){
  var box = cmEl_('cm-grupos');
  if (!box) return;
  var f = CM_UI.filtro;
  box.innerHTML = '';
  ((CM_UI.info && CM_UI.info.grupos) || []).forEach(function(g){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cm-chip';
    b.setAttribute('data-cm-grupo', g.role);
    b.setAttribute('aria-pressed', (f && f.grupos[g.role]) ? 'true' : 'false');
    b.disabled = !g.total;
    var sel = 0;
    ((CM_UI.info && CM_UI.info.pessoas) || []).forEach(function(p){ if (p.role === g.role && cmPessoaIncluida_(p)) sel++; });
    b.appendChild(document.createTextNode(g.nome + ' '));
    var n = document.createElement('span');
    n.className = 'cm-chip-n';
    n.textContent = (!g.total || sel === g.total) ? String(g.total) : (sel + '/' + g.total);
    b.appendChild(n);
    box.appendChild(b);
  });
}
function cmRenderPessoas_(){
  var box = cmEl_('cm-people-list');
  if (!box) return;
  var input = cmEl_('cm-people-search');
  var q = fold(input ? input.value : '').trim();
  var all = (CM_UI.info && CM_UI.info.pessoas) || [];
  var list = all.filter(function(p){ return !q || fold(p.nome).indexOf(q) !== -1; });
  box.innerHTML = '';
  if (!list.length){
    box.appendChild(hexiEmptyBlock_('search', all.length ? 'Sem resultados para esta pesquisa' : 'Sem destinatários elegíveis', all.length ? 'Tenta outro nome na caixa de pesquisa acima.' : 'Não há utilizadores ativos com email válido.', { compact: true }));
  } else {
    list.forEach(function(p){
      var lab = document.createElement('label');
      lab.className = 'cm-person';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-cm-pessoa', p.id);
      cb.checked = cmPessoaIncluida_(p);
      if (!p.id){ cb.disabled = true; cb.title = 'Este registo não tem identificador — usa o grupo.'; }
      var nm = document.createElement('span');
      nm.className = 'cm-person-name';
      nm.textContent = p.nome || '(sem nome)';
      var rl = document.createElement('span');
      rl.className = 'cm-person-role';
      rl.textContent = cmRoleCurto_(p.role);
      lab.appendChild(cb); lab.appendChild(nm); lab.appendChild(rl);
      box.appendChild(lab);
    });
  }
  cmRenderPessoasResumo_();
}
function cmRenderPessoasResumo_(){
  var el = cmEl_('cm-people-summary');
  if (!el) return;
  var all = (CM_UI.info && CM_UI.info.pessoas) || [];
  var sel = 0;
  all.forEach(function(p){ if (cmPessoaIncluida_(p)) sel++; });
  el.textContent = '· ' + sel + ' de ' + all.length;
}
function cmAtualizaContagemLocal_(){
  CM_UI.destinatarios = cmContagemLocal_();
  cmRenderInfo_();
  cmRenderPessoasResumo_();
}
function cmToggleGrupo_(role){
  var f = CM_UI.filtro;
  if (!f || !role) return;
  f.grupos[role] = !f.grupos[role];
  cmRenderGrupos_();
  cmRenderPessoas_();
  cmAtualizaContagemLocal_();
}
function cmTogglePessoa_(id, quer){
  var f = CM_UI.filtro;
  if (!f || !id) return;
  var p = cmPessoaPorId_(id);
  if (!p) return;
  delete f.incluir[id];
  delete f.excluir[id];
  var noGrupo = f.grupos[p.role] !== false;
  if (quer && !noGrupo) f.incluir[id] = true;
  if (!quer && noGrupo) f.excluir[id] = true;
  cmRenderGrupos_();
  cmAtualizaContagemLocal_();
}
function cmSelecionarTudo_(on){
  var f = CM_UI.filtro;
  if (!f) return;
  var g = {};
  ((CM_UI.info && CM_UI.info.grupos) || []).forEach(function(x){ g[x.role] = !!on; });
  CM_UI.filtro = { grupos: g, incluir: {}, excluir: {} };
  cmRenderGrupos_();
  cmRenderPessoas_();
  cmAtualizaContagemLocal_();
}

function cmInfoErro_(txt){
  var el = cmEl_('cm-info');
  if (el) el.innerHTML = '<span class="cm-dot" aria-hidden="true"></span><span>' + esc(txt) + '</span>';
}

function cmRenderInfo_(){
  var el = cmEl_('cm-info');
  if (!el) return;
  var i = CM_UI.info || {};
  var total = Number(i.destinatarios) || 0;
  var n = Number(CM_UI.destinatarios) || 0;
  var txt;
  if (!total){
    txt = '<b>Sem destinatários válidos.</b> Não há utilizadores ativos com email válido na folha Utilizadores — o envio fica bloqueado.';
  } else if (!n){
    txt = '<b>Sem destinatários selecionados.</b> Escolhe pelo menos um grupo ou uma pessoa — o envio fica bloqueado.';
  } else {
    txt = 'Este comunicado será enviado a <b>' + n + '</b> utilizador' + (n === 1 ? '' : 'es') + ' do CTE, todos em <b>BCC</b> (cópia oculta).';
  }
  var extra = [];
  if (i.semEmail) extra.push(i.semEmail + ' utilizador' + (i.semEmail === 1 ? '' : 'es') + ' sem email válido');
  var lotes = n ? Math.ceil(n / (Number(i.loteMax) || 40)) : 0;
  if (lotes > 1) extra.push(n + ' destinatários → ' + lotes + ' lotes (máx. ' + i.loteMax + ' por mensagem)');
  if (i.quota != null) extra.push('quota diária restante: ' + i.quota);
  el.innerHTML = '<span class="cm-dot" aria-hidden="true"></span><span>' + txt +
    (extra.length ? '<span class="cm-extra">' + esc(extra.join(' · ')) + '</span>' : '') + '</span>';
  var cnt = cmEl_('cm-dest-count');
  if (cnt) cnt.textContent = total ? (n + ' de ' + total + (n === 1 ? ' selecionado' : ' selecionados')) : '—';
  var box = cmEl_('cm-signature-box');
  if (box && i.assinaturaHtml) box.innerHTML = sanitizeEmailHtml_(i.assinaturaHtml);
}

function cmValues_(){
  var a = cmEl_('cm-assunto'), i = cmEl_('cm-intro'), c = cmEl_('cm-corpo');
  return {
    assunto: a ? String(a.value || '').trim() : '',
    intro: i ? String(i.value || '').trim() : '',
    corpo: c ? String(c.value || '').trim() : ''
  };
}

function cmValidate_(v){
  if (!v.assunto) return 'Escreve o assunto do comunicado.';
  if (v.assunto.length > 150) return 'O assunto não pode ter mais de 150 caracteres.';
  if (!v.intro) return 'Escreve a introdução do comunicado.';
  if (v.intro.length > 1000) return 'A introdução não pode ter mais de 1000 caracteres.';
  if (!v.corpo) return 'Escreve o corpo do comunicado.';
  if (v.corpo.length > 20000) return 'O corpo não pode ter mais de 20 000 caracteres.';
  return '';
}

function cmScheduleInputDate_(){
  var inp = cmEl_('cm-schedule-at');
  var val = inp ? String(inp.value || '').trim() : '';
  if (!val) return { error: 'Escolhe a data e a hora do envio agendado.' };
  var d = new Date(val);
  var ts = d.getTime();
  if (isNaN(ts)) return { error: 'A data/hora indicada é inválida.' };
  var nowTs = Date.now();
  if (ts < nowTs - 60000) return { error: 'A data/hora de agendamento não pode estar no passado.' };
  if (ts > nowTs + 365 * 86400000) return { error: 'O agendamento máximo é de 365 dias.' };
  return { date: d, iso: d.toISOString() };
}

function cmCheckDuplicate_(assunto){
  var norm = String(assunto || '').trim().toLowerCase();
  if (!norm) return '';
  var nowTs = Date.now();
  var hist = CM_UI.historico || [];
  for (var i = 0; i < hist.length; i++){
    var h = hist[i];
    if (String(h.assunto || '').trim().toLowerCase() !== norm) continue;
    if (h.estado === 'agendado'){
      return '⚠️ Já existe um comunicado AGENDADO com este assunto para ' + fmtDateTime(h.agendadoPara) + '.';
    }
    if ((h.estado === 'aceite' || h.estado === 'parcial') && h.enviadoEm){
      var dt = new Date(h.enviadoEm).getTime();
      if (!isNaN(dt) && nowTs - dt < 7 * 86400000){
        return '⚠️ Já foi enviado um comunicado com este assunto em ' + fmtDateTime(h.enviadoEm) + ' (' + (h.enviados || 0) + ' destinatários).';
      }
    }
  }
  return '';
}

function cmOnInput_(){
  var err = cmEl_('cm-error');
  if (err) err.textContent = '';
}

function cmPreview_(){
  if (CM_UI.sending) return;
  var err = cmEl_('cm-error');
  var v = cmValues_();
  var problema = cmValidate_(v);
  if (err) err.textContent = '';
  if (problema){ if (err) err.textContent = problema; return; }
  var btn = cmEl_('cm-preview');
  if (btn) btn.disabled = true;
  gsRun('api_adminPreviewComunicado', adminState.token, v.assunto, v.intro, v.corpo, cmFiltroPayload_()).then(function(res){
    if (btn) btn.disabled = false;
    if (!res || !res.ok){
      if (err) err.textContent = cmErroTexto_(res && res.error);
      return;
    }
    openEmailPreviewModal_(res.assunto, res.html, 'Pré-visualização do e-mail tal como será enviado. A assinatura é acrescentada automaticamente.', res.rev);
  }).catch(function(e){
    if (btn) btn.disabled = false;
    if (err) err.textContent = (e && e.message === 'resposta_invalida')
      ? 'O servidor devolveu uma resposta inesperada. Tenta outra vez.'
      : 'Não foi possível pré-visualizar. Verifica a ligação.';
  });
}

function cmSend_(){
  if (CM_UI.sending) return;
  var err = cmEl_('cm-error'), box = cmEl_('cm-result');
  var v = cmValues_();
  var problema = cmValidate_(v);
  if (err) err.textContent = '';
  if (box){ box.className = 'cm-result hidden'; box.innerHTML = ''; }
  if (problema){ if (err) err.textContent = problema; return; }

  var isSchedule = CM_UI.mode === 'schedule';
  var sch = isSchedule ? cmScheduleInputDate_() : null;
  if (sch && sch.error){
    if (err) err.textContent = sch.error;
    return;
  }

  var btn = cmEl_('cm-send');
  var labelBtn = isSchedule ? 'Agendar comunicado' : 'Enviar comunicado';
  if (btn){ btn.disabled = true; btn.textContent = 'A confirmar…'; }
  gsRun('api_adminComunicadoContagem', adminState.token, cmFiltroPayload_()).then(function(info){
    if (btn){ btn.disabled = false; btn.textContent = labelBtn; }
    if (!info || !info.ok){
      if (err) err.textContent = cmErroTexto_(info && info.error);
      return;
    }
    CM_UI.destinatarios = Number(info.destinatarios) || 0;
    cmRenderInfo_();
    var n = Number(info.destinatarios) || 0;
    if (!n){
      if (err) err.textContent = 'Não há destinatários selecionados. O envio foi cancelado.';
      return;
    }
    var dup = cmCheckDuplicate_(v.assunto);
    var aviso = (dup ? dup + '\n\n' : '') +
      (isSchedule
        ? ('Agendar este comunicado para ' + fmtDateTime(sch.iso) + '?\n\nAssunto: ' + v.assunto + '\nDestinatários previstos (no filtro atual): ' + n + ' utilizador' + (n === 1 ? '' : 'es') + ' em BCC.\n\nO gatilho de 10 minutos fará o envio na primeira execução após essa hora.')
        : ('Enviar este comunicado a ' + n + ' utilizador' + (n === 1 ? '' : 'es') + ' do CTE?\n\nAssunto: ' + v.assunto + '\n\nTodos os destinatários vão em BCC (cópia oculta): nenhum vê o email dos outros.\nO envio não pode ser desfeito.'));
    if (!window.confirm(aviso)) return;
    if (isSchedule) cmAgendarAgora_(v, sch.iso);
    else cmEnviarAgora_(v);
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = labelBtn; }
    if (err) err.textContent = 'Não foi possível confirmar os destinatários. Verifica a ligação e tenta outra vez.';
  });
}

function cmAgendarAgora_(v, iso){
  var err = cmEl_('cm-error'), box = cmEl_('cm-result');
  var btn = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  CM_UI.sending = true;
  if (btn){ btn.disabled = true; btn.textContent = 'A agendar…'; }
  if (prev) prev.disabled = true;
  if (clear) clear.disabled = true;
  gsRun('api_adminScheduleComunicado', adminState.token, v.assunto, v.intro, v.corpo, iso, cmFiltroPayload_()).then(function(res){
    cmFimEnvio_();
    if (!res || !res.ok){
      if (err) err.textContent = cmErroTexto_(res && res.error);
      return;
    }
    if (Array.isArray(res.historico)) CM_UI.historico = res.historico;
    if (res.triggers !== undefined) CM_UI.triggers = res.triggers;
    cmUpdateTriggerWarn_();
    cmRenderHistorico_();
    if (box){
      box.className = 'cm-result ok';
      box.innerHTML = '<p><b>Comunicado agendado</b></p>' +
        '<ul>' +
          '<li>Data/hora prevista: ' + esc(fmtDateTime(res.agendadoPara)) + '</li>' +
          '<li>Público-alvo: ' + esc(res.gruposLabel || '—') + ' (' + (Number(res.destinatarios) || 0) + ' destinatários)</li>' +
        '</ul>' +
        '<p class="cm-note">Podes cancelar o agendamento a qualquer momento na secção «Agendados» abaixo antes do envio.</p>';
    }
    toast('Comunicado agendado.');
  }).catch(function(){
    cmFimEnvio_();
    if (err) err.textContent = 'Não foi possível agendar o comunicado. Tenta novamente.';
  });
}

function cmEnviarAgora_(v){
  var err = cmEl_('cm-error'), box = cmEl_('cm-result');
  var btn = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  CM_UI.sending = true;
  if (btn){ btn.disabled = true; btn.textContent = 'A enviar…'; }
  if (prev) prev.disabled = true;
  if (clear) clear.disabled = true;
  if (box){
    box.className = 'cm-result';
    box.innerHTML = '<p style="margin:0">A enviar o comunicado… Pode demorar alguns segundos.</p>';
  }
  gsRunLong_('api_adminSendComunicado', adminState.token, v.assunto, v.intro, v.corpo, newClientId_(), cmFiltroPayload_()).then(function(res){
    cmFimEnvio_();
    if (!res || !res.ok){
      if (box){ box.className = 'cm-result hidden'; box.innerHTML = ''; }
      if (err) err.textContent = cmErroTexto_(res && res.error);
      return;
    }
    cmRenderResultado_(res);
    cmLoadInfo_();
    renderNotifyLog_();
    toast(res.duplicado ? 'Este envio já tinha sido processado.' : (res.enviados ? 'Pedido de envio aceite.' : 'O envio não foi aceite.'));
  }).catch(function(e){
    cmFimEnvio_();
    if (box){ box.className = 'cm-result hidden'; box.innerHTML = ''; }
    if (!err) return;
    err.textContent = (e && e.message === 'resposta_invalida')
      ? 'Resposta inesperada do servidor. Confirma no Histórico ou na folha «Avisos» se o envio foi processado antes de tentar outra vez.'
      : 'Não foi possível concluir o envio. Confirma no Histórico ou na folha «Avisos» se o envio foi processado antes de tentar outra vez.';
  });
}

function cmFimEnvio_(){
  CM_UI.sending = false;
  var btn = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  if (btn){ btn.disabled = false; btn.textContent = CM_UI.mode === 'schedule' ? 'Agendar comunicado' : 'Enviar comunicado'; }
  if (prev) prev.disabled = false;
  if (clear) clear.disabled = false;
}

function cmRenderResultado_(res){
  var box = cmEl_('cm-result');
  if (!box) return;
  var estado = res.estado || 'aceite';
  var cls = estado === 'aceite' ? 'ok' : (estado === 'falhou' ? 'err' : 'warn');
  var titulo = estado === 'aceite'
    ? 'Pedido de envio aceite'
    : (estado === 'parcial' ? 'Envio parcial' : 'Envio não aceite');
  var linhas = [];
  linhas.push('Estado: ' + (estado === 'aceite' ? 'pedido aceite pelo serviço de email' : estado === 'parcial' ? 'parcial — alguns destinatários podem não ter recebido' : 'nenhum lote foi aceite'));
  linhas.push('Destinatários previstos: ' + res.previstos + '.');
  linhas.push('Lotes aceites: ' + (res.lotesOk || 0) + ' de ' + (res.lotes || 0) + '.');
  linhas.push('Destinatários incluídos em pedidos aceites: ' + res.enviados + '.');
  if (res.falhados) linhas.push('Falhas: ' + res.falhados + ' destinatário(s) em ' + res.lotesFalhados + ' lote(s).');
  if (res.interrompidos) linhas.push('Não processados (quota ou tempo): ' + res.interrompidos + '.');
  if (res.semEmail) linhas.push('Utilizadores ativos sem email válido: ' + res.semEmail + '.');
  if (res.duplicado) linhas.push('Este pedido já tinha sido processado — não foi enviado outra vez.');
  if (res.quota != null) linhas.push('Quota diária restante: ' + res.quota + '.');

  box.className = 'cm-result ' + cls;
  box.innerHTML =
    '<p><b>' + esc(titulo) + '</b></p>' +
    '<ul>' + linhas.map(function(l){ return '<li>' + esc(l) + '</li>'; }).join('') + '</ul>' +
    '<p class="cm-note">Aceite não significa entregue: o serviço confirma que aceitou o pedido de envio, não a entrega na caixa de cada destinatário.</p>' +
    ((estado === 'parcial' || res.falhados) ? '<p class="cm-note">Para não duplicar envios, não repitas o comunicado completo. Confirma no Histórico ou na folha «Avisos» antes de reenviar.</p>' : '');
}

function cmEstadoLabel_(estado){
  var m = {
    agendado: 'Agendado',
    a_enviar: 'A enviar…',
    aceite: 'Enviado',
    parcial: 'Parcial',
    falhou: 'Falhou',
    cancelado: 'Cancelado'
  };
  return m[estado] || estado || '—';
}

function cmRenderHistorico_(){
  var sWrap = cmEl_('cm-sched-wrap'), sList = cmEl_('cm-sched-list'), hList = cmEl_('cm-hist-list');
  if (!sList || !hList) return;
  var all = CM_UI.historico || [];
  var sched = all.filter(function(r){ return r.estado === 'agendado' || r.estado === 'a_enviar'; });
  var past = all.filter(function(r){ return r.estado !== 'agendado' && r.estado !== 'a_enviar'; });

  if (sWrap) sWrap.classList.toggle('hidden', !sched.length);
  sList.innerHTML = '';
  sched.forEach(function(r){ sList.appendChild(cmHistItemEl_(r)); });

  hList.innerHTML = '';
  if (!past.length){
    hList.innerHTML = '<p class="muted">Ainda não há comunicados registados no histórico.</p>';
  } else {
    past.forEach(function(r){ hList.appendChild(cmHistItemEl_(r)); });
  }
}

function cmHistItemEl_(r){
  var row = document.createElement('div');
  row.className = 'cm-hist-item';

  var main = document.createElement('div');
  main.className = 'cm-hist-main';

  var head = document.createElement('div');
  head.className = 'cm-hist-head';
  var badge = document.createElement('span');
  badge.className = 'cm-badge ' + (r.estado || 'aceite');
  badge.textContent = cmEstadoLabel_(r.estado);
  var title = document.createElement('b');
  title.textContent = r.assunto || '(sem assunto)';
  head.appendChild(badge);
  head.appendChild(title);

  var meta = document.createElement('p');
  meta.className = 'cm-hist-meta';
  var partes = [];
  if (r.estado === 'agendado' || r.estado === 'a_enviar'){
    partes.push('Previsto para ' + fmtDateTime(r.agendadoPara));
  } else if (r.enviadoEm){
    partes.push('Enviado em ' + fmtDateTime(r.enviadoEm));
  } else if (r.criadoEm){
    partes.push('Criado em ' + fmtDateTime(r.criadoEm));
  }
  if (r.gruposLabel) partes.push(r.gruposLabel);
  if (r.estado === 'agendado' || r.estado === 'cancelado'){
    partes.push((Number(r.destinatarios) || 0) + ' destinatário(s) previsto(s)');
  } else {
    partes.push((Number(r.enviados) || 0) + ' de ' + (Number(r.destinatarios) || 0) + ' enviados');
  }
  meta.textContent = partes.join(' · ');

  main.appendChild(head);
  main.appendChild(meta);

  var acts = document.createElement('div');
  acts.className = 'cm-hist-actions';

  var btnVer = document.createElement('button');
  btnVer.type = 'button';
  btnVer.className = 'btn secondary cm-mini';
  btnVer.textContent = 'Ver';
  btnVer.addEventListener('click', function(){ cmAbrirDetalhe_(r); });
  acts.appendChild(btnVer);

  var btnReuse = document.createElement('button');
  btnReuse.type = 'button';
  btnReuse.className = 'btn secondary cm-mini';
  btnReuse.textContent = 'Reutilizar texto';
  btnReuse.addEventListener('click', function(){ cmReutilizar_(r); });
  acts.appendChild(btnReuse);

  if (r.estado === 'agendado'){
    var btnCan = document.createElement('button');
    btnCan.type = 'button';
    btnCan.className = 'btn danger cm-mini';
    btnCan.textContent = 'Cancelar';
    btnCan.addEventListener('click', function(){ cmCancelarAgendado_(r, btnCan); });
    acts.appendChild(btnCan);
  }

  row.appendChild(main);
  row.appendChild(acts);
  return row;
}

function cmAbrirDetalhe_(r){
  var det = [
    { label: 'Estado', value: cmEstadoLabel_(r.estado) },
    { label: 'Grupos / público', value: r.gruposLabel || '—' },
    { label: 'Destinatários previstos', value: String(Number(r.destinatarios) || 0) }
  ];
  if (r.estado === 'agendado' || r.estado === 'a_enviar'){
    det.push({ label: 'Agendado para', value: fmtDateTime(r.agendadoPara) });
  } else {
    det.push({ label: 'Enviados', value: String(Number(r.enviados) || 0) });
    if (r.falhados) det.push({ label: 'Falhados', value: String(Number(r.falhados) || 0) });
    if (r.enviadoEm) det.push({ label: 'Enviado em', value: fmtDateTime(r.enviadoEm) });
  }
  if (r.criadoEm) det.push({ label: 'Registado em', value: fmtDateTime(r.criadoEm) });
  det.push({ label: 'Introdução', value: r.intro || '—', wide: true });
  det.push({ label: 'Corpo', value: r.corpo || '—', wide: true });
  if (r.erro) det.push({ label: 'Detalhe de erro', value: r.erro, wide: true });
  openRowModal_({
    kicker: 'Comunicado',
    title: r.assunto || '(sem assunto)',
    subtitle: 'Registo sem endereços de e-mail.',
    details: det
  });
}

function cmReutilizar_(r){
  if (CM_UI.sending) return;
  var cur = cmValues_();
  if ((cur.assunto || cur.intro || cur.corpo) && !window.confirm('Substituir o texto atual do formulário pelo conteúdo deste comunicado?')) return;
  var a = cmEl_('cm-assunto'), i = cmEl_('cm-intro'), c = cmEl_('cm-corpo');
  if (a) a.value = r.assunto || '';
  if (i) i.value = r.intro || '';
  if (c) c.value = r.corpo || '';
  cmOnInput_();
  if (a && a.scrollIntoView) a.scrollIntoView({ behavior: 'smooth', block: 'center' });
  toast('Texto carregado no editor.');
}

function cmCancelarAgendado_(r, btn){
  if (!window.confirm('Cancelar o comunicado agendado «' + (r.assunto || '') + '»?\n\nPrevisto para ' + fmtDateTime(r.agendadoPara) + '. Não será enviado.')) return;
  if (btn){ btn.disabled = true; btn.textContent = 'A cancelar…'; }
  gsRun('api_adminCancelComunicadoAgendado', adminState.token, r.id).then(function(res){
    if (btn){ btn.disabled = false; btn.textContent = 'Cancelar'; }
    if (!res || !res.ok){
      toast(cmErroTexto_(res && res.error));
      cmLoadHistorico_();
      return;
    }
    if (Array.isArray(res.historico)) CM_UI.historico = res.historico;
    cmRenderHistorico_();
    toast('Agendamento cancelado.');
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = 'Cancelar'; }
    toast('Não foi possível cancelar o agendamento.');
  });
}

function cmClear_(){
  if (CM_UI.sending) return;
  var v = cmValues_();
  var tem = v.assunto || v.intro || v.corpo;
  if (tem && !window.confirm('Limpar o comunicado?\n\nO texto escrito é descartado. Nenhum email é enviado e os dados guardados noutros locais não são alterados.')) return;
  ['cm-assunto', 'cm-intro', 'cm-corpo'].forEach(function(id){
    var el = cmEl_(id);
    if (el) el.value = '';
  });
  var err = cmEl_('cm-error');
  if (err) err.textContent = '';
  var box = cmEl_('cm-result');
  if (box){ box.className = 'cm-result hidden'; box.innerHTML = ''; }
  var a = cmEl_('cm-assunto');
  if (a && a.focus) a.focus();
}

// Formatação simples e segura: insere marcadores no texto (o servidor escapa tudo).
function cmFormat_(kind){
  var ta = cmEl_('cm-corpo');
  if (!ta) return;
  var ini = ta.selectionStart || 0, fim = ta.selectionEnd || 0, val = String(ta.value || '');
  var sel = val.slice(ini, fim);
  var antes = '', depois = '', texto = sel;
  if (kind === 'bold'){ antes = '**'; depois = '**'; if (!sel) texto = 'texto a negrito'; }
  else if (kind === 'italic'){ antes = '_'; depois = '_'; if (!sel) texto = 'texto em itálico'; }
  else if (kind === 'ul'){
    texto = (sel || 'primeiro ponto').split('\n').map(function(l){ return '- ' + l.replace(/^\s*-\s+/, ''); }).join('\n');
    antes = (ini === 0 || val.charAt(ini - 1) === '\n') ? '' : '\n';
    depois = (fim >= val.length || val.charAt(fim) === '\n') ? '' : '\n';
  } else if (kind === 'link'){
    texto = '[' + (sel || 'texto da ligação') + '](https://)';
  } else return;
  ta.value = val.slice(0, ini) + antes + texto + depois + val.slice(fim);
  var pos = ini + antes.length + texto.length;
  if (ta.focus) ta.focus();
  if (ta.setSelectionRange){
    if (kind === 'link'){
      var inicioUrl = ini + antes.length + 1 + (sel || 'texto da ligação').length + 3;
      ta.setSelectionRange(inicioUrl, inicioUrl + 8);
    } else {
      ta.setSelectionRange(pos, pos);
    }
  }
  cmOnInput_();
}

function cmErroTexto_(codigo){
  var m = {
    sessao_invalida: 'A sessão de administração expirou. Volta a entrar no painel.',
    assunto_invalido: 'O assunto é obrigatório e não pode ter mais de 150 caracteres.',
    intro_invalida: 'A introdução é obrigatória e não pode ter mais de 1000 caracteres.',
    corpo_invalido: 'O corpo é obrigatório e não pode ter mais de 20 000 caracteres.',
    sem_destinatarios: 'Não há utilizadores ativos com email válido. O envio foi cancelado.',
    quota_esgotada: 'A quota diária de email do serviço está esgotada. Tenta novamente amanhã.',
    ocupado: 'O sistema está ocupado com outro envio. Tenta novamente dentro de instantes.',
    demasiados_destinatarios: 'Há demasiados destinatários para um único comunicado.',
    data_invalida: 'A data e hora de agendamento são inválidas.',
    data_no_passado: 'A data/hora de agendamento não pode estar no passado.',
    data_muito_distante: 'O agendamento máximo é de 365 dias.',
    ja_processado: 'Este comunicado já começou a ser enviado ou foi cancelado.',
    nao_encontrado: 'Comunicado não encontrado.'
  };
  return m[codigo] || 'Não foi possível concluir a operação.';
}

/* ============================================================
   GAVETA DE NAVEGAÇÃO MÓVEL ("MAIS") — ADMINISTRAÇÃO
   Mantém 4 separadores principais fixos em baixo e agrupa os
   restantes numa folha deslizante fácil de tocar.
   ============================================================ */
function renderAdminMoreSheet_(){
  var body = document.getElementById('admin-more-body');
  var nav = document.querySelector('#scr-admin-dash .sidenav .nav');
  if (!body || !nav) return;
  body.innerHTML = '';
  var curGroup = null, curGrid = null;
  Array.prototype.forEach.call(nav.children, function(el){
    if (el.classList.contains('nav-group')){
      curGroup = document.createElement('div');
      curGroup.className = 'mob-sheet-group';
      var h = document.createElement('h4');
      h.textContent = el.textContent;
      curGroup.appendChild(h);
      curGrid = document.createElement('div');
      curGrid.className = 'mob-sheet-grid';
      curGroup.appendChild(curGrid);
      body.appendChild(curGroup);
    } else if (el.classList.contains('tab-btn') && curGrid){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'mob-sheet-item' + (el.classList.contains('active') ? ' active' : '');
      var ic = el.querySelector('svg');
      if (ic) b.appendChild(ic.cloneNode(true));
      var sp = document.createElement('span');
      sp.textContent = el.getAttribute('data-label') || el.textContent.trim();
      b.appendChild(sp);
      var cnt = el.querySelector('.cnt');
      if (cnt && !cnt.classList.contains('hidden') && cnt.textContent){
        var em = document.createElement('em');
        em.className = 'cnt';
        em.textContent = cnt.textContent;
        b.appendChild(em);
      }
      b.addEventListener('click', function(){
        closeAdminMoreSheet_();
        el.click();
      });
      curGrid.appendChild(b);
    }
  });
  var actions = document.createElement('div');
  actions.className = 'mob-sheet-actions';

  var refBtn = document.createElement('button');
  refBtn.type = 'button';
  refBtn.className = 'btn secondary';
  refBtn.textContent = 'Atualizar dados';
  refBtn.addEventListener('click', function(){ closeAdminMoreSheet_(); refreshDashboard(false); });
  actions.appendChild(refBtn);

  var themeBtn = document.createElement('button');
  themeBtn.type = 'button';
  themeBtn.className = 'btn secondary';
  themeBtn.textContent = currentTheme() === 'dark' ? 'Mudar para modo claro' : 'Mudar para modo escuro';
  themeBtn.addEventListener('click', function(){
    applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
    renderAdminMoreSheet_();
  });
  actions.appendChild(themeBtn);

  var homeLink = document.createElement('a');
  homeLink.href = './';
  homeLink.className = 'btn secondary';
  homeLink.textContent = 'Abrir página inicial';
  actions.appendChild(homeLink);

  var logoutBtn = document.createElement('button');
  logoutBtn.type = 'button';
  logoutBtn.className = 'btn secondary';
  logoutBtn.textContent = 'Terminar sessão';
  logoutBtn.addEventListener('click', function(){ closeAdminMoreSheet_(); adminLogout_(); });
  actions.appendChild(logoutBtn);

  body.appendChild(actions);
}
function openAdminMoreSheet_(){
  var sheet = document.getElementById('admin-more-sheet');
  var btn = document.getElementById('nav-more-btn');
  if (!sheet) return;
  renderAdminMoreSheet_();
  iosMorphOpen_(sheet);
  if (btn) btn.setAttribute('aria-expanded', 'true');
  document.body.classList.add('em-modal-open');
}
function closeAdminMoreSheet_(){
  var sheet = document.getElementById('admin-more-sheet');
  var btn = document.getElementById('nav-more-btn');
  if (!sheet || sheet.classList.contains('hidden')) return;
  if (btn) btn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(sheet, null, 240);
}
(function initAdminMoreSheet_(){
  var moreBtn = document.getElementById('nav-more-btn');
  var closeBtn = document.getElementById('admin-more-close');
  var sheet = document.getElementById('admin-more-sheet');
  if (moreBtn) moreBtn.addEventListener('click', openAdminMoreSheet_);
  if (closeBtn) closeBtn.addEventListener('click', closeAdminMoreSheet_);
  if (sheet) sheet.addEventListener('click', function(e){ if (e.target && e.target.getAttribute('data-close-sheet')) closeAdminMoreSheet_(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') closeAdminMoreSheet_(); });
})();

/* ============================================================
   LEITOR DE CÓDIGOS QR PELA CÂMARA (PÁGINA INICIAL PÚBLICA)
   Usa BarcodeDetector nativo quando disponível e jsQR local
   como alternativa universal (iOS Safari, Firefox, desktop).
   ============================================================ */
var QR_SCAN = {
  stream: null, raf: 0, detector: null, active: false, torchOn: false, jsqrLoading: null,
  facingMode: 'environment', devices: [], deviceId: '', redirectTimer: 0, audioCtx: null
};

function unlockQrAudio_(){
  try{
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!QR_SCAN.audioCtx || QR_SCAN.audioCtx.state === 'closed'){
      QR_SCAN.audioCtx = new Ctx();
    }
    if (QR_SCAN.audioCtx.state === 'suspended') QR_SCAN.audioCtx.resume();
  } catch (e){}
}

function playQrSuccessFeedback_(){
  try{
    if (navigator.vibrate) navigator.vibrate([70, 35, 90]);
  } catch (e){}
  try{
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    var ctx = (QR_SCAN.audioCtx && QR_SCAN.audioCtx.state !== 'closed') ? QR_SCAN.audioCtx : new Ctx();
    if (ctx.state === 'suspended') ctx.resume();
    var t0 = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, t0);
    osc.frequency.setValueAtTime(1318.5, t0 + 0.08);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.22, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.23);
  } catch (e){}
}

function loadJsQr_(){
  if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
  if (QR_SCAN.jsqrLoading) return QR_SCAN.jsqrLoading;
  QR_SCAN.jsqrLoading = new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = './jsqr.js';
    s.async = true;
    s.onload = function(){
      if (typeof window.jsQR === 'function') resolve(window.jsQR);
      else reject(new Error('jsqr_indisponivel'));
    };
    s.onerror = function(){ QR_SCAN.jsqrLoading = null; reject(new Error('jsqr_erro')); };
    document.head.appendChild(s);
  });
  return QR_SCAN.jsqrLoading;
}

function parseSafeQrRoute_(raw){
  var txt = String(raw || '').trim();
  if (!txt) return null;
  var search = '';
  try{
    if (txt.charAt(0) === '?'){
      search = txt;
    } else if (/^https?:/i.test(txt)){
      var u = new URL(txt);
      if (u.origin !== window.location.origin) return null;
      search = u.search;
    } else {
      return null;
    }
    var p = new URLSearchParams(search);
    var out = new URLSearchParams();
    if (p.get('cab')) out.set('cab', p.get('cab'));
    else if (p.get('pc')) out.set('pc', p.get('pc'));
    else if (p.get('sala')) {
      out.set('sala', p.get('sala'));
      if (p.get('mob')) out.set('mob', p.get('mob'));
      if (p.get('mesa')) out.set('mesa', p.get('mesa'));
    } else if (p.get('mob')) {
      out.set('sala', p.get('mob'));
      out.set('mob', '1');
    } else if (p.get('prof') === '1') out.set('prof', '1');
    else return null;
    return './?' + out.toString();
  } catch (e){ return null; }
}

function setQrStatus_(msg, isErr, isOk){
  var el = document.getElementById('qr-scan-status');
  var bar = document.getElementById('qr-hexi-mini');
  var av = document.getElementById('qr-hexi-avatar');
  if (el){
    el.textContent = msg;
    el.classList.toggle('is-err', !!isErr);
  }
  if (bar){
    bar.classList.toggle('is-err', !!isErr);
    bar.classList.toggle('is-ok', !!isOk && !isErr);
  }
  if (av && typeof hexiSetMood_ === 'function'){
    hexiSetMood_(av, isErr ? 'alert' : (isOk ? 'happy' : 'attentive'), !!isOk);
  }
}

function stopQrStream_(){
  QR_SCAN.active = false;
  if (QR_SCAN.raf){ cancelAnimationFrame(QR_SCAN.raf); QR_SCAN.raf = 0; }
  if (QR_SCAN.stream){
    try{ QR_SCAN.stream.getTracks().forEach(function(t){ t.stop(); }); } catch (e){}
    QR_SCAN.stream = null;
  }
  QR_SCAN.torchOn = false;
  var tb = document.getElementById('qr-torch-btn');
  if (tb){ tb.classList.add('hidden'); tb.textContent = 'Lanterna'; }
  var v = document.getElementById('qr-video');
  if (v) v.srcObject = null;
}

function handleDecodedQr_(raw){
  if (QR_SCAN.redirectTimer) return true;
  var target = parseSafeQrRoute_(raw);
  if (!target){
    setQrStatus_('Este código QR não pertence ao Inventário CTE. Tenta o QR da valência, do computador ou da mesa.', true);
    return false;
  }
  stopQrStream_();
  var vp = document.getElementById('qr-viewport');
  if (vp) vp.classList.add('is-ok');
  playQrSuccessFeedback_();
  setQrStatus_('Código reconhecido! A abrir…', false, true);
  QR_SCAN.redirectTimer = setTimeout(function(){
    QR_SCAN.redirectTimer = 0;
    window.location.href = target;
  }, 240);
  return true;
}

function scanQrTick_(){
  if (!QR_SCAN.active) return;
  var v = document.getElementById('qr-video');
  var c = document.getElementById('qr-canvas');
  if (!v || !c || v.readyState < 2){
    QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
    return;
  }
  if (QR_SCAN.detector){
    QR_SCAN.detector.detect(v).then(function(codes){
      if (!QR_SCAN.active) return;
      if (codes && codes.length && codes[0].rawValue && handleDecodedQr_(codes[0].rawValue)) return;
      QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
    }).catch(function(){
      if (QR_SCAN.active) QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
    });
    return;
  }
  if (typeof window.jsQR === 'function'){
    var w = Math.min(v.videoWidth || 640, 640);
    var h = Math.round((v.videoHeight || 480) * (w / (v.videoWidth || 640)));
    c.width = w; c.height = h;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    var img = ctx.getImageData(0, 0, w, h);
    var res = window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
    if (res && res.data && handleDecodedQr_(res.data)) return;
  }
  QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
}

function refreshQrDevices_(track){
  var switchBtn = document.getElementById('qr-switch-cam');
  var vp = document.getElementById('qr-viewport');
  var settings = (track && track.getSettings) ? track.getSettings() : {};
  if (settings.deviceId) QR_SCAN.deviceId = settings.deviceId;
  if (vp){
    var isFront = settings.facingMode ? (settings.facingMode === 'user') : (QR_SCAN.facingMode === 'user');
    vp.classList.toggle('is-front', isFront);
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices){
    if (switchBtn) switchBtn.classList.add('hidden');
    return;
  }
  navigator.mediaDevices.enumerateDevices().then(function(list){
    var cams = (list || []).filter(function(d){ return d.kind === 'videoinput'; });
    QR_SCAN.devices = cams;
    if (switchBtn) switchBtn.classList.toggle('hidden', cams.length < 2);
  }).catch(function(){
    if (switchBtn) switchBtn.classList.add('hidden');
  });
}

function startQrCamera_(){
  stopQrStream_();
  QR_SCAN.active = true;
  var vp = document.getElementById('qr-viewport');
  var permHelp = document.getElementById('qr-perm-help');
  var switchBtn = document.getElementById('qr-switch-cam');
  if (permHelp) permHelp.classList.add('hidden');
  if (vp){ vp.classList.remove('hidden', 'is-ok', 'is-front'); }
  if (switchBtn && QR_SCAN.devices.length < 2) switchBtn.classList.add('hidden');
  setQrStatus_('A pedir permissão para a câmara…', false);

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    setQrStatus_('Este navegador não permite aceder à câmara aqui. Usa o botão "Escolher imagem com QR".', true);
    return;
  }

  var initDecoder = ('BarcodeDetector' in window)
    ? (function(){ try{ QR_SCAN.detector = new window.BarcodeDetector({ formats: ['qr_code'] }); return Promise.resolve(); } catch (e){ QR_SCAN.detector = null; return loadJsQr_(); } })()
    : loadJsQr_();

  initDecoder.then(function(){
    var videoConstraints = QR_SCAN.deviceId
      ? { deviceId: { exact: QR_SCAN.deviceId } }
      : { facingMode: { ideal: QR_SCAN.facingMode } };
    return navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false }).catch(function(err){
      if (QR_SCAN.deviceId && err && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')){
        QR_SCAN.deviceId = '';
        return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: QR_SCAN.facingMode } }, audio: false });
      }
      throw err;
    });
  }).then(function(stream){
    if (!QR_SCAN.active){ stream.getTracks().forEach(function(t){ t.stop(); }); return; }
    QR_SCAN.stream = stream;
    var v = document.getElementById('qr-video');
    v.srcObject = stream;
    var track = stream.getVideoTracks && stream.getVideoTracks()[0];
    var tb = document.getElementById('qr-torch-btn');
    if (tb && track && track.getCapabilities){
      try{
        var caps = track.getCapabilities();
        if (caps && caps.torch) tb.classList.remove('hidden');
      } catch (e){}
    }
    refreshQrDevices_(track);
    setQrStatus_('Aponta a câmara para o código QR…', false);
    QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
  }).catch(function(err){
    var denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError' || err.name === 'SecurityError');
    if (denied){
      if (vp) vp.classList.add('hidden');
      if (permHelp) permHelp.classList.remove('hidden');
      setQrStatus_('Permissão da câmara recusada. Segue os passos acima ou escolhe uma imagem com QR.', true);
    } else {
      setQrStatus_('Não foi possível iniciar a câmara. Tenta escolher uma imagem com o código QR.', true);
    }
  });
}

function openQrScanner_(){
  var modal = document.getElementById('qr-scan-modal');
  if (!modal) return;
  if (QR_SCAN.redirectTimer){ clearTimeout(QR_SCAN.redirectTimer); QR_SCAN.redirectTimer = 0; }
  unlockQrAudio_();
  QR_SCAN.facingMode = 'environment';
  QR_SCAN.deviceId = '';
  QR_SCAN.devices = [];
  iosMorphOpen_(modal);
  document.body.classList.add('em-modal-open');
  startQrCamera_();
}

function closeQrScanner_(){
  if (QR_SCAN.redirectTimer){ clearTimeout(QR_SCAN.redirectTimer); QR_SCAN.redirectTimer = 0; }
  stopQrStream_();
  var vp = document.getElementById('qr-viewport');
  var permHelp = document.getElementById('qr-perm-help');
  var switchBtn = document.getElementById('qr-switch-cam');
  if (vp) vp.classList.remove('hidden', 'is-ok', 'is-front');
  if (permHelp) permHelp.classList.add('hidden');
  if (switchBtn) switchBtn.classList.add('hidden');
  var modal = document.getElementById('qr-scan-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, null, 240);
}

(function initQrScannerUi_(){
  var openBtn = document.getElementById('lp-scan-btn');
  var closeBtn = document.getElementById('qr-scan-close');
  var cancelBtn = document.getElementById('qr-scan-cancel');
  var retryBtn = document.getElementById('qr-retry-btn');
  var switchBtn = document.getElementById('qr-switch-cam');
  var modal = document.getElementById('qr-scan-modal');
  var torchBtn = document.getElementById('qr-torch-btn');
  var fileInp = document.getElementById('qr-file-input');

  if (openBtn) openBtn.addEventListener('click', openQrScanner_);
  if (closeBtn) closeBtn.addEventListener('click', closeQrScanner_);
  if (cancelBtn) cancelBtn.addEventListener('click', closeQrScanner_);
  if (retryBtn) retryBtn.addEventListener('click', function(){
    unlockQrAudio_();
    startQrCamera_();
  });
  if (switchBtn) switchBtn.addEventListener('click', function(){
    var cams = QR_SCAN.devices || [];
    if (cams.length > 1){
      var idx = cams.findIndex(function(d){ return d.deviceId === QR_SCAN.deviceId; });
      var next = cams[(idx + 1) % cams.length];
      QR_SCAN.deviceId = next ? next.deviceId : '';
    } else {
      QR_SCAN.deviceId = '';
    }
    QR_SCAN.facingMode = QR_SCAN.facingMode === 'environment' ? 'user' : 'environment';
    startQrCamera_();
  });
  if (modal) modal.addEventListener('click', function(e){ if (e.target === modal) closeQrScanner_(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape') closeQrScanner_(); });
  document.addEventListener('visibilitychange', function(){ if (document.hidden && QR_SCAN.active) closeQrScanner_(); });

  if (torchBtn){
    torchBtn.addEventListener('click', function(){
      var track = QR_SCAN.stream && QR_SCAN.stream.getVideoTracks && QR_SCAN.stream.getVideoTracks()[0];
      if (!track || !track.applyConstraints) return;
      QR_SCAN.torchOn = !QR_SCAN.torchOn;
      track.applyConstraints({ advanced: [{ torch: QR_SCAN.torchOn }] }).then(function(){
        torchBtn.textContent = QR_SCAN.torchOn ? 'Desligar lanterna' : 'Lanterna';
      }).catch(function(){ QR_SCAN.torchOn = !QR_SCAN.torchOn; });
    });
  }

  if (fileInp){
    fileInp.addEventListener('change', function(){
      var f = fileInp.files && fileInp.files[0];
      fileInp.value = '';
      if (!f) return;
      unlockQrAudio_();
      setQrStatus_('A analisar imagem…', false);
      loadJsQr_().then(function(jsQR){
        var url = URL.createObjectURL(f);
        var im = new Image();
        im.onload = function(){
          URL.revokeObjectURL(url);
          var max = 1024, scale = Math.min(1, max / Math.max(im.width, im.height));
          var w = Math.max(1, Math.round(im.width * scale)), h = Math.max(1, Math.round(im.height * scale));
          var c = document.getElementById('qr-canvas');
          c.width = w; c.height = h;
          var ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(im, 0, 0, w, h);
          var data = ctx.getImageData(0, 0, w, h);
          var res = jsQR(data.data, w, h);
          if (!res || !res.data){
            setQrStatus_('Não foi possível detetar um código QR nessa imagem.', true);
            return;
          }
          handleDecodedQr_(res.data);
        };
        im.onerror = function(){ URL.revokeObjectURL(url); setQrStatus_('Não foi possível ler a imagem escolhida.', true); };
        im.src = url;
      }).catch(function(){ setQrStatus_('Erro ao carregar o leitor de QR.', true); });
    });
  }
})();

/* ============================================================
   HEXI — Mascote geométrica viva e personalização leve (pt-PT)
   Deriva saudações, humores, estatísticas leves e dicas contextuais
   exclusivamente dos dados já presentes na sessão (zero pedidos extra).
   ============================================================ */
var HEXI_SVG_INNER = '<svg viewBox="0 0 512 512" shape-rendering="geometricPrecision" focusable="false"><g class="hexi-inner"><path class="hexi-body" fill="#2C6AE5" stroke="#1E4DB8" stroke-opacity="0.32" stroke-width="4" d="M240 38 Q256 28 272 38 L446 138 Q462 148 462 166 L462 346 Q462 364 446 374 L272 474 Q256 484 240 474 L66 374 Q50 364 50 346 L50 166 Q50 148 66 138 Z"/><path class="hexi-sheen" fill="none" stroke="#FFFFFF" stroke-opacity="0.32" stroke-width="11" stroke-linecap="round" d="M104 150 L242 70 Q256 62 270 70 L408 150"/><rect class="hexi-visor-bg" fill="#060E29" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="5" x="110" y="182" width="292" height="106" rx="53"/><path class="hexi-visor-glint" fill="none" stroke="#FFFFFF" stroke-opacity="0.14" stroke-width="7" stroke-linecap="round" d="M168 197 H344"/><g class="hexi-eye-group"><rect class="hexi-eye" fill="#FBBF24" x="150" y="203" width="64" height="64" rx="18"/><circle class="hexi-eye-glint" fill="#FEF3C7" cx="171" cy="223" r="9"/></g><rect class="hexi-wink" fill="#FFFFFF" x="280" y="220" width="80" height="30" rx="15"/><path class="hexi-smile" fill="none" stroke="#FFFFFF" stroke-width="24" stroke-linecap="round" d="M214 334 A44 44 0 0 0 298 334"/></g></svg>';
var HEXI_VISITS_KEY = 'cte-hexi-visits-v1';
var HEXI_INTRO_KEY = 'cte-hexi-intro-v1';
var hexiTipIdx_ = {};
var hexiLastKioskVisit_ = '';
var hexiLastProfVisit_ = '';

function hexiFirstName_(nome){
  var s = String(nome || '').trim();
  if (!s) return '';
  s = s.replace(/^(prof\.?a?|dr\.?a?|eng\.?a?)\s+/i, '').trim();
  var part = s.split(/\s+/)[0] || '';
  return part.replace(/[,:;!?]+$/g, '');
}
function hexiSaudacaoHora_(){
  var h = new Date().getHours();
  if (h < 12) return { txt: 'Bom dia', periodo: 'manha' };
  if (h < 20) return { txt: 'Boa tarde', periodo: 'tarde' };
  return { txt: 'Boa noite', periodo: 'noite' };
}
function hexiSetMood_(el, mood, replay){
  if (!el) return;
  if (replay){
    el.setAttribute('data-mood', '');
    void el.offsetWidth;
  }
  el.setAttribute('data-mood', mood || 'idle');
}
function hexiPokeEl_(el){
  if (!el) return;
  el.classList.remove('hexi-poke');
  void el.offsetWidth;
  el.classList.add('hexi-poke');
  clearTimeout(el._pokeT);
  el._pokeT = setTimeout(function(){ el.classList.remove('hexi-poke'); }, 450);
}
function hexiEmptyBlock_(mood, title, body, opts){
  var box = document.createElement('div');
  box.className = 'hexi-empty' + ((opts && opts.compact) ? ' hexi-empty--compact' : '');
  var av = document.createElement('span');
  av.className = 'hexi-avatar';
  av.setAttribute('data-hexi-poke', '');
  av.setAttribute('data-mood', mood || 'empty');
  av.setAttribute('aria-hidden', 'true');
  av.innerHTML = HEXI_SVG_INNER;
  box.appendChild(av);
  if (title){
    var st = document.createElement('strong');
    st.textContent = title;
    box.appendChild(st);
  }
  if (body){
    var p = document.createElement('p');
    p.textContent = body;
    box.appendChild(p);
  }
  return box;
}
function hexiEmptyRow_(colSpan, mood, title, body){
  var tr = document.createElement('tr');
  var td = document.createElement('td');
  td.colSpan = colSpan || 1;
  td.className = 'hexi-empty-cell';
  td.appendChild(hexiEmptyBlock_(mood || 'empty', title, body, { compact: true }));
  tr.appendChild(td);
  return tr;
}
function hexiRenderChips_(wrap, chips){
  if (!wrap) return;
  wrap.innerHTML = '';
  (chips || []).forEach(function(ch){
    var el = document.createElement(typeof ch.onClick === 'function' ? 'button' : 'span');
    el.className = 'hexi-chip' + (ch.cls ? ' ' + ch.cls : '');
    if (el.tagName === 'BUTTON'){
      el.type = 'button';
      el.addEventListener('click', ch.onClick);
    }
    el.textContent = ch.label;
    wrap.appendChild(el);
  });
}
function hexiTrackVisit_(scopeKey){
  if (!scopeKey) return null;
  try{
    var raw = localStorage.getItem(HEXI_VISITS_KEY);
    var map = raw ? JSON.parse(raw) : {};
    if (!map || typeof map !== 'object') map = {};
    var hoje = new Date().toISOString().slice(0, 10);
    var rec = map[scopeKey] || { dia: hoje, hojeCount: 0, total: 0 };
    if (rec.dia === hoje){
      rec.hojeCount = (Number(rec.hojeCount) || 0) + 1;
    } else {
      rec.dia = hoje;
      rec.hojeCount = 1;
    }
    rec.total = (Number(rec.total) || 0) + 1;
    map[scopeKey] = rec;
    localStorage.setItem(HEXI_VISITS_KEY, JSON.stringify(map));
    return rec;
  } catch (e){
    return null;
  }
}

function renderLandingHexi_(){
  var titleEl = document.getElementById('lp-hexi-title');
  var subEl = document.getElementById('lp-hexi-sub');
  var bar = document.getElementById('lp-hexi-bar');
  if (!titleEl || !subEl || !bar) return;
  var s = hexiSaudacaoHora_();
  var av = bar.querySelector('.hexi-avatar');
  if (s.periodo === 'manha'){
    titleEl.textContent = s.txt + '! Sou o Hexi.';
    subEl.textContent = 'Pronto para mais um dia no CTE? Aponta ao QR e começa num instante.';
    hexiSetMood_(av, 'welcome', false);
  } else if (s.periodo === 'tarde'){
    titleEl.textContent = s.txt + '! Sou o Hexi.';
    subEl.textContent = 'Precisas de material ou de um posto de trabalho? Está tudo à distância de um toque.';
    hexiSetMood_(av, 'welcome', false);
  } else {
    titleEl.textContent = s.txt + '! Sou o Hexi.';
    subEl.textContent = 'A fechar o dia? Dá uma olhada rápida às devoluções antes de sair.';
    hexiSetMood_(av, 'idle', false);
  }
}

function renderKioskHexi_(isNewEntry){
  var card = document.getElementById('kiosk-hexi-card');
  var av = document.getElementById('kiosk-hexi-avatar');
  var titleEl = document.getElementById('kiosk-hexi-title');
  var subEl = document.getElementById('kiosk-hexi-sub');
  var chipsWrap = document.getElementById('kiosk-hexi-chips');
  if (!card || !kioskData || !kioskData.user) return;

  var s = hexiSaudacaoHora_();
  var nome = hexiFirstName_(kioskData.user.nome);
  var holdings = Array.isArray(kioskData.holdings) ? kioskData.holdings : [];
  var late = holdings.filter(function(h){ return h.atraso; });
  var devHoje = Array.isArray(kioskData.devolvidosHoje) ? kioskData.devolvidosHoje : [];
  var pendentes = (Array.isArray(kioskData.pedidos) ? kioskData.pedidos : []).filter(function(p){ return p.estado === 'pendente'; });

  titleEl.textContent = nome ? (s.txt + ', ' + nome + '!') : (s.txt + '!');

  if (late.length){
    card.setAttribute('data-tone', 'alert');
    subEl.textContent = late.length === 1
      ? 'Tens 1 item em atraso — devolve-o primeiro para ficar tudo direitinho.'
      : ('Tens ' + late.length + ' itens em atraso — devolve-os primeiro quando puderes.');
    hexiSetMood_(av, 'alert', !!isNewEntry);
  } else if (kioskState.returnOnly){
    card.setAttribute('data-tone', 'info');
    subEl.textContent = holdings.length
      ? 'Esta valência está só em modo devolução. Deixa aqui o que já não precisas.'
      : 'Sem material por devolver nesta valência. Obrigado!';
    hexiSetMood_(av, holdings.length ? 'attentive' : 'happy', !!isNewEntry);
  } else if (!holdings.length){
    card.setAttribute('data-tone', 'happy');
    subEl.textContent = 'Tudo em dia por aqui! Que precisas para a aula?';
    hexiSetMood_(av, isNewEntry ? 'welcome' : 'happy', !!isNewEntry);
  } else {
    card.setAttribute('data-tone', 'info');
    subEl.textContent = 'Bom ritmo! Tens ' + holdings.length + ' ' + (holdings.length === 1 ? 'item contigo' : 'itens contigo') + ' dentro do prazo.';
    hexiSetMood_(av, isNewEntry ? 'welcome' : 'idle', !!isNewEntry);
  }

  var chips = [];
  if (late.length) chips.push({ label: '⏰ ' + late.length + ' em atraso', cls: 'is-warn', onClick: showReturnView });
  if (holdings.length) chips.push({ label: '📦 ' + holdings.length + ' em uso', cls: late.length ? 'is-amber' : '', onClick: showReturnView });
  else chips.push({ label: '✓ Sem atrasos', cls: 'is-ok' });
  if (devHoje.length) chips.push({ label: '↩️ ' + devHoje.length + (devHoje.length === 1 ? ' devolvido hoje' : ' devolvidos hoje'), cls: 'is-ok' });
  if (pendentes.length) chips.push({ label: '⏳ ' + pendentes.length + (pendentes.length === 1 ? ' pedido pendente' : ' pedidos pendentes'), cls: 'is-amber' });

  var visitKey = 'kiosk:' + String(kioskData.user.role || 'aluno') + ':' + String(nome || 'user').toLowerCase();
  if (isNewEntry && hexiLastKioskVisit_ !== kioskState.token){
    hexiLastKioskVisit_ = kioskState.token;
    var rec = hexiTrackVisit_(visitKey);
    if (rec && rec.hojeCount > 1) chips.push({ label: '👋 ' + rec.hojeCount + '.ª visita hoje', cls: 'is-visit' });
  }
  hexiRenderChips_(chipsWrap, chips);
}

function hexiUpdateDone_(kind){
  var msgEl = document.getElementById('done-msg');
  var av = document.getElementById('done-hexi-avatar');
  var wrap = document.getElementById('hexi-done-wrap');
  var nome = (kioskData && kioskData.user) ? hexiFirstName_(kioskData.user.nome) : '';
  var sufixo = nome ? (', ' + nome + '!') : '!';
  if (msgEl){
    if (kind === 'devolucao') msgEl.textContent = 'Devolvido e arrumado' + sufixo;
    else if (kind === 'consumo') msgEl.textContent = 'Consumo registado' + sufixo;
    else if (kind === 'levantamento') msgEl.textContent = 'Boa aula' + sufixo;
    else if (kind === 'dano') msgEl.textContent = 'Obrigado por avisares' + sufixo;
    else if (kind === 'pedido') msgEl.textContent = 'Pedido enviado' + sufixo;
    else msgEl.textContent = 'Movimento registado' + sufixo;
  }
  if (wrap){
    wrap.setAttribute('data-kind', kind || 'movimento');
    wrap.classList.remove('is-animating');
    void wrap.offsetWidth;
    wrap.classList.add('is-animating');
  }
  hexiSetMood_(av, kind === 'dano' ? 'attentive' : 'happy', true);
}

function renderProfHexi_(d, late, todayList, res, expSalas){
  var card = document.getElementById('prof-hexi-card');
  var av = document.getElementById('prof-hexi-avatar');
  var titleEl = document.getElementById('prof-hexi-title');
  var subEl = document.getElementById('prof-hexi-sub');
  var chipsWrap = document.getElementById('prof-hexi-chips');
  if (!card || !d) return;

  var s = hexiSaudacaoHora_();
  var nome = hexiFirstName_((d.user && d.user.nome) || (profState && profState.loginNome) || '');
  var nLate = (late && late.length) || 0;
  var nToday = (todayList && todayList.length) || 0;
  var nRes = (res && res.length) || 0;
  var nExp = (expSalas && expSalas.length) || 0;
  var nMine = (d.holdings && d.holdings.length) || 0;

  titleEl.textContent = nome ? (s.txt + ', ' + nome + '!') : (s.txt + '!');

  var alertBanner = document.getElementById('prof-hexi-proactive-alert');
  if (alertBanner){
    if (nLate > 0 || nToday > 0){
      alertBanner.classList.remove('hidden');
      alertBanner.className = 'hexi-proactive-banner ' + (nLate > 0 ? 'is-late' : 'is-today');
      var topRow = document.createElement('div'); topRow.className = 'hexi-proactive-main';
      var aAvatar = document.createElement('span'); aAvatar.className = 'hexi-avatar';
      aAvatar.setAttribute('data-mood', nLate > 0 ? 'alert' : 'attentive');
      aAvatar.innerHTML = HEXI_SVG_INNER;
      var aText = document.createElement('div'); aText.className = 'hexi-proactive-text';
      var aStrong = document.createElement('strong');
      var aDesc = document.createElement('p');

      if (nLate > 0){
        aStrong.textContent = '🚨 Alerta do Hexi: Tens ' + nLate + (nLate === 1 ? ' item em atraso!' : ' itens em atraso!');
        var lateNames = late.slice(0, 3).map(function(x){ return x.nome; }).join(', ');
        aDesc.textContent = 'O prazo de devolução já terminou (' + lateNames + (nLate > 3 ? ' e mais…' : '') + '). Podes devolver de imediato ou prolongar o prazo.';
      } else {
        aStrong.textContent = '⏰ Atenção aos prazos: ' + nToday + (nToday === 1 ? ' item termina hoje!' : ' itens terminam hoje!');
        var todayNames = todayList.slice(0, 3).map(function(x){ return x.nome; }).join(', ');
        aDesc.textContent = 'Lembra-te de devolver no quiosque ou aqui no painel (' + todayNames + (nToday > 3 ? ' e mais…' : '') + ').';
      }
      aText.appendChild(aStrong);
      aText.appendChild(aDesc);
      topRow.appendChild(aAvatar);
      topRow.appendChild(aText);

      var btnRow = document.createElement('div'); btnRow.className = 'hexi-proactive-actions';
      var devBtn = document.createElement('button'); devBtn.type = 'button'; devBtn.className = 'btn amber btn-sm';
      devBtn.textContent = '↩️ Devolver selecionados';
      devBtn.addEventListener('click', function(){ profGoTab_('mine', 'material'); });
      btnRow.appendChild(devBtn);

      var scanBtn = document.createElement('button'); scanBtn.type = 'button'; scanBtn.className = 'btn secondary btn-sm';
      scanBtn.textContent = '📸 Leitura contínua QR';
      scanBtn.addEventListener('click', function(){ if (typeof openMultiScan_ === 'function') openMultiScan_(); });
      btnRow.appendChild(scanBtn);

      var extBtn = document.createElement('button'); extBtn.type = 'button'; extBtn.className = 'btn secondary btn-sm';
      extBtn.textContent = '⏱ Prolongar prazos (+7 dias)';
      extBtn.addEventListener('click', function(){
        if (!confirm('Prolongar em 7 dias todos os itens com prazo a terminar ou em atraso (' + (nLate + nToday) + ' itens)?')) return;
        var toExtend = late.concat(todayList);
        if (typeof profBatchProlongar_ === 'function') profBatchProlongar_(toExtend, 7);
      });
      btnRow.appendChild(extBtn);

      alertBanner.innerHTML = '';
      alertBanner.appendChild(topRow);
      alertBanner.appendChild(btnRow);
    } else {
      alertBanner.classList.add('hidden');
      alertBanner.innerHTML = '';
    }
  }

  if (nExp || nLate){
    card.setAttribute('data-tone', 'alert');
    var partes = [];
    if (nExp) partes.push(nExp + (nExp === 1 ? ' sala expirada' : ' salas expiradas'));
    if (nLate) partes.push(nLate + (nLate === 1 ? ' devolução em atraso' : ' devoluções em atraso'));
    subEl.textContent = 'Atenção: há ' + partes.join(' e ') + ' a necessitar de ação.';
    hexiSetMood_(av, 'alert', false);
  } else if (nToday || nRes){
    card.setAttribute('data-tone', 'info');
    subEl.textContent = 'Dia organizado: ' + nToday + ' para devolver hoje e ' + nRes + (nRes === 1 ? ' reserva ativa.' : ' reservas ativas.');
    hexiSetMood_(av, 'attentive', false);
  } else {
    card.setAttribute('data-tone', 'happy');
    subEl.textContent = 'Tudo sob controlo hoje! Bom trabalho nas aulas.';
    hexiSetMood_(av, 'welcome', false);
  }

  var chips = [];
  if (nLate) chips.push({ label: '⏰ ' + nLate + ' em atraso', cls: 'is-warn', onClick: function(){ profGoTab_('mine', 'material'); } });
  if (nToday) chips.push({ label: '📅 ' + nToday + ' termina hoje', cls: 'is-amber', onClick: function(){ profGoTab_('mine', 'material'); } });
  if (nRes) chips.push({ label: '🗓️ ' + nRes + (nRes === 1 ? ' reserva' : ' reservas'), onClick: function(){ profGoTab_('res', 'minhas'); } });
  if (nMine) chips.push({ label: '📦 ' + nMine + ' comigo', onClick: function(){ profGoTab_('mine', 'material'); } });
  if (!nLate && !nExp) chips.push({ label: '✓ Sem atrasos', cls: 'is-ok' });

  var visitKey = 'prof:' + String(nome || 'docente').toLowerCase();
  if (profState && profState.token && hexiLastProfVisit_ !== profState.token){
    hexiLastProfVisit_ = profState.token;
    var rec = hexiTrackVisit_(visitKey);
    if (rec && rec.hojeCount > 1) chips.push({ label: '👋 ' + rec.hojeCount + '.ª visita hoje', cls: 'is-visit' });
  }
  hexiRenderChips_(chipsWrap, chips);
}

function renderAdminHexi_(low, out, dmg, late, preq, aberturasExp, sessoesAtivas){
  var card = document.getElementById('admin-hexi-card');
  var av = document.getElementById('admin-hexi-avatar');
  var titleEl = document.getElementById('admin-hexi-title');
  var subEl = document.getElementById('admin-hexi-sub');
  var chipsWrap = document.getElementById('admin-hexi-chips');
  if (!card) return;

  var s = hexiSaudacaoHora_();
  var nExp = (aberturasExp && aberturasExp.length) || 0;
  var nLate = (late && late.length) || 0;
  var nReq = (preq && preq.length) || 0;
  var nDmg = (dmg && dmg.length) || 0;
  var nLow = (low && low.length) || 0;
  var nOut = (out && out.length) || 0;
  var nSess = (sessoesAtivas && sessoesAtivas.length) || 0;

  titleEl.textContent = s.txt + ', coordenação!';

  if (nExp || nLate){
    card.setAttribute('data-tone', 'alert');
    var partes = [];
    if (nExp) partes.push(nExp + (nExp === 1 ? ' sala expirada com PCs' : ' salas expiradas com PCs'));
    if (nLate) partes.push(nLate + (nLate === 1 ? ' devolução em atraso' : ' devoluções em atraso'));
    subEl.textContent = 'Prioridades de hoje: ' + partes.join(' e ') + '.';
    hexiSetMood_(av, 'alert', false);
  } else if (nReq || nDmg || nLow){
    card.setAttribute('data-tone', 'info');
    subEl.textContent = 'Sem atrasos críticos — tens ' + (nReq + nDmg + nLow) + ' ponto(s) para acompanhar no inventário.';
    hexiSetMood_(av, 'attentive', false);
  } else {
    card.setAttribute('data-tone', 'happy');
    subEl.textContent = 'Inventário, salas e devoluções tudo em dia neste momento.';
    hexiSetMood_(av, 'welcome', false);
  }

  var chips = [];
  if (nExp) chips.push({ label: '⚠️ ' + nExp + (nExp === 1 ? ' sala expirada' : ' salas expiradas'), cls: 'is-warn', onClick: function(){ goTab_('pcs', 'tempo_real'); } });
  if (nLate) chips.push({ label: '⏰ ' + nLate + ' em atraso', cls: 'is-warn', onClick: function(){ goTab_('stock', 'devolver'); } });
  if (nReq) chips.push({ label: '⏳ ' + nReq + (nReq === 1 ? ' pedido' : ' pedidos'), cls: 'is-amber', onClick: function(){ goTab_('req'); } });
  if (nDmg) chips.push({ label: '🛠️ ' + nDmg + (nDmg === 1 ? ' avaria' : ' avarias'), cls: 'is-amber', onClick: function(){ goTab_('dmg'); } });
  if (nLow) chips.push({ label: '📉 ' + nLow + ' stock baixo', cls: 'is-amber', onClick: function(){ goTab_('stock', 'atual'); } });
  if (nSess) chips.push({ label: '💻 ' + nSess + ' PC(s) em uso', onClick: function(){ goTab_('pcs', 'tempo_real'); } });
  if (!nExp && !nLate && !nReq && !nDmg){
    chips.push({ label: nOut ? ('📦 ' + nOut + ' em empréstimo') : '✓ Tudo em ordem', cls: 'is-ok', onClick: function(){ if (nOut) goTab_('stock', 'devolver'); } });
  }
  hexiRenderChips_(chipsWrap, chips);
}

function hexiUpdatePc_(mood, text){
  var av = document.getElementById('pc-hexi-avatar');
  var p = document.getElementById('pc-hexi-text');
  if (av && mood) hexiSetMood_(av, mood, false);
  if (p && text) p.textContent = text;
}
function hexiUpdateSala_(mood, text){
  var av = document.getElementById('sala-hexi-avatar');
  var p = document.getElementById('sala-hexi-text');
  if (av && mood) hexiSetMood_(av, mood, false);
  if (p && text) p.textContent = text;
}

var HEXI_TIPS = {
  landing: {
    label: 'Página inicial',
    tips: [
      'Digitaliza qualquer código QR de valências, computadores ou salas com a câmara do telemóvel para abrir logo o ecrã correspondente.',
      'Usa o leitor QR integrado na aplicação (botão principal) para ler QR codes impressos sem precisar de instalar nenhuma app externa.',
      'Professores e administradores podem aceder aos respetivos painéis dedicados através dos botões no fundo ou menus de topo.',
      'O Hexi está sempre pronto a ajudar: clica no botão flutuante de ajuda em qualquer página para ver dicas específicas e reportar problemas.',
      'A aplicação funciona offline e guarda em cache os últimos dados consultados para consulta rápida mesmo sem rede.'
    ]
  },
  picker: {
    label: 'Escolher valência',
    tips: [
      'Seleciona a valência ou armário onde se encontra o material que pretendes requisitar ou devolver.',
      'Se o código QR do armário estiver danificado ou ilegível, podes escolher a valência manualmente nesta lista.',
      'Após escolher a valência, ser-te-á pedido o teu PIN pessoal de acesso.',
      'Podes pesquisar por nome para encontrar rapidamente a bancada ou armário desejado.'
    ]
  },
  pin: {
    label: 'Entrada com PIN',
    tips: [
      'O teu PIN pessoal de 4 a 6 dígitos é a tua chave digital para todas as valências, computadores e quiosques do CTE.',
      'Nunca partilhes o teu PIN com outros utilizadores. Se suspeitarem que foi comprometido, pede à coordenação para o alterar.',
      'Se não te lembrares do teu PIN, contacta um professor ou a coordenação do CTE (Professora Ana Margarida Oliveira) para o repor.',
      'O PIN funciona em qualquer terminal autorizado do Centro Tecnológico Especializado.'
    ]
  },
  kiosk: {
    label: 'Quiosque',
    tips: [
      'Podes utilizar a barra de pesquisa rápida para encontrar qualquer equipamento ou consumível digitando parte do nome.',
      'Lembra-te de devolver sempre o material logo após o uso para que fique disponível para os teus colegas e turmas seguintes.',
      'Se detetares algum dano ou avaria num equipamento devolvido, podes assinalá-lo no próprio dia no separador "Devolvidos hoje".',
      'O quiosque fecha a sessão automaticamente após alguns segundos de inatividade para proteger a tua conta.',
      'Usa o filtro por categorias ou favoritos (★) para navegar mais depressa pelo inventário do laboratório.'
    ]
  },
  done: {
    label: 'Confirmação',
    tips: [
      'Operação concluída com sucesso! Podes iniciar um novo movimento ou deixar o quiosque regressar ao ecrã inicial.',
      'Certifica-te de que o material requisitado ou devolvido ficou devidamente arrumado no respetivo local.',
      'Consulta o teu painel pessoal ou o resumo do quiosque para confirmar que todos os itens constam corretamente na tua conta.'
    ]
  },
  pc: {
    label: 'Posto de trabalho',
    tips: [
      'Lê o código QR afixado no posto de trabalho e introduz o teu PIN para registar a sessão neste computador.',
      'No final da aula ou do trabalho, clica sempre em terminar sessão para libertar o posto para o próximo aluno.',
      'As sessões nos PCs registam automaticamente a ocupação em tempo real no painel de administração e das salas.'
    ]
  },
  sala: {
    label: 'Ecrã da sala',
    tips: [
      'Este ecrã apresenta em tempo real os postos ocupados e o estado atual de abertura ou fecho da sala.',
      'Se precisares de abrir a sala fora do horário habitual, contacta um professor ou a coordenação do CTE.',
      'Podes acompanhar o histórico de aberturas de sala e o estado de utilização das bancadas com total transparência.'
    ]
  },
  prof: {
    label: 'Área do professor',
    tips: [
      'O cartão do Hexi no topo resume o teu dia: quantidade de itens contigo, empréstimos em atraso e reservas ativas.',
      'Clica em qualquer pílula de alerta no cartão para saltar diretamente para os detalhes correspondentes.',
      'Usa a Área do Professor para planear e gerir em autonomia todos os recursos das tuas turmas e oficinas.',
      'Cria conjuntos de material em "Turmas e Kits" para agilizar requisições complexas em segundos.'
    ]
  },
  'prof:home': {
    label: 'Professor · Início',
    tips: [
      'O cartão de resumo do Hexi dá-te acesso imediato às tuas pendências: devoluções para hoje, atrasos e reservas ativas.',
      'Clica em qualquer indicador rápido para seres redirecionado instantaneamente para a respetiva gestão.',
      'Consulta os avisos recentes e o estado geral das tuas turmas sem sair da página inicial.'
    ]
  },
  'prof:inv': {
    label: 'Professor · Inventário & Kits',
    tips: [
      'Em "Turmas e Kits" podes criar conjuntos de material agrupados (ex.: Kits de Arduino para o 10.º ano) para requisitar tudo de uma só vez.',
      'Clica na estrela (★) junto a qualquer equipamento para o adicionar aos teus favoritos e filtrá-lo instantaneamente.',
      'Consulta a disponibilidade em tempo real antes de avançar com requisições para grandes grupos de alunos.',
      'Pesquisa por valência ou tipo de equipamento para encontrar rapidamente o que precisas para a tua aula prática.'
    ]
  },
  'prof:res': {
    label: 'Professor · Reservas',
    tips: [
      'Marca reservas com antecedência na grelha semanal para garantir que o material está disponível na aula pretendida.',
      'Podes cancelar reservas ativas diretamente na tabela caso o plano de aulas seja alterado.',
      'Evita sobreposições consultando o calendário de ocupação antes de confirmar a marcação de equipamentos partilhados.'
    ]
  },
  'prof:mine': {
    label: 'Professor · O meu material',
    tips: [
      'Visualiza todo o equipamento que se encontra atualmente sob a tua responsabilidade e da tua turma.',
      'Usa as caixas de seleção à esquerda para selecionar vários itens e fazer uma devolução em lote num só clique.',
      'Se precisares do material por mais tempo, usa a opção "Prolongar prazo" ou transfere o equipamento para outro colega.',
      'Mantém o teu registo limpo devolvendo prontamente os itens que já não estão em uso.'
    ]
  },
  'prof:hist': {
    label: 'Professor · Histórico',
    tips: [
      'Consulta o registo completo de todas as requisições, devoluções e aberturas de sala efetuadas.',
      'Clica em "Requisitar novamente" numa linha antiga para repetir o mesmo pedido instantaneamente.',
      'Podes exportar o histórico em formato PDF para anexar a relatórios de atividades, sumários ou planificações.',
      'Usa os filtros por data para auditar requisições de períodos letivos anteriores.'
    ]
  },
  'prof:fb': {
    label: 'Professor · Feedback',
    tips: [
      'Utiliza este espaço para sugerir novos equipamentos, avisar sobre consumíveis em falta ou dar feedback pedagógico.',
      'Para problemas técnicos urgentes com a aplicação, utiliza o botão "Reportar problema" no painel de ajuda.',
      'As tuas sugestões ajudam a melhorar continuamente os recursos tecnológicos do Centro Tecnológico Especializado.'
    ]
  },
  admin: {
    label: 'Administração',
    tips: [
      'O painel de administração dá-te controlo total sobre o Centro Tecnológico Especializado (CTE).',
      'O cartão do Hexi alerta para pedidos pendentes, avarias por tratar, stock baixo e empréstimos em atraso.',
      'Clica em qualquer indicador do Hexi para aceder imediatamente à respetiva área de gestão.',
      'Usa a barra de pesquisa global para encontrar qualquer utilizador, valência ou equipamento num instante.'
    ]
  },
  'admin:home': {
    label: 'Admin · Início',
    tips: [
      'O resumo operacional do Hexi destaca as prioridades do dia: salas expiradas, atrasos, pedidos e avarias.',
      'Clica em qualquer chip de contagem para saltar diretamente para a respetiva tabela de resolução.',
      'Monitoriza o ritmo de requisições e a atividade em tempo real em todas as valências do CTE.'
    ]
  },
  'admin:charts': {
    label: 'Admin · Gráficos',
    tips: [
      'Analisa as estatísticas de utilização por valência e descobre quais os equipamentos com mais rotação no CTE.',
      'Estes gráficos ajudam a fundamentar aquisições futuras e a otimizar a distribuição de recursos pedagógicos.',
      'Acompanha tendências de empréstimo ao longo dos períodos letivos para antecipar picos de utilização.'
    ]
  },
  'admin:cabs': {
    label: 'Admin · Inventário',
    tips: [
      'Gerencia o catálogo de salas, armários e valências, organizando o inventário de forma estruturada.',
      'Gera e imprime etiquetas QR em formato PDF para etiquetar caixas, bancadas e prateleiras com precisão.',
      'Adiciona novos itens individualmente ou importa lotes inteiros a partir de folhas de cálculo.',
      'As alterações no catálogo ficam imediatamente refletidas nos códigos QR existentes.'
    ]
  },
  'admin:stock': {
    label: 'Admin · Stock',
    tips: [
      'Monitoriza o stock global, controla o material emprestado e identifica rapidamente empréstimos em atraso.',
      'Configura níveis mínimos para receber avisos antes que consumíveis essenciais se esgotem.',
      'Consulta o estado detalhado de cada unidade em circulação ou armazenada.'
    ]
  },
  'admin:pcs': {
    label: 'Admin · Computadores',
    tips: [
      'Monitoriza o estado de todos os computadores do CTE em tempo real e encerra sessões suspensas se necessário.',
      'Seleciona vários postos em simultâneo para ações em lote ou emissão rápida de etiquetas QR.',
      'Verifica quais os postos com maior taxa de ocupação ao longo da semana.'
    ]
  },
  'admin:rsv': {
    label: 'Admin · Reservas',
    tips: [
      'Gere todas as reservas ativas, terminadas ou canceladas efetuadas pelos professores do centro.',
      'Resolve conflitos de horário com facilidade a partir da vista centralizada de reservas.',
      'Filtra por docente ou valência para planear a gestão do espaço com antecedência.'
    ]
  },
  'admin:req': {
    label: 'Admin · Pedidos',
    tips: [
      'Aprova ou rejeita pedidos de empréstimo prolongado submetidos pelos docentes, adicionando notas explicativas.',
      'O badge de notificações no menu indica sempre quantos pedidos aguardam validação.',
      'Garante que os prazos excecionais estão devidamente fundamentados antes de aprovar.'
    ]
  },
  'admin:dmg': {
    label: 'Admin · Avarias',
    tips: [
      'Regista e acompanha o estado de reparação de equipamentos avariados (Por reparar, Em reparação, Reparado).',
      'Os itens em manutenção são automaticamente retirados do stock disponível para requisição no quiosque.',
      'Identifica equipamentos reincidentes para avaliar a necessidade de substituição.'
    ]
  },
  'admin:fb': {
    label: 'Admin · Feedback e bugs',
    tips: [
      'Lê e gere todos os relatórios de bugs, sugestões e pedidos de material enviados pelos utilizadores.',
      'Marca os itens como resolvidos para manter a lista limpa e transparente.',
      'Usa os relatórios técnicos automáticos anexados para diagnosticar problemas com rapidez.'
    ]
  },
  'admin:hist': {
    label: 'Admin · Histórico',
    tips: [
      'Consulta o arquivo completo de movimentos e eventos do CTE com filtros avançados por data e utilizador.',
      'Exporta relatórios detalhados em CSV ou PDF para auditorias ou arquivo escolar.',
      'Pesquisa por termo específico para rastrear o histórico de um equipamento em particular.'
    ]
  },
  'admin:users': {
    label: 'Admin · Utilizadores',
    tips: [
      'Cria novos utilizadores, atribui papéis (aluno, professor, coordenador júnior, coordenação do CTE) e gere PINs.',
      'Podes enviar credenciais e instruções de acesso de forma automatizada.',
      'Desativa contas antigas para manter a segurança e a conformidade do sistema.'
    ]
  },
  'admin:comunicados': {
    label: 'Admin · Comunicados',
    tips: [
      'Envia avisos e comunicados institucionais para grupos específicos ou utilizadores selecionados.',
      'Garante que toda a comunidade escolar está a par de manutenções ou eventos no CTE.',
      'Agenda envios para garantir que a mensagem chega no momento oportuno.'
    ]
  },
  'admin:settings': {
    label: 'Admin · Definições',
    tips: [
      'Define os horários de funcionamento das salas, dias sem aulas, automações e cópias de segurança no Drive.',
      'Qualquer alteração aos horários letivos atualiza automaticamente as regras de fecho automático das salas.',
      'Garante cópias de segurança regulares para proteger todos os registos do inventário.'
    ]
  }
};

function hexiDetectCtx_(){
  var vis = function(id){ var el = document.getElementById(id); return !!(el && !el.classList.contains('hidden')); };
  if (vis('admin-root') && vis('scr-admin-dash')){
    var aPanel = document.querySelector('#admin-root .tab-panel.active');
    return aPanel ? ('admin:' + aPanel.id.replace('tab-', '')) : 'admin';
  }
  if (vis('prof-root') && vis('scr-prof-dash')){
    var pPanel = document.querySelector('#prof-root .tab-panel.active');
    return pPanel ? ('prof:' + pPanel.id.replace('ptab-', '')) : 'prof';
  }
  if (vis('scr-done')) return 'done';
  if (vis('scr-kiosk')) return 'kiosk';
  if (vis('scr-pc')) return 'pc';
  if (vis('scr-sala')) return 'sala';
  if (vis('scr-pin')) return 'pin';
  if (vis('scr-picker')) return 'picker';
  return 'landing';
}
function hexiRenderHelpStats_(){
  var wrap = document.getElementById('hexi-help-stats');
  if (!wrap) return;
  var ctx = hexiDetectCtx_();
  var baseCtx = String(ctx || '').split(':')[0];
  var chips = [];
  if ((baseCtx === 'kiosk' || baseCtx === 'done') && kioskData && kioskData.user){
    var h = Array.isArray(kioskData.holdings) ? kioskData.holdings : [];
    var l = h.filter(function(x){ return x.atraso; }).length;
    var dv = Array.isArray(kioskData.devolvidosHoje) ? kioskData.devolvidosHoje.length : 0;
    chips.push({ label: '📦 ' + h.length + ' em uso' });
    if (l) chips.push({ label: '⏰ ' + l + ' em atraso', cls: 'is-warn' });
    if (dv) chips.push({ label: '↩️ ' + dv + ' devolvidos hoje', cls: 'is-ok' });
  } else if (baseCtx === 'prof' && profState && profState.data){
    var ph = profState.data.holdings || [];
    var pl = ph.filter(function(x){ return x.atraso; }).length;
    var pr = (profState.data.reservas || []).filter(function(r){ return r.estado === 'ativa' && new Date(r.fim).getTime() > Date.now(); }).length;
    chips.push({ label: '📦 ' + ph.length + ' comigo' });
    if (pl) chips.push({ label: '⏰ ' + pl + ' em atraso', cls: 'is-warn' });
    if (pr) chips.push({ label: '🗓️ ' + pr + ' reservas' });
  } else if (baseCtx === 'admin' && dashCache){
    var aLow = (dashCache.stock || []).filter(isLowStock_).length;
    var aReq = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente'; }).length;
    var aDmg = (dashCache.damaged || []).filter(isDmgOpen_).length;
    if (aReq) chips.push({ label: '⏳ ' + aReq + (aReq === 1 ? ' pedido' : ' pedidos'), cls: 'is-amber' });
    if (aDmg) chips.push({ label: '🛠️ ' + aDmg + (aDmg === 1 ? ' avaria' : ' avarias'), cls: 'is-amber' });
    if (aLow) chips.push({ label: '📉 ' + aLow + ' stock baixo', cls: 'is-amber' });
  }
  if (!chips.length){
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  hexiRenderChips_(wrap, chips);
  wrap.classList.remove('hidden');
}
var HEXI_SUGGESTIONS = {
  landing: ['Como entrar com QR?', 'Esqueci-me do PIN'],
  picker: ['Como funciona o PIN?', 'Não encontro a valência'],
  pin: ['Onde arranjo o meu PIN?', 'O PIN dá nos PCs também?'],
  kiosk: ['Como devolver material?', 'Posso assinalar um dano?'],
  done: ['Como faço outro movimento?', 'Quando fecha a sessão?'],
  pc: ['Como termino sessão no PC?', 'Posso usar noutro posto?'],
  sala: ['Como funciona a abertura da sala?', 'Quando fecha automaticamente?'],
  prof: ['Como criar um Kit / turma?', 'Como prolongar ou transferir?'],
  admin: ['Como imprimir etiquetas QR?', 'Onde vejo atrasos e avarias?']
};
var hexiChatState = { messages: [], busy: false };

function hexiRenderSuggestions_(){
  var wrap = document.getElementById('hexi-ask-suggestions');
  if (!wrap) return;
  if (hexiChatState.messages.length || hexiChatState.busy){
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  var ctx = hexiDetectCtx_();
  var baseCtx = String(ctx || '').split(':')[0];
  var list = HEXI_SUGGESTIONS[ctx] || HEXI_SUGGESTIONS[baseCtx] || HEXI_SUGGESTIONS.landing;
  wrap.innerHTML = '';
  list.forEach(function(qText){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'hexi-ask-chip';
    b.textContent = qText;
    b.addEventListener('click', function(ev){
      ev.stopPropagation();
      hexiAskAi_(qText);
    });
    wrap.appendChild(b);
  });
  wrap.classList.toggle('hidden', !list.length);
}
function hexiAppendTextParagraphs_(parent, text){
  String(text || '').split(/\r?\n+/).forEach(function(line){
    var t = line.trim();
    if (!t) return;
    var p = document.createElement('p');
    p.textContent = t;
    parent.appendChild(p);
  });
}
function hexiRenderChat_(){
  var log = document.getElementById('hexi-chat-log');
  var clearBtn = document.getElementById('hexi-chat-clear');
  var sendBtn = document.getElementById('hexi-ask-send');
  var input = document.getElementById('hexi-ask-input');
  if (!log) return;

  var hasItems = hexiChatState.messages.length > 0 || hexiChatState.busy;
  log.classList.toggle('hidden', !hasItems);
  if (clearBtn) clearBtn.classList.toggle('hidden', !hexiChatState.messages.length || hexiChatState.busy);
  if (sendBtn){
    sendBtn.disabled = !!hexiChatState.busy;
    sendBtn.textContent = hexiChatState.busy ? 'A pensar…' : 'Perguntar';
  }
  if (input) input.disabled = !!hexiChatState.busy;

  log.innerHTML = '';
  hexiChatState.messages.forEach(function(m){
    var row = document.createElement('div');
    row.className = 'hexi-msg ' + (m.role === 'user' ? 'is-user' : 'is-hexi') + (m.isErr ? ' is-err' : '');
    if (m.role !== 'user'){
      var av = document.createElement('span');
      av.className = 'hexi-avatar hexi-msg-av';
      av.setAttribute('data-mood', m.isErr ? 'alert' : 'happy');
      av.setAttribute('aria-hidden', 'true');
      av.innerHTML = HEXI_SVG_INNER;
      row.appendChild(av);
    }
    var bubble = document.createElement('div');
    bubble.className = 'hexi-msg-bubble';
    hexiAppendTextParagraphs_(bubble, m.text);
    row.appendChild(bubble);
    log.appendChild(row);
  });

  if (hexiChatState.busy){
    var loadRow = document.createElement('div');
    loadRow.className = 'hexi-msg is-hexi is-loading';
    var loadAv = document.createElement('span');
    loadAv.className = 'hexi-avatar hexi-msg-av';
    loadAv.setAttribute('data-mood', 'attentive');
    loadAv.setAttribute('aria-hidden', 'true');
    loadAv.innerHTML = HEXI_SVG_INNER;
    var loadBubble = document.createElement('div');
    loadBubble.className = 'hexi-msg-bubble';
    loadBubble.innerHTML = '<span class="hexi-typing" aria-label="Hexi a escrever"><i></i><i></i><i></i></span>';
    loadRow.appendChild(loadAv);
    loadRow.appendChild(loadBubble);
    log.appendChild(loadRow);
  }

  hexiRenderSuggestions_();
  log.scrollTop = log.scrollHeight;
}
function hexiGatherAiContext_(){
  var ctx = hexiDetectCtx_();
  var baseCtx = String(ctx || '').split(':')[0];
  var pack = HEXI_TIPS[ctx] || HEXI_TIPS[baseCtx] || HEXI_TIPS.landing;
  var roleHint = 'visitante';
  var summary = {};
  if (baseCtx === 'admin'){
    roleHint = 'administrador';
    if (dashCache){
      summary.itensStockBaixo = (dashCache.stock || []).filter(isLowStock_).length;
      summary.pedidosPendentes = (dashCache.requests || []).filter(function(r){ return r.estado === 'pendente'; }).length;
      summary.avariasPorTratar = (dashCache.damaged || []).filter(isDmgOpen_).length;
    }
  } else if (baseCtx === 'prof'){
    roleHint = 'professor';
    if (profState && profState.data){
      var ph = profState.data.holdings || [];
      summary.emUso = ph.length;
      summary.emAtraso = ph.filter(function(x){ return x.atraso; }).length;
      summary.reservasAtivas = (profState.data.reservas || []).filter(function(r){ return r.estado === 'ativa' && new Date(r.fim).getTime() > Date.now(); }).length;
    }
  } else if ((baseCtx === 'kiosk' || baseCtx === 'done') && kioskData && kioskData.user){
    roleHint = 'utilizador_quiosque';
    var kh = Array.isArray(kioskData.holdings) ? kioskData.holdings : [];
    summary.emUso = kh.length;
    summary.emAtraso = kh.filter(function(x){ return x.atraso; }).length;
    summary.devolvidosHoje = Array.isArray(kioskData.devolvidosHoje) ? kioskData.devolvidosHoje.length : 0;
  }
  return {
    screen: ctx,
    screenLabel: pack.label,
    roleHint: roleHint,
    summary: summary
  };
}
function hexiAskAi_(rawQuestion){
  if (hexiChatState.busy) return;
  var q = String(rawQuestion || '').trim();
  if (!q) return;
  if (q.length > 500) q = q.slice(0, 500);

  var av = document.getElementById('hexi-help-avatar');
  var input = document.getElementById('hexi-ask-input');
  var prevHistory = hexiChatState.messages
    .filter(function(m){ return !m.isErr; })
    .slice(-4)
    .map(function(m){ return { role: m.role, text: m.text }; });

  hexiChatState.messages.push({ role: 'user', text: q });
  if (input) input.value = '';

  if (typeof isOffline_ === 'function' && isOffline_()){
    hexiChatState.messages.push({
      role: 'hexi',
      text: 'Estás sem ligação à internet. As dicas acima funcionam offline, mas preciso de rede para responder às tuas dúvidas.',
      isErr: true
    });
    hexiSetMood_(av, 'alert', false);
    hexiRenderChat_();
    return;
  }

  hexiChatState.busy = true;
  hexiSetMood_(av, 'attentive', false);
  hexiRenderChat_();

  fetch('./api/hexi/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: q,
      context: hexiGatherAiContext_(),
      history: prevHistory
    })
  }).then(function(resp){
    return resp.json().catch(function(){ return {}; }).then(function(data){
      return { ok: resp.ok && data && data.ok, data: data };
    });
  }).then(function(res){
    hexiChatState.busy = false;
    if (res.ok && res.data && res.data.answer){
      hexiChatState.messages.push({ role: 'hexi', text: res.data.answer });
      hexiSetMood_(av, 'happy', true);
    } else {
      var errTxt = (res.data && res.data.message) ? res.data.message : 'Não foi possível obter resposta do Hexi agora.';
      hexiChatState.messages.push({ role: 'hexi', text: errTxt, isErr: true });
      hexiSetMood_(av, 'alert', false);
    }
    hexiRenderChat_();
  }).catch(function(){
    hexiChatState.busy = false;
    hexiChatState.messages.push({
      role: 'hexi',
      text: 'Erro de ligação ao tentar falar com o Hexi. Confirma a rede e tenta novamente.',
      isErr: true
    });
    hexiSetMood_(av, 'alert', false);
    hexiRenderChat_();
  });
}

function hexiShowTip_(advance){
  var ctx = hexiDetectCtx_();
  var baseCtx = String(ctx || '').split(':')[0];
  var pack = HEXI_TIPS[ctx] || HEXI_TIPS[baseCtx] || HEXI_TIPS.landing;
  var idx = hexiTipIdx_[ctx] || 0;
  if (advance) idx = (idx + 1) % pack.tips.length;
  hexiTipIdx_[ctx] = idx;
  var ctxEl = document.getElementById('hexi-help-ctx');
  var tipEl = document.getElementById('hexi-help-tip');
  var av = document.getElementById('hexi-help-avatar');
  if (ctxEl) ctxEl.textContent = pack.label;
  if (tipEl) tipEl.textContent = pack.tips[idx];
  hexiRenderHelpStats_();
  hexiRenderSuggestions_();
  if (advance) hexiPokeEl_(av);
}
function hexiOpenHelp_(){
  var panel = document.getElementById('hexi-help-panel');
  var fab = document.getElementById('hexi-fab');
  if (!panel || !fab) return;
  hexiShowTip_(false);
  hexiRenderChat_();
  iosMorphOpen_(panel, fab);
  fab.setAttribute('aria-expanded', 'true');
  var fabAv = fab.querySelector('.hexi-avatar');
  hexiSetMood_(fabAv, 'happy', false);
}
function hexiCloseHelp_(){
  var panel = document.getElementById('hexi-help-panel');
  var fab = document.getElementById('hexi-fab');
  if (!panel || !fab || panel.classList.contains('hidden') || panel.classList.contains('is-closing')) return;
  fab.setAttribute('aria-expanded', 'false');
  var fabAv = fab.querySelector('.hexi-avatar');
  hexiSetMood_(fabAv, 'idle', false);
  iosMorphClose_(panel, null, 170);
}

function hexiGetIntroSeen_(){
  try{
    var raw = localStorage.getItem(HEXI_INTRO_KEY);
    var parsed = raw ? JSON.parse(raw) : {};
    return (parsed && typeof parsed === 'object') ? parsed : {};
  }catch(e){ return {}; }
}
function hexiMarkIntroSeen_(scope){
  if (!scope) return;
  try{
    var map = hexiGetIntroSeen_();
    map[scope] = true;
    localStorage.setItem(HEXI_INTRO_KEY, JSON.stringify(map));
  }catch(e){}
}
function hexiIntroCopy_(scope, nome){
  var baseScope = String(scope || '').split(':')[0];
  var n = hexiFirstName_(nome);
  var saud = n ? ('Olá, ' + n + '! Sou o Hexi.') : 'Olá! Sou o Hexi.';
  if (baseScope === 'kiosk'){
    return {
      kicker: 'Quiosque do CTE',
      title: saud,
      lead: 'Sou o teu guia no Inventário CTE — ajudo-te a requisitar, devolver e confirmar material em segundos.',
      what: 'Mostro-te logo no topo se tens material por devolver ou em atraso, resumos do dia e confirmações animadas.',
      where: 'Encontras-me aqui no quiosque, nos ecrãs dos computadores, nas salas e no botão flutuante Ajuda.'
    };
  }
  if (baseScope === 'prof'){
    return {
      kicker: 'Área do professor',
      title: saud,
      lead: 'Sou o companheiro visual da Área do Professor — ajudo-te a acompanhar material, reservas e salas sem perder tempo.',
      what: 'Apresento-te no início as devoluções para hoje, atrasos, reservas ativas e alertas de sala com atalhos diretos.',
      where: 'Estou no teu resumo diário, nas listas, nos ecrãs das salas, no quiosque e no botão Ajuda em baixo à direita.'
    };
  }
  if (baseScope === 'admin'){
    return {
      kicker: 'Painel de administração',
      title: 'Olá! Sou o Hexi.',
      lead: 'Sou a mascote do Inventário CTE e acompanho o estado geral do laboratório em todos os ecrãs.',
      what: 'Destaco no topo do painel atrasos, salas expiradas, pedidos, avarias e stock baixo com salto direto.',
      where: 'Estou presente no início do painel, na página inicial, no quiosque, nas salas e no botão Ajuda.'
    };
  }
  return {
    kicker: 'Conhece o Hexi',
    title: 'Olá! Sou o Hexi.',
    lead: 'Sou a mascote do Inventário CTE — um guia leve pensado para orientar alunos e professores em todo o laboratório.',
    what: 'Dou boas-vindas contextuais, resumo material em uso, prazos ou estado das salas e mostro dicas para o ecrã atual.',
    where: 'Podes encontrar-me na página inicial, no quiosque das valências, nos computadores, nas salas, no painel de professor e no botão Ajuda.'
  };
}
function hexiOpenIntro_(scope, nome, anchorEl){
  var modal = document.getElementById('hexi-intro-modal');
  if (!modal) return;
  hexiCloseHelp_();
  var copy = hexiIntroCopy_(scope || hexiDetectCtx_(), nome);
  var kEl = document.getElementById('hexi-intro-kicker');
  var tEl = document.getElementById('hexi-intro-title');
  var lEl = document.getElementById('hexi-intro-lead');
  var wEl = document.getElementById('hexi-intro-what');
  var whEl = document.getElementById('hexi-intro-where');
  var avEl = document.getElementById('hexi-intro-avatar');
  if (kEl) kEl.textContent = copy.kicker;
  if (tEl) tEl.textContent = copy.title;
  if (lEl) lEl.textContent = copy.lead;
  if (wEl) wEl.textContent = copy.what;
  if (whEl) whEl.textContent = copy.where;
  hexiSetMood_(avEl, 'welcome', true);

  modalFocoGuardar_('hexi-intro-modal');
  iosMorphOpen_(modal, anchorEl);
  document.body.classList.add('em-modal-open');
  var goBtn = document.getElementById('hexi-intro-go');
  if (goBtn && goBtn.focus){
    setTimeout(function(){ try{ goBtn.focus(); }catch(e){} }, 60);
  }
}
function hexiCloseIntro_(openHelpAfter){
  var modal = document.getElementById('hexi-intro-modal');
  if (!modal || modal.classList.contains('hidden') || modal.classList.contains('is-closing')) return;
  document.body.classList.remove('em-modal-open');
  iosMorphClose_(modal, function(){
    modalFocoRestaurar_('hexi-intro-modal');
    if (kioskState && kioskState.token) resetAutoLogout();
    if (openHelpAfter) hexiOpenHelp_();
  }, 240);
}
function hexiMaybeIntro_(scope, nome){
  if (!scope) return;
  var seen = hexiGetIntroSeen_();
  if (seen[scope]) return;
  var vis = function(id){ var el = document.getElementById(id); return !!(el && !el.classList.contains('hidden')); };
  if (scope === 'kiosk' && !vis('scr-kiosk')) return;
  if (scope === 'prof' && !(vis('prof-root') && vis('scr-prof-dash'))) return;
  if (scope === 'admin'){
    var homeTab = document.getElementById('tab-home');
    if (!(vis('admin-root') && vis('scr-admin-dash') && homeTab && homeTab.classList.contains('active'))) return;
  }
  if (document.querySelector('.em-modal:not(.hidden)')) return;
  hexiMarkIntroSeen_(scope);
  setTimeout(function(){
    if (document.querySelector('.em-modal:not(.hidden)')) return;
    hexiOpenIntro_(scope, nome);
  }, 220);
}

(function initMotionProfile_(){
  var root = document.documentElement;
  if (!root) return;
  var lowBattery = false;

  function apply(){
    try{
      var rm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      var sd = !!(c && c.saveData);
      var et = c && c.effectiveType;
      var slowNet = (et === 'slow-2g' || et === '2g');
      var mem = navigator.deviceMemory;
      var cpu = navigator.hardwareConcurrency;
      var lowHw = (typeof mem === 'number' && mem <= 2) || (typeof cpu === 'number' && cpu <= 2);
      var mode = rm ? 'reduced' : ((sd || slowNet || lowHw || lowBattery) ? 'lite' : 'full');
      if (root.getAttribute('data-motion') !== mode) root.setAttribute('data-motion', mode);

      var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      var fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      var input = (coarse && !fine) ? 'touch' : 'pointer';
      if (root.getAttribute('data-input') !== input) root.setAttribute('data-input', input);
    }catch(e){}
  }

  apply();

  var bindMq = function(q){
    try{
      var mq = window.matchMedia && window.matchMedia(q);
      if (!mq) return;
      if (mq.addEventListener) mq.addEventListener('change', apply);
      else if (mq.addListener) mq.addListener(apply);
    }catch(e){}
  };
  bindMq('(prefers-reduced-motion: reduce)');
  bindMq('(pointer: coarse)');
  bindMq('(hover: hover) and (pointer: fine)');

  try{
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && conn.addEventListener) conn.addEventListener('change', apply);
  }catch(e){}

  try{
    if (navigator.getBattery){
      navigator.getBattery().then(function(bat){
        if (!bat) return;
        var syncBat = function(){
          lowBattery = !bat.charging && typeof bat.level === 'number' && bat.level <= 0.15;
          apply();
        };
        syncBat();
        if (bat.addEventListener){
          bat.addEventListener('chargingchange', syncBat);
          bat.addEventListener('levelchange', syncBat);
        }
      }).catch(function(){});
    }
  }catch(e){}
})();

(function initHexi_(){
  renderLandingHexi_();

  document.addEventListener('click', function(e){
    var poke = e.target.closest ? e.target.closest('[data-hexi-poke]') : null;
    if (poke) hexiPokeEl_(poke);

    var panel = document.getElementById('hexi-help-panel');
    var fab = document.getElementById('hexi-fab');
    if (panel && !panel.classList.contains('hidden')){
      if (!panel.contains(e.target) && (!fab || !fab.contains(e.target))){
        hexiCloseHelp_();
      }
    }
  });

  var fab = document.getElementById('hexi-fab');
  if (fab){
    fab.addEventListener('click', function(){
      var panel = document.getElementById('hexi-help-panel');
      if (!panel) return;
      if (panel.classList.contains('hidden')) hexiOpenHelp_();
      else hexiCloseHelp_();
    });
  }
  var closeBtn = document.getElementById('hexi-help-close');
  if (closeBtn) closeBtn.addEventListener('click', hexiCloseHelp_);
  var nextBtn = document.getElementById('hexi-next-tip');
  if (nextBtn) nextBtn.addEventListener('click', function(){ hexiShowTip_(true); });
  var askForm = document.getElementById('hexi-ask-form');
  if (askForm){
    askForm.addEventListener('submit', function(ev){
      ev.preventDefault();
      var inp = document.getElementById('hexi-ask-input');
      hexiAskAi_(inp ? inp.value : '');
    });
  }
  var clearChatBtn = document.getElementById('hexi-chat-clear');
  if (clearChatBtn){
    clearChatBtn.addEventListener('click', function(ev){
      ev.stopPropagation();
      if (hexiChatState.busy) return;
      hexiChatState.messages = [];
      hexiSetMood_(document.getElementById('hexi-help-avatar'), 'attentive', false);
      hexiRenderChat_();
      var inp = document.getElementById('hexi-ask-input');
      if (inp && inp.focus) inp.focus();
    });
  }

  var lpIntroBtn = document.getElementById('lp-hexi-intro-btn');
  if (lpIntroBtn){
    lpIntroBtn.addEventListener('click', function(){ hexiOpenIntro_('landing', '', lpIntroBtn); });
  }
  var helpIntroBtn = document.getElementById('hexi-help-intro-btn');
  if (helpIntroBtn){
    helpIntroBtn.addEventListener('click', function(){
      var ctx = hexiDetectCtx_();
      var baseCtx = String(ctx || '').split(':')[0];
      var nome = '';
      if (baseCtx === 'kiosk' && kioskData && kioskData.user) nome = kioskData.user.nome || '';
      else if (baseCtx === 'prof' && profState && profState.data && profState.data.user) nome = profState.data.user.nome || '';
      hexiOpenIntro_(baseCtx, nome, fab);
    });
  }

  var introModal = document.getElementById('hexi-intro-modal');
  var introClose = document.getElementById('hexi-intro-close');
  var introGo = document.getElementById('hexi-intro-go');
  var introHelp = document.getElementById('hexi-intro-try-help');
  if (introClose) introClose.addEventListener('click', function(){ hexiCloseIntro_(false); });
  if (introGo) introGo.addEventListener('click', function(){ hexiCloseIntro_(false); });
  if (introHelp) introHelp.addEventListener('click', function(){ hexiCloseIntro_(true); });
  if (introModal){
    introModal.addEventListener('click', function(ev){
      if (ev.target === introModal) hexiCloseIntro_(false);
    });
  }

  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape'){
      if (introModal && !introModal.classList.contains('hidden')){
        hexiCloseIntro_(false);
        return;
      }
      var panel = document.getElementById('hexi-help-panel');
      if (panel && !panel.classList.contains('hidden')){
        hexiCloseHelp_();
        if (fab && fab.focus) fab.focus();
      }
    }
  });
})();

})();