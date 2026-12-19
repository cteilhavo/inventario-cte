
(function(){

/* ---- parâmetros do URL (substituem a injeção do HtmlService) ---- */
// O gerador de QR só é preciso na administração: os telemóveis dos alunos não o descarregam.
if (new URLSearchParams(location.search).get('admin') === '1'){ var _q = document.createElement('script'); _q.src = 'qrlib.js'; document.head.appendChild(_q); }
var _QS = (function(){ try { return new URLSearchParams(window.location.search); } catch (e) { return { get: function(){ return null; } }; } })();
window.__CABINET_ID__ = _QS.get('cab') || '';
window.__IS_ADMIN__ = _QS.get('admin') === '1';
window.__IS_PROF__ = _QS.get('prof') === '1';
window.__PC_ID__ = _QS.get('pc') || '';
window.__SALA_ID__ = _QS.get('sala') || '';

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
  api_adminGetNotifyLog: 1, api_adminGetNotifySettings: 1, api_adminGetAutomation: 1,
  api_adminComunicadoInfo: 1, api_adminComunicadoContagem: 1, api_adminPreviewComunicado: 1,
  api_adminCreateSala: 1, api_adminRenameSala: 1, api_adminDeleteSala: 1, api_adminMobCreate: 1, api_adminMobUpdate: 1, api_adminMobDelete: 1,
  api_adminSetFeedbackState: 1, api_adminCancelarReserva: 1, api_profLogin: 1, api_profData: 1, api_profLogout: 1,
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
var CODE_REV_ESPERADA = '2026-12-08-a';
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

// PWA: guarda o "casco" da aplicação para abrir com Wi-Fi fraco. Os dados continuam
// a vir do Apps Script; o service worker não toca nos POST para outro domínio.
(function registarServiceWorker(){
  if (!('serviceWorker' in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return; // file:// não suporta service workers
  window.addEventListener('load', function(){
    navigator.serviceWorker.register('sw.js').catch(function(){ /* sem PWA: a app funciona na mesma */ });
  });
})();

function _call_(quiet, name, args, timeoutMs){
  if (!quiet) _beginPending();
  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function(){ ctrl.abort(); }, timeoutMs || API_TIMEOUT_MS) : null;
  function fim(){ if (!quiet) _endPending(); if (timer) clearTimeout(timer); }
  if (!/^https:\/\/.+/.test(API_URL)){ fim(); return Promise.reject(new Error('sem_url')); }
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
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._h);
  toast._h = setTimeout(function(){ t.classList.remove('show'); }, 2800);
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
  modal.classList.remove('hidden');
  document.body.classList.add('em-modal-open');
  var first = document.querySelector('#row-modal-form input, #row-modal-form select, #row-modal-form textarea') || document.getElementById('row-modal-close');
  if (first && first.focus){ try{ first.focus(); }catch(e){} }
}
function closeRowModal_(){
  var modal = document.getElementById('row-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  document.body.classList.remove('em-modal-open');
  _rowModal = null;
  modalFocoRestaurar_('row-modal');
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
  ['scr-loading','scr-picker','scr-pin','scr-cab-off','scr-kiosk','scr-done','scr-pc','scr-sala'].forEach(function(s){
    document.getElementById(s).classList.toggle('hidden', s !== id);
  });
}
function showAdmin(id){
  ['scr-admin-setup','scr-admin-login','scr-admin-dash'].forEach(function(s){
    document.getElementById(s).classList.toggle('hidden', s !== id);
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
    gsRun('api_getCabinets').then(function(cabs){
      pickerCabs = cabs;
      fillPicker('');
      show('scr-picker');
    }).catch(function(){ toast('Não foi possível carregar as valências.'); });
  }
}
document.getElementById('picker-go').addEventListener('click', function(){
  kioskState.cabinetId = document.getElementById('picker-select').value;
  goPin();
});

function pinHintText_(){
  return kioskState.returnOnly
    ? 'Introduz o teu PIN para veres o material que tens para devolver.'
    : 'O teu PIN pessoal identifica-te como professor ou aluno.';
}
function goPin(){
  kioskState.pin = '';
  document.getElementById('pin-error').textContent = '';
  document.getElementById('pin-hint').textContent = pinHintText_();
  clearInterval(pinLockInterval);
  setPinControls_(false);
  renderPinDots();
  if (kioskState.returnOnly){
    document.getElementById('pin-cabinet-label').textContent = 'Devolução de material';
  } else if (kioskState.cabLabel){ document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel; }
  else gsRun('api_getCabinetInfo', kioskState.cabinetId).then(function(info){
    if (!info){ // valência desativada ou inexistente (ex.: desativada depois de escolhida)
      kioskState.cabLabel = null;
      showCabOff_();
      return;
    }
    kioskState.cabLabel = info.nome + ' — ' + info.sala;
    document.getElementById('pin-cabinet-label').textContent = kioskState.cabLabel;
  }).catch(function(){});
  show('scr-pin');
  focusPin_();
}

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
    document.getElementById('kiosk-cabinet-name').textContent = kioskState.returnOnly
      ? 'Devolução de material'
      : (data.cabinet.nome + ' — ' + data.cabinet.sala);
    document.getElementById('kiosk-user-line').textContent = 'Olá, ' + data.user.nome + ' (' + roleLabel(data.user.role) + ')';
    setPinBusy_(false);
    if (kioskState.returnOnly) showKioskReturnOnly_(); else showChoice();
    show('scr-kiosk');
    resetAutoLogout();
}
function refreshKioskBg_(){
  var metodo = kioskState.returnOnly ? 'api_kioskDevolucaoDados' : 'api_kioskData';
  gsRunQ(metodo, kioskState.token).then(function(data){
    if (!data || !data.ok || !kioskState.token) return;
    kioskData = data;
    if (document.getElementById('scr-kiosk').classList.contains('hidden')) return;
    if (kioskState.returnOnly){ renderReturnItems(); renderReturnedToday_(); }
    else if (!document.getElementById('kiosk-choice').classList.contains('hidden')) renderKioskNotices_();
  }).catch(function(){});
}
function continueKiosk_(){
  clearTimeout(doAction._t);
  resetDoneBtn_();
  if (!kioskState.token) return;
  if (!kioskData){ loadKioskData(); return; }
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
    var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'Esta valência ainda não tem itens configurados.';
    itemsWrap.appendChild(e);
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
    note = document.createElement('p'); note.id = 'kiosk-search-empty'; note.className = 'muted hidden'; note.textContent = 'Nenhum material encontrado.';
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
    var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'Não tens nenhum material requisitado nesta valência.';
    wrap.appendChild(e);
    return;
  }
  holdings.forEach(function(h, idx){
    var row = document.createElement('div');
    row.className = 'hold-card';
    row.style.flexDirection = 'column';
    row.style.alignItems = 'stretch';

    var top = document.createElement('div');
    top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:10px';
    top.innerHTML = '<span><b></b> — ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + '</span>';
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
    var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'Ainda não há devoluções tuas hoje nesta valência.';
    wrap.appendChild(e); return;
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
  document.getElementById('done-msg').textContent = 'Dano registado!';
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
    handleActionResult(res, successMsg, unidade);
  }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
    .then(function(){ kioskState.busy = false; });
}

function doActionWithFlag(fnName, itemId, qty, flag, successMsg, detalhes){
  if (kioskState.busy) return;
  kioskState.busy = true;
  kioskEnviar_(KIOSK_METODOS[fnName] || fnName, [kioskState.token, itemId, qty, flag, detalhes || null]).then(function(res){
    if (res.ok) applyKioskOptimistic_(fnName, itemId, qty);
    handleActionResult(res, successMsg);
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

function handleActionResult(res, successMsg, unidade){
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
  document.getElementById('done-msg').textContent = 'Movimento registado!';
  document.getElementById('done-sub').textContent = successMsg;
  show('scr-done');
  playConfirmSound();
  clearTimeout(doAction._t);
  doAction._t = setTimeout(continueKiosk_, 6000);
}

document.getElementById('done-continue').addEventListener('click', continueKiosk_);

document.getElementById('kiosk-logout').addEventListener('click', logoutKiosk);
function logoutKiosk(){
  if (kioskState.token) gsRunQ('api_kioskLogout', kioskState.token);
  kioskState.pin = ''; kioskState.token=''; kioskState.user=null;
  clearAutoLogout();
  if (kioskState.returnOnly){
    kioskState.returnOnly = false; kioskState.cabLabel = null;
    showCabOff_();
    return;
  }
  goPin();
}

var autoLogoutTimer = null;
function resetAutoLogout(){
  clearAutoLogout();
  autoLogoutTimer = setTimeout(logoutKiosk, 45000);
}
function clearAutoLogout(){ if (autoLogoutTimer) clearTimeout(autoLogoutTimer); }
['click','touchstart','keydown'].forEach(function(evt){
  document.addEventListener(evt, function(){
    if (!document.getElementById('scr-kiosk').classList.contains('hidden')) resetAutoLogout();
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
  }).catch(function(){ toast('Erro de ligação.'); });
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
  showAdmin('scr-admin-dash');
  var tb = document.getElementById('theme-toggle'), slot = document.getElementById('nav-theme-slot');
  if (slot && tb.parentNode !== slot){ slot.appendChild(tb); tb.classList.add('in-menu'); }
  initNav_();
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

/* ==================== MODELOS DE EMAIL DO PIN (admin) ==================== */

var EMAIL_MODELOS_CACHE = null;
var EMAIL_PIN_ENVELOPE = {
  assunto: 'O teu acesso ao Inventário CTE',
  intro: 'Olá, {{nome}}!\n\nFoi criado o teu acesso ao Inventário CTE (Centro Tecnológico Especializado · AgEÍlhavo).\n\nO teu PIN pessoal é:\n{{pin}}\nO PIN é pessoal — não o partilhes com ninguém.',
  assinatura: 'Coordenação CTE\nMensagem automática do Inventário CTE'
};
var EMAIL_PIN_PADRAO = {
  aluno: '**Como usar:**\n1. Lê o QR code da valência.\n2. Introduz o PIN no teclado do ecrã.\n3. Escolhe Requisitar ou Devolvidos.',
  professor: '**Como usar**\n1. Lê o QR code da valência.\n2. Introduz o PIN no teclado do ecrã.\n3. Escolhe Requisitar ou Devolvidos.\n\n**Na área do professor** (telemóvel ou computador)\nAbre {{link}} e entra com o PIN.'
};

// Estado do editor. Há um rascunho independente por tipo: editar alunos nunca toca em professores.
var EMAIL_UI = {
  tipo: 'aluno',
  drafts: { aluno: null, professor: null },
  baseline: { aluno: null, professor: null },
  status: { aluno: 'saved', professor: 'saved' },
  saving: { aluno: false, professor: false },
  error: { aluno: '', professor: '' }
};

function emailEnvelope_(){
  var e = (EMAIL_MODELOS_CACHE && EMAIL_MODELOS_CACHE.envelope) || {};
  return {
    assunto: e.assunto || EMAIL_PIN_ENVELOPE.assunto,
    intro: e.intro || EMAIL_PIN_ENVELOPE.intro,
    assinatura: e.assinatura || EMAIL_PIN_ENVELOPE.assinatura,
    introHtml: e.introHtml || '',
    assinaturaHtml: e.assinaturaHtml || ''
  };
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
function emailModeloBodyPre_(corpo){
  var t = String(corpo || '').replace(/\s+/g,' ').trim();
  return esc(t.length > 90 ? t.slice(0,90)+'…' : t || '(sem conteúdo específico)');
}
function emTipoLabel_(tipo){ return tipo === 'professor' ? 'professores' : 'alunos'; }
function emSingular_(tipo){ return tipo === 'professor' ? 'professor' : 'aluno'; }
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
  return tipo === 'professor' ? (c.selProfessor || 'padrao') : (c.selAluno || 'padrao');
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
  var env = emailEnvelope_();
  if (m){
    return {
      id: m.id,
      nome: m.nome || '',
      assunto: m.assunto || env.assunto || EMAIL_PIN_ENVELOPE.assunto,
      corpo: m.corpoVariavel !== undefined ? (m.corpoVariavel || '') : (m.corpo || ''),
      novo: false
    };
  }
  return {
    id: '',
    nome: '',
    assunto: env.assunto || EMAIL_PIN_ENVELOPE.assunto,
    corpo: emailPadraoCorpo_(tipo),
    novo: false
  };
}
function emSyncDrafts_(){
  ['aluno', 'professor'].forEach(function(tipo){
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
  var base = 'Modelo de ' + emTipoLabel_(tipo);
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
    corpo_invalido: 'O conteúdo tem mais de 5000 caracteres.',
    limite_modelos: 'Atingiste o limite de modelos guardados.',
    tipo_invalido: 'O tipo de destinatário é inválido.',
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
function emValidateDraft_(d){
  var nome = String((d && d.nome) || '').trim();
  var assunto = String((d && d.assunto) || '').replace(/[\r\n]+/g, ' ').trim();
  if (d && d.id && !nome) return 'Dá um nome ao modelo.';
  if (nome.length > 60) return 'O nome do modelo não pode ter mais de 60 caracteres.';
  if (!assunto) return 'Escreve o assunto do e-mail.';
  if (assunto.length > 150) return 'O assunto não pode ter mais de 150 caracteres.';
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
    '<span>Modelo do ' + emSingular_(tipo) + '</span>' +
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

function initEmailModelos_() {
  if (!window.__IS_ADMIN__) return;
  emBindPreviewModal_();
  loadEmailModelos_();
}

function loadEmailModelos_() {
  gsRun('api_adminGetEmailModelos', adminState.token).then(function(res){
    if (!res || !res.ok){ toast('Não foi possível carregar os modelos.'); return; }
    EMAIL_MODELOS_CACHE = res;
    emSyncDrafts_();
    renderEmailModelos_(res);
  }).catch(function(){ toast('Erro ao carregar modelos.'); });
}

function renderEmailModelos_(res){
  var el = document.getElementById('email-modelos');
  if (!el) return;
  var tipo = EMAIL_UI.tipo;
  var env = emailEnvelope_();
  var sel = emSelectedId_(tipo);
  var opts = '<option value="padrao"' + (sel === 'padrao' ? ' selected' : '') + '>Padrão (conteúdo base)</option>';
  emModelsOf_(tipo).forEach(function(m){
    opts += '<option value="' + esc(m.id) + '"' + (m.id === sel ? ' selected' : '') + '>' + esc(m.nome) + '</option>';
  });
  var introHtml = env.introHtml || emIntroFallbackHtml_();
  var assinaturaHtml = env.assinaturaHtml || emSignatureFallbackHtml_();
  var draftNovo = !!(EMAIL_UI.drafts[tipo] && EMAIL_UI.drafts[tipo].novo);
  el.innerHTML =
    '<div class="em-wrap">' +
      '<div class="em-top">' +
        '<div class="em-tabs" role="tablist" aria-label="Tipo de destinatário">' + emTabBtn_('aluno') + emTabBtn_('professor') + '</div>' +
        '<span class="em-status" id="em-status" data-state="saved" role="status" aria-live="polite">Guardado</span>' +
      '</div>' +
      '<div class="em-modelbar">' +
        '<div class="em-modelbar-main"><label for="em-modelo-select">Modelo em uso</label><select id="em-modelo-select">' + opts + '</select></div>' +
        '<button class="btn secondary em-new" id="em-novo" type="button">Novo modelo</button>' +
      '</div>' +
      '<p class="em-hint" id="em-model-note">' + emModelNote_(tipo) + '</p>' +
      '<details class="em-name"' + (draftNovo ? ' open' : '') + '>' +
        '<summary>Nome do modelo <span class="em-hint" style="display:inline">(opcional)</span></summary>' +
        '<input id="em-nome" type="text" maxlength="60" autocomplete="off" aria-label="Nome do modelo" placeholder="ex.: Modelo de alunos">' +
      '</details>' +
      '<label for="em-assunto">Assunto do e-mail</label>' +
      '<input id="em-assunto" type="text" maxlength="150" autocomplete="off" placeholder="ex.: O teu acesso ao Inventário CTE">' +
      '<label for="em-corpo">Conteúdo específico da mensagem</label>' +
      '<textarea id="em-corpo" rows="9" maxlength="5000" placeholder="Acrescenta aqui só o que é próprio deste modelo. Podes deixar vazio."></textarea>' +
      '<p class="em-hint">No assunto e no conteúdo podes usar <code>{{nome}}</code>, <code>{{link}}</code> e <code>{{perfil}}</code>. No conteúdo: <code>- </code> = lista, <code>1. </code> = lista numerada, <code>**negrito**</code>. Uma linha em branco separa parágrafos.</p>' +
      '<div class="em-fixed">' +
        '<div class="em-fixed-head"><span class="em-fixed-title">Introdução fixa — incluída automaticamente</span><span class="em-auto">Automático</span></div>' +
        '<div class="em-fixed-body"><div class="em-mail-paper">' + introHtml + '</div>' +
          '<p class="em-hint" style="margin:6px 0 0">Exemplo com nome e PIN fictícios. No envio são usados os dados reais do destinatário.</p>' +
        '</div>' +
      '</div>' +
      '<div class="em-fixed">' +
        '<div class="em-fixed-head"><span class="em-fixed-title">Assinatura fixa — incluída automaticamente</span><span class="em-auto">Automático</span></div>' +
        '<div class="em-fixed-body"><div class="em-mail-paper em-signature">' + assinaturaHtml + '</div></div>' +
      '</div>' +
      '<div class="em-actions">' +
        '<button class="btn secondary" id="em-preview" type="button">Pré-visualizar</button>' +
        '<button class="btn" id="em-save" type="button">Guardar modelo</button>' +
        '<button class="btn secondary" id="em-cancel" type="button">Cancelar</button>' +
      '</div>' +
      '<div class="error" id="em-error" role="alert"></div>' +
      '<details class="em-models">' +
        '<summary>Modelos guardados — ' + emTipoLabel_(tipo) + '</summary>' +
        '<div class="em-list">' + emListHtml_(tipo) + '</div>' +
      '</details>' +
    '</div>';
  emFillForm_();
  el.querySelectorAll('[data-em-tab]').forEach(function(b){
    b.addEventListener('click', function(){ emSwitchTab_(b.getAttribute('data-em-tab')); });
  });
  var selEl = document.getElementById('em-modelo-select');
  if (selEl) selEl.addEventListener('change', function(){ emSelectModel_(selEl.value); });
  var novo = document.getElementById('em-novo');
  if (novo) novo.addEventListener('click', emNewModel_);
  var nome = document.getElementById('em-nome');
  if (nome) nome.addEventListener('input', emOnInput_);
  var assunto = document.getElementById('em-assunto');
  if (assunto) assunto.addEventListener('input', emOnInput_);
  var corpo = document.getElementById('em-corpo');
  if (corpo) corpo.addEventListener('input', emOnInput_);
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
  if (EMAIL_UI.tipo === tipo) return;
  emSyncInputs_();
  EMAIL_UI.tipo = tipo;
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
    assunto: cur.assunto || emailEnvelope_().assunto || EMAIL_PIN_ENVELOPE.assunto,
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
  var problema = emValidateDraft_(d);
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
    // Guardar pode ter sucesso e a ativação falhar. Regista já o id para que uma nova
    // tentativa atualize este modelo em vez de criar um duplicado.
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
  var problema = emValidateDraft_(d);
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
    openEmailPreviewModal_(res.assunto, res.html, '', res.rev);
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
    openEmailPreviewModal_(res.assunto, res.html, '', res.rev);
  }).catch(function(err){ toast(emFetchError_(err, 'Não foi possível pré-visualizar.')); });
}

function emDeleteModel_(tipo, id){
  var m = emFindModel_(tipo, id);
  var nome = m ? m.nome : '';
  if (!confirm('Eliminar o modelo' + (nome ? ' «' + nome + '»' : '') + '? Se estiver em uso, volta ao Padrão.')) return;
  gsRun('api_adminDeleteEmailModelo', adminState.token, id).then(function(res){
    if (!res || !res.ok){ toast(emErrorText_(res && res.error) || 'Não foi possível eliminar.'); return; }
    ['aluno', 'professor'].forEach(function(t){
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
  if (body) body.innerHTML = html || '';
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
  modal.classList.remove('hidden');
  document.body.classList.add('em-modal-open');
  var close = document.getElementById('em-preview-close');
  if (close && close.focus) close.focus();
}
function closeEmailPreviewModal_(){
  var modal = document.getElementById('em-preview-modal');
  if (modal) modal.classList.add('hidden');
  document.body.classList.remove('em-modal-open');
  modalFocoRestaurar_('em-preview-modal');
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
    if (_dirty && _dirty[btn.dataset.tab]) renderTab_(btn.dataset.tab);
  });
});

document.getElementById('admin-refresh-all').addEventListener('click', function(){
  refreshDashboard();
});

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
  if (loading && savedAt){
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
    setHomeSyncState_(false, _dashSavedAt);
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
  var msg = ids.length === 1 ? 'Eliminar o item "' + (nomes[0] || '') + '"?' : 'Eliminar ' + ids.length + ' itens?\n\n' + nomes.slice(0, 8).join(', ') + (nomes.length > 8 ? '…' : '');
  msg += '\n\nO histórico mantém-se.';
  if (fora) msg += '\nAtenção: há ' + fora + ' linha(s) de material por devolver destes itens; deixam de aparecer em "Material por devolver".';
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
  cs.innerHTML = cabFirst ? '<option value="">' + cabFirst + '</option>' : '';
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td');
    td0.colSpan = 7; td0.className = 'muted'; td0.textContent = 'Sem resultados com estes filtros.';
    tr0.appendChild(td0); tb.appendChild(tr0); return;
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
  return {
    kicker: 'Inventário · ' + r.sala,
    title: it.nome,
    subtitle: r.cab + ' · ' + (it.categoria === 'consumivel' ? 'consumível' : 'equipamento'),
    details: [
      { label: 'Sala', value: r.sala }, { label: 'Valência', value: r.cab },
      { label: 'Categoria', value: it.categoria === 'consumivel' ? 'Consumível' : 'Equipamento' }, { label: 'Unidade', value: un },
      { label: 'Existência inicial', value: fmtQty(it.stockInicial) + ' ' + un }, { label: 'Saldo atual', value: fmtQty(it.saldo) + ' ' + un },
      { label: 'Indisponível', value: it.indisponivel > 0 ? fmtQty(it.indisponivel) + ' ' + un + ' (danificado)' : '' }
    ],
    fields: [
      { key: 'repor', label: 'Repor stock (+' + un + ')', type: 'number', value: '', min: 0, step: 'any', placeholder: '0' },
      { key: 'nome', label: 'Nome', type: 'text', value: it.nome, maxlength: 150 },
      { key: 'limite', label: 'Limite mínimo (0 desliga o aviso)', type: 'number', value: it.limiteMinimo || 0, min: 0, step: 'any' }
    ],
    saveLabel: 'Guardar',
    onSave: function(v, fail){
      var nome = String(v.nome || '').trim(), lim = Number(v.limite) || 0, rep = Number(v.repor) || 0;
      if (!nome){ fail('O nome não pode ficar vazio.'); return; }
      if (lim < 0 || rep < 0){ fail('Valores inválidos.'); return; }
      if (dashCache.stock.some(function(x){ return x.id !== it.id && x.armarioId === it.armarioId && fold(x.nome) === fold(nome); })){ fail('Já existe um item com esse nome nesta valência.'); return; }
      var mudou = nome !== it.nome || lim !== (Number(it.limiteMinimo) || 0);
      if (mudou){
        it.nome = nome; it.limiteMinimo = lim;
        var base = dashCache.items.filter(function(x){ return x.id === it.id; })[0];
        if (base){ base.nome = nome; base.limiteMinimo = lim; }
        bgRun_('api_adminUpdateItem', adminState.token, it.id, nome, lim);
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
  if (!confirm('Eliminar "' + m.nome + '" (' + m.sala + ')?')) return;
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
  var msg = 'Eliminar "' + c.nome + '"' + (itsC.length ? ' e os seus ' + itsC.length + ' item' + (itsC.length === 1 ? '' : 's') : '') + '?\n\nO histórico mantém-se.';
  if (fora) msg += '\nAtenção: há ' + fora + ' linha(s) de material por devolver nesta valência; deixam de aparecer em "Material por devolver".';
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
  gsRun('api_adminCabinetUrl', c.id).then(function(url){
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
  if (!confirm('Eliminar a sala "' + s.nome + '"?')) return;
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
      var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 5; td0.className = 'muted'; td0.textContent = 'Ainda sem valências nesta sala.';
      tr0.appendChild(td0); tb.appendChild(tr0);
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
invEl_('inv-csv').addEventListener('click', function(){
  var rows = invFiltrar_(invRows_(dashCache), invFiltros_());
  if (!rows.length){ toast('Não há nada para exportar.'); return; }
  var out = [['Sala', 'Valência / local', 'Nome', 'Tipo', 'Unidade', 'Existência inicial', 'Saldo / quantidade', 'Limite mínimo', 'Estado / notas']];
  rows.forEach(function(r){
    if (r.kind === 'item'){
      var it = r.it;
      out.push([r.sala, r.cab + (r.ativa ? '' : ' (desativada)'), it.nome, invTipoLabel_(r), unitLabel(it.unidade), it.stockInicial, it.saldo, it.limiteMinimo || '', (r.low ? 'stock baixo' : 'ok') + (it.indisponivel > 0 ? '; ' + it.indisponivel + ' danificado(s)' : '')]);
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
      var pinPill = document.createElement('span');
      pinPill.className = 'pin-pill';
      pinPill.textContent = u.pin;
      tr.children[2].appendChild(pinPill);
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
      if (!confirm('Eliminar utilizador "' + u.nome + '"? Perde o acesso com este PIN.')) return;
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
    var tr0 = document.createElement('tr');
    var td0 = document.createElement('td'); td0.colSpan = 7; td0.className = 'muted'; td0.textContent = 'Sem resultados.';
    tr0.appendChild(td0); tbody.appendChild(tr0);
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
    var tr0 = document.createElement('tr');
    var td0 = document.createElement('td'); td0.colSpan = 7; td0.className = 'muted'; td0.textContent = 'Nada por devolver neste momento.';
    tr0.appendChild(td0); tbody.appendChild(tr0);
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
    var tr0 = document.createElement('tr');
    var td0 = document.createElement('td'); td0.colSpan = 9; td0.className = 'muted'; td0.textContent = 'Sem resultados.';
    tr0.appendChild(td0); tbody.appendChild(tr0);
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
        { label: 'Estado', value: m.estado === 'danificado' ? 'Danificado' : (m.estado === 'reposto_admin' ? 'Reposto pelo admin' : (m.estado || '—')) },
        { label: 'Prazo de devolução', value: m.prazo ? fmtPrazo_(m.prazo) : '—' },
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
      var tr0 = document.createElement('tr'); var td0 = document.createElement('td');
      td0.colSpan = 6; td0.className = 'muted'; td0.textContent = 'Ainda não houve nenhuma tentativa de envio.';
      tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
    var tr0 = document.createElement('tr'); var td0 = document.createElement('td');
    td0.colSpan = 10; td0.className = 'muted'; td0.textContent = list.length ? 'Sem resultados com estes filtros.' : 'Ainda não há equipamento danificado.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
    tr.children[8].textContent = d.nota || '—';
    tr.children[8].style.cssText = 'max-width:220px;white-space:normal';

    // Estado e nota de reparação alteram-se na janela de detalhes.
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
        { label: 'Nota do responsável', value: d.nota || '—', wide: true }
      ],
      fields: [
        { key: 'estado', label: 'Estado da reparação', type: 'select', value: d.estadoReparacao,
          options: Object.keys(DMG_LABELS).map(function(k){ return { value: k, label: DMG_LABELS[k] }; }) },
        { key: 'nota', label: 'Nota do responsável', type: 'textarea', value: d.nota || '', maxlength: 300, placeholder: 'ex.: enviado para reparação, peça encomendada' }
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
      ],
      onSave: function(v){
        if (v.estado === 'abatido' && d.estadoReparacao !== 'abatido' && !confirm('Abater "' + d.itemNome + '"? Deixa de contar para o stock disponível.')) return;
        closeRowModal_();
        setDamageStatus_(d, v.estado, v.nota);
      }
    }, true));
    tbody.appendChild(tr);
  });
}
function setDamageStatus_(d, estado, nota){
  d.estadoReparacao = estado;
  if (nota !== null && nota !== undefined) d.nota = nota;
  renderAllAdminTabs();
  toast('Estado atualizado.');
  bgRun_('api_adminSetDamageStatus', adminState.token, d.id, estado, nota).then(function(res){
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td');
    td0.colSpan = 9; td0.className = 'muted';
    td0.textContent = all.length ? 'Sem equipamentos para este filtro.' : 'Ainda não há registos de manutenção.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
  }).catch(function(e){
    if (seq !== _chartSeq) return;
    if (e && e.message === 'metodo_desconhecido') renderChartsLocal_(); else toast('Erro de ligação.');
  });
}
['chart-period', 'chart-cabinet'].forEach(function(id){ document.getElementById(id).addEventListener('change', renderChartsTab); });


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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 3; td0.className = 'muted'; td0.textContent = 'Ainda sem cópias no Drive.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
  }
  res.backups.forEach(function(b){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td>';
    tr.children[0].textContent = b.name; tr.children[1].textContent = fmtDateTime(b.date);
    var ac = tableActionsCell_(tr, 2);
    ac.appendChild(rowModalBtn_({
      kicker: 'Cópias de segurança',
      title: b.name,
      subtitle: fmtDateTime(b.date),
      details: [
        { label: 'Cópia', value: b.name, wide: true },
        { label: 'Data', value: fmtDateTime(b.date) }
      ],
      actions: [{ label: '↗ Abrir no Drive', onClick: function(){ window.open(b.url, '_blank', 'noopener'); } }]
    }, false));
    var a = document.createElement('a'); a.href = b.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Abrir'; a.style.cssText = 'margin-left:8px;color:var(--mint);font-size:12.5px';
    tr.children[2].appendChild(a); tbody.appendChild(tr);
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

  var groups = [
    { key: 'late', label: 'Atrasos', sev: 'crit', items: late.map(function(o){
      return {
        title: o.itemNome + ' — ' + o.nomeUser,
        meta: 'Prazo: ' + fmtPrazo_(o.prazo),
        action: 'Ver devoluções',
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
      return {
        title: i.nome + ' — ' + i.armarioNome,
        meta: (isNeg ? 'Saldo negativo: ' : 'Saldo atual: ') + fmtQty(i.saldo) + ' ' + unitLabel(i.unidade),
        sev: isNeg ? 'crit' : 'warn',
        action: 'Ver stock',
        go: function(){
          goTab_('stock', 'atual');
          var chk = document.getElementById('stock-filter-low'); if (chk) chk.checked = true;
          renderStockTab();
        }
      };
    }) },
    { key: 'out', label: 'Por devolver', sev: 'info', items: out.filter(function(o){ return !o.atraso; }).map(function(o){
      return {
        title: o.itemNome + ' — ' + o.nomeUser,
        meta: fmtQty(o.qty) + ' ' + unitLabel(o.unidade) + (o.prazo ? ' · até ' + fmtPrazo_(o.prazo) : ''),
        action: 'Abrir',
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
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'home-row is-interactive sev-' + (item.sev || g.sev);
      var left = document.createElement('span');
      left.className = 'home-row-main';
      var t = document.createElement('strong'); t.textContent = item.title;
      var m = document.createElement('small'); m.textContent = item.meta;
      left.appendChild(t); left.appendChild(m);
      var act = document.createElement('span');
      act.className = 'home-row-act';
      act.textContent = item.action + ' →';
      row.appendChild(left); row.appendChild(act);
      row.addEventListener('click', item.go);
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
  var inp = document.getElementById('goto-input'); inp.value = ''; document.getElementById('goto-results').classList.add('hidden'); inp.blur();
}
function renderGoto_(){
  var box = document.getElementById('goto-results'), list = gotoCandidates_(document.getElementById('goto-input').value);
  box.innerHTML = '';
  if (!list.length){ box.classList.add('hidden'); return; }
  list.forEach(function(c){
    var b = document.createElement('button'); b.type = 'button';
    b.appendChild(document.createTextNode(c.label));
    var s = document.createElement('small'); s.textContent = c.hint; b.appendChild(s);
    b.addEventListener('mousedown', function(e){ e.preventDefault(); gotoPick_(c); });
    box.appendChild(b);
  });
  box.classList.remove('hidden');
}
(function(){
  var inp = document.getElementById('goto-input');
  inp.addEventListener('input', renderGoto_);
  inp.addEventListener('blur', function(){ setTimeout(function(){ document.getElementById('goto-results').classList.add('hidden'); }, 120); });
  inp.addEventListener('keydown', function(e){
    if (e.key === 'Enter'){ var l = gotoCandidates_(inp.value); if (l.length) gotoPick_(l[0]); e.preventDefault(); }
    else if (e.key === 'Escape'){ inp.value = ''; document.getElementById('goto-results').classList.add('hidden'); inp.blur(); }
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
  var box = document.getElementById('kiosk-notices');
  box.innerHTML = '';
  if (!kioskData) return;
  function notice(text, cls){
    var n = document.createElement('div'); n.className = 'notice' + (cls ? ' ' + cls : ''); n.textContent = text; box.appendChild(n);
  }
  (kioskData.holdings || []).filter(function(h){ return h.atraso; }).forEach(function(h){
    notice('⏰ Em atraso: ' + fmtQty(h.qty) + ' ' + unitLabel(h.unidade) + ' de "' + h.nome + '" — devia ter sido devolvido até ' + fmtPrazo_(h.prazo) + '.', 'late');
  });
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
  document.getElementById('done-msg').textContent = 'Pedido enviado!';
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td');
    td0.colSpan = 8; td0.className = 'muted'; td0.textContent = list.length ? 'Sem resultados com estes filtros.' : 'Ainda não há pedidos.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
  var title = meta.ficha ? 'Ficha de movimento' : 'Histórico de movimentos';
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
    } else if (m.estado === 'reposto_admin') campos.push(['Estado', 'Reposto pelo administrador']);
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
function pdfBytes_(str){ var b = new Uint8Array(str.length); for (var i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 255; return b; }
/* PDF-END */

/* ============================================================
   FEEDBACK (painel de administração)
   ============================================================ */
var FB_TIPOS = { bug: 'Bug do sistema', danificado: 'Equipamento danificado', melhoria: 'Sugestão de melhoria', aquisicao: 'Sugestão de aquisição', outro: 'Outro' };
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
    if (tipo === 'feedback' && x.tipo === 'bug') return false;
    if (f && x.estado !== f) return false;
    if (q && fold([x.nomeUser, x.itemNome, x.armarioNome, x.mensagem, x.origem, x.contacto, x.contexto, FB_TIPOS[x.tipo]].join(' ')).indexOf(q) === -1) return false;
    return true;
  });
  if (!rows.length){
    var tr0 = document.createElement('tr'), td0 = document.createElement('td');
    td0.colSpan = 7; td0.className = 'muted'; td0.textContent = list.length ? 'Sem resultados com estes filtros.' : 'Ainda não há feedback nem bugs.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
var profState = { token: '', data: null, busy: false };
var profIdleTimer = null;
var profHistPre_ = false;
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
  profState.token = ''; profState.data = null; clearTimeout(profIdleTimer); profHistPre_ = false;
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
    pinEl.value = '';
    document.getElementById('scr-prof-login').classList.add('hidden');
    document.getElementById('scr-prof-dash').classList.remove('hidden');
    renderSubmenu_('prof', document.querySelector('#prof-root .panel.active'));
    var tb = document.getElementById('theme-toggle'), slot = document.getElementById('prof-theme-slot');
    if (slot && tb.parentNode !== slot){ slot.appendChild(tb); tb.classList.add('in-menu'); }
    profResetIdle_();
    loadProf_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação. Tenta outra vez.'; });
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
  return gsRunQ('api_profData', profState.token).then(function(d){
    if (!d.ok){ profExpired_(); return; }
    profState.data = d;
    document.getElementById('prof-user').textContent = 'Olá, ' + d.user.nome;
    renderProfHome_(); renderProfInv_(); renderProfRes_(); renderProfMine_(); renderProfDmg_(); renderProfFb_();
    if (!profHistPre_){ profHistPre_ = true; setTimeout(function(){ if (profState.token) loadProfHist_(); }, 1500); }
  }).catch(function(){ toast('Erro de ligação.'); });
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
  if (!list.length){ var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'Nenhum item encontrado.'; wrap.appendChild(e); return; }
  list.slice(0, 100).forEach(function(it){ wrap.appendChild(buildProfCard_(it, d)); });
}
['prof-fav'].forEach(function(id){
  document.getElementById(id).addEventListener('change', renderProfInv_);
});

function profAfterMove_(res, okMsg, unidade){
  if (!res.ok){
    if (res.error === 'sessao_invalida'){ profExpired_(); return; }
    var m = { sem_stock: 'Já não há equipamento suficiente disponível.', prazo_invalido: 'A hora escolhida já passou. Escolhe outra.', dias_invalidos: 'Indica um número de dias válido.',
              quantidade_invalida: 'Indica uma quantidade válida.', utilizador_inativo: 'O teu acesso está desativado.',
              excede_posse: 'Não tens essa quantidade na tua posse.', detalhes_em_falta: 'Preenche as perguntas sobre o dano.',
              reservado: 'Este equipamento está reservado por outra pessoa nesse período.', nada_por_devolver: 'Já não tens este material por devolver.',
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
    inp.disabled = semStockP; b.disabled = semStockP;
    b.addEventListener('click', function(){
      var q = Number(inp.value);
      if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
      if (excedeSaldo_(q, it.saldo)){ toast('Só há ' + fmtQty(Math.max(0, it.saldo)) + ' ' + unitLabel(it.unidade) + ' disponíveis.'); return; }
      if (profState.busy) return;
      profState.busy = true;
      gsRun('api_profConsumo', profState.token, it.id, q, novoPedidoId_()).then(function(res){
        profAfterMove_(res, 'Registaste ' + fmtQty(q) + ' ' + unitLabel(it.unidade) + ' de "' + it.nome + '".', it.unidade);
      }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
        .then(function(){ profState.busy = false; });
    });
    row.appendChild(inp); row.appendChild(b); card.appendChild(row);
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
  var diasIn = document.createElement('input'); diasIn.type = 'number'; diasIn.min = '1'; diasIn.max = '365'; diasIn.step = '1'; diasIn.value = '2';
  diasWrap.appendChild(diasLab); diasWrap.appendChild(diasIn);
  sel.addEventListener('change', function(){ diasWrap.classList.toggle('hidden', sel.value !== 'dias'); });
  card.appendChild(lab); card.appendChild(sel); card.appendChild(diasWrap);

  var row2 = document.createElement('div'); row2.className = 'qty-row';
  var qIn = document.createElement('input'); qIn.type = 'number'; qIn.min = '1'; qIn.step = '1'; qIn.max = String(Math.max(Math.floor(it.saldo), 0));
  qIn.placeholder = 'Quantidade (un)'; qIn.value = it.saldo > 0 ? String(Math.max(1, Math.min(Math.floor(defQty || 1), Math.floor(it.saldo)))) : ''; qIn.disabled = it.saldo <= 0;
  var qBtn = document.createElement('button'); qBtn.className = 'btn'; qBtn.type = 'button'; qBtn.textContent = 'Requisitar'; qBtn.disabled = it.saldo <= 0;
  qBtn.addEventListener('click', function(){
    var q = Math.floor(Number(qIn.value));
    if (!q || q <= 0){ toast('Indica uma quantidade válida.'); return; }
    if (q > it.saldo){ toast('Só há ' + fmtQty(it.saldo) + ' ' + unitLabel(it.unidade) + ' disponível.'); return; }
    var dias = 0, prazo = sel.value;
    if (sel.value === 'dias'){
      dias = Math.floor(Number(diasIn.value)); prazo = '';
      if (!dias || dias < 1 || dias > 365){ toast('Indica um número de dias entre 1 e 365.'); return; }
    } else if (!prazo){ toast('Escolhe até quando precisas do equipamento.'); return; }
    if (profState.busy) return;
    profState.busy = true;
    gsRun('api_profRequisitar', profState.token, it.id, q, prazo, dias, novoPedidoId_()).then(function(res){
      profAfterMove_(res, 'Requisitaste ' + fmtQty(q) + ' un de "' + it.nome + '". Devolve até ' + fmtPrazo_(res.prazo || prazo) + '.');
    }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); })
      .then(function(){ profState.busy = false; });
  });
  row2.appendChild(qIn); row2.appendChild(qBtn); card.appendChild(row2);
  var rsvBtn = document.createElement('button'); rsvBtn.type = 'button'; rsvBtn.className = 'btn secondary'; rsvBtn.style.marginTop = '10px';
  rsvBtn.textContent = '📅 Reservar para outra data';
  rsvBtn.addEventListener('click', function(){ document.getElementById('pres-item').value = it.id; profGoTab_('res', 'reservar'); });
  card.appendChild(rsvBtn);
  if (it.saldo <= 0){ var w = document.createElement('p'); w.className = 'muted'; w.textContent = 'Sem stock disponível de momento.'; card.appendChild(w); }
  return card;
}
['prof-search', 'prof-cab', 'prof-cat', 'prof-avail'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderProfInv_);
});

function renderProfMine_(){
  var d = profState.data; if (!d) return;
  var wrap = document.getElementById('prof-mine'); wrap.innerHTML = '';
  var bar = document.getElementById('prof-mine-bar');
  var cnt = document.getElementById('pcnt-mine');
  cnt.textContent = String(d.holdings.length); cnt.classList.toggle('hidden', !d.holdings.length);
  if (!d.holdings.length){
    bar.classList.add('hidden');
    var e = document.createElement('p'); e.className = 'muted'; e.textContent = 'Não tens nenhum material requisitado.'; wrap.appendChild(e); return;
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
      qIn.setAttribute('aria-label', 'Quantidade a devolver'); st.qIn = qIn;
      var btn = document.createElement('button'); btn.className = 'btn amber'; btn.type = 'button'; btn.textContent = '↩️ Devolver';
      var ext = document.createElement('button'); ext.className = 'btn secondary'; ext.type = 'button'; ext.textContent = '⏱ Prolongar';
      qr.appendChild(qIn); qr.appendChild(btn); qr.appendChild(ext); row.appendChild(qr);

      var extForm = document.createElement('div'); extForm.className = 'loan-form hidden';
      extForm.innerHTML = '<label>Acrescentar quantos dias? (1 a 365)</label><input type="number" class="ext-dias" min="1" max="365" step="1" value="1"><button class="btn block ext-ok" type="button">Confirmar prolongamento</button>';
      ext.addEventListener('click', function(){ extForm.classList.toggle('hidden'); });
      extForm.querySelector('.ext-ok').addEventListener('click', function(){
        var dias = Math.floor(Number(extForm.querySelector('.ext-dias').value));
        if (!dias || dias < 1 || dias > 365){ toast('Indica entre 1 e 365 dias.'); return; }
        gsRun('api_profProlongar', profState.token, h.id, dias).then(function(res){
          profAfterMove_(res, 'Prazo prolongado até ' + fmtPrazo_(res.prazo) + '.');
        }).catch(function(){ toast('Erro de ligação. Tenta outra vez.'); });
      });
      row.appendChild(extForm);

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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 6; td0.className = 'muted'; td0.textContent = 'Ainda não assinalaste nenhum equipamento como danificado.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
  section('Material em atraso', late.map(function(h){ return [h.nome + ' — ' + h.armarioNome, 'desde ' + fmtPrazo_(h.prazo)]; }));
  section('Termina hoje', todayList.map(function(h){ return [h.nome + ' — ' + h.armarioNome, fmtPrazo_(h.prazo)]; }));
  section('Reservas', res.map(function(r){ return [fmtQty(r.quantidade) + ' un de ' + r.itemNome, fmtDateTime(r.inicio)]; }));
  section('Equipamento danificado: novidades', d.danificados.filter(function(x){ return x.estadoReparacao !== 'por_avaliar' && recente(x.atualizadoEm); })
    .map(function(x){ return [x.itemNome, DMG_LABELS[x.estadoReparacao] || x.estadoReparacao]; }));
  section('O teu feedback: novidades', d.feedback.filter(function(f){ return f.estado !== 'novo' && recente(f.atualizadoEm); })
    .map(function(f){ return [(FB_TIPOS[f.tipo] || f.tipo) + (f.itemNome ? ' — ' + f.itemNome : ''), FB_ESTADOS[f.estado] || f.estado]; }));
  if (!wrap.children.length){ var ok = document.createElement('p'); ok.className = 'muted'; ok.textContent = 'Tudo em ordem. Nada precisa de atenção.'; wrap.appendChild(ok); }
}
document.querySelectorAll('#prof-root .home-tile').forEach(function(t){ t.addEventListener('click', function(){ profGoTab_(t.dataset.pgo, t.dataset.psub || ''); }); });

/* ---- reservas do professor ---- */
function renderProfRes_(){
  var d = profState.data; if (!d) return;
  var sel = document.getElementById('pres-item'), prev = sel.value;
  sel.innerHTML = '';
  d.items.filter(function(i){ return i.categoria === 'equipamento'; }).sort(function(a, b){ return fold(a.nome).localeCompare(fold(b.nome)); }).forEach(function(i){
    var o = document.createElement('option'); o.value = i.id; o.textContent = i.nome + ' — ' + i.armarioNome; sel.appendChild(o);
  });
  if (prev && d.items.some(function(i){ return i.id === prev; })) sel.value = prev;
  var tbody = document.querySelector('#pres-table tbody'); tbody.innerHTML = '';
  if (!d.reservas.length){
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 5; td0.className = 'muted'; td0.textContent = 'Ainda não tens reservas.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
    if (q && fold(m.itemNome + ' ' + m.armarioNome).indexOf(q) === -1) return false;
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
  var pdf = document.getElementById('phist-pdf');
  if (pdf) pdf.classList.toggle('hidden', !mov);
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 7; td0.className = 'muted'; td0.textContent = 'Sem registos.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
  }
  rows.slice(0, 300).forEach(function(m){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = fmtDateTime(m.timestamp);
    tr.children[1].textContent = m.armarioNome; tr.children[2].textContent = m.itemNome;
    tr.children[3].textContent = tipoLabel(m.tipo);
    tr.children[4].textContent = fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade);
    if (m.estado === 'danificado') tr.children[5].innerHTML = '<span class="badge low">danificado</span>';
    else if (m.tipo === 'levantamento' && m.prazo) tr.children[5].textContent = 'até ' + fmtPrazo_(m.prazo);
    else tr.children[5].textContent = m.tipo === 'devolucao' ? 'ok' : '—';
    tableActionsCell_(tr, 6).appendChild(rowModalBtn_({
      kicker: 'O meu histórico',
      title: m.itemNome,
      subtitle: m.armarioNome + ' · ' + tipoLabel(m.tipo),
      details: [
        { label: 'Data/Hora', value: fmtDateTime(m.timestamp) },
        { label: 'Tipo', value: tipoLabel(m.tipo) },
        { label: 'Valência', value: m.armarioNome },
        { label: 'Item', value: m.itemNome },
        { label: 'Quantidade', value: fmtQty(m.quantidade) + ' ' + unitLabel(m.unidade) },
        { label: 'Estado', value: m.estado === 'danificado' ? 'Danificado' : (m.estado || '—') },
        { label: 'Devolver até', value: m.prazo ? fmtPrazo_(m.prazo) : '—' },
        { label: 'Como aconteceu', value: m.danoComo || '', wide: true },
        { label: 'O que aconteceu', value: m.danoOcorrencia || '', wide: true }
      ]
    }, false));
    tbody.appendChild(tr);
  });
}
function renderProfHistAberturas_(){
  var rows = profAberturasFiltered_();
  document.getElementById('phist-summary').textContent = rows.length + ' abertura' + (rows.length === 1 ? '' : 's') + ' de sala' + (rows.length > 300 ? ' (a mostrar as 300 mais recentes; o CSV leva todas)' : '');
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td');
    td0.colSpan = 7; td0.className = 'muted';
    td0.textContent = profHistAberturas.length ? 'Sem aberturas com estes filtros.' : 'Ainda não abriste nenhuma sala.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
['phist-search', 'phist-from', 'phist-to', 'phist-tipo'].forEach(function(id){
  ligarFiltro_(document.getElementById(id), renderProfHist_);
});
document.getElementById('phist-csv').addEventListener('click', function(){
  if (profHistView === 'aberturas'){ profAberturasCsv_(); return; }
  var rows = profHistFiltered_();
  if (!rows.length){ toast('Não há registos para exportar.'); return; }
  var out = [['Data/Hora', 'Valência', 'Item', 'Tipo', 'Quantidade', 'Unidade', 'Estado', 'Devolver até']];
  rows.slice().reverse().forEach(function(m){ out.push([m.timestamp, m.armarioNome, m.itemNome, tipoLabel(m.tipo), m.quantidade, unitLabel(m.unidade), m.estado || '', m.prazo || '']); });
  var csv = '\uFEFF' + out.map(function(r){ return r.map(function(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = 'meu-historico-cte.csv';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
});
document.getElementById('phist-pdf').addEventListener('click', function(){
  var rows = profHistFiltered_();
  if (!rows.length){ toast('Não há registos para exportar.'); return; }
  var f = [], dt = function(v){ return v ? v.split('-').reverse().join('/') : ''; };
  var from = document.getElementById('phist-from').value, to = document.getElementById('phist-to').value, tp = document.getElementById('phist-tipo');
  if (tp.value) f.push('Tipo: ' + tp.options[tp.selectedIndex].textContent);
  if (from && to) f.push('Período: ' + dt(from) + ' a ' + dt(to)); else if (from) f.push('Desde ' + dt(from)); else if (to) f.push('Até ' + dt(to));
  var q = document.getElementById('phist-search').value.trim(); if (q) f.push('Pesquisa: "' + q + '"');
  var bytes;
  try{ bytes = pdfBytes_(buildHistoryPdf_(rows.slice().reverse(), { filters: f, ficha: false })); }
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 7; td0.className = 'muted'; td0.textContent = list.length ? 'Sem resultados com estes filtros.' : 'Ainda não há reservas.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 6; td0.className = 'muted'; td0.textContent = 'Ainda não enviaste feedback.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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
function pcUrlSala_(id){ return (dashCache && dashCache.appUrl ? dashCache.appUrl : '') + '?sala=' + encodeURIComponent(id); }

function pcQrSvg_(url, cellSize){
  var qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createSvgTag(cellSize || 4, 0);
}

// Monta as etiquetas na área de impressão e chama a caixa de diálogo de impressão.
// itens: [{ nome, sub, url }]
function pcImprimirEtiquetas_(itens){
  if (!itens || !itens.length){ toast('Não há nada para imprimir.'); return; }
  var area = document.getElementById('print-area');
  area.innerHTML = '';
  itens.forEach(function(it){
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

  var lista = pcFiltrados_();
  var tbody = document.querySelector('#pc-table tbody');
  tbody.innerHTML = '';

  lista.forEach(function(c){
    var tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = c.nome;
    tr.children[1].textContent = c.sala || '—';

    tr.children[2].textContent = PC_ESTADOS_LABEL[c.estado] || c.estado;

    var ac = tableActionsCell_(tr, 3);
    ac.appendChild(rowModalBtn_({
      kicker: 'Computadores',
      title: c.nome,
      subtitle: (c.sala || 'Sem sala') + ' · ' + (PC_ESTADOS_LABEL[c.estado] || c.estado),
      details: [
        { label: 'Computador', value: c.nome, wide: true },
        { label: 'Sala', value: c.sala || '—', wide: true },
        { label: 'Estado', value: PC_ESTADOS_LABEL[c.estado] || c.estado },
        { label: 'Criado em', value: c.criadoEm ? fmtDateTime(c.criadoEm) : '' }
      ],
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
    }, true));

    var qrBtn = actBtn_('▦', 'Ver / imprimir o QR deste computador', '', function(){
      var existe = tr.nextElementSibling;
      if (existe && existe.classList.contains('pc-qrow')){ existe.parentNode.removeChild(existe); return; }
      var linha = document.createElement('tr'); linha.className = 'pc-qrow';
      var cel = document.createElement('td'); cel.colSpan = 4;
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
      if (!confirm('Eliminar "' + c.nome + '"? O histórico de utilizações mantém-se.')) return;
      dashCache.computadores = dashCache.computadores.filter(function(x){ return x.id !== c.id; });
      renderAllAdminTabs();
      bgRun_('api_adminDeleteComputador', adminState.token, c.id);
    }));

    tbody.appendChild(tr);
  });

  var total = (data.computadores || []).length;
  document.getElementById('pc-summary').textContent = lista.length + ' de ' + total + ' computador(es)' +
    (total === 0 ? ' — cria os postos no cartão acima.' : '.');

  pcHistInit_();
}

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
  if (!lista.length){ toast('Não há computadores para imprimir com estes filtros.'); return; }
  pcImprimirEtiquetas_(lista.map(function(c){ return { nome: c.nome, sub: c.sala, url: pcUrlComputador_(c.id) }; }));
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

function pcBoot_(){
  show('scr-pc');
  document.getElementById('pc-nome').textContent = 'A carregar…';
  document.getElementById('pc-sala-nome').textContent = '';
  document.getElementById('pc-pin-bloco').classList.add('hidden'); // só aparece depois de ler o posto
  document.getElementById('pc-ok').classList.add('hidden');
  document.getElementById('pc-prof-bloco').classList.add('hidden');
  var est0 = document.getElementById('pc-estado'); est0.className = 'notice'; est0.textContent = 'A ler o estado da sala…';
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
      return;
    }
    pcState.info = info;
    document.getElementById('pc-nome').textContent = info.computador.nome;
    document.getElementById('pc-sala-nome').textContent = info.computador.sala || '';
    var est2 = document.getElementById('pc-estado');
    est2.textContent = pcEstadoTexto_(info);
    est2.className = 'notice' + ((!info.periodo && !info.aberta) ? ' late' : '');
    document.getElementById('pc-ok').classList.add('hidden');
    document.getElementById('pc-pin-bloco').classList.remove('hidden');
    document.getElementById('pc-erro').textContent = '';
    pcState.pin = '';
    pcPintarDots_();
    pcBuildTeclado_();
    pcBloquearTeclado_(false);
  }).catch(function(){
    document.getElementById('pc-nome').textContent = 'Computador';
    var est3 = document.getElementById('pc-estado');
    est3.className = 'notice late';
    est3.textContent = 'Erro de ligação. Tenta outra vez.';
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

function salaBoot_(){
  show('scr-sala');
  document.getElementById('sala-nome').textContent = 'A carregar…';
  salaState.pin = '';
  salaState.token = '';
  document.getElementById('sala-form').classList.add('hidden');
  document.getElementById('sala-ok').classList.add('hidden');
  document.getElementById('sala-pin-bloco').classList.add('hidden'); // só aparece depois de ler a sala
  document.getElementById('sala-sessoes').classList.add('hidden');
  document.getElementById('sala-erro').textContent = '';
  var est0 = document.getElementById('sala-estado'); est0.className = 'notice'; est0.textContent = 'A ler o estado da sala…';
  gsRunQ('api_salaInfo', salaState.id).then(function(info){
    if (!info || !info.ok){
      document.getElementById('sala-nome').textContent = 'Sala';
      document.getElementById('sala-estado').textContent = (info && info.error === 'sala_invalida') ? 'Este QR não corresponde a nenhuma sala.' : 'Não foi possível ler a sala.';
      document.getElementById('sala-estado').className = 'notice late';
      document.getElementById('sala-pin-bloco').classList.add('hidden');
      document.getElementById('sala-sessoes').classList.add('hidden');
      return;
    }
    salaState.info = info;
    document.getElementById('sala-nome').textContent = info.sala.nome;
    var est = document.getElementById('sala-estado');
    est.textContent = salaEstadoTexto_(info);
    est.className = 'notice' + (info.aberta ? '' : ' late');
    salaSessoesPintar_(info);
    document.getElementById('sala-pin-bloco').classList.remove('hidden');
    salaPintarDots_();
    salaBuildTeclado_();
    salaState.busy = false;
    var si = document.getElementById('sala-pin-input');
    if (si && si.focus) { try { si.focus(); } catch (e) {} }
  }).catch(function(){
    document.getElementById('sala-nome').textContent = 'Sala';
    document.getElementById('sala-estado').textContent = 'Erro de ligação.';
    document.getElementById('sala-estado').className = 'notice late';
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
    return 'Mesa do professor · ' + nomeSala;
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
    kioskToken: (typeof kioskState !== 'undefined' && kioskState.token) || ''
  };
}

var bugLastFocus = null;
var bugPedidoId = '';
function bugAbrir_(){
  // Em browsers que não focam botões ao clicar (ex.: Safari), o foco fica no body:
  // guarda o botão flutuante, para o devolver ao fechar.
  bugLastFocus = (document.activeElement && document.activeElement !== document.body)
    ? document.activeElement
    : document.getElementById('bug-fab');
  bugPedidoId = newClientId_();
  document.getElementById('bug-error').textContent = '';
  document.getElementById('bug-modal').classList.remove('hidden');
  document.body.classList.add('em-modal-open');
  var t = document.getElementById('bug-msg');
  if (t && t.focus) t.focus();
}
function bugFechar_(){
  var terminado = !document.getElementById('bug-success').classList.contains('hidden');
  document.getElementById('bug-modal').classList.add('hidden');
  document.body.classList.remove('em-modal-open');
  if (terminado) bugReset_();
  if (bugLastFocus && bugLastFocus.focus){ try{ bugLastFocus.focus(); }catch(e){} }
}
function bugReset_(){
  document.getElementById('bug-msg').value = '';
  document.getElementById('bug-contacto').value = '';
  document.getElementById('bug-sev').value = 'media';
  document.getElementById('bug-error').textContent = '';
  document.getElementById('bug-success-ref').textContent = '';
  document.getElementById('bug-success').classList.add('hidden');
  document.getElementById('bug-form-wrap').classList.remove('hidden');
  var btn = document.getElementById('bug-send'); btn.disabled = false; btn.textContent = 'Enviar relatório';
}
function bugEnviar_(){
  var btn = document.getElementById('bug-send');
  var err = document.getElementById('bug-error');
  var msg = document.getElementById('bug-msg').value.trim();
  err.textContent = '';
  if (msg.length < 10){ err.textContent = 'Descreve o problema com pelo menos 10 carateres.'; document.getElementById('bug-msg').focus(); return; }
  btn.disabled = true; btn.textContent = 'A enviar…';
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
      return;
    }
    document.getElementById('bug-form-wrap').classList.add('hidden');
    document.getElementById('bug-success').classList.remove('hidden');
    document.getElementById('bug-success-ref').textContent = res.duplicado ? 'Este relatório já tinha sido recebido.' : '';
    var b = document.getElementById('bug-success-close'); if (b && b.focus) b.focus();
  }).catch(function(){
    btn.disabled = false; btn.textContent = 'Enviar relatório';
    err.textContent = 'Erro de ligação. O relatório não foi enviado.';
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
  var m = /^(\d{1,2})[:h](\d{2})(?::\d{2})?$/.exec(String(t == null ? '' : t).trim());
  if (!m) return null;
  var h = Number(m[1]), mi = Number(m[2]);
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
function hzRenderGrelha_(meus){
  var box = hzEl_('hz-grid'); box.innerHTML = '';
  for (var d = 1; d <= 5; d++){
    var col = document.createElement('div'); col.className = 'hz-col';
    var h = document.createElement('div'); h.className = 'hz-col-h'; h.textContent = HZ_DIAS[d - 1]; col.appendChild(h);
    var doDia = meus.filter(function(b){ return b.dia === d && !b.invalido; }).sort(function(x, y){ return hzMin_(x.inicio) - hzMin_(y.inicio); });
    if (!doDia.length){ var v = document.createElement('div'); v.className = 'hz-vazio'; v.textContent = '—'; col.appendChild(v); }
    doDia.forEach(function(b){
      var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'hz-bloco ' + b.tipo;
      btn.title = 'Ver, editar ou apagar este bloco';
      var t = document.createElement('b'); t.textContent = b.inicio + '–' + b.fim;
      var s = document.createElement('span'); s.textContent = b.etiqueta || (b.tipo === 'clube' ? 'Clube / oficina' : 'Aula');
      btn.appendChild(t); btn.appendChild(s);
      btn.addEventListener('click', function(){ openRowModal_(hzModalCfg_(b)); });
      col.appendChild(btn);
    });
    box.appendChild(col);
  }
}
function hzRenderTabela_(meus){
  var tbody = document.querySelector('#hz-table tbody'); tbody.innerHTML = '';
  if (!meus.length){
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 6; td0.className = 'muted'; td0.textContent = 'Esta sala não tem blocos de horário.';
    tr0.appendChild(td0); tbody.appendChild(tr0); return;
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

/* ---- importar ---- */
function hzDiaDe_(t){
  var f = fold(t).trim();
  if (/^[1-5]$/.test(f)) return Number(f);
  var m = { seg: 1, ter: 2, qua: 3, qui: 4, sex: 5 }[f.slice(0, 3)];
  return m || null;
}
function hzTipoDe_(t){
  var f = fold(t).trim();
  if (f === 'aula') return 'aula';
  if (f.indexOf('clube') === 0 || f.indexOf('oficina') === 0) return 'clube';
  return null;
}
function hzParse_(texto, sala, substituir){
  var out = [], primeira = true;
  var tmp = substituir ? [] : HZ.blocos.filter(function(b){ return b.salaId === sala; });
  String(texto || '').split(/\r?\n/).forEach(function(linha){
    if (!linha.trim()) return;
    var sep = linha.indexOf('\t') !== -1 ? '\t' : (linha.indexOf(';') !== -1 ? ';' : ',');
    var p = linha.split(sep).map(function(x){ return x.trim(); });
    if (primeira){ primeira = false; if (fold(p[0]) === 'dia') return; }
    var row = { diaTxt: p[0] || '', inicio: p[1] || '', fim: p[2] || '', tipoTxt: p[3] || '', etiqueta: p.slice(4).join(sep).trim(), erro: '', aviso: '' };
    var dia = hzDiaDe_(row.diaTxt), tipo = hzTipoDe_(row.tipoTxt);
    if (!dia) row.erro = 'Dia inválido (segunda a sexta).';
    else if (hzMin_(row.inicio) === null || hzMin_(row.fim) === null) row.erro = 'Hora inválida.';
    else if (!tipo) row.erro = 'Tipo inválido (aula ou clube).';
    else {
      var r = hzValidar_({ salaId: sala, dia: dia, inicio: row.inicio, fim: row.fim, tipo: tipo, etiqueta: row.etiqueta }, '', tmp);
      if (r.error) row.erro = hzErro_(r.error);
      else { row.bloco = r.bloco; row.aviso = r.avisos[0] || ''; tmp.push(r.bloco); }
    }
    out.push(row);
  });
  return out;
}
hzEl_('hz-i-prev').addEventListener('click', function(){
  var err = hzEl_('hz-i-erro'); err.textContent = ''; hzEl_('hz-i-resumo').textContent = '';
  var sala = hzEl_('hz-i-sala').value, sub = hzEl_('hz-i-subst').checked;
  HZ.previa = hzParse_(hzEl_('hz-i-text').value, sala, sub);
  var box = hzEl_('hz-i-box');
  if (!HZ.previa.length){ box.classList.add('hidden'); err.textContent = 'Cola primeiro a lista.'; return; }
  if (HZ.previa.length > 300){ box.classList.add('hidden'); err.textContent = 'No máximo 300 linhas de cada vez.'; return; }
  var tbody = document.querySelector('#hz-i-table tbody'); tbody.innerHTML = '';
  HZ.previa.forEach(function(r){
    var tr = document.createElement('tr'); tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = r.bloco ? HZ_DIAS[r.bloco.dia - 1] : (r.diaTxt || '—');
    tr.children[1].textContent = r.bloco ? r.bloco.inicio : (r.inicio || '—');
    tr.children[2].textContent = r.bloco ? r.bloco.fim : (r.fim || '—');
    tr.children[3].textContent = r.bloco ? (r.bloco.tipo === 'clube' ? 'Clube / oficina' : 'Aula') : (r.tipoTxt || '—');
    tr.children[4].textContent = r.etiqueta || '—';
    tr.children[5].textContent = r.erro ? '❌ ' + r.erro : (r.aviso ? '⚠️ pronto — ' + r.aviso : '✅ pronto');
    if (r.erro) tr.className = 'low';
    tbody.appendChild(tr);
  });
  var ok = HZ.previa.filter(function(r){ return !r.erro; }).length;
  var go = hzEl_('hz-i-go'); go.textContent = 'Importar ' + ok + ' bloco' + (ok === 1 ? '' : 's') + ' para ' + hzSalaNome_(sala); go.disabled = ok === 0;
  box.classList.remove('hidden');
});
hzEl_('hz-i-go').addEventListener('click', function(){
  var btn = this, sala = hzEl_('hz-i-sala').value, sub = hzEl_('hz-i-subst').checked, err = hzEl_('hz-i-erro'); err.textContent = '';
  var validos = HZ.previa.filter(function(r){ return !r.erro; }).map(function(r){ return { dia: r.bloco.dia, inicio: r.bloco.inicio, fim: r.bloco.fim, tipo: r.bloco.tipo, etiqueta: r.bloco.etiqueta }; });
  if (!validos.length) return;
  if (!confirm('Importar ' + validos.length + ' bloco(s) para ' + hzSalaNome_(sala) + '?' + (sub ? '\n\nATENÇÃO: os blocos atuais desta sala serão apagados e substituídos.' : ''))) return;
  btn.disabled = true;
  gsRun('api_adminHorarioImportar', adminState.token, sala, validos, sub).then(function(res){
    btn.disabled = false;
    if (!res || !res.ok){ err.textContent = hzErro_(res && res.error); return; }
    hzEl_('hz-i-resumo').textContent = '✅ ' + res.criados + ' criado(s)' + (res.ignorados ? ' · ' + res.ignorados + ' ignorado(s)' : '') + (res.removidos ? ' · ' + res.removidos + ' substituído(s)' : '') + '.';
    hzEl_('hz-i-box').classList.add('hidden'); hzEl_('hz-i-text').value = ''; HZ.previa = [];
    toast(res.criados + ' bloco(s) importado(s).'); HZ.sala = sala; loadHorarios_();
  }).catch(function(){ btn.disabled = false; err.textContent = 'Erro de ligação. Confirma o horário antes de repetir.'; });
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
    var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 5; td0.className = 'muted'; td0.textContent = 'Não há dias sem aulas marcados.';
    tr0.appendChild(td0); tbody.appendChild(tr0); calAtualizaBarra_(); return;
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
   ARRANQUE — só agora, com tudo já definido acima
   ============================================================ */
// Telemóveis dos alunos: UMA chamada leve ao abrir (e ao voltar ao separador), sem temporizadores nem gasto de bateria.
function iniciarAquecimento_(){
  var ultimo = 0;
  function aquecer(){
    if (document.hidden || Date.now() - ultimo < 120000) return;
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
  var b = document.getElementById('theme-toggle');
  if (b){
    b.innerHTML = (t === 'dark' ? ICON_MOON : ICON_SUN) + '<span class="lbl">Tema ' + (t === 'dark' ? 'escuro' : 'claro') + '</span><span class="sw"></span>';
    b.title = t === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro';
    b.setAttribute('aria-label', b.title);
  }
}
applyTheme(currentTheme());
document.getElementById('theme-toggle').addEventListener('click', function(){
  applyTheme(currentTheme() === 'light' ? 'dark' : 'light');
});

if (window.__IS_ADMIN__){
  document.getElementById('kiosk-root').classList.add('hidden');
  document.getElementById('admin-root').classList.remove('hidden');
  bootAdmin();
} else if (window.__IS_PROF__){
  bootProf_();
} else if (window.__PC_ID__){
  pcBoot_();
} else if (window.__SALA_ID__){
  salaBoot_();
} else if (window.__CABINET_ID__){
  bootKiosk();
} else {
  var _lr = document.getElementById('landing-root');
  var _kr = document.getElementById('kiosk-root');
  if (_kr) _kr.classList.add('hidden');
  if (_lr) _lr.classList.remove('hidden');
}
if (!window.__IS_ADMIN__ && !window.__IS_PROF__) iniciarAquecimento_();


/* ============================================================
   COMUNICADOS GERAIS POR E-MAIL
   Módulo independente dos modelos de PIN. Escreve assunto,
   introdução e corpo; a assinatura é fixa e vem do servidor.
   ============================================================ */
var CM_UI = { info: null, sending: false, bound: false, filtro: null, destinatarios: 0 };

function cmEl_(id){ return document.getElementById(id); }

function initComunicados_(){
  if (!window.__IS_ADMIN__) return;
  cmBindOnce_();
  cmLoadInfo_();
}

function cmBindOnce_(){
  if (CM_UI.bound) return;
  var send = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  if (!send || !prev || !clear) return;
  CM_UI.bound = true;
  prev.addEventListener('click', cmPreview_);
  send.addEventListener('click', cmSend_);
  clear.addEventListener('click', cmClear_);
  document.querySelectorAll('#tab-comunicados [data-cm-fmt]').forEach(function(b){
    b.addEventListener('click', function(){ cmFormat_(b.getAttribute('data-cm-fmt')); });
  });
  ['cm-assunto', 'cm-intro', 'cm-corpo'].forEach(function(id){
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
  // Filtro de destinatários (os cartões são criados dinamicamente).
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
    var temPessoas = Object.prototype.toString.call(res.pessoas) === '[object Array]';
    var destBox = cmEl_('cm-dest');
    if (destBox) destBox.classList.toggle('hidden', !temPessoas);
    if (temPessoas){
      if (!CM_UI.filtro) cmFiltroInicial_(); else cmFiltroSanitizar_();
      CM_UI.destinatarios = cmContagemLocal_();
      cmRenderGrupos_();
      cmRenderPessoas_();
    } else {
      // Backend antigo: sem lista de pessoas — comporta-se como antes (todos).
      CM_UI.filtro = null;
      CM_UI.destinatarios = Number(res.destinatarios) || 0;
    }
    cmRenderInfo_();
  }).catch(function(){
    cmInfoErro_('Não foi possível contar os destinatários. Usa «Atualizar» para tentar de novo.');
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
    var e = document.createElement('div');
    e.className = 'cm-empty';
    e.textContent = all.length ? 'Sem resultados para esta pesquisa.' : 'Não há utilizadores ativos com email válido.';
    box.appendChild(e);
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
  cmRenderGrupos_(); // mostra quantos do grupo continuam selecionados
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
  // A assinatura mostrada vem do mesmo código que a acrescenta ao e-mail final.
  if (box && i.assinaturaHtml) box.innerHTML = i.assinaturaHtml;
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

  var btn = cmEl_('cm-send');
  if (btn){ btn.disabled = true; btn.textContent = 'A confirmar…'; }
  // Contagem exata do filtro atual, no servidor, imediatamente antes do envio.
  gsRun('api_adminComunicadoContagem', adminState.token, cmFiltroPayload_()).then(function(info){
    if (btn){ btn.disabled = false; btn.textContent = 'Enviar comunicado'; }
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
    var aviso = 'Enviar este comunicado a ' + n + ' utilizador' + (n === 1 ? '' : 'es') + ' do CTE?\n\n' +
      'Assunto: ' + v.assunto + '\n\n' +
      'Todos os destinatários vão em BCC (cópia oculta): nenhum vê o email dos outros.\n' +
      'O envio não pode ser desfeito.';
    if (!window.confirm(aviso)) return;
    cmEnviarAgora_(v);
  }).catch(function(){
    if (btn){ btn.disabled = false; btn.textContent = 'Enviar comunicado'; }
    if (err) err.textContent = 'Não foi possível confirmar os destinatários. Verifica a ligação e tenta outra vez.';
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
      ? 'Resposta inesperada do servidor. Confirma na folha «Avisos» se o envio foi processado antes de tentar outra vez.'
      : 'Não foi possível concluir o envio. Confirma na folha «Avisos» se o envio foi processado antes de tentar outra vez.';
  });
}

function cmFimEnvio_(){
  CM_UI.sending = false;
  var btn = cmEl_('cm-send'), prev = cmEl_('cm-preview'), clear = cmEl_('cm-clear');
  if (btn){ btn.disabled = false; btn.textContent = 'Enviar comunicado'; }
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
    ((estado === 'parcial' || res.falhados) ? '<p class="cm-note">Para não duplicar envios, não repitas o comunicado completo. Confirma na folha «Avisos» e com os destinatários antes de reenviar.</p>' : '');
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
    demasiados_destinatarios: 'Há demasiados destinatários para um único comunicado.'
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

  body.appendChild(actions);
}
function openAdminMoreSheet_(){
  var sheet = document.getElementById('admin-more-sheet');
  var btn = document.getElementById('nav-more-btn');
  if (!sheet) return;
  renderAdminMoreSheet_();
  sheet.classList.remove('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  document.body.classList.add('em-modal-open');
}
function closeAdminMoreSheet_(){
  var sheet = document.getElementById('admin-more-sheet');
  var btn = document.getElementById('nav-more-btn');
  if (!sheet || sheet.classList.contains('hidden')) return;
  sheet.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
  document.body.classList.remove('em-modal-open');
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
var QR_SCAN = { stream: null, raf: 0, detector: null, active: false, torchOn: false, jsqrLoading: null };

function loadJsQr_(){
  if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
  if (QR_SCAN.jsqrLoading) return QR_SCAN.jsqrLoading;
  QR_SCAN.jsqrLoading = new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = '/vendor/jsqr.js';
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
    else if (p.get('sala')) out.set('sala', p.get('sala'));
    else if (p.get('prof') === '1') out.set('prof', '1');
    else return null;
    return './?' + out.toString();
  } catch (e){ return null; }
}

function setQrStatus_(msg, isErr){
  var el = document.getElementById('qr-scan-status');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('is-err', !!isErr);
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
  var target = parseSafeQrRoute_(raw);
  if (!target){
    setQrStatus_('Este código QR não pertence ao Inventário CTE. Tenta o QR da valência, do computador ou da mesa.', true);
    return false;
  }
  stopQrStream_();
  setQrStatus_('Código reconhecido. A abrir…', false);
  window.location.href = target;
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

function openQrScanner_(){
  var modal = document.getElementById('qr-scan-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  document.body.classList.add('em-modal-open');
  QR_SCAN.active = true;
  setQrStatus_('A pedir permissão para a câmara…', false);

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    setQrStatus_('Este navegador não permite aceder à câmara aqui. Usa o botão "Escolher imagem com QR".', true);
    return;
  }

  var initDecoder = ('BarcodeDetector' in window)
    ? (function(){ try{ QR_SCAN.detector = new window.BarcodeDetector({ formats: ['qr_code'] }); return Promise.resolve(); } catch (e){ QR_SCAN.detector = null; return loadJsQr_(); } })()
    : loadJsQr_();

  initDecoder.then(function(){
    return navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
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
    setQrStatus_('Aponta a câmara para o código QR…', false);
    QR_SCAN.raf = requestAnimationFrame(scanQrTick_);
  }).catch(function(err){
    var msg = (err && err.name === 'NotAllowedError')
      ? 'Permissão da câmara recusada. Podes ativar nas definições do navegador ou escolher uma imagem com o QR.'
      : 'Não foi possível iniciar a câmara. Tenta escolher uma imagem com o código QR.';
    setQrStatus_(msg, true);
  });
}

function closeQrScanner_(){
  stopQrStream_();
  var modal = document.getElementById('qr-scan-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  modal.classList.add('hidden');
  document.body.classList.remove('em-modal-open');
}

(function initQrScannerUi_(){
  var openBtn = document.getElementById('lp-scan-btn');
  var closeBtn = document.getElementById('qr-scan-close');
  var cancelBtn = document.getElementById('qr-scan-cancel');
  var modal = document.getElementById('qr-scan-modal');
  var torchBtn = document.getElementById('qr-torch-btn');
  var fileInp = document.getElementById('qr-file-input');

  if (openBtn) openBtn.addEventListener('click', openQrScanner_);
  if (closeBtn) closeBtn.addEventListener('click', closeQrScanner_);
  if (cancelBtn) cancelBtn.addEventListener('click', closeQrScanner_);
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

})();