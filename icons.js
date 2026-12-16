/* Inventário CTE — ícones uniformes.
 * Troca todos os emojis/símbolos da interface por ícones SVG de linha
 * (mesmo estilo dos ícones do menu: traço 2, pontas redondas, cor do texto).
 * Funciona sozinho: converte o HTML inicial e tudo o que a app criar depois. */
(function () {
  var A = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';

  var I = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/>',
    x: '<path d="M18 6L6 18M6 6l12 12"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    checkc: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    xc: '<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>',
    alert: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5"/><path d="M12 18h.01"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>',
    sliders: '<path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 17h2"/><path d="M10 17h10"/><circle cx="8" cy="17" r="2"/>',
    refresh: '<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>',
    reset: '<path d="M4 11a8 8 0 112.3 5.7"/><path d="M4 4v7h7"/>',
    save: '<path d="M5 3h11l4 4v13a1 1 0 01-1 1H5a1 1 0 01-1-1V4a1 1 0 011-1z"/><path d="M8 3v5h7"/><rect x="7" y="13" width="10" height="8"/>',
    file: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
    bug: '<rect x="8" y="8" width="8" height="12" rx="4"/><path d="M9 8a3 3 0 016 0"/><path d="M4 13h4M16 13h4M5 7l3 2M19 7l-3 2M5 19l3-2M19 19l-3-2"/>',
    pin: '<path d="M12 21s7-6.2 7-11a7 7 0 10-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
    school: '<path d="M3 21h18"/><path d="M5 21V8l7-5 7 5v13"/><path d="M10 21v-5h4v5"/>',
    chair: '<path d="M5 4h14v6H5z"/><path d="M4 10h16v4H4z"/><path d="M6 14v6M18 14v6"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
    timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M9 2h6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    clip: '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M16 5h2a2 2 0 012 2v13a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2h2"/>',
    inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 01-2 2H4a2 2 0 01-2-2v-6z"/>',
    chat: '<path d="M21 12a8 8 0 01-11.5 7.2L4 20l1.1-4.3A8 8 0 1121 12z"/>',
    down: '<path d="M3 7l6 6 4-4 8 8"/><path d="M15 17h6v-6"/>',
    bars: '<path d="M4 20V4"/><path d="M4 20h16"/><rect x="8" y="12" width="3" height="5"/><rect x="13" y="8" width="3" height="9"/><rect x="18" y="14" width="2" height="3"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
    starf: '<path fill="currentColor" d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
    dl: '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M5 21h14"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M20 20v.01M17 20h3"/>',
    print: '<path d="M6 9V3h12v6"/><rect x="6" y="14" width="12" height="7"/><path d="M6 17H4a1 1 0 01-1-1v-5a2 2 0 012-2h14a2 2 0 012 2v5a1 1 0 01-1 1h-2"/>',
    link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>',
    left: '<path d="M19 12H5"/><path d="M11 18l-6-6 6-6"/>',
    up: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
    dn: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/>'
  };

  // símbolo -> ícone (as variantes com U+FE0F são tratadas automaticamente)
  var M = {
    '👩\u200D🏫': 'user', '🔍': 'search', '🔎': 'search', '📦': 'box', '↩': 'undo', '✎': 'edit', '✏': 'edit',
    '✕': 'x', '✓': 'check', '✅': 'checkc', '❌': 'xc', '⚠': 'alert', '✉': 'mail', '⚙': 'sliders',
    '🔄': 'refresh', '↺': 'reset', '💾': 'save', '📄': 'file', '🐞': 'bug', '📍': 'pin', '🏫': 'school',
    '🪑': 'chair', '📅': 'cal', '⏱': 'timer', '⏰': 'clock', '⏳': 'clock', '📋': 'clip', '📥': 'inbox',
    '💬': 'chat', '📉': 'down', '📊': 'bars', '★': 'starf', '☆': 'star', '⬇': 'dl', '⚑': 'flag',
    '▦': 'qr', '🖨': 'print', '🔗': 'link', '←': 'left', '↑': 'up', '↓': 'dn', '📦': 'box'
  };

  var keys = Object.keys(M).sort(function (a, b) { return b.length - a.length; });
  var src = '(?:' + keys.join('|') + ')\\uFE0F?';
  var RE = new RegExp(src, 'g');
  var RE_TEST = new RegExp(src);

  var st = document.createElement('style');
  st.textContent =
    '.ic-i{display:inline-block;width:1.15em;height:1.15em;vertical-align:-.2em;flex:none}' +
    '.ic-i.t-ok{color:var(--ok,#1E9E7A)}.ic-i.t-bad{color:var(--danger,#D3405F)}' +
    '.btn .ic-i,.act .ic-i,.tag .ic-i{color:inherit}';
  document.head.appendChild(st);

  var tpl = document.createElement('span');
  function make(name) {
    tpl.innerHTML = '<svg class="ic-i' + (name === 'checkc' ? ' t-ok' : name === 'xc' ? ' t-bad' : '') +
      '" ' + A + ' aria-hidden="true">' + I[name] + '</svg>';
    return tpl.firstChild;
  }
  function key(s) { return s.replace(/\uFE0F/g, ''); }

  var SKIP = 'script,style,textarea,option,title,svg,#print-area,.em-mail-paper';

  function convText(n) {
    var p = n.parentNode;
    if (!p || p.nodeType !== 1) return;
    if (p.closest && p.closest(SKIP)) {
      if (p.tagName === 'OPTION') n.nodeValue = n.nodeValue.replace(RE, '').replace(/^\s+/, '');
      return;
    }
    var s = n.nodeValue;
    if (!RE_TEST.test(s)) return;
    var frag = document.createDocumentFragment(), last = 0, m;
    RE.lastIndex = 0;
    while ((m = RE.exec(s))) {
      if (m.index > last) frag.appendChild(document.createTextNode(s.slice(last, m.index)));
      frag.appendChild(make(M[key(m[0])]));
      last = m.index + m[0].length;
    }
    if (last < s.length) frag.appendChild(document.createTextNode(s.slice(last)));
    p.replaceChild(frag, n);
  }

  function convAttrs(root) {
    var list = root.querySelectorAll ? root.querySelectorAll('[placeholder]') : [];
    for (var i = 0; i < list.length; i++) {
      var v = list[i].getAttribute('placeholder');
      if (RE_TEST.test(v)) list[i].setAttribute('placeholder', v.replace(RE, '').replace(/^\s+/, ''));
    }
    if (root.nodeType === 1 && root.hasAttribute('placeholder')) {
      var w = root.getAttribute('placeholder');
      if (RE_TEST.test(w)) root.setAttribute('placeholder', w.replace(RE, '').replace(/^\s+/, ''));
    }
  }

  function conv(root) {
    if (!root) return;
    if (root.nodeType === 3) { convText(root); return; }
    if (root.nodeType !== 1) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), nodes = [], n;
    while ((n = w.nextNode())) if (RE_TEST.test(n.nodeValue)) nodes.push(n);
    nodes.forEach(convText);
    convAttrs(root);
  }

  conv(document.body);

  new MutationObserver(function (ms) {
    ms.forEach(function (m) {
      if (m.type === 'characterData') { conv(m.target); return; }
      for (var i = 0; i < m.addedNodes.length; i++) conv(m.addedNodes[i]);
    });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
})();

/* Tabelas no telemóvel: copia o título de cada coluna para o atributo data-label
 * de cada célula, para o CSS mostrar cada linha como um cartão com etiquetas. */
(function () {
  var timer = null;
  function rotular() {
    var tabs = document.querySelectorAll('.table-wrap table');
    for (var t = 0; t < tabs.length; t++) {
      var tab = tabs[t], ths = tab.querySelectorAll('thead th'), nomes = [];
      for (var h = 0; h < ths.length; h++) {
        var th = ths[h];
        nomes.push(th.querySelector('input') ? '' : (th.getAttribute('aria-label') || th.textContent || '').trim());
      }
      var rows = tab.querySelectorAll('tbody tr');
      for (var r = 0; r < rows.length; r++) {
        var tr = rows[r];
        if (tr.getAttribute('data-lbl') === '1') continue;
        var tds = tr.children;
        if (tds.length === nomes.length) {
          for (var c = 0; c < tds.length; c++) tds[c].setAttribute('data-label', nomes[c]);
        }
        tr.setAttribute('data-lbl', '1');
      }
    }
  }
  function agendar() { clearTimeout(timer); timer = setTimeout(rotular, 30); }
  new MutationObserver(agendar).observe(document.body, { childList: true, subtree: true });
  agendar();
})();
