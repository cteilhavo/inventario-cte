/**
 * INVENTÁRIO CTE — backend Google Apps Script
 * ---------------------------------------------------------
 * Guarda tudo numa Google Sheet (a que estiver ligada a este
 * projeto de Apps Script). Serve a app via doGet() e expõe
 * funções api_* que o Index.html chama com google.script.run.
 *
 * A password de administração é guardada apenas como hash (SHA-256 + sal).
 * Os PINs usam hash (SHA-256 + sal) para autenticação e mantêm cópia na
 * folha Utilizadores para consulta/envio por email pela administração.
 */

const SHEETS = {
  CAB: "Armarios",
  ITEM: "Itens",
  USER: "Utilizadores",
  MOV: "Movimentos",
  LOG: "Avisos",
  DMG: "Danificados",
  REQ: "Pedidos",
  FB: "Feedback",
  FAV: "Favoritos",
  KIT: "Kits",
  RES: "Reservas",
  MOB: "Mobiliario",
  SAL: "Salas",
  CFG: "Config",
  // --- Módulo de computadores (Fase 1: estrutura criada, ainda sem utilização) ---
  PC: "Computadores",
  SESSAO: "SessoesPC",
  ABERTURA: "AberturasSala",
  HORARIO: "HorarioSalas",
  CAL: "CalendarioSalas",
  // --- Resumos derivados (reconstruíveis a partir de Movimentos) ---
  RSALDO: "ResumoSaldos",
  RPOSSE: "ResumoPosse",
  RDANO: "ResumoDanos",
  // --- Arquivo de movimentos antigos ---
  MARQ: "MovimentosArquivo",
  SBASE: "SaldoBase",
  // --- Comunicados enviados e agendados (sem endereços) ---
  COM: "Comunicados",
};

const SESSION_TTL_SEC = 6 * 60 * 60; // sessão de administrador válida 6h
const EMAIL_SENDER_NAME = "Inventário CTE"; // nome mostrado como remetente dos avisos
const PIN_LENGTH = 4; // nº de dígitos dos PINs gerados automaticamente

/* ===================== SEGURANÇA: LIMITES DE TENTATIVAS (PIN e password) =====================
 * Camadas, por esta ordem:
 *  1) POR DISPOSITIVO: cada telemóvel/computador tem um id (UUID guardado no browser). 5 falhas
 *     seguidas bloqueiam SÓ esse dispositivo (60 s, 2 min, 5 min, 15 min nas reincidências).
 *     Sem id válido, usa-se um grupo "desconhecido" com limite mais apertado (3 falhas).
 *  2) GLOBAL (último recurso): a partir de muitas falhas na escola toda NÃO se bloqueia ninguém:
 *     os dispositivos não "confiáveis" ficam com um atraso por tentativa e o responsável recebe um
 *     email (no máximo um por hora). Dispositivos que entraram com sucesso nos últimos 7 dias
 *     (PIN) estão isentos do atraso.
 * Tudo se pode ajustar na folha Config (chaves seg*); sem a chave, vale o valor de SEG_DEFAULTS.
 * Nunca se guardam PINs nem passwords em registos. */
const SEG_DEFAULTS = {
  // PIN
  segDispFalhas: 5, // falhas seguidas até bloquear um dispositivo conhecido
  segDispFalhasDesc: 3, // idem, para dispositivo sem id válido (grupo "desconhecido")
  segDispJanelaSeg: 300, // janela em que as falhas contam
  segDispBloqueios: "60|120|300|900", // segundos de bloqueio, por reincidência
  segDispEscalaSeg: 3600, // tempo durante o qual a reincidência é lembrada
  segGlobalFalhas: 150, // falhas de PIN (toda a escola) na janela até ativar o atraso global
  segGlobalJanelaSeg: 300,
  segGlobalAtrasoSeg: 3, // atraso por tentativa de PIN enquanto o limite global estiver ativo
  // Administração
  segAdminFalhas: 5,
  segAdminFalhasDesc: 3,
  segAdminJanelaSeg: 600,
  segAdminBloqueios: "300|900|1800",
  segAdminEscalaSeg: 7200,
  segAdminGlobalFalhas: 40, // falhas de password (todos os dispositivos) na janela
  segAdminGlobalJanelaSeg: 600,
  segAdminAtrasoMaxSeg: 10, // atraso progressivo máximo por tentativa
  // Comum
  segAlertaIntervaloSeg: 3600, // no máximo um email de alerta por hora (por tipo)
  segConfiavelDias: 7,
};
const SEG_CACHE_MAX = 21600; // o CacheService não aceita mais de 6 h
const SEG_RESET_KEY = "sec_reset";
const SEG_CFG_KEY = "sec_cfg_v1";

let _segCfgMemo_ = null;
function secTtl_(n) {
  n = Math.floor(Number(n));
  return !isFinite(n) || n < 1 ? 1 : Math.min(n, SEG_CACHE_MAX);
}
function secLista_(txt, def) {
  const parse = (t) =>
    String(t || "")
      .split(/[|;]/)
      .map((x) => Math.floor(Number(String(x).trim())))
      .filter((n) => isFinite(n) && n >= 5 && n <= SEG_CACHE_MAX);
  const l = parse(txt);
  return l.length ? l : parse(def);
}
function secCfg_() {
  if (_segCfgMemo_) return _segCfgMemo_;
  let c = lerCacheJson_(SEG_CFG_KEY);
  if (!c) {
    c = {};
    Object.keys(SEG_DEFAULTS).forEach((k) => {
      const def = SEG_DEFAULTS[k];
      if (typeof def === "number") {
        const n = cfgNum_(k, def);
        c[k] = isFinite(n) && n >= 1 ? n : def;
      } else {
        c[k] = String(getCfg_(k) || "").trim() || def;
      }
    });
    guardarCacheJson_(SEG_CFG_KEY, c, 300);
  }
  c.dispBloqueios = secLista_(
    c.segDispBloqueios,
    SEG_DEFAULTS.segDispBloqueios,
  );
  c.adminBloqueios = secLista_(
    c.segAdminBloqueios,
    SEG_DEFAULTS.segAdminBloqueios,
  );
  _segCfgMemo_ = c;
  return c;
}
// Identificador do dispositivo: UUID válido ou "desconhecido".
function secDevice_(deviceId) {
  const d = String(deviceId == null ? "" : deviceId)
    .trim()
    .toLowerCase();
  const ok =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d);
  return ok
    ? { id: d, known: true, bucket: d }
    : { id: "", known: false, bucket: "desconhecido" };
}
function secPerfil_(tipo) {
  const c = secCfg_();
  if (tipo === "admin")
    return {
      p: "a",
      tipo: "admin",
      falhas: c.segAdminFalhas,
      falhasDesc: c.segAdminFalhasDesc,
      janela: c.segAdminJanelaSeg,
      bloqueios: c.adminBloqueios,
      escala: c.segAdminEscalaSeg,
      gLimite: c.segAdminGlobalFalhas,
      gJanela: c.segAdminGlobalJanelaSeg,
    };
  return {
    p: "p",
    tipo: "pin",
    falhas: c.segDispFalhas,
    falhasDesc: c.segDispFalhasDesc,
    janela: c.segDispJanelaSeg,
    bloqueios: c.dispBloqueios,
    escala: c.segDispEscalaSeg,
    gLimite: c.segGlobalFalhas,
    gJanela: c.segGlobalJanelaSeg,
  };
}
function secKeys_(perf, dev) {
  return {
    lock: "sec_" + perf.p + "l_" + dev.bucket,
    fail: "sec_" + perf.p + "f_" + dev.bucket,
    esc: "sec_" + perf.p + "e_" + dev.bucket,
    gF: "sec_" + perf.p + "gf",
  };
}
// Entradas da cache: "n|t" (valor | instante de criação). Entradas anteriores a limparBloqueios() ignoram-se.
function secEnt_(raw, resetAt) {
  if (!raw) return null;
  const p = String(raw).split("|");
  const n = Number(p[0]),
    t = Number(p[1]);
  if (!isFinite(n) || !isFinite(t) || t <= resetAt) return null;
  return { n: n, t: t };
}
function secPut_(cache, key, n, ttl) {
  cache.put(key, n + "|" + Date.now(), secTtl_(ttl));
}
// Estado atual (uma só ida à cache): bloqueio do dispositivo e contador global de falhas.
function secEstado_(cache, perf, dev) {
  const k = secKeys_(perf, dev);
  const raw = cache.getAll([SEG_RESET_KEY, k.lock, "neg_" + k.lock, k.gF]);
  const resetAt = Number(raw[SEG_RESET_KEY] || 0) || 0;
  const now = Date.now();
  // O bloqueio ativo também vive na reserva durável: sobrevive a uma limpeza da cache.
  const lock = secEnt_(lerDuravel_(k.lock, true, raw), resetAt);
  const gF = secEnt_(raw[k.gF], resetAt);
  return {
    k: k,
    resetAt: resetAt,
    lockSeg: lock && lock.n > now ? Math.ceil((lock.n - now) / 1000) : 0,
    gFalhas: gF ? gF.n : 0,
  };
}
// Regista UMA falha: conta no global e no dispositivo; devolve { locked, lockSeconds } ou { attemptsLeft }.
function secRegistarFalha_(cache, perf, dev, st) {
  const k = st.k;
  const gN = st.gFalhas + 1;
  secPut_(cache, k.gF, gN, perf.gJanela);
  const raw = cache.getAll([k.fail, k.esc]);
  const f = secEnt_(raw[k.fail], st.resetAt);
  const e = secEnt_(raw[k.esc], st.resetAt);
  const n = (f ? f.n : 0) + 1;
  const limite = dev.known ? perf.falhas : perf.falhasDesc;
  const r = { gN: gN };
  if (n >= limite) {
    const nivel = e ? e.n : 0;
    const seg = perf.bloqueios[Math.min(nivel, perf.bloqueios.length - 1)];
    guardarDuravel_(k.lock, Date.now() + seg * 1000 + "|" + Date.now(), seg);
    secPut_(cache, k.esc, nivel + 1, perf.escala);
    cache.remove(k.fail);
    r.locked = true;
    r.lockSeconds = seg;
    try {
      logNotification_(
        "seguranca",
        "",
        "registado",
        "Dispositivo " +
          (dev.known ? dev.id.slice(0, 8) : "desconhecido") +
          " bloqueado " +
          seg +
          " s (" +
          (perf.tipo === "admin" ? "painel de administração" : "PIN") +
          ", reincidência " +
          (nivel + 1) +
          ")",
      );
    } catch (err) {
      /* o registo nunca impede a resposta */
    }
  } else {
    secPut_(cache, k.fail, n, perf.janela);
    r.attemptsLeft = limite - n;
  }
  if (gN >= perf.gLimite) secAlerta_(perf, gN);
  return r;
}
function secSucesso_(cache, perf, dev) {
  const k = secKeys_(perf, dev);
  cache.removeAll([k.fail, k.esc]);
}
// Email ao responsável (no máximo um por hora e por tipo) + registo em Avisos. Sem PINs nem passwords.
function secAlerta_(perf, gN) {
  const cache = cache_();
  const chave = "sec_al_" + perf.p;
  if (cache.get(chave)) return;
  const lock = LockService.getScriptLock();
  let got = false;
  try {
    got = lock.tryLock(1500);
  } catch (e) {
    got = false;
  }
  if (!got) return; // outra execução está a tratar; a próxima falha volta a tentar
  try {
    if (cache.get(chave)) return;
    cache.put(chave, "1", secTtl_(secCfg_().segAlertaIntervaloSeg));
    const admin = perf.tipo === "admin";
    const detalhe = admin
      ? "Tentativas suspeitas de entrada no painel: " +
        gN +
        " falhas de password em poucos minutos."
      : "Muitas tentativas de PIN falhadas na escola: " +
        gN +
        " em poucos minutos. Foi aplicado um atraso às tentativas de dispositivos novos; ninguém ficou bloqueado.";
    logNotification_("seguranca", "", "registado", detalhe);
    const to = String(
      getCfg_("emailBugs") ||
        getCfg_("emailPedidos") ||
        getCfg_("emailStockBaixo") ||
        getCfg_("emailDanificado") ||
        "",
    ).trim();
    if (!to) {
      logNotification_(
        "seguranca",
        "",
        "ignorado",
        "Alerta de segurança sem email configurado em Definições.",
      );
      return;
    }
    const assunto = admin
      ? "⚠️ Tentativas suspeitas de entrada no painel — Inventário CTE"
      : "⚠️ Muitas tentativas de PIN falhadas — Inventário CTE";
    const linhas = [
      detalhe,
      "Se foste tu a enganar-te, ignora este aviso. Caso contrário, alguém pode estar a tentar adivinhar " +
        (admin ? "a password de administração." : "PINs."),
      "Este aviso só é enviado uma vez por hora.",
    ];
    sendNotification_(
      "seguranca",
      to,
      assunto,
      linhas.join("\n\n") + "\n\n— Mensagem automática do Inventário CTE",
      mailHtml_(
        admin
          ? "Tentativas suspeitas no painel"
          : "Muitas tentativas de PIN falhadas",
        linhas,
      ),
    );
  } catch (err) {
    console.error(
      "alerta seguranca: " + (err && err.message ? err.message : err),
    );
  } finally {
    lock.releaseLock();
  }
}
// Dispositivos "confiáveis" (entraram com PIN certo nos últimos N dias). A cache só dura 6 h,
// por isso o registo de longa duração vai para as propriedades do script (dt_<id>).
function secConfiar_(dev) {
  if (!dev.known) return;
  const cache = cache_();
  const key = "sec_tr_" + dev.id;
  if (cache.get(key)) return;
  try {
    PropertiesService.getScriptProperties().setProperty(
      "dt_" + dev.id,
      String(Date.now()),
    );
  } catch (e) {
    return;
  }
  cache.put(key, "1", SEG_CACHE_MAX);
}
function secEConfiavel_(dev) {
  if (!dev.known) return false;
  const cache = cache_();
  const key = "sec_tr_" + dev.id;
  if (cache.get(key)) return true;
  try {
    const v = Number(
      PropertiesService.getScriptProperties().getProperty("dt_" + dev.id),
    );
    if (v && Date.now() - v < secCfg_().segConfiavelDias * 86400000) {
      cache.put(key, "1", SEG_CACHE_MAX);
      return true;
    }
  } catch (e) {
    /* sem propriedades: não é confiável */
  }
  return false;
}
// Uma vez por dia, apaga da lista os dispositivos que já não entram há mais de N dias.
function secPodarConfiaveis_() {
  const cache = cache_();
  if (cache.get("sec_prune")) return 0;
  cache.put("sec_prune", "1", 86400 > SEG_CACHE_MAX ? SEG_CACHE_MAX : 86400);
  const props = PropertiesService.getScriptProperties();
  const limite = Date.now() - secCfg_().segConfiavelDias * 86400000;
  const todas = props.getProperties();
  let n = 0;
  Object.keys(todas).forEach((k) => {
    if (k.indexOf("dt_") !== 0) return;
    const v = Number(todas[k]);
    if (!v || v < limite) {
      props.deleteProperty(k);
      n++;
    }
  });
  return n;
}

// Corre ESTA função no editor de Apps Script (botão Executar) para libertar TODOS os bloqueios
// e contadores de tentativas (PIN e administração), de qualquer dispositivo.
function limparBloqueios() {
  const cache = cache_();
  cache.put(SEG_RESET_KEY, String(Date.now()), SEG_CACHE_MAX);
  cache.removeAll([
    "adminlock",
    "adminfail",
    "pinlock_g",
    "pinfail_g", // chaves da versão antiga
    SEG_CFG_KEY,
    "sec_al_p",
    "sec_al_a",
    "sec_pgf",
    "sec_agf",
  ]);
  durRemoverPrefixo_("blk_"); // bloqueios ativos guardados na reserva durável
  _segCfgMemo_ = null;
  try {
    logNotification_(
      "seguranca",
      "",
      "registado",
      "Bloqueios limpos manualmente (limparBloqueios).",
    );
  } catch (e) {
    /* ignora */
  }
  return "Bloqueios e contadores de tentativas limpos.";
}

/* ===================== FOLHAS ===================== */

// Cache ao nível do módulo: evita reabrir a spreadsheet e reverificar
// todas as folhas em cada chamada a sheet_() dentro da mesma execução.
let _ss_ = null;
let _sheetsReady_ = false;
let _sheetCache_ = {};

function getSS_() {
  if (!_ss_) _ss_ = SpreadsheetApp.getActiveSpreadsheet();
  return _ss_;
}

// ---- Utilitários de performance (memo por execução) ----
let _cache_ = null;
function cache_() {
  return _cache_ || (_cache_ = CacheService.getScriptCache());
}
let _tz_ = null;
function tz_() {
  return _tz_ || (_tz_ = Session.getScriptTimeZone());
}
let _cfgMemo_ = null; // Config lida uma só vez por execução
let _pinSalt_ = null;

/* ===================== RESERVA DURÁVEL (cache + PropertiesService) =====================
 * A CacheService NÃO é armazenamento fiável: o Google pode limpá-la a qualquer momento.
 * O que é crítico (sessões, bloqueios ativos, anti-duplicação de pedidos e comunicados) é gravado
 * nos dois sítios: cache (rápida) e Propriedades do script (durável). Ao ler: cache primeiro;
 * se faltar, lê da reserva e repõe na cache com o tempo que falta.
 *
 * Só se mexe em propriedades com os prefixos ses_ (sessões), dup_ (anti-duplicação) e blk_ (bloqueios).
 * Nunca se tocam dt_*, nem qualquer outra propriedade da aplicação.
 * Cada registo é {c: chave, v: valor, e: expiração em ms}. Nada de PINs nem passwords em claro:
 * guarda-se exatamente o mesmo que antes ia só para a cache.
 * Se a reserva falhar (quota, erro), a app continua só com a cache e regista 1 aviso por hora (tipo "sistema").
 */
const DUR_MAX_ENTRADAS = 1200; // limite de registos vivos (≈ 250 bytes cada; o total do Google é ~500 KB)
const DUR_RENOVA_SEG = 300; // sessões renovadas: só se volta a escrever na reserva de 5 em 5 min
const DUR_NEG_SEG = 600; // "não existe na reserva" lembrado na cache, para não ler as Propriedades a cada pedido
const DUR_LIMPA_CADA = 40; // limpeza de expirados de 40 em 40 escritas (e no gatilho de 10 min)
let _durFalhou_ = false;

function durPrefixo_(chave) {
  const c = String(chave);
  if (/^(k|admin|prof|s|pp)_/.test(c)) return "ses_";
  if (/^(comunicado_e|req)_/.test(c)) return "dup_";
  if (/^sec_(pl|al)_/.test(c)) return "blk_";
  return "";
}
// O Google limita o tamanho do nome de uma propriedade: nomes compridos passam a prefixo + hash.
function durNome_(chave) {
  const pre = durPrefixo_(chave);
  if (!pre) return "";
  const n = pre + chave;
  return n.length > 48 ? pre + hash_(chave).slice(0, 40) : n;
}
function durProps_() {
  try {
    return PropertiesService.getScriptProperties();
  } catch (e) {
    return null;
  }
}
function durAlerta_(detalhe) {
  _durFalhou_ = true;
  try {
    const c = cache_();
    if (c.get("dur_alerta")) return;
    c.put("dur_alerta", "1", 3600);
  } catch (e) {
    /* sem cache: regista na mesma */
  }
  try {
    logNotification_(
      "sistema",
      "",
      "erro",
      "Reserva duradoura indisponível (a app continua só com a cache): " +
        String(detalhe || "").slice(0, 200),
    );
  } catch (e) {
    /* o registo nunca impede nada */
  }
}
// Apaga os registos expirados (e os que passem do limite, os que expiram primeiro). Devolve quantos apagou.
function durLimpar_() {
  const p = durProps_();
  if (!p) return 0;
  let todas;
  try {
    todas = p.getProperties();
  } catch (e) {
    return 0;
  }
  const agora = Date.now();
  const vivas = [];
  let n = 0;
  Object.keys(todas).forEach((k) => {
    if (!/^(ses|dup|blk)_/.test(k)) return; // nunca mexe em dt_ nem noutras propriedades
    let e = 0;
    try {
      e = Number(JSON.parse(todas[k]).e) || 0;
    } catch (x) {
      e = 0;
    }
    if (e <= agora) {
      try {
        p.deleteProperty(k);
        n++;
      } catch (x) {
        /* ignora */
      }
    } else vivas.push({ k: k, e: e });
  });
  if (vivas.length > DUR_MAX_ENTRADAS) {
    vivas.sort((a, b) => a.e - b.e);
    vivas.slice(0, vivas.length - DUR_MAX_ENTRADAS).forEach((x) => {
      try {
        p.deleteProperty(x.k);
        n++;
      } catch (e) {
        /* ignora */
      }
    });
  }
  return n;
}
function durEscrever_(chave, nome, s, ttl) {
  const p = durProps_();
  if (!p || _durFalhou_) return false;
  const reg = JSON.stringify({ c: chave, v: s, e: Date.now() + ttl * 1000 });
  const cache = cache_();
  try {
    p.setProperty(nome, reg);
  } catch (e) {
    try {
      durLimpar_(); // pode ter sido falta de espaço: limpa os expirados e tenta uma vez
      p.setProperty(nome, reg);
    } catch (e2) {
      durAlerta_(e2 && e2.message ? e2.message : e2);
      return false;
    }
  }
  try {
    cache.put("dw_" + chave, "1", DUR_RENOVA_SEG);
    const n = Number(cache.get("dur_n") || "0") + 1;
    if (n >= DUR_LIMPA_CADA) {
      cache.put("dur_n", "0", 21600);
      durLimpar_();
    } else cache.put("dur_n", String(n), 21600);
  } catch (e) {
    /* cache opcional */
  }
  return true;
}
// opc.renovar: sessões que se renovam a cada pedido. A cache renova sempre; a reserva só de 5 em 5 min.
function guardarDuravel_(chave, valor, ttlSeg, opc) {
  const ttl = Math.max(1, Math.floor(Number(ttlSeg) || 1));
  const s = String(valor);
  const cache = cache_();
  try {
    cache.put(chave, s, secTtl_(ttl));
    cache.remove("neg_" + chave);
  } catch (e) {
    /* cache opcional */
  }
  const nome = durNome_(chave);
  if (!nome) return false;
  if (opc && opc.renovar) {
    try {
      if (cache.get("dw_" + chave)) return true;
    } catch (e) {
      /* escreve na mesma */
    }
  }
  return durEscrever_(chave, nome, s, ttl);
}
// negativo: lembra na cache (60 s) que a reserva não tem a chave. pre: valores já lidos com cache.getAll().
function lerDuravel_(chave, negativo, pre) {
  const cache = cache_();
  let v = null;
  let neg = null;
  if (pre) {
    v = pre[chave];
    neg = pre["neg_" + chave];
  } else {
    try {
      v = cache.get(chave);
      if (negativo && (v === null || v === undefined))
        neg = cache.get("neg_" + chave);
    } catch (e) {
      v = null;
    }
  }
  if (v !== null && v !== undefined) return v;
  if (neg) return null;
  const nome = durNome_(chave);
  const p = nome ? durProps_() : null;
  if (!p) return null;
  const memNeg = () => {
    if (!negativo) return;
    try {
      cache.put("neg_" + chave, "1", DUR_NEG_SEG);
    } catch (e) {
      /* opcional */
    }
  };
  let raw = null;
  try {
    raw = p.getProperty(nome);
  } catch (e) {
    durAlerta_(e && e.message ? e.message : e);
    return null;
  }
  if (!raw) {
    memNeg();
    return null;
  }
  let o = null;
  try {
    o = JSON.parse(raw);
  } catch (e) {
    o = null;
  }
  const resta = o ? Math.floor((Number(o.e) - Date.now()) / 1000) : 0;
  if (!o || typeof o.v !== "string" || resta <= 0) {
    try {
      p.deleteProperty(nome); // expirado ou corrompido
    } catch (e) {
      /* ignora */
    }
    memNeg();
    return null;
  }
  try {
    cache.put(chave, o.v, secTtl_(resta)); // repõe na cache com o tempo que falta
  } catch (e) {
    /* opcional */
  }
  return o.v;
}
function removerDuravel_(chave) {
  try {
    const cache = cache_();
    cache.remove(chave);
    cache.remove("dw_" + chave);
    cache.remove("neg_" + chave);
  } catch (e) {
    /* opcional */
  }
  const nome = durNome_(chave);
  const p = nome ? durProps_() : null;
  if (!p) return;
  try {
    p.deleteProperty(nome);
  } catch (e) {
    durAlerta_(e && e.message ? e.message : e);
  }
}
// Apaga todos os registos de um prefixo (ex.: blk_ em limparBloqueios).
function durRemoverPrefixo_(prefixo) {
  const p = durProps_();
  if (!p) return 0;
  let n = 0;
  try {
    Object.keys(p.getProperties()).forEach((k) => {
      if (k.indexOf(prefixo) !== 0) return;
      p.deleteProperty(k);
      n++;
    });
  } catch (e) {
    /* ignora */
  }
  return n;
}

function ensureSheets_() {
  const ss = getSS_();
  // 'ativo': 'nao' esconde a valência de todos (só a administração a vê e edita). Vazio = ativa.
  migrateAddCols_(
    ensureSheet_(ss, SHEETS.CAB, [
      "id",
      "nome",
      "sala",
      "criadoEm",
      "salaId",
      "ativo",
    ]),
    ["salaId", "ativo"],
  );
  ensureSheet_(ss, SHEETS.SAL, ["id", "nome", "criadoEm"]);
  const itemSheet = ensureSheet_(ss, SHEETS.ITEM, [
    "id",
    "armarioId",
    "nome",
    "categoria",
    "unidade",
    "stockInicial",
    "criadoEm",
    "limiteMinimo",
    "alertaBaixoEnviado",
    "marcaModelo",
    "numSerie",
    "dataAquisicao",
    "fimGarantia",
    "valor",
    "fornecedor",
  ]);
  migrateItemSheetAddThresholdColumns_(itemSheet);
  migrateAddCols_(itemSheet, [
    "marcaModelo",
    "numSerie",
    "dataAquisicao",
    "fimGarantia",
    "valor",
    "fornecedor",
  ]);
  const userSheet = ensureSheet_(ss, SHEETS.USER, [
    "pinHash",
    "pin",
    "nome",
    "role",
    "criadoEm",
    "email",
    "ativo",
  ]);
  migrateUserSheetAddPinColumn_(userSheet);
  migrateUserSheetAddEmailColumn_(userSheet);
  const movSheet = ensureSheet_(ss, SHEETS.MOV, [
    "id",
    "timestamp",
    "armarioId",
    "armarioNome",
    "itemId",
    "itemNome",
    "categoria",
    "unidade",
    "pinHash",
    "nomeUser",
    "role",
    "tipo",
    "quantidade",
    "estado",
    "danoFuncional",
    "danoComo",
    "danoOcorrencia",
    "prazo",
    "danoMarcadoEm",
    "devolucaoOrigem",
    "pedidoId",
    "nota",
  ]);
  migrateMovSheetAddEstadoColumn_(movSheet);
  migrateAddCols_(movSheet, ["nota"]);
  const marqSheet = ensureSheet_(
    ss,
    SHEETS.MARQ,
    movSheet
      .getRange(1, 1, 1, Math.max(movSheet.getLastColumn(), 1))
      .getValues()[0],
  );
  migrateAddCols_(marqSheet, ["nota"]);
  ensureSheet_(ss, SHEETS.SBASE, [
    "itemId",
    "saldoBase",
    "reposBase",
    "atualizadoEm",
  ]);
  const cfgSheet = ensureSheet_(ss, SHEETS.CFG, ["chave", "valor"]);
  ensureSheet_(ss, SHEETS.LOG, [
    "timestamp",
    "tipo",
    "destinatario",
    "resultado",
    "detalhe",
  ]);
  migrateAddCols_(
    ensureSheet_(ss, SHEETS.DMG, [
      "movId",
      "estado",
      "nota",
      "atualizadoEm",
      "anexoUrl",
    ]),
    ["anexoUrl"],
  );
  ensureSheet_(ss, SHEETS.REQ, [
    "id",
    "criadoEm",
    "armarioId",
    "armarioNome",
    "itemId",
    "itemNome",
    "unidade",
    "quantidade",
    "pinHash",
    "nomeUser",
    "role",
    "dias",
    "motivo",
    "estado",
    "decididoEm",
    "nota",
    "prazo",
    "movId",
  ]);
  const fbSheet = ensureSheet_(ss, SHEETS.FB, [
    "id",
    "criadoEm",
    "pinHash",
    "nomeUser",
    "tipo",
    "armarioId",
    "armarioNome",
    "itemNome",
    "mensagem",
    "estado",
    "atualizadoEm",
    "origem",
    "contexto",
    "severidade",
    "contacto",
  ]);
  // Colunas acrescentadas para o reporte de bugs (as linhas antigas ficam com estas células vazias).
  migrateAddCols_(fbSheet, ["origem", "contexto", "severidade", "contacto"]);
  ensureSheet_(ss, SHEETS.FAV, ["pinHash", "itemId", "criadoEm"]);
  ensureSheet_(ss, SHEETS.KIT, [
    "id",
    "pinHash",
    "nome",
    "turma",
    "itensJson",
    "criadoEm",
    "atualizadoEm",
  ]);
  migrateAddCols_(
    ensureSheet_(ss, SHEETS.MOB, [
      "id",
      "sala",
      "nome",
      "quantidade",
      "estado",
      "notas",
      "criadoEm",
      "atualizadoEm",
      "salaId",
    ]),
    ["salaId"],
  );
  ensureSheet_(ss, SHEETS.RES, [
    "id",
    "criadoEm",
    "armarioId",
    "armarioNome",
    "itemId",
    "itemNome",
    "unidade",
    "quantidade",
    "pinHash",
    "nomeUser",
    "inicio",
    "fim",
    "motivo",
    "estado",
    "atualizadoEm",
  ]);

  // --- Módulo de computadores (Fase 1): só estrutura. Nenhuma folha existente é tocada. ---
  ensureSheet_(ss, SHEETS.PC, [
    "id",
    "nome",
    "salaId",
    "sala",
    "estado",
    "criadoEm",
    "atualizadoEm",
  ]);
  migrateAddCols_(
    ensureSheet_(ss, SHEETS.SESSAO, [
      "id",
      "inicio",
      "fimPrevisto",
      "fim",
      "estado",
      "motivoFim",
      "alunoPinHash",
      "alunoNome",
      "alunoRole",
      "computadorId",
      "computadorNome",
      "salaId",
      "salaNome",
      "origem",
      "aberturaId",
      "iniciadoPor",
    ]),
    ["iniciadoPor"],
  );
  ensureSheet_(ss, SHEETS.ABERTURA, [
    "id",
    "salaId",
    "salaNome",
    "inicio",
    "fimPrevisto",
    "fimEfetivo",
    "estado",
    "motivo",
    "abertoPorPinHash",
    "abertoPorNome",
    "abertoPorRole",
    "fechadoPorPinHash",
    "fechadoPorNome",
    "fechadoPorRole",
  ]);
  const horarioSheet = ensureSheet_(ss, SHEETS.HORARIO, [
    "salaId",
    "diaSemana",
    "inicio",
    "fim",
    "tipo",
    "etiqueta",
    "id",
  ]);
  migrateAddCols_(horarioSheet, ["id"]); // coluna nova, no fim: não mexe nas existentes
  horarioPreencherIdsFolha_(horarioSheet); // dá um id às linhas que já existiam
  ensureSheet_(ss, SHEETS.CAL, [
    "id",
    "data",
    "salaId",
    "motivo",
    "tipo",
    "criadoEm",
  ]);
  ensureSheet_(ss, SHEETS.RSALDO, [
    "itemId",
    "saldoMov",
    "reposicoes",
    "atualizadoEm",
  ]);
  ensureSheet_(ss, SHEETS.RPOSSE, [
    "itemId",
    "pinHash",
    "quantidade",
    "pecas",
    "atualizadoEm",
  ]);
  ensureSheet_(ss, SHEETS.RDANO, RES_DANO_COLS);
  ensureSheet_(ss, SHEETS.COM, [
    "id",
    "criadoEm",
    "agendadoPara",
    "enviadoEm",
    "assunto",
    "intro",
    "corpo",
    "filtroJson",
    "gruposLabel",
    "destinatarios",
    "enviados",
    "falhados",
    "estado",
    "erro",
  ]);
  // Sementes idempotentes: só escrevem se faltar (nunca reescrevem dados existentes).
  pcSeedConfig_(cfgSheet);
  pcSeedSalas_(ss);
  pcSeedHorario_(ss, horarioSheet);
  _cfgMemo_ = null;
  pcCtxInvalidar_();
}

// Migração genérica: acrescenta (no fim) as colunas que faltarem.
function migrateAddCols_(sh, cols) {
  cols.forEach(function (col) {
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    if (headers.indexOf(col) === -1) sh.getRange(1, lastCol + 1).setValue(col);
  });
}

// Migração: folhas de Itens criadas antes desta versão não tinham as
// colunas de limite mínimo de stock nem o marcador de alerta já enviado.
function migrateItemSheetAddThresholdColumns_(sh) {
  let lastCol = Math.max(sh.getLastColumn(), 1);
  let headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  if (headers.indexOf("limiteMinimo") === -1) {
    sh.getRange(1, lastCol + 1).setValue("limiteMinimo");
    lastCol++;
  }
  headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  if (headers.indexOf("alertaBaixoEnviado") === -1) {
    sh.getRange(1, lastCol + 1).setValue("alertaBaixoEnviado");
  }
}

// Migração: acrescenta (no fim, por esta ordem) as colunas que faltarem em Movimentos:
// "estado" (equipamento danificado) e as três respostas do questionário de dano.
function migrateMovSheetAddEstadoColumn_(sh) {
  [
    "estado",
    "danoFuncional",
    "danoComo",
    "danoOcorrencia",
    "prazo",
    "danoMarcadoEm",
    "devolucaoOrigem",
    "pedidoId",
  ].forEach(function (col) {
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    if (headers.indexOf(col) === -1) sh.getRange(1, lastCol + 1).setValue(col);
  });
}

// Migração: folhas criadas antes desta versão só tinham a coluna pinHash.
// Isto acrescenta a coluna "pin" (texto simples) sem apagar nada.
function migrateUserSheetAddPinColumn_(sh) {
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  if (headers.indexOf("pin") === -1) {
    sh.insertColumnAfter(1);
    sh.getRange(1, 2).setValue("pin");
  }
}

// Migração: acrescenta (no fim) as colunas "email" (envio do PIN) e "ativo" (desativar utilizador).
function migrateUserSheetAddEmailColumn_(sh) {
  ["email", "ativo"].forEach(function (col) {
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    if (headers.indexOf(col) === -1) sh.getRange(1, lastCol + 1).setValue(col);
  });
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
  }
  return sh;
}

// Versão da estrutura das folhas. SUBIR este valor sempre que o Code.gs ganhar folhas,
// colunas ou sementes novas: é isso que obriga a refazer a verificação completa.
const SCHEMA_VERSION = "2026-12-19-c";
// Versão do PRÓPRIO CÓDIGO (independente da estrutura das folhas). Sobe sempre que o
// comportamento do servidor mudar. Vai na resposta da pré-visualização dos e-mails:
// se não coincidir com a versão que a página espera, o painel avisa que o Apps Script
// (ou a página) está numa versão antiga — evita depurar alterações que nunca chegaram
// ao servidor publicado.
const CODE_REV = "2026-12-20-a";
const SCHEMA_CACHE_KEY = "schema_v";
const SCHEMA_CACHE_SEC = 6 * 60 * 60; // máximo permitido pelo CacheService

function schemaPronto_() {
  try {
    return (
      CacheService.getScriptCache().get(SCHEMA_CACHE_KEY) === SCHEMA_VERSION
    );
  } catch (e) {
    return false;
  }
}

// ensureSheets_() faz dezenas de chamadas ao Sheets (17 folhas, migrações, sementes).
// Antes corria em CADA pedido; agora corre uma vez por versão do código (e de novo a cada 6 h,
// normalmente no gatilho de fundo). Se uma folha desaparecer, volta a correr na hora.
function sheet_(name) {
  if (!_sheetsReady_) {
    if (!schemaPronto_()) {
      ensureSheets_();
      try {
        CacheService.getScriptCache().put(
          SCHEMA_CACHE_KEY,
          SCHEMA_VERSION,
          SCHEMA_CACHE_SEC,
        );
      } catch (e) {
        /* sem cache: corre sempre */
      }
    }
    _sheetsReady_ = true;
  }
  if (!_sheetCache_[name]) {
    let sh = getSS_().getSheetByName(name);
    if (!sh) {
      ensureSheets_();
      sh = getSS_().getSheetByName(name);
    }
    _sheetCache_[name] = sh;
  }
  return _sheetCache_[name];
}

/* ===================== HELPERS ===================== */

function rowsToObjects_(sheet) {
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0];
  const out = [];
  for (let i = 1; i < values.length; i++) {
    if (values[i].join("") === "") continue;
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = values[i][idx];
    });
    obj._row = i + 1; // 1-based, para update/delete
    out.push(obj);
  }
  return out;
}

function hash_(text) {
  const raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    text,
    Utilities.Charset.UTF_8,
  );
  return raw
    .map((b) => (b < 0 ? b + 256 : b).toString(16).padStart(2, "0"))
    .join("");
}
// Os "sais" ficam guardados na própria folha (Config), gerados uma única vez.
// Isto é o que garante que voltar a colar um Code.gs atualizado no editor
// NUNCA invalida PINs ou a password já criados — o código deixou de ser
// a fonte do sal, é só a folha.
function getPinSalt_() {
  if (_pinSalt_) return _pinSalt_;
  let s = null;
  try {
    s = cache_().get("pinsalt_v1");
  } catch (e) {
    s = null;
  }
  if (!s) {
    s = getCfg_("pinSalt");
    if (!s) {
      s = Utilities.getUuid() + "-" + Utilities.getUuid();
      setCfg_("pinSalt", s);
    }
    try {
      cache_().put("pinsalt_v1", String(s), 21600);
    } catch (e) {
      /* cache opcional */
    }
  }
  _pinSalt_ = String(s);
  return _pinSalt_;
}
function getPwSalt_() {
  let s = getCfg_("pwSalt");
  if (!s) {
    s = Utilities.getUuid() + "-" + Utilities.getUuid();
    setCfg_("pwSalt", s);
  }
  return s;
}
function hashPinWithSalt_(salt, pin) {
  return hash_(salt + ":" + String(pin).trim());
}
function hashPin_(pin) {
  return hashPinWithSalt_(getPinSalt_(), pin);
}
function hashPw_(pw) {
  return hash_(getPwSalt_() + ":" + String(pw).trim());
}
function newId_() {
  return Utilities.getUuid();
}
function nowIso_() {
  return new Date().toISOString();
}
// Unidades de medida: g (gramas), ml (mililitros), un (unidades)
function unitLabelServer_(u) {
  return u === "ml" ? "ml" : u === "g" ? "g" : "un";
}
function funcionalLabelServer_(f) {
  return f === "sim"
    ? "Sim, continua funcional"
    : f === "parcial"
      ? "Com problemas (funciona só em parte)"
      : f === "nao"
        ? "Não, deixou de funcionar"
        : "—";
}
// Evita que texto escrito por utilizadores seja tratado como fórmula pelo Google Sheets.
function safeText_(t, max) {
  t = String(t == null ? "" : t)
    .trim()
    .slice(0, max || 500);
  return /^[=+\-@]/.test(t) ? " " + t : t;
}
// Aceita apenas links http(s) seguros (ex.: Google Drive, foto externa) ou vazio.
function safeLinkUrl_(u) {
  const s = String(u == null ? "" : u).trim().slice(0, 500);
  if (!s) return "";
  if (!/^https?:\/\/\S+$/i.test(s)) return "";
  return s;
}
function isValidEmail_(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || "").trim());
}
// O Sheets pode guardar "0583" como número 583; repõe os zeros à esquerda.
function pinText_(v) {
  if (v === "" || v === null || v === undefined) return "";
  const s = String(v).trim();
  return s ? s.padStart(PIN_LENGTH, "0") : "";
}

// Arredonda quantidades a 6 casas decimais (evita 0,30000000000000004 e afins).
function arredSaldo_(n) {
  return Math.round((Number(n) || 0) * 1e6) / 1e6;
}

function computeNet_(itemId, movs) {
  // devolução e reposição somam; consumo e levantamento subtraem
  let s = 0;
  movs.forEach((m) => {
    if (m.itemId !== itemId) return;
    const q = Number(m.quantidade) || 0;
    if (m.tipo === "devolucao" || m.tipo === "reposicao") s += q;
    else s -= q;
  });
  return s;
}

/* ===================== WEB APP ===================== */

// A interface vive no site estático (GitHub Pages); este endereço (/exec) é só a API (doPost).
// Quem abrir o /exec num browser vê apenas esta mensagem, sem tocar em dados nem em folhas.
function doGet(e) {
  let site = "";
  try {
    site = String(getCfg_("appUrlBase") || "").trim();
  } catch (err) {
    site = "";
  }
  const temLink = /^https:\/\//.test(site) && !/\/exec\/?$/.test(site);
  const corpo =
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;line-height:1.5;color:#1D2433">' +
    '<h2 style="margin:0 0 10px">Inventário CTE</h2>' +
    "<p>Este endereço é só o servidor da aplicação e não tem página própria.</p>" +
    (temLink
      ? '<p>Abre a aplicação aqui: <a href="' +
        escapeHtml_(site).replace(/"/g, "&quot;") +
        '">' +
        escapeHtml_(site) +
        "</a></p>"
      : "<p>Usa o link do site (o dos QR Codes) para abrir a aplicação.</p>") +
    "</div>";
  return HtmlService.createHtmlOutput(corpo)
    .setTitle("Inventário CTE")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

// URL base usada nos links e nos QR Codes.
// Por omissão é o URL da implementação que está a servir o pedido. Isso tem uma armadilha:
// se o painel for aberto pelo link de TESTE (/dev), todos os QR passam a apontar para /dev,
// que só abre na conta do proprietário. Por isso a Config pode fixar o endereço publicado.
function getAppUrl_() {
  const base = String(getCfg_("appUrlBase") || "").trim();
  if (!base) return ScriptApp.getService().getUrl();
  // Endereço do Apps Script (/exec): fica exatamente como está.
  if (/\/exec\/?$/.test(base)) return base.replace(/\/+$/, "");
  // Endereço de um site: TEM de terminar em "/". Sem ela, "?cab=…" cola-se ao
  // caminho (…/inventario-cte?cab=…) e o GitHub redireciona perdendo o parâmetro,
  // o que abriria o seletor de valências em vez da valência certa.
  return /\/$/.test(base) ? base : base + "/";
}

// Um URL terminado em /dev é o ambiente de teste: não abre em telemóveis sem sessão.
function isUrlDeTeste_(url) {
  return /\/dev(\?|$)/.test(String(url || ""));
}

/* ===================== PONTE HTTP (migração, fase 1) =====================
 *
 * Permite que uma página alojada fora do script.google.com (ex.: GitHub Pages) use a
 * aplicação. O HtmlService continua a funcionar exatamente como antes — as duas vias
 * coexistem até a migração terminar.
 *
 * Protocolo:  POST /exec   corpo JSON  { "metodo": "api_x", "args": [ ... ] }
 * Resposta:   { ok: true, dados: <o que a api_x devolveu> }
 *             { ok: false, error: 'metodo_desconhecido' | 'erro_interno' }
 *
 * Regras do cliente: Content-Type text/plain (evita o preflight de CORS) e
 * credentials:'omit' (sem cookies Google). Nunca usar cabeçalhos personalizados.
 *
 */

const API_TOKEN_TTL = 45 * 60; // sessão do quiosque: 45 minutos

// Superfície pública da API. Tudo o que não estiver aqui não pode ser chamado de fora.
// (Ao criar uma api_ nova, acrescentar nesta lista.)
const API_EXPOSTOS = {
  // --- quiosque (só com token de sessão; o PIN nunca sai do servidor como hash) ---
  api_aquecer,
  api_getCabinets,
  api_getCabinetInfo,
  api_kioskLogin,
  api_kioskLogout,
  api_kioskData,
  api_kioskDevolucaoDados,
  api_kioskConsumo,
  api_kioskLevantamento,
  api_kioskDevolucao,
  api_kioskPedido,
  api_kioskDanoDepois,
  api_kioskReportMissing,
  // --- área do professor ---
  api_profLogin,
  api_profLogout,
  api_profData,
  api_profRequisitar,
  api_profConsumo,
  api_profDevolver,
  api_profDevolverVarios,
  api_profProlongar,
  api_profTransferir,
  api_profSaveKit,
  api_profDeleteKit,
  api_profRequisitarKit,
  api_profDevolverKit,
  api_profToggleFavorito,
  api_profReservar,
  api_profCancelarReserva,
  api_profHistory,
  api_profSendFeedback,
  api_reportBug,
  // --- administração ---
  api_adminNeedsSetup,
  api_adminSetup,
  api_adminLogin,
  api_adminLogout,
  api_adminDashboard,
  api_adminCreateCabinet,
  api_adminDeleteCabinet,
  api_adminSetCabinetAtivo,
  api_adminCreateItem,
  api_adminDeleteItem,
  api_adminDeleteItems,
  api_adminCreateItems,
  api_adminUpdateItem,
  api_adminUpdateItemThreshold,
  api_adminRestock,
  api_adminCreateSala,
  api_adminRenameSala,
  api_adminDeleteSala,
  api_adminMobCreate,
  api_adminMobUpdate,
  api_adminMobDelete,
  api_adminGetOutstanding,
  api_adminReturnAllOutstanding,
  api_adminGetNotifySettings,
  api_adminSetNotifySettings,
  api_adminSendTestEmail,
  api_adminGetNotifyLog,
  api_adminGetEmailModelos,
  api_adminSaveEmailModelo,
  api_adminDeleteEmailModelo,
  api_adminSelectEmailModelo,
  api_adminPreviewEmailModelo,
  api_adminSaveEmailAssinatura,
  api_adminComunicadoInfo,
  api_adminComunicadoContagem,
  api_adminPreviewComunicado,
  api_adminSendComunicado,
  api_adminComunicadoHistorico,
  api_adminScheduleComunicado,
  api_adminCancelComunicadoAgendado,
  api_adminCreateUser,
  api_adminSendPin,
  api_adminNovoPin,
  api_adminDeleteUser,
  api_adminImportUsers,
  api_adminSetUserActive,
  api_adminSetUserRole,
  api_adminPinsAudit,
  api_adminPinsCorrigir,
  api_adminExportCsv,
  api_adminExportPdf,
  api_adminDeleteMovement,
  api_adminUpdateMovementQty,
  api_adminMovimentos,
  api_adminGraficos,
  api_adminResumos,
  api_adminArquivo,
  api_adminChangePassword,
  api_adminCabinetUrl,
  api_adminSetDamageStatus,
  api_adminDecideRequest,
  api_adminSetFeedbackState,
  api_adminCancelarReserva,
  api_adminGetAutomation,
  api_adminSetAutomation,
  api_adminSendDigestNow,
  api_adminBackupNow,
  api_adminEnsureTriggers,
  api_adminCreateComputadores,
  api_adminSetComputadorEstado,
  api_adminSetComputadoresEstado,
  api_adminDeleteComputador,
  api_adminFecharSala,
  // --- sessões de utilização (Fase 4) ---
  api_pcInfo,
  api_pcAbrirSessao,
  api_pcFecharSessao,
  api_pcProfLogin,
  api_pcProfAlunos,
  api_pcProfAbrirSessao,
  api_pcProfLogout,
  // --- abertura de sala (Fase 6) ---
  api_salaInfo,
  api_salaLogin,
  api_salaAbrir,
  api_salaFechar,
  // --- histórico (Fase 8) ---
  api_adminPcHistorico,
  // --- horários editáveis e dias sem aulas ---
  api_adminHorariosLer,
  api_adminHorarioGuardar,
  api_adminHorarioApagar,
  api_adminHorarioCopiar,
  api_adminHorarioImportar,
  api_adminHorarioRepor,
  api_adminCalendarioLer,
  api_adminCalendarioGuardar,
  api_adminCalendarioApagar,
};

// Corre um método exposto e devolve sempre { ok, dados } ou { ok:false, error }.
function httpExecutar_(metodo, args) {
  const nome = String(metodo || "");
  if (nome === "ping") return { ok: true, dados: pocPing_() };
  if (!Object.prototype.hasOwnProperty.call(API_EXPOSTOS, nome)) {
    return { ok: false, error: "metodo_desconhecido" };
  }
  try {
    const dados = API_EXPOSTOS[nome].apply(
      null,
      Array.isArray(args) ? args : [],
    );
    return { ok: true, dados: dados === undefined ? null : dados };
  } catch (err) {
    console.error("API " + nome + ": " + (err && err.stack ? err.stack : err));
    return { ok: false, error: "erro_interno" };
  }
}

function httpLerCorpo_(e) {
  const raw = (e && e.postData && e.postData.contents) || "";
  if (!raw) return {};
  try {
    return JSON.parse(raw) || {};
  } catch (err) {
    return {};
  }
}

function doPost(e) {
  const pedido = httpLerCorpo_(e);
  const r = httpExecutar_(pedido.metodo, pedido.args);
  return httpResposta_(r);
}

function pocPing_() {
  return {
    ok: true,
    poc: "ping-1",
    hora: nowIso_(),
    tz: Session.getScriptTimeZone(),
  };
}

// Devolve sempre JSON (já não existe a via GET/JSONP: os dados nunca viajam no endereço).
function httpResposta_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/* ---- sessão do quiosque: token em vez de pinHash ---- */

function kioskCriarSessao_(pinHash, nome, role, cabinetId) {
  const token = newId_();
  const dados = {
    pinHash: pinHash,
    nome: nome,
    role: role,
    cab: String(cabinetId || ""),
    at: nowIso_(),
  };
  guardarDuravel_("k_" + token, JSON.stringify(dados), API_TOKEN_TTL);
  return token;
}

// Devolve a sessão válida (e renova o tempo) ou null.
function kioskSessao_(token) {
  if (!tokenValido_(token)) return null;
  const chave = "k_" + String(token);
  const raw = lerDuravel_(chave);
  if (!raw) return null;
  let s = null;
  try {
    s = JSON.parse(raw);
  } catch (err) {
    return null;
  }
  if (!s || !s.pinHash) return null;
  const u = userPorHash_(s.pinHash);
  if (!u || !isUserActive_(u)) {
    removerDuravel_(chave);
    return null;
  }
  s.nome = u.nome;
  s.role = u.role;
  guardarDuravel_(chave, JSON.stringify(s), API_TOKEN_TTL, {
    renovar: true,
  });
  return s;
}
// Os tokens são UUIDs; qualquer outra coisa é recusada sem tocar na cache nem nas propriedades.
function tokenValido_(t) {
  return typeof t === "string" && t.length >= 8 && t.length <= 64;
}

function api_kioskLogin(pin, cabinetId, deviceId, returnOnly) {
  const r = api_validatePin(pin, cabinetId, deviceId);
  if (!r.ok) return r;
  const out = {
    ok: true,
    token: kioskCriarSessao_(r.pinHash, r.nome, r.role, cabinetId),
    nome: r.nome,
    role: r.role,
  };
  // Os dados vão na mesma resposta: poupa uma viagem ao servidor.
  try {
    out.data = api_getKioskData(cabinetId, r.pinHash, returnOnly === true);
  } catch (e) {
    /* o cliente pede os dados à parte */
  }
  return out;
}

function api_kioskLogout(token) {
  if (tokenValido_(token)) removerDuravel_("k_" + String(token));
  return { ok: true };
}

function api_kioskData(token) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_getKioskData(s.cab, s.pinHash, false);
}

// Devoluções de material de uma valência desativada: só o material em posse, sem stock nem pedidos.
function api_kioskDevolucaoDados(token) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_getKioskData(s.cab, s.pinHash, true);
}

function api_kioskConsumo(token, itemId, quantidade, pedidoId) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_registerConsumo(s.cab, itemId, s.pinHash, quantidade, pedidoId);
}

function api_kioskLevantamento(
  token,
  itemId,
  quantidade,
  prazo,
  dias,
  pedidoId,
) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_registerLevantamento(
    s.cab,
    itemId,
    s.pinHash,
    quantidade,
    prazo,
    dias,
    pedidoId,
  );
}

function api_kioskDevolucao(
  token,
  itemId,
  quantidade,
  danificado,
  detalhes,
  pedidoId,
) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_registerDevolucao(
    s.cab,
    itemId,
    s.pinHash,
    quantidade,
    danificado,
    detalhes,
    pedidoId,
  );
}

function api_kioskPedido(token, itemId, quantidade, dias, motivo, pedidoId) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_createLoanRequest(
    s.cab,
    itemId,
    s.pinHash,
    quantidade,
    dias,
    motivo,
    pedidoId,
  );
}

function api_kioskDanoDepois(token, movId, detalhes) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  return api_reportDamageLater(s.cab, movId, s.pinHash, detalhes);
}

// Relato rápido no quiosque quando um aluno/professor não encontra fisicamente um item na valência.
function api_kioskReportMissing(token, itemId, observacao, pedidoId) {
  const s = kioskSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  const cab = cabPorId_(s.cab);
  if (!cab || !cabAtiva_(cab))
    return { ok: false, error: "armario_indisponivel" };
  const item = itemPorId_(itemId);
  if (!item || item.armarioId !== cab.id)
    return { ok: false, error: "item_fora_da_valencia" };

  const obs = safeText_(observacao, 300).trim();
  const cache = CacheService.getScriptCache();
  const pid = /^[0-9a-f-]{20,40}$/i.test(String(pedidoId || ""))
    ? String(pedidoId)
    : "";
  if (pid) {
    const pidKey = "miss_pid_" + hash_(pid).slice(0, 24);
    if (cache.get(pidKey)) return { ok: true, duplicado: true };
    cache.put(pidKey, "1", 180);
  }

  const dupKey = "miss_ui_" + hash_(s.pinHash + "|" + item.id).slice(0, 24);
  if (cache.get(dupKey)) return { ok: false, error: "ja_relatado" };
  cache.put(dupKey, "1", 180);

  const id = newId_();
  const msg =
    "Relatado no quiosque: item não encontrado na valência." +
    (obs ? " Nota: " + obs : "");
  const origem = "Quiosque (" + cab.nome + ")";

  try {
    sheet_(SHEETS.FB).appendRow([
      id,
      nowIso_(),
      s.pinHash,
      s.nome,
      "em_falta",
      cab.id,
      cab.nome,
      item.nome,
      msg,
      "novo",
      "",
      origem,
      "",
      "alta",
      "",
    ]);
    SpreadsheetApp.flush();
  } catch (e) {
    cache.remove(dupKey);
    throw e;
  }

  const to = String(
    getCfg_("emailStockBaixo") ||
      getCfg_("emailPedidos") ||
      getCfg_("emailDanificado") ||
      "",
  ).trim();
  if (!to) {
    logNotification_(
      "em_falta",
      "",
      "ignorado",
      "Email não configurado (item não encontrado: " + item.nome + ")",
    );
  } else {
    const linhas = [
      s.nome +
        " (" +
        (isProfRole_(s.role) ? "professor" : "aluno") +
        ") relatou no quiosque que não encontrou o item na valência.",
      "Valência: " + cab.nome + (cab.sala ? " (" + cab.sala + ")" : ""),
      "Item: " + item.nome,
    ];
    if (obs) linhas.push("Observação: " + obs);
    sendNotification_(
      "em_falta",
      to,
      "🔍 Item não encontrado — " + item.nome + " (" + cab.nome + ")",
      linhas.join("\n") +
        "\n\nAbre o painel de administração → Feedback.\n\n— Notificação automática do Inventário CTE",
      mailHtml_(
        "Item não encontrado na valência",
        linhas.concat(["Abre o painel de administração → Feedback."]),
      ),
    );
  }
  return { ok: true, id: id };
}

/* ===================== API PÚBLICA (QUIOSQUE) ===================== */

// Visibilidade da valência. Desativada ('nao') fica invisível para alunos, professores e
// quiosques; o painel de administração continua a vê-la e a poder alterá-la.
// Células vazias (linhas antigas) contam como ativas.
function cabAtiva_(cab) {
  if (!cab) return false;
  const v = String(cab.ativo == null ? "" : cab.ativo)
    .trim()
    .toLowerCase();
  return !(
    v === "nao" ||
    v === "não" ||
    v === "false" ||
    v === "0" ||
    v === "inativa" ||
    v === "inativo"
  );
}

// Aquecimento: o quiosque chama-a em segundo plano para o servidor já ter tudo pronto quando alguém escrever o PIN.
function api_aquecer() {
  try {
    cabsLista_();
    itemsLista_();
    getPinSalt_();
    pcCtx_();
  } catch (e) {
    /* só aquece */
  }
  return { ok: true };
}

function api_getCabinets() {
  return cabsLista_()
    .filter(cabAtiva_)
    .map((c) => ({ id: c.id, nome: c.nome, sala: c.sala }));
}

function api_getCabinetInfo(cabinetId) {
  const cab = cabPorId_(cabinetId);
  return cabAtiva_(cab) ? { id: cab.id, nome: cab.nome, sala: cab.sala } : null;
}

// O bloqueio é por DISPOSITIVO (deviceId, enviado pelo cliente como último argumento, opcional).
// "cabinetId" já não conta para os limites: vinha do cliente e era contornável.
function api_validatePin(pin, cabinetId, deviceId) {
  const cache = cache_();
  const perf = secPerfil_("pin");
  const dev = secDevice_(deviceId);
  const st = secEstado_(cache, perf, dev);
  if (st.lockSeg > 0)
    return { ok: false, locked: true, lockSeconds: st.lockSeg };

  // Limite global ativo: ninguém é bloqueado, mas dispositivos não confiáveis esperam um pouco.
  let atraso = false;
  if (st.gFalhas >= perf.gLimite && !secEConfiavel_(dev)) {
    atraso = true;
    Utilities.sleep(secCfg_().segGlobalAtrasoSeg * 1000);
  }

  const h = hashPin_(pin);
  const user = userPorHash_(h);

  if (!user) {
    const r = secRegistarFalha_(cache, perf, dev, st);
    const out = r.locked
      ? { ok: false, locked: true, lockSeconds: r.lockSeconds }
      : { ok: false, attemptsLeft: r.attemptsLeft };
    if (atraso) out.atrasoGlobal = true;
    return out;
  }

  if (!isUserActive_(user)) return { ok: false, inativo: true }; // PIN certo, mas utilizador desativado
  secSucesso_(cache, perf, dev);
  secConfiar_(dev);
  return { ok: true, nome: user.nome, role: user.role, pinHash: h };
}

// permitirInativa: modo "só devoluções" de uma valência desativada. Nesse modo não se
// mostram itens, stock, prazos nem pedidos — apenas o material que a pessoa tem em mãos.
function api_getKioskData(cabinetId, pinHash, permitirInativa) {
  const cab = cabPorId_(cabinetId);
  if (!cab) return { ok: false, error: "armario_nao_encontrado" };
  const ativa = cabAtiva_(cab);
  if (!ativa && !permitirInativa)
    return { ok: false, error: "armario_indisponivel" }; // valência desativada
  const user = userPorHash_(pinHash);
  if (!user || !isUserActive_(user))
    return { ok: false, error: "pin_invalido" };

  const allItems = itemsLista_().filter(
    (i) => i.armarioId === cabinetId,
  );
  const netMap = netMapa_();
  const unav = indisponMapa_();
  const items = ativa
    ? allItems.map((it) => {
        const initial = Number(it.stockInicial) || 0;
        const un = unav[it.id] || 0;
        return {
          id: it.id,
          nome: it.nome,
          categoria: it.categoria,
          unidade: it.unidade,
          saldo: Math.max(0, initial + (netMap[it.id] || 0) - un),
          indisponivel: un,
        };
      })
    : [];

  const now = new Date();
  const pieces = posseMapa_();
  const holdings = allItems
    .map((it) => {
      const parts = pieces[it.id + "|" + pinHash] || [];
      const qty = parts.reduce((t, p) => t + p.q, 0);
      const dl = pieceDeadline_(parts, now);
      return {
        id: it.id,
        nome: it.nome,
        unidade: it.unidade,
        qty: qty,
        prazo: dl.prazo,
        atraso: dl.atraso,
      };
    })
    .filter((h) => h.qty > 0);

  const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
  const pedidos = ativa
    ? rowsToObjects_(sheet_(SHEETS.REQ))
        .filter(
          (r) =>
            r.pinHash === pinHash &&
            (r.estado === "pendente" ||
              (r.decididoEm && String(r.decididoEm) >= weekAgo)),
        )
        .map((r) => ({
          id: r.id,
          itemNome: r.itemNome,
          armarioNome: r.armarioNome,
          quantidade: Number(r.quantidade) || 0,
          unidade: r.unidade,
          dias: Number(r.dias) || 0,
          estado: r.estado,
          nota: r.nota || "",
          prazo: r.prazo || "",
        }))
    : [];
  const sl = ativa
    ? schoolSlots_(now)
    : { slots: [], dayLabel: "", def: "", max: "" };
  // devoluções de hoje desta pessoa nesta valência (manuais, automáticas ou pelo administrador): permitem assinalar danos mais tarde
  const hoje = localParts_(now).day;
  const devolvidosHoje = movsDesde_(now.getTime() - 36 * 3600000)
    .filter(
      (m) =>
        m.tipo === "devolucao" &&
        m.pinHash === pinHash &&
        m.armarioId === cabinetId &&
        localParts_(new Date(m.timestamp)).day === hoje,
    )
    .map((m) => ({
      id: m.id,
      itemNome: m.itemNome,
      unidade: m.unidade,
      quantidade: Number(m.quantidade) || 0,
      timestamp: m.timestamp,
      estado: m.estado || "ok",
      origem:
        m.estado === "reposto_admin"
          ? "admin"
          : m.estado === "danificado" && m.devolucaoOrigem === "admin"
            ? "admin"
            : "manual",
      danoFuncional: m.danoFuncional || "",
      marcadoEm: m.danoMarcadoEm || "",
    }))
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));

  return {
    ok: true,
    devolucaoOnly: !ativa,
    // Numa valência desativada o nome e a sala não são revelados (a lista pública também os esconde).
    cabinet: {
      id: cab.id,
      nome: ativa ? cab.nome : "",
      sala: ativa ? cab.sala : "",
    },
    user: { nome: user.nome, role: user.role },
    appUrl: getAppUrl_(),
    items,
    holdings,
    pedidos,
    devolvidosHoje,
    slots: sl.slots,
    slotDay: sl.dayLabel,
    slotMax: sl.max,
    slotDefault: sl.def,
  };
}

/* ---- Pedidos simultâneos e pedidos repetidos ----------------------------------
 * O saldo não está guardado em lado nenhum: é sempre lido a partir dos movimentos.
 * Sem bloqueio, dois telemóveis podiam ler o mesmo saldo e gastá-lo duas vezes.
 * O bloqueio é reentrante dentro da mesma execução (as funções de administração
 * que chamam registarMovimentoCore_ não ficam bloqueadas consigo próprias).
 */
let _stockLockHeld_ = false;
function withStockLock_(fn) {
  if (_stockLockHeld_) return fn();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: "ocupado" };
  _stockLockHeld_ = true;
  try {
    return fn();
  } finally {
    _stockLockHeld_ = false;
    lock.releaseLock();
  }
}

// O cliente envia um pedidoId único por gesto. Repetir o mesmo pedidoId (duplo toque,
// resposta perdida, reenvio do browser) devolve o resultado anterior sem criar outro movimento.
function chavePedido_(pedidoId) {
  const p = String(pedidoId || "").trim();
  return /^[0-9a-fA-F-]{16,64}$/.test(p) ? "mov_" + hash_(p).slice(0, 32) : "";
}
function lerCacheJson_(chave) {
  try {
    const raw = chave ? CacheService.getScriptCache().get(chave) : null;
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}
function guardarCacheJson_(chave, valor, segundos) {
  try {
    if (chave)
      CacheService.getScriptCache().put(
        chave,
        JSON.stringify(valor),
        segundos || 600,
      );
  } catch (e) {
    /* cache é opcional */
  }
}

/* ---- Listas quase estáticas (valências e itens) em cache: 5 min, limpas a cada alteração feita pela app ---- */
const CAB_CACHE_KEY = "lst_cab_v1";
const ITEM_CACHE_KEY = "lst_item_v1";
const LST_TTL = 1800;
let _lstMemo_ = {};
function listaCache_(chave, folha, campos) {
  if (_lstMemo_[chave]) return _lstMemo_[chave];
  let lista = lerCacheJson_(chave);
  if (!Array.isArray(lista)) {
    lista = rowsToObjects_(sheet_(folha)).map((r) => {
      const o = {};
      campos.forEach((k) => {
        o[k] = r[k] === undefined ? "" : r[k];
      });
      return o;
    });
    try {
      const j = JSON.stringify(lista);
      if (j.length < 90000) cache_().put(chave, j, LST_TTL);
    } catch (e) {
      /* cache opcional */
    }
  }
  _lstMemo_[chave] = lista;
  return lista;
}
function cabsLista_() {
  return listaCache_(CAB_CACHE_KEY, SHEETS.CAB, ["id", "nome", "sala", "salaId", "ativo"]);
}
function itemsLista_() {
  return listaCache_(ITEM_CACHE_KEY, SHEETS.ITEM, ["id", "armarioId", "nome", "categoria", "unidade", "stockInicial", "limiteMinimo"]);
}
function cabPorId_(id) {
  return cabsLista_().find((c) => c.id === id) || rowsToObjects_(sheet_(SHEETS.CAB)).find((c) => c.id === id);
}
function itemPorId_(id) {
  return itemsLista_().find((i) => i.id === id) || rowsToObjects_(sheet_(SHEETS.ITEM)).find((i) => i.id === id);
}
function listasInvalidar_() {
  _lstMemo_ = {};
  try {
    cache_().removeAll([CAB_CACHE_KEY, ITEM_CACHE_KEY]);
  } catch (e) {
    /* cache opcional */
  }
}

/* ---- Anti-duplicação durável dos movimentos ----
 * O pedidoId de cada gesto fica numa coluna da própria folha Movimentos ("pedidoId"), por isso
 * sobrevive a qualquer limpeza da cache. A verificação olha só para as últimas linhas.
 * Dentro do bloqueio de stock: dois pedidos iguais em simultâneo também não duplicam. */
const MOV_PEDIDO_JANELA = 300;
function pedidoIdValido_(p) {
  const t = String(p == null ? "" : p).trim();
  return /^[0-9a-fA-F-]{16,64}$/.test(t) ? t : "";
}
// Procura o pedidoId nas últimas linhas. Devolve { col, achado } (col = índice 0-based da coluna, -1 se não existe).
function movBuscarPedido_(pid) {
  const sh = sheet_(SHEETS.MOV);
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const col = headers.indexOf("pedidoId");
  if (col < 18 || !pid) return { col: col < 18 ? -1 : col, achado: null };
  const last = sh.getLastRow();
  if (last < 2) return { col: col, achado: null };
  const n = Math.min(MOV_PEDIDO_JANELA, last - 1);
  const first = last - n + 1;
  const vals = sh.getRange(first, col + 1, n, 1).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (String(vals[i][0]) !== pid) continue;
    const row = sh.getRange(first + i, 1, 1, lastCol).getValues()[0];
    const o = {};
    headers.forEach((h, j) => {
      o[h] = row[j];
    });
    return { col: col, achado: o };
  }
  return { col: col, achado: null };
}

function registrarMovimento_(
  cabinetId,
  itemId,
  pinHash,
  tipo,
  quantidade,
  estado,
  detalhes,
  prazoIso,
  opts,
) {
  const chave = chavePedido_(opts && opts.pedidoId);
  if (chave) {
    const anterior = lerCacheJson_(chave);
    if (anterior) return anterior;
  }
  let depois = null;
  const res = withStockLock_(function () {
    const r = registarMovimentoCore_(
      cabinetId,
      itemId,
      pinHash,
      tipo,
      quantidade,
      estado,
      detalhes,
      prazoIso,
      opts,
    );
    depois = r.depois || null;
    return r.res;
  });
  if (chave && res && res.ok) guardarCacheJson_(chave, res, 600);
  // Os emails são lentos e não podem segurar o bloqueio de stock: ficam para o fim.
  if (depois) {
    try {
      if (depois.dano)
        notifyDamaged_(
          depois.cab,
          depois.item,
          depois.qty,
          depois.user,
          depois.dano,
        );
      if (depois.item) checkAndNotifyLowStock_(depois.item);
    } catch (e) {
      console.error("pós-movimento: " + (e && e.message ? e.message : e));
    }
  }
  return res;
}

function registarMovimentoCore_(
  cabinetId,
  itemId,
  pinHash,
  tipo,
  quantidade,
  estado,
  detalhes,
  prazoIso,
  opts,
) {
  const falha = (e, extra) => ({
    res: Object.assign({ ok: false, error: e }, extra || {}),
    depois: null,
  });
  // Pedido repetido (duplo toque, resposta perdida, cache limpa): devolve o resultado anterior, sem novo movimento.
  const pid = pedidoIdValido_(opts && opts.pedidoId);
  const busca = movBuscarPedido_(pid);
  if (
    busca.achado &&
    String(busca.achado.pinHash) === String(pinHash) &&
    String(busca.achado.itemId) === String(itemId) &&
    String(busca.achado.tipo) === String(tipo)
  )
    return {
      res: {
        ok: true,
        prazo: busca.achado.prazo ? String(busca.achado.prazo) : "",
        duplicado: true,
      },
      depois: null,
    };
  const cab = cabPorId_(cabinetId);
  const item = itemPorId_(itemId);
  const user = userPorHash_(pinHash);
  if (!cab || !item || !user) return falha("dados_invalidos");
  // O item tem de pertencer à valência da sessão: sem isto, um token de uma valência ativa
  // conseguia mexer no material de outra (mesmo desativada) e o movimento ficava com a sala errada.
  if (String(item.armarioId) !== String(cab.id))
    return falha("item_fora_da_valencia");
  if (!isUserActive_(user)) return falha("utilizador_inativo");
  // Valência desativada: ninguém retira material, mas as devoluções continuam a ser aceites
  // (para nada ficar preso fora do inventário enquanto a valência está escondida).
  if (tipo !== "devolucao" && !cabAtiva_(cab))
    return falha("armario_indisponivel");
  let qty = Number(quantidade);
  if (!isFinite(qty) || qty <= 0 || qty > 1000000)
    return falha("quantidade_invalida");
  if (item.categoria === "equipamento") qty = Math.floor(qty);
  if (qty <= 0) return falha("quantidade_invalida");

  if (tipo === "devolucao") {
    // não deixar devolver mais do que o que está na posse do utilizador
    if (qty > posseQtd_(itemId, pinHash)) return falha("excede_posse");
  }

  // Consumo: só se pode gastar até 0. A verificação corre dentro do bloqueio de stock,
  // por isso dois consumos em simultâneo não conseguem gastar o mesmo saldo duas vezes.
  // O saldo já desconta o equipamento indisponível por danificado. Arredonda-se para evitar
  // erros de vírgula flutuante (0,1 + 0,2 não pode ser "maior" do que 0,3).
  if (tipo === "consumo") {
    const disponivel = arredSaldo_(saldoItem_(item));
    if (arredSaldo_(qty) > disponivel)
      return falha("sem_stock", { disponivel: disponivel });
  }

  // Requisição de equipamento: tem de ter um prazo de devolução válido (horário da escola, no máximo um dia)
  // e o equipamento tem de estar disponível.
  let prazo = "";
  if (tipo === "levantamento" && item.categoria === "equipamento") {
    // o professor pode indicar um prazo livre (vários dias) já calculado no servidor
    const dl =
      opts && opts.prazoDate
        ? opts.prazoDate
        : validLoanDeadline_(prazoIso, new Date());
    if (!dl) return falha("prazo_invalido");
    const livres = availableOf_(item);
    if (qty > livres) return falha("sem_stock");
    // unidades reservadas por outros professores para um período que se sobrepõe a esta requisição
    if (qty > livres - reservedUnits_(item.id, pinHash, new Date(), dl))
      return falha("reservado");
    prazo = dl.toISOString();
  }

  // Equipamento danificado: o questionário é obrigatório (continua funcional? como? o que aconteceu?)
  let dano = { funcional: "", como: "", ocorrencia: "" };
  if (tipo === "devolucao" && estado === "danificado") {
    const d = detalhes || {};
    const funcional = String(d.funcional || "");
    const como = safeText_(d.como);
    const ocorrencia = safeText_(d.ocorrencia);
    if (
      ["sim", "parcial", "nao"].indexOf(funcional) === -1 ||
      como.trim().length < 3 ||
      ocorrencia.trim().length < 3
    ) {
      return falha("detalhes_em_falta");
    }
    dano = { funcional: funcional, como: como, ocorrencia: ocorrencia };
  }

  const linhaMov = [
    newId_(),
    nowIso_(),
    cab.id,
    cab.nome,
    item.id,
    item.nome,
    item.categoria,
    item.unidade,
    pinHash,
    user.nome,
    user.role,
    tipo,
    qty,
    estado || "",
    dano.funcional,
    dano.como,
    dano.ocorrencia,
    prazo,
  ];
  if (pid && busca.col >= 18) {
    while (linhaMov.length < busca.col) linhaMov.push("");
    linhaMov[busca.col] = pid; // grava o pedidoId na coluna certa
  }
  sheet_(SHEETS.MOV).appendRow(linhaMov);
  movInvalidar_();
  resumoAplicar_([movObjDeLinha_(linhaMov)]);
  SpreadsheetApp.flush();

  if (
    tipo === "levantamento" &&
    item.categoria === "equipamento" &&
    isProfRole_(user.role)
  )
    fulfillReservations_(pinHash, item.id, new Date());

  return {
    res: { ok: true, prazo: prazo },
    depois: {
      cab: cab,
      item: item,
      qty: qty,
      user: user,
      dano: tipo === "devolucao" && estado === "danificado" ? dano : null,
    },
  };
}

function api_registerConsumo(cabinetId, itemId, pinHash, quantidade, pedidoId) {
  return registrarMovimento_(
    cabinetId,
    itemId,
    pinHash,
    "consumo",
    quantidade,
    "",
    null,
    null,
    { pedidoId: pedidoId },
  );
}
// Só omite a quantidade (undefined/null/''): um 0 explícito é inválido e não pode passar a 1.
function qtyOmite_(q) {
  return q === undefined || q === null || q === "" ? 1 : q;
}
function api_registerLevantamento(
  cabinetId,
  itemId,
  pinHash,
  quantidade,
  prazo,
  dias,
  pedidoId,
) {
  // Professores: sem limite de tempo, também no quiosque (vários dias, sem pedido). Para os alunos o "dias" é ignorado.
  const nd = Math.floor(Number(dias) || 0);
  const q = qtyOmite_(quantidade);
  if (nd >= 1) {
    const u = userPorHash_(pinHash);
    if (u && isProfRole_(u.role) && isUserActive_(u)) {
      if (nd > MAX_PROF_DAYS) return { ok: false, error: "dias_invalidos" };
      return registrarMovimento_(
        cabinetId,
        itemId,
        pinHash,
        "levantamento",
        q,
        "",
        null,
        null,
        { prazoDate: endOfSchoolDayAfter_(new Date(), nd), pedidoId: pedidoId },
      );
    }
  }
  return registrarMovimento_(
    cabinetId,
    itemId,
    pinHash,
    "levantamento",
    q,
    "",
    null,
    prazo,
    { pedidoId: pedidoId },
  );
}
function api_registerDevolucao(
  cabinetId,
  itemId,
  pinHash,
  quantidade,
  danificado,
  detalhes,
  pedidoId,
) {
  return registrarMovimento_(
    cabinetId,
    itemId,
    pinHash,
    "devolucao",
    qtyOmite_(quantidade),
    danificado ? "danificado" : "ok",
    detalhes,
    null,
    { pedidoId: pedidoId },
  );
}

/* ===================== NOTIFICAÇÕES POR EMAIL ===================== */

// Envia um email e regista SEMPRE o resultado na folha "Avisos" (enviado / erro / ignorado),
// para que uma falha deixe de ser silenciosa. Devolve { ok, error }.
function sendNotification_(tipo, to, subject, body, htmlBody) {
  try {
    const msg = {
      to: to,
      subject: subject,
      body: body,
      name: EMAIL_SENDER_NAME,
    };
    if (htmlBody) msg.htmlBody = htmlBody; // versão formatada; "body" fica como alternativa em texto simples
    MailApp.sendEmail(msg);
    logNotification_(tipo, to, "enviado", "");
    return { ok: true };
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    logNotification_(tipo, to, "erro", msg);
    return { ok: false, error: msg };
  }
}
function logNotification_(tipo, to, resultado, detalhe) {
  try {
    sheet_(SHEETS.LOG).appendRow([
      nowIso_(),
      tipo,
      to || "",
      resultado,
      detalhe || "",
    ]);
  } catch (e) {
    /* o registo nunca deve impedir o movimento */
  }
}

function fmtHora_(iso) {
  try {
    return Utilities.formatDate(
      new Date(iso),
      Session.getScriptTimeZone(),
      "HH:mm",
    );
  } catch (e) {
    return String(iso);
  }
}
function notifyDamaged_(cab, item, qty, user, dano, extra) {
  dano = dano || {};
  const email = getCfg_("emailDanificado");
  if (!email) {
    logNotification_(
      "danificado",
      "",
      "ignorado",
      "Email de avisos de danificado não configurado (item: " + item.nome + ")",
    );
    return;
  }
  const r = emailAvisoRender_(
    "danificado",
    emailModeloCorpoEmUso_("danificado"),
    {
      intro: damagedIntro_(user, extra),
      item: item.nome,
      valencia: cab.nome,
      sala: cab.sala || "",
      quantidade: qty + " " + unitLabelServer_(item.unidade),
      utilizador: user.nome,
      perfil: emailPerfilLabel_(user.role),
      data: fmtDatePt_(nowIso_()),
      funcional: funcionalLabelServer_(dano.funcional),
      estado_curto: dano.funcional === "nao" ? " (deixou de funcionar)" : "",
      como: dano.como || "—",
      ocorrencia: dano.ocorrencia || "—",
    },
    emailModeloAssuntoEmUso_("danificado"),
  );
  sendNotification_("danificado", email, r.subject, r.text, r.html);
}

// "registado como devolvido pelo administrador às 10:00, mas a Ana, às 10:25, assinalou-o como danificado"
function damagedIntro_(user, extra) {
  if (!extra || !extra.marcadoEm)
    return "Foi assinalado como danificado ao ser devolvido:";
  const hD = fmtHora_(extra.devolvidoEm),
    hM = fmtHora_(extra.marcadoEm);
  if (extra.origem === "admin")
    return (
      "O equipamento foi registado como devolvido pelo administrador às " +
      hD +
      ", mas " +
      user.nome +
      ", às " +
      hM +
      ", assinalou-o como danificado:"
    );
  return (
    "O equipamento foi devolvido às " +
    hD +
    ", mas " +
    user.nome +
    " assinalou-o depois como danificado, às " +
    hM +
    ":"
  );
}

function checkAndNotifyLowStock_(item) {
  const limite = Number(item.limiteMinimo) || 0;
  if (limite <= 0) return; // sem limite definido para este item

  const sh = sheet_(SHEETS.ITEM);
  const row = rowsToObjects_(sh).find((r) => r.id === item.id);
  if (!row) return;

  const saldo = saldoItem_(item);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const alertCol = headers.indexOf("alertaBaixoEnviado") + 1;
  const jaAlertado = row.alertaBaixoEnviado === "sim";
  const un = unitLabelServer_(item.unidade);

  if (saldo <= limite && !jaAlertado) {
    const email = getCfg_("emailStockBaixo");
    if (!email) {
      // NÃO marca como avisado: assim, quando o email for configurado, o aviso ainda sai.
      logNotification_(
        "stock_baixo",
        "",
        "ignorado",
        "Email de stock baixo não configurado (item: " + item.nome + ")",
      );
      return;
    }
    const r = sendNotification_(
      "stock_baixo",
      email,
      "📉 Stock baixo — " + item.nome,
      'O stock de "' +
        item.nome +
        '" atingiu o limite mínimo definido.\n\n' +
        "Saldo atual: " +
        saldo +
        " " +
        un +
        "\n" +
        "Limite mínimo: " +
        limite +
        " " +
        un +
        "\n\n" +
        "É recomendável repor este item em breve.\n\n" +
        "— Notificação automática do Inventário CTE",
    );
    // só marca como "avisado" se o email saiu mesmo; se falhou, tenta de novo no próximo movimento
    if (r.ok && alertCol > 0) sh.getRange(row._row, alertCol).setValue("sim");
  } else if (saldo > limite && jaAlertado) {
    // voltou a ter stock suficiente — permite alertar de novo no futuro
    if (alertCol > 0) sh.getRange(row._row, alertCol).setValue("");
  }
}

function fmtDatePt_(iso) {
  try {
    return Utilities.formatDate(
      new Date(iso),
      Session.getScriptTimeZone(),
      "dd/MM/yyyy HH:mm",
    );
  } catch (e) {
    return iso;
  }
}

/* ===================== API DE ADMINISTRAÇÃO ===================== */

function getCfg_(key) {
  if (_cfgMemo_ === null) {
    const m = {};
    rowsToObjects_(sheet_(SHEETS.CFG)).forEach((r) => {
      if (!Object.prototype.hasOwnProperty.call(m, r.chave))
        m[r.chave] = r.valor;
    });
    _cfgMemo_ = m;
  }
  return Object.prototype.hasOwnProperty.call(_cfgMemo_, key)
    ? _cfgMemo_[key]
    : "";
}
function setCfg_(key, value) {
  const sh = sheet_(SHEETS.CFG);
  const existing = rowsToObjects_(sh).find((r) => r.chave === key);
  if (existing) sh.getRange(existing._row, 2).setValue(value);
  else sh.appendRow([key, value]);
  _cfgMemo_ = null;
  if (/^pc/.test(String(key))) pcCtxInvalidar_();
  SpreadsheetApp.flush(); // garante que a leitura seguinte (mesmo nesta execução) já vê o valor novo
}

function api_adminNeedsSetup() {
  return !getCfg_("adminPasswordHash");
}
function api_adminSetup(password, deviceId) {
  if (getCfg_("adminPasswordHash"))
    return { ok: false, error: "ja_configurado" };
  // Conta os carateres depois de tirar espaços: "        " não é uma password.
  const pw = String(password || "").trim();
  if (pw.length < 8) return { ok: false, error: "password_curta" };
  setCfg_("adminPasswordHash", hashPw_(pw));
  return api_adminLogin(pw, deviceId);
}
// Limites da password de administração: por dispositivo (ver módulo de segurança). Sem id válido
// usa-se o grupo "desconhecido". Com muitas falhas na totalidade, há atraso progressivo (nunca bloqueio total).
function api_adminLogin(password, deviceId) {
  const cache = cache_();
  const perf = secPerfil_("admin");
  const dev = secDevice_(deviceId);
  const st = secEstado_(cache, perf, dev);
  if (st.lockSeg > 0)
    return {
      ok: false,
      error: "bloqueado",
      locked: true,
      lockSeconds: st.lockSeg,
    };

  let atraso = false;
  if (st.gFalhas >= perf.gLimite) {
    atraso = true;
    const seg = Math.min(
      secCfg_().segAdminAtrasoMaxSeg,
      1 + (st.gFalhas - perf.gLimite),
    );
    Utilities.sleep(seg * 1000);
  }
  const stored = getCfg_("adminPasswordHash");
  if (!stored || stored !== hashPw_(password)) {
    const r = secRegistarFalha_(cache, perf, dev, st);
    const out = r.locked
      ? {
          ok: false,
          error: "bloqueado",
          locked: true,
          lockSeconds: r.lockSeconds,
        }
      : {
          ok: false,
          error: "password_incorreta",
          attemptsLeft: r.attemptsLeft,
        };
    if (atraso) out.atrasoGlobal = true;
    return out;
  }
  secSucesso_(cache, perf, dev);
  const token = newId_();
  guardarDuravel_("admin_" + token, adminAuthVersion_(), SESSION_TTL_SEC);
  return { ok: true, token: token };
}

function api_adminLogout(token) {
  if (tokenValido_(token)) removerDuravel_("admin_" + String(token));
  return { ok: true };
}

// Versão da autenticação de administração. Mudar a password sobe a versão: todos os tokens
// emitidos antes deixam de valer, mesmo que ainda estejam dentro das 6 horas de validade.
const ADMIN_AUTH_CACHE = "adminauthver";
let _adminAuthVerMemo = null;
function adminAuthVersion_() {
  if (_adminAuthVerMemo !== null) return _adminAuthVerMemo;
  const cache = CacheService.getScriptCache();
  let v = cache.get(ADMIN_AUTH_CACHE);
  if (!v) {
    try {
      v = String(getCfg_("adminAuthVersion") || "1");
    } catch (e) {
      v = "1";
    }
    try {
      cache.put(ADMIN_AUTH_CACHE, v, 300);
    } catch (e) {
      /* cache opcional */
    }
  }
  _adminAuthVerMemo = v;
  return v;
}
function checkAdmin_(token) {
  // A versão vai junto da sessão: mudar a password invalida também as sessões guardadas na reserva.
  return (
    tokenValido_(token) && lerDuravel_("admin_" + token) === adminAuthVersion_()
  );
}

function api_adminDashboard(token, opts) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  let salasSyncOk = false;
  try {
    salasSyncOk = !!cache_().get("salas_sync_v1");
  } catch (e) {
    salasSyncOk = false;
  }
  if (!salasSyncOk) {
    syncSalas_(); // garante que cada valência e cada móvel têm a sua sala (cria as salas que faltarem)
    try {
      cache_().put("salas_sync_v1", "1", SCHEMA_CACHE_SEC);
    } catch (e) {
      /* cache opcional */
    }
  }
  // A administração vê todas as valências, incluindo as desativadas (que ficam escondidas de todos os outros).
  const cabinets = rowsToObjects_(sheet_(SHEETS.CAB)).map((c) => ({
    id: c.id,
    nome: c.nome,
    sala: c.sala,
    salaId: c.salaId || "",
    ativo: cabAtiva_(c),
  }));
  const items = rowsToObjects_(sheet_(SHEETS.ITEM)).map((i) => ({
    id: i.id,
    armarioId: i.armarioId,
    nome: i.nome,
    categoria: i.categoria,
    unidade: i.unidade,
    stockInicial: Number(i.stockInicial) || 0,
    limiteMinimo: Number(i.limiteMinimo) || 0,
    marcaModelo: i.marcaModelo || "",
    numSerie: i.numSerie || "",
    dataAquisicao: i.dataAquisicao || "",
    fimGarantia: i.fimGarantia || "",
    valor: i.valor !== undefined && i.valor !== "" ? Number(i.valor) || 0 : "",
    fornecedor: i.fornecedor || "",
  }));
  const users = rowsToObjects_(sheet_(SHEETS.USER)).map((u) => ({
    nome: u.nome,
    role: u.role,
    pin: pinText_(u.pin),
    pinHash: u.pinHash,
    email: u.email || "",
    ativo: isUserActive_(u),
  }));
  const janelaDias = Math.max(
    1,
    Math.min(3650, Math.floor(Number(opts && opts.dias) || 30)),
  );
  const desdeMs = Date.now() - janelaDias * 86400000;
  const desdeIso = new Date(desdeMs).toISOString();
  const allMovsRaw = movsDesde_(desdeMs).filter(
    (m) => String(m.timestamp || "") >= desdeIso,
  );
  const movements = allMovsRaw
    .map((m) => ({
      id: m.id,
      timestamp: m.timestamp,
      armarioId: m.armarioId,
      armarioNome: m.armarioNome,
      itemId: m.itemId,
      itemNome: m.itemNome,
      categoria: m.categoria,
      unidade: m.unidade,
      nomeUser: m.nomeUser,
      role: m.role,
      tipo: m.tipo,
      quantidade: Number(m.quantidade) || 0,
      estado: m.estado || "",
      danoFuncional: m.danoFuncional || "",
      danoComo: m.danoComo || "",
      danoOcorrencia: m.danoOcorrencia || "",
      prazo: m.prazo || "",
      danoMarcadoEm: m.danoMarcadoEm || "",
      devolucaoOrigem: m.devolucaoOrigem || "",
      nota: m.nota || "",
    }))
    .sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));

  const cabById = {};
  const cabsObjById = {};
  cabinets.forEach((c) => {
    cabById[c.id] = c.nome;
    cabsObjById[c.id] = c;
  });
  const itemsById = {};
  items.forEach((it) => {
    itemsById[it.id] = it;
  });
  const usersByHash = {};
  users.forEach((u) => {
    usersByHash[u.pinHash] = u;
  });
  const dmgStatus = getDamageStatus_();
  const netMap = netMapa_();
  const unav = indisponMapa_(dmgStatus);
  const stock = items.map((it) => ({
    ...it,
    armarioNome: cabById[it.armarioId] || "—",
    saldo: it.stockInicial + (netMap[it.id] || 0) - (unav[it.id] || 0),
    indisponivel: unav[it.id] || 0,
  }));
  const damaged = danosLista_()
    .slice()
    .sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""))
    .map((m) => {
      const st = dmgStatus[m.movId] || {};
      return {
        id: m.movId,
        timestamp: m.timestamp,
        armarioId: m.armarioId,
        armarioNome: m.armarioNome,
        itemId: m.itemId,
        itemNome: m.itemNome,
        unidade: m.unidade,
        quantidade: m.quantidade,
        nomeUser: m.nomeUser,
        danoFuncional: m.danoFuncional,
        danoComo: m.danoComo,
        danoOcorrencia: m.danoOcorrencia,
        marcadoEm: m.marcadoEm,
        origem: m.origem,
        estadoReparacao: st.estado || "por_avaliar",
        nota: st.nota || "",
        anexoUrl: st.anexoUrl || "",
        atualizadoEm: st.atualizadoEm || "",
      };
    });

  const nowD = new Date();
  const requests = rowsToObjects_(sheet_(SHEETS.REQ))
    .filter(
      (r) =>
        r.estado === "pendente" ||
        String(r.criadoEm || "") >= desdeIso ||
        String(r.decididoEm || "") >= desdeIso,
    )
    .map((r) => ({
      id: r.id,
      criadoEm: r.criadoEm,
      armarioId: r.armarioId,
      armarioNome: r.armarioNome,
      itemId: r.itemId,
      itemNome: r.itemNome,
      unidade: r.unidade,
      quantidade: Number(r.quantidade) || 0,
      pinHash: r.pinHash,
      nomeUser: r.nomeUser,
      role: r.role,
      dias: Number(r.dias) || 0,
      motivo: r.motivo || "",
      estado: r.estado,
      decididoEm: r.decididoEm || "",
      nota: r.nota || "",
      prazo: r.prazo || "",
      prazoPrevisto:
        r.estado === "pendente"
          ? endOfSchoolDayAfter_(nowD, Number(r.dias) || 2).toISOString()
          : "",
    }))
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));

  const feedback = rowsToObjects_(sheet_(SHEETS.FB))
    .filter(
      (f) =>
        (f.estado || "novo") !== "tratado" ||
        String(f.criadoEm || "") >= desdeIso ||
        String(f.atualizadoEm || "") >= desdeIso,
    )
    .map((f) => ({
      id: f.id,
      criadoEm: f.criadoEm,
      nomeUser: f.nomeUser,
      tipo: f.tipo,
      armarioNome: f.armarioNome || "",
      itemNome: f.itemNome || "",
      mensagem: f.mensagem || "",
      estado: f.estado || "novo",
      origem: f.origem || "",
      contexto: f.contexto || "",
      severidade: f.severidade || "",
      contacto: f.contacto || "",
      atualizadoEm: f.atualizadoEm || "",
    }))
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));

  const reservas = rowsToObjects_(sheet_(SHEETS.RES))
    .filter(
      (r) =>
        r.estado === "ativa" ||
        String(r.fim || "") >= desdeIso ||
        String(r.atualizadoEm || "") >= desdeIso,
    )
    .map((r) => ({
      id: r.id,
      criadoEm: r.criadoEm,
      armarioNome: r.armarioNome,
      itemNome: r.itemNome,
      unidade: r.unidade,
      quantidade: Number(r.quantidade) || 0,
      nomeUser: r.nomeUser,
      inicio: r.inicio,
      fim: r.fim,
      motivo: r.motivo || "",
      estado: r.estado,
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));

  const mobiliario = rowsToObjects_(sheet_(SHEETS.MOB)).map((m) => ({
    id: m.id,
    salaId: m.salaId || "",
    sala: m.sala || "",
    nome: m.nome || "",
    quantidade: Number(m.quantidade) || 0,
    estado: m.estado || "bom",
    notas: m.notas || "",
    criadoEm: m.criadoEm || "",
  }));

  const salas = rowsToObjects_(sheet_(SHEETS.SAL))
    .map((s) => ({ id: s.id, nome: s.nome }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)));

  // Postos de trabalho (Fase 3). Lista pequena: pode viajar no painel.
  const computadores = rowsToObjects_(sheet_(SHEETS.PC))
    .map((c) => ({
      id: c.id,
      nome: c.nome,
      salaId: c.salaId || "",
      sala: c.sala || "",
      estado: c.estado || "ativo",
      criadoEm: c.criadoEm || "",
    }))
    .sort(
      (a, b) =>
        String(a.sala).localeCompare(String(b.sala)) ||
        String(a.nome).localeCompare(String(b.nome)),
    );

  const aberturasTail = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  const sessoesTail = rowsTail_(sheet_(SHEETS.SESSAO), PC_TAIL_SESSOES);
  const nowMsDash = nowD.getTime();

  const sessoesAtivas = sessoesTail
    .filter((s) => s.estado === "ativa")
    .map((s) => ({
      id: s.id,
      computadorId: s.computadorId || "",
      computadorNome: s.computadorNome || "",
      salaId: s.salaId || "",
      salaNome: s.salaNome || "",
      alunoNome: s.alunoNome || "",
      inicio: s.inicio || "",
      fimPrevisto: s.fimPrevisto || "",
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));

  const sessCountBySala = {};
  sessoesAtivas.forEach((s) => {
    if (s.salaId) sessCountBySala[s.salaId] = (sessCountBySala[s.salaId] || 0) + 1;
  });

  const aberturasAtivas = aberturasTail
    .filter((a) => a.estado === "aberta")
    .map((a) => {
      const fpMs = a.fimPrevisto ? Date.parse(a.fimPrevisto) : NaN;
      return {
        id: a.id,
        salaId: a.salaId || "",
        salaNome: a.salaNome || "",
        motivo: a.motivo || "",
        abertoPorNome: a.abertoPorNome || "",
        inicio: a.inicio || "",
        fimPrevisto: a.fimPrevisto || "",
        expirada: !isNaN(fpMs) && fpMs <= nowMsDash,
        sessoesAtivasCount: sessCountBySala[a.salaId] || 0,
      };
    })
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));

  const aberturasExpiradas = pcAlertasAberturaExpirada_(
    nowD,
    aberturasTail,
    sessoesTail,
  ).map((x) => ({
    id: x.id,
    salaId: x.salaId,
    salaNome: x.salaNome,
    motivo: x.motivo,
    abertoPorNome: x.abertoPorNome,
    fimPrevisto: x.fimPrevisto,
    fimEfetivo: x.fimEfetivo,
    estado: x.estado,
    expiradaAtiva: x.expiradaAtiva,
    pcsCount: x.pcsCount,
    pcsNomes: x.pcsNomes,
  }));

  return {
    ok: true,
    rev: CODE_REV,
    salas,
    cabinets,
    items,
    users,
    movements,
    stock,
    damaged,
    requests,
    feedback,
    reservas,
    mobiliario,
    computadores,
    aberturasAtivas,
    sessoesAtivas,
    aberturasExpiradas,
    outstanding: computeOutstanding_(nowD, {
      itemsById: itemsById,
      cabsById: cabsObjById,
      usersByHash: usersByHash,
    }),
    movJanela: { dias: janelaDias, desde: desdeIso, completo: false },
    appUrl: getAppUrl_(),
  };
}

// O cliente pode propor o id (UUID), para o ecrã atualizar logo, sem esperar pela resposta.
// Se o id já existir (repetição de um pedido que afinal tinha chegado), devolve ok sem duplicar.
function pickId_(proposto, existentes) {
  const ok =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      String(proposto || ""),
    );
  if (!ok) return { id: newId_(), existed: false };
  return {
    id: String(proposto),
    existed: existentes.some((r) => r.id === proposto),
  };
}
// A valência (armário / estação) nasce sempre dentro de uma sala que já exista.
function api_adminCreateCabinet(token, nome, salaRef, idOpt) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  nome = safeText_(nome, 150);
  if (!nome.trim()) return { ok: false, error: "campos_em_falta" };
  const sala = findSala_(rowsToObjects_(sheet_(SHEETS.SAL)), salaRef);
  if (!sala) return { ok: false, error: "sala_invalida" };
  const sh = sheet_(SHEETS.CAB);
  const p = pickId_(idOpt, rowsToObjects_(sh));
  if (p.existed) return { ok: true, id: p.id, existed: true };
  sh.appendRow([p.id, nome, sala.nome, nowIso_(), sala.id, "sim"]);
  SpreadsheetApp.flush();
  listasInvalidar_();
  return { ok: true, id: p.id };
}

// Desativar ('nao') esconde a valência de alunos, professores e quiosques; publicar ('sim') volta a mostrá-la.
// Em ambos os casos a administração continua a ver e a editar a valência e os seus itens.
function api_adminSetCabinetAtivo(token, id, ativo) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.CAB);
  const row = rowsToObjects_(sh).find((c) => c.id === id);
  if (!row) return { ok: false, error: "nao_encontrado" };
  const headers = sh
    .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
    .getValues()[0];
  let col = headers.indexOf("ativo") + 1;
  if (col < 1) {
    col = Math.max(sh.getLastColumn(), 1) + 1;
    sh.getRange(1, col).setValue("ativo");
  }
  const active = !(
    ativo === false ||
    ativo === "nao" ||
    ativo === "false" ||
    ativo === 0 ||
    ativo === "0"
  );
  sh.getRange(row._row, col).setValue(active ? "sim" : "nao");
  SpreadsheetApp.flush();
  listasInvalidar_();
  return { ok: true, id: id, ativo: active };
}

// Apaga as linhas das folhas por ordem de baixo para cima, juntando as consecutivas (poucas chamadas ao Sheets).
function deleteRowsOf_(sh, objs) {
  const rows = objs.map((o) => o._row).sort((a, b) => a - b);
  const runs = [];
  rows.forEach((r) => {
    const last = runs[runs.length - 1];
    if (last && r === last.start + last.n) last.n++;
    else runs.push({ start: r, n: 1 });
  });
  for (let i = runs.length - 1; i >= 0; i--)
    sh.deleteRows(runs[i].start, runs[i].n);
}
// Elimina itens (o histórico mantém-se). Os pedidos pendentes desses itens ficam recusados.
function deleteItemsByIds_(idSet) {
  const sh = sheet_(SHEETS.ITEM);
  const rows = rowsToObjects_(sh).filter((r) => idSet[r.id]);
  if (!rows.length) return 0;
  deleteRowsOf_(sh, rows);
  listasInvalidar_();
  const rq = sheet_(SHEETS.REQ);
  const headers = rq.getRange(1, 1, 1, rq.getLastColumn()).getValues()[0];
  const cEstado = headers.indexOf("estado") + 1,
    cNota = headers.indexOf("nota") + 1,
    cDec = headers.indexOf("decididoEm") + 1;
  const when = nowIso_();
  rowsToObjects_(rq)
    .filter((r) => r.estado === "pendente" && idSet[r.itemId])
    .forEach((r) => {
      rq.getRange(r._row, cEstado).setValue("recusado");
      rq.getRange(r._row, cNota).setValue("Equipamento eliminado");
      rq.getRange(r._row, cDec).setValue(when);
    });
  return rows.length;
}
function api_adminDeleteItems(token, ids) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(ids) || !ids.length)
    return { ok: false, error: "lista_vazia" };
  const set = {};
  ids.forEach((i) => {
    set[String(i)] = true;
  });
  const n = deleteItemsByIds_(set);
  SpreadsheetApp.flush();
  return { ok: true, deleted: n };
}
// Elimina a valência e todos os seus itens (já não é preciso apagar os itens primeiro). O histórico mantém-se.
function api_adminDeleteCabinet(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const cabSh = sheet_(SHEETS.CAB);
  const row = rowsToObjects_(cabSh).find((c) => c.id === id);
  if (!row) return { ok: true, itemsDeleted: 0 }; // já não existe (pedido repetido)
  const set = {};
  rowsToObjects_(sheet_(SHEETS.ITEM)).forEach((i) => {
    if (i.armarioId === id) set[i.id] = true;
  });
  const n = deleteItemsByIds_(set);
  const fresh = rowsToObjects_(cabSh).find((c) => c.id === id);
  if (fresh) cabSh.deleteRow(fresh._row);
  SpreadsheetApp.flush();
  listasInvalidar_();
  return { ok: true, itemsDeleted: n };
}

function api_adminCreateItem(
  token,
  armarioId,
  nome,
  categoria,
  stockInicial,
  limiteMinimo,
  unidadeMedida,
  idOpt,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!armarioId || !nome || !categoria)
    return { ok: false, error: "campos_em_falta" };
  // Os nomes entram nas folhas e nos CSV/PDF: um valor começado por =, +, - ou @ seria
  // interpretado como fórmula pelo Google Sheets ou pelo Excel.
  nome = safeText_(nome, 150);
  if (!nome) return { ok: false, error: "campos_em_falta" };
  const shI = sheet_(SHEETS.ITEM);
  const p = pickId_(idOpt, rowsToObjects_(shI));
  const id = p.id;
  if (categoria !== "consumivel" && categoria !== "equipamento")
    return { ok: false, error: "campos_em_falta" };
  // equipamento é sempre em unidades; consumível pode ser g, ml ou un
  const unidade =
    categoria === "equipamento"
      ? "un"
      : ["g", "ml", "un"].indexOf(unidadeMedida) >= 0
        ? unidadeMedida
        : "g";
  if (p.existed) return { ok: true, id, unidade, existed: true };
  shI.appendRow([
    id,
    armarioId,
    nome,
    categoria,
    unidade,
    Number(stockInicial) || 0,
    nowIso_(),
    Number(limiteMinimo) || 0,
    "",
  ]);
  SpreadsheetApp.flush();
  listasInvalidar_();
  return { ok: true, id, unidade };
}
function api_adminDeleteItem(token, id) {
  return api_adminDeleteItems(token, [id]);
}
function api_adminUpdateItemThreshold(token, itemId, limiteMinimo) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.ITEM);
  const row = rowsToObjects_(sh).find((i) => i.id === itemId);
  if (!row) return { ok: false, error: "nao_encontrado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = headers.indexOf("limiteMinimo") + 1;
  const limite = Math.max(0, Number(limiteMinimo) || 0);
  if (col > 0) sh.getRange(row._row, col).setValue(limite);
  SpreadsheetApp.flush();
  listasInvalidar_();
  // limite novo pode já estar ultrapassado ou já resolvido — reavalia o alerta
  const fresh = rowsToObjects_(sh).find((i) => i.id === itemId);
  checkAndNotifyLowStock_({
    id: fresh.id,
    stockInicial: fresh.stockInicial,
    limiteMinimo: limite,
    unidade: fresh.unidade,
    nome: fresh.nome,
  });
  return { ok: true };
}
// Cria vários itens de uma vez (importação em massa). Máximo 500 por pedido.
function api_adminCreateItems(token, lista) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(lista) || !lista.length) return { ok: false, error: "lista_vazia" };
  if (lista.length > 500) return { ok: false, error: "lista_grande" };
  return withStockLock_(function () {
    const shI = sheet_(SHEETS.ITEM);
    const existentes = rowsToObjects_(shI);
    const cabs = {};
    rowsToObjects_(sheet_(SHEETS.CAB)).forEach((c) => { cabs[c.id] = true; });
    const ids = {}, nomes = {};
    existentes.forEach((i) => { ids[i.id] = true; nomes[i.armarioId + "|" + normName_(i.nome)] = true; });
    const linhas = [];
    let ignorados = 0;
    lista.forEach((it) => {
      it = it || {};
      const nome = safeText_(it.nome, 150);
      const cat = it.categoria;
      const q = Number(it.stockInicial), lim = Number(it.limiteMinimo) || 0;
      if (!nome.trim() || !cabs[it.armarioId] || (cat !== "consumivel" && cat !== "equipamento") || !isFinite(q) || q < 0 || lim < 0) { ignorados++; return; }
      const chave = it.armarioId + "|" + normName_(nome);
      const p = pickId_(it.id, []);
      if (nomes[chave] || ids[p.id]) { ignorados++; return; }
      nomes[chave] = true; ids[p.id] = true;
      const un = cat === "equipamento" ? "un" : ["g", "ml", "un"].indexOf(it.unidade) >= 0 ? it.unidade : "g";
      linhas.push([p.id, it.armarioId, nome, cat, un, cat === "equipamento" ? Math.floor(q) : q, nowIso_(), lim, ""]);
    });
    if (linhas.length) {
      shI.getRange(shI.getLastRow() + 1, 1, linhas.length, 9).setValues(linhas);
      SpreadsheetApp.flush();
      listasInvalidar_();
    }
    return { ok: true, criados: linhas.length, ignorados: ignorados };
  });
}
// Muda o nome, o limite mínimo e (opcionalmente) os dados patrimoniais de um item.
function api_adminUpdateItem(token, itemId, nome, limiteMinimo, meta) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.ITEM);
  const row = rowsToObjects_(sh).find((i) => i.id === itemId);
  if (!row) return { ok: false, error: "nao_encontrado" };
  const n = safeText_(nome, 150);
  if (!n.trim()) return { ok: false, error: "campos_em_falta" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const setCol = (colName, val) => {
    const c = headers.indexOf(colName) + 1;
    if (c > 0) sh.getRange(row._row, c).setValue(val);
  };
  setCol("nome", n);
  if (meta && typeof meta === "object") {
    if ("marcaModelo" in meta) setCol("marcaModelo", safeText_(meta.marcaModelo, 150));
    if ("numSerie" in meta) setCol("numSerie", safeText_(meta.numSerie, 100));
    if ("dataAquisicao" in meta) setCol("dataAquisicao", safeText_(meta.dataAquisicao, 20));
    if ("fimGarantia" in meta) setCol("fimGarantia", safeText_(meta.fimGarantia, 20));
    if ("fornecedor" in meta) setCol("fornecedor", safeText_(meta.fornecedor, 150));
    if ("valor" in meta) {
      const rawV = String(meta.valor == null ? "" : meta.valor).trim().replace(",", ".");
      const numV = rawV === "" ? "" : Number(rawV);
      setCol("valor", rawV !== "" && isFinite(numV) && numV >= 0 ? Math.round(numV * 100) / 100 : "");
    }
  }
  SpreadsheetApp.flush();
  listasInvalidar_();
  return api_adminUpdateItemThreshold(token, itemId, limiteMinimo);
}

function api_adminRestock(token, itemId, quantidade) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "item_nao_encontrado" };
  const qty = Number(quantidade);
  if (!qty || qty <= 0) return { ok: false, error: "quantidade_invalida" };
  const cab = cabPorId_(item.armarioId);
  const escrita = withStockLock_(function () {
    movAppend_([
      newId_(),
      nowIso_(),
      item.armarioId,
      cab ? cab.nome : "—",
      item.id,
      item.nome,
      item.categoria,
      item.unidade,
      "",
      "Administração",
      "admin",
      "reposicao",
      qty,
      "",
    ]);
    SpreadsheetApp.flush();
    return { ok: true };
  });
  if (!escrita.ok) return escrita;
  try {
    checkAndNotifyLowStock_(item);
  } catch (e) {
    console.error("stock: " + (e && e.message ? e.message : e));
  }
  return { ok: true };
}

/* ===================== SALAS ===================== */

// Hierarquia: Sala → valências (armários, com o material) e mobiliário. A sala é criada primeiro.
function findSala_(salas, ref) {
  const r = String(ref == null ? "" : ref).trim();
  if (!r) return null;
  return (
    salas.find((s) => s.id === r) ||
    salas.find((s) => normName_(s.nome) === normName_(r)) ||
    null
  );
}
// Idempotente: dados antigos (só com o nome da sala em texto) passam a ter uma sala a sério.
function syncSalas_() {
  const shS = sheet_(SHEETS.SAL),
    shC = sheet_(SHEETS.CAB),
    shM = sheet_(SHEETS.MOB);
  const byKey = {},
    byId = {};
  rowsToObjects_(shS).forEach((s) => {
    byKey[normName_(s.nome)] = s;
    byId[s.id] = s;
  });
  let changed = false;
  const ensure = (name) => {
    const nm = safeText_(name, 100) || "Sem sala";
    const key = normName_(nm);
    if (!byKey[key]) {
      const s = { id: newId_(), nome: nm };
      shS.appendRow([s.id, s.nome, nowIso_()]);
      byKey[key] = s;
      byId[s.id] = s;
      changed = true;
    }
    return byKey[key];
  };
  const fix = (sh) => {
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const cId = headers.indexOf("salaId") + 1;
    if (cId < 1) return;
    rowsToObjects_(sh).forEach((r) => {
      if (r.salaId && byId[r.salaId]) return;
      sh.getRange(r._row, cId).setValue(ensure(r.sala).id);
      changed = true;
    });
  };
  fix(shC);
  fix(shM);
  if (changed) {
    SpreadsheetApp.flush();
    listasInvalidar_();
    pcCtxInvalidar_();
  }
}
function api_adminCreateSala(token, nome, idOpt) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  nome = safeText_(nome, 100);
  if (!nome.trim()) return { ok: false, error: "campos_em_falta" };
  const sh = sheet_(SHEETS.SAL);
  const all = rowsToObjects_(sh);
  const p = pickId_(idOpt, all);
  if (p.existed) return { ok: true, id: p.id, existed: true };
  if (all.some((s) => normName_(s.nome) === normName_(nome)))
    return { ok: false, error: "ja_existe" };
  sh.appendRow([p.id, nome, nowIso_()]);
  SpreadsheetApp.flush();
  try {
    pcSeedHorario_(getSS_(), sheet_(SHEETS.HORARIO));
  } catch (e) {
    console.error("seed horario: " + e);
  }
  pcCtxInvalidar_();
  return { ok: true, id: p.id };
}
// Mudar o nome da sala atualiza também as valências e o mobiliário dessa sala.
function api_adminRenameSala(token, id, nome) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  nome = safeText_(nome, 100);
  if (!nome.trim()) return { ok: false, error: "campos_em_falta" };
  const sh = sheet_(SHEETS.SAL);
  const all = rowsToObjects_(sh);
  const s = all.find((x) => x.id === id);
  if (!s) return { ok: false, error: "nao_encontrado" };
  if (all.some((x) => x.id !== id && normName_(x.nome) === normName_(nome)))
    return { ok: false, error: "ja_existe" };
  sh.getRange(s._row, 2).setValue(nome);
  [SHEETS.CAB, SHEETS.MOB].forEach((name) => {
    const t = sheet_(name);
    const headers = t.getRange(1, 1, 1, t.getLastColumn()).getValues()[0];
    const cSala = headers.indexOf("sala") + 1;
    if (cSala < 1) return;
    rowsToObjects_(t)
      .filter((r) => r.salaId === id)
      .forEach((r) => t.getRange(r._row, cSala).setValue(nome));
  });
  SpreadsheetApp.flush();
  listasInvalidar_();
  pcCtxInvalidar_();
  return { ok: true };
}
// Só se elimina uma sala vazia (sem valências nem mobiliário).
function api_adminDeleteSala(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.SAL);
  const s = rowsToObjects_(sh).find((x) => x.id === id);
  if (!s) return { ok: true }; // já não existe (pedido repetido)
  if (
    rowsToObjects_(sheet_(SHEETS.CAB)).some((r) => r.salaId === id) ||
    rowsToObjects_(sheet_(SHEETS.MOB)).some((r) => r.salaId === id)
  )
    return { ok: false, error: "sala_nao_vazia" };
  sh.deleteRow(s._row);
  SpreadsheetApp.flush();
  pcCtxInvalidar_();
  return { ok: true };
}

/* ===================== MOBILIÁRIO (INVENTÁRIO FIXO — SÓ ADMINISTRAÇÃO) ===================== */

// Móveis, cadeiras e equipamento fixo das salas. Não se requisita, não tem saldo nem movimentos,
// e nunca é enviado ao quiosque nem à área do professor: só o painel de administração o lê.
const MOB_STATES = ["bom", "razoavel", "mau"];

function api_adminMobCreate(
  token,
  salaRef,
  nome,
  quantidade,
  estado,
  notas,
  idOpt,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  nome = safeText_(nome, 150);
  const qty = Math.floor(Number(quantidade));
  if (!nome.trim()) return { ok: false, error: "campos_em_falta" };
  if (!qty || qty < 1 || qty > 100000)
    return { ok: false, error: "quantidade_invalida" };
  const sala = findSala_(rowsToObjects_(sheet_(SHEETS.SAL)), salaRef);
  if (!sala) return { ok: false, error: "sala_invalida" };
  const est = MOB_STATES.indexOf(estado) === -1 ? "bom" : estado;
  const sh = sheet_(SHEETS.MOB);
  const p = pickId_(idOpt, rowsToObjects_(sh));
  if (p.existed) return { ok: true, id: p.id, existed: true };
  sh.appendRow([
    p.id,
    sala.nome,
    nome,
    qty,
    est,
    safeText_(notas, 300),
    nowIso_(),
    "",
    sala.id,
  ]);
  SpreadsheetApp.flush();
  return { ok: true, id: p.id };
}

function api_adminMobUpdate(
  token,
  id,
  salaRef,
  nome,
  quantidade,
  estado,
  notas,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.MOB);
  const r = rowsToObjects_(sh).find((x) => x.id === id);
  if (!r) return { ok: false, error: "nao_encontrado" };
  nome = safeText_(nome, 150);
  const qty = Math.floor(Number(quantidade));
  if (!nome.trim()) return { ok: false, error: "campos_em_falta" };
  if (!qty || qty < 1 || qty > 100000)
    return { ok: false, error: "quantidade_invalida" };
  if (MOB_STATES.indexOf(estado) === -1)
    return { ok: false, error: "estado_invalido" };
  const sala = findSala_(rowsToObjects_(sheet_(SHEETS.SAL)), salaRef);
  if (!sala) return { ok: false, error: "sala_invalida" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const set = (col, v) => {
    const k = headers.indexOf(col) + 1;
    if (k > 0) sh.getRange(r._row, k).setValue(v);
  };
  set("sala", sala.nome);
  set("salaId", sala.id);
  set("nome", nome);
  set("quantidade", qty);
  set("estado", estado);
  set("notas", safeText_(notas, 300));
  set("atualizadoEm", nowIso_());
  SpreadsheetApp.flush();
  return { ok: true };
}

function api_adminMobDelete(token, ids) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(ids) || !ids.length)
    return { ok: false, error: "lista_vazia" };
  const set = {};
  ids.forEach((i) => {
    set[String(i)] = true;
  });
  const sh = sheet_(SHEETS.MOB);
  const rows = rowsToObjects_(sh).filter((r) => set[r.id]);
  if (rows.length) deleteRowsOf_(sh, rows);
  SpreadsheetApp.flush();
  return { ok: true, deleted: rows.length };
}

/* ===================== DEVOLUÇÃO EM MASSA (ADMIN) ===================== */

// Calcula, por (item, pessoa), quanto está atualmente por devolver.
function computeOutstanding_(nowOpt, mapsOpt) {
  const now = nowOpt || new Date();
  const pieces = posseMapa_();

  let itemsById = mapsOpt && mapsOpt.itemsById;
  if (!itemsById) {
    itemsById = {};
    rowsToObjects_(sheet_(SHEETS.ITEM)).forEach((i) => {
      itemsById[i.id] = i;
    });
  }
  let cabsById = mapsOpt && mapsOpt.cabsById;
  if (!cabsById) {
    cabsById = {};
    rowsToObjects_(sheet_(SHEETS.CAB)).forEach((c) => {
      cabsById[c.id] = c;
    });
  }
  let usersByHash = mapsOpt && mapsOpt.usersByHash;
  if (!usersByHash) {
    usersByHash = {};
    rowsToObjects_(sheet_(SHEETS.USER)).forEach((u) => {
      usersByHash[u.pinHash] = u;
    });
  }

  const out = [];
  Object.keys(pieces).forEach((key) => {
    const parts = pieces[key];
    const qty = parts.reduce((t, p) => t + p.q, 0);
    if (qty <= 0) return;
    const [itemId, pinHash] = key.split("|");
    const item = itemsById[itemId];
    if (!item) return;
    const cab = cabsById[item.armarioId];
    const user = usersByHash[pinHash];
    const dl = pieceDeadline_(parts, now);
    out.push({
      itemId: item.id,
      itemNome: item.nome,
      categoria: item.categoria,
      unidade: item.unidade,
      armarioId: item.armarioId,
      armarioNome: cab ? cab.nome : "—",
      pinHash: pinHash,
      nomeUser: user ? user.nome : "Desconhecido",
      role: user ? user.role : "aluno",
      qty: qty,
      prazo: dl.prazo,
      atraso: dl.atraso,
    });
  });
  return out;
}

function api_adminGetOutstanding(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return { ok: true, outstanding: computeOutstanding_() };
}

// Marca como devolvido tudo o que estiver por devolver (ou só os itens
// indicados em itemPinKeys, no formato "itemId|pinHash", quando fornecido).
function api_adminReturnAllOutstanding(token, itemPinKeys) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return withStockLock_(function () {
    const outstanding = computeOutstanding_();
    const wanted = itemPinKeys && itemPinKeys.length ? {} : null;
    if (wanted)
      itemPinKeys.forEach((k) => {
        wanted[k] = true;
      });

    const sh = sheet_(SHEETS.MOV);
    const linhas = [];
    const novos = [];
    outstanding.forEach((o) => {
      if (wanted && !wanted[o.itemId + "|" + o.pinHash]) return;
      const linha = [
        newId_(),
        nowIso_(),
        o.armarioId,
        o.armarioNome,
        o.itemId,
        o.itemNome,
        o.categoria,
        o.unidade,
        o.pinHash,
        o.nomeUser,
        o.role,
        "devolucao",
        o.qty,
        "reposto_admin",
      ];
      linhas.push(linha);
      novos.push(movObjDeLinha_(linha));
    });
    const count = linhas.length;
    if (count > 0) {
      const ultima = sh.getLastRow();
      const falta = ultima + count - sh.getMaxRows();
      if (falta > 0) sh.insertRowsAfter(sh.getMaxRows(), falta);
      sh.getRange(ultima + 1, 1, count, linhas[0].length).setValues(linhas);
    }
    movInvalidar_();
    if (novos.length) resumoAplicar_(novos);
    if (count > 0) SpreadsheetApp.flush();
    return { ok: true, count: count };
  });
}

/* ===================== DEFINIÇÕES DE NOTIFICAÇÃO ===================== */

function api_adminGetNotifySettings(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return {
    ok: true,
    emailDanificado: getCfg_("emailDanificado") || "",
    emailStockBaixo: getCfg_("emailStockBaixo") || "",
    emailPedidos: getCfg_("emailPedidos") || "",
    emailBugs: getCfg_("emailBugs") || "",
  };
}
// Envia um email de teste para os endereços guardados e diz, para cada um, se saiu ou qual foi o erro.
function api_adminSendTestEmail(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const targets = [];
  [
    ["danificados", getCfg_("emailDanificado")],
    ["stock baixo", getCfg_("emailStockBaixo")],
    ["pedidos de requisição", getCfg_("emailPedidos")],
    ["bugs do sistema", getCfg_("emailBugs")],
  ].forEach((p) => {
    if (!p[1]) return;
    const same = targets.find((t) => t.to === p[1]);
    if (same) same.label += " e " + p[0];
    else targets.push({ label: p[0], to: p[1] });
  });
  if (!targets.length) return { ok: false, error: "sem_emails" };

  const results = targets.map((t) => {
    const r = sendNotification_(
      "teste",
      t.to,
      "✅ Teste — Inventário CTE",
      "Este é um email de teste do Inventário CTE.\n\nSe estás a ler isto, os avisos automáticos (" +
        t.label +
        ") estão a funcionar.\n\n" +
        "Enviado em " +
        fmtDatePt_(nowIso_()),
    );
    return { label: t.label, to: t.to, ok: r.ok, error: r.error || "" };
  });
  let quota = null;
  try {
    quota = MailApp.getRemainingDailyQuota();
  } catch (e) {
    /* informativo apenas */
  }
  return { ok: true, results: results, quota: quota };
}

// Últimas tentativas de envio (mais recentes primeiro).
function api_adminGetNotifyLog(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const rows = rowsToObjects_(sheet_(SHEETS.LOG)).map((r) => ({
    timestamp: r.timestamp,
    tipo: r.tipo,
    destinatario: r.destinatario,
    resultado: r.resultado,
    detalhe: r.detalhe,
  }));
  rows.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return { ok: true, log: rows.slice(0, 15) };
}

// Corre ESTA função uma vez no editor de Apps Script (botão Executar) para conceder
// a permissão de envio de emails, se o teste no painel indicar que falta autorização.
function autorizarEmails() {
  const to =
    getCfg_("emailDanificado") ||
    getCfg_("emailStockBaixo") ||
    getCfg_("emailBugs");
  if (!to)
    throw new Error(
      "Define primeiro um email em Definições (painel de administração).",
    );
  MailApp.sendEmail({
    to: to,
    subject: "Inventário CTE — permissão concedida",
    body: "Se estás a ler isto, o envio de emails está autorizado.",
    name: EMAIL_SENDER_NAME,
  });
}

function api_adminSetNotifySettings(
  token,
  emailDanificado,
  emailStockBaixo,
  emailPedidos,
  emailBugs,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  setCfg_("emailDanificado", String(emailDanificado || "").trim());
  setCfg_("emailStockBaixo", String(emailStockBaixo || "").trim());
  if (emailPedidos !== undefined)
    setCfg_("emailPedidos", String(emailPedidos || "").trim());
  if (emailBugs !== undefined)
    setCfg_("emailBugs", String(emailBugs || "").trim());
  return { ok: true };
}

// ---- Geração automática de PINs ----
// Usa Utilities.getUuid() (entropia do sistema) em vez de Math.random().
// Cada caráter hexadecimal 0-9 vale um dígito; 10-15 é rejeitado, para os dígitos
// ficarem todos com a mesma probabilidade (sem o enviesamento de um simples % 10).
function randomDigits_(n) {
  let out = "";
  let guard = 0;
  while (out.length < n && guard++ < 40) {
    const hex = Utilities.getUuid().replace(/-/g, "");
    for (let i = 0; i < hex.length && out.length < n; i++) {
      const v = parseInt(hex.charAt(i), 16);
      if (v < 10) out += String(v);
    }
  }
  return out;
}
// Evita PINs demasiado fáceis de adivinhar: 0000, 7777, 1234, 4321...
function isWeakPin_(p) {
  if (/^(\d)\1+$/.test(p)) return true;
  let asc = true,
    desc = true;
  for (let i = 1; i < p.length; i++) {
    const d = Number(p[i]) - Number(p[i - 1]);
    if (d !== 1) asc = false;
    if (d !== -1) desc = false;
  }
  return asc || desc;
}
// Mapa de tudo o que já está ocupado: hashes E PINs em texto.
// O texto é essencial para os registos antigos (criados antes de existir a coluna pinHash
// correta) e para detetar dois PINs iguais mesmo que o hash de um deles esteja errado.
function pinsUsados_(users) {
  const hashes = {},
    plain = {};
  const salt = getPinSalt_(); // uma única leitura da folha Config
  users.forEach((u) => {
    if (u.pinHash) hashes[String(u.pinHash)] = true;
    const p = pinText_(u.pin);
    if (p) {
      plain[p] = true;
      hashes[hashPinWithSalt_(salt, p)] = true;
    }
  });
  return { hashes: hashes, plain: plain };
}

// Devolve um PIN que ainda ninguém usa, ou null se o espaço estiver realmente cheio.
// usedHashes = { hash: true }; usedPlain = { pin: true } (opcional, mas recomendado).
function generateUniquePin_(usedHashes, saltOpt, usedPlain) {
  const salt = saltOpt || getPinSalt_();
  const livre = (p) =>
    !(usedPlain && usedPlain[p]) && !usedHashes[hashPinWithSalt_(salt, p)];
  for (let i = 0; i < 500; i++) {
    const p = randomDigits_(PIN_LENGTH);
    if (p.length === PIN_LENGTH && !isWeakPin_(p) && livre(p)) return p;
  }
  // Rede de segurança: se a geração aleatória não encontrar nenhum (espaço quase cheio),
  // varre os 10 000 PINs possíveis. Isto garante que só devolve null se não houver mesmo nenhum livre.
  const start = Math.floor(Math.random() * 10000);
  for (let k = 0; k < 10000; k++) {
    const p = String((start + k) % 10000).padStart(PIN_LENGTH, "0");
    if (!isWeakPin_(p) && livre(p)) return p;
  }
  return null;
}

/* ===================== MODELOS DE EMAIL E ASSINATURA ===================== */
// Modelos configuráveis para e-mails de PIN (aluno/professor) e avisos automáticos
// (atraso, aviso preventivo, decisão de pedido, equipamento danificado).
// A assinatura é configurável em Definições (chave "emailAssinatura") e usada em todos os e-mails.
const EMAIL_MODELOS_MAX = 50;
const EMAIL_PIN_ASSUNTO = "O teu acesso ao Inventário CTE";
const EMAIL_PIN_ASSINATURA =
  "Coordenação CTE\nMensagem automática do Inventário CTE";

const EMAIL_MODELO_TIPOS = [
  "aluno",
  "professor",
  "atraso",
  "prazo_proximo",
  "pedido_aceite",
  "pedido_recusado",
  "danificado",
];

const EMAIL_AVISO_ASSUNTOS = {
  atraso: "⏰ Material em atraso — Inventário CTE",
  prazo_proximo: "⏳ Prazo de devolução a terminar — Inventário CTE",
  pedido_aceite: "✅ O teu pedido foi aceite — {{item}}",
  pedido_recusado: "❌ O teu pedido foi recusado — {{item}}",
  danificado: "⚠️ Equipamento danificado — {{item}}{{estado_curto}}",
};

const EMAIL_AVISO_CORPOS = {
  atraso:
    "Olá, **{{nome}}**.\n\n" +
    "Tens material por devolver, já fora do prazo:\n\n" +
    "{{itens}}\n\n" +
    "Devolve-o assim que possível, no quiosque da valência, ou fala com o responsável se precisares de mais tempo.",
  prazo_proximo:
    "Olá, **{{nome}}**.\n\n" +
    "Lembrete preventivo: tens material cujo prazo de devolução termina em breve:\n\n" +
    "{{itens}}\n\n" +
    "Devolve no quiosque da valência, na Área do Professor, ou prolonga o prazo se ainda precisares dele.",
  pedido_aceite:
    "Olá, **{{nome}}**!\n\n" +
    "O teu pedido de requisição prolongada foi aceite.\n\n" +
    "- **Pedido:** {{quantidade}} un de \"{{item}}\" ({{valencia}}) durante {{dias}} dias.\n" +
    "- **Devolução até:** {{prazo}}\n\n" +
    "{{nota}}\n\n" +
    "Podes levantar o equipamento na respetiva valência.",
  pedido_recusado:
    "Olá, **{{nome}}**.\n\n" +
    "Não foi possível aceitar o teu pedido de requisição prolongada.\n\n" +
    "- **Pedido:** {{quantidade}} un de \"{{item}}\" ({{valencia}}) durante {{dias}} dias.\n\n" +
    "{{nota}}",
  danificado:
    "{{intro}}\n\n" +
    "- **Item:** {{item}}\n" +
    "- **Valência:** {{valencia}} ({{sala}})\n" +
    "- **Quantidade:** {{quantidade}}\n" +
    "- **Devolvido por:** {{utilizador}} ({{perfil}})\n" +
    "- **Data/hora:** {{data}}\n\n" +
    "**Detalhes do dano**\n" +
    "- **Continua funcional?** {{funcional}}\n" +
    "- **Como ficou danificado:** {{como}}\n" +
    "- **O que aconteceu:** {{ocorrencia}}",
};

function emailModeloTipoValido_(tipo) {
  const t = String(tipo || "").trim();
  return EMAIL_MODELO_TIPOS.indexOf(t) !== -1 ? t : "";
}
function emailEhPinTipo_(tipo) {
  return tipo === "aluno" || tipo === "professor";
}
function emailAssinaturaTexto_() {
  const raw = String(getCfg_("emailAssinatura") || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trim();
  return raw ? raw.slice(0, 500) : EMAIL_PIN_ASSINATURA;
}
function emailAssinaturaHtml_() {
  const linhas = emailAssinaturaTexto_()
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (!linhas.length) return "";
  const primeira = '<b style="color:#1a1a1a">' + escapeHtml_(linhas[0]) + "</b>";
  const resto = linhas
    .slice(1)
    .map(
      (l) =>
        '<span style="color:#8A8F98;font-size:12px">' + escapeHtml_(l) + "</span>",
    )
    .join("<br>");
  return (
    '<p style="margin:22px 0 0 0;padding-top:14px;border-top:1px solid #E5E7EB">' +
    primeira +
    (resto ? "<br>" + resto : "") +
    "</p>"
  );
}
function api_adminSaveEmailAssinatura(token, assinatura) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const val = String(assinatura == null ? "" : assinatura)
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .join("\n")
    .trim();
  if (val.length > 500) return { ok: false, error: "assinatura_invalida" };
  setCfg_("emailAssinatura", val);
  return {
    ok: true,
    assinatura: emailAssinaturaTexto_(),
    assinaturaHtml: emailAssinaturaHtml_(),
    padrao: EMAIL_PIN_ASSINATURA,
  };
}

function emailPinEnvelope_() {
  return {
    assunto: EMAIL_PIN_ASSUNTO,
    intro:
      "Olá, {{nome}}!\n\n" +
      "Foi criado o teu acesso ao Inventário CTE (Centro Tecnológico Especializado · AgEÍlhavo).\n\n" +
      "O teu PIN pessoal é:\n{{pin}}\n" +
      "O PIN é pessoal — não o partilhes com ninguém.",
    assinatura: emailAssinaturaTexto_(),
  };
}

function emailPinCorpoPadrao_(tipo) {
  if (tipo === "professor") {
    return (
      "**Como usar**\n" +
      "1. Lê o QR code da valência.\n" +
      "2. Introduz o PIN no teclado do ecrã.\n" +
      "3. Escolhe Requisitar ou Devolvidos.\n\n" +
      "**Na área do professor** (telemóvel ou computador)\n" +
      "Abre {{link}} e entra com o PIN.\n" +
      "- **Inventário:** pesquisa todo o material do CTE.\n" +
      "- **Requisitar:** equipamento e consumos, sem pedido.\n" +
      "- **Reservas:** reserva para uma data futura.\n" +
      "- **O meu material:** prazos, devoluções e prolongamentos.\n" +
      "- **Histórico** e **Feedback.**\n\n" +
      "**Boas práticas**\n" +
      "- Se o equipamento estiver danificado ao devolvê-lo, assinala-o.\n" +
      "- Devolve o material dentro do prazo.\n" +
      "- Termina sempre a sessão em computadores partilhados."
    );
  }
  return (
    "**Como usar:**\n" +
    "1. Lê o QR code da valência.\n" +
    "2. Introduz o PIN no teclado do ecrã.\n" +
    "3. Escolhe Requisitar ou Devolvidos."
  );
}
function emailModeloAssuntoPadrao_(tipo) {
  if (emailEhPinTipo_(tipo)) return EMAIL_PIN_ASSUNTO;
  return EMAIL_AVISO_ASSUNTOS[tipo] || EMAIL_PIN_ASSUNTO;
}
function emailModeloCorpoPadrao_(tipo) {
  if (emailEhPinTipo_(tipo)) return emailPinCorpoPadrao_(tipo);
  return EMAIL_AVISO_CORPOS[tipo] || "";
}

function emailModelosLer_() {
  try {
    const a = JSON.parse(getCfg_("emailModelosPin") || "[]");
    return Array.isArray(a)
      ? a.filter((m) => m && m.id && emailModeloTipoValido_(m.tipo))
      : [];
  } catch (e) {
    return [];
  }
}
function emailModelosGravar_(arr) {
  setCfg_("emailModelosPin", JSON.stringify(arr));
}
function emailModeloSelKey_(tipo) {
  if (tipo === "aluno") return "emailModeloAluno";
  if (tipo === "professor") return "emailModeloProfessor";
  return "emailModelo_" + tipo;
}
// Devolve o modelo escolhido para o tipo, ou null se estiver o padrão (ou o modelo já não existir).
function emailModeloEscolhido_(tipo) {
  const t = emailModeloTipoValido_(tipo);
  if (!t) return null;
  const id = String(getCfg_(emailModeloSelKey_(t)) || "");
  if (!id || id === "padrao") return null;
  return emailModelosLer_().find((m) => m.id === id && m.tipo === t) || null;
}
// Assunto efetivo do modelo. Modelos antigos não têm "assunto": usam o assunto padrão.
function emailModeloAssunto_(m) {
  const a = String((m && m.assunto) || "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const tipo = m ? emailModeloTipoValido_(m.tipo) : "";
  return a || emailModeloAssuntoPadrao_(tipo || "aluno");
}
// Corpo variável efetivo do modelo. "corpo" é o nome antigo, mantido por compatibilidade.
function emailModeloCorpo_(m) {
  return String(
    (m && (m.corpoVariavel !== undefined ? m.corpoVariavel : m.corpo)) || "",
  );
}
function emailModeloAssuntoEmUso_(tipo) {
  const m = emailModeloEscolhido_(tipo);
  return m ? emailModeloAssunto_(m) : emailModeloAssuntoPadrao_(tipo);
}
function emailModeloCorpoEmUso_(tipo) {
  const m = emailModeloEscolhido_(tipo);
  return m ? emailModeloCorpo_(m) : emailModeloCorpoPadrao_(tipo);
}
function emailPerfilLabel_(role) {
  return role === "professor"
    ? "professor"
    : role === "coordenador_junior"
      ? "coordenador júnior"
      : role === "coordenador_cte"
        ? "coordenação do CTE"
        : "aluno";
}

function emailVarsSub_(s, v) {
  v = v || {};
  return String(s || "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (x, k) => {
    const key = String(k || "").toLowerCase();
    return Object.prototype.hasOwnProperty.call(v, key)
      ? String(v[key] == null ? "" : v[key])
      : "";
  });
}
function emailMarkdownParaHtml_(corpo, v) {
  v = v || {};
  const AZUL = "#1F3A93";
  const P = "margin:0 0 14px 0";
  const LISTA = "margin:0 0 14px 0;padding-left:20px";
  // Cada linha é escapada e só depois recebe negrito: nada escrito pelo utilizador
  // é interpretado como HTML.
  const inline = (s) => escapeHtml_(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const linhas = String(corpo || "")
    .replace(/\r/g, "")
    .split("\n");
  let out = "";
  let par = [];
  let lista = "";
  const fecharPar = () => {
    if (par.length) {
      out += '<p style="' + P + '">' + par.join("<br>") + "</p>";
      par = [];
    }
  };
  const fecharLista = () => {
    if (lista) {
      out += "</" + lista + ">";
      lista = "";
    }
  };
  linhas.forEach((linha) => {
    const t = linha.trim();
    // Uma linha em branco (mesmo só com espaços) separa parágrafos.
    if (!t) {
      fecharPar();
      fecharLista();
      return;
    }
    if (/^\{\{\s*nota\s*\}\}$/i.test(t) && !String(v.nota || "").trim()) {
      return;
    }
    if (
      /^\{\{\s*itens\s*\}\}$/i.test(t) &&
      Array.isArray(v.itensLista) &&
      v.itensLista.length
    ) {
      fecharPar();
      fecharLista();
      out +=
        '<ul style="' +
        LISTA +
        '">' +
        v.itensLista.map((item) => "<li>" + escapeHtml_(item) + "</li>").join("") +
        "</ul>";
      return;
    }
    let m = /^-\s+(.+)$/.exec(t);
    if (m) {
      fecharPar();
      if (lista !== "ul") {
        fecharLista();
        out += '<ul style="' + LISTA + '">';
        lista = "ul";
      }
      out += "<li>" + inline(m[1]) + "</li>";
      return;
    }
    m = /^\d+[.)]\s+(.+)$/.exec(t);
    if (m) {
      fecharPar();
      if (lista !== "ol") {
        fecharLista();
        out += '<ol style="' + LISTA + '">';
        lista = "ol";
      }
      out += "<li>" + inline(m[1]) + "</li>";
      return;
    }
    fecharLista();
    par.push(inline(t));
  });
  fecharPar();
  fecharLista();
  const linkEsc = escapeHtml_(v.link || "").replace(/"/g, "&quot;");
  return out.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (x, k) => {
    k = String(k || "").toLowerCase();
    if (k === "pin")
      return (
        "<span style=\"display:inline-block;font-size:34px;font-weight:bold;letter-spacing:8px;font-family:Consolas,'Courier New',monospace;color:" +
        AZUL +
        '">' +
        escapeHtml_(v.pin || "") +
        "</span>"
      );
    if (k === "link")
      return (
        '<a href="' +
        linkEsc +
        '" style="color:' +
        AZUL +
        '">' +
        escapeHtml_(v.link || "") +
        "</a>"
      );
    if (k === "nome" || k === "utilizador")
      return "<b>" + escapeHtml_(v[k] || "") + "</b>";
    return Object.prototype.hasOwnProperty.call(v, k)
      ? escapeHtml_(v[k] == null ? "" : v[k])
      : "";
  });
}
function emailWrapHtml_(inner) {
  return (
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;text-align:left">' +
    inner +
    "</div>"
  );
}
// Introdução fixa, já com os valores reais (ou de exemplo na pré-visualização).
function emailIntroHtml_(v) {
  v = v || {};
  const AZUL = "#1F3A93";
  return (
    '<p style="margin:0 0 14px 0">Olá, <b>' +
    escapeHtml_(v.nome || "") +
    "</b>!</p>" +
    '<p style="margin:0 0 14px 0">Foi criado o teu acesso ao <b>Inventário CTE (Centro Tecnológico Especializado · AgEÍlhavo)</b>.</p>' +
    '<p style="margin:0 0 6px 0">O teu PIN pessoal é:</p>' +
    "<p style=\"margin:0 0 6px 0;font-size:36px;line-height:1.2;font-weight:bold;letter-spacing:8px;font-family:Consolas,'Courier New',monospace;color:" +
    AZUL +
    '">' +
    escapeHtml_(v.pin || "") +
    "</p>" +
    '<p style="margin:0 0 18px 0;color:#6B7280">O PIN é pessoal — não o partilhes com ninguém.</p>'
  );
}
function emailExemploVars_(tipo) {
  const t = emailModeloTipoValido_(tipo) || "aluno";
  if (t === "atraso") {
    const linhas = [
      '2 un de "Multímetro digital" (Armário 1 — Eletrónica) — devia ter sido devolvido até 18/12/2026 17:00',
      '1 un de "Placa Arduino Uno" (Armário 2 — Robótica) — devia ter sido devolvido até 19/12/2026 10:00',
    ];
    return {
      nome: "Miguel Exemplo",
      itens: linhas.map((l) => "- " + l).join("\n"),
      itensLista: linhas,
      link: getAppUrl_(),
    };
  }
  if (t === "prazo_proximo") {
    const linhas = [
      '1 un de "Osciloscópio portátil" (Armário 1 — Eletrónica) — prazo termina 19/12/2026 17:00',
    ];
    return {
      nome: "Ana Exemplo",
      itens: linhas.map((l) => "- " + l).join("\n"),
      itensLista: linhas,
      link: getAppUrl_() + "?prof=1",
    };
  }
  if (t === "pedido_aceite") {
    return {
      nome: "Miguel Exemplo",
      item: "Placa Arduino Uno",
      valencia: "Armário 2 — Robótica",
      quantidade: "3",
      dias: "5",
      prazo: "24/12/2026 17:00",
      nota: "Nota do responsável: Levanta na bancada B antes da aula.",
    };
  }
  if (t === "pedido_recusado") {
    return {
      nome: "Miguel Exemplo",
      item: "Impressora 3D portátil",
      valencia: "FabLab — Impressão 3D",
      quantidade: "1",
      dias: "7",
      nota: "Nota do responsável: O equipamento vai estar reservado para exame nessa semana.",
    };
  }
  if (t === "danificado") {
    return {
      intro: "Foi assinalado como danificado ao ser devolvido:",
      item: "Multímetro digital",
      valencia: "Armário 1 — Eletrónica",
      sala: "Sala 2.04",
      quantidade: "1 un",
      utilizador: "Miguel Exemplo",
      perfil: "aluno",
      data: "19/12/2026 11:30",
      funcional: "Não (deixou de funcionar)",
      estado_curto: " (deixou de funcionar)",
      como: "Cabo da ponta de prova partido junto à ficha",
      ocorrencia: "Ao arrumar o cabo, a ficha soltou-se.",
    };
  }
  const prof = t === "professor";
  return {
    nome: prof ? "Ana Exemplo" : "Miguel Exemplo",
    pin: "4827",
    link: getAppUrl_() + (prof ? "?prof=1" : ""),
    perfil: prof ? "professor" : "aluno",
  };
}
// v = { nome, pin, link, perfil }, assunto opcional → { subject, text, html }
function emailPinRender_(corpoVariavel, v, assunto) {
  const env = emailPinEnvelope_();
  const extra = String(corpoVariavel || "")
    .replace(/\r/g, "")
    .trim();
  let html = emailIntroHtml_(v);
  if (extra) html += emailMarkdownParaHtml_(extra, v);
  html += emailAssinaturaHtml_();
  const texto =
    emailVarsSub_(env.intro, v) +
    (extra
      ? "\n\n" + emailVarsSub_(extra.replace(/\*\*(.+?)\*\*/g, "$1"), v)
      : "") +
    "\n\n--\n" +
    emailAssinaturaTexto_();
  const subject =
    emailVarsSub_(String(assunto || env.assunto), v)
      .replace(/[\r\n]+/g, " ")
      .trim() || env.assunto;
  return { subject: subject, text: texto, html: emailWrapHtml_(html) };
}
function emailAvisoRender_(tipo, corpoVariavel, v, assunto) {
  const t = emailModeloTipoValido_(tipo) || "atraso";
  v = v || {};
  const defAssunto = emailModeloAssuntoPadrao_(t);
  const corpoRaw =
    corpoVariavel !== undefined && corpoVariavel !== null
      ? String(corpoVariavel).replace(/\r/g, "").trim()
      : emailModeloCorpoPadrao_(t);
  const htmlBody = emailMarkdownParaHtml_(corpoRaw, v);
  const html = emailWrapHtml_(htmlBody + emailAssinaturaHtml_());
  const corpoPlano = corpoRaw
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => {
      const tr = l.trim();
      if (/^\{\{\s*nota\s*\}\}$/i.test(tr) && !String(v.nota || "").trim())
        return false;
      return true;
    })
    .join("\n")
    .replace(/\*\*(.+?)\*\*/g, "$1");
  const texto =
    emailVarsSub_(corpoPlano, v)
      .replace(/\n{3,}/g, "\n\n")
      .trim() +
    "\n\n--\n" +
    emailAssinaturaTexto_();
  const subject =
    emailVarsSub_(String(assunto || defAssunto), v)
      .replace(/[\r\n]+/g, " ")
      .trim() || emailVarsSub_(defAssunto, v);
  return { subject: subject, text: texto, html: html };
}
function emailPinCorpoEmUso_(tipo) {
  return emailModeloCorpoEmUso_(tipo);
}
function emailPinAssuntoEmUso_(tipo) {
  return emailModeloAssuntoEmUso_(tipo);
}
function emailModeloValidar_(m) {
  m = m || {};
  const tipo = emailModeloTipoValido_(m.tipo);
  const o = {
    id: String(m.id || "").trim(),
    nome: String(m.nome || "").trim(),
    tipo: tipo,
    assunto: String(
      m.assunto !== undefined
        ? m.assunto
        : emailModeloAssuntoPadrao_(tipo || "aluno"),
    )
      .replace(/[\r\n]+/g, " ")
      .trim(),
    corpoVariavel: String(
      m.corpoVariavel !== undefined ? m.corpoVariavel : m.corpo || "",
    )
      .replace(/\r/g, "")
      .trim(),
  };
  if (!o.tipo) return { error: "tipo_invalido" };
  if (!o.nome || o.nome.length > 60) return { error: "nome_invalido" };
  if (!o.assunto || o.assunto.length > 150)
    return { error: "assunto_invalido" };
  if (o.corpoVariavel.length > 5000) return { error: "corpo_invalido" };
  if (!emailEhPinTipo_(o.tipo) && !o.corpoVariavel)
    return { error: "corpo_invalido" };
  return { modelo: o };
}

function adminBroadcastDestinatarios_() {
  const seen = {};
  const list = [];
  let semEmail = 0;
  rowsToObjects_(sheet_(SHEETS.USER)).forEach((u) => {
    if (!isUserActive_(u)) return;
    const to = String(u.email || "").trim();
    if (!to || !isValidEmail_(to)) {
      semEmail++;
      return;
    }
    const key = to.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    list.push({ nome: u.nome, email: to, role: u.role, pinHash: u.pinHash });
  });
  return { list: list, semEmail: semEmail };
}
function emailQuota_() {
  try {
    return MailApp.getRemainingDailyQuota();
  } catch (e) {
    return null;
  }
}
function api_adminGetEmailModelos(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const modelos = emailModelosLer_().map((m) =>
    Object.assign({}, m, {
      assunto: emailModeloAssunto_(m),
      corpoVariavel: emailModeloCorpo_(m),
    }),
  );
  const selecoes = {};
  const padroes = {};
  const assuntosPadrao = {};
  EMAIL_MODELO_TIPOS.forEach((tipo) => {
    const id = String(getCfg_(emailModeloSelKey_(tipo)) || "");
    selecoes[tipo] =
      id && id !== "padrao" && modelos.some((m) => m.id === id && m.tipo === tipo)
        ? id
        : "padrao";
    padroes[tipo] = emailModeloCorpoPadrao_(tipo);
    assuntosPadrao[tipo] = emailModeloAssuntoPadrao_(tipo);
  });
  const env = emailPinEnvelope_();
  const exemplo = emailExemploVars_("aluno");
  return {
    ok: true,
    modelos: modelos,
    selAluno: selecoes.aluno,
    selProfessor: selecoes.professor,
    selecoes: selecoes,
    envelope: Object.assign({}, env, {
      introHtml: emailIntroHtml_(exemplo),
      assinaturaHtml: emailAssinaturaHtml_(),
    }),
    assinatura: emailAssinaturaTexto_(),
    assinaturaPadrao: EMAIL_PIN_ASSINATURA,
    padroes: padroes,
    assuntosPadrao: assuntosPadrao,
    max: EMAIL_MODELOS_MAX,
  };
}
function api_adminSaveEmailModelo(token, modelo) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  // Compatibilidade: um cliente antigo não envia "assunto". Nesse caso preserva
  // o assunto já guardado do modelo; se for novo, usa o assunto padrão.
  if (modelo && modelo.id && modelo.assunto === undefined) {
    const existente = emailModelosLer_().find(
      (x) => x.id === String(modelo.id),
    );
    if (existente)
      modelo = Object.assign({}, modelo, {
        assunto: emailModeloAssunto_(existente),
      });
  }
  const v = emailModeloValidar_(modelo);
  if (v.error) return { ok: false, error: v.error };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const lista = emailModelosLer_();
    const m = v.modelo;
    if (m.id) {
      const idx = lista.findIndex((x) => x.id === m.id);
      if (idx === -1) return { ok: false, error: "nao_encontrado" };
      m.tipo = lista[idx].tipo;
      lista[idx] = m;
    } else {
      if (lista.length >= EMAIL_MODELOS_MAX)
        return { ok: false, error: "limite_modelos" };
      m.id = "m" + Utilities.getUuid().replace(/-/g, "").slice(0, 10);
      lista.push(m);
    }
    emailModelosGravar_(lista);
    return { ok: true, id: m.id };
  } finally {
    lock.releaseLock();
  }
}
function api_adminDeleteEmailModelo(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  id = String(id || "");
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const lista = emailModelosLer_();
    const m = lista.find((x) => x.id === id);
    if (!m) return { ok: false, error: "nao_encontrado" };
    emailModelosGravar_(lista.filter((x) => x.id !== id));
    EMAIL_MODELO_TIPOS.forEach((t) => {
      if (String(getCfg_(emailModeloSelKey_(t)) || "") === id)
        setCfg_(emailModeloSelKey_(t), "padrao");
    });
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
function api_adminSelectEmailModelo(token, tipo, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const t = emailModeloTipoValido_(tipo);
  if (!t) return { ok: false, error: "tipo_invalido" };
  id = String(id || "padrao");
  if (
    id !== "padrao" &&
    !emailModelosLer_().some((m) => m.id === id && m.tipo === t)
  )
    return { ok: false, error: "nao_encontrado" };
  setCfg_(emailModeloSelKey_(t), id);
  return { ok: true };
}
function api_adminPreviewEmailModelo(token, modelo) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const tipo = emailModeloTipoValido_(modelo && modelo.tipo) || "aluno";
  let assunto;
  if (modelo && modelo.assunto !== undefined) {
    assunto = String(modelo.assunto || "")
      .replace(/[\r\n]+/g, " ")
      .trim();
    if (!assunto || assunto.length > 150)
      return { ok: false, error: "assunto_invalido" };
  } else {
    assunto = emailModeloAssuntoEmUso_(tipo);
  }
  let extra = "";
  if (
    modelo &&
    (modelo.corpoVariavel !== undefined || modelo.corpo !== undefined)
  ) {
    extra = String(
      modelo.corpoVariavel !== undefined
        ? modelo.corpoVariavel
        : modelo.corpo || "",
    )
      .replace(/\r/g, "")
      .trim();
    if (extra.length > 5000) return { ok: false, error: "corpo_invalido" };
    if (!emailEhPinTipo_(tipo) && !extra)
      return { ok: false, error: "corpo_invalido" };
  } else {
    extra = emailModeloCorpoEmUso_(tipo);
  }
  const exVars = emailExemploVars_(tipo);
  const r = emailEhPinTipo_(tipo)
    ? emailPinRender_(extra, exVars, assunto)
    : emailAvisoRender_(tipo, extra, exVars, assunto);
  return {
    ok: true,
    rev: CODE_REV,
    assunto: r.subject,
    html: r.html,
    text: r.text,
  };
}
/* ===================== COMUNICADOS GERAIS POR E-MAIL ===================== */
// Módulo INDEPENDENTE dos modelos de e-mail do PIN (alunos/professores).
// Um comunicado tem três partes editáveis — assunto, introdução e corpo — e uma
// assinatura institucional FIXA, acrescentada sempre no fim (a mesma dos modelos).
//
// Destinatários: utilizadores ATIVOS com e-mail válido na folha "Utilizadores"
// (fonte oficial, a mesma de adminBroadcastDestinatarios_()). Envio por MailApp com
// todos os destinatários em BCC, em lotes. Os endereços nunca saem daqui: nem para a
// interface, nem para o registo de avisos, nem para mensagens de erro.
const COMUNICADO_MAX_ASSUNTO = 150;
const COMUNICADO_MAX_INTRO = 1000;
const COMUNICADO_MAX_CORPO = 20000;
const COMUNICADO_BCC_POR_LOTE = 40; // destinatários por mensagem (limite prudente do serviço)
const COMUNICADO_MAX_LOTES = 100; // trava de segurança: 40 x 100 = 4000 destinatários
const COMUNICADO_DEDUPE_SEC = 3600; // impede reenvios duplicados do mesmo pedido (1 h, também na reserva durável)
// Grupos de destinatários que o painel pode ligar/desligar. 'coordenador_cte' entra
// para que a coordenação não fique inalcançável quando se usam filtros.
const COMUNICADO_GRUPOS = [
  { role: "aluno", nome: "Alunos" },
  { role: "professor", nome: "Professores" },
  { role: "coordenador_junior", nome: "Coordenadores júnior" },
  { role: "coordenador_cte", nome: "Coordenação CTE" },
];

// Valida e normaliza os três campos editáveis. Devolve { error } ou os valores limpos.
function comunicadoValidar_(assunto, intro, corpo) {
  const a = String(assunto || "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const i = String(intro || "")
    .replace(/\r/g, "")
    .trim();
  const c = String(corpo || "")
    .replace(/\r/g, "")
    .trim();
  if (!a || a.length > COMUNICADO_MAX_ASSUNTO)
    return { error: "assunto_invalido" };
  if (!i || i.length > COMUNICADO_MAX_INTRO) return { error: "intro_invalida" };
  if (!c || c.length > COMUNICADO_MAX_CORPO) return { error: "corpo_invalido" };
  return { assunto: a, intro: i, corpo: c };
}

// Endereço utilizável num campo BCC: sem espaços, vírgulas, ponto e vírgulas ou <>.
function comunicadoEmailValido_(e) {
  const s = String(e || "").trim();
  return (
    s.length > 3 &&
    s.length <= 254 &&
    /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s)
  );
}

// Normaliza o filtro recebido do cliente: grupos conhecidos, listas de ids limpas,
// sem duplicados e com limites. Sem filtro = todos os grupos (compatível com clientes antigos).
function comunicadoFiltroNormalizar_(filtro) {
  const f = filtro && typeof filtro === "object" ? filtro : {};
  const permitidos = {};
  COMUNICADO_GRUPOS.forEach((g) => {
    permitidos[g.role] = true;
  });
  const grupos = Array.isArray(f.grupos)
    ? f.grupos.map((g) => String(g || "")).filter((g) => permitidos[g])
    : Object.keys(permitidos);
  const limparLista = (arr) => {
    const out = [],
      vistos = {};
    (Array.isArray(arr) ? arr : []).forEach((id) => {
      const s = String(id || "").trim();
      if (!s || s.length > 100 || vistos[s]) return;
      vistos[s] = true;
      out.push(s);
    });
    return out.slice(0, 5000);
  };
  return {
    grupos: grupos,
    incluir: limparLista(f.incluir),
    excluir: limparLista(f.excluir),
  };
}

// Base de destinatários: fonte oficial (folha Utilizadores), só ativos, só e-mail válido,
// sem duplicados (comparação sem distinguir maiúsculas/minúsculas).
function comunicadoBase_() {
  const base = adminBroadcastDestinatarios_(); // já aplica ativo + isValidEmail_ + dedupe
  const vistos = {};
  const list = [];
  base.list.forEach((u) => {
    const email = String(u.email || "").trim();
    if (!comunicadoEmailValido_(email)) return;
    const chave = email.toLowerCase();
    if (vistos[chave]) return;
    vistos[chave] = true;
    list.push({
      id: String(u.pinHash || ""),
      nome: String(u.nome || ""),
      role: String(u.role || ""),
      email: email,
    });
  });
  // Contagem de ativos sem email utilizável (inclui os que a validação estrita rejeita).
  let semEmail = 0;
  rowsToObjects_(sheet_(SHEETS.USER)).forEach((u) => {
    if (
      isUserActive_(u) &&
      !comunicadoEmailValido_(String(u.email || "").trim())
    )
      semEmail++;
  });
  return { list: list, semEmail: semEmail };
}

// Aplica o filtro: grupo ligado OU pessoa escolhida; uma exclusão explícita manda sempre.
function comunicadoDestinatarios_(filtro) {
  const f = comunicadoFiltroNormalizar_(filtro);
  const grupos = {},
    incluir = {},
    excluir = {};
  f.grupos.forEach((g) => {
    grupos[g] = true;
  });
  f.incluir.forEach((id) => {
    incluir[id] = true;
  });
  f.excluir.forEach((id) => {
    excluir[id] = true;
  });
  const base = comunicadoBase_();
  const list = base.list.filter((u) => {
    if (u.id && excluir[u.id]) return false;
    if (grupos[u.role]) return true;
    return !!(u.id && incluir[u.id]);
  });
  return { list: list, semEmail: base.semEmail };
}

function comunicadoLotes_(list) {
  const lotes = [];
  for (let i = 0; i < list.length; i += COMUNICADO_BCC_POR_LOTE) {
    lotes.push(list.slice(i, i + COMUNICADO_BCC_POR_LOTE));
  }
  return lotes;
}

// Escapa texto para HTML (inclui aspas, porque também é usado em atributos).
function comunicadoEscapar_(s) {
  return escapeHtml_(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// Só http(s) e mailto: nada de javascript:, data: ou outras esquemas perigosos.
function comunicadoUrlSegura_(url) {
  const u = String(url || "").trim();
  return /^(https?:\/\/|mailto:)/i.test(u) ? u : "";
}
// Formatação inline segura: **negrito**, _itálico_ e [texto](url) ou URL solta.
// Todo o texto é escapado antes de receber tags: nada escrito pelo utilizador é
// interpretado como HTML ou código.
function comunicadoInline_(texto) {
  const s = String(texto || "");
  const AZUL = "#1F3A93";
  const re =
    /\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)|(https?:\/\/[^\s<>()]+)|\*\*([^*\n]{1,400})\*\*|(^|[^\w])_([^_\n]{1,400})_(?=[^\w]|$)/g;
  let out = "",
    last = 0,
    m;
  while ((m = re.exec(s)) !== null) {
    out += comunicadoEscapar_(s.slice(last, m.index));
    if (m[1] !== undefined) {
      const href = comunicadoUrlSegura_(m[2]);
      out += href
        ? '<a href="' +
          comunicadoEscapar_(href) +
          '" target="_blank" rel="noopener noreferrer" style="color:' +
          AZUL +
          '">' +
          comunicadoEscapar_(m[1]) +
          "</a>"
        : comunicadoEscapar_(m[0]);
    } else if (m[3] !== undefined) {
      // A pontuação final da frase não faz parte do endereço.
      let url = m[3],
        cauda = "";
      const fim = /[.,;:!?]+$/.exec(url);
      if (fim) {
        cauda = fim[0];
        url = url.slice(0, url.length - cauda.length);
      }
      out +=
        '<a href="' +
        comunicadoEscapar_(url) +
        '" target="_blank" rel="noopener noreferrer" style="color:' +
        AZUL +
        '">' +
        comunicadoEscapar_(url) +
        "</a>" +
        comunicadoEscapar_(cauda);
    } else if (m[4] !== undefined) {
      out += "<b>" + comunicadoEscapar_(m[4]) + "</b>";
    } else if (m[5] !== undefined) {
      out +=
        comunicadoEscapar_(m[5]) + "<i>" + comunicadoEscapar_(m[6]) + "</i>";
    }
    last = m.index + m[0].length;
  }
  return out + comunicadoEscapar_(s.slice(last));
}
// Blocos: parágrafos (linhas em branco), listas com marcadores (- ou •) e listas numeradas.
function comunicadoBlocosHtml_(texto) {
  const P = "margin:0 0 14px 0";
  const LISTA = "margin:0 0 14px 0;padding-left:20px";
  const linhas = String(texto || "")
    .replace(/\r/g, "")
    .split("\n");
  let out = "";
  let par = [];
  let lista = "";
  const fecharPar = () => {
    if (par.length) {
      out += '<p style="' + P + '">' + par.join("<br>") + "</p>";
      par = [];
    }
  };
  const fecharLista = () => {
    if (lista) {
      out += "</" + lista + ">";
      lista = "";
    }
  };
  linhas.forEach((linha) => {
    const t = linha.trim();
    if (!t) {
      fecharPar();
      fecharLista();
      return;
    }
    let m = /^[-*\u2022]\s+(.+)$/.exec(t);
    if (m) {
      fecharPar();
      if (lista !== "ul") {
        fecharLista();
        out += '<ul style="' + LISTA + '">';
        lista = "ul";
      }
      out += "<li>" + comunicadoInline_(m[1]) + "</li>";
      return;
    }
    m = /^\d+[.)]\s+(.+)$/.exec(t);
    if (m) {
      fecharPar();
      if (lista !== "ol") {
        fecharLista();
        out += '<ol style="' + LISTA + '">';
        lista = "ol";
      }
      out += "<li>" + comunicadoInline_(m[1]) + "</li>";
      return;
    }
    fecharLista();
    par.push(comunicadoInline_(t));
  });
  fecharPar();
  fecharLista();
  return out;
}
// Versão em texto simples (alternativa para clientes que não mostram HTML).
function comunicadoTextoPlano_(texto) {
  const linhas = String(texto || "")
    .replace(/\r/g, "")
    .split("\n");
  const out = [];
  linhas.forEach((linha) => {
    let t = linha.replace(/[ \t]+$/, "");
    if (!t.trim()) {
      out.push("");
      return;
    }
    t = t.replace(
      /\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g,
      (x, txt, url) => txt + " (" + url + ")",
    );
    t = t.replace(/\*\*([^*\n]{1,400})\*\*/g, "$1");
    t = t.replace(
      /(^|[^\w])_([^_\n]{1,400})_(?=[^\w]|$)/g,
      (x, pre, it) => pre + it,
    );
    out.push(t);
  });
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
// Constrói o e-mail final. A MESMA função serve a pré-visualização e o envio,
// por isso o que se vê é exatamente o que é enviado (incluindo a assinatura fixa).
function comunicadoRender_(assunto, intro, corpo) {
  const RODAPE_COM =
    "Recebeste este comunicado por teres acesso ao Inventário CTE. Para deixares de receber comunicados, escreve para [EMAIL].";
  const html = emailWrapHtml_(
    comunicadoBlocosHtml_(intro) +
      comunicadoBlocosHtml_(corpo) +
      emailAssinaturaHtml_() +
      '<p style="margin:14px 0 0 0;color:#8A8F98;font-size:12px">' +
      escapeHtml_(RODAPE_COM) +
      "</p>",
  );
  const texto =
    comunicadoTextoPlano_(intro) +
    "\n\n" +
    comunicadoTextoPlano_(corpo) +
    "\n\n--\n" +
    emailAssinaturaTexto_() +
    "\n\n" +
    RODAPE_COM;
  return { assunto: assunto, text: texto, html: html };
}
// Quando o serviço exige um destinatário em "Para": usa a conta que executa a aplicação
// (a mesma que já envia os e-mails do projeto). Não inventa endereços e não expõe ninguém.
function comunicadoRemetente_() {
  const tentar = (f) => {
    try {
      const e = String(f() || "").trim();
      return comunicadoEmailValido_(e) ? e : "";
    } catch (err) {
      return "";
    }
  };
  const conta =
    tentar(() => Session.getEffectiveUser().getEmail()) ||
    tentar(() => Session.getActiveUser().getEmail());
  if (conta) return conta;
  const chaves = ["emailPedidos", "emailStockBaixo", "emailDanificado"];
  for (let i = 0; i < chaves.length; i++) {
    const e = String(getCfg_(chaves[i]) || "").trim();
    if (comunicadoEmailValido_(e)) return e;
  }
  return "";
}
// Remove endereços de textos de erro/registo: nunca expor destinatários.
function comunicadoSemEnderecos_(texto) {
  return String(texto == null ? "" : texto).replace(
    /[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+/g,
    "(endereço oculto)",
  );
}
// Descrição legível dos destinatários selecionados (sem endereços nem nomes individuais em massa).
function comunicadoGruposLabel_(f) {
  f = comunicadoFiltroNormalizar_(f);
  const todosGrupos = COMUNICADO_GRUPOS.map((g) => g.role);
  const semExcecoes = !f.incluir.length && !f.excluir.length;
  if (
    semExcecoes &&
    todosGrupos.every((r) => f.grupos.indexOf(r) !== -1)
  ) {
    return "Todos os utilizadores";
  }
  const nomes = f.grupos.map((r) => {
    const g = COMUNICADO_GRUPOS.find((x) => x.role === r);
    return g ? g.nome : r;
  });
  const partes = [];
  if (nomes.length) partes.push(nomes.join(", "));
  if (f.incluir.length)
    partes.push("+" + f.incluir.length + " específico(s)");
  if (f.excluir.length)
    partes.push("-" + f.excluir.length + " excluído(s)");
  return partes.length ? partes.join(" · ") : "Seleção personalizada";
}
function comunicadoHistoricoLer_() {
  const rows = rowsToObjects_(sheet_(SHEETS.COM));
  return rows
    .map((r) => ({
      id: String(r.id || ""),
      criadoEm: String(r.criadoEm || ""),
      agendadoPara: String(r.agendadoPara || ""),
      enviadoEm: String(r.enviadoEm || ""),
      assunto: String(r.assunto || ""),
      intro: String(r.intro || ""),
      corpo: String(r.corpo || ""),
      gruposLabel: String(r.gruposLabel || ""),
      destinatarios: Number(r.destinatarios) || 0,
      enviados: Number(r.enviados) || 0,
      falhados: Number(r.falhados) || 0,
      estado: String(r.estado || ""),
      erro: comunicadoSemEnderecos_(r.erro || ""),
    }))
    .filter((r) => r.id)
    .sort((a, b) => {
      const da = b.enviadoEm || b.agendadoPara || b.criadoEm || "";
      const db = a.enviadoEm || a.agendadoPara || a.criadoEm || "";
      return da.localeCompare(db);
    })
    .slice(0, 80);
}
function comunicadoHistoricoRegistar_(reg) {
  const sh = sheet_(SHEETS.COM);
  const id = reg.id || newId_();
  sh.appendRow([
    id,
    reg.criadoEm || nowIso_(),
    reg.agendadoPara || "",
    reg.enviadoEm || "",
    reg.assunto || "",
    reg.intro || "",
    reg.corpo || "",
    reg.filtroJson || "",
    reg.gruposLabel || "",
    Number(reg.destinatarios) || 0,
    Number(reg.enviados) || 0,
    Number(reg.falhados) || 0,
    reg.estado || "",
    comunicadoSemEnderecos_(reg.erro || ""),
  ]);
  SpreadsheetApp.flush();
  return id;
}
// Um lote = uma mensagem com todos os destinatários em BCC.
function comunicadoEnviarLote_(para, bcc, assunto, texto, html) {
  try {
    const msg = {
      to: para,
      subject: assunto,
      body: texto,
      name: EMAIL_SENDER_NAME,
    };
    if (bcc && bcc.length) msg.bcc = bcc.join(",");
    if (html) msg.htmlBody = html;
    MailApp.sendEmail(msg);
    logNotification_(
      "comunicado",
      "(destinatários em BCC)",
      "enviado",
      "lote com " + (bcc ? bcc.length : 0) + " destinatário(s) em BCC",
    );
    return { ok: true };
  } catch (e) {
    const detalhe = comunicadoSemEnderecos_(e && e.message ? e.message : e);
    logNotification_(
      "comunicado",
      "(destinatários em BCC)",
      "erro",
      "lote com " + (bcc ? bcc.length : 0) + " destinatário(s): " + detalhe,
    );
    return { ok: false, error: detalhe };
  }
}
function comunicadoEnviarCore_(v, dest) {
  const previstos = dest.list.length;
  const quotaInicial = emailQuota_();
  if (quotaInicial !== null && quotaInicial <= 0) {
    return {
      ok: false,
      error: "quota_esgotada",
      previstos: previstos,
      quota: 0,
    };
  }
  const r = comunicadoRender_(v.assunto, v.intro, v.corpo);
  const lotes = comunicadoLotes_(dest.list);
  const remetente = comunicadoRemetente_();
  let enviados = 0,
    falhados = 0,
    interrompidos = 0,
    lotesOk = 0,
    lotesFalhados = 0,
    ultimoErro = "";
  let quota = quotaInicial;
  const t0 = Date.now();

  for (let i = 0; i < lotes.length; i++) {
    const lote = lotes[i];
    if (Date.now() - t0 > 270000 || (quota !== null && quota < lote.length)) {
      for (let j = i; j < lotes.length; j++) interrompidos += lotes[j].length;
      break;
    }
    let para = remetente;
    let bcc = lote.map((u) => u.email);
    if (!para) {
      para = bcc[0];
      bcc = bcc.slice(1);
    }
    const s = comunicadoEnviarLote_(para, bcc, r.assunto, r.text, r.html);
    if (s.ok) {
      enviados += lote.length;
      lotesOk++;
    } else {
      falhados += lote.length;
      lotesFalhados++;
      if (!ultimoErro && s.error) ultimoErro = s.error;
    }
    if (quota !== null)
      quota = Math.max(0, quota - lote.length - (remetente ? 1 : 0));
    Utilities.sleep(250);
  }

  const estado =
    falhados || interrompidos ? (enviados ? "parcial" : "falhou") : "aceite";
  return {
    ok: true,
    estado: estado,
    previstos: previstos,
    enviados: enviados,
    falhados: falhados,
    interrompidos: interrompidos,
    lotes: lotes.length,
    lotesOk: lotesOk,
    lotesFalhados: lotesFalhados,
    semEmail: dest.semEmail,
    quota: emailQuota_(),
    pedidoAceite: enviados > 0,
    entregaConfirmada: false,
    erro: ultimoErro,
  };
}
function comunicadoChaveEnvio_(envioId, v, f) {
  let id = String(envioId || "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 60);
  if (!id)
    id = hash_(
      v.assunto +
        "\n" +
        v.intro +
        "\n" +
        v.corpo +
        "\n" +
        JSON.stringify(f || {}),
    ).slice(0, 40);
  return "comunicado_e_" + id;
}
function comunicadoRespostaGuardada_(cache, chave) {
  const raw = lerDuravel_(chave);
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    if (r && r.ok) {
      r.duplicado = true;
      return r;
    }
  } catch (e) {
    /* registo inválido: segue o envio */
  }
  return null;
}

// Contagem de destinatários e informação de apoio ao editor (nunca devolve endereços).
function api_adminComunicadoInfo(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const base = comunicadoBase_();
  const n = base.list.length;
  const sig = emailAssinaturaTexto_();
  return {
    ok: true,
    destinatarios: n,
    semEmail: base.semEmail,
    lotes: n ? Math.ceil(n / COMUNICADO_BCC_POR_LOTE) : 0,
    loteMax: COMUNICADO_BCC_POR_LOTE,
    quota: emailQuota_(),
    triggers: triggerStatus_(),
    tz: Session.getScriptTimeZone(),
    limites: {
      assunto: COMUNICADO_MAX_ASSUNTO,
      intro: COMUNICADO_MAX_INTRO,
      corpo: COMUNICADO_MAX_CORPO,
    },
    assinatura: sig.split("\n"),
    assinaturaTexto: sig,
    assinaturaHtml: emailAssinaturaHtml_(),
    historico: comunicadoHistoricoLer_(),
    // Para o filtro da interface: contagens por grupo e nomes (nunca endereços).
    grupos: COMUNICADO_GRUPOS.map((g) => ({
      role: g.role,
      nome: g.nome,
      total: base.list.filter((u) => u.role === g.role).length,
    })),
    pessoas: base.list
      .map((u) => ({ id: u.id, nome: u.nome, role: u.role }))
      .sort((a, b) => {
        const ra = COMUNICADO_GRUPOS.findIndex((g) => g.role === a.role);
        const rb = COMUNICADO_GRUPOS.findIndex((g) => g.role === b.role);
        if (ra !== rb) return ra - rb;
        return String(a.nome).localeCompare(String(b.nome), "pt");
      }),
  };
}

function api_adminComunicadoHistorico(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return {
    ok: true,
    historico: comunicadoHistoricoLer_(),
    triggers: triggerStatus_(),
    tz: Session.getScriptTimeZone(),
  };
}

// Contagem exata para um filtro (usada na confirmação, imediatamente antes do envio).
function api_adminComunicadoContagem(token, filtro) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const dest = comunicadoDestinatarios_(filtro);
  const n = dest.list.length;
  return {
    ok: true,
    destinatarios: n,
    lotes: n ? Math.ceil(n / COMUNICADO_BCC_POR_LOTE) : 0,
    loteMax: COMUNICADO_BCC_POR_LOTE,
    semEmail: dest.semEmail,
  };
}
// Pré-visualização: não envia e-mails nem altera dados.
function api_adminPreviewComunicado(token, assunto, intro, corpo, filtro) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const v = comunicadoValidar_(assunto, intro, corpo);
  if (v.error) return { ok: false, error: v.error };
  const r = comunicadoRender_(v.assunto, v.intro, v.corpo);
  return {
    ok: true,
    rev: CODE_REV,
    assunto: r.assunto,
    html: r.html,
    destinatarios: comunicadoDestinatarios_(filtro).list.length,
  };
}
// Envio real: todos os destinatários em BCC, em lotes, com bloqueio e anti-duplicação.
function api_adminSendComunicado(
  token,
  assunto,
  intro,
  corpo,
  envioId,
  filtro,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const v = comunicadoValidar_(assunto, intro, corpo);
  if (v.error) return { ok: false, error: v.error };

  const f = comunicadoFiltroNormalizar_(filtro);
  const dest = comunicadoDestinatarios_(f);
  const previstos = dest.list.length;
  if (!previstos) return { ok: false, error: "sem_destinatarios" };
  if (Math.ceil(previstos / COMUNICADO_BCC_POR_LOTE) > COMUNICADO_MAX_LOTES) {
    return { ok: false, error: "demasiados_destinatarios" };
  }

  const cache = CacheService.getScriptCache();
  const chave = comunicadoChaveEnvio_(envioId, v, f);
  const anterior = comunicadoRespostaGuardada_(cache, chave);
  if (anterior) return anterior;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000))
    return { ok: false, error: "ocupado", previstos: previstos };
  try {
    // Segundo teste, já com o bloqueio: dois cliques simultâneos não enviam duas vezes.
    const repetido = comunicadoRespostaGuardada_(cache, chave);
    if (repetido) return repetido;

    const resposta = comunicadoEnviarCore_(v, dest);
    if (!resposta.ok) return resposta;

    const gruposLabel = comunicadoGruposLabel_(f);
    comunicadoHistoricoRegistar_({
      criadoEm: nowIso_(),
      agendadoPara: "",
      enviadoEm: nowIso_(),
      assunto: v.assunto,
      intro: v.intro,
      corpo: v.corpo,
      filtroJson: JSON.stringify(f),
      gruposLabel: gruposLabel,
      destinatarios: previstos,
      enviados: resposta.enviados,
      falhados: resposta.falhados + resposta.interrompidos,
      estado: resposta.estado,
      erro: resposta.erro || "",
    });
    delete resposta.erro;
    guardarDuravel_(chave, JSON.stringify(resposta), COMUNICADO_DEDUPE_SEC);
    return resposta;
  } finally {
    lock.releaseLock();
  }
}

function api_adminScheduleComunicado(
  token,
  assunto,
  intro,
  corpo,
  agendadoPara,
  filtro,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const v = comunicadoValidar_(assunto, intro, corpo);
  if (v.error) return { ok: false, error: v.error };
  const dt = new Date(String(agendadoPara || "").trim());
  const ts = dt.getTime();
  if (isNaN(ts)) return { ok: false, error: "data_invalida" };
  const nowTs = Date.now();
  if (ts < nowTs - 2 * 60 * 1000)
    return { ok: false, error: "data_no_passado" };
  if (ts > nowTs + 366 * 86400000)
    return { ok: false, error: "data_muito_distante" };

  const f = comunicadoFiltroNormalizar_(filtro);
  const dest = comunicadoDestinatarios_(f);
  const previstos = dest.list.length;
  if (!previstos) return { ok: false, error: "sem_destinatarios" };
  if (Math.ceil(previstos / COMUNICADO_BCC_POR_LOTE) > COMUNICADO_MAX_LOTES) {
    return { ok: false, error: "demasiados_destinatarios" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const gruposLabel = comunicadoGruposLabel_(f);
    const id = comunicadoHistoricoRegistar_({
      criadoEm: nowIso_(),
      agendadoPara: dt.toISOString(),
      enviadoEm: "",
      assunto: v.assunto,
      intro: v.intro,
      corpo: v.corpo,
      filtroJson: JSON.stringify(f),
      gruposLabel: gruposLabel,
      destinatarios: previstos,
      enviados: 0,
      falhados: 0,
      estado: "agendado",
      erro: "",
    });
    return {
      ok: true,
      id: id,
      agendadoPara: dt.toISOString(),
      destinatarios: previstos,
      gruposLabel: gruposLabel,
      triggers: triggerStatus_(),
      historico: comunicadoHistoricoLer_(),
    };
  } finally {
    lock.releaseLock();
  }
}

function api_adminCancelComunicadoAgendado(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  id = String(id || "").trim();
  if (!id) return { ok: false, error: "nao_encontrado" };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = sheet_(SHEETS.COM);
    const row = rowsToObjects_(sh).find((r) => r.id === id);
    if (!row) return { ok: false, error: "nao_encontrado" };
    if (row.estado !== "agendado")
      return { ok: false, error: "ja_processado" };
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const estCol = headers.indexOf("estado") + 1;
    if (estCol > 0) sh.getRange(row._row, estCol).setValue("cancelado");
    SpreadsheetApp.flush();
    return { ok: true, historico: comunicadoHistoricoLer_() };
  } finally {
    lock.releaseLock();
  }
}

function comunicadoTickAgendados_(now) {
  const nowTs = now.getTime();
  const sh = sheet_(SHEETS.COM);
  const dueIds = [];
  rowsToObjects_(sh).forEach((r) => {
    if (r.estado !== "agendado") return;
    const t = new Date(r.agendadoPara).getTime();
    if (!isNaN(t) && t <= nowTs) dueIds.push(r.id);
  });
  if (!dueIds.length) return 0;

  let processados = 0;
  dueIds.forEach((id) => {
    let claimed = null;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return;
    try {
      const rows = rowsToObjects_(sh);
      const r = rows.find((x) => x.id === id && x.estado === "agendado");
      if (!r) return;
      const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      const setCol = (col, v) => {
        const c = headers.indexOf(col) + 1;
        if (c > 0) sh.getRange(r._row, c).setValue(v);
      };
      setCol("estado", "a_enviar");
      SpreadsheetApp.flush();
      claimed = r;
    } finally {
      lock.releaseLock();
    }
    if (!claimed) return;

    let resFinal = null;
    let errTxt = "";
    let previstos = 0;
    try {
      const v = comunicadoValidar_(
        claimed.assunto,
        claimed.intro,
        claimed.corpo,
      );
      if (v.error) {
        errTxt = v.error;
      } else {
        let filtroObj = {};
        try {
          filtroObj = claimed.filtroJson ? JSON.parse(claimed.filtroJson) : {};
        } catch (e) {
          filtroObj = {};
        }
        const f = comunicadoFiltroNormalizar_(filtroObj);
        const dest = comunicadoDestinatarios_(f);
        previstos = dest.list.length;
        if (!previstos) {
          errTxt = "sem_destinatarios";
        } else {
          resFinal = comunicadoEnviarCore_(v, dest);
          if (!resFinal.ok) errTxt = resFinal.error || "erro_envio";
        }
      }
    } catch (err) {
      errTxt = comunicadoSemEnderecos_(err && err.message ? err.message : err);
    }

    const lockFin = LockService.getScriptLock();
    lockFin.waitLock(10000);
    try {
      const r = rowsToObjects_(sh).find((x) => x.id === id);
      if (r) {
        const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
        const setCol = (col, val) => {
          const c = headers.indexOf(col) + 1;
          if (c > 0) sh.getRange(r._row, c).setValue(val);
        };
        setCol("enviadoEm", nowIso_());
        if (resFinal && resFinal.ok) {
          setCol("destinatarios", resFinal.previstos);
          setCol("enviados", resFinal.enviados);
          setCol(
            "falhados",
            (resFinal.falhados || 0) + (resFinal.interrompidos || 0),
          );
          setCol("estado", resFinal.estado);
          setCol("erro", comunicadoSemEnderecos_(resFinal.erro || ""));
        } else {
          setCol("destinatarios", previstos);
          setCol("enviados", 0);
          setCol("falhados", previstos);
          setCol("estado", "falhou");
          setCol("erro", comunicadoSemEnderecos_(errTxt));
        }
        SpreadsheetApp.flush();
      }
    } finally {
      lockFin.releaseLock();
    }
    processados++;
  });
  return processados;
}

// Professor e Coordenação CTE têm os mesmos poderes de professor.
function isProfRole_(r) {
  return r === "professor" || r === "coordenador_cte";
}

function sendPinEmail_(to, nome, pin, role) {
  const tipo = isProfRole_(role) ? "professor" : "aluno";
  const link = tipo === "professor" ? getAppUrl_() + "?prof=1" : getAppUrl_();
  const m = emailModeloEscolhido_(tipo);
  const corpo = m ? emailModeloCorpo_(m) : emailPinCorpoPadrao_(tipo);
  const assunto = m ? emailModeloAssunto_(m) : EMAIL_PIN_ASSUNTO;
  const r = emailPinRender_(
    corpo,
    {
      nome: nome,
      pin: pin,
      link: link,
      perfil: emailPerfilLabel_(role),
    },
    assunto,
  );
  return sendNotification_("pin", to, r.subject, r.text, r.html);
}

// O PIN é gerado automaticamente. (O parâmetro "pin" só existe por compatibilidade:
// se vier vazio — o caso normal — é gerado um novo.) Se for indicado um email,
// o PIN é enviado automaticamente para esse endereço.
function api_adminCreateUser(token, pin, nome, role, email) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  nome = safeText_(nome, 120);
  email = String(email || "").trim();
  if (!nome || !isRoleValido_(role))
    return { ok: false, error: "campos_em_falta" };
  if (email && !isValidEmail_(email))
    return { ok: false, error: "email_invalido" };

  // Ler os PINs existentes, escolher um livre e gravar têm de ser atómicos: dois
  // administradores a criar ao mesmo tempo não podem receber o mesmo PIN.
  const criado = withStockLock_(function () {
    const sh = sheet_(SHEETS.USER);
    const used = pinsUsados_(rowsToObjects_(sh));

    let finalPin;
    if (pin) {
      if (!/^[0-9]{4,8}$/.test(String(pin)))
        return { ok: false, error: "pin_formato" };
      finalPin = String(pin);
      // Compara o hash E o texto: cobre registos antigos com hash em falta/errado.
      if (used.hashes[hashPin_(finalPin)] || used.plain[pinText_(finalPin)])
        return { ok: false, error: "pin_em_uso" };
    } else {
      finalPin = generateUniquePin_(used.hashes, null, used.plain);
      if (!finalPin) return { ok: false, error: "sem_pin_livre" };
    }

    const h = hashPin_(finalPin);
    // escreve por nome de coluna, para não depender da ordem das colunas na folha
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const vals = {
      pinHash: h,
      pin: finalPin,
      nome: nome,
      role: role,
      criadoEm: nowIso_(),
      email: email,
      ativo: "sim",
    };
    sh.appendRow(headers.map((k) => (vals[k] !== undefined ? vals[k] : "")));
    SpreadsheetApp.flush();
    usersInvalidar_();
    return { ok: true, pin: finalPin, pinHash: h };
  });
  if (!criado.ok) return criado;

  // o utilizador fica criado mesmo que o email falhe; o resultado é devolvido e registado em Avisos
  let emailStatus = "sem_email",
    emailError = "";
  if (email) {
    const r = sendPinEmail_(email, nome, criado.pin, role);
    emailStatus = r.ok ? "enviado" : "erro";
    emailError = r.error || "";
  }
  return {
    ok: true,
    pin: criado.pin,
    pinHash: criado.pinHash,
    email: email,
    emailStatus: emailStatus,
    emailError: emailError,
  };
}

// Gera um PIN novo para uma pessoa (ex.: PIN antigo esquecido ou registo sem PIN visível).
// O PIN novo é único e o antigo deixa de funcionar (as sessões abertas com ele caem).
function api_adminNovoPin(token, pinHash) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const r = withStockLock_(function () {
    const sh = sheet_(SHEETS.USER);
    const users = rowsToObjects_(sh);
    const u = users.find((x) => x.pinHash === pinHash);
    if (!u) return { ok: false, error: "nao_encontrado" };
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const cP = headers.indexOf("pin") + 1,
      cH = headers.indexOf("pinHash") + 1;
    if (cP < 1 || cH < 1) return { ok: false, error: "coluna_em_falta" };
    const antigo = String(u.pinHash || "");
    const compartilhado =
      !!antigo && users.filter((x) => String(x.pinHash) === antigo).length > 1;
    const refs = antigo ? contarRefsHash_(antigo) : 0;
    // Se duas pessoas partilham o hash, nem sequer se sabe qual das linhas é a certa: não se mexe.
    if (compartilhado) return { ok: false, error: "pin_partilhado" };
    const used = pinsUsados_(users);
    const novo = generateUniquePin_(used.hashes, null, used.plain);
    if (!novo) return { ok: false, error: "sem_pin_livre" };
    const h = hashPin_(novo);
    const migrados =
      antigo && refs > 0 && !compartilhado ? migrarPinHash_(antigo, h) : 0;
    sh.getRange(u._row, cP).setValue(novo);
    sh.getRange(u._row, cH).setValue(h);
    SpreadsheetApp.flush();
    usersInvalidar_();
    return {
      ok: true,
      pin: novo,
      pinHash: h,
      nome: u.nome,
      role: u.role,
      email: String(u.email || "").trim(),
      migrados: migrados,
    };
  });
  if (!r.ok) return r;

  let emailStatus = "sem_email",
    emailError = "";
  if (r.email) {
    try {
      const env = sendPinEmail_(r.email, r.nome, r.pin, r.role);
      emailStatus = env.ok ? "enviado" : "erro";
      emailError = env.error || "";
    } catch (e) {
      emailStatus = "erro";
      emailError = String(e && e.message ? e.message : e);
    }
  }
  return {
    ok: true,
    pin: r.pin,
    pinHash: r.pinHash,
    nome: r.nome,
    email: r.email,
    emailStatus: emailStatus,
    emailError: emailError,
    migrados: r.migrados || 0,
  };
}

// (Re)envia o PIN de um utilizador existente. Se for indicado um email novo, fica guardado.
function api_adminSendPin(token, pinHash, email) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.USER);
  const u = rowsToObjects_(sh).find((x) => x.pinHash === pinHash);
  if (!u) return { ok: false, error: "nao_encontrado" };
  const pin = pinText_(u.pin);
  if (!pin) return { ok: false, error: "sem_pin_visivel" };
  const to = String(email || u.email || "").trim();
  if (!to) return { ok: false, error: "sem_email" };
  if (!isValidEmail_(to)) return { ok: false, error: "email_invalido" };
  if (to !== String(u.email || "").trim()) {
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const col = headers.indexOf("email") + 1;
    if (col > 0) {
      sh.getRange(u._row, col).setValue(to);
      SpreadsheetApp.flush();
    }
  }
  const r = sendPinEmail_(to, u.nome, pin, u.role);
  return r.ok
    ? { ok: true, email: to }
    : { ok: false, error: "envio_falhou", detail: r.error, email: to };
}
function api_adminDeleteUser(token, pinHash) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const row = rowsToObjects_(sheet_(SHEETS.USER)).find(
    (u) => u.pinHash === pinHash,
  );
  if (row) sheet_(SHEETS.USER).deleteRow(row._row);
  SpreadsheetApp.flush();
  usersInvalidar_();
  return { ok: true };
}

function api_adminExportCsv(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const movs = rowsToObjects_(sheet_(SHEETS.MOV))
    .concat(rowsToObjects_(sheet_(SHEETS.MARQ)))
    .sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || ""));
  const rows = [
    [
      "Data/Hora",
      "Valência",
      "Item",
      "Categoria",
      "Tipo",
      "Quantidade",
      "Unidade",
      "Nome",
      "Role",
      "Estado",
      "Continua funcional",
      "Como ficou danificado",
      "O que aconteceu",
    ],
  ];
  movs.forEach((m) =>
    rows.push([
      m.timestamp,
      m.armarioNome,
      m.itemNome,
      m.categoria,
      m.tipo,
      m.quantidade,
      m.unidade,
      m.nomeUser,
      m.role,
      m.estado || "",
      m.danoFuncional ? funcionalLabelServer_(m.danoFuncional) : "",
      m.danoComo || "",
      m.danoOcorrencia || "",
    ]),
  );
  const csv = rows
    .map((r) =>
      r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(","),
    )
    .join("\r\n");
  return { ok: true, csv: "\uFEFF" + csv };
}

function api_adminExportPdf(token, movementIds) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const all = rowsToObjects_(sheet_(SHEETS.MOV));
  let selected;
  if (movementIds && movementIds.length) {
    const idSet = {};
    movementIds.forEach((id) => {
      idSet[id] = true;
    });
    selected = all.filter((m) => idSet[m.id]);
  } else {
    selected = all;
  }
  selected = selected
    .slice()
    .sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || ""));

  let rowsHtml = "";
  selected.forEach((m) => {
    rowsHtml +=
      "<tr>" +
      "<td>" +
      fmtDatePt_(m.timestamp) +
      "</td>" +
      "<td>" +
      escapeHtml_(m.armarioNome) +
      "</td>" +
      "<td>" +
      escapeHtml_(m.itemNome) +
      "</td>" +
      "<td>" +
      escapeHtml_(tipoLabelServer_(m.tipo)) +
      "</td>" +
      "<td>" +
      escapeHtml_(m.quantidade + " " + unitLabelServer_(m.unidade)) +
      "</td>" +
      "<td>" +
      escapeHtml_(m.nomeUser) +
      "</td>" +
      "<td>" +
      escapeHtml_(roleLabelServer_(m.role)) +
      "</td>" +
      "<td>" +
      (m.estado === "danificado"
        ? "<b>Danificado</b>" +
          (m.danoFuncional
            ? "<br>Funcional: " +
              escapeHtml_(funcionalLabelServer_(m.danoFuncional)) +
              "<br>Como: " +
              escapeHtml_(m.danoComo) +
              "<br>O que aconteceu: " +
              escapeHtml_(m.danoOcorrencia)
            : "")
        : m.estado === "reposto_admin"
          ? "Reposto pelo admin"
          : "—") +
      "</td>" +
      "</tr>";
  });
  if (!selected.length) {
    rowsHtml =
      '<tr><td colspan="8" style="text-align:center;color:#777">Sem registos para os critérios escolhidos.</td></tr>';
  }

  const html =
    '<html><head><meta charset="UTF-8"><style>' +
    "body{font-family:Arial, Helvetica, sans-serif; font-size:10px; color:#111}" +
    "h1{font-size:15px;margin:0 0 2px}" +
    "p.sub{color:#555;margin:0 0 12px}" +
    "table{border-collapse:collapse; width:100%}" +
    "th,td{border:1px solid #999; padding:4px 6px; text-align:left; vertical-align:top}" +
    "th{background:#e8e8e8}" +
    "</style></head><body>" +
    "<h1>Histórico de Movimentos — Inventário CTE</h1>" +
    '<p class="sub">Gerado em ' +
    fmtDatePt_(nowIso_()) +
    " · " +
    selected.length +
    " registo(s)</p>" +
    "<table><thead><tr>" +
    "<th>Data/Hora</th><th>Valência</th><th>Item</th><th>Tipo</th><th>Quantidade</th><th>Nome</th><th>Perfil</th><th>Estado</th>" +
    "</tr></thead><tbody>" +
    rowsHtml +
    "</tbody></table>" +
    "</body></html>";

  try {
    const htmlBlob = Utilities.newBlob(html, MimeType.HTML, "movimentos.html");
    const pdfBlob = htmlBlob.getAs(MimeType.PDF);
    return {
      ok: true,
      base64: Utilities.base64Encode(pdfBlob.getBytes()),
      filename: "movimentos-cte.pdf",
    };
  } catch (e) {
    return { ok: false, error: "falha_pdf" };
  }
}

function escapeHtml_(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function tipoLabelServer_(t) {
  return t === "consumo"
    ? "Consumo"
    : t === "levantamento"
      ? "Requisição"
      : t === "reposicao"
        ? "Reposição"
        : "Devolução";
}

function api_adminDeleteMovement(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return withStockLock_(function () {
    const row = rowsToObjects_(sheet_(SHEETS.MOV)).find((m) => m.id === id);
    if (!row) return { ok: false, error: "nao_encontrado" };
    sheet_(SHEETS.MOV).deleteRow(row._row);
    SpreadsheetApp.flush();
    resumoReconstruirSeAtivo_("movimento eliminado");
    return { ok: true };
  });
}

function api_adminUpdateMovementQty(token, id, novaQuantidade) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const qty = Number(novaQuantidade);
  if (!qty || qty <= 0) return { ok: false, error: "quantidade_invalida" };
  return withStockLock_(function () {
    const sh = sheet_(SHEETS.MOV);
    const row = rowsToObjects_(sh).find((m) => m.id === id);
    if (!row) return { ok: false, error: "nao_encontrado" };
    // Regra do saldo: corrigir um consumo ou uma requisição para MAIS não pode deixar o saldo abaixo de 0
    // (é recusado). Corrigir uma devolução/reposição para MENOS é permitido, mas avisa se o saldo ficar negativo.
    const item = itemPorId_(row.itemId);
    let saldoDepois = null;
    let negativo = false;
    if (item) {
      const sinal =
        row.tipo === "devolucao" || row.tipo === "reposicao" ? 1 : -1;
      const antes = arredSaldo_(saldoItem_(item));
      const quantAntes = Number(row.quantidade) || 0;
      saldoDepois = arredSaldo_(antes + sinal * (qty - quantAntes));
      const baixou = saldoDepois < antes;
      if (baixou && saldoDepois < 0 && sinal === -1)
        return {
          ok: false,
          error: "saldo_negativo",
          saldoDepois: saldoDepois,
          maximo: Math.max(0, arredSaldo_(quantAntes + antes)),
        };
      negativo = baixou && saldoDepois < 0;
    }
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const qtyCol = headers.indexOf("quantidade") + 1;
    sh.getRange(row._row, qtyCol).setValue(qty);
    SpreadsheetApp.flush();
    resumoReconstruirSeAtivo_("quantidade corrigida");
    return { ok: true, saldoDepois: saldoDepois, negativo: negativo };
  });
}

function api_adminChangePassword(token, currentPassword, newPassword) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const stored = getCfg_("adminPasswordHash");
  if (!stored || stored !== hashPw_(currentPassword))
    return { ok: false, error: "password_atual_incorreta" };
  const pwNova = String(newPassword || "").trim();
  if (pwNova.length < 8) return { ok: false, error: "password_curta" };
  setCfg_("adminPasswordHash", hashPw_(pwNova));
  // Sobe a versão: invalida todas as outras sessões de administração abertas.
  const nova = String(Date.now());
  setCfg_("adminAuthVersion", nova);
  _adminAuthVerMemo = nova;
  try {
    CacheService.getScriptCache().put(ADMIN_AUTH_CACHE, nova, 300);
  } catch (e) {
    /* cache opcional */
  }
  // Esta sessão recebe um token novo, para não ser expulsa por ter mudado a própria password.
  const novoToken = newId_();
  guardarDuravel_("admin_" + novoToken, nova, SESSION_TTL_SEC);
  return { ok: true, token: novoToken };
}

function api_adminCabinetUrl(token, cabinetId) {
  if (!checkAdmin_(token)) return "";
  return getAppUrl_() + "?cab=" + encodeURIComponent(cabinetId);
}

/* ===================== DANIFICADOS: ESTADO DE REPARAÇÃO ===================== */

const DMG_STATES = [
  "por_avaliar",
  "em_reparacao",
  "reparado",
  "libertado",
  "abatido",
];

// Estado de cada devolução danificada (folha "Danificados"). Sem linha = "por_avaliar".
function getDamageStatus_() {
  const map = {};
  rowsToObjects_(sheet_(SHEETS.DMG)).forEach((r) => {
    map[r.movId] = {
      estado: r.estado || "por_avaliar",
      nota: r.nota || "",
      anexoUrl: r.anexoUrl || "",
      atualizadoEm: r.atualizadoEm || "",
    };
  });
  return map;
}

// Quantidade de cada item que NÃO está utilizável por estar danificado:
// qualquer devolução danificada fica indisponível (por avaliar, em reparação ou abatida)
// até o responsável a marcar como "reparado" ou "libertado" (utilizável sem reparação).
function computeUnavailable_(movs, status) {
  const out = {};
  movs.forEach((m) => {
    if (m.tipo !== "devolucao" || m.estado !== "danificado") return;
    const st = (status[m.id] && status[m.id].estado) || "por_avaliar";
    const q = Number(m.quantidade) || 0;
    if (st === "por_avaliar" || st === "em_reparacao" || st === "abatido") {
      out[m.itemId] = (out[m.itemId] || 0) + q;
    }
  });
  return out;
}

// nota e anexoUrl: undefined/null mantêm os valores atuais.
function api_adminSetDamageStatus(token, movId, estado, nota, anexoUrl) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (DMG_STATES.indexOf(estado) === -1)
    return { ok: false, error: "estado_invalido" };
  const mov = danoPorId_(movId);
  if (!mov) return { ok: false, error: "nao_encontrado" };
  const sh = sheet_(SHEETS.DMG);
  migrateAddCols_(sh, ["anexoUrl"]);
  const existing = rowsToObjects_(sh).find((r) => r.movId === movId);
  const when = nowIso_();
  const notaTxt =
    nota === null || nota === undefined
      ? existing
        ? String(existing.nota || "")
        : ""
      : safeText_(nota, 300);
  const anexoTxt =
    anexoUrl === null || anexoUrl === undefined
      ? existing
        ? String(existing.anexoUrl || "")
        : ""
      : safeLinkUrl_(anexoUrl);
  if (anexoUrl !== null && anexoUrl !== undefined && String(anexoUrl).trim() && !anexoTxt)
    return { ok: false, error: "url_invalida" };
  if (existing)
    sh.getRange(existing._row, 2, 1, 4).setValues([
      [estado, notaTxt, when, anexoTxt],
    ]);
  else sh.appendRow([movId, estado, notaTxt, when, anexoTxt]);
  SpreadsheetApp.flush();
  const item = itemPorId_(mov.itemId);
  if (item) checkAndNotifyLowStock_(item); // a disponibilidade mudou
  return { ok: true, atualizadoEm: when, anexoUrl: anexoTxt };
}

/* ===================== DESATIVAR UTILIZADORES ===================== */

function isUserActive_(u) {
  return (
    !u || String(u.ativo === undefined ? "" : u.ativo).toLowerCase() !== "nao"
  );
}
// Promove/rebaixa entre aluno e coordenador júnior (não mexe em professores nem na administração).
function api_adminSetUserRole(token, pinHash, novoRole) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (novoRole !== "aluno" && novoRole !== "coordenador_junior")
    return { ok: false, error: "role_invalido" };
  const sh = sheet_(SHEETS.USER);
  const u = rowsToObjects_(sh).find((x) => x.pinHash === pinHash);
  if (!u) return { ok: false, error: "nao_encontrado" };
  if (u.role !== "aluno" && u.role !== "coordenador_junior")
    return { ok: false, error: "role_nao_alteravel" };
  const headers = sh
    .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
    .getValues()[0];
  const col = headers.indexOf("role") + 1;
  if (col < 1) return { ok: false, error: "coluna_em_falta" };
  sh.getRange(u._row, col).setValue(novoRole);
  SpreadsheetApp.flush();
  usersInvalidar_();
  return { ok: true, role: novoRole };
}

function api_adminSetUserActive(token, pinHash, ativo) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.USER);
  const u = rowsToObjects_(sh).find((x) => x.pinHash === pinHash);
  if (!u) return { ok: false, error: "nao_encontrado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = headers.indexOf("ativo") + 1;
  if (col < 1) return { ok: false, error: "coluna_em_falta" };
  sh.getRange(u._row, col).setValue(ativo ? "sim" : "nao");
  SpreadsheetApp.flush();
  usersInvalidar_();
  return { ok: true };
}

/* ===================== IMPORTAR UTILIZADORES ===================== */

function normName_(n) {
  return String(n || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

// list: [{ nome, role, email }]. Cria todos de uma vez, gera os PINs e (opcionalmente) envia-os por email.
function api_adminImportUsers(token, list, sendEmails) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(list) || !list.length)
    return { ok: false, error: "lista_vazia" };
  if (list.length > 300) return { ok: false, error: "lista_grande" };
  const t0 = Date.now();
  const sh = sheet_(SHEETS.USER);

  // Toda a leitura/geração/escrita fica num único bloqueio: duas importações em paralelo
  // não podem escolher o mesmo PIN para pessoas diferentes.
  const prep = withStockLock_(function () {
    const existing = rowsToObjects_(sh);
    const used = pinsUsados_(existing);
    const seenEmail = {},
      seenName = {};
    existing.forEach((u) => {
      const e = String(u.email || "")
        .trim()
        .toLowerCase();
      if (e) seenEmail[e] = true;
      else seenName[normName_(u.nome) + "|" + u.role] = true;
    });
    const salt = getPinSalt_();
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const results = [],
      rows = [];
    list.forEach((item) => {
      const nome = safeText_(item && item.nome, 120);
      const role = item && item.role;
      const email = String((item && item.email) || "").trim();
      const r = {
        nome: nome,
        role: role,
        email: email,
        estado: "criado",
        motivo: "",
        pin: "",
        emailStatus: "sem_email",
        emailError: "",
      };
      results.push(r);
      if (!nome) {
        r.estado = "ignorado";
        r.motivo = "Falta o nome.";
        return;
      }
      if (!isRoleValido_(role)) {
        r.estado = "ignorado";
        r.motivo = "Tipo inválido.";
        return;
      }
      if (email && !isValidEmail_(email)) {
        r.estado = "ignorado";
        r.motivo = "Email inválido.";
        return;
      }
      const key = email ? email.toLowerCase() : normName_(nome) + "|" + role;
      if (email ? seenEmail[key] : seenName[key]) {
        r.estado = "ignorado";
        r.motivo = "Já existe.";
        return;
      }
      const pin = generateUniquePin_(used.hashes, salt, used.plain);
      if (!pin) {
        r.estado = "ignorado";
        r.motivo = "Sem PIN livre.";
        return;
      }
      const h = hashPinWithSalt_(salt, pin);
      used.hashes[h] = true;
      used.plain[pin] = true;
      if (email) seenEmail[key] = true;
      else seenName[key] = true;
      r.pin = pin;
      const vals = {
        pinHash: h,
        pin: pin,
        nome: nome,
        role: role,
        criadoEm: nowIso_(),
        email: email,
        ativo: "sim",
      };
      rows.push(headers.map((k) => (vals[k] !== undefined ? vals[k] : "")));
    });
    if (rows.length) {
      const range = sh.getRange(
        sh.getLastRow() + 1,
        1,
        rows.length,
        headers.length,
      );
      range.setNumberFormat("@"); // texto: o Sheets não corta zeros à esquerda dos PINs
      range.setValues(rows);
      SpreadsheetApp.flush();
      usersInvalidar_();
    }
    return { ok: true, results: results, criados: rows.length };
  });
  if (!prep.ok) return prep;

  const results = prep.results;
  let quota = null;
  try {
    quota = MailApp.getRemainingDailyQuota();
  } catch (e) {
    /* informativo */
  }
  results.forEach((r) => {
    if (r.estado !== "criado" || !r.email) return;
    if (!sendEmails) {
      r.emailStatus = "nao_enviado";
      return;
    }
    if ((quota !== null && quota <= 0) || Date.now() - t0 > 270000) {
      r.emailStatus = "erro";
      r.emailError =
        'Limite diário de emails ou tempo esgotado — usa "Enviar PIN" na lista.';
      return;
    }
    const x = sendPinEmail_(r.email, r.nome, r.pin, r.role);
    r.emailStatus = x.ok ? "enviado" : "erro";
    r.emailError = x.error || "";
    if (quota !== null) quota--;
  });
  return { ok: true, results: results, criados: prep.criados };
}

/* ===================== UNICIDADE DOS PINs ===================== */

// Diagnóstico completo: duplicados por PIN visível, duplicados por hash (inclui registos
// antigos sem PIN visível), hashes que não correspondem ao PIN e registos sem PIN.
function pinAudit_() {
  const users = rowsToObjects_(sheet_(SHEETS.USER));
  const salt = getPinSalt_(); // uma única leitura da folha Config
  const porPin = {},
    porHash = {};
  const incoerentes = [],
    semPin = [];
  users.forEach((u) => {
    const p = pinText_(u.pin);
    const h = String(u.pinHash || "").trim();
    const hReal = h || (p ? hashPinWithSalt_(salt, p) : "");
    if (hReal) (porHash[hReal] = porHash[hReal] || []).push(u);
    if (!p) {
      semPin.push({ nome: u.nome, pinHash: h });
      return;
    }
    (porPin[p] = porPin[p] || []).push(u);
    if (!h || h !== hashPinWithSalt_(salt, p)) {
      incoerentes.push({
        nome: u.nome,
        motivo: h ? "hash não corresponde ao PIN" : "hash em falta",
      });
    }
  });

  const duplicados = [];
  Object.keys(porPin).forEach((p) => {
    if (porPin[p].length > 1)
      duplicados.push({ pin: p, nomes: porPin[p].map((u) => u.nome) });
  });
  Object.keys(porHash).forEach((h) => {
    const g = porHash[h];
    if (g.length < 2) return;
    const p = pinText_(g[0].pin);
    if (p && duplicados.some((d) => d.pin === p)) return;
    duplicados.push({ pin: p || "", nomes: g.map((u) => u.nome), soHash: !p });
  });

  const fracos = users
    .filter((u) => pinText_(u.pin) && isWeakPin_(pinText_(u.pin)))
    .map((u) => u.nome);
  return {
    total: users.length,
    comPin: users.length - semPin.length,
    duplicados: duplicados,
    incoerentes: incoerentes,
    semPin: semPin,
    fracos: fracos,
  };
}

// Verificação diária automática (gatilho de 10 min, mas só corre uma vez por dia):
// se houver PINs repetidos ou hashes incoerentes, avisa os responsáveis por email.
// O email NUNCA leva PINs — só nomes e o motivo, para não criar uma nova fuga de dados.
function runPinAuditDiario_(now) {
  const hoje = dayKey_(localParts_(now || new Date()).day);
  if (String(getCfg_("lastPinAuditDate") || "") === hoje) return 0;
  const a = pinAudit_();
  setCfg_("lastPinAuditDate", hoje);
  if (!a.duplicados.length && !a.incoerentes.length) return 0;
  const to = String(
    getCfg_("emailBugs") ||
      getCfg_("emailPedidos") ||
      getCfg_("emailStockBaixo") ||
      getCfg_("emailDanificado") ||
      "",
  ).trim();
  const linhas = [];
  a.duplicados.forEach((d) =>
    linhas.push("PIN repetido: " + d.nomes.join(", ")),
  );
  a.incoerentes.forEach((x) =>
    linhas.push("Registo incoerente: " + x.nome + " — " + x.motivo),
  );
  if (!to) {
    logNotification_("pins", "", "ignorado", linhas.join(" · "));
    return linhas.length;
  }
  sendNotification_(
    "pins",
    to,
    "⚠️ PINs duplicados no Inventário CTE",
    "A verificação automática encontrou problemas de unicidade nos PINs:\n\n- " +
      linhas.join("\n- ") +
      "\n\nAbre o painel → Utilizadores → Lista → «Verificar PINs» para corrigir.\n\n— Mensagem automática do Inventário CTE",
    mailHtml_(
      "PINs duplicados no Inventário CTE",
      linhas.concat([
        "Abre o painel → Utilizadores → Lista → «Verificar PINs» para corrigir.",
      ]),
    ),
  );
  return linhas.length;
}

// Todas as folhas que referenciam a identidade de uma pessoa pelo pinHash.
// Ao mudar um PIN, estes valores têm de acompanhar o novo hash — senão o histórico,
// as reservas, os favoritos, os pedidos e as sessões ficam órfãos.
const PIN_REF_COLS = [
  [SHEETS.MOV, ["pinHash"]],
  [SHEETS.MARQ, ["pinHash"]],
  [SHEETS.RES, ["pinHash"]],
  [SHEETS.FAV, ["pinHash"]],
  [SHEETS.REQ, ["pinHash"]],
  [SHEETS.FB, ["pinHash"]],
  [SHEETS.SESSAO, ["alunoPinHash"]],
  [SHEETS.ABERTURA, ["abertoPorPinHash", "fechadoPorPinHash"]],
];

function contarRefsHash_(h) {
  if (!h) return 0;
  let n = 0;
  PIN_REF_COLS.forEach(function (par) {
    const sh = sheet_(par[0]);
    const last = sh.getLastRow();
    if (last < 2) return;
    const headers = sh
      .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
      .getValues()[0];
    par[1].forEach(function (col) {
      const c = headers.indexOf(col);
      if (c < 0) return;
      const vals = sh.getRange(2, c + 1, last - 1, 1).getValues();
      for (let i = 0; i < vals.length; i++)
        if (String(vals[i][0]) === String(h)) n++;
    });
  });
  return n;
}

// Substitui o hash antigo pelo novo em todas as referências. Devolve quantas células mudaram.
function migrarPinHash_(antigo, novo) {
  if (!antigo || !novo || antigo === novo) return 0;
  let total = 0;
  PIN_REF_COLS.forEach(function (par) {
    const sh = sheet_(par[0]);
    const last = sh.getLastRow();
    if (last < 2) return;
    const headers = sh
      .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
      .getValues()[0];
    par[1].forEach(function (col) {
      const c = headers.indexOf(col);
      if (c < 0) return;
      const vals = sh.getRange(2, c + 1, last - 1, 1).getValues();
      const runs = [];
      let inicio = -1;
      for (let i = 0; i < vals.length; i++) {
        const igual = String(vals[i][0]) === String(antigo);
        if (igual && inicio < 0) inicio = i;
        if (!igual && inicio >= 0) {
          runs.push([inicio, i - inicio]);
          inicio = -1;
        }
      }
      if (inicio >= 0) runs.push([inicio, vals.length - inicio]);
      runs.forEach(function (run) {
        const preenchido = [];
        for (let k = 0; k < run[1]; k++) preenchido.push([novo]);
        sh.getRange(2 + run[0], c + 1, run[1], 1).setValues(preenchido);
        total += run[1];
      });
    });
  });
  if (total) {
    SpreadsheetApp.flush();
    movInvalidar_();
    if (resumoAtivo_())
      resumoInvalidar_("PIN migrado: " + total + " referência(s)");
  }
  return total;
}

function api_adminPinsAudit(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const a = pinAudit_();
  return {
    ok: true,
    total: a.total,
    comPin: a.comPin,
    duplicados: a.duplicados,
    incoerentes: a.incoerentes,
    semPin: a.semPin,
    fracos: a.fracos,
    unico: a.duplicados.length === 0 && a.incoerentes.length === 0,
  };
}

// Corrige a unicidade sem perder histórico. O pinHash é a identidade usada em Movimentos,
// Reservas, Favoritos, Pedidos, Feedback, SessoesPC e AberturasSala: mudar o PIN sem migrar
// essas referências órfãs seria pior do que o problema. Por isso:
//  1. alinha hashes incoerentes apenas quando o hash antigo é exclusivo (e migra as referências);
//  2. em cada grupo com o mesmo PIN, mantém o primeiro e dá PIN novo aos restantes,
//     migrando as referências quando o hash antigo é exclusivo;
//  3. resolve grupos com o mesmo hash sem PIN visível;
//  4. se o hash é partilhado E já tem histórico, não há forma segura de separar as pessoas:
//     fica em `falhas` para resolução manual.
function api_adminPinsCorrigir(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const trabalho = withStockLock_(function () {
    const sh = sheet_(SHEETS.USER);
    const users = rowsToObjects_(sh);
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const cP = headers.indexOf("pin") + 1,
      cH = headers.indexOf("pinHash") + 1;
    if (cP < 1 || cH < 1) return { ok: false, error: "coluna_em_falta" };
    const salt = getPinSalt_();
    let used = pinsUsados_(users);
    const alterados = [],
      falhas = [];

    function partilhado(h) {
      return (
        !!h && users.filter((x) => String(x.pinHash) === String(h)).length > 1
      );
    }
    function novoPinSeguro(u, nota) {
      const antigo = String(u.pinHash || "");
      const compartilhado = partilhado(antigo);
      const refs = antigo ? contarRefsHash_(antigo) : 0;
      if (compartilhado && refs > 0) {
        falhas.push(
          u.nome +
            " — o PIN é partilhado e já tem histórico; tem de ser resolvido manualmente",
        );
        return;
      }
      const novo = generateUniquePin_(used.hashes, salt, used.plain);
      if (!novo) {
        falhas.push(u.nome + " — sem PIN livre");
        return;
      }
      const h = hashPinWithSalt_(salt, novo);
      const migrados =
        antigo && refs > 0 && !compartilhado ? migrarPinHash_(antigo, h) : 0;
      sh.getRange(u._row, cP).setValue(novo);
      sh.getRange(u._row, cH).setValue(h);
      u.pin = novo;
      u.pinHash = h;
      used.hashes[h] = true;
      used.plain[novo] = true;
      alterados.push({
        tipo: "pin",
        nome: u.nome,
        role: u.role,
        pin: novo,
        pinHash: h,
        email: String(u.email || "").trim(),
        migrados: migrados,
        nota: nota || "",
      });
    }

    // 1) Hash que não corresponde ao PIN visível.
    users.forEach((u) => {
      const p = pinText_(u.pin);
      if (!p) return;
      const certo = hashPinWithSalt_(salt, p);
      const antigo = String(u.pinHash || "");
      if (antigo === certo) return;
      // O PIN visível já é de outra pessoa: este utilizador precisa de um PIN novo.
      if (users.some((x) => x !== u && String(x.pinHash) === certo)) {
        novoPinSeguro(u, "PIN visível já pertence a outra pessoa");
        return;
      }
      const compartilhado = partilhado(antigo);
      const refs = antigo ? contarRefsHash_(antigo) : 0;
      if (compartilhado && refs > 0) {
        falhas.push(
          u.nome + " — hash antigo partilhado com histórico; resolução manual",
        );
        return;
      }
      const migrados =
        antigo && refs > 0 && !compartilhado
          ? migrarPinHash_(antigo, certo)
          : 0;
      sh.getRange(u._row, cH).setValue(certo);
      u.pinHash = certo;
      alterados.push({
        tipo: "hash",
        nome: u.nome,
        role: u.role,
        pin: p,
        pinHash: certo,
        email: "",
        migrados: migrados,
      });
    });
    used = pinsUsados_(users);

    // 2) Duplicados pelo PIN visível.
    const porPin = {};
    users.forEach((u) => {
      const p = pinText_(u.pin);
      if (p) (porPin[p] = porPin[p] || []).push(u);
    });
    Object.keys(porPin).forEach((p) => {
      const g = porPin[p];
      if (g.length > 1)
        g.slice(1).forEach((u) => novoPinSeguro(u, "PIN repetido"));
    });
    used = pinsUsados_(users);

    // 3) Duplicados pelo hash (inclui registos antigos sem PIN visível).
    const porHash = {};
    users.forEach((u) => {
      if (u.pinHash) (porHash[u.pinHash] = porHash[u.pinHash] || []).push(u);
    });
    Object.keys(porHash).forEach((h) => {
      const g = porHash[h];
      if (g.length > 1)
        g.slice(1).forEach((u) => novoPinSeguro(u, "hash repetido"));
    });

    SpreadsheetApp.flush();
    usersInvalidar_();
    return { ok: true, alterados: alterados, falhas: falhas };
  });
  if (!trabalho.ok) return trabalho;

  // Os emails ficam fora do bloqueio (podem demorar). Só se envia para PINs realmente novos.
  trabalho.alterados.forEach((a) => {
    a.emailStatus = "";
    a.emailError = "";
    if (a.tipo !== "pin" || !a.email) return;
    try {
      const r = sendPinEmail_(a.email, a.nome, a.pin, a.role);
      a.emailStatus = r.ok ? "enviado" : "erro";
      a.emailError = r.error || "";
    } catch (e) {
      a.emailStatus = "erro";
      a.emailError = String(e && e.message ? e.message : e);
    }
  });
  return { ok: true, alterados: trabalho.alterados, falhas: trabalho.falhas };
}

/* ===================== AUTOMAÇÕES: RESUMO SEMANAL E CÓPIAS ===================== */

const BACKUP_PREFIX = "Inventário CTE — cópia";
const BACKUP_FOLDER_NAME = "Backups Inventário CTE";

function cfgNum_(key, def) {
  const v = getCfg_(key);
  const n = Number(v);
  return v === "" || v === null || isNaN(n) ? def : n;
}
// Datas "aaaa-mm-dd" soltas seriam convertidas em datas pelo Google Sheets; com prefixo ficam sempre texto.
function dayKey_(d) {
  return "dia " + d;
}
function fmtNum_(n) {
  return String(Math.round((Number(n) || 0) * 100) / 100).replace(".", ",");
}

function isLowStockServer_(it) {
  const lim = Number(it.limiteMinimo) || 0;
  if (lim > 0) return it.saldo <= lim;
  return it.categoria === "consumivel"
    ? it.saldo < it.stockInicial * 0.15
    : it.saldo <= 0;
}
function buildStockList_() {
  const cabs = {};
  rowsToObjects_(sheet_(SHEETS.CAB)).forEach((c) => {
    cabs[c.id] = c.nome;
  });
  const netMap = netMapa_();
  const unav = indisponMapa_();
  return rowsToObjects_(sheet_(SHEETS.ITEM)).map((i) => {
    const ini = Number(i.stockInicial) || 0;
    return {
      id: i.id,
      nome: i.nome,
      categoria: i.categoria,
      unidade: i.unidade,
      stockInicial: ini,
      limiteMinimo: Number(i.limiteMinimo) || 0,
      armarioNome: cabs[i.armarioId] || "—",
      saldo: ini + (netMap[i.id] || 0) - (unav[i.id] || 0),
    };
  });
}

/* ---- resumo semanal ---- */

function buildDigest_() {
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  const since = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const sinceIso = since.toISOString();
  const movs = movsDesde_(since.getTime());
  const status = getDamageStatus_();
  const week = movs.filter((m) => String(m.timestamp) >= sinceIso);
  const n = (t) => week.filter((m) => m.tipo === t).length;
  const sec = [];

  sec.push({
    titulo: "Movimento da semana",
    linhas: [
      n("consumo") + " consumo(s)",
      n("levantamento") + " requisição(ões)",
      n("devolucao") + " devolução(ões)",
      n("reposicao") + " reposição(ões) de stock",
    ],
  });

  const cons = {};
  week
    .filter((m) => m.tipo === "consumo")
    .forEach((m) => {
      const k = m.itemNome + "|" + unitLabelServer_(m.unidade);
      cons[k] = (cons[k] || 0) + (Number(m.quantidade) || 0);
    });
  const topCons = Object.keys(cons)
    .map((k) => ({ k: k, q: cons[k] }))
    .sort((a, b) => b.q - a.q)
    .slice(0, 5);
  if (topCons.length)
    sec.push({
      titulo: "Consumíveis mais gastos",
      linhas: topCons.map(
        (x) =>
          x.k.split("|")[0] + ": " + fmtNum_(x.q) + " " + x.k.split("|")[1],
      ),
    });

  const low = buildStockList_().filter(isLowStockServer_);
  sec.push({
    titulo: "Stock baixo",
    linhas: low.length
      ? low.map(
          (i) =>
            i.nome +
            " (" +
            i.armarioNome +
            "): " +
            fmtNum_(i.saldo) +
            " " +
            unitLabelServer_(i.unidade) +
            (i.limiteMinimo > 0 ? " — limite " + fmtNum_(i.limiteMinimo) : ""),
        )
      : ["Nenhum item abaixo do limite."],
  });

  const out = computeOutstanding_();
  const outLines = out
    .slice(0, 15)
    .map(
      (o) =>
        o.itemNome +
        " (" +
        o.armarioNome +
        ") — " +
        o.nomeUser +
        ": " +
        fmtNum_(o.qty) +
        " " +
        unitLabelServer_(o.unidade) +
        (o.atraso ? " — EM ATRASO" : ""),
    );
  if (out.length > 15)
    outLines.push("… e mais " + (out.length - 15) + " linha(s).");
  sec.push({
    titulo: "Material por devolver",
    linhas: out.length ? outLines : ["Nada por devolver."],
  });

  const dmgAll = danosLista_().map((d) =>
    Object.assign({}, d, { id: d.movId }),
  );
  const dmgNew = dmgAll.filter((m) => String(m.timestamp) >= sinceIso);
  const dmgOpen = dmgAll.filter((m) => {
    const st = (status[m.id] && status[m.id].estado) || "por_avaliar";
    return st === "por_avaliar" || st === "em_reparacao";
  });
  const dmgLines = [
    dmgNew.length +
      " novo(s) esta semana; " +
      dmgOpen.length +
      " por tratar (por avaliar ou em reparação).",
  ];
  dmgOpen
    .slice(0, 10)
    .forEach((m) =>
      dmgLines.push(
        m.itemNome +
          " (" +
          m.armarioNome +
          ") — " +
          m.nomeUser +
          ": " +
          (m.danoOcorrencia || "sem descrição"),
      ),
    );
  sec.push({ titulo: "Equipamento danificado", linhas: dmgLines });

  const lastBk = String(getCfg_("lastBackupAt") || "");
  sec.push({
    titulo: "Cópia de segurança",
    linhas: [
      lastBk
        ? "Última cópia: " +
          fmtDatePt_(lastBk) +
          " (" +
          (getCfg_("lastBackupResult") || "—") +
          ")"
        : "Ainda não há nenhuma cópia de segurança.",
    ],
  });

  const periodo =
    Utilities.formatDate(since, tz, "dd/MM") +
    " a " +
    Utilities.formatDate(now, tz, "dd/MM");
  const text =
    "Resumo semanal — Inventário CTE (" +
    periodo +
    ")\n\n" +
    sec
      .map(
        (s) =>
          s.titulo.toUpperCase() +
          "\n" +
          s.linhas.map((l) => "- " + l).join("\n"),
      )
      .join("\n\n") +
    "\n\n— Mensagem automática do Inventário CTE";
  const html =
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a;text-align:left">' +
    '<h2 style="margin:0 0 4px 0;font-size:18px">Resumo semanal — Inventário CTE</h2>' +
    '<p style="margin:0 0 8px 0;color:#666">' +
    escapeHtml_(periodo) +
    "</p>" +
    sec
      .map(
        (s) =>
          '<h3 style="margin:18px 0 6px 0;font-size:15px;color:#0b6b4f">' +
          escapeHtml_(s.titulo) +
          '</h3><ul style="margin:0;padding-left:20px">' +
          s.linhas.map((l) => "<li>" + escapeHtml_(l) + "</li>").join("") +
          "</ul>",
      )
      .join("") +
    '<p style="margin:20px 0 0 0;color:#777;font-size:12px">Mensagem automática do Inventário CTE</p></div>';
  return {
    subject: "📊 Resumo semanal — Inventário CTE (" + periodo + ")",
    text: text,
    html: html,
  };
}

function sendDigest_() {
  const to = String(getCfg_("emailResumo") || "").trim();
  if (!to) {
    logNotification_(
      "resumo",
      "",
      "ignorado",
      "Email do resumo semanal não configurado",
    );
    return { ok: false, error: "sem_email" };
  }
  const d = buildDigest_();
  const r = sendNotification_("resumo", to, d.subject, d.text, d.html);
  return r.ok ? { ok: true, to: to } : { ok: false, error: r.error };
}

/* ---- cópias de segurança ---- */

function getBackupFolder_(create) {
  const id = String(getCfg_("backupFolderId") || "");
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) {
      /* recria abaixo */
    }
  }
  if (!create) return null;
  const f = DriveApp.createFolder(BACKUP_FOLDER_NAME);
  setCfg_("backupFolderId", f.getId());
  return f;
}
function backupFilesSorted_(folder) {
  const arr = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName().indexOf(BACKUP_PREFIX) === 0)
      arr.push({ file: f, date: f.getDateCreated().toISOString() });
  }
  arr.sort((a, b) => b.date.localeCompare(a.date));
  return arr;
}
// Depois de a cópia nova estar guardada, manda para o lixo as anteriores (também as antigas cópias da folha).
// Só toca em ficheiros cujo nome começa pelo prefixo das cópias, nunca noutros ficheiros da pasta.
function pruneBackups_(folder, keepId) {
  backupFilesSorted_(folder).forEach((x) => {
    try {
      if (x.file.getId() !== keepId) x.file.setTrashed(true);
    } catch (e) {
      /* ignora */
    }
  });
}
function listBackups_() {
  try {
    const folder = getBackupFolder_(false);
    if (!folder) return [];
    return backupFilesSorted_(folder)
      .slice(0, 15)
      .map((x) => ({
        name: x.file.getName(),
        date: x.date,
        url: x.file.getUrl(),
      }));
  } catch (e) {
    return [];
  }
}

function csvOf_(values) {
  return (
    "\uFEFF" +
    values
      .map((r) =>
        r
          .map(
            (v) =>
              '"' +
              String(v === null || v === undefined ? "" : v).replace(
                /"/g,
                '""',
              ) +
              '"',
          )
          .join(","),
      )
      .join("\r\n")
  );
}
// ZIP com um CSV por folha (inclui Config, com os sais: sem eles os PINs existentes deixam de entrar).
function buildBackupZip_() {
  const blobs = [];
  Object.keys(SHEETS).forEach((k) => {
    if (k === "RSALDO" || k === "RPOSSE" || k === "RDANO") return; // derivadas: reconstroem-se
    const sh = sheet_(SHEETS[k]);
    blobs.push(
      Utilities.newBlob(
        csvOf_(sh.getDataRange().getValues()),
        "text/csv",
        SHEETS[k] + ".csv",
      ),
    );
  });
  return Utilities.zip(blobs, "backup-inventario-cte.zip");
}

// Faz UMA cópia de segurança: um ficheiro ZIP (um CSV por folha) na pasta do Drive. Só depois de o ZIP novo estar
// guardado é que o anterior vai para o lixo, por isso nunca se fica sem cópia. Se configurado, envia o mesmo ZIP por email
// (idealmente para OUTRA conta).
function doBackup_(motivo, nowOpt) {
  const tz = Session.getScriptTimeZone();
  const now = nowOpt || new Date();
  const res = {
    ok: false,
    drive: false,
    email: null,
    name: "",
    error: "",
    emailError: "",
  };
  let zip = null;
  try {
    zip = buildBackupZip_();
  } catch (e) {
    res.error = String(e && e.message ? e.message : e);
  }
  if (zip) {
    try {
      const folder = getBackupFolder_(true);
      const name =
        BACKUP_PREFIX +
        " " +
        Utilities.formatDate(now, tz, "yyyy-MM-dd HH.mm") +
        ".zip";
      zip.setName(name);
      const file = folder.createFile(zip);
      res.drive = true;
      res.name = name;
      pruneBackups_(folder, file.getId());
    } catch (e) {
      res.error = String(e && e.message ? e.message : e);
    }
  }
  const to = String(getCfg_("backupEmail") || "").trim();
  if (to && zip) {
    try {
      MailApp.sendEmail({
        to: to,
        subject:
          "💾 Cópia de segurança — Inventário CTE (" +
          Utilities.formatDate(now, tz, "dd/MM/yyyy HH:mm") +
          ")",
        body:
          "Em anexo, uma cópia de todos os dados do Inventário CTE (um ficheiro CSV por folha, dentro de um ZIP).\n\n" +
          "ATENÇÃO: contém dados sensíveis (PINs, emails, histórico). Guarda este email só em contas de responsáveis.\n\n" +
          'Para recuperar: ver o relatório técnico, secção "Cópias de segurança e recuperação".\n\n— Mensagem automática do Inventário CTE',
        attachments: [zip],
        name: EMAIL_SENDER_NAME,
      });
      res.email = true;
    } catch (e) {
      res.email = false;
      res.emailError = String(e && e.message ? e.message : e);
    }
  } else if (to && !zip) {
    res.email = false;
    res.emailError = "Não foi possível criar o ZIP.";
  }
  res.ok = res.drive && res.email !== false;
  const detalhe =
    "Drive: " +
    (res.drive ? "ok" : "ERRO " + res.error) +
    (to ? " · Email: " + (res.email ? "ok" : "ERRO " + res.emailError) : "") +
    (motivo ? " · " + motivo : "");
  logNotification_("backup", to, res.ok ? "enviado" : "erro", detalhe);
  if (res.drive) setCfg_("lastBackupAt", nowIso_());
  setCfg_("lastBackupResult", res.ok ? "ok" : "com erros: " + detalhe);
  if (res.ok)
    setCfg_(
      "lastBackupDate",
      dayKey_(Utilities.formatDate(now, tz, "yyyy-MM-dd")),
    );
  return res;
}

/* ---- gatilho horário: decide se há resumo ou cópia a fazer ---- */

function tickAutomacoes(e) {
  const now =
    Object.prototype.toString.call(e) === "[object Date]" ? e : new Date();
  const tz = Session.getScriptTimeZone();
  const hoje = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  const hora = Number(Utilities.formatDate(now, tz, "H"));
  const dow = Number(Utilities.formatDate(now, tz, "u")); // 1 = segunda ... 7 = domingo
  const out = { digest: false, backup: false, lembretes: 0, pins: 0 };
  // Reconstrói a cache do módulo de computadores: mantém-na quente para os quiosques.
  try {
    pcCtxInvalidar_();
    pcCtx_();
  } catch (err) {
    console.error("pc ctx: " + (err && err.message ? err.message : err));
  }
  // Reconstrói as listas em cache (apanha também edições feitas à mão nas folhas).
  try {
    listasInvalidar_();
    cabsLista_();
    itemsLista_();
  } catch (err) {
    console.error("listas: " + (err && err.message ? err.message : err));
  }
  try {
    out.lembretes = runOverdueReminders_(now);
  } catch (err) {
    logNotification_(
      "atraso",
      "",
      "erro",
      String(err && err.message ? err.message : err),
    );
  }
  try {
    out.comunicados = comunicadoTickAgendados_(now);
  } catch (err) {
    logNotification_(
      "comunicado",
      "",
      "erro",
      comunicadoSemEnderecos_(err && err.message ? err.message : err),
    );
  }
  try {
    out.durLimpas = durLimpar_(); // apaga os registos duráveis expirados (ses_, dup_, blk_)
  } catch (err) {
    console.error(
      "limpeza duravel: " + (err && err.message ? err.message : err),
    );
  }
  try {
    secPodarConfiaveis_();
  } catch (err) {
    console.error(
      "poda confiaveis: " + (err && err.message ? err.message : err),
    );
  }
  // Uma vez por dia: confirma que nenhum PIN se repete e avisa se houver problemas.
  try {
    out.pins = runPinAuditDiario_(now);
  } catch (err) {
    console.error("pins audit: " + (err && err.message ? err.message : err));
  }
  try {
    out.arquivo = arquivoTick_(now);
  } catch (err) {
    console.error("arquivo: " + (err && err.message ? err.message : err));
  }
  try {
    out.resumos = resumoTick_(now);
  } catch (err) {
    console.error("resumos: " + (err && err.message ? err.message : err));
  }
  // Fecho das aberturas de sala e das sessões de computador já expiradas.
  // A ordem importa: primeiro as aberturas (que podem fechar sessões), depois as sessões.
  try {
    out.aberturasFechadas = pcSweepAberturas_(now, true);
  } catch (err) {
    console.error(
      "sweep aberturas: " + (err && err.message ? err.message : err),
    );
  }
  try {
    out.sessoesFechadas = pcSweepSessoes_(now, true);
  } catch (err) {
    console.error("sweep sessões: " + (err && err.message ? err.message : err));
  }
  try {
    if (
      getCfg_("digestAtivo") === "sim" &&
      dow === cfgNum_("digestDia", 1) &&
      hora >= cfgNum_("digestHora", 8) &&
      String(getCfg_("lastDigestDate") || "") !== dayKey_(hoje)
    ) {
      const r = sendDigest_();
      if (r.ok) {
        setCfg_("lastDigestDate", dayKey_(hoje));
        out.digest = true;
      }
    }
  } catch (err) {
    logNotification_(
      "resumo",
      "",
      "erro",
      String(err && err.message ? err.message : err),
    );
  }
  try {
    if (getCfg_("backupAtivo") !== "nao") {
      const freq = getCfg_("backupFreq") || "diaria";
      const due =
        hora >= cfgNum_("backupHora", 2) &&
        String(getCfg_("lastBackupDate") || "") !== dayKey_(hoje) &&
        (freq !== "semanal" || dow === cfgNum_("backupDia", 7));
      if (due) {
        const r = doBackup_("automático", now);
        out.backup = r.ok;
        if (
          !r.ok &&
          String(getCfg_("lastBackupAlertDate") || "") !== dayKey_(hoje)
        ) {
          // falha silenciosa é pior do que não ter cópia: avisa por email (no máximo uma vez por dia)
          const to = String(
            getCfg_("backupEmail") ||
              getCfg_("emailResumo") ||
              getCfg_("emailStockBaixo") ||
              getCfg_("emailDanificado") ||
              "",
          ).trim();
          if (to) {
            sendNotification_(
              "backup",
              to,
              "⚠️ Falhou a cópia de segurança — Inventário CTE",
              "A cópia de segurança automática falhou.\n\n" +
                (r.error || r.emailError) +
                "\n\nAbre o painel de administração → Definições para ver o estado e tentar de novo.\n\n— Mensagem automática do Inventário CTE",
            );
            setCfg_("lastBackupAlertDate", dayKey_(hoje));
          }
        }
      }
    }
  } catch (err) {
    logNotification_(
      "backup",
      "",
      "erro",
      String(err && err.message ? err.message : err),
    );
  }
  return out;
}

// Remove gatilhos antigos (ex.: horário de 1h) e instala o gatilho a cada 10 minutos
function recriarGatilhos_() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach((t) => {
    if (t.getHandlerFunction() === "tickAutomacoes") {
      try {
        ScriptApp.deleteTrigger(t);
      } catch (e) {
        console.error("deleteTrigger: " + e);
      }
    }
  });
  ScriptApp.newTrigger("tickAutomacoes").timeBased().everyMinutes(10).create();
  setCfg_("gatilhoVersao", GATILHO_VERSAO);
  return true;
}

// O Apps Script não diz de quanto em quanto tempo corre um gatilho, por isso fica na Config a
// versão com que foi criado. Sem esta marca (ou com outra), o painel avisa que está desatualizado.
const GATILHO_VERSAO = "10min";
// true = ativo e atual · 'antigo' = existe mas sem a marca de 10 min · false = não existe · null = desconhecido
function triggerStatus_() {
  try {
    const existe = ScriptApp.getProjectTriggers().some(
      (t) => t.getHandlerFunction() === "tickAutomacoes",
    );
    if (!existe) return false;
    return String(getCfg_("gatilhoVersao") || "") === GATILHO_VERSAO
      ? true
      : "antigo";
  } catch (e) {
    return null;
  } // sem permissão: estado desconhecido
}

// Corre ESTA função uma vez no editor de Apps Script (botão Executar): pede as permissões
// (Drive, gatilhos, email), cria o gatilho a cada 10 min e faz a primeira cópia de segurança.
function ativarAutomacoes() {
  recriarGatilhos_();
  const r = doBackup_("ativação");
  if (!r.drive)
    throw new Error("Gatilho criado, mas a cópia no Drive falhou: " + r.error);
  return (
    "Automações ativas (verificação a cada 10 min). Primeira cópia: " + r.name
  );
}

function api_adminGetAutomation(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return {
    ok: true,
    digest: {
      ativo: getCfg_("digestAtivo") === "sim",
      dia: cfgNum_("digestDia", 1),
      hora: cfgNum_("digestHora", 8),
      email: String(getCfg_("emailResumo") || ""),
    },
    backup: {
      ativo: getCfg_("backupAtivo") !== "nao",
      freq: getCfg_("backupFreq") || "diaria",
      dia: cfgNum_("backupDia", 7),
      hora: cfgNum_("backupHora", 2),
      email: String(getCfg_("backupEmail") || ""),
      lastAt: String(getCfg_("lastBackupAt") || ""),
      lastResult: String(getCfg_("lastBackupResult") || ""),
    },
    atraso: { ativo: getCfg_("atrasoLembretes") !== "nao" },
    triggers: triggerStatus_(),
    backups: listBackups_(),
    tz: Session.getScriptTimeZone(),
  };
}

function api_adminSetAutomation(token, st) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  st = st || {};
  const inRange = (v, a, b) => {
    v = Number(v);
    return !isNaN(v) && v >= a && v <= b && Math.floor(v) === v;
  };
  const dg = st.digest || {},
    bk = st.backup || {};
  const emailD = String(dg.email || "").trim(),
    emailB = String(bk.email || "").trim();
  if (!inRange(dg.dia, 1, 7) || !inRange(dg.hora, 0, 23))
    return { ok: false, error: "resumo_dia_hora" };
  if (emailD && !isValidEmail_(emailD))
    return { ok: false, error: "email_resumo_invalido" };
  if (dg.ativo && !emailD) return { ok: false, error: "resumo_sem_email" };
  if (
    ["diaria", "semanal"].indexOf(bk.freq) === -1 ||
    !inRange(bk.hora, 0, 23) ||
    !inRange(bk.dia, 1, 7)
  )
    return { ok: false, error: "backup_invalido" };
  if (emailB && !isValidEmail_(emailB))
    return { ok: false, error: "email_backup_invalido" };
  setCfg_("digestAtivo", dg.ativo ? "sim" : "nao");
  setCfg_("digestDia", Number(dg.dia));
  setCfg_("digestHora", Number(dg.hora));
  setCfg_("emailResumo", emailD);
  setCfg_("backupAtivo", bk.ativo ? "sim" : "nao");
  setCfg_("backupFreq", bk.freq);
  setCfg_("backupDia", Number(bk.dia));
  setCfg_("backupHora", Number(bk.hora));
  setCfg_("backupEmail", emailB);
  if (st.atraso) setCfg_("atrasoLembretes", st.atraso.ativo ? "sim" : "nao");
  return { ok: true };
}

function api_adminSendDigestNow(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return sendDigest_();
}
function api_adminBackupNow(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const r = doBackup_("manual");
  return {
    ok: r.ok,
    drive: r.drive,
    email: r.email,
    name: r.name,
    error: r.error,
    emailError: r.emailError,
  };
}
function api_adminEnsureTriggers(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  try {
    recriarGatilhos_();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e && e.message ? e.message : e) };
  }
}

/* ===================== HORÁRIO DA ESCOLA E PRAZOS DE DEVOLUÇÃO ===================== */

// 08:30–17:00, aulas de 90 minutos (ou 2 × 45), intervalos de 15 minutos: 5 blocos por dia.
// Valores de origem; podem ser alterados (opcional) nas chaves escolaInicio, escolaFim, escolaAulaMin,
// escolaMeiaAulaMin e escolaIntervaloMin da folha Config. Valor ausente ou incoerente = valor de origem.
const SCHOOL_DEF = {
  start: 8 * 60 + 30,
  end: 17 * 60,
  lesson: 90,
  half: 45,
  brk: 15,
};
let _schoolMemo_ = null;
let _schoolMemoCfg_ = null;
function schoolGeral_() {
  getCfg_("escolaInicio"); // garante que a Config está carregada
  if (_schoolMemo_ && _schoolMemoCfg_ === _cfgMemo_) return _schoolMemo_;
  const d = SCHOOL_DEF;
  const hora = (k, def) => {
    const v = pcHHMMToMin_(getCfg_(k));
    return v === null ? def : v;
  };
  const num = (k, def) => {
    const raw = getCfg_(k);
    const v = Number(raw);
    return raw === "" || raw === null || !isFinite(v) ? def : Math.floor(v);
  };
  let g = {
    start: hora("escolaInicio", d.start),
    end: hora("escolaFim", d.end),
    lesson: num("escolaAulaMin", d.lesson),
    half: num("escolaMeiaAulaMin", d.half),
    brk: num("escolaIntervaloMin", d.brk),
  };
  const ok =
    g.start < g.end &&
    g.lesson >= 30 &&
    g.lesson <= 240 &&
    g.half > 0 &&
    g.half < g.lesson &&
    g.brk >= 0 &&
    g.brk <= 60;
  if (!ok)
    g = {
      start: d.start,
      end: d.end,
      lesson: d.lesson,
      half: d.half,
      brk: d.brk,
    };
  _schoolMemo_ = g;
  _schoolMemoCfg_ = _cfgMemo_;
  return g;
}
const SCHOOL = {
  get start() {
    return schoolGeral_().start;
  },
  get end() {
    return schoolGeral_().end;
  },
  get lesson() {
    return schoolGeral_().lesson;
  },
  get half() {
    return schoolGeral_().half;
  },
  get brk() {
    return schoolGeral_().brk;
  },
};
const MAX_REQUEST_DAYS = 30; // pedido de requisição prolongada: máximo de dias
const DIAS_SEMANA = [
  "domingo",
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
];

function pad2_(n) {
  return (n < 10 ? "0" : "") + n;
}
function hhmm_(min) {
  return pad2_(Math.floor(min / 60)) + ":" + pad2_(min % 60);
}
function localParts_(date) {
  // Uma única chamada a formatDate (antes eram cinco) e fuso memorizado.
  const s = Utilities.formatDate(date, tz_(), "yyyy-MM-dd u H mm Z").split(" ");
  return {
    day: s[0],
    dow: Number(s[1]),
    min: Number(s[2]) * 60 + Number(s[3]),
    off: s[4].slice(0, 3) + ":" + s[4].slice(3),
  };
}
function dateAt_(day, min, off) {
  return new Date(day + "T" + hhmm_(min) + ":00" + off);
}

// Fins de aula (de 45 em 45 minutos): 09:15, 10:00 | 11:00, 11:45 | 12:45, 13:30 | 14:30, 15:15 | 16:15, 17:00
function periodEnds_() {
  const out = [];
  let t = SCHOOL.start;
  while (t + SCHOOL.lesson <= SCHOOL.end) {
    out.push(
      { min: t + SCHOOL.half, kind: "meio" },
      { min: t + SCHOOL.lesson, kind: "fim" },
    );
    t += SCHOOL.lesson + SCHOOL.brk;
  }
  return out;
}

// Opções de devolução para uma requisição feita "agora": só dentro do mesmo dia escolar
// (se já passou o horário, ou for fim de semana, é o próximo dia escolar). Isto é o "máximo um dia".
function schoolSlots_(now) {
  const p = localParts_(now);
  let day = p.day,
    dow = p.dow,
    off = p.off,
    same = false;
  if (p.dow <= 5 && p.min < SCHOOL.end) same = true;
  else {
    let d = now;
    for (let i = 0; i < 8; i++) {
      d = new Date(d.getTime() + 86400000);
      const q = localParts_(d);
      if (q.dow <= 5) {
        day = q.day;
        dow = q.dow;
        off = q.off;
        break;
      }
    }
  }
  const slots = periodEnds_()
    .filter((e) => !same || e.min > p.min)
    .map((e) => ({
      iso: dateAt_(day, e.min, off).toISOString(),
      min: e.min,
      fim: e.kind === "fim",
      label:
        hhmm_(e.min) +
        (e.kind === "fim" ? " — fim da aula" : " — fim dos primeiros 45 min"),
    }));
  const tomorrow = localParts_(new Date(now.getTime() + 86400000)).day;
  const dayLabel = same
    ? "hoje"
    : day === tomorrow
      ? "amanhã"
      : DIAS_SEMANA[dow % 7] +
        " (" +
        day.slice(8, 10) +
        "/" +
        day.slice(5, 7) +
        ")";
  // Sugestão: o fim do bloco de 90 minutos em curso (às 08:50 → 10:00); se estiver num intervalo, o do bloco seguinte.
  const sug = slots.filter((x) => x.fim)[0] || slots[0];
  return {
    day: day,
    dayLabel: dayLabel,
    slots: slots,
    def: sug ? sug.iso : "",
    max: slots.length ? slots[slots.length - 1].iso : "",
  };
}
function validLoanDeadline_(iso, now) {
  const t = new Date(iso).getTime();
  if (!iso || isNaN(t)) return null;
  return schoolSlots_(now).slots.some((s) => new Date(s.iso).getTime() === t)
    ? new Date(t)
    : null;
}
// Fim do dia escolar, "dias" dias depois (se cair ao fim de semana, passa para o dia escolar seguinte).
function endOfSchoolDayAfter_(now, dias) {
  let d = new Date(now.getTime() + dias * 86400000);
  for (let i = 0; i < 8 && localParts_(d).dow > 5; i++)
    d = new Date(d.getTime() + 86400000);
  const p = localParts_(d);
  return dateAt_(p.day, SCHOOL.end, p.off);
}

function availableOf_(item) {
  return saldoItem_(item);
}

// Por (item|pessoa): as peças ainda por devolver, com o respetivo prazo. As devoluções abatem
// primeiro as requisições mais antigas (FIFO). Requisições antigas, sem prazo, nunca ficam "em atraso".
function remainingPieces_(movs) {
  const lev = {},
    ret = {};
  movs.forEach((m) => {
    const key = m.itemId + "|" + m.pinHash;
    const q = Number(m.quantidade) || 0;
    if (m.tipo === "levantamento")
      (lev[key] = lev[key] || []).push({
        q: q,
        prazo: m.prazo ? String(m.prazo) : "",
      });
    else if (m.tipo === "devolucao") ret[key] = (ret[key] || 0) + q;
  });
  Object.keys(lev).forEach((k) => {
    let r = ret[k] || 0;
    const rest = [];
    lev[k].forEach((p) => {
      if (r >= p.q) {
        r -= p.q;
        return;
      }
      rest.push({ q: p.q - r, prazo: p.prazo });
      r = 0;
    });
    if (rest.length) lev[k] = rest;
    else delete lev[k];
  });
  return lev;
}
function pieceDeadline_(parts, now) {
  let prazo = "",
    atraso = false;
  parts.forEach((p) => {
    if (!p.prazo) return;
    const t = new Date(p.prazo).getTime();
    if (isNaN(t)) return;
    if (!prazo || t < new Date(prazo).getTime())
      prazo = new Date(t).toISOString();
    if (t < now.getTime()) atraso = true;
  });
  return { prazo: prazo, atraso: atraso };
}

/* ===================== PEDIDOS DE REQUISIÇÃO PROLONGADA ===================== */

function mailHtml_(titulo, paragrafos) {
  return (
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1a1a1a;text-align:left">' +
    '<h2 style="margin:0 0 12px 0;font-size:18px">' +
    escapeHtml_(titulo) +
    "</h2>" +
    paragrafos
      .map((p) => '<p style="margin:0 0 12px 0">' + escapeHtml_(p) + "</p>")
      .join("") +
    emailAssinaturaHtml_() +
    "</div>"
  );
}

// A pessoa pede para ficar com o equipamento mais do que o dia escolar. O pedido tem de dizer por quantos dias.
function api_createLoanRequest(
  cabinetId,
  itemId,
  pinHash,
  quantidade,
  dias,
  motivo,
  pedidoId,
) {
  const chave = chavePedido_(pedidoId);
  if (chave) {
    const antigo = lerDuravel_("req_" + chave.slice(4));
    if (antigo) {
      try {
        return JSON.parse(antigo);
      } catch (e) {
        /* registo inválido: segue */
      }
    }
  }
  const cab = cabPorId_(cabinetId);
  const itFound = itemPorId_(itemId);
  const item = itFound && itFound.armarioId === cabinetId ? itFound : null;
  const user = userPorHash_(pinHash);
  if (!cab || !item || !user) return { ok: false, error: "dados_invalidos" };
  if (!isUserActive_(user)) return { ok: false, error: "utilizador_inativo" };
  if (!cabAtiva_(cab)) return { ok: false, error: "armario_indisponivel" };
  if (item.categoria !== "equipamento")
    return { ok: false, error: "so_equipamento" };
  const qty = Math.floor(Number(quantidade));
  if (!qty || qty <= 0) return { ok: false, error: "quantidade_invalida" };
  const nd = Math.floor(Number(dias));
  if (!nd || nd < 2 || nd > MAX_REQUEST_DAYS)
    return { ok: false, error: "dias_invalidos" };
  const why = safeText_(motivo, 300);
  if (why.trim().length < 3) return { ok: false, error: "detalhes_em_falta" };
  const reqs = rowsToObjects_(sheet_(SHEETS.REQ));
  if (
    reqs.some(
      (r) =>
        r.pinHash === pinHash && r.itemId === itemId && r.estado === "pendente",
    )
  )
    return { ok: false, error: "ja_pendente" };
  if (qty > availableOf_(item)) return { ok: false, error: "sem_stock" };

  const id = newId_();
  sheet_(SHEETS.REQ).appendRow([
    id,
    nowIso_(),
    cab.id,
    cab.nome,
    item.id,
    item.nome,
    item.unidade,
    qty,
    pinHash,
    user.nome,
    user.role,
    nd,
    why,
    "pendente",
    "",
    "",
    "",
    "",
  ]);
  SpreadsheetApp.flush();
  if (chave)
    guardarDuravel_(
      "req_" + chave.slice(4),
      JSON.stringify({ ok: true, id: id }),
      600,
    );

  const to = String(
    getCfg_("emailPedidos") ||
      getCfg_("emailStockBaixo") ||
      getCfg_("emailDanificado") ||
      "",
  ).trim();
  if (!to)
    logNotification_(
      "pedido",
      "",
      "ignorado",
      "Email de pedidos não configurado (item: " + item.nome + ")",
    );
  else {
    const txt =
      user.nome +
      " (" +
      (user.role === "professor" ? "professor" : "aluno") +
      ") pede para ficar com " +
      qty +
      ' un de "' +
      item.nome +
      '" (' +
      cab.nome +
      ") durante " +
      nd +
      " dias.\n\nMotivo: " +
      why;
    sendNotification_(
      "pedido",
      to,
      "📥 Pedido de requisição prolongada — " + item.nome,
      txt +
        "\n\nAbre o painel de administração → Pedidos para aceitar ou recusar.\n\n— Notificação automática do Inventário CTE",
      mailHtml_("Pedido de requisição prolongada", [
        txt.split("\n")[0],
        "Motivo: " + why,
        "Abre o painel de administração → Pedidos para aceitar ou recusar.",
      ]),
    );
  }
  return { ok: true, id: id };
}

function api_adminDecideRequest(token, id, aceitar, nota) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };

  // A decisão e o movimento entram juntos: dois cliques seguidos já não podem aceitar o mesmo pedido duas vezes.
  const d = withStockLock_(function () {
    const sh = sheet_(SHEETS.REQ);
    const r = rowsToObjects_(sh).find((x) => x.id === id);
    if (!r) return { erro: "nao_encontrado" };
    if (r.estado !== "pendente") return { erro: "ja_decidido" };
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const setCol = (col, v) => {
      const c = headers.indexOf(col) + 1;
      if (c > 0) sh.getRange(r._row, c).setValue(v);
    };
    const user = userPorHash_(r.pinHash);
    const notaTxt = safeText_(nota, 300);
    const when = nowIso_();
    let prazoIso = "",
      movId = "",
      item = null;

    if (aceitar) {
      item = itemPorId_(r.itemId);
      if (!item || !user) return { erro: "dados_invalidos" };
      if (!isUserActive_(user)) return { erro: "utilizador_inativo" };
      const qty = Number(r.quantidade) || 0;
      if (qty > availableOf_(item)) return { erro: "sem_stock" };
      prazoIso = endOfSchoolDayAfter_(
        new Date(),
        Number(r.dias) || 2,
      ).toISOString();
      movId = newId_();
      movAppend_([
        movId,
        when,
        r.armarioId,
        r.armarioNome,
        item.id,
        item.nome,
        item.categoria,
        item.unidade,
        r.pinHash,
        user.nome,
        user.role,
        "levantamento",
        qty,
        "",
        "",
        "",
        "",
        prazoIso,
      ]);
    }
    setCol("estado", aceitar ? "aceite" : "recusado");
    setCol("decididoEm", when);
    setCol("nota", notaTxt);
    setCol("prazo", prazoIso);
    setCol("movId", movId);
    SpreadsheetApp.flush();
    return {
      ok: true,
      r: r,
      user: user,
      item: item,
      prazoIso: prazoIso,
      notaTxt: notaTxt,
    };
  });
  if (!d.ok) return { ok: false, error: d.erro || d.error || "ocupado" };

  // Fora do bloqueio: email (lento) e reavaliação do alerta de stock.
  const r = d.r,
    user = d.user,
    prazoIso = d.prazoIso,
    notaTxt = d.notaTxt;
  if (aceitar && d.item) {
    try {
      checkAndNotifyLowStock_(d.item);
    } catch (e) {
      console.error("stock: " + (e && e.message ? e.message : e));
    }
  }
  const email = user ? String(user.email || "").trim() : "";
  if (email) {
    const tipoModelo = aceitar ? "pedido_aceite" : "pedido_recusado";
    const rMsg = emailAvisoRender_(
      tipoModelo,
      emailModeloCorpoEmUso_(tipoModelo),
      {
        nome: user ? user.nome : r.nomeUser,
        item: r.itemNome,
        valencia: r.armarioNome,
        quantidade: String(r.quantidade || ""),
        dias: String(r.dias || ""),
        prazo: prazoIso ? fmtDatePt_(prazoIso) : "",
        nota: notaTxt ? "Nota do responsável: " + notaTxt : "",
      },
      emailModeloAssuntoEmUso_(tipoModelo),
    );
    sendNotification_(
      "pedido",
      email,
      rMsg.subject,
      rMsg.text,
      rMsg.html,
    );
  }
  return { ok: true, prazo: prazoIso };
}

/* ===================== LEMBRETES DE ATRASO ===================== */

// Em dias de aulas, entre as 08h e as 18h, avisa por email quem tem material em atraso
// (no máximo um email por pessoa e por dia) e envia um aviso preventivo antes do fim do prazo
// (até ~2h30 antes do prazo, ou na manhã do último dia para empréstimos de vários dias).
function runOverdueReminders_(now) {
  if (getCfg_("atrasoLembretes") === "nao") return 0;
  const p = localParts_(now);
  if (p.dow > 5 || p.min < 8 * 60 || p.min >= 18 * 60) return 0;
  const outstanding = computeOutstanding_(now);
  if (!outstanding.length) return 0;
  const hoje = dayKey_(p.day);
  const nowTs = now.getTime();
  const ultimo = {};
  rowsToObjects_(sheet_(SHEETS.CFG)).forEach((c) => {
    ultimo[c.chave] = c.valor;
  });
  const users = {};
  rowsToObjects_(sheet_(SHEETS.USER)).forEach((u) => {
    users[u.pinHash] = u;
  });

  const corpoAtraso = emailModeloCorpoEmUso_("atraso");
  const assuntoAtraso = emailModeloAssuntoEmUso_("atraso");
  const corpoPrev = emailModeloCorpoEmUso_("prazo_proximo");
  const assuntoPrev = emailModeloAssuntoEmUso_("prazo_proximo");

  const late = outstanding.filter((o) => o.atraso);
  const por = {};
  late.forEach((o) => {
    (por[o.pinHash] = por[o.pinHash] || []).push(o);
  });
  let n = 0;
  const avisadoHoje = {};
  Object.keys(por).forEach((h) => {
    const u = users[h];
    const email = u ? String(u.email || "").trim() : "";
    const chave = "lembrete_" + String(h).slice(0, 16);
    if (!email || String(ultimo[chave] || "") === hoje) return;
    const linhas = por[h].map(
      (o) =>
        fmtNum_(o.qty) +
        " " +
        unitLabelServer_(o.unidade) +
        ' de "' +
        o.itemNome +
        '" (' +
        o.armarioNome +
        ") — devia ter sido devolvido até " +
        fmtDatePt_(o.prazo),
    );
    const link = getAppUrl_() + (isProfRole_(u.role) ? "?prof=1" : "");
    const rMsg = emailAvisoRender_(
      "atraso",
      corpoAtraso,
      {
        nome: u.nome,
        itens: linhas.map((l) => "- " + l).join("\n"),
        itensLista: linhas,
        link: link,
      },
      assuntoAtraso,
    );
    const r = sendNotification_(
      "atraso",
      email,
      rMsg.subject,
      rMsg.text,
      rMsg.html,
    );
    if (r.ok) {
      setCfg_(chave, hoje);
      avisadoHoje[h] = true;
      n++;
    }
  });

  // Aviso preventivo (antes de entrar em atraso): até ~2h30 antes da hora limite,
  // ou entre as 08h00 e as 10h30 no dia de devolução se terminar mais tarde nesse dia.
  const porPrev = {};
  outstanding.forEach((o) => {
    if (o.atraso || !o.prazo) return;
    const dl = new Date(o.prazo);
    const dlTs = dl.getTime();
    if (isNaN(dlTs) || dlTs <= nowTs) return;
    const diff = dlTs - nowTs;
    const dlDay = dayKey_(localParts_(dl).day);
    const perto = diff <= 2.5 * 3600000;
    const manhaUltimoDia = dlDay === hoje && p.min >= 8 * 60 && p.min <= 10 * 60 + 30 && diff > 2.5 * 3600000;
    if (perto || manhaUltimoDia) {
      (porPrev[o.pinHash] = porPrev[o.pinHash] || []).push(o);
    }
  });
  Object.keys(porPrev).forEach((h) => {
    if (avisadoHoje[h]) return;
    const u = users[h];
    const email = u ? String(u.email || "").trim() : "";
    const chavePrev = "avprev_" + String(h).slice(0, 16);
    if (!email || String(ultimo[chavePrev] || "") === hoje) return;
    const linhas = porPrev[h].map(
      (o) =>
        fmtNum_(o.qty) +
        " " +
        unitLabelServer_(o.unidade) +
        ' de "' +
        o.itemNome +
        '" (' +
        o.armarioNome +
        ") — prazo termina " +
        fmtDatePt_(o.prazo),
    );
    const link = getAppUrl_() + (isProfRole_(u.role) ? "?prof=1" : "");
    const rMsg = emailAvisoRender_(
      "prazo_proximo",
      corpoPrev,
      {
        nome: u.nome,
        itens: linhas.map((l) => "- " + l).join("\n"),
        itensLista: linhas,
        link: link,
      },
      assuntoPrev,
    );
    const r = sendNotification_(
      "prazo_proximo",
      email,
      rMsg.subject,
      rMsg.text,
      rMsg.html,
    );
    if (r.ok) {
      setCfg_(chavePrev, hoje);
      n++;
    }
  });
  return n;
}

/* ===================== DANO ASSINALADO DEPOIS DA DEVOLUÇÃO ===================== */

// O aluno assinala, no mesmo dia, que um equipamento já devolvido (por ele ou registado pelo administrador) estava danificado.
function api_reportDamageLater(cabinetId, movId, pinHash, detalhes) {
  const user = userPorHash_(pinHash);
  if (!user) return { ok: false, error: "dados_invalidos" };
  if (!isUserActive_(user)) return { ok: false, error: "utilizador_inativo" };
  const sh = sheet_(SHEETS.MOV);
  const m = movBuscarPorId_(movId);
  if (
    !m ||
    m.tipo !== "devolucao" ||
    m.pinHash !== pinHash ||
    m.armarioId !== cabinetId
  )
    return { ok: false, error: "nao_encontrado" };
  if (m.estado === "danificado") return { ok: false, error: "ja_danificado" };
  const now = new Date();
  if (localParts_(new Date(m.timestamp)).day !== localParts_(now).day)
    return { ok: false, error: "fora_do_dia" };
  const d = detalhes || {};
  const funcional = String(d.funcional || "");
  const como = safeText_(d.como),
    ocorrencia = safeText_(d.ocorrencia);
  if (
    ["sim", "parcial", "nao"].indexOf(funcional) === -1 ||
    como.trim().length < 3 ||
    ocorrencia.trim().length < 3
  )
    return { ok: false, error: "detalhes_em_falta" };

  const origem = m.estado === "reposto_admin" ? "admin" : "manual";
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const set = (col, v) => {
    const c = headers.indexOf(col) + 1;
    if (c > 0) sh.getRange(m._row, c).setValue(v);
  };
  const marcadoEm = nowIso_();
  set("estado", "danificado");
  set("danoFuncional", funcional);
  set("danoComo", como);
  set("danoOcorrencia", ocorrencia);
  set("danoMarcadoEm", marcadoEm);
  set("devolucaoOrigem", origem);
  movInvalidar_();
  resumoDanoAdd_(
    Object.assign({}, m, {
      estado: "danificado",
      danoFuncional: funcional,
      danoComo: como,
      danoOcorrencia: ocorrencia,
      danoMarcadoEm: marcadoEm,
      devolucaoOrigem: origem,
    }),
  );
  SpreadsheetApp.flush();

  const item = itemPorId_(m.itemId);
  const cab = cabPorId_(m.armarioId) || { nome: m.armarioNome, sala: "" };
  notifyDamaged_(
    cab,
    item || { nome: m.itemNome, unidade: m.unidade },
    Number(m.quantidade) || 0,
    user,
    { funcional: funcional, como: como, ocorrencia: ocorrencia },
    { origem: origem, devolvidoEm: m.timestamp, marcadoEm: marcadoEm },
  );
  if (item) checkAndNotifyLowStock_(item); // a disponibilidade pode ter mudado
  return { ok: true };
}

/* ===================== ÁREA DO PROFESSOR ===================== */

const FB_TYPES = {
  danificado: "Equipamento danificado",
  em_falta: "Item não encontrado na valência",
  melhoria: "Sugestão de melhoria",
  aquisicao: "Sugestão de aquisição",
  outro: "Outro",
};
const FB_STATES = ["novo", "visto", "tratado"];
const BUG_SEVERIDADES = { baixa: "Baixa", media: "Média", alta: "Alta" };
const MAX_PROF_DAYS = 365; // só uma guarda contra erros de escrita; não há limite "de negócio"

// Entrada com o PIN pessoal (o mesmo do quiosque). Usa o mesmo bloqueio por tentativas, em separado ('prof').
function api_profLogin(pin, deviceId) {
  const r = api_validatePin(pin, "prof", deviceId);
  if (!r.ok) return r;
  if (!isProfRole_(r.role)) return { ok: false, naoProfessor: true };
  const token = newId_();
  guardarDuravel_("prof_" + token, r.pinHash, SESSION_TTL_SEC);
  return { ok: true, token: token, nome: r.nome };
}
function api_profLogout(token) {
  if (tokenValido_(token)) removerDuravel_("prof_" + token);
  return { ok: true };
}
// Confirma a sessão e que a pessoa continua a ser professor ativo (se for desativada, perde o acesso logo).
function checkProf_(token) {
  if (!tokenValido_(token)) return null;
  const h = lerDuravel_("prof_" + token);
  if (!h) return null;
  const u = userPorHash_(h);
  if (!u || !isProfRole_(u.role) || !isUserActive_(u)) return null;
  return { pinHash: h, nome: u.nome };
}

// Todo o inventário (todas as valências), o material que o professor tem e os seus envios de feedback.
function api_profData(token) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const now = new Date(),
    nowT = now.getTime();
  const cabs = cabsLista_();
  const cabById = {};
  cabs.forEach((c) => {
    cabById[c.id] = c;
  });
  const cabsVisiveis = cabs.filter(cabAtiva_); // as valências desativadas não aparecem ao professor
  const netMap = netMapa_();
  const repMap = reposMapa_();
  const dmgStatus = getDamageStatus_();
  const unav = indisponMapa_(dmgStatus);
  const resAll = rowsToObjects_(sheet_(SHEETS.RES));
  const resItem = {};
  resAll.forEach((r) => {
    if (r.estado !== "ativa" || new Date(r.fim).getTime() <= nowT) return;
    (resItem[r.itemId] = resItem[r.itemId] || []).push({
      inicio: r.inicio,
      fim: r.fim,
      qty: Number(r.quantidade) || 0,
      meu: r.pinHash === p.pinHash,
    });
  });
  const pieces = posseMapa_();
  const empPorItem = {};
  const holdings = [];
  const itemById = {};
  const allItems = itemsLista_().filter(
    (i) => cabById[i.armarioId],
  );
  // itemById inclui os itens de valências desativadas: o material que o professor ainda tem
  // continua a aparecer em "material por devolver", mesmo que a valência esteja escondida.
  allItems.forEach((i) => {
    itemById[i.id] = i;
  });

  Object.keys(pieces).forEach((key) => {
    const parts = key.split("|");
    const it = itemById[parts[0]];
    if (!it) return;
    const qty = pieces[key].reduce((t, x) => t + x.q, 0);
    if (qty <= 0) return;
    if (it.categoria === "equipamento") {
      pieces[key].forEach((x) => {
        if (x.q > 0 && x.prazo) {
          (empPorItem[it.id] = empPorItem[it.id] || []).push({
            qty: x.q,
            prazo: String(x.prazo),
          });
        }
      });
    }
    if (parts[1] !== p.pinHash) return;
    const dl = pieceDeadline_(pieces[key], now);
    holdings.push({
      id: it.id,
      nome: it.nome,
      unidade: it.unidade,
      armarioNome: cabById[it.armarioId].nome,
      qty: qty,
      prazo: dl.prazo,
      atraso: dl.atraso,
    });
  });

  const items = allItems
    .filter((i) => cabAtiva_(cabById[i.armarioId]))
    .map((i) => {
      const un = unav[i.id] || 0;
      const capacidade = Math.max(
        0,
        (Number(i.stockInicial) || 0) + (repMap[i.id] || 0) - un,
      );
      return {
        id: i.id,
        armarioId: i.armarioId,
        armarioNome: cabById[i.armarioId].nome,
        sala: cabById[i.armarioId].sala,
        nome: i.nome,
        categoria: i.categoria,
        unidade: i.unidade,
        saldo: Math.max(
          0,
          (Number(i.stockInicial) || 0) + (netMap[i.id] || 0) - un,
        ),
        capacidade: capacidade,
        indisponivel: un,
        emprestimos: empPorItem[i.id] || [],
        reservas: (resItem[i.id] || []).sort((a, b) =>
          String(a.inicio).localeCompare(String(b.inicio)),
        ),
      };
    });

  const byTimeDesc = (a, b) =>
    String(b.timestamp).localeCompare(String(a.timestamp));
  const seen = {},
    recentes = [],
    prefsPorItem = {};
  let varridos = 0;
  movVarrerAtras_((m) => {
    varridos++;
    if (m.pinHash === p.pinHash && (m.tipo === "levantamento" || m.tipo === "consumo")) {
      const it = itemById[m.itemId];
      if (it && !prefsPorItem[m.itemId]) {
        let diasHabitual = 0;
        if (m.tipo === "levantamento" && m.prazo && m.timestamp) {
          try {
            const dIni = localParts_(new Date(m.timestamp)).day;
            const dFim = localParts_(new Date(m.prazo)).day;
            const diffD = Math.round((new Date(dFim).getTime() - new Date(dIni).getTime()) / 86400000);
            if (diffD >= 1 && diffD <= MAX_PROF_DAYS) diasHabitual = diffD;
          } catch (e) {}
        }
        prefsPorItem[m.itemId] = {
          qty: Number(m.quantidade) || 1,
          dias: diasHabitual,
        };
      }
      if (m.tipo === "levantamento" && it && it.categoria === "equipamento" && !seen[m.itemId] && recentes.length < 4) {
        seen[m.itemId] = true;
        recentes.push({ itemId: m.itemId, qty: Number(m.quantidade) || 1 });
      }
    }
    return recentes.length >= 4 && varridos >= 300;
  }, false, 600);

  const favoritos = rowsToObjects_(sheet_(SHEETS.FAV))
    .filter((f) => f.pinHash === p.pinHash)
    .map((f) => f.itemId);

  const colegas = rowsToObjects_(sheet_(SHEETS.USER))
    .filter((u) => isUserActive_(u) && isProfRole_(u.role) && u.pinHash !== p.pinHash)
    .map((u) => ({
      id: colegaIdOf_(u.pinHash),
      nome: u.nome,
    }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)));

  const kits = profKitsDe_(p.pinHash);

  const reservas = resAll
    .filter((r) => r.pinHash === p.pinHash)
    .map((r) => ({
      id: r.id,
      itemId: r.itemId,
      itemNome: r.itemNome,
      armarioNome: r.armarioNome,
      unidade: r.unidade,
      quantidade: Number(r.quantidade) || 0,
      inicio: r.inicio,
      fim: r.fim,
      motivo: r.motivo || "",
      estado: r.estado,
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)))
    .slice(0, 50);

  const danificados = danosLista_()
    .filter((m) => m.pinHash === p.pinHash)
    .sort(byTimeDesc)
    .slice(0, 30)
    .map((m) => {
      const st = dmgStatus[m.movId] || {};
      return {
        itemNome: m.itemNome,
        armarioNome: m.armarioNome,
        unidade: m.unidade,
        quantidade: Number(m.quantidade) || 0,
        timestamp: m.timestamp,
        estadoReparacao: st.estado || "por_avaliar",
        nota: st.nota || "",
        atualizadoEm: st.atualizadoEm || "",
      };
    });

  const feedback = rowsToObjects_(sheet_(SHEETS.FB))
    .filter((f) => f.pinHash === p.pinHash)
    .map((f) => ({
      criadoEm: f.criadoEm,
      tipo: f.tipo,
      armarioNome: f.armarioNome || "",
      itemNome: f.itemNome || "",
      mensagem: f.mensagem || "",
      estado: f.estado || "novo",
      origem: f.origem || "",
      contexto: f.contexto || "",
      severidade: f.severidade || "",
      contacto: f.contacto || "",
      atualizadoEm: f.atualizadoEm || "",
    }))
    .sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)))
    .slice(0, 30);

  const aberturasExpiradas = pcAlertasAberturaExpirada_(now)
    .filter((x) => x.abertoPorPinHash === p.pinHash)
    .map((x) => ({
      id: x.id,
      salaId: x.salaId,
      salaNome: x.salaNome,
      motivo: x.motivo,
      fimPrevisto: x.fimPrevisto,
      fimEfetivo: x.fimEfetivo,
      estado: x.estado,
      expiradaAtiva: x.expiradaAtiva,
      pcsCount: x.pcsCount,
      pcsNomes: x.pcsNomes,
    }));

  const sl = schoolSlots_(now);
  return {
    ok: true,
    user: { nome: p.nome },
    appUrl: getAppUrl_(),
    cabinets: cabsVisiveis.map((c) => ({
      id: c.id,
      nome: c.nome,
      sala: c.sala,
    })),
    items: items,
    holdings: holdings,
    feedback: feedback,
    favoritos: favoritos,
    recentes: recentes,
    prefsPorItem: prefsPorItem,
    colegas: colegas,
    kits: kits,
    reservas: reservas,
    danificados: danificados,
    aberturasExpiradas: aberturasExpiradas,
    slots: sl.slots,
    slotDay: sl.dayLabel,
  };
}

// Requisição de equipamento: até uma hora do dia escolar, OU vários dias — sem pedido nem aprovação.
function api_profRequisitar(
  token,
  itemId,
  quantidade,
  prazoIso,
  dias,
  pedidoId,
) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  if (item.categoria !== "equipamento")
    return { ok: false, error: "so_equipamento" };
  const qty = Math.floor(Number(quantidade));
  const nd = Math.floor(Number(dias) || 0);
  if (nd > MAX_PROF_DAYS) return { ok: false, error: "dias_invalidos" };
  if (nd >= 1) {
    return registrarMovimento_(
      item.armarioId,
      itemId,
      p.pinHash,
      "levantamento",
      qty,
      "",
      null,
      null,
      { prazoDate: endOfSchoolDayAfter_(new Date(), nd), pedidoId: pedidoId },
    );
  }
  return registrarMovimento_(
    item.armarioId,
    itemId,
    p.pinHash,
    "levantamento",
    qty,
    "",
    null,
    prazoIso,
    { pedidoId: pedidoId },
  );
}

function api_profConsumo(token, itemId, quantidade, pedidoId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  if (item.categoria !== "consumivel")
    return { ok: false, error: "so_consumivel" };
  return registrarMovimento_(
    item.armarioId,
    itemId,
    p.pinHash,
    "consumo",
    quantidade,
    "",
    null,
    null,
    { pedidoId: pedidoId },
  );
}

// Feedback: equipamento danificado, melhoria, sugestão de aquisição, outro. Fica na folha "Feedback" e avisa por email.
function api_profSendFeedback(token, tipo, armarioId, itemNome, mensagem) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  if (!FB_TYPES[tipo]) return { ok: false, error: "tipo_invalido" };
  const msg = safeText_(mensagem, 1000);
  if (msg.trim().length < 5) return { ok: false, error: "mensagem_curta" };
  const item = safeText_(itemNome, 120);
  const cab = armarioId ? cabPorId_(armarioId) : null;
  const id = newId_();
  sheet_(SHEETS.FB).appendRow([
    id,
    nowIso_(),
    p.pinHash,
    p.nome,
    tipo,
    cab ? cab.id : "",
    cab ? cab.nome : "",
    item,
    msg,
    "novo",
    "",
  ]);
  SpreadsheetApp.flush();

  const to = String(
    tipo === "danificado"
      ? getCfg_("emailDanificado") ||
          getCfg_("emailPedidos") ||
          getCfg_("emailStockBaixo")
      : getCfg_("emailPedidos") ||
          getCfg_("emailStockBaixo") ||
          getCfg_("emailDanificado") ||
          "",
  ).trim();
  if (!to) {
    logNotification_(
      "feedback",
      "",
      "ignorado",
      "Email não configurado (feedback de " + p.nome + ")",
    );
  } else {
    const linhas = [
      p.nome + " (professor) enviou feedback: " + FB_TYPES[tipo] + ".",
    ];
    if (cab) linhas.push("Valência: " + cab.nome + " (" + cab.sala + ")");
    if (item) linhas.push("Item: " + item);
    linhas.push("Mensagem: " + msg);
    sendNotification_(
      "feedback",
      to,
      "💬 Feedback — " + FB_TYPES[tipo],
      linhas.join("\n") +
        "\n\nAbre o painel de administração → Feedback.\n\n— Notificação automática do Inventário CTE",
      mailHtml_(
        "Feedback de professor",
        linhas.concat(["Abre o painel de administração → Feedback."]),
      ),
    );
  }
  return { ok: true, id: id };
}

// Reporte de bugs do sistema. Pode ser enviado de qualquer ecrã, mesmo antes de haver sessão.
// A mensagem e o contexto técnico ficam na folha "Feedback" com tipo "bug"; o painel mostra-os no menu Feedback.
function api_reportBug(dados, sessao) {
  dados = dados || {};
  sessao = sessao || {};
  const msg = safeText_(dados.mensagem, 2000);
  if (msg.trim().length < 10) return { ok: false, error: "mensagem_curta" };
  const sev = BUG_SEVERIDADES[dados.severidade] ? dados.severidade : "media";
  const origem = safeText_(dados.origem, 200);
  const contexto = safeText_(dados.contexto, 1500);
  const contacto = safeText_(dados.contacto, 150);

  // Identifica quem reportou apenas através de sessões válidas; nunca confia em nomes enviados pelo cliente.
  let pinHash = "",
    nomeUser = "Anónimo";
  try {
    if (sessao.adminToken && checkAdmin_(sessao.adminToken))
      nomeUser = "Administração";
    else {
      const prof = sessao.profToken ? checkProf_(sessao.profToken) : null;
      if (prof) {
        pinHash = prof.pinHash;
        nomeUser = prof.nome;
      } else {
        const k = sessao.kioskToken ? kioskSessao_(sessao.kioskToken) : null;
        if (k) {
          pinHash = k.pinHash;
          nomeUser = k.nome;
        }
      }
    }
  } catch (e) {
    /* sem sessão: fica anónimo */
  }

  // Trava contra spam (a API é pública): limite por dispositivo (5/min) + limite global (30/min).
  const cache = CacheService.getScriptCache();
  const devBug = secDevice_(sessao.deviceId);
  const devKey = "bugrate_d_" + devBug.bucket;
  const nDev = Number(cache.get(devKey) || "0") + 1;
  if (nDev > 5) return { ok: false, error: "demasiado_rapido" };
  const nRate = Number(cache.get("bugrate") || "0") + 1;
  if (nRate > 30) return { ok: false, error: "demasiado_rapido" };
  cache.put(devKey, String(nDev), 60);
  cache.put("bugrate", String(nRate), 60);

  // Evita duplicados por duplo clique / reenvio do mesmo formulário (2 minutos).
  const pedidoId = /^[0-9a-f-]{20,40}$/i.test(String(dados.pedidoId || ""))
    ? String(dados.pedidoId)
    : "";
  const chaveDup =
    "bugdup_" +
    hash_(pedidoId || nomeUser + "|" + origem + "|" + msg).slice(0, 24);
  if (cache.get(chaveDup)) return { ok: true, duplicado: true };
  cache.put(chaveDup, "1", 120);

  const id = newId_();
  try {
    sheet_(SHEETS.FB).appendRow([
      id,
      nowIso_(),
      pinHash,
      nomeUser,
      "bug",
      "",
      "",
      "",
      msg,
      "novo",
      "",
      origem,
      contexto,
      sev,
      contacto,
    ]);
    SpreadsheetApp.flush();
  } catch (e) {
    cache.remove(chaveDup); // não deixa o relatório bloqueado por um erro de escrita
    throw e;
  }

  const to = String(
    getCfg_("emailBugs") ||
      getCfg_("emailPedidos") ||
      getCfg_("emailStockBaixo") ||
      getCfg_("emailDanificado") ||
      "",
  ).trim();
  if (!to) {
    logNotification_(
      "bug",
      "",
      "ignorado",
      "Email de bugs não configurado (reportado por " + nomeUser + ")",
    );
  } else {
    const linhas = [
      nomeUser + " reportou um bug (" + BUG_SEVERIDADES[sev] + ").",
      "Ecrã: " + (origem || "—"),
    ];
    if (contacto) linhas.push("Contacto: " + contacto);
    linhas.push("", "Mensagem:", msg);
    if (contexto) linhas.push("", "Contexto técnico:", contexto);
    sendNotification_(
      "bug",
      to,
      "🐞 Bug reportado — " + (origem || "Inventário CTE"),
      linhas.join("\n") +
        "\n\nAbre o painel de administração → Feedback.\n\n— Notificação automática do Inventário CTE",
      mailHtml_(
        "Bug reportado",
        linhas.concat(["Abre o painel de administração → Feedback."]),
      ),
    );
  }
  return { ok: true, id: id };
}

function api_adminSetFeedbackState(token, id, estado) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (FB_STATES.indexOf(estado) === -1)
    return { ok: false, error: "estado_invalido" };
  const sh = sheet_(SHEETS.FB);
  const r = rowsToObjects_(sh).find((x) => x.id === id);
  if (!r) return { ok: false, error: "nao_encontrado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(r._row, headers.indexOf("estado") + 1).setValue(estado);
  sh.getRange(r._row, headers.indexOf("atualizadoEm") + 1).setValue(nowIso_());
  SpreadsheetApp.flush();
  return { ok: true };
}

// Devolução feita na área do professor (igual à do quiosque: pode ser parcial e assinalar dano com o questionário).
function api_profDevolver(
  token,
  itemId,
  quantidade,
  danificado,
  detalhes,
  pedidoId,
) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  return registrarMovimento_(
    item.armarioId,
    itemId,
    p.pinHash,
    "devolucao",
    Math.floor(Number(quantidade)),
    danificado ? "danificado" : "ok",
    detalhes || null,
    null,
    { pedidoId: pedidoId },
  );
}

/* ===================== PROFESSOR: DEVOLVER VÁRIOS, PROLONGAR, FAVORITOS, RESERVAS, HISTÓRICO ===================== */

function api_profDevolverVarios(token, lista) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(lista) || !lista.length)
    return { ok: false, error: "lista_vazia" };
  if (lista.length > 50) return { ok: false, error: "lista_grande" };
  const items = itemsLista_();
  // Devolução em lote: tudo dentro do mesmo bloqueio, para não colidir com outra devolução em curso.
  const results = withStockLock_(function () {
    return lista.map((x) => {
      x = x || {};
      const it = items.find((i) => i.id === String(x.itemId));
      if (!it) return { itemId: x.itemId, ok: false, error: "dados_invalidos" };
      const r = registrarMovimento_(
        it.armarioId,
        it.id,
        p.pinHash,
        "devolucao",
        Math.floor(Number(x.quantidade)),
        x.danificado ? "danificado" : "ok",
        x.detalhes || null,
        null,
        { pedidoId: x.pedidoId },
      );
      return { itemId: it.id, ok: !!r.ok, error: r.error || "" };
    });
  });
  // Se o bloqueio não foi obtido, withStockLock_ devolve { ok:false, error:'ocupado' }.
  if (!Array.isArray(results)) return results;
  return {
    ok: true,
    results: results,
    feitos: results.filter((r) => r.ok).length,
  };
}

// Acrescenta dias ao prazo do que o professor tem requisitado (só as linhas ainda por devolver, por ordem FIFO).
function api_profProlongar(token, itemId, dias) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  return withStockLock_(function () {
    return profProlongarCore_(p, itemId, dias);
  });
}
function profProlongarCore_(p, itemId, dias) {
  const nd = Math.floor(Number(dias) || 0);
  if (nd < 1 || nd > MAX_PROF_DAYS)
    return { ok: false, error: "dias_invalidos" };
  const sh = sheet_(SHEETS.MOV);
  const open = movsAbertosDe_(itemId, p.pinHash);
  if (!open.length) return { ok: false, error: "nada_por_devolver" };
  const now = new Date();
  let base = now.getTime();
  open.forEach((m) => {
    const t = new Date(m.prazo).getTime();
    if (m.prazo && !isNaN(t) && t > base) base = t;
  });
  const novo = endOfSchoolDayAfter_(new Date(base), nd);
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  const livres = availableOf_(item);
  if (reservedUnits_(itemId, p.pinHash, new Date(base), novo) > livres)
    return { ok: false, error: "reservado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = headers.indexOf("prazo") + 1;
  open.forEach((m) => sh.getRange(m._row, col).setValue(novo.toISOString()));
  movInvalidar_();
  posseDefinirPrazo_(itemId, p.pinHash, novo.toISOString());
  SpreadsheetApp.flush();
  return { ok: true, prazo: novo.toISOString() };
}

function api_profToggleFavorito(token, itemId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  if (!itemPorId_(itemId))
    return { ok: false, error: "dados_invalidos" };
  const sh = sheet_(SHEETS.FAV);
  const ex = rowsToObjects_(sh).find(
    (f) => f.pinHash === p.pinHash && f.itemId === itemId,
  );
  if (ex) {
    sh.deleteRow(ex._row);
    SpreadsheetApp.flush();
    return { ok: true, fav: false };
  }
  sh.appendRow([p.pinHash, itemId, nowIso_()]);
  SpreadsheetApp.flush();
  return { ok: true, fav: true };
}

// Reservas: soma das reservas ativas (de outras pessoas) que se sobrepõem ao intervalo [from, to].
function reservedUnits_(itemId, exceptHash, from, to) {
  const f = from.getTime(),
    t = to.getTime();
  let s = 0;
  rowsToObjects_(sheet_(SHEETS.RES)).forEach((r) => {
    if (
      r.itemId !== itemId ||
      r.estado !== "ativa" ||
      (exceptHash && r.pinHash === exceptHash)
    )
      return;
    const i = new Date(r.inicio).getTime(),
      e = new Date(r.fim).getTime();
    if (i < t && e > f) s += Number(r.quantidade) || 0;
  });
  return s;
}
// Quando o professor leva o equipamento durante o período da sua reserva, a reserva fica "cumprida".
function fulfillReservations_(pinHash, itemId, now) {
  const sh = sheet_(SHEETS.RES);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const cE = headers.indexOf("estado") + 1,
    cA = headers.indexOf("atualizadoEm") + 1;
  const t = now.getTime();
  rowsToObjects_(sh).forEach((r) => {
    if (r.itemId !== itemId || r.pinHash !== pinHash || r.estado !== "ativa")
      return;
    if (new Date(r.inicio).getTime() <= t && new Date(r.fim).getTime() >= t) {
      sh.getRange(r._row, cE).setValue("cumprida");
      sh.getRange(r._row, cA).setValue(nowIso_());
    }
  });
}

function api_profReservar(
  token,
  itemId,
  quantidade,
  inicioIso,
  fimIso,
  motivo,
) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  const cab = cabPorId_(item.armarioId);
  if (!cabAtiva_(cab))
    return { ok: false, error: "armario_indisponivel" };
  if (item.categoria !== "equipamento")
    return { ok: false, error: "so_equipamento" };
  const qty = Math.floor(Number(quantidade));
  if (!qty || qty <= 0) return { ok: false, error: "quantidade_invalida" };
  const ini = new Date(inicioIso),
    fim = new Date(fimIso),
    now = new Date();
  if (
    isNaN(ini.getTime()) ||
    isNaN(fim.getTime()) ||
    fim.getTime() <= ini.getTime() ||
    fim.getTime() - now.getTime() > 366 * 86400000
  )
    return { ok: false, error: "datas_invalidas" };
  if (ini.getTime() < now.getTime() - 5 * 60000)
    return { ok: false, error: "inicio_passado" };

  // Verificar a disponibilidade e gravar a reserva tem de ser atómico: duas reservas
  // simultâneas do mesmo item podiam passar ambas pela mesma verificação.
  return withStockLock_(function () {
    const unav = indisponMapa_()[itemId] || 0;
    let capacidade = (Number(item.stockInicial) || 0) - unav;
    capacidade += reposMapa_()[itemId] || 0;
    // unidades que, no início da reserva, ainda estarão fora (prazo depois do início)
    let fora = 0;
    const pieces = posseMapa_();
    Object.keys(pieces).forEach((k) => {
      if (k.split("|")[0] !== itemId) return;
      pieces[k].forEach((x) => {
        if (x.prazo && new Date(x.prazo).getTime() > ini.getTime()) fora += x.q;
      });
    });
    const reservado = reservedUnits_(itemId, "", ini, fim);
    const livres = Math.max(0, capacidade - fora - reservado);
    if (qty > livres)
      return { ok: false, error: "sem_disponibilidade", livres: livres };

    const id = newId_();
    sheet_(SHEETS.RES).appendRow([
      id,
      nowIso_(),
      item.armarioId,
      cab ? cab.nome : "—",
      item.id,
      item.nome,
      item.unidade,
      qty,
      p.pinHash,
      p.nome,
      ini.toISOString(),
      fim.toISOString(),
      safeText_(motivo, 200),
      "ativa",
      "",
    ]);
    SpreadsheetApp.flush();
    return { ok: true, id: id };
  });
}

function setReservaEstado_(id, pinHashOrNull, estado) {
  const sh = sheet_(SHEETS.RES);
  const r = rowsToObjects_(sh).find((x) => x.id === id);
  if (!r || (pinHashOrNull && r.pinHash !== pinHashOrNull))
    return { ok: false, error: "nao_encontrado" };
  if (r.estado !== "ativa") return { ok: false, error: "ja_decidido" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(r._row, headers.indexOf("estado") + 1).setValue(estado);
  sh.getRange(r._row, headers.indexOf("atualizadoEm") + 1).setValue(nowIso_());
  SpreadsheetApp.flush();
  return { ok: true };
}
function api_profCancelarReserva(token, id) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  return setReservaEstado_(id, p.pinHash, "cancelada");
}
function api_adminCancelarReserva(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  return setReservaEstado_(id, null, "cancelada");
}

// Histórico pessoal do professor (para consultar e exportar).
function api_profHistory(token) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const meus = [];
  const jaVisto = {};
  movVarrerAtras_((m) => {
    if (m.pinHash === p.pinHash && !jaVisto[m.id]) {
      jaVisto[m.id] = true;
      meus.push(m);
    }
    return meus.length >= 2000;
  }, true);
  const movimentos = meus
    .map((m) => ({
      id: m.id,
      timestamp: m.timestamp,
      armarioNome: m.armarioNome,
      itemId: m.itemId || "",
      itemNome: m.itemNome,
      categoria: m.categoria || "",
      unidade: m.unidade,
      nomeUser: m.nomeUser,
      role: m.role,
      tipo: m.tipo,
      quantidade: Number(m.quantidade) || 0,
      estado: m.estado || "",
      prazo: m.prazo || "",
      danoFuncional: m.danoFuncional || "",
      danoComo: m.danoComo || "",
      danoOcorrencia: m.danoOcorrencia || "",
      danoMarcadoEm: m.danoMarcadoEm || "",
      devolucaoOrigem: m.devolucaoOrigem || "",
      nota: m.nota || "",
    }))
    .sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
    .slice(0, 2000);

  // Aberturas de sala feitas por este professor (registo em AberturasSala).
  const aberturas = rowsToObjects_(sheet_(SHEETS.ABERTURA))
    .filter((a) => String(a.abertoPorPinHash || "") === String(p.pinHash))
    .map((a) => ({
      id: a.id,
      sala: a.salaNome || "",
      inicio: a.inicio || "",
      fimPrevisto: a.fimPrevisto || "",
      fimEfetivo: a.fimEfetivo || "",
      estado: a.estado || "",
      motivo: a.motivo || "",
      fechadoPorNome: a.fechadoPorNome || "",
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)))
    .slice(0, 1000);

  return { ok: true, movimentos: movimentos, aberturas: aberturas };
}

/* ===================== PROFESSOR: PASSAGEM DE TURNO (TRANSFERÊNCIA) E KITS / TURMAS ===================== */

function colegaIdOf_(pinHash) {
  return hash_("col|" + String(pinHash || "")).slice(0, 20);
}

function buildMovLineExtra_(arr18, extraCols) {
  const sh = sheet_(SHEETS.MOV);
  const lastCol = Math.max(sh.getLastColumn(), 18);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const out = arr18.slice();
  while (out.length < headers.length) out.push("");
  if (extraCols) {
    Object.keys(extraCols).forEach((colName) => {
      const idx = headers.indexOf(colName);
      if (idx >= 0) out[idx] = extraCols[colName];
    });
  }
  return out;
}

// Transfere equipamento em posse do professor A diretamente para o professor B
// através de uma saída ('devolucao' estado 'transferido') e uma entrada ('levantamento' estado 'transferido')
// atómicas dentro do bloqueio de stock — mantendo saldos e posse exatos sem forçar devolução física.
function api_profTransferir(token, colegaId, itemId, quantidade, pedidoId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const item = itemPorId_(itemId);
  if (!item) return { ok: false, error: "dados_invalidos" };
  if (item.categoria !== "equipamento")
    return { ok: false, error: "so_equipamento" };
  const cab = cabPorId_(item.armarioId);
  if (!cab) return { ok: false, error: "dados_invalidos" };
  const qty = Math.floor(Number(quantidade));
  if (!qty || qty <= 0) return { ok: false, error: "quantidade_invalida" };

  const cid = String(colegaId || "").trim();
  const dest = rowsToObjects_(sheet_(SHEETS.USER)).find(
    (u) => isUserActive_(u) && isProfRole_(u.role) && colegaIdOf_(u.pinHash) === cid,
  );
  if (!dest) return { ok: false, error: "colega_invalido" };
  if (dest.pinHash === p.pinHash)
    return { ok: false, error: "mesmo_utilizador" };

  const chave = chavePedido_(pedidoId);
  if (chave) {
    const anterior = lerCacheJson_(chave);
    if (anterior) return anterior;
  }

  let notifyInfo = null;
  const res = withStockLock_(function () {
    const userOrig = userPorHash_(p.pinHash);
    if (!userOrig || !isUserActive_(userOrig))
      return { ok: false, error: "utilizador_inativo" };
    if (qty > posseQtd_(itemId, p.pinHash))
      return { ok: false, error: "excede_posse" };

    const open = movsAbertosDe_(itemId, p.pinHash);
    let prazoIso = "";
    for (let i = 0; i < open.length; i++) {
      if (open[i].prazo) {
        const t = new Date(open[i].prazo).getTime();
        if (!isNaN(t)) {
          if (!prazoIso || t < new Date(prazoIso).getTime()) {
            prazoIso = new Date(t).toISOString();
          }
        }
      }
    }
    if (!prazoIso) prazoIso = endOfSchoolDayAfter_(new Date(), 0).toISOString();

    const ts = nowIso_();
    const pid = pedidoIdValido_(pedidoId);
    const linhaSaida = buildMovLineExtra_(
      [
        newId_(),
        ts,
        cab.id,
        cab.nome,
        item.id,
        item.nome,
        item.categoria,
        item.unidade,
        p.pinHash,
        userOrig.nome,
        userOrig.role,
        "devolucao",
        qty,
        "transferido",
        "",
        "",
        "",
        "",
      ],
      {
        pedidoId: pid ? pid + "-t0" : "",
        nota: "Passado para " + dest.nome,
      },
    );
    const linhaEntrada = buildMovLineExtra_(
      [
        newId_(),
        ts,
        cab.id,
        cab.nome,
        item.id,
        item.nome,
        item.categoria,
        item.unidade,
        dest.pinHash,
        dest.nome,
        dest.role,
        "levantamento",
        qty,
        "transferido",
        "",
        "",
        "",
        prazoIso,
      ],
      {
        pedidoId: pid ? pid + "-t1" : "",
        nota: "Recebido de " + userOrig.nome,
      },
    );
    movAppend_(linhaSaida);
    movAppend_(linhaEntrada);
    SpreadsheetApp.flush();
    notifyInfo = {
      destEmail: String(dest.email || "").trim(),
      destNome: dest.nome,
      origNome: userOrig.nome,
      prazo: prazoIso,
    };
    return { ok: true, prazo: prazoIso, destNome: dest.nome };
  });

  if (chave && res && res.ok) guardarCacheJson_(chave, res, 600);
  if (res && res.ok && notifyInfo && notifyInfo.destEmail) {
    try {
      const linha =
        notifyInfo.origNome +
        " passou-te " +
        fmtNum_(qty) +
        " " +
        unitLabelServer_(item.unidade) +
        ' de "' +
        item.nome +
        '" (' +
        cab.nome +
        ") — devolver até " +
        fmtDatePt_(notifyInfo.prazo) +
        ".";
      sendNotification_(
        "transferencia",
        notifyInfo.destEmail,
        "🤝 Material transferido para ti — Inventário CTE",
        "Olá, " +
          notifyInfo.destNome +
          ".\n\n" +
          linha +
          "\n\nJá aparece em \"O meu material\" na Área do Professor.\n\n— Mensagem automática do Inventário CTE",
        mailHtml_("Material transferido para ti", [
          "Olá, " + notifyInfo.destNome + ".",
          linha,
          'Já aparece em "O meu material" na Área do Professor.',
        ]),
      );
    } catch (e) {
      console.error("notificação transferência: " + (e && e.message ? e.message : e));
    }
  }
  return res;
}

function parseKitItens_(rawJson) {
  try {
    const arr = JSON.parse(String(rawJson || "[]"));
    if (!Array.isArray(arr)) return [];
    return arr
      .map((x) => ({
        itemId: String(x && x.itemId ? x.itemId : "").trim(),
        qty: Number(x && x.qty) || 0,
      }))
      .filter((x) => x.itemId && x.qty > 0);
  } catch (e) {
    return [];
  }
}

function profKitsDe_(pinHash) {
  return rowsToObjects_(sheet_(SHEETS.KIT))
    .filter((k) => k.pinHash === pinHash)
    .map((k) => ({
      id: k.id,
      nome: k.nome || "",
      turma: k.turma || "",
      itens: parseKitItens_(k.itensJson),
      atualizadoEm: k.atualizadoEm || k.criadoEm || "",
    }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
}

function api_profSaveKit(token, kit) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  kit = kit || {};
  const nome = safeText_(kit.nome, 80).trim();
  if (nome.length < 2) return { ok: false, error: "nome_curto" };
  const turma = safeText_(kit.turma, 40).trim();
  const rawItens = Array.isArray(kit.itens) ? kit.itens : [];
  if (!rawItens.length) return { ok: false, error: "kit_vazio" };
  if (rawItens.length > 30) return { ok: false, error: "kit_grande" };

  const merged = {};
  const ordem = [];
  for (let i = 0; i < rawItens.length; i++) {
    const r = rawItens[i] || {};
    const id = String(r.itemId || "").trim();
    const it = itemPorId_(id);
    if (!it) return { ok: false, error: "dados_invalidos" };
    let q = Number(r.qty);
    if (!isFinite(q) || q <= 0 || q > 1000000)
      return { ok: false, error: "quantidade_invalida" };
    if (it.categoria === "equipamento") q = Math.floor(q);
    else q = arredSaldo_(q);
    if (q <= 0) return { ok: false, error: "quantidade_invalida" };
    if (!merged[id]) {
      merged[id] = q;
      ordem.push(id);
    } else {
      merged[id] = it.categoria === "equipamento"
        ? merged[id] + q
        : arredSaldo_(merged[id] + q);
    }
  }
  const itensLimpos = ordem.map((id) => ({ itemId: id, qty: merged[id] }));
  const itensJson = JSON.stringify(itensLimpos);
  const now = nowIso_();
  const sh = sheet_(SHEETS.KIT);
  const reqId = String(kit.id || "").trim();
  if (reqId) {
    const row = rowsToObjects_(sh).find(
      (k) => k.id === reqId && k.pinHash === p.pinHash,
    );
    if (!row) return { ok: false, error: "nao_encontrado" };
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const rowArr = [
      row.id,
      p.pinHash,
      nome,
      turma,
      itensJson,
      row.criadoEm || now,
      now,
    ];
    sh.getRange(row._row, 1, 1, Math.min(7, headers.length)).setValues([
      rowArr.slice(0, Math.min(7, headers.length)),
    ]);
    SpreadsheetApp.flush();
    return { ok: true, id: row.id };
  }
  const newId = newId_();
  sh.appendRow([newId, p.pinHash, nome, turma, itensJson, now, now]);
  SpreadsheetApp.flush();
  return { ok: true, id: newId };
}

function api_profDeleteKit(token, kitId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.KIT);
  const row = rowsToObjects_(sh).find(
    (k) => k.id === String(kitId || "") && k.pinHash === p.pinHash,
  );
  if (!row) return { ok: false, error: "nao_encontrado" };
  sh.deleteRow(row._row);
  SpreadsheetApp.flush();
  return { ok: true };
}

function api_profRequisitarKit(token, kitId, prazoIso, dias, pedidoId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const kitRow = rowsToObjects_(sheet_(SHEETS.KIT)).find(
    (k) => k.id === String(kitId || "") && k.pinHash === p.pinHash,
  );
  if (!kitRow) return { ok: false, error: "nao_encontrado" };
  const itens = parseKitItens_(kitRow.itensJson);
  if (!itens.length) return { ok: false, error: "kit_vazio" };

  const nd = Math.floor(Number(dias) || 0);
  if (nd > MAX_PROF_DAYS) return { ok: false, error: "dias_invalidos" };

  const chave = chavePedido_(pedidoId);
  if (chave) {
    const anterior = lerCacheJson_(chave);
    if (anterior) return anterior;
  }

  let touched = [];
  const res = withStockLock_(function () {
    const now = new Date();
    const resolved = [];
    let temEquip = false;
    for (let i = 0; i < itens.length; i++) {
      const it = itemPorId_(itens[i].itemId);
      const cab = it ? cabPorId_(it.armarioId) : null;
      if (!it || !cab)
        return { ok: false, error: "dados_invalidos" };
      if (!cabAtiva_(cab))
        return { ok: false, error: "armario_indisponivel", itemNome: it.nome };
      if (it.categoria === "equipamento") temEquip = true;
      resolved.push({ item: it, cab: cab, qty: itens[i].qty });
    }
    let prazoDate = null;
    if (temEquip) {
      prazoDate =
        nd >= 1
          ? endOfSchoolDayAfter_(now, nd)
          : validLoanDeadline_(prazoIso, now);
      if (!prazoDate) return { ok: false, error: "prazo_invalido" };
    }
    // Pré-validação atómica de todo o kit antes de gravar qualquer linha
    for (let i = 0; i < resolved.length; i++) {
      const line = resolved[i];
      if (line.item.categoria === "consumivel") {
        const disp = arredSaldo_(saldoItem_(line.item));
        if (arredSaldo_(line.qty) > disp) {
          return {
            ok: false,
            error: "sem_stock",
            itemNome: line.item.nome,
            disponivel: disp,
          };
        }
      } else {
        const livres = availableOf_(line.item);
        if (line.qty > livres) {
          return {
            ok: false,
            error: "sem_stock",
            itemNome: line.item.nome,
            disponivel: livres,
          };
        }
        const dispRes = livres - reservedUnits_(line.item.id, p.pinHash, now, prazoDate);
        if (line.qty > dispRes) {
          return {
            ok: false,
            error: "reservado",
            itemNome: line.item.nome,
            disponivel: Math.max(0, dispRes),
          };
        }
      }
    }

    const pid = pedidoIdValido_(pedidoId);
    let feitos = 0;
    for (let i = 0; i < resolved.length; i++) {
      const line = resolved[i];
      const tipo = line.item.categoria === "consumivel" ? "consumo" : "levantamento";
      const r = registarMovimentoCore_(
        line.cab.id,
        line.item.id,
        p.pinHash,
        tipo,
        line.qty,
        "",
        null,
        null,
        {
          prazoDate: tipo === "levantamento" ? prazoDate : null,
          pedidoId: pid ? pid + "-k" + i : "",
        },
      );
      if (!r || !r.res || !r.res.ok) {
        return (r && r.res) || { ok: false, error: "erro_interno" };
      }
      if (r.depois && r.depois.item) touched.push(r.depois.item);
      feitos++;
    }
    return {
      ok: true,
      feitos: feitos,
      prazo: prazoDate ? prazoDate.toISOString() : "",
    };
  });

  if (chave && res && res.ok) guardarCacheJson_(chave, res, 600);
  if (touched.length) {
    touched.forEach((it) => {
      try {
        checkAndNotifyLowStock_(it);
      } catch (e) {}
    });
  }
  return res;
}

function api_profDevolverKit(token, kitId, pedidoId) {
  const p = checkProf_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const kitRow = rowsToObjects_(sheet_(SHEETS.KIT)).find(
    (k) => k.id === String(kitId || "") && k.pinHash === p.pinHash,
  );
  if (!kitRow) return { ok: false, error: "nao_encontrado" };
  const itens = parseKitItens_(kitRow.itensJson);
  if (!itens.length) return { ok: false, error: "kit_vazio" };

  const pid = pedidoIdValido_(pedidoId);
  return withStockLock_(function () {
    let feitos = 0;
    for (let i = 0; i < itens.length; i++) {
      const it = itemPorId_(itens[i].itemId);
      if (!it || it.categoria !== "equipamento") continue;
      const held = posseQtd_(it.id, p.pinHash);
      if (held <= 0) continue;
      const qDevolver = Math.min(Math.floor(itens[i].qty), Math.floor(held));
      if (qDevolver <= 0) continue;
      const r = registarMovimentoCore_(
        it.armarioId,
        it.id,
        p.pinHash,
        "devolucao",
        qDevolver,
        "ok",
        null,
        null,
        { pedidoId: pid ? pid + "-dk" + i : "" },
      );
      if (r && r.res && r.res.ok) feitos++;
    }
    if (!feitos) return { ok: false, error: "nada_por_devolver" };
    return { ok: true, feitos: feitos };
  });
}

/* ===================== MÓDULO DE COMPUTADORES — FASE 1 =====================
 *
 * FASE 1 = só estrutura e regras. Nesta fase NÃO se abrem sessões nem salas,
 * NÃO há QR de computador e NÃO existe separador no painel.
 *
 * O que já existe aqui:
 *   - as 4 folhas novas (Computadores, SessoesPC, AberturasSala, HorarioSalas);
 *   - as chaves de Configuração do módulo (sementes não destrutivas);
 *   - o horário real da sala (semeado a partir dos PDFs, só se a folha estiver vazia);
 *   - os perfis (roles) novos e o mapa de permissões — fonte única de verdade;
 *   - o motor que responde "esta sala está autorizada agora? até quando?" e
 *     "esta pessoa pode abrir a sala agora? até que horas?".
 *
 * Nada aqui escreve em folhas durante a utilização normal: são funções de leitura.
 */

// Sala do piloto (nome tal como está na folha Salas).
const PC_SALA_NOME = "Sala C.0.07";

// Nomes apresentados na interface, nos documentos exportados e nos emails.
const ROLE_LABELS = {
  aluno: "Aluno",
  professor: "Professor",
  coordenador_junior: "Coordenador Júnior",
  coordenador_cte: "Coordenação CTE",
  admin: "Administração",
};

// Perfis que podem ser atribuídos a um utilizador no painel.
// ('admin' não é um perfil de utilizador: a administração é uma password.)
function isRoleValido_(r) {
  return (
    r === "aluno" ||
    r === "professor" ||
    r === "coordenador_junior" ||
    r === "coordenador_cte"
  );
}
function roleLabelServer_(r) {
  return ROLE_LABELS[r] || ROLE_LABELS.aluno;
}

// Permissões do módulo de computadores, por perfil. Verificadas SEMPRE no servidor.
//  abrirSala        - pode abrir a sala em período sem aula e sem clube
//  abrirEmClube     - pode abrir a sala durante um bloco de clube/oficina
//  abrirForaHorario - pode abrir fora do dia letivo / durante uma aula (só coordenação)
//  fecharPropria    - pode fechar a abertura que ele próprio criou
//  fecharQualquer   - pode fechar aberturas de outras pessoas
//  verHistorico     - pode consultar o histórico de utilizações (painel)
//  iniciarSessaoAluno - pode iniciar a sessão de um computador em nome de um aluno (professor)
const PC_PERM = {
  aluno: {
    iniciarSessaoAluno: false,
    sessaoPC: true,
    abrirSala: false,
    abrirEmClube: false,
    abrirForaHorario: false,
    fecharPropria: false,
    fecharQualquer: false,
    verHistorico: false,
  },
  coordenador_junior: {
    iniciarSessaoAluno: false,
    sessaoPC: true,
    abrirSala: false,
    abrirEmClube: true,
    abrirForaHorario: false,
    fecharPropria: true,
    fecharQualquer: false,
    verHistorico: false,
  },
  professor: {
    iniciarSessaoAluno: true,
    sessaoPC: false,
    abrirSala: true,
    abrirEmClube: true,
    abrirForaHorario: false,
    fecharPropria: true,
    fecharQualquer: false,
    verHistorico: false,
  },
  coordenador_cte: {
    iniciarSessaoAluno: true,
    sessaoPC: false,
    abrirSala: true,
    abrirEmClube: true,
    abrirForaHorario: true,
    fecharPropria: true,
    fecharQualquer: true,
    verHistorico: true,
  },
  // No painel não há identidade (é a password): só fecha, nunca abre em nome de ninguém.
  admin: {
    iniciarSessaoAluno: false,
    sessaoPC: false,
    abrirSala: false,
    abrirEmClube: false,
    abrirForaHorario: false,
    fecharPropria: false,
    fecharQualquer: true,
    verHistorico: true,
  },
};
function pcPermissoes_(role) {
  return PC_PERM[role] || PC_PERM.aluno;
}

// Valores iniciais das chaves de Configuração do módulo.
const PC_CFG_DEFAULTS = {
  pcModuloAtivo: "sim",
  // Vazio = usar o URL da implementação. Preenche com o link publicado (/exec) para
  // garantir que os QR Codes funcionam em qualquer telemóvel.
  appUrlBase: "",
  pcMotivosAbertura:
    "PAP|Projeto escolar|Clube/Oficina|Utilização livre|Apoio/recuperação|Manutenção de equipamento|Visita/formação",
  pcFechoMaxProfessor: "17:00",
  // A coordenação do CTE pode fechar à hora que quiser: o "teto" é o fim do dia.
  pcFechoMaxCoordenacao: "23:59",
};

// ============================================================
// HORÁRIOS REAIS DAS SALAS DO CTE (transcritos dos PDFs)
// Cada bloco: [diaSemana (1=segunda..5=sexta), inicio, fim, tipo ('aula'|'clube'), etiqueta]
// ============================================================

// Sala C.0.01 — Redes e Infraestrutura
const PC_HORARIO_C001 = [
  // Segunda-feira
  [1, "10:15", "11:45", "aula", "SO · 11.º F"],
  [1, "12:00", "12:45", "aula", "AC · 12.º F"],
  [1, "14:30", "16:15", "aula", "Sist_eq_serv · 10.º E"],
  [1, "15:30", "17:00", "clube", "ORCA"],
  // Terça-feira
  [2, "14:30", "15:15", "clube", "ORCA"],
  [2, "15:30", "17:00", "aula", "RC · 12.º F"],
  // Quarta-feira
  [3, "08:30", "10:00", "aula", "Des_Web · 10.º E"],
  // Quinta-feira
  [4, "08:30", "10:00", "aula", "RC · 12.º F"],
  [4, "10:15", "11:45", "aula", "12_Mat_GPSI · 12.º F"],
  [4, "14:30", "15:15", "aula", "Sist_eq_serv · 10.º E"],
  [4, "15:30", "17:00", "aula", "Program · 10.º E"],
  // Sexta-feira
  [5, "08:30", "10:00", "aula", "RC · 11.º F"],
  [5, "10:15", "11:45", "aula", "RC · 12.º F"],
  [5, "12:00", "12:45", "aula", "SO · 11.º F"],
  [5, "14:30", "16:15", "aula", "P.S.I. · 12.º F"],
];

// Sala C.0.04 — Multimédia, Realidade Virtual e Demonstração
const PC_HORARIO_C004 = [
  // Terça-feira
  [2, "08:30", "10:00", "aula", "Of. Multim. · 12.º B"],
  [2, "12:00", "13:30", "aula", "APL_INF · 12.º C / 12.º D"],
  [2, "13:45", "15:15", "clube", "FabLab 3D"],
  // Quarta-feira
  [3, "10:15", "11:45", "clube", "FabLab 3D"],
  [3, "12:00", "13:30", "aula", "APL_INF · 12.º A / 12.º B"],
  // Quinta-feira
  [4, "10:15", "11:45", "aula", "PL2 · 8.º G"],
  [4, "12:00", "13:30", "clube", "FabLab 3D"],
  [4, "13:45", "15:15", "clube", "Maré"],
  // Sexta-feira
  [5, "08:30", "10:00", "aula", "APL_INF · 12.º C / 12.º D"],
  [5, "12:00", "13:30", "aula", "APL_INF · 12.º A / 12.º B"],
];

// Sala C.0.07 — Software, IA e Cibersegurança
const PC_HORARIO_C007 = [
  // Segunda-feira
  [1, "08:30", "10:00", "aula", "BASE DADOS · 10.º E"],
  [1, "12:00", "13:30", "aula", "Program · 10.º E"],
  [1, "14:30", "16:15", "aula", "P.S.I. · 11.º F"],
  // Terça-feira
  [2, "11:00", "12:45", "aula", "P.S.I. · 12.º F"],
  [2, "15:30", "17:00", "aula", "Program · 10.º E"],
  // Quarta-feira
  [3, "09:15", "11:00", "aula", "P.S.I. · 12.º F"],
  // Quinta-feira
  [4, "08:30", "10:00", "aula", "P.S.I. · 11.º F"],
  [4, "14:30", "16:15", "aula", "P.S.I. · 12.º F"],
  // Sexta-feira
  [5, "10:15", "11:45", "aula", "P.S.I. · 11.º F"],
  [5, "12:00", "13:30", "aula", "Of. Multim. · 12.º B"],
  [5, "14:30", "15:15", "aula", "BASE DADOS · 10.º E"],
  [5, "15:30", "17:00", "aula", "P.S.I. · 12.º F"],
];

// Sala D.0.26 — FabLab — oficina IoT
const PC_HORARIO_D026 = [
  // Segunda-feira
  [1, "13:45", "15:15", "aula", "Eletr e Eletr · 12.º G"],
  [1, "15:30", "17:00", "aula", "Aut e Comand · 12.º G"],
  // Terça-feira
  [2, "10:15", "11:45", "aula", "Tecn Aplic · 12.º G"],
  [2, "12:00", "13:30", "aula", "AC · 11.º F"],
  // Quarta-feira
  [3, "08:30", "10:00", "aula", "Aut e Comand · 12.º G"],
  [3, "14:30", "16:15", "aula", "Tecn Aplic · 12.º G"],
  // Quinta-feira
  [4, "10:15", "11:45", "aula", "Tecn Aplic · 12.º G"],
  [4, "14:30", "16:15", "aula", "Sist Digitais · 12.º G"],
  // Sexta-feira
  [5, "10:15", "11:00", "aula", "PAP · 12.º G"],
  [5, "11:00", "12:45", "aula", "Aut e Comand · 12.º G"],
  [5, "14:30", "16:15", "aula", "Eletr e Eletr · 12.º G"],
];

// Configuração das salas do CTE e associação aos horários
const PC_SALAS_CONFIG = [
  {
    nome: "Sala C.0.01",
    chaves: ["c.0.01", "c001", "sala c.0.01"],
    horario: PC_HORARIO_C001,
  },
  {
    nome: "Sala C.0.04",
    chaves: ["c.0.04", "c004", "sala c.0.04"],
    horario: PC_HORARIO_C004,
  },
  {
    nome: "Sala C.0.07",
    chaves: ["c.0.07", "c007", "sala c.0.07"],
    horario: PC_HORARIO_C007,
  },
  {
    nome: "Sala D.0.26",
    chaves: ["d.0.26", "d026", "sala d.0.26"],
    horario: PC_HORARIO_D026,
  },
];

/* ---- sementes (correm dentro de ensureSheets_, por isso usam as folhas já abertas) ---- */

function pcSeedConfig_(shCfg) {
  if (!shCfg) return;
  const headers = shCfg
    .getRange(1, 1, 1, Math.max(shCfg.getLastColumn(), 1))
    .getValues()[0];
  if (headers.indexOf("chave") === -1) return;
  const existentes = {};
  const linhaDaChave = {};
  const last = shCfg.getLastRow();
  if (last > 1)
    shCfg
      .getRange(2, 1, last - 1, Math.max(shCfg.getLastColumn(), 2))
      .getValues()
      .forEach((r, i) => {
        if (r[0]) {
          existentes[String(r[0])] = true;
          linhaDaChave[String(r[0])] = { linha: i + 2, valor: r[1] };
        }
      });

  // Migração pontual: o limite da coordenação deixou de ser 22:00 (passou a 23:59).
  const lc = linhaDaChave.pcFechoMaxCoordenacao;
  if (lc && pcHHMMToMin_(lc.valor) === 22 * 60)
    shCfg.getRange(lc.linha, 2).setValue("23:59");

  Object.keys(PC_CFG_DEFAULTS).forEach((k) => {
    if (existentes[k]) return;
    // Escrever como TEXTO: senão o Sheets converte "17:00" numa hora (e o valor deixa de ser legível/editável como texto).
    shCfg.appendRow([k, ""]);
    const cell = shCfg.getRange(shCfg.getLastRow(), 2);
    cell.setNumberFormat("@");
    cell.setValue(PC_CFG_DEFAULTS[k]);
  });
}

// Garante a existência das 4 salas principais do CTE na folha Salas (idempotente).
function pcSeedSalas_(ss) {
  if (!ss) return;
  const shSal = ss.getSheetByName(SHEETS.SAL);
  if (!shSal) return;
  const existentes = rowsToObjects_(shSal);
  PC_SALAS_CONFIG.forEach((cfg) => {
    const jaExiste = existentes.some((s) => {
      const n = normName_(s.nome);
      return cfg.chaves.some((k) => n === normName_(k));
    });
    if (!jaExiste) {
      shSal.appendRow([Utilities.getUuid(), cfg.nome, nowIso_()]);
    }
  });
}

// Lê/escreve uma chave da Config diretamente na folha (dentro de ensureSheets_ não se pode usar getCfg_/setCfg_,
// porque chamariam sheet_() e voltariam a correr ensureSheets_).
function cfgFolhaLer_(shCfg, chave) {
  const last = shCfg.getLastRow();
  if (last < 2) return "";
  const v = shCfg.getRange(2, 1, last - 1, 2).getValues();
  for (let i = 0; i < v.length; i++)
    if (String(v[i][0]) === chave) return v[i][1];
  return "";
}
function cfgFolhaGravar_(shCfg, chave, valor) {
  shCfg.appendRow([chave, ""]);
  const cell = shCfg.getRange(shCfg.getLastRow(), 2);
  cell.setNumberFormat("@");
  cell.setValue(valor);
}

// Semeia os horários de ARRANQUE das salas do CTE UMA ÚNICA VEZ (chave Config pcHorarioSemeado).
// Depois disso a folha HorarioSalas é a única fonte: apagar blocos nunca os faz reaparecer.
// Numa instalação que já tinha horários, só se acrescentam os de salas que não tenham nenhum bloco (uma vez).
// Nunca altera blocos existentes.
function pcSeedHorario_(ss, shHorario) {
  if (!shHorario || !ss) return;
  const shCfg = ss.getSheetByName(SHEETS.CFG);
  if (shCfg && String(cfgFolhaLer_(shCfg, "pcHorarioSemeado")) === "sim")
    return;
  const shSal = ss.getSheetByName(SHEETS.SAL);
  if (!shSal) return;
  const salas = rowsToObjects_(shSal);
  const existentes = rowsToObjects_(shHorario);
  const headers = shHorario
    .getRange(1, 1, 1, Math.max(shHorario.getLastColumn(), 1))
    .getValues()[0];
  const ci = {
    salaId: headers.indexOf("salaId"),
    dia: headers.indexOf("diaSemana"),
    inicio: headers.indexOf("inicio"),
    fim: headers.indexOf("fim"),
    tipo: headers.indexOf("tipo"),
    etiqueta: headers.indexOf("etiqueta"),
    id: headers.indexOf("id"),
  };
  PC_SALAS_CONFIG.forEach((cfg) => {
    const sala = salas.find((x) => {
      const n = normName_(x.nome);
      return cfg.chaves.some((k) => n === normName_(k));
    });
    if (!sala) return;
    if (existentes.some((r) => String(r.salaId) === String(sala.id))) return;
    const rows = cfg.horario.map((b) => {
      const linha = headers.map(() => "");
      linha[ci.salaId] = sala.id;
      linha[ci.dia] = b[0];
      linha[ci.inicio] = b[1];
      linha[ci.fim] = b[2];
      linha[ci.tipo] = b[3];
      linha[ci.etiqueta] = b[4];
      if (ci.id >= 0) linha[ci.id] = Utilities.getUuid();
      return linha;
    });
    if (!rows.length) return;
    const start = Math.max(shHorario.getLastRow() + 1, 2);
    shHorario
      .getRange(start, ci.inicio + 1, rows.length, 1)
      .setNumberFormat("@");
    shHorario.getRange(start, ci.fim + 1, rows.length, 1).setNumberFormat("@");
    shHorario.getRange(start, 1, rows.length, headers.length).setValues(rows);
  });
  if (shCfg) cfgFolhaGravar_(shCfg, "pcHorarioSemeado", "sim");
}

/* ---- Desempenho: contexto em cache e leitura da cauda das folhas ----
 * O que quase nunca muda (postos, salas, horário, definições do módulo) vive numa única entrada
 * da CacheService (pcctx_v1), reconstruída pelo gatilho de 10 em 10 min e invalidada em cada
 * alteração feita pela aplicação. O que muda a cada pedido (sessões, aberturas) NUNCA vai para a cache:
 * é lido da folha, só nas últimas linhas, que é onde estão as ativas.
 * Edições manuais à folha (ex.: HorarioSalas) podem demorar até ~10 min a ser vistas;
 * para aplicar já, executar limparCachePc() no editor. */
const PC_CTX_KEY = "pcctx_v1";
const PC_CTX_SEC = 900;
const PC_TAIL_SESSOES = 800; // sessões ativas são sempre recentes (duram no máximo até ao fim do dia)
const PC_TAIL_ABERTURAS = 300;
let _pcCtxMemo_ = null;

function limparCachePc() {
  pcCtxInvalidar_();
  _cfgMemo_ = null;
  return "Cache do módulo de computadores limpa.";
}

function pcCfgNorm_(v) {
  if (Object.prototype.toString.call(v) === "[object Date]")
    return Utilities.formatDate(v, tz_(), "H:mm");
  return v === null || v === undefined ? "" : v;
}
function pcCtxInvalidar_() {
  _pcCtxMemo_ = null;
  try {
    cache_().remove(PC_CTX_KEY);
  } catch (e) {
    /* cache opcional */
  }
}
function pcCtxConstruir_() {
  const pcs = {};
  rowsToObjects_(sheet_(SHEETS.PC)).forEach((c) => {
    const k = String(c.id == null ? "" : c.id);
    if (!k || Object.prototype.hasOwnProperty.call(pcs, k)) return;
    pcs[k] = {
      id: c.id,
      nome: c.nome,
      salaId: c.salaId || "",
      sala: c.sala || "",
      estado: c.estado || "ativo",
    };
  });
  const salas = rowsToObjects_(sheet_(SHEETS.SAL)).map((s) => ({
    id: s.id,
    nome: s.nome,
  }));
  const hor = {};
  rowsToObjects_(sheet_(SHEETS.HORARIO)).forEach((r) => {
    const b = {
      dia: Number(r.diaSemana),
      inicioMin: pcHHMMToMin_(r.inicio),
      fimMin: pcHHMMToMin_(r.fim),
      tipo: r.tipo === "clube" ? "clube" : "aula",
      etiqueta: r.etiqueta || "",
    };
    if (
      !(
        b.dia >= 1 &&
        b.dia <= 7 &&
        b.inicioMin !== null &&
        b.fimMin !== null &&
        b.fimMin > b.inicioMin
      )
    )
      return;
    const k = "s_" + String(r.salaId);
    (hor[k] = hor[k] || []).push(b);
  });
  Object.keys(hor).forEach((k) =>
    hor[k].sort((a, b) => a.inicioMin - b.inicioMin),
  );
  const cfg = {
    ativo: String(getCfg_("pcModuloAtivo") || "sim") !== "nao",
    fechoProf: pcCfgNorm_(getCfg_("pcFechoMaxProfessor")),
    fechoCoord: pcCfgNorm_(getCfg_("pcFechoMaxCoordenacao")),
    motivos: String(getCfg_("pcMotivosAbertura") || ""),
  };
  // Dias sem aulas (só de ontem em diante: o passado não interessa ao motor e mantém a cache pequena).
  const ontem = localParts_(new Date(Date.now() - 86400000)).day;
  const cal = [];
  rowsToObjects_(sheet_(SHEETS.CAL)).forEach((r) => {
    const c = calNorm_(r);
    if (c.tipo !== "sem_aulas" || !calDataValida_(c.data) || c.data < ontem)
      return;
    cal.push({
      data: c.data,
      salaId: c.salaId,
      motivo: c.motivo,
      tipo: c.tipo,
    });
  });
  return { pcs: pcs, salas: salas, hor: hor, cfg: cfg, cal: cal };
}
function pcCtx_() {
  if (_pcCtxMemo_) return _pcCtxMemo_;
  let ctx = null;
  try {
    const raw = cache_().get(PC_CTX_KEY);
    if (raw) ctx = JSON.parse(raw);
  } catch (e) {
    ctx = null;
  }
  if (!ctx || !ctx.pcs || !ctx.salas || !ctx.hor || !ctx.cfg || !ctx.cal) {
    ctx = pcCtxConstruir_();
    try {
      const s = JSON.stringify(ctx);
      if (s.length < 90000) cache_().put(PC_CTX_KEY, s, PC_CTX_SEC);
    } catch (e) {
      /* cache opcional */
    }
  }
  _pcCtxMemo_ = ctx;
  return ctx;
}
function pcCtxPc_(ctx, id) {
  const k = String(id == null ? "" : id);
  return Object.prototype.hasOwnProperty.call(ctx.pcs, k) ? ctx.pcs[k] : null;
}

// Últimas linhas de uma folha (as mais recentes). O resultado traz .headers para as escritas.
function rowsTail_(sh, maxRows) {
  const lastRow = sh.getLastRow();
  const out = [];
  if (lastRow < 2) {
    out.headers = [];
    return out;
  }
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const start = Math.max(2, lastRow - maxRows + 1);
  let headers, values, first;
  if (start === 2) {
    // folha pequena: cabeçalho e dados numa só chamada
    const all = sh.getRange(1, 1, lastRow, lastCol).getValues();
    headers = all[0];
    values = all.slice(1);
    first = 2;
  } else {
    headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    values = sh.getRange(start, 1, lastRow - start + 1, lastCol).getValues();
    first = start;
  }
  for (let i = 0; i < values.length; i++) {
    if (values[i].join("") === "") continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = values[i][j];
    obj._row = first + i;
    out.push(obj);
  }
  out.headers = headers;
  return out;
}
// Linhas a partir de uma data (a folha é cronológica): lê só a coluna da data e depois o bloco necessário.
function rowsSince_(sh, colName, loMs) {
  const lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const c = headers.indexOf(colName);
  if (c < 0) return rowsToObjects_(sh);
  // Lê só a coluna da data, de trás para a frente e em blocos: o histórico antigo nunca é lido.
  const CH = 400;
  let start = 2,
    older = 0,
    feito = false;
  for (let fim = lastRow; fim >= 2 && !feito; fim -= CH) {
    const de = Math.max(2, fim - CH + 1);
    const col = sh.getRange(de, c + 1, fim - de + 1, 1).getValues();
    for (let i = col.length - 1; i >= 0; i--) {
      const t = new Date(col[i][0]).getTime();
      if (isNaN(t)) continue;
      if (t < loMs) {
        older++;
        if (older >= 25) {
          start = de + i;
          feito = true;
          break;
        }
      } else older = 0;
    }
  }
  if (start > lastRow) return [];
  const values = sh
    .getRange(start, 1, lastRow - start + 1, lastCol)
    .getValues();
  const out = [];
  for (let i = 0; i < values.length; i++) {
    if (values[i].join("") === "") continue;
    const obj = {};
    for (let j = 0; j < headers.length; j++) obj[headers[j]] = values[i][j];
    obj._row = start + i;
    out.push(obj);
  }
  return out;
}
function pcTemAberturaExpirada_(lista, agora) {
  const t0 = agora.getTime();
  return lista.some((a) => {
    if (String(a.estado) !== "aberta") return false;
    const t = new Date(a.fimPrevisto).getTime();
    return !isNaN(t) && t <= t0;
  });
}

/* ---- tempo ---- */

// Aceita as três formas com que uma hora pode chegar do Sheets:
//   - texto "08:30" / "08h30" / "08:30:00";
//   - objeto Date (o Sheets converte "08:30" numa hora);
//   - número (fração do dia, 0,354 = 08:30; ou horas, 8 = 08:00).
function pcHHMMToMin_(v) {
  if (v === "" || v === null || v === undefined) return null;
  let s = "";
  if (Object.prototype.toString.call(v) === "[object Date]") {
    // Ler com o fuso do projeto é o que devolve a hora que estava escrita na célula.
    s = Utilities.formatDate(v, Session.getScriptTimeZone(), "H:mm");
  } else if (typeof v === "number") {
    if (isNaN(v) || v < 0) return null;
    const min = v < 1 ? Math.round(v * 1440) : Math.round(v * 60);
    return ((min % 1440) + 1440) % 1440;
  } else {
    s = String(v).trim();
  }
  const m = /^(\d{1,2})[:h](\d{2})(?::\d{2})?$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]),
    mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}
function pcMinToHHMM_(min) {
  return hhmm_(Math.round(min));
}
function pcCfgAtivo_() {
  return pcCtx_().cfg.ativo;
}

/* ---- horário da sala ---- */

// Blocos do horário de uma sala, já validados e ordenados.
function pcHorarioSala_(salaId) {
  const h = pcCtx_().hor["s_" + String(salaId)];
  return h || [];
}

// Dia sem aulas (feriado, pausa, visita de estudo) que abranja esta sala nesse dia ("yyyy-mm-dd"), ou null.
function pcSemAulas_(salaId, dia) {
  const cal = pcCtx_().cal || [];
  for (let i = 0; i < cal.length; i++) {
    const c = cal[i];
    if (
      c.tipo === "sem_aulas" &&
      c.data === dia &&
      (!c.salaId || String(c.salaId) === String(salaId))
    )
      return c;
  }
  return null;
}
// Blocos do dia da semana de p; num dia sem aulas não há nenhum.
function pcBlocosDoDia_(salaId, p) {
  if (pcSemAulas_(salaId, p.day)) return [];
  return pcHorarioSala_(salaId).filter((b) => b.dia === p.dow);
}

// Bloco(s) que cobrem o momento indicado. Pode haver mais do que um (aula + clube
// sobrepostos, como o ORCA na C.0.01): nesse caso o fim é o mais tardio.
function pc_periodoAutorizado_(salaId, momento, pOpt) {
  const p = pOpt || localParts_(momento || new Date());
  const semAulas = pcSemAulas_(salaId, p.day);
  if (semAulas) return { ok: false, motivo: "sem_periodo", semAulas: semAulas };
  const doDia = pcBlocosDoDia_(salaId, p);
  const emCurso = doDia.filter((b) => p.min >= b.inicioMin && p.min < b.fimMin);
  if (!emCurso.length) return { ok: false, motivo: "sem_periodo" };
  const temAula = emCurso.some((b) => b.tipo === "aula");
  return {
    ok: true,
    // Se houver aula, é a aula que "abre" a sala (regra 4.2).
    origem: temAula ? "aula" : "clube",
    fimMin: Math.max.apply(
      null,
      emCurso.map((b) => b.fimMin),
    ),
    blocos: emCurso,
  };
}

// Próximo bloco do dia (aula ou clube), depois do momento indicado.
function pcProximoBloco_(salaId, p) {
  const proximos = pcBlocosDoDia_(salaId, p).filter((b) => b.inicioMin > p.min);
  return proximos.length ? proximos[0] : null;
}
// Próxima AULA do dia, depois do momento indicado.
function pcProximaAula_(salaId, p) {
  const proximas = pcBlocosDoDia_(salaId, p).filter(
    (b) => b.tipo === "aula" && b.inicioMin > p.min,
  );
  return proximas.length ? proximas[0] : null;
}

/* ---- limites por perfil ---- */

// Devolve o limite de fecho do perfil. "fonte" diz se veio da Config ou do valor por omissão
// (útil para detetar uma chave mal escrita em vez de a ignorar em silêncio).
function pc_horasLimite_(role) {
  const cfgDia = pcHHMMToMin_(pcCtx_().cfg.fechoProf);
  const cfgCoord = pcHHMMToMin_(pcCtx_().cfg.fechoCoord);
  const diaLetivo = cfgDia === null ? SCHOOL.end : cfgDia;
  const coordenacao = cfgCoord === null ? 22 * 60 : cfgCoord;
  return role === "coordenador_cte" || role === "admin"
    ? {
        maxMin: coordenacao,
        tipo: "coordenacao",
        fonte: cfgCoord === null ? "omissao" : "config",
      }
    : {
        maxMin: diaLetivo,
        tipo: "dia_letivo",
        fonte: cfgDia === null ? "omissao" : "config",
      };
}

/* ---- regra de abertura ---- */

/**
 * Pode esta pessoa abrir esta sala neste momento? Até que horas pode ficar aberta?
 * Devolve { ok, motivo } quando não pode, ou { ok, origem, fimMaximoMin, proximoBloco }.
 * REGRA: durante uma aula a sala já está autorizada (ninguém precisa de abrir);
 *        só a coordenação do CTE se pode sobrepor a tudo.
 */
function pc_podeAbrirSala_(utilizador, salaId, momento) {
  const now = momento || new Date();
  if (!pcCfgAtivo_()) return { ok: false, motivo: "modulo_inativo" };

  const role = utilizador && utilizador.role;
  const perm = pcPermissoes_(role);
  if (!perm.abrirSala && !perm.abrirEmClube)
    return { ok: false, motivo: "sem_permissao" };

  const p = localParts_(now);
  const periodo = pc_periodoAutorizado_(salaId, now);
  const proximo = pcProximoBloco_(salaId, p);
  const limite = pc_horasLimite_(role);
  const diaLetivo = p.dow >= 1 && p.dow <= 5;

  // Quem não manda em tudo só abre dentro do dia letivo e antes do limite do perfil.
  if (!perm.abrirForaHorario) {
    if (!diaLetivo) return { ok: false, motivo: "fim_de_semana" };
    if (p.min < SCHOOL.start || p.min >= limite.maxMin)
      return { ok: false, motivo: "fora_do_horario" };
  }

  // Com aula a decorrer a sala já está aberta por si mesma.
  if (
    periodo.ok &&
    periodo.blocos.some((b) => b.tipo === "aula") &&
    !perm.abrirForaHorario
  ) {
    return { ok: false, motivo: "aula_em_curso" };
  }

  // Coordenador júnior: só dentro de um bloco de clube/oficina.
  if (perm.abrirEmClube && !perm.abrirSala) {
    const emClube =
      periodo.ok && periodo.blocos.some((b) => b.tipo === "clube");
    if (!emClube) return { ok: false, motivo: "fora_do_clube" };
  }

  // Até quando pode ficar aberta. Quem manda em tudo (coordenação CTE) não é limitado.
  // Professor: nunca para lá do próximo bloco (aula ou clube), porque a sala passa a estar em uso.
  // Coordenador júnior: pode prolongar depois do fim do clube, desde que não haja aula a seguir;
  // se houver, só até ao início da próxima aula (isto é, até ao fim do intervalo).
  let fimMax = limite.maxMin;
  if (perm.abrirEmClube && !perm.abrirSala) {
    const proximaAula = pcProximaAula_(salaId, p);
    if (proximaAula) fimMax = Math.min(fimMax, proximaAula.inicioMin);
  } else if (!perm.abrirForaHorario && proximo) {
    fimMax = Math.min(fimMax, proximo.inicioMin);
  }

  if (fimMax <= p.min) return { ok: false, motivo: "sem_janela" };

  return {
    ok: true,
    origem: periodo.ok ? periodo.origem : "livre",
    inicioMin: p.min,
    fimMaximoMin: fimMax,
    fimMaximo: pcMinToHHMM_(fimMax),
    proximoBloco: proximo
      ? {
          inicio: pcMinToHHMM_(proximo.inicioMin),
          tipo: proximo.tipo,
          etiqueta: proximo.etiqueta,
        }
      : null,
  };
}

/* ---- postos de trabalho (Fase 3) ---- */

const PC_ESTADOS = ["ativo", "inativo", "manutencao"];

// Nomes de uma série: prefixo + número com N dígitos. Função pura (fácil de testar).
function pcGerarNomes_(prefixo, de, ate, largura) {
  const pre = String(prefixo == null ? "" : prefixo);
  const a = Math.floor(Number(de)),
    b = Math.floor(Number(ate));
  let w = Math.floor(Number(largura));
  if (!w || w < 1 || w > 4) w = 2;
  if (!a || !b || a < 1 || b < a || b - a + 1 > 200) return [];
  const out = [];
  for (let i = a; i <= b; i++) out.push(pre + String(i).padStart(w, "0"));
  return out;
}

function api_adminCreateComputadores(
  token,
  salaRef,
  prefixo,
  de,
  ate,
  largura,
) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sala = findSala_(rowsToObjects_(sheet_(SHEETS.SAL)), salaRef);
  if (!sala) return { ok: false, error: "sala_invalida" };
  const pre = safeText_(prefixo || "PC-", 20);
  if (!String(pre).trim()) return { ok: false, error: "campos_em_falta" };
  const nomes = pcGerarNomes_(pre, de, ate, largura);
  if (!nomes.length) return { ok: false, error: "intervalo_invalido" };

  const sh = sheet_(SHEETS.PC);
  const existentes = {};
  rowsToObjects_(sh).forEach((c) => {
    existentes[normName_(c.nome)] = true;
  });

  const novos = [],
    ignorados = [];
  nomes.forEach((nome) => {
    if (existentes[normName_(nome)]) {
      ignorados.push(nome);
      return;
    }
    existentes[normName_(nome)] = true;
    novos.push([newId_(), nome, sala.id, sala.nome, "ativo", nowIso_(), ""]);
  });
  if (novos.length) {
    sh.getRange(sh.getLastRow() + 1, 1, novos.length, 7).setValues(novos);
    SpreadsheetApp.flush();
    pcCtxInvalidar_();
  }
  return {
    ok: true,
    criados: novos.length,
    ignorados: ignorados,
    sala: sala.nome,
  };
}

function api_adminSetComputadorEstado(token, id, estado) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (PC_ESTADOS.indexOf(estado) === -1)
    return { ok: false, error: "estado_invalido" };
  const sh = sheet_(SHEETS.PC);
  const c = rowsToObjects_(sh).find((x) => x.id === id);
  if (!c) return { ok: false, error: "nao_encontrado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const set = (col, v) => {
    const k = headers.indexOf(col) + 1;
    if (k > 0) sh.getRange(c._row, k).setValue(v);
  };
  set("estado", estado);
  set("atualizadoEm", nowIso_());
  SpreadsheetApp.flush();
  pcCtxInvalidar_();
  return { ok: true };
}

function api_adminSetComputadoresEstado(token, ids, estado) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (PC_ESTADOS.indexOf(estado) === -1)
    return { ok: false, error: "estado_invalido" };
  if (!Array.isArray(ids) || !ids.length || ids.length > 500)
    return { ok: false, error: "dados_invalidos" };
  const idSet = {};
  ids.forEach((id) => {
    const k = String(id || "").trim();
    if (k) idSet[k] = true;
  });
  const sh = sheet_(SHEETS.PC);
  const rows = rowsToObjects_(sh).filter((x) => idSet[String(x.id)]);
  if (!rows.length) return { ok: false, error: "nao_encontrado" };
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const colEst = headers.indexOf("estado") + 1;
  const colAt = headers.indexOf("atualizadoEm") + 1;
  const agora = nowIso_();
  rows.forEach((c) => {
    if (colEst > 0) sh.getRange(c._row, colEst).setValue(estado);
    if (colAt > 0) sh.getRange(c._row, colAt).setValue(agora);
  });
  SpreadsheetApp.flush();
  pcCtxInvalidar_();
  return { ok: true, atualizados: rows.length };
}

function api_adminDeleteComputador(token, id) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const sh = sheet_(SHEETS.PC);
  const c = rowsToObjects_(sh).find((x) => x.id === id);
  if (!c) return { ok: true }; // já não existe (pedido repetido)
  // Nunca apagar um posto com sessão aberta: o histórico ficaria sem sentido.
  const emUso = rowsToObjects_(sheet_(SHEETS.SESSAO)).some(
    (s) => s.computadorId === id && s.estado === "ativa",
  );
  if (emUso) return { ok: false, error: "em_utilizacao" };
  sh.deleteRow(c._row);
  SpreadsheetApp.flush();
  pcCtxInvalidar_();
  return { ok: true };
}

/* ---- sessões de utilização (Fase 4) ---- */

// Nome curto para o ecrã ("Ana Silva" -> "Ana S."): chega para o aviso de ocupação.
function pcNomeCurto_(nome) {
  const p = String(nome || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!p.length) return "";
  return p.length > 1 ? p[0] + " " + p[p.length - 1].charAt(0) + "." : p[0];
}

// Abertura extraordinária ativa para esta sala (a Fase 6 é que as cria).
// Ignora as que já passaram do fim previsto (o sweep fecha-as, mas pode haver um atraso).
function pcAberturaAtiva_(salaId, agora, listaOpt) {
  const t0 = (agora || new Date()).getTime();
  const lista =
    listaOpt || rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  const a = lista.filter((r) => {
    if (String(r.salaId) !== String(salaId) || String(r.estado) !== "aberta")
      return false;
    const t = new Date(r.fimPrevisto).getTime();
    return isNaN(t) || t > t0;
  });
  return a.length ? a[0] : null;
}

// Fecha o que já expirou (aberturas primeiro, depois sessões). Usado nas consultas públicas:
// se o bloqueio estiver ocupado, salta (os filtros acima garantem a resposta certa na mesma).
function pcSweepTudo_(agora) {
  const now = agora || new Date();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return;
  try {
    pcSweepAberturas_(now);
    pcSweepSessoes_(now);
  } catch (e) {
    console.error("sweep: " + (e && e.message ? e.message : e));
  } finally {
    lock.releaseLock();
  }
}

/**
 * Janela em que é permitido ter uma sessão aberta:
 *   - bloco de aula/clube em curso (horário), e/ou
 *   - abertura extraordinária ativa.
 * O fim é o MAIS RESTRITIVO dos dois (regra aprovada).
 */
function pc_janelaSessao_(salaId, agora, aberturasOpt) {
  const now = agora || new Date();
  const p = localParts_(now);
  const periodo = pc_periodoAutorizado_(salaId, now, p);
  const abertura = pcAberturaAtiva_(salaId, now, aberturasOpt);
  if (!periodo.ok && !abertura) return { ok: false, motivo: "sem_periodo" };

  const fins = [];
  if (periodo.ok)
    fins.push({
      iso: dateAt_(p.day, periodo.fimMin, p.off).toISOString(),
      de: "horario",
    });
  if (abertura && abertura.fimPrevisto) {
    // ISO normalizado: com String(Date) a comparação lexicográfica com o fim do horário falhava
    const tAb = new Date(abertura.fimPrevisto).getTime();
    if (!isNaN(tAb))
      fins.push({ iso: new Date(tAb).toISOString(), de: "abertura" });
  }
  if (!fins.length) return { ok: false, motivo: "sem_periodo" };

  fins.sort((a, b) => String(a.iso).localeCompare(String(b.iso)));
  const escolhido = fins[0];
  if (new Date(escolhido.iso).getTime() <= now.getTime())
    return { ok: false, motivo: "sem_janela" };

  return {
    ok: true,
    fimPrevisto: escolhido.iso,
    origem: periodo.ok ? periodo.origem : "abertura",
    aberturaId: abertura ? abertura.id : "",
  };
}

// Sessão ativa deste computador, ignorando as que já passaram do fim previsto.
function pcSessaoAtiva_(computadorId, agora, listaOpt) {
  const now = agora || new Date();
  const lista = listaOpt || rowsTail_(sheet_(SHEETS.SESSAO), PC_TAIL_SESSOES);
  const s = lista.find(
    (x) =>
      String(x.computadorId) === String(computadorId) &&
      String(x.estado) === "ativa",
  );
  if (!s) return null;
  const fim = new Date(s.fimPrevisto).getTime();
  if (!isNaN(fim) && fim <= now.getTime()) return null; // expirada: o sweep fecha-a
  return s;
}

function pcSessoesDoAluno_(pinHash) {
  return rowsToObjects_(sheet_(SHEETS.SESSAO)).filter(
    (x) => x.estado === "ativa" && x.alunoPinHash === pinHash,
  );
}

// Fecha uma linha de sessão (atualiza colunas; nunca apaga o registo).
function pcFecharSessao_(sh, sessao, motivo, quandoIso, headersOpt) {
  const headers =
    headersOpt && headersOpt.length
      ? headersOpt
      : sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  const cF = headers.indexOf("fim") + 1,
    cE = headers.indexOf("estado") + 1,
    cM = headers.indexOf("motivoFim") + 1;
  if (cF > 0 && cE === cF + 1 && cM === cE + 1) {
    sh.getRange(sessao._row, cF, 1, 3).setValues([
      [quandoIso, "fechada", motivo],
    ]); // 1 escrita em vez de 3
  } else {
    if (cF > 0) sh.getRange(sessao._row, cF).setValue(quandoIso);
    if (cE > 0) sh.getRange(sessao._row, cE).setValue("fechada");
    if (cM > 0) sh.getRange(sessao._row, cM).setValue(motivo);
  }
  sessao.estado = "fechada";
  sessao.fim = quandoIso;
  sessao.motivoFim = motivo;
}

/**
 * Fecha todas as sessões cujo fim previsto já passou.
 * O fim registado é o fim PREVISTO (não a hora a que o sweep correu),
 * para o histórico ficar correto mesmo que o gatilho atrase.
 */
function pcSweepSessoes_(agora, completo) {
  const now = agora || new Date();
  const sh = sheet_(SHEETS.SESSAO);
  const lista = completo ? rowsToObjects_(sh) : rowsTail_(sh, PC_TAIL_SESSOES);
  const n = pcSweepSessoesLista_(sh, lista, now);
  if (n) SpreadsheetApp.flush();
  return n;
}
// Fecha, sobre uma lista já lida, as sessões cujo fim previsto passou (sem reler a folha).
function pcSweepSessoesLista_(sh, lista, now) {
  let n = 0,
    headers = lista.headers;
  lista.forEach((s) => {
    if (String(s.estado) !== "ativa") return;
    const t = new Date(s.fimPrevisto).getTime();
    if (!isNaN(t) && t <= now.getTime()) {
      if (!headers || !headers.length)
        headers = sh
          .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
          .getValues()[0];
      pcFecharSessao_(sh, s, "horario", new Date(t).toISOString(), headers);
      n++;
    }
  });
  return n;
}

/* ---- API da sessão ---- */

// O que o ecrã do aluno mostra antes de se identificar.
function api_pcInfo(pcId) {
  const ctx = pcCtx_();
  if (!ctx.cfg.ativo) return { ok: false, error: "modulo_inativo" };
  const comp = pcCtxPc_(ctx, pcId);
  if (!comp) return { ok: false, error: "computador_nao_encontrado" };

  const now = new Date();
  const p = localParts_(now);
  // Só se varre (lock + escritas) quando há mesmo uma abertura vencida; a leitura é sempre filtrada por hora.
  let aberturas = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  if (pcTemAberturaExpirada_(aberturas, now)) {
    pcSweepTudo_(now);
    aberturas = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  }
  const periodo = pc_periodoAutorizado_(comp.salaId, now, p);
  const abertura = pcAberturaAtiva_(comp.salaId, now, aberturas);
  const ativa = pcSessaoAtiva_(comp.id, now);

  let fimMin = null;
  if (periodo.ok) fimMin = periodo.fimMin;

  return {
    ok: true,
    computador: {
      id: comp.id,
      nome: comp.nome,
      sala: comp.sala || "",
      salaId: comp.salaId || "",
      estado: comp.estado || "ativo",
    },
    agora: now.toISOString(),
    agoraLocal: hhmm_(p.min),
    diaSemana: p.dow,
    periodo: periodo.ok
      ? {
          origem: periodo.origem,
          fim: hhmm_(periodo.fimMin),
          etiquetas: periodo.blocos.map((b) => b.etiqueta),
        }
      : null,
    aberta: !!abertura,
    fimPrevisto: periodo.ok
      ? dateAt_(p.day, periodo.fimMin, p.off).toISOString()
      : abertura
        ? abertura.fimPrevisto
        : "",
    ocupadoPor: ativa ? pcNomeCurto_(ativa.alunoNome) : "",
    semAulas: periodo.semAulas
      ? { motivo: periodo.semAulas.motivo || "" }
      : null,
  };
}

// Verifica módulo ativo, computador existente e em serviço (comum às duas vias de entrada).
function pcCompDisponivel_(pcId) {
  const ctx = pcCtx_();
  if (!ctx.cfg.ativo) return { error: "modulo_inativo" };
  const comp = pcCtxPc_(ctx, pcId);
  if (!comp) return { error: "computador_nao_encontrado" };
  if (String(comp.estado || "ativo") !== "ativo")
    return { error: "computador_indisponivel" };
  return { comp: comp };
}

// O próprio aluno introduz o PIN no posto.
function api_pcAbrirSessao(pcId, pin, deviceId) {
  const c = pcCompDisponivel_(pcId);
  if (c.error) return { ok: false, error: c.error };

  const v = api_validatePin(pin, "pc:" + pcId, deviceId);
  if (!v.ok) return v;
  if (!pcPermissoes_(v.role).sessaoPC)
    return { ok: false, error: "perfil_sem_sessao" };

  return pcAbrirSessaoCore_(
    c.comp,
    { pinHash: v.pinHash, nome: v.nome, role: v.role },
    "",
  );
}

// Lógica comum: janela de horário, bloqueio, sessão única por aluno, escrita.
// aluno = { pinHash, nome, role }; iniciadoPor = nome do professor ("" se foi o próprio aluno).
function pcAbrirSessaoCore_(comp, aluno, iniciadoPor) {
  const agora = new Date();
  const aberturas = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  const janela = pc_janelaSessao_(comp.salaId, agora, aberturas);
  if (!janela.ok) return { ok: false, error: janela.motivo };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "ocupado" };
  try {
    // Dentro do bloqueio só fica o que tem de ser exato: ler as sessões, decidir e escrever.
    if (pcTemAberturaExpirada_(aberturas, agora)) pcSweepAberturas_(agora);
    const sh = sheet_(SHEETS.SESSAO);
    const sessoes = rowsTail_(sh, PC_TAIL_SESSOES);
    pcSweepSessoesLista_(sh, sessoes, agora); // fecha as vencidas sobre a mesma leitura
    const encerradas = [];

    // 1) este aluno só pode ter uma sessão: fecha as outras
    sessoes
      .filter((s) => s.estado === "ativa" && s.alunoPinHash === aluno.pinHash)
      .forEach((s) => {
        if (String(s.computadorId) === String(comp.id)) return;
        pcFecharSessao_(
          sh,
          s,
          "mudou_computador",
          agora.toISOString(),
          sessoes.headers,
        );
        encerradas.push({
          computador: s.computadorNome,
          motivo: "mudou_computador",
        });
      });

    // 2) este computador já está em uso?
    const atual = sessoes.find(
      (s) => s.estado === "ativa" && String(s.computadorId) === String(comp.id),
    );
    if (atual && atual.alunoPinHash === aluno.pinHash) {
      const k = sessoes.headers.indexOf("fimPrevisto") + 1;
      if (k > 0) sh.getRange(atual._row, k).setValue(janela.fimPrevisto);
      SpreadsheetApp.flush();
      return {
        ok: true,
        renovada: true,
        sessao: {
          id: atual.id,
          inicio: atual.inicio,
          fimPrevisto: janela.fimPrevisto,
          computador: comp.nome,
          sala: comp.sala || "",
          origem: janela.origem,
        },
        encerradas: encerradas,
      };
    }
    if (atual) {
      pcFecharSessao_(
        sh,
        atual,
        "outro_aluno",
        agora.toISOString(),
        sessoes.headers,
      );
      encerradas.push({
        computador: atual.computadorNome,
        aluno: pcNomeCurto_(atual.alunoNome),
        motivo: "outro_aluno",
      });
    }

    // 3) nova sessão
    const id = newId_();
    const hdr =
      sessoes.headers && sessoes.headers.length
        ? sessoes.headers
        : sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    const vals = {
      id: id,
      inicio: agora.toISOString(),
      fimPrevisto: janela.fimPrevisto,
      fim: "",
      estado: "ativa",
      motivoFim: "",
      alunoPinHash: aluno.pinHash,
      alunoNome: aluno.nome,
      alunoRole: aluno.role,
      computadorId: comp.id,
      computadorNome: comp.nome,
      salaId: comp.salaId || "",
      salaNome: comp.sala || "",
      origem: janela.origem,
      aberturaId: janela.aberturaId || "",
      iniciadoPor: iniciadoPor || "",
    };
    // Escreve por nome de coluna: não depende da ordem das colunas da folha.
    sh.appendRow(hdr.map((k) => (vals[k] !== undefined ? vals[k] : "")));
    SpreadsheetApp.flush();

    return {
      ok: true,
      renovada: false,
      sessao: {
        id: id,
        inicio: agora.toISOString(),
        fimPrevisto: janela.fimPrevisto,
        computador: comp.nome,
        sala: comp.sala || "",
        origem: janela.origem,
      },
      encerradas: encerradas,
    };
  } finally {
    lock.releaseLock();
  }
}

// Terminar a própria sessão (botão "Terminar").
function api_pcFecharSessao(pcId, pin, deviceId) {
  const v = api_validatePin(pin, "pc:" + pcId, deviceId);
  if (!v.ok) return v;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "ocupado" };
  try {
    const sh = sheet_(SHEETS.SESSAO);
    const sessoes = rowsTail_(sh, PC_TAIL_SESSOES);
    const s = sessoes.find(
      (x) =>
        x.estado === "ativa" &&
        String(x.computadorId) === String(pcId) &&
        x.alunoPinHash === v.pinHash,
    );
    if (!s) return { ok: false, error: "sem_sessao" };
    pcFecharSessao_(sh, s, "manual", nowIso_(), sessoes.headers);
    SpreadsheetApp.flush();
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ---- professor inicia a sessão em nome de um aluno ----
 * 1) api_pcProfLogin: PIN do professor (ou coordenação CTE) -> token de 10 min (renova a cada uso).
 * 2) api_pcProfAlunos: lista de alunos ativos (sem PINs nem hashes; ids opacos).
 * 3) api_pcProfAbrirSessao: abre a sessão com as MESMAS regras do aluno a introduzir o PIN.
 */
const PCPROF_TOKEN_TTL = 10 * 60;

function pcProfAlunoId_(pinHash) {
  return hash_("pcprof:" + String(pinHash)).slice(0, 24);
}
function pcRoleAluno_(r) {
  return r === "aluno" || r === "coordenador_junior";
}

// Confirma o token e que a pessoa continua ativa e com permissão (como salaSessao_).
function pcProfSessao_(token) {
  if (!tokenValido_(token)) return null;
  const chave = "pp_" + String(token);
  const raw = lerDuravel_(chave);
  if (!raw) return null;
  let s = null;
  try {
    s = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!s || !s.pinHash) return null;
  const u = userPorHash_(s.pinHash);
  if (!u || !isUserActive_(u) || !pcPermissoes_(u.role).iniciarSessaoAluno) {
    removerDuravel_(chave);
    return null;
  }
  s.nome = u.nome;
  s.role = u.role;
  guardarDuravel_(chave, JSON.stringify(s), PCPROF_TOKEN_TTL, {
    renovar: true,
  });
  return s;
}

function pcProfResolverAluno_(alunoId) {
  const id = String(alunoId == null ? "" : alunoId);
  if (!id) return null;
  const u = rowsToObjects_(sheet_(SHEETS.USER)).find(
    (x) =>
      x.pinHash &&
      isUserActive_(x) &&
      pcRoleAluno_(x.role) &&
      pcProfAlunoId_(x.pinHash) === id,
  );
  return u ? { pinHash: u.pinHash, nome: u.nome, role: u.role } : null;
}

function api_pcProfLogin(pcId, pin, deviceId) {
  const ctx = pcCtx_();
  if (!ctx.cfg.ativo) return { ok: false, error: "modulo_inativo" };
  if (!pcCtxPc_(ctx, pcId))
    return { ok: false, error: "computador_nao_encontrado" };

  const v = api_validatePin(pin, "pcprof:" + pcId, deviceId);
  if (!v.ok) return v;
  if (!pcPermissoes_(v.role).iniciarSessaoAluno)
    return { ok: false, error: "perfil_sem_permissao" };

  const token = newId_();
  guardarDuravel_(
    "pp_" + token,
    JSON.stringify({ pinHash: v.pinHash, nome: v.nome, role: v.role }),
    PCPROF_TOKEN_TTL,
  );
  return { ok: true, token: token, nome: v.nome };
}

function api_pcProfAlunos(token) {
  const p = pcProfSessao_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const alunos = [];
  rowsToObjects_(sheet_(SHEETS.USER)).forEach((u) => {
    if (!u.pinHash || !isUserActive_(u) || !pcRoleAluno_(u.role)) return;
    alunos.push({
      id: pcProfAlunoId_(u.pinHash),
      nome: String(u.nome || ""),
      role: u.role,
    });
  });
  alunos.sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt"));
  return { ok: true, alunos: alunos };
}

function api_pcProfAbrirSessao(token, pcId, alunoId) {
  const p = pcProfSessao_(token);
  if (!p) return { ok: false, error: "sessao_invalida" };
  const c = pcCompDisponivel_(pcId);
  if (c.error) return { ok: false, error: c.error };
  const aluno = pcProfResolverAluno_(alunoId);
  if (!aluno) return { ok: false, error: "aluno_nao_encontrado" };
  return pcAbrirSessaoCore_(c.comp, aluno, p.nome);
}

function api_pcProfLogout(token) {
  if (tokenValido_(token)) removerDuravel_("pp_" + String(token));
  return { ok: true };
}

/* ---- histórico para o painel (Fase 8) ---- */

// Sessões e aberturas num intervalo de dias ("yyyy-mm-dd"). Filtra-se pelo dia LOCAL
// da folha, para não depender de fusos.
function api_adminPcHistorico(token, de, ate) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const hoje = localParts_(new Date()).day;
  const d1 = String(de || "").trim() || hoje;
  const d2 = String(ate || "").trim() || hoje;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d1) || !/^\d{4}-\d{2}-\d{2}$/.test(d2))
    return { ok: false, error: "datas_invalidas" };
  if (d2 < d1) return { ok: false, error: "datas_invalidas" };

  // Limites do intervalo em milissegundos (meia-noite local): evita um formatDate por linha.
  let lo = null,
    hi = null;
  try {
    const fmt = "yyyy-MM-dd HH:mm";
    lo = Utilities.parseDate(d1 + " 00:00", tz_(), fmt).getTime();
    const fimDia = Utilities.parseDate(d2 + " 00:00", tz_(), fmt).getTime();
    const prox = Utilities.formatDate(
      new Date(fimDia + 30 * 3600 * 1000),
      tz_(),
      "yyyy-MM-dd",
    );
    hi = Utilities.parseDate(prox + " 00:00", tz_(), fmt).getTime();
    if (isNaN(lo) || isNaN(hi)) {
      lo = null;
      hi = null;
    }
  } catch (e) {
    lo = null;
    hi = null;
  }
  const noIntervalo = (r) => {
    const t = new Date(r.inicio).getTime();
    if (isNaN(t)) return false;
    if (lo !== null) return t >= lo && t < hi;
    const d = localParts_(new Date(t)).day;
    return d >= d1 && d <= d2;
  };
  const lerDesde = (nome) =>
    lo !== null
      ? rowsSince_(sheet_(nome), "inicio", lo)
      : rowsToObjects_(sheet_(nome));

  const sessoes = lerDesde(SHEETS.SESSAO)
    .filter(noIntervalo)
    .map((s) => ({
      id: s.id,
      inicio: s.inicio,
      fim: s.fim || "",
      fimPrevisto: s.fimPrevisto || "",
      estado: s.estado || "",
      motivoFim: s.motivoFim || "",
      aluno: s.alunoNome || "",
      alunoRole: s.alunoRole || "",
      computador: s.computadorNome || "",
      sala: s.salaNome || "",
      origem: s.origem || "",
      iniciadoPor: s.iniciadoPor || "",
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)))
    .slice(0, 3000);

  const aberturas = lerDesde(SHEETS.ABERTURA)
    .filter(noIntervalo)
    .map((a) => ({
      id: a.id,
      sala: a.salaNome || "",
      inicio: a.inicio,
      fimPrevisto: a.fimPrevisto || "",
      fimEfetivo: a.fimEfetivo || "",
      estado: a.estado || "",
      motivo: a.motivo || "",
      abriu: a.abertoPorNome || "",
      abriuRole: a.abertoPorRole || "",
      fechou: a.fechadoPorNome || "",
      fechouRole: a.fechadoPorRole || "",
    }))
    .sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)))
    .slice(0, 3000);

  return { ok: true, de: d1, ate: d2, sessoes: sessoes, aberturas: aberturas };
}

/* ---- abertura extraordinária de sala (Fase 6) ---- */

const SALA_TOKEN_TTL = 30 * 60;

function api_salaInfo(salaId, modo) {
  const ctx = pcCtx_();
  if (!ctx.cfg.ativo) return { ok: false, error: "modulo_inativo" };
  const sala = findSala_(ctx.salas, salaId);
  if (!sala) return { ok: false, error: "sala_invalida" };

  // Via rápida para QR de mobiliário: evita ler aberturas, sessões, horários e sweeps.
  if (String(modo || "") === "mob") {
    const cacheKey = "mob_sala_" + String(sala.id);
    try {
      const hit = CacheService.getScriptCache().get(cacheKey);
      if (hit) {
        const parsed = JSON.parse(hit);
        if (parsed && parsed.ok) return parsed;
      }
    } catch (e) {}
    const mobResp = {
      ok: true,
      modo: "mob",
      sala: { id: sala.id, nome: sala.nome },
      mobiliario: rowsToObjects_(sheet_(SHEETS.MOB))
        .filter((m) => String(m.salaId) === String(sala.id) || String(m.sala).toLowerCase() === String(sala.nome).toLowerCase())
        .map((m) => ({
          id: m.id,
          nome: m.nome,
          quantidade: Number(m.quantidade) || 0,
          estado: m.estado || "bom",
          notas: m.notas || "",
        }))
        .sort((a, b) => String(a.nome).localeCompare(String(b.nome))),
    };
    try {
      CacheService.getScriptCache().put(cacheKey, JSON.stringify(mobResp), 20);
    } catch (e) {}
    return mobResp;
  }

  const now = new Date();
  let aberturas = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  if (pcTemAberturaExpirada_(aberturas, now)) {
    pcSweepTudo_(now);
    aberturas = rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  }
  const ab = pcAberturaAtiva_(sala.id, now, aberturas);
  const periodo = pc_periodoAutorizado_(sala.id, now);
  const ativas = rowsTail_(sheet_(SHEETS.SESSAO), PC_TAIL_SESSOES).filter(
    (s) =>
      s.estado === "ativa" &&
      String(s.salaId) === String(sala.id) &&
      !(new Date(s.fimPrevisto).getTime() <= now.getTime()),
  );

  return {
    ok: true,
    sala: { id: sala.id, nome: sala.nome },
    agoraLocal: hhmm_(localParts_(now).min),
    aberta: !!ab,
    abertura: ab
      ? {
          id: ab.id,
          motivo: ab.motivo || "",
          inicio: ab.inicio,
          fimPrevisto: ab.fimPrevisto,
          por: pcNomeCurto_(ab.abertoPorNome),
          porRole: ab.abertoPorRole || "",
        }
      : null,
    periodo: periodo.ok
      ? {
          origem: periodo.origem,
          fim: hhmm_(periodo.fimMin),
          etiquetas: periodo.blocos.map((b) => b.etiqueta),
        }
      : null,
    sessoes: ativas
      .map((s) => ({
        computador: s.computadorNome,
        aluno: pcNomeCurto_(s.alunoNome),
        inicio: s.inicio || "",
        fimPrevisto: s.fimPrevisto || "",
      }))
      .sort((a, b) => String(a.computador).localeCompare(String(b.computador))),
    semAulas: periodo.semAulas
      ? { motivo: periodo.semAulas.motivo || "" }
      : null,
    motivos: String(ctx.cfg.motivos || "")
      .split("|")
      .map((x) => x.trim())
      .filter(Boolean),
    mobiliario: rowsToObjects_(sheet_(SHEETS.MOB))
      .filter((m) => String(m.salaId) === String(sala.id) || String(m.sala).toLowerCase() === String(sala.nome).toLowerCase())
      .map((m) => ({
        id: m.id,
        nome: m.nome,
        quantidade: Number(m.quantidade) || 0,
        estado: m.estado || "bom",
        notas: m.notas || "",
      }))
      .sort((a, b) => String(a.nome).localeCompare(String(b.nome))),
  };
}

// Autentica e diz logo se esta pessoa pode abrir a sala agora.
function api_salaLogin(salaId, pin, deviceId) {
  if (!pcCfgAtivo_()) return { ok: false, error: "modulo_inativo" };
  const sala = findSala_(pcCtx_().salas, salaId);
  if (!sala) return { ok: false, error: "sala_invalida" };

  const v = api_validatePin(pin, "sala:" + salaId, deviceId);
  if (!v.ok) return v;

  const pode = pc_podeAbrirSala_(
    { role: v.role, pinHash: v.pinHash, nome: v.nome },
    sala.id,
    new Date(),
  );
  const token = newId_();
  guardarDuravel_(
    "s_" + token,
    JSON.stringify({
      pinHash: v.pinHash,
      nome: v.nome,
      role: v.role,
      sala: sala.id,
    }),
    SALA_TOKEN_TTL,
  );

  return {
    ok: true,
    token: token,
    nome: v.nome,
    role: v.role,
    podeAbrir: pode.ok,
    motivo: pode.motivo || "",
    fimMaximo: pode.fimMaximo || "",
    origem: pode.origem || "",
    agoraLocal: hhmm_(localParts_(new Date()).min),
  };
}

// Em cada pedido volta a confirmar que a pessoa existe e está ativa, e usa o perfil ATUAL da folha
// (como já acontece na área do professor). Não renova o prazo de 30 minutos.
function salaSessao_(token) {
  if (!tokenValido_(token)) return null;
  const chave = "s_" + String(token);
  const raw = lerDuravel_(chave);
  if (!raw) return null;
  let s = null;
  try {
    s = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!s || !s.pinHash) return null;
  const u = userPorHash_(s.pinHash);
  if (!u || !isUserActive_(u)) {
    removerDuravel_(chave);
    return null;
  }
  s.nome = u.nome;
  s.role = u.role;
  return s;
}

function api_salaAbrir(token, motivo, fechoHHMM) {
  const s = salaSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };

  const agora = new Date();
  const pode = pc_podeAbrirSala_(
    { role: s.role, pinHash: s.pinHash, nome: s.nome },
    s.sala,
    agora,
  );
  if (!pode.ok) return { ok: false, error: pode.motivo || "sem_permissao" };

  const motivos = String(pcCtx_().cfg.motivos || "")
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);
  const mot = String(motivo || "").trim();
  if (!mot) return { ok: false, error: "motivo_em_falta" };
  if (motivos.length && motivos.indexOf(mot) === -1)
    return { ok: false, error: "motivo_invalido" };

  const p = localParts_(agora);
  const fimMin = pcHHMMToMin_(fechoHHMM);
  if (fimMin === null) return { ok: false, error: "fecho_invalido" };
  if (fimMin <= p.min) return { ok: false, error: "fecho_no_passado" };
  if (fimMin > pode.fimMaximoMin)
    return {
      ok: false,
      error: "fecho_demasiado_tarde",
      fimMaximo: pode.fimMaximo,
    };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "ocupado" };
  try {
    const sh = sheet_(SHEETS.ABERTURA);
    const sala = findSala_(pcCtx_().salas, s.sala);
    if (!sala) return { ok: false, error: "sala_invalida" };

    // Uma abertura ativa por sala: a anterior fecha-se (registo preservado).
    const recentes = rowsTail_(sh, PC_TAIL_ABERTURAS);
    recentes
      .filter(
        (a) => a.estado === "aberta" && String(a.salaId) === String(sala.id),
      )
      .forEach((a) => {
        const headers = recentes.headers;
        const set = (col, v) => {
          const k = headers.indexOf(col) + 1;
          if (k > 0) sh.getRange(a._row, k).setValue(v);
        };
        set("estado", "fechada");
        set("fimEfetivo", agora.toISOString());
        set("fechadoPorNome", "Substituída");
        set("fechadoPorRole", "");
      });

    const id = newId_();
    const fimIso = dateAt_(p.day, fimMin, p.off).toISOString();
    sh.appendRow([
      id,
      sala.id,
      sala.nome,
      agora.toISOString(),
      fimIso,
      "",
      "aberta",
      mot,
      s.pinHash,
      s.nome,
      s.role,
      "",
      "",
      "",
    ]);
    SpreadsheetApp.flush();

    return {
      ok: true,
      abertura: {
        id: id,
        sala: sala.nome,
        motivo: mot,
        inicio: agora.toISOString(),
        fimPrevisto: fimIso,
      },
    };
  } finally {
    lock.releaseLock();
  }
}

function api_salaFechar(token) {
  const s = salaSessao_(token);
  if (!s) return { ok: false, error: "sessao_invalida" };
  const perm = pcPermissoes_(s.role);

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "ocupado" };
  try {
    const sh = sheet_(SHEETS.ABERTURA);
    const a = rowsTail_(sh, PC_TAIL_ABERTURAS).find(
      (x) => x.estado === "aberta" && String(x.salaId) === String(s.sala),
    );
    if (!a) return { ok: false, error: "sem_abertura" };
    const dono = String(a.abertoPorPinHash) === String(s.pinHash);
    if (!dono && !perm.fecharQualquer)
      return { ok: false, error: "sem_permissao_fechar" };

    const quando = nowIso_();
    const headers = sh
      .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
      .getValues()[0];
    const set = (col, v) => {
      const k = headers.indexOf(col) + 1;
      if (k > 0) sh.getRange(a._row, k).setValue(v);
    };
    set("estado", "fechada");
    set("fimEfetivo", quando);
    set("fechadoPorPinHash", s.pinHash);
    set("fechadoPorNome", s.nome);
    set("fechadoPorRole", s.role);

    const fechadas = pcFecharSessoesDaSala_(s.sala, "fecho_sala", quando);
    SpreadsheetApp.flush();
    return { ok: true, sessoesFechadas: fechadas };
  } finally {
    lock.releaseLock();
  }
}

// Fecha as sessões ativas de uma sala (usado ao fechar a abertura).
function pcFecharSessoesDaSala_(salaId, motivo, quandoIso) {
  const sh = sheet_(SHEETS.SESSAO);
  const lista = rowsTail_(sh, PC_TAIL_SESSOES);
  const ativas = lista.filter(
    (s) => s.estado === "ativa" && String(s.salaId) === String(salaId),
  );
  ativas.forEach((s) =>
    pcFecharSessao_(sh, s, motivo, quandoIso, lista.headers),
  );
  return ativas.length;
}

// Fecho em massa pelo administrador (abertura de sala + todas as sessões ativas da sala).
function api_adminFecharSala(token, aberturaId, salaId) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: "ocupado" };
  try {
    const sh = sheet_(SHEETS.ABERTURA);
    let a = null;
    if (aberturaId) {
      a =
        rowsTail_(sh, PC_TAIL_ABERTURAS).find((x) => x.id === aberturaId) ||
        rowsToObjects_(sh).find((x) => x.id === aberturaId) ||
        null;
    }
    const targetSalaId = String(
      (a && a.salaId) || salaId || "",
    ).trim();
    if (!targetSalaId) return { ok: false, error: "sala_invalida" };

    const quando = nowIso_();
    let aberturaFechada = false;
    if (a && a.estado === "aberta") {
      const headers = sh
        .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
        .getValues()[0];
      const set = (col, v) => {
        const k = headers.indexOf(col) + 1;
        if (k > 0) sh.getRange(a._row, k).setValue(v);
      };
      set("estado", "fechada");
      set("fimEfetivo", quando);
      set("fechadoPorPinHash", "");
      set("fechadoPorNome", "Administração");
      set("fechadoPorRole", "admin");
      aberturaFechada = true;
    }
    const fechadas = pcFecharSessoesDaSala_(targetSalaId, "fecho_sala", quando);
    SpreadsheetApp.flush();
    return {
      ok: true,
      aberturaFechada: aberturaFechada,
      sessoesFechadas: fechadas,
      salaId: targetSalaId,
      salaNome: (a && a.salaNome) || "",
    };
  } finally {
    lock.releaseLock();
  }
}

// Deteta aberturas que expiraram com PCs ainda ativos, ou que fecharam automaticamente hoje com sessões encerradas à força.
function pcAlertasAberturaExpirada_(agora, aberturasOpt, sessoesOpt) {
  const now = agora || new Date();
  const nowMs = now.getTime();
  const hojeKey = dayKey_(now);
  const aberturas =
    aberturasOpt || rowsTail_(sheet_(SHEETS.ABERTURA), PC_TAIL_ABERTURAS);
  const sessoes =
    sessoesOpt || rowsTail_(sheet_(SHEETS.SESSAO), PC_TAIL_SESSOES);

  const ativasPorSala = {};
  const fechadasAutoPorSala = {};
  sessoes.forEach((s) => {
    const sid = String(s.salaId || "");
    if (!sid) return;
    if (String(s.estado) === "ativa") {
      (ativasPorSala[sid] = ativasPorSala[sid] || []).push(s);
    } else if (
      String(s.estado) === "fechada" &&
      String(s.motivoFim) === "fecho_sala"
    ) {
      (fechadasAutoPorSala[sid] = fechadasAutoPorSala[sid] || []).push(s);
    }
  });

  const out = [];
  aberturas.forEach((a) => {
    const sid = String(a.salaId || "");
    if (!sid) return;
    if (String(a.estado) === "aberta") {
      const fpMs = a.fimPrevisto ? Date.parse(a.fimPrevisto) : NaN;
      const atv = ativasPorSala[sid] || [];
      if (!isNaN(fpMs) && fpMs <= nowMs && atv.length > 0) {
        out.push({
          id: a.id,
          salaId: sid,
          salaNome: a.salaNome || "",
          motivo: a.motivo || "",
          abertoPorPinHash: a.abertoPorPinHash || "",
          abertoPorNome: a.abertoPorNome || "",
          fimPrevisto: a.fimPrevisto || "",
          fimEfetivo: "",
          estado: "aberta",
          expiradaAtiva: true,
          pcsCount: atv.length,
          pcsNomes: atv
            .map((s) => s.computadorNome || s.computadorId)
            .filter(Boolean),
        });
      }
      return;
    }
    if (
      String(a.estado) === "fechada" &&
      String(a.fechadoPorNome || "") === "Automático"
    ) {
      const refIso = a.fimEfetivo || a.fimPrevisto || "";
      const refMs = refIso ? Date.parse(refIso) : NaN;
      if (isNaN(refMs)) return;
      if (dayKey_(new Date(refMs)) !== hojeKey) return;
      const cand = (fechadasAutoPorSala[sid] || []).filter((s) => {
        if (s.aberturaId && String(s.aberturaId) === String(a.id)) return true;
        const sfMs = s.fim ? Date.parse(s.fim) : NaN;
        return !isNaN(sfMs) && Math.abs(sfMs - refMs) <= 120000;
      });
      if (cand.length > 0) {
        out.push({
          id: a.id,
          salaId: sid,
          salaNome: a.salaNome || "",
          motivo: a.motivo || "",
          abertoPorPinHash: a.abertoPorPinHash || "",
          abertoPorNome: a.abertoPorNome || "",
          fimPrevisto: a.fimPrevisto || "",
          fimEfetivo: a.fimEfetivo || "",
          estado: "fechada",
          expiradaAtiva: false,
          pcsCount: cand.length,
          pcsNomes: cand
            .map((s) => s.computadorNome || s.computadorId)
            .filter(Boolean),
        });
      }
    }
  });
  out.sort(
    (x, y) =>
      (y.expiradaAtiva ? 1 : 0) - (x.expiradaAtiva ? 1 : 0) ||
      String(y.fimPrevisto).localeCompare(String(x.fimPrevisto)),
  );
  return out.slice(0, 30);
}

// Fecho automático das aberturas que passaram da hora.
function pcSweepAberturas_(agora, completo) {
  const now = agora || new Date();
  const sh = sheet_(SHEETS.ABERTURA);
  const lista = completo
    ? rowsToObjects_(sh)
    : rowsTail_(sh, PC_TAIL_ABERTURAS);
  const abertas = lista.filter((a) => a.estado === "aberta");
  if (!abertas.length) return 0;
  const headers =
    lista.headers && lista.headers.length
      ? lista.headers
      : sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  let n = 0;
  abertas.forEach((a) => {
    const t = new Date(a.fimPrevisto).getTime();
    if (isNaN(t) || t > now.getTime()) return;
    const quando = new Date(t).toISOString();
    const set = (col, v) => {
      const k = headers.indexOf(col) + 1;
      if (k > 0) sh.getRange(a._row, k).setValue(v);
    };
    set("estado", "fechada");
    set("fimEfetivo", quando);
    set("fechadoPorNome", "Automático");
    set("fechadoPorRole", "");
    pcFecharSessoesDaSala_(a.salaId, "fecho_sala", quando);
    n++;
  });
  if (n) SpreadsheetApp.flush();
  return n;
}

/* ---- verificação manual (correr no editor de Apps Script) ---- */

// Diagnóstico da Fase 1: não altera nada. Correr no editor para confirmar a estrutura.
function pc_diagnostico() {
  const ss = getSS_();
  const resumo = {
    folhas: {},
    sala: null,
    blocos: 0,
    agora: nowIso_(),
    regras: [],
  };
  ["PC", "SESSAO", "ABERTURA", "HORARIO"].forEach((k) => {
    const nome = SHEETS[k];
    const sh = ss.getSheetByName(nome);
    resumo.folhas[nome] = sh ? sh.getLastRow() - 1 + " linha(s)" : "FALTA";
  });
  const shH = ss.getSheetByName(SHEETS.HORARIO);
  if (shH && shH.getLastRow() > 1) {
    const porSala = {};
    shH
      .getRange(2, 1, shH.getLastRow() - 1, 1)
      .getValues()
      .forEach((r) => {
        const k = String(r[0] || "(vazio)");
        porSala[k] = (porSala[k] || 0) + 1;
      });
    resumo.horarioPorSala = porSala;
  }
  const todasSalas = rowsToObjects_(sheet_(SHEETS.SAL));
  resumo.salas = {};
  PC_SALAS_CONFIG.forEach((cfg) => {
    const s = todasSalas.find((x) =>
      cfg.chaves.some((k) => normName_(x.nome) === normName_(k)),
    );
    if (!s) {
      resumo.salas[cfg.nome] = "não encontrada";
      return;
    }
    const blocos = pcHorarioSala_(s.id);
    const p = localParts_(new Date());
    resumo.salas[cfg.nome] = {
      id: s.id,
      blocos: blocos.length,
      agoraEmPeriodo: pc_periodoAutorizado_(s.id, new Date()),
      proximoBloco: pcProximoBloco_(s.id, p),
    };
  });
  resumo.config = {
    pcModuloAtivo: getCfg_("pcModuloAtivo"),
    pcFechoMaxProfessor: getCfg_("pcFechoMaxProfessor"),
    pcFechoMaxCoordenacao: getCfg_("pcFechoMaxCoordenacao"),
  };
  // "fonte: config" prova que o limite foi LIDO da folha (e não o valor por omissão).
  resumo.limites = {
    professor: {
      hora: pcMinToHHMM_(pc_horasLimite_("professor").maxMin),
      fonte: pc_horasLimite_("professor").fonte,
    },
    coordenador_cte: {
      hora: pcMinToHHMM_(pc_horasLimite_("coordenador_cte").maxMin),
      fonte: pc_horasLimite_("coordenador_cte").fonte,
    },
  };
  // Link que vai dentro dos QR Codes. Se for /dev, os telemóveis não abrem.
  resumo.appUrl = getAppUrl_();
  resumo.appUrlEhTeste = isUrlDeTeste_(resumo.appUrl);
  console.log(JSON.stringify(resumo, null, 2));
  return resumo;
}

/* ===================== TESTES MANUAIS (correr no editor de Apps Script) ===================== */

// Simula uma limpeza da cache: apaga da cache tudo o que a reserva durável também guarda
// (sessões, bloqueios, anti-duplicação) e as chaves só de aceleração. As reservas NÃO são tocadas.
// Depois de correr, as sessões abertas (admin, professor, quiosque) têm de continuar a funcionar.
function limparCacheTeste_() {
  const cache = cache_();
  const chaves = [
    "pcctx_v1",
    "schema_v",
    "pinsalt_v1",
    "adminauthver",
    SEG_CFG_KEY,
    "sec_pgf",
    "sec_agf",
    "dur_n",
    "dur_alerta",
    "sec_prune",
  ];
  let reservas = 0;
  const p = durProps_();
  if (p) {
    const todas = p.getProperties();
    Object.keys(todas).forEach((k) => {
      if (!/^(ses|dup|blk)_/.test(k)) return;
      try {
        const c = JSON.parse(todas[k]).c;
        if (c) chaves.push(c, "dw_" + c, "neg_" + c);
        reservas++;
      } catch (e) {
        /* ignora */
      }
    });
  }
  for (let i = 0; i < chaves.length; i += 50)
    cache.removeAll(chaves.slice(i, i + 50));
  _cfgMemo_ = null;
  _adminAuthVerMemo = null;
  _pcCtxMemo_ = null;
  _segCfgMemo_ = null;
  return (
    "Cache limpa (" +
    chaves.length +
    " chaves). Reservas duráveis intactas: " +
    reservas +
    "."
  );
}

// Prova que um pedido repetido NÃO regista dois movimentos, mesmo sem cache.
// Regista 1 consumo de teste duas vezes com o mesmo pedidoId e apaga depois as linhas que ele próprio criou.
function testeDuplicadoMovimento_() {
  const itens = rowsToObjects_(sheet_(SHEETS.ITEM));
  const cabs = rowsToObjects_(sheet_(SHEETS.CAB));
  const item = itens.find(
    (i) =>
      i.categoria === "consumivel" && cabs.some((c) => c.id === i.armarioId),
  );
  const user = rowsToObjects_(sheet_(SHEETS.USER)).find(
    (u) => u.pinHash && isUserActive_(u),
  );
  if (!item || !user)
    return "Preciso de pelo menos 1 consumível e 1 utilizador ativo.";
  const cab = cabs.find((c) => c.id === item.armarioId);
  const pid = newId_();
  const sh = sheet_(SHEETS.MOV);
  const contar = () =>
    rowsToObjects_(sh).filter((m) => String(m.pedidoId) === pid);
  const r = withStockLock_(function () {
    const a = registarMovimentoCore_(
      cab.id,
      item.id,
      user.pinHash,
      "consumo",
      1,
      "",
      null,
      null,
      { pedidoId: pid },
    );
    cache_().remove("mov_" + hash_(pid).slice(0, 32));
    const b = registarMovimentoCore_(
      cab.id,
      item.id,
      user.pinHash,
      "consumo",
      1,
      "",
      null,
      null,
      { pedidoId: pid },
    );
    return { a: a.res, b: b.res };
  });
  const linhas = contar();
  linhas
    .slice()
    .sort((x, y) => y._row - x._row)
    .forEach((l) => sh.deleteRow(l._row)); // só as do teste
  SpreadsheetApp.flush();
  const ok =
    r.a &&
    r.a.ok &&
    r.b &&
    r.b.ok &&
    r.b.duplicado === true &&
    linhas.length === 1;
  return (
    (ok ? "OK" : "FALHOU") +
    ": linhas criadas pelo teste = " +
    linhas.length +
    " (esperado 1); segundo pedido duplicado = " +
    !!(r.b && r.b.duplicado) +
    ". Linhas de teste apagadas."
  );
}

/* ===================== RESUMOS DERIVADOS E LEITURA OTIMIZADA =====================
 * A folha Movimentos continua a ser a ÚNICA fonte de verdade. Os resumos são derivados:
 *   ResumoSaldos : itemId, saldoMov (devoluções+reposições−consumos−requisições), reposicoes, atualizadoEm
 *   ResumoPosse  : itemId, pinHash, quantidade, pecas (JSON [[qtd, prazo], ...] por ordem FIFO), atualizadoEm
 *   ResumoDanos  : uma linha por devolução danificada (com os dados do dano)
 * São atualizados de forma incremental dentro do bloqueio de stock a cada movimento novo.
 * Qualquer operação rara (eliminar/corrigir movimento, migrar PIN) reconstrói tudo a partir de Movimentos.
 * Se algo falhar, o estado fica "inválido" e a app volta ao cálculo completo (mais lento, mas igual)
 * até o gatilho de 10 min (ou reconstruirResumos() no editor) reconstruir os resumos.
 * Nada aqui é apagado ou reordenado nas folhas existentes. */
const RES_VERSAO = "1";
const RES_DANO_COLS = [
  "movId",
  "itemId",
  "pinHash",
  "timestamp",
  "armarioId",
  "armarioNome",
  "itemNome",
  "unidade",
  "quantidade",
  "nomeUser",
  "danoFuncional",
  "danoComo",
  "danoOcorrencia",
  "marcadoEm",
  "origem",
];
const MOV_COLS18 = [
  "id",
  "timestamp",
  "armarioId",
  "armarioNome",
  "itemId",
  "itemNome",
  "categoria",
  "unidade",
  "pinHash",
  "nomeUser",
  "role",
  "tipo",
  "quantidade",
  "estado",
  "danoFuncional",
  "danoComo",
  "danoOcorrencia",
  "prazo",
];
let _resMemo_ = null;
let _resDanosMemo_ = null;
let _movMemo_ = null;
let _arqBaseMemo_ = null;

function movInvalidar_() {
  _movMemo_ = null;
  _arqBaseMemo_ = null;
}
// Movimentos completos, lidos UMA vez por execução (só usado quando os resumos não estão ativos).
function movTodos_() {
  if (!_movMemo_) _movMemo_ = rowsToObjects_(sheet_(SHEETS.MOV));
  return _movMemo_;
}
function movObjDeLinha_(arr) {
  const o = {};
  MOV_COLS18.forEach((k, i) => {
    o[k] = arr[i] === undefined ? "" : arr[i];
  });
  return o;
}
function resumoAtivo_() {
  return String(getCfg_("resumoEstado") || "") === RES_VERSAO;
}
function resumoInvalidar_(motivo) {
  _resMemo_ = null;
  _resDanosMemo_ = null;
  try {
    setCfg_("resumoEstado", "");
    logNotification_(
      "sistema",
      "",
      "erro",
      "Resumos invalidados (serão reconstruídos): " +
        String(motivo || "").slice(0, 200),
    );
  } catch (e) {
    /* o registo nunca impede nada */
  }
}

function danoReg_(m) {
  return {
    movId: m.id,
    itemId: m.itemId,
    pinHash: m.pinHash,
    timestamp: m.timestamp,
    armarioId: m.armarioId,
    armarioNome: m.armarioNome,
    itemNome: m.itemNome,
    unidade: m.unidade,
    quantidade: Number(m.quantidade) || 0,
    nomeUser: m.nomeUser,
    danoFuncional: m.danoFuncional || "",
    danoComo: m.danoComo || "",
    danoOcorrencia: m.danoOcorrencia || "",
    marcadoEm: m.danoMarcadoEm || "",
    origem: m.devolucaoOrigem || "",
  };
}
// Cálculo completo (uma só passagem). É a definição "oficial" dos resumos.
function resumoCalcular_(movs) {
  const base = arquivoBase_();
  const saldo = Object.assign({}, base.saldo),
    rep = Object.assign({}, base.rep);
  movs.forEach((m) => {
    const q = Number(m.quantidade) || 0;
    if (m.tipo === "devolucao" || m.tipo === "reposicao")
      saldo[m.itemId] = (saldo[m.itemId] || 0) + q;
    else saldo[m.itemId] = (saldo[m.itemId] || 0) - q;
    if (m.tipo === "reposicao") rep[m.itemId] = (rep[m.itemId] || 0) + q;
  });
  return {
    saldo: saldo,
    rep: rep,
    posse: remainingPieces_(movs),
    danos: movs
      .filter((m) => m.tipo === "devolucao" && m.estado === "danificado")
      .map(danoReg_),
  };
}

function resumoLer_() {
  if (_resMemo_) return _resMemo_;
  const vs = sheet_(SHEETS.RSALDO).getDataRange().getValues();
  const vp = sheet_(SHEETS.RPOSSE).getDataRange().getValues();
  const R = {
    saldo: {},
    rep: {},
    rowS: {},
    nS: vs.length,
    posse: {},
    nP: vp.length,
  };
  for (let i = 1; i < vs.length; i++) {
    const id = String(vs[i][0]);
    if (!id) continue;
    R.saldo[id] = Number(vs[i][1]) || 0;
    R.rep[id] = Number(vs[i][2]) || 0;
    R.rowS[id] = i + 1;
  }
  for (let i = 1; i < vp.length; i++) {
    const r = vp[i];
    if (!r[0]) continue;
    let pecas = [];
    try {
      pecas = JSON.parse(r[3] || "[]").map((x) => ({
        q: Number(x[0]) || 0,
        prazo: x[1] ? String(x[1]) : "",
      }));
    } catch (e) {
      pecas = [];
    }
    R.posse[r[0] + "|" + r[1]] = { row: i + 1, pecas: pecas };
  }
  _resMemo_ = R;
  return R;
}

/* ---- leitores (usam os resumos; sem eles, o cálculo completo de antes) ---- */
function netMapa_() {
  if (resumoAtivo_()) return resumoLer_().saldo;
  const s = Object.assign({}, arquivoBase_().saldo);
  movTodos_().forEach((m) => {
    const q = Number(m.quantidade) || 0;
    if (m.tipo === "devolucao" || m.tipo === "reposicao")
      s[m.itemId] = (s[m.itemId] || 0) + q;
    else s[m.itemId] = (s[m.itemId] || 0) - q;
  });
  return s;
}
function reposMapa_() {
  if (resumoAtivo_()) return resumoLer_().rep;
  const s = Object.assign({}, arquivoBase_().rep);
  movTodos_().forEach((m) => {
    if (m.tipo === "reposicao")
      s[m.itemId] = (s[m.itemId] || 0) + (Number(m.quantidade) || 0);
  });
  return s;
}
function posseMapa_() {
  if (!resumoAtivo_()) return posseOrdenar_(remainingPieces_(movTodos_()));
  const R = resumoLer_();
  const out = {};
  Object.keys(R.posse).forEach((k) => {
    if (R.posse[k].pecas.length) out[k] = R.posse[k].pecas;
  });
  return posseOrdenar_(out);
}
function posseQtd_(itemId, pinHash) {
  if (resumoAtivo_()) {
    const p = resumoLer_().posse[itemId + "|" + pinHash];
    return p ? p.pecas.reduce((t, x) => t + x.q, 0) : 0;
  }
  let held = 0;
  movTodos_().forEach((m) => {
    if (m.itemId !== itemId || m.pinHash !== pinHash) return;
    const q = Number(m.quantidade) || 0;
    if (m.tipo === "levantamento") held += q;
    if (m.tipo === "devolucao") held -= q;
  });
  return held;
}
function danosLista_() {
  if (!resumoAtivo_())
    return movTodos_()
      .filter((m) => m.tipo === "devolucao" && m.estado === "danificado")
      .map(danoReg_);
  if (_resDanosMemo_) return _resDanosMemo_;
  const v = sheet_(SHEETS.RDANO).getDataRange().getValues();
  const h = v[0] || [];
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (!v[i][0]) continue;
    const o = {};
    h.forEach((k, j) => {
      o[k] = v[i][j];
    });
    o.quantidade = Number(o.quantidade) || 0;
    out.push(o);
  }
  _resDanosMemo_ = out;
  return out;
}
function danoPorId_(movId) {
  const l = danosLista_();
  for (let i = 0; i < l.length; i++) if (l[i].movId === movId) return l[i];
  return null;
}
// Mesma regra de computeUnavailable_, a partir da lista de devoluções danificadas.
function indisponMapa_(statusOpt) {
  const lista = danosLista_();
  const out = {};
  if (!lista.length) return out;
  const st = statusOpt || getDamageStatus_();
  lista.forEach((d) => {
    const s = (st[d.movId] && st[d.movId].estado) || "por_avaliar";
    if (s === "por_avaliar" || s === "em_reparacao" || s === "abatido")
      out[d.itemId] = (out[d.itemId] || 0) + (Number(d.quantidade) || 0);
  });
  return out;
}
function saldoItem_(item) {
  return (
    (Number(item.stockInicial) || 0) +
    (netMapa_()[item.id] || 0) -
    (indisponMapa_()[item.id] || 0)
  );
}

/* ---- leitura parcial de Movimentos ---- */
// Movimentos a partir de uma data (a folha é cronológica). Pode trazer algumas linhas mais antigas: quem chama filtra.
function movsDesde_(ms) {
  return rowsSince_(sheet_(SHEETS.MOV), "timestamp", ms);
}
// Percorre uma folha de movimentos do fim para o princípio, em blocos. fn(obj) devolve true para parar.
// Devolve true se parou.
function movVarrerFolha_(sh, fn, maxLinhas) {
  const last = sh.getLastRow();
  if (last < 2) return false;
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const limite = maxLinhas && maxLinhas > 0 ? Math.max(2, last - maxLinhas + 1) : 2;
  const CH = 3000;
  for (let fim = last; fim >= limite; fim -= CH) {
    const ini = Math.max(limite, fim - CH + 1);
    const vals = sh.getRange(ini, 1, fim - ini + 1, lastCol).getValues();
    for (let i = vals.length - 1; i >= 0; i--) {
      const row = vals[i];
      if (row.join("") === "") continue;
      const o = {};
      for (let j = 0; j < headers.length; j++) o[headers[j]] = row[j];
      o._row = ini + i;
      if (fn(o)) return true;
    }
  }
  return false;
}
// comArquivo: depois de Movimentos, continua pelo arquivo (histórico e "requisitar de novo").
function movVarrerAtras_(fn, comArquivo, maxLinhas) {
  if (movVarrerFolha_(sheet_(SHEETS.MOV), fn, maxLinhas)) return;
  if (comArquivo) movVarrerFolha_(sheet_(SHEETS.MARQ), fn, maxLinhas);
}
function movBuscarPorId_(id) {
  let achado = null;
  movVarrerAtras_((m) => {
    if (m.id === id) {
      achado = m;
      return true;
    }
    return false;
  });
  return achado;
}
// Linhas de requisição ainda por devolver de (item, pessoa), por ordem da folha (como em api_profProlongar).
function movsAbertosDe_(itemId, pinHash) {
  if (!resumoAtivo_()) {
    const mine = movTodos_().filter(
      (m) => m.itemId === itemId && m.pinHash === pinHash,
    );
    let returned = 0;
    mine.forEach((m) => {
      if (m.tipo === "devolucao") returned += Number(m.quantidade) || 0;
    });
    const open = [];
    mine
      .filter((m) => m.tipo === "levantamento")
      .forEach((m) => {
        const q = Number(m.quantidade) || 0;
        if (returned >= q) {
          returned -= q;
          return;
        }
        returned = 0;
        open.push(m);
      });
    return open;
  }
  const p = resumoLer_().posse[itemId + "|" + pinHash];
  const qOpen = p ? p.pecas.reduce((t, x) => t + x.q, 0) : 0;
  if (qOpen <= 0) return [];
  const open = [];
  let acc = 0;
  movVarrerAtras_((m) => {
    if (
      m.itemId !== itemId ||
      m.pinHash !== pinHash ||
      m.tipo !== "levantamento"
    )
      return false;
    open.unshift(m);
    acc += Number(m.quantidade) || 0;
    return acc >= qOpen;
  });
  return open;
}
function posseDefinirPrazo_(itemId, pinHash, iso) {
  if (!resumoAtivo_()) return;
  try {
    const R = resumoLer_();
    const p = R.posse[itemId + "|" + pinHash];
    if (!p || !p.row) return;
    p.pecas.forEach((x) => {
      x.prazo = iso;
    });
    sheet_(SHEETS.RPOSSE)
      .getRange(p.row, 1, 1, 5)
      .setValues([
        [
          itemId,
          pinHash,
          p.pecas.reduce((t, x) => t + x.q, 0),
          JSON.stringify(p.pecas.map((x) => [x.q, x.prazo])),
          nowIso_(),
        ],
      ]);
  } catch (e) {
    resumoInvalidar_(String(e && e.message ? e.message : e));
  }
}

/* ---- escrita incremental ---- */
// Acrescenta uma linha a Movimentos e atualiza os resumos (chamar dentro do bloqueio de stock).
function movAppend_(linha) {
  sheet_(SHEETS.MOV).appendRow(linha);
  movInvalidar_();
  resumoAplicar_([movObjDeLinha_(linha)]);
}
function resumoAplicar_(novos) {
  if (!resumoAtivo_()) return false;
  try {
    const R = resumoLer_();
    const shS = sheet_(SHEETS.RSALDO),
      shP = sheet_(SHEETS.RPOSSE);
    const quando = nowIso_();
    const tocS = {},
      tocP = {},
      danos = [];
    novos.forEach((m) => {
      const q = Number(m.quantidade) || 0;
      const id = String(m.itemId);
      if (m.tipo === "devolucao" || m.tipo === "reposicao")
        R.saldo[id] = (R.saldo[id] || 0) + q;
      else R.saldo[id] = (R.saldo[id] || 0) - q;
      if (m.tipo === "reposicao") R.rep[id] = (R.rep[id] || 0) + q;
      else if (R.rep[id] === undefined) R.rep[id] = 0;
      tocS[id] = true;
      const key = id + "|" + m.pinHash;
      if (m.tipo === "levantamento") {
        const p = R.posse[key] || (R.posse[key] = { row: 0, pecas: [] });
        p.pecas.push({ q: q, prazo: m.prazo ? String(m.prazo) : "" });
        tocP[key] = true;
      } else if (m.tipo === "devolucao") {
        const p = R.posse[key];
        const tot = p ? p.pecas.reduce((t, x) => t + x.q, 0) : 0;
        if (!p || tot < q) throw new Error("devolucao_acima_da_posse");
        let r = q;
        const rest = [];
        p.pecas.forEach((pc) => {
          if (r >= pc.q) {
            r -= pc.q;
            return;
          }
          rest.push({ q: pc.q - r, prazo: pc.prazo });
          r = 0;
        });
        p.pecas = rest;
        tocP[key] = true;
        if (m.estado === "danificado") danos.push(m);
      }
    });
    Object.keys(tocS).forEach((id) => {
      const v = [id, R.saldo[id], R.rep[id] || 0, quando];
      if (R.rowS[id]) shS.getRange(R.rowS[id], 1, 1, 4).setValues([v]);
      else {
        shS.appendRow(v);
        R.nS++;
        R.rowS[id] = R.nS;
      }
    });
    Object.keys(tocP).forEach((k) => {
      const p = R.posse[k];
      const i = k.indexOf("|");
      const v = [
        k.slice(0, i),
        k.slice(i + 1),
        p.pecas.reduce((t, x) => t + x.q, 0),
        JSON.stringify(p.pecas.map((x) => [x.q, x.prazo])),
        quando,
      ];
      if (p.row) shP.getRange(p.row, 1, 1, 5).setValues([v]);
      else {
        shP.appendRow(v);
        R.nP++;
        p.row = R.nP;
      }
    });
    if (danos.length) {
      const shD = sheet_(SHEETS.RDANO);
      danos.forEach((m) => {
        const d = danoReg_(m);
        shD.appendRow(RES_DANO_COLS.map((c) => d[c]));
      });
      _resDanosMemo_ = null;
    }
    return true;
  } catch (e) {
    resumoInvalidar_(String(e && e.message ? e.message : e));
    return false;
  }
}
// Devolução que passou a "danificada" depois (api_reportDamageLater).
function resumoDanoAdd_(m) {
  if (!resumoAtivo_()) return;
  try {
    const d = danoReg_(m);
    sheet_(SHEETS.RDANO).appendRow(RES_DANO_COLS.map((c) => d[c]));
    _resDanosMemo_ = null;
  } catch (e) {
    resumoInvalidar_(String(e && e.message ? e.message : e));
  }
}

/* ---- reconstrução e verificação ---- */
function resumoEscrever_(nome, ncols, rows) {
  const sh = sheet_(nome);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, ncols).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, ncols).setValues(rows);
}
function resumoLinhasPosse_(posse, quando) {
  const rows = [];
  Object.keys(posse).forEach((k) => {
    const i = k.indexOf("|");
    const p = posse[k];
    rows.push([
      k.slice(0, i),
      k.slice(i + 1),
      p.reduce((t, x) => t + x.q, 0),
      JSON.stringify(p.map((x) => [x.q, x.prazo])),
      quando,
    ]);
  });
  return rows;
}
function resumoReconstruir_(motivo) {
  const r = withStockLock_(function () {
    movInvalidar_();
    _resMemo_ = null;
    _resDanosMemo_ = null;
    const movs = rowsToObjects_(sheet_(SHEETS.MOV));
    const c = resumoCalcular_(movs);
    const quando = nowIso_();
    setCfg_("resumoEstado", ""); // durante a escrita, quem ler usa o cálculo completo
    resumoEscrever_(
      SHEETS.RSALDO,
      4,
      Object.keys(c.saldo).map((id) => [
        id,
        c.saldo[id],
        c.rep[id] || 0,
        quando,
      ]),
    );
    const linhasP = resumoLinhasPosse_(c.posse, quando);
    resumoEscrever_(SHEETS.RPOSSE, 5, linhasP);
    resumoEscrever_(
      SHEETS.RDANO,
      RES_DANO_COLS.length,
      c.danos.map((d) => RES_DANO_COLS.map((k) => d[k])),
    );
    SpreadsheetApp.flush();
    setCfg_("resumoConstruidoEm", quando);
    setCfg_("resumoEstado", RES_VERSAO);
    return {
      ok: true,
      itens: Object.keys(c.saldo).length,
      posses: linhasP.length,
      danos: c.danos.length,
      movimentos: movs.length,
    };
  });
  if (r && r.ok)
    logNotification_(
      "sistema",
      "",
      "registado",
      "Resumos reconstruídos (" +
        (motivo || "manual") +
        "): " +
        r.itens +
        " itens, " +
        r.posses +
        " posses, " +
        r.danos +
        " danificados, " +
        r.movimentos +
        " movimentos.",
    );
  return r;
}
function resumoReconstruirSeAtivo_(motivo) {
  if (resumoAtivo_()) resumoReconstruir_(motivo);
  else {
    movInvalidar_();
    _resMemo_ = null;
    _resDanosMemo_ = null;
  }
}
// Compara os resumos guardados com o cálculo completo. Devolve { ok, diffs, zeros }.
function resumoVerificar_() {
  _resMemo_ = null;
  _resDanosMemo_ = null;
  const c = resumoCalcular_(rowsToObjects_(sheet_(SHEETS.MOV)));
  const R = resumoLer_();
  const diffs = [];
  const eq = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 1e-9;
  const ids = {};
  Object.keys(c.saldo).forEach((k) => (ids[k] = 1));
  Object.keys(R.saldo).forEach((k) => (ids[k] = 1));
  Object.keys(ids).forEach((k) => {
    if (!eq(c.saldo[k], R.saldo[k]))
      diffs.push(
        "saldo " +
          k +
          ": resumo " +
          (R.saldo[k] || 0) +
          " ≠ calculado " +
          (c.saldo[k] || 0),
      );
    if (!eq(c.rep[k], R.rep[k])) diffs.push("reposições " + k);
  });
  const ks = {};
  Object.keys(c.posse).forEach((k) => (ks[k] = 1));
  Object.keys(R.posse).forEach((k) => {
    if (R.posse[k].pecas.length) ks[k] = 1;
  });
  Object.keys(ks).forEach((k) => {
    const a = c.posse[k] || [],
      b = R.posse[k] ? R.posse[k].pecas : [];
    const igual =
      a.length === b.length &&
      a.every(
        (x, i) => eq(x.q, b[i].q) && String(x.prazo) === String(b[i].prazo),
      );
    if (!igual) diffs.push("posse " + k.slice(0, 8) + "…");
  });
  const dm = {};
  danosLista_().forEach((d) => (dm[d.movId] = 1));
  c.danos.forEach((d) => {
    if (!dm[d.movId])
      diffs.push("dano em falta " + String(d.movId).slice(0, 8));
    delete dm[d.movId];
  });
  Object.keys(dm).forEach((k) => diffs.push("dano a mais " + k.slice(0, 8)));
  let zeros = 0;
  Object.keys(R.posse).forEach((k) => {
    if (!R.posse[k].pecas.length) zeros++;
  });
  return { ok: diffs.length === 0, diffs: diffs, zeros: zeros };
}
// Corrida pelo gatilho de 10 min: constrói se não existir; verifica uma vez por dia (madrugada).
function resumoTick_(now) {
  if (String(getCfg_("arquivoFase") || "")) return "arquivo_em_curso";
  const p = localParts_(now);
  if (!resumoAtivo_()) {
    const r = resumoReconstruir_("automático (resumos inativos)");
    return r && r.ok ? "reconstruido" : "ocupado";
  }
  const hoje = dayKey_(p.day);
  if (
    p.min < 2 * 60 ||
    p.min >= 6 * 60 ||
    String(getCfg_("lastResumoVerif") || "") === hoje
  )
    return "";
  const r = withStockLock_(function () {
    return { v: resumoVerificar_() };
  });
  if (!r || !r.v) return "ocupado";
  setCfg_("lastResumoVerif", hoje);
  if (!r.v.ok) {
    const txt =
      "Os resumos de saldos divergiam do cálculo completo (" +
      r.v.diffs.length +
      " diferença(s)). Foram reconstruídos automaticamente. Ex.: " +
      r.v.diffs.slice(0, 3).join("; ");
    logNotification_("sistema", "", "erro", txt);
    const to = String(
      getCfg_("emailBugs") ||
        getCfg_("emailPedidos") ||
        getCfg_("emailStockBaixo") ||
        getCfg_("emailDanificado") ||
        "",
    ).trim();
    if (to)
      sendNotification_(
        "sistema",
        to,
        "⚠️ Resumos de saldos corrigidos — Inventário CTE",
        txt + "\n\n— Mensagem automática do Inventário CTE",
      );
    resumoReconstruir_("divergência detetada");
    return "divergiu";
  }
  if (r.v.zeros > 200) {
    resumoReconstruir_("compactação");
    return "compactado";
  }
  return "ok";
}
// Correr no editor de Apps Script (botão Executar) para (re)construir os resumos.
function reconstruirResumos() {
  const r = resumoReconstruir_("manual (editor)");
  return r && r.ok
    ? "Resumos reconstruídos: " +
        r.itens +
        " itens, " +
        r.posses +
        " posses, " +
        r.danos +
        " danificados (a partir de " +
        r.movimentos +
        " movimentos)."
    : "Não foi possível (sistema ocupado). Tenta outra vez.";
}
function verificarResumos() {
  const v = withStockLock_(function () {
    return resumoVerificar_();
  });
  return v && v.diffs
    ? v.ok
      ? "Resumos coincidem com o cálculo completo."
      : "DIVERGÊNCIAS (" +
        v.diffs.length +
        "): " +
        v.diffs.slice(0, 10).join(" | ")
    : "Sistema ocupado.";
}
function api_adminResumos(token, acao) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (acao === "reconstruir") {
    const r = resumoReconstruir_("manual (painel)");
    return r && r.ok
      ? Object.assign({ estado: "ativo" }, r)
      : { ok: false, error: "ocupado" };
  }
  if (acao === "verificar") {
    const v = withStockLock_(function () {
      return resumoVerificar_();
    });
    return v && v.diffs
      ? {
          ok: true,
          coincide: v.ok,
          diferencas: v.diffs.slice(0, 20),
          zeros: v.zeros,
        }
      : { ok: false, error: "ocupado" };
  }
  return {
    ok: true,
    estado: resumoAtivo_() ? "ativo" : "inativo",
    construidoEm: String(getCfg_("resumoConstruidoEm") || ""),
    ultimaVerificacao: String(getCfg_("lastResumoVerif") || ""),
  };
}

/* ---- índice de utilizadores (acelerador; reconstruível; invalidado a cada alteração) ---- */
function usersVer_() {
  const c = cache_();
  let v = c.get("uixv");
  if (!v) {
    v = String(Date.now());
    c.put("uixv", v, 21600);
  }
  return v;
}
function usersInvalidar_() {
  try {
    cache_().put(
      "uixv",
      String(Date.now()) + String(Math.floor(Math.random() * 1000)),
      21600,
    );
  } catch (e) {
    /* cache opcional */
  }
}
function userPorHash_(h) {
  h = String(h == null ? "" : h);
  if (!h) return null;
  let k = "";
  try {
    k = "uix_" + usersVer_() + "_" + h.slice(0, 40);
    const raw = cache_().get(k);
    if (raw) {
      const o = JSON.parse(raw);
      if (o && o.pinHash === h) return o;
    }
  } catch (e) {
    k = "";
  }
  const u = rowsToObjects_(sheet_(SHEETS.USER)).find((x) => x.pinHash === h);
  if (!u) return null;
  const o = {
    pinHash: u.pinHash,
    nome: u.nome,
    role: u.role,
    ativo: u.ativo === undefined ? "" : u.ativo,
    email: u.email || "",
  };
  if (k) {
    try {
      cache_().put(k, JSON.stringify(o), 600);
    } catch (e) {
      /* cache opcional */
    }
  }
  return o;
}

/* ---- API: movimentos com filtros no servidor e paginação ---- */
const MOV_PAG_MAX = 2000;
function movObjPublico_(m) {
  return {
    id: m.id,
    timestamp: m.timestamp,
    armarioId: m.armarioId,
    armarioNome: m.armarioNome,
    itemId: m.itemId,
    itemNome: m.itemNome,
    categoria: m.categoria,
    unidade: m.unidade,
    nomeUser: m.nomeUser,
    role: m.role,
    tipo: m.tipo,
    quantidade: Number(m.quantidade) || 0,
    estado: m.estado || "",
    danoFuncional: m.danoFuncional || "",
    danoComo: m.danoComo || "",
    danoOcorrencia: m.danoOcorrencia || "",
    prazo: m.prazo || "",
    danoMarcadoEm: m.danoMarcadoEm || "",
    devolucaoOrigem: m.devolucaoOrigem || "",
    nota: m.nota || "",
  };
}
// filtros: { q, de, ate (aaaa-mm-dd), armarioId, tipo, soDanificados }. cursor: nº da linha onde continuar (de "proximo").
function api_adminMovimentos(token, filtros, cursor, limite) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const f = filtros && typeof filtros === "object" ? filtros : {};
  const lim = Math.max(
    1,
    Math.min(MOV_PAG_MAX, Math.floor(Number(limite) || 100)),
  );
  const sh = f.arquivo ? sheet_(SHEETS.MARQ) : sheet_(SHEETS.MOV);
  const last = sh.getLastRow();
  if (last < 2) return { ok: true, linhas: [], proximo: null, completo: true };
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  let ini = 2,
    fim = last;
  const de = String(f.de || "").slice(0, 10),
    ate = String(f.ate || "").slice(0, 10);
  const iTs = headers.indexOf("timestamp");
  if ((de || ate) && iTs >= 0) {
    const ts = sh.getRange(2, iTs + 1, last - 1, 1).getValues();
    if (de) {
      ini = last + 1;
      for (let i = 0; i < ts.length; i++) {
        if (String(ts[i][0]) >= de) {
          ini = i + 2;
          break;
        }
      }
    }
    if (ate) {
      const hi = ate + "T23:59:59";
      fim = 1;
      for (let i = ts.length - 1; i >= 0; i--) {
        if (String(ts[i][0]) <= hi) {
          fim = i + 2;
          break;
        }
      }
    }
  }
  const cur = Math.floor(Number(cursor) || 0);
  if (cur >= 2) fim = Math.min(fim, cur);
  const q = String(f.q || "")
    .toLowerCase()
    .trim();
  const tipo = String(f.tipo || ""),
    cab = String(f.armarioId || ""),
    soDan = !!f.soDanificados;
  const ok = (m) => {
    if (cab && m.armarioId !== cab) return false;
    if (soDan && m.estado !== "danificado") return false;
    if (tipo && m.tipo !== tipo) return false;
    if (
      q &&
      (
        m.itemNome +
        " " +
        m.armarioNome +
        " " +
        m.nomeUser +
        " " +
        (m.danoComo || "") +
        " " +
        (m.danoOcorrencia || "")
      )
        .toLowerCase()
        .indexOf(q) === -1
    )
      return false;
    return true;
  };
  const out = [];
  let proximo = fim;
  const CH = Math.max(lim * 2, 500);
  let blocos = 0;
  while (proximo >= ini && out.length < lim && blocos < 30) {
    const from = Math.max(ini, proximo - CH + 1);
    const vals = sh.getRange(from, 1, proximo - from + 1, lastCol).getValues();
    blocos++;
    for (let i = vals.length - 1; i >= 0; i--) {
      const row = vals[i];
      proximo = from + i - 1;
      if (row.join("") === "") continue;
      const m = {};
      for (let j = 0; j < headers.length; j++) m[headers[j]] = row[j];
      if (!ok(m)) continue;
      out.push(movObjPublico_(m));
      if (out.length >= lim) break;
    }
  }
  return {
    ok: true,
    linhas: out,
    proximo: proximo >= ini ? proximo : null,
    completo: proximo < ini,
  };
}

// Agregados para os gráficos (meses = ["aaaa-mm", ...] por ordem; armarioId opcional).
function api_adminGraficos(token, meses, armarioId) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const ms = (Array.isArray(meses) ? meses : [])
    .map(String)
    .filter((x) => /^\d{4}-\d{2}$/.test(x))
    .slice(0, 36);
  if (!ms.length) return { ok: false, error: "meses_invalidos" };
  const first = ms[0],
    cab = String(armarioId || "");
  const lo = Date.parse(first + "-01T00:00:00Z") - 2 * 86400000;
  const movs = movsDesde_(lo).filter(
    (m) =>
      String(m.timestamp || "").slice(0, 7) >= first &&
      (!cab || m.armarioId === cab),
  );
  const idx = {};
  ms.forEach((k, i) => (idx[k] = i));
  const uso = ms.map(() => 0),
    dano = ms.map(() => 0);
  const porCab = {},
    equip = {},
    consU = {};
  movs.forEach((m) => {
    const i = idx[String(m.timestamp).slice(0, 7)];
    const isUso = m.tipo === "consumo" || m.tipo === "levantamento";
    if (isUso && i !== undefined) uso[i]++;
    if (m.estado === "danificado" && m.tipo === "devolucao" && i !== undefined)
      dano[i]++;
    if (isUso) {
      const n = m.armarioNome || "—";
      porCab[n] = (porCab[n] || 0) + 1;
    }
    if (m.tipo === "levantamento")
      equip[m.itemNome] = (equip[m.itemNome] || 0) + 1;
    if (m.tipo === "consumo") {
      const u = unitLabelServer_(m.unidade);
      const o = consU[u] || (consU[u] = {});
      o[m.itemNome] = (o[m.itemNome] || 0) + (Number(m.quantidade) || 0);
    }
  });
  const top = (o, n) =>
    Object.keys(o)
      .map((k) => ({ label: k, value: o[k] }))
      .sort((a, b) => b.value - a.value)
      .slice(0, n);

  const ocupacaoSalas = graficosOcupacaoSalas_(first);

  return {
    ok: true,
    meses: ms,
    uso: uso,
    dano: dano,
    porValencia: top(porCab, 12),
    equipamento: top(equip, 12),
    consumos: Object.keys(consU).map((u) => ({
      unidade: u,
      linhas: top(consU[u], 12),
    })),
    ocupacaoSalas: ocupacaoSalas,
  };
}

function graficosOcupacaoSalas_(firstYYYYMM) {
  const now = new Date();
  const nowMs = now.getTime();
  const partsIni = String(firstYYYYMM || "").split("-");
  const yr = Number(partsIni[0]) || now.getFullYear();
  const mo = (Number(partsIni[1]) || 1) - 1;
  const startDt = new Date(yr, mo, 1, 0, 0, 0, 0);
  const startMs = startDt.getTime();

  // Contar dias úteis no intervalo [startDt .. now] para estimar semanas de aulas
  let diasUteis = 0;
  const cur = new Date(startDt.getTime());
  while (cur.getTime() <= nowMs) {
    const dw = cur.getDay();
    if (dw >= 1 && dw <= 5) diasUteis++;
    cur.setDate(cur.getDate() + 1);
  }
  const semanas = Math.max(1, diasUteis / 5);

  const salas = rowsToObjects_(sheet_(SHEETS.SAL));
  const pcs = rowsToObjects_(sheet_(SHEETS.PC));
  const horarios = rowsToObjects_(sheet_(SHEETS.HORARIO)).map(horarioNorm_);
  const sessoes = rowsToObjects_(sheet_(SHEETS.SESSAO)).filter(
    (s) => String(s.inicio || "").slice(0, 7) >= firstYYYYMM,
  );
  const aberturas = rowsToObjects_(sheet_(SHEETS.ABERTURA)).filter(
    (a) => String(a.inicio || "").slice(0, 7) >= firstYYYYMM,
  );

  const salaMeta = {};
  salas.forEach((s) => {
    salaMeta[String(s.id)] = {
      id: String(s.id),
      nome: s.nome || String(s.id),
      pcsTotal: 0,
      pcsAtivos: 0,
      horasSemHor: 0,
      horasAbr: 0,
      aberturas: 0,
      sessoes: 0,
      horasUsadas: 0,
    };
  });
  pcs.forEach((c) => {
    const sid = String(c.salaId || "");
    if (!salaMeta[sid]) {
      salaMeta[sid] = {
        id: sid || "_sem_sala",
        nome: c.sala || "Sem sala",
        pcsTotal: 0,
        pcsAtivos: 0,
        horasSemHor: 0,
        horasAbr: 0,
        aberturas: 0,
        sessoes: 0,
        horasUsadas: 0,
      };
    }
    salaMeta[sid].pcsTotal++;
    if (String(c.estado || "ativo") !== "inativo") salaMeta[sid].pcsAtivos++;
  });
  horarios.forEach((h) => {
    if (h.invalido || !salaMeta[h.salaId]) return;
    const mi = pcHHMMToMin_(h.inicio),
      mf = pcHHMMToMin_(h.fim);
    if (mi !== null && mf !== null && mf > mi) {
      salaMeta[h.salaId].horasSemHor += (mf - mi) / 60;
    }
  });
  aberturas.forEach((a) => {
    const sid = String(a.salaId || "");
    if (!salaMeta[sid]) return;
    salaMeta[sid].aberturas++;
    const ti = a.inicio ? Date.parse(a.inicio) : NaN;
    const tf = (a.fimEfetivo || a.fimPrevisto)
      ? Date.parse(a.fimEfetivo || a.fimPrevisto)
      : NaN;
    if (!isNaN(ti) && !isNaN(tf) && tf > ti) {
      salaMeta[sid].horasAbr += Math.min(14, (tf - ti) / 3600000);
    }
  });

  const dowBuckets = [
    { dow: 1, label: "Seg", sessoes: 0, horas: 0 },
    { dow: 2, label: "Ter", sessoes: 0, horas: 0 },
    { dow: 3, label: "Qua", sessoes: 0, horas: 0 },
    { dow: 4, label: "Qui", sessoes: 0, horas: 0 },
    { dow: 5, label: "Sex", sessoes: 0, horas: 0 },
    { dow: 6, label: "Sáb/Dom", sessoes: 0, horas: 0 },
  ];
  const dayMap = {};
  const pcMap = {};
  let totalSessoes = 0;
  let totalHoras = 0;

  sessoes.forEach((s) => {
    const ti = s.inicio ? Date.parse(s.inicio) : NaN;
    if (isNaN(ti) || ti < startMs - 86400000) return;
    const tfRaw =
      String(s.estado) === "ativa"
        ? Math.min(nowMs, (s.fimPrevisto ? Date.parse(s.fimPrevisto) : nowMs) || nowMs)
        : (s.fim ? Date.parse(s.fim) : Date.parse(s.fimPrevisto));
    const tf = isNaN(tfRaw) ? ti : tfRaw;
    const hrs = Math.max(0, Math.min(24, (tf - ti) / 3600000));

    totalSessoes++;
    totalHoras += hrs;

    const sid = String(s.salaId || "_sem_sala");
    if (!salaMeta[sid]) {
      salaMeta[sid] = {
        id: sid,
        nome: s.salaNome || "Sem sala",
        pcsTotal: 1,
        pcsAtivos: 1,
        horasSemHor: 0,
        horasAbr: 0,
        aberturas: 0,
        sessoes: 0,
        horasUsadas: 0,
      };
    }
    salaMeta[sid].sessoes++;
    salaMeta[sid].horasUsadas += hrs;

    const pid = String(s.computadorId || s.computadorNome || "PC");
    if (!pcMap[pid]) {
      pcMap[pid] = {
        label:
          (s.computadorNome || pid) +
          (s.salaNome ? " (" + s.salaNome + ")" : ""),
        nome: s.computadorNome || pid,
        sala: s.salaNome || "",
        sessoes: 0,
        horas: 0,
      };
    }
    pcMap[pid].sessoes++;
    pcMap[pid].horas += hrs;

    const lp = localParts_(new Date(ti));
    const dbIdx = lp.dow >= 1 && lp.dow <= 5 ? lp.dow - 1 : 5;
    dowBuckets[dbIdx].sessoes++;
    dowBuckets[dbIdx].horas += hrs;

    if (!dayMap[lp.day]) dayMap[lp.day] = { data: lp.day, sessoes: 0, horas: 0 };
    dayMap[lp.day].sessoes++;
    dayMap[lp.day].horas += hrs;
  });

  const round1 = (x) => Math.round((Number(x) || 0) * 10) / 10;
  const porSala = Object.keys(salaMeta)
    .map((k) => {
      const m = salaMeta[k];
      const capSalaHoras = m.horasSemHor * semanas + m.horasAbr;
      const capPcHoras = capSalaHoras * Math.max(1, m.pcsAtivos);
      const taxa =
        capPcHoras > 0
          ? Math.min(100, round1((m.horasUsadas / capPcHoras) * 100))
          : null;
      return {
        id: m.id,
        nome: m.nome,
        pcsAtivos: m.pcsAtivos,
        aberturas: m.aberturas,
        sessoes: m.sessoes,
        horasUsadas: round1(m.horasUsadas),
        capacidadeHoras: round1(capPcHoras),
        taxaOcupacao: taxa,
      };
    })
    .filter((r) => r.sessoes > 0 || r.pcsAtivos > 0 || r.aberturas > 0)
    .sort((a, b) => b.horasUsadas - a.horasUsadas || b.sessoes - a.sessoes);

  const pcsMaisUsados = Object.keys(pcMap)
    .map((k) => ({
      label: pcMap[k].label,
      nome: pcMap[k].nome,
      sala: pcMap[k].sala,
      sessoes: pcMap[k].sessoes,
      value: round1(pcMap[k].horas),
    }))
    .sort((a, b) => b.value - a.value || b.sessoes - a.sessoes)
    .slice(0, 12);

  const datasPico = Object.keys(dayMap)
    .map((d) => ({
      data: d,
      sessoes: dayMap[d].sessoes,
      horas: round1(dayMap[d].horas),
    }))
    .sort((a, b) => b.sessoes - a.sessoes || b.horas - a.horas)
    .slice(0, 5);

  const diasSemana = dowBuckets.map((b) => ({
    label: b.label,
    sessoes: b.sessoes,
    horas: round1(b.horas),
  }));

  const topDia = diasSemana
    .slice()
    .sort((a, b) => b.sessoes - a.sessoes || b.horas - a.horas)[0];
  const topSala = porSala[0];

  return {
    resumo: {
      totalSessoes: totalSessoes,
      totalHoras: round1(totalHoras),
      totalAberturas: aberturas.length,
      salaMaisUsada:
        topSala && topSala.sessoes > 0 ? topSala.nome : "—",
      diaPico:
        topDia && topDia.sessoes > 0
          ? topDia.label + " (" + topDia.sessoes + " sessões)"
          : "—",
    },
    porSala: porSala,
    diasSemana: diasSemana,
    datasPico: datasPico,
    pcsMaisUsados: pcsMaisUsados,
  };
}

/* ---- diagnóstico de desempenho (só leitura; correr no editor de Apps Script) ----
 * Mede, no Google a sério, quanto demoram as ações principais com os dados reais. Não altera nada. */
function perfDiagnostico_() {
  const linhas = [];
  const medir = (nome, fn) => {
    const t = Date.now();
    let r = null,
      err = "";
    try {
      _ss_ = null;
      _sheetsReady_ = false;
      _sheetCache_ = {};
      _cfgMemo_ = null;
      _resMemo_ = null;
      _resDanosMemo_ = null;
      _movMemo_ = null;
      _arqBaseMemo_ = null;
      r = fn();
    } catch (e) {
      err = String(e && e.message ? e.message : e);
    }
    const ms = Date.now() - t;
    let kb = 0;
    try {
      kb = Math.round(JSON.stringify(r || {}).length / 1024);
    } catch (e) {
      /* ignora */
    }
    linhas.push(
      nome +
        ": " +
        ms +
        " ms" +
        (kb ? " · resposta " + kb + " KB" : "") +
        (err ? " · ERRO " + err : ""),
    );
  };
  const cab = rowsToObjects_(sheet_(SHEETS.CAB))[0];
  const users = rowsToObjects_(sheet_(SHEETS.USER));
  const aluno = users.find((u) => isUserActive_(u)) || users[0];
  const prof = users.find((u) => isUserActive_(u) && isProfRole_(u.role));
  const nMov = Math.max(0, sheet_(SHEETS.MOV).getLastRow() - 1);
  linhas.push(
    "Movimentos na folha: " +
      nMov +
      " · resumos " +
      (resumoAtivo_() ? "ATIVOS" : "INATIVOS (cálculo completo)"),
  );
  if (cab && aluno)
    medir("Abrir valência (api_getKioskData)", () =>
      api_getKioskData(cab.id, aluno.pinHash, false),
    );
  medir("Material por devolver (computeOutstanding_)", () =>
    computeOutstanding_(new Date()),
  );
  if (prof) {
    const tp = newId_();
    guardarDuravel_("prof_" + tp, prof.pinHash, 120);
    medir("Dados do professor (api_profData)", () => api_profData(tp));
    removerDuravel_("prof_" + tp);
  }
  const ta = newId_();
  guardarDuravel_("admin_" + ta, adminAuthVersion_(), 120);
  medir("Painel de administração (api_adminDashboard)", () =>
    api_adminDashboard(ta),
  );
  medir("Histórico: 100 mais recentes (api_adminMovimentos)", () =>
    api_adminMovimentos(ta, {}, null, 100),
  );
  const ms = lastMonthsServer_(6);
  medir("Gráficos, 6 meses (api_adminGraficos)", () =>
    api_adminGraficos(ta, ms, ""),
  );
  removerDuravel_("admin_" + ta);
  const txt = linhas.join("\n");
  console.log(txt);
  return txt;
}
function lastMonthsServer_(n) {
  const out = [],
    now = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(x.getFullYear() + "-" + ("0" + (x.getMonth() + 1)).slice(-2));
  }
  return out;
}

// Ordem canónica das posses: prazo mais antigo primeiro (sem prazo no fim), depois pela chave.
// Antes a ordem dependia da primeira requisição de sempre de cada par (item, pessoa); só afeta a ordem de listagem.
function posseOrdenar_(p) {
  const pm = (pecas) => {
    let m = "9999";
    pecas.forEach((x) => {
      if (x.prazo && x.prazo < m) m = x.prazo;
    });
    return m;
  };
  const ks = Object.keys(p).sort((a, b) => {
    const x = pm(p[a]),
      y = pm(p[b]);
    return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
  const o = {};
  ks.forEach((k) => {
    o[k] = p[k];
  });
  return o;
}

/* ===================== ARQUIVO DE MOVIMENTOS ANTIGOS =====================
 * SÓ por ação explícita do administrador (nunca automático), depois de uma cópia de segurança.
 * Move para a folha MovimentosArquivo os movimentos com mais de N anos que não afetam nada em aberto:
 *   - consumos e reposições antigos;
 *   - requisições/devoluções de um par (item, pessoa) quando TODAS são antigas, está tudo devolvido
 *     e nenhuma devolução foi danificada (esses pares ficam em Movimentos).
 * O efeito no saldo fica guardado na folha SaldoBase (derivada do arquivo), que entra no cálculo:
 *   saldo = existência inicial + SaldoBase + movimentos em Movimentos.
 * Um arquivo interrompido recupera-se sozinho (arquivoConcluir_): o que está no arquivo nunca fica em Movimentos. */
const ARQ_MIN_ANOS = 2;
const ARQ_MAX_ANOS = 10;
const ARQ_BLOCO = 5000;

function arquivoBase_() {
  if (_arqBaseMemo_) return _arqBaseMemo_;
  const v = sheet_(SHEETS.SBASE).getDataRange().getValues();
  const saldo = {},
    rep = {};
  for (let i = 1; i < v.length; i++) {
    const id = String(v[i][0]);
    if (!id) continue;
    saldo[id] = Number(v[i][1]) || 0;
    rep[id] = Number(v[i][2]) || 0;
  }
  _arqBaseMemo_ = { saldo: saldo, rep: rep };
  return _arqBaseMemo_;
}
// Refaz SaldoBase lendo o arquivo (3 colunas). Idempotente.
function arquivoBaseReconstruir_() {
  const sh = sheet_(SHEETS.MARQ);
  const last = sh.getLastRow();
  const saldo = {},
    rep = {};
  if (last >= 2) {
    const lastCol = Math.max(sh.getLastColumn(), 1);
    const h = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    const ci = h.indexOf("itemId") + 1,
      ct = h.indexOf("tipo") + 1,
      cq = h.indexOf("quantidade") + 1;
    const n = last - 1;
    const a = sh.getRange(2, ci, n, 1).getValues(),
      b = sh.getRange(2, ct, n, 1).getValues(),
      c = sh.getRange(2, cq, n, 1).getValues();
    for (let i = 0; i < n; i++) {
      const id = String(a[i][0]);
      if (!id) continue;
      const q = Number(c[i][0]) || 0;
      if (b[i][0] === "devolucao" || b[i][0] === "reposicao")
        saldo[id] = (saldo[id] || 0) + q;
      else saldo[id] = (saldo[id] || 0) - q;
      if (b[i][0] === "reposicao") rep[id] = (rep[id] || 0) + q;
    }
  }
  const quando = nowIso_();
  resumoEscrever_(
    SHEETS.SBASE,
    4,
    Object.keys(saldo).map((id) => [id, saldo[id], rep[id] || 0, quando]),
  );
  _arqBaseMemo_ = null;
}
function arquivoPlano_(movs, anos, agora) {
  const corte = new Date(agora.getTime());
  corte.setFullYear(corte.getFullYear() - anos);
  const corteIso = corte.toISOString();
  const pecas = remainingPieces_(movs);
  const bloqueadas = {};
  Object.keys(pecas).forEach((k) => {
    if (pecas[k].length) bloqueadas[k] = true; // ainda há material por devolver
  });
  const velho = (m) => {
    const t = String(m.timestamp || "");
    return !!t && !isNaN(Date.parse(t)) && t < corteIso;
  };
  movs.forEach((m) => {
    if (m.tipo !== "levantamento" && m.tipo !== "devolucao") return;
    if ((m.tipo === "devolucao" && m.estado === "danificado") || !velho(m))
      bloqueadas[m.itemId + "|" + m.pinHash] = true;
  });
  const arquivar = [],
    porTipo = {};
  movs.forEach((m) => {
    let ok = false;
    if (m.tipo === "consumo" || m.tipo === "reposicao") ok = velho(m);
    else if (m.tipo === "levantamento" || m.tipo === "devolucao")
      ok = velho(m) && !bloqueadas[m.itemId + "|" + m.pinHash];
    if (ok) {
      arquivar.push(m);
      porTipo[m.tipo] = (porTipo[m.tipo] || 0) + 1;
    }
  });
  return {
    corte: corteIso,
    arquivar: arquivar,
    porTipo: porTipo,
    paresBloqueados: Object.keys(bloqueadas).length,
  };
}
function arquivoEscreverBlocos_(sh, linha0, rows, ncols) {
  for (let o = 0; o < rows.length; o += ARQ_BLOCO) {
    const parte = rows.slice(o, o + ARQ_BLOCO);
    sh.getRange(linha0 + o, 1, parte.length, ncols).setValues(parte);
  }
}
// Reescreve Movimentos só com as linhas "kept" (uma escrita por bloco; depois limpa a cauda).
function arquivoReescreverMov_(sh, totalAntes, kept, ncols) {
  arquivoEscreverBlocos_(sh, 2, kept, ncols);
  if (totalAntes > kept.length)
    sh.getRange(
      kept.length + 2,
      1,
      totalAntes - kept.length,
      ncols,
    ).clearContent();
}
function arquivoLerMov_() {
  const sh = sheet_(SHEETS.MOV);
  const vals = sh.getDataRange().getValues();
  const header = vals[0] || [];
  return {
    sh: sh,
    vals: vals,
    header: header,
    ncols: header.length,
    idIdx: header.indexOf("id"),
  };
}
function arquivoExecutar_(anos) {
  setCfg_("arquivoFase", "em_curso:" + nowIso_());
  setCfg_("resumoEstado", ""); // durante a operação, quem ler usa o cálculo completo
  movInvalidar_();
  const L = arquivoLerMov_();
  const movs = [];
  for (let i = 1; i < L.vals.length; i++) {
    if (L.vals[i].join("") === "") continue;
    const o = {};
    L.header.forEach((h, j) => {
      o[h] = L.vals[i][j];
    });
    o._i = i;
    movs.push(o);
  }
  const plano = arquivoPlano_(movs, anos, new Date());
  if (!plano.arquivar.length) {
    setCfg_("arquivoFase", "");
    resumoReconstruir_("arquivo (nada a arquivar)");
    return { ok: true, arquivados: 0, restantes: movs.length };
  }
  // 1) copiar para o arquivo (ignora o que já lá estiver: seguro repetir)
  const arq = sheet_(SHEETS.MARQ);
  migrateAddCols_(arq, L.header);
  const arqHdr = arq
    .getRange(1, 1, 1, Math.max(arq.getLastColumn(), 1))
    .getValues()[0];
  const ultimo = arq.getLastRow();
  const existentes = {};
  if (ultimo >= 2) {
    const ci = arqHdr.indexOf("id") + 1;
    arq
      .getRange(2, ci, ultimo - 1, 1)
      .getValues()
      .forEach((r) => {
        if (r[0]) existentes[String(r[0])] = true;
      });
  }
  const novas = plano.arquivar
    .filter((m) => !existentes[String(m.id)])
    .map((m) => arqHdr.map((h) => (m[h] === undefined ? "" : m[h])));
  arquivoEscreverBlocos_(arq, ultimo + 1, novas, arqHdr.length);
  SpreadsheetApp.flush();
  if (arq.getLastRow() !== ultimo + novas.length)
    throw new Error("arquivo_nao_confirmado");
  // 2) tirar de Movimentos o que ficou arquivado
  const idArq = {};
  plano.arquivar.forEach((m) => {
    idArq[m._i] = true;
  });
  const kept = [];
  for (let i = 1; i < L.vals.length; i++) {
    if (L.vals[i].join("") === "" || idArq[i]) continue;
    kept.push(L.vals[i]);
  }
  arquivoReescreverMov_(L.sh, L.vals.length - 1, kept, L.ncols);
  SpreadsheetApp.flush();
  // 3) saldo base e resumos
  arquivoBaseReconstruir_();
  setCfg_("arquivoFase", "");
  setCfg_(
    "arquivoUltimo",
    JSON.stringify({
      quando: nowIso_(),
      anos: anos,
      arquivados: plano.arquivar.length,
      restantes: kept.length,
    }),
  );
  movInvalidar_();
  resumoReconstruir_("arquivo de movimentos");
  logNotification_(
    "sistema",
    "",
    "registado",
    "Arquivo de movimentos: " +
      plano.arquivar.length +
      " movimento(s) com mais de " +
      anos +
      " anos passaram para MovimentosArquivo; " +
      kept.length +
      " ficam em Movimentos.",
  );
  return {
    ok: true,
    arquivados: plano.arquivar.length,
    restantes: kept.length,
    porTipo: plano.porTipo,
    paresBloqueados: plano.paresBloqueados,
  };
}
// Recupera um arquivo interrompido: o que está no arquivo sai de Movimentos; refaz base e resumos.
function arquivoConcluir_() {
  const arq = sheet_(SHEETS.MARQ);
  const ultimo = arq.getLastRow();
  const ids = {};
  if (ultimo >= 2) {
    const h = arq
      .getRange(1, 1, 1, Math.max(arq.getLastColumn(), 1))
      .getValues()[0];
    arq
      .getRange(2, h.indexOf("id") + 1, ultimo - 1, 1)
      .getValues()
      .forEach((r) => {
        if (r[0]) ids[String(r[0])] = true;
      });
  }
  movInvalidar_();
  const L = arquivoLerMov_();
  const vistos = {},
    kept = [];
  let removidos = 0;
  for (let i = 1; i < L.vals.length; i++) {
    const row = L.vals[i];
    if (row.join("") === "") continue;
    const id = String(row[L.idIdx]);
    if (id && (ids[id] || vistos[id])) {
      removidos++;
      continue;
    }
    vistos[id] = true;
    kept.push(row);
  }
  if (removidos) {
    arquivoReescreverMov_(L.sh, L.vals.length - 1, kept, L.ncols);
    SpreadsheetApp.flush();
  }
  arquivoBaseReconstruir_();
  setCfg_("arquivoFase", "");
  movInvalidar_();
  resumoReconstruir_("arquivo concluído");
  return { ok: true, removidos: removidos };
}
function arquivoTick_(now) {
  const f = String(getCfg_("arquivoFase") || "");
  if (f.indexOf("em_curso:") !== 0) return "";
  const t = Date.parse(f.slice(9));
  if (!isNaN(t) && now.getTime() - t < 20 * 60000) return "a_decorrer";
  const r = withStockLock_(function () {
    return arquivoConcluir_();
  });
  logNotification_(
    "sistema",
    "",
    r && r.ok ? "registado" : "erro",
    "Arquivo interrompido: recuperação " +
      (r && r.ok
        ? "concluída (" + r.removidos + " linha(s) retirada(s) de Movimentos)."
        : "adiada (sistema ocupado)."),
  );
  return r && r.ok ? "recuperado" : "ocupado";
}
// acao: "estado" | "simular" | "executar" (confirmar = true) | "concluir"
function api_adminArquivo(token, acao, anos, confirmar) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const fase = String(getCfg_("arquivoFase") || "");
  if (acao === "estado" || !acao) {
    let ultimo = null;
    try {
      ultimo = JSON.parse(String(getCfg_("arquivoUltimo") || "null"));
    } catch (e) {
      ultimo = null;
    }
    return {
      ok: true,
      movimentos: Math.max(0, sheet_(SHEETS.MOV).getLastRow() - 1),
      arquivo: Math.max(0, sheet_(SHEETS.MARQ).getLastRow() - 1),
      emCurso: fase.indexOf("em_curso:") === 0,
      ultimo: ultimo,
      minAnos: ARQ_MIN_ANOS,
      maxAnos: ARQ_MAX_ANOS,
    };
  }
  if (acao === "concluir") {
    const r = withStockLock_(function () {
      return arquivoConcluir_();
    });
    return r && r.ok ? r : { ok: false, error: "ocupado" };
  }
  const a = Math.floor(Number(anos));
  if (!a || a < ARQ_MIN_ANOS || a > ARQ_MAX_ANOS)
    return { ok: false, error: "anos_invalidos" };
  if (acao === "simular") {
    const plano = arquivoPlano_(
      rowsToObjects_(sheet_(SHEETS.MOV)),
      a,
      new Date(),
    );
    return {
      ok: true,
      corte: plano.corte,
      arquivar: plano.arquivar.length,
      porTipo: plano.porTipo,
      paresBloqueados: plano.paresBloqueados,
      movimentos: Math.max(0, sheet_(SHEETS.MOV).getLastRow() - 1),
    };
  }
  if (acao === "executar") {
    if (confirmar !== true) return { ok: false, error: "sem_confirmacao" };
    if (fase.indexOf("em_curso:") === 0)
      return { ok: false, error: "arquivo_em_curso" };
    // cópia de segurança ANTES (fora do bloqueio, para não segurar os quiosques)
    const bk = doBackup_("antes do arquivo de movimentos");
    if (!bk.drive)
      return { ok: false, error: "copia_falhou", detalhe: bk.error };
    const r = withStockLock_(function () {
      try {
        return arquivoExecutar_(a);
      } catch (e) {
        logNotification_(
          "sistema",
          "",
          "erro",
          "Arquivo interrompido (" +
            String(e && e.message ? e.message : e).slice(0, 150) +
            "): será recuperado automaticamente.",
        );
        return {
          ok: false,
          error: "interrompido",
          detalhe: String(e && e.message ? e.message : e),
        };
      }
    });
    if (r && r.ok) r.copia = bk.name;
    return r && r.error ? r : r && r.ok ? r : { ok: false, error: "ocupado" };
  }
  return { ok: false, error: "acao_invalida" };
}

/* ===================== HORÁRIOS EDITÁVEIS E DIAS SEM AULAS (Definições) =====================
 * A folha HorarioSalas é a fonte única dos horários. O código só tem os horários de ARRANQUE
 * (PC_HORARIO_*), usados uma única vez na instalação e no botão "Repor horários de origem".
 * Todas as escritas: token de administração + bloqueio + apagar/editar sempre por id (nunca por nº de linha
 * vindo do cliente) + cache do módulo invalidada logo + registo em Avisos (tipo "horario"). */
const HORARIO_ETIQUETA_MAX = 60;
const HORARIO_IMPORT_MAX = 300;
const CAL_MAX_DIAS = 366;

function horarioLog_(txt) {
  try {
    logNotification_(
      "horario",
      "",
      "registado",
      "Administração: " + String(txt).slice(0, 450),
    );
  } catch (e) {
    /* o registo nunca impede a operação */
  }
}
function horarioResumoBloco_(salaNome, b) {
  return (
    (salaNome || "") +
    " · " +
    (DIAS_SEMANA[b.dia] || "dia " + b.dia) +
    " " +
    b.inicio +
    "–" +
    b.fim +
    " · " +
    b.tipo +
    (b.etiqueta ? " · " + b.etiqueta : "")
  );
}
function horarioSalaNomes_() {
  const m = {};
  rowsToObjects_(sheet_(SHEETS.SAL)).forEach((s) => {
    m[String(s.id)] = s.nome;
  });
  return m;
}
// Linha da folha -> objeto normalizado. "invalido" marca linhas que o motor ignora (para o admin as poder corrigir).
function horarioNorm_(r) {
  const ini = pcHHMMToMin_(r.inicio),
    fim = pcHHMMToMin_(r.fim);
  const dia = Number(r.diaSemana);
  const tipo = String(r.tipo || "");
  const ok =
    dia >= 1 &&
    dia <= 5 &&
    Math.floor(dia) === dia &&
    ini !== null &&
    fim !== null &&
    fim > ini &&
    (tipo === "aula" || tipo === "clube");
  return {
    id: String(r.id == null ? "" : r.id),
    salaId: String(r.salaId == null ? "" : r.salaId),
    dia: dia,
    inicio:
      ini === null ? String(r.inicio == null ? "" : r.inicio) : hhmm_(ini),
    fim: fim === null ? String(r.fim == null ? "" : r.fim) : hhmm_(fim),
    tipo: tipo,
    etiqueta: String(r.etiqueta == null ? "" : r.etiqueta),
    invalido: !ok,
    _row: r._row,
  };
}
function horarioPublico_(r) {
  return {
    id: r.id,
    salaId: r.salaId,
    dia: r.dia,
    inicio: r.inicio,
    fim: r.fim,
    tipo: r.tipo,
    etiqueta: r.etiqueta,
    invalido: !!r.invalido,
  };
}
// Preenche o "id" das linhas que ainda não têm (migração e linhas acrescentadas à mão). Devolve quantas preencheu.
function horarioPreencherIdsFolha_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const ci = headers.indexOf("id");
  if (ci < 0) return 0;
  const vals = sh.getRange(2, 1, last - 1, lastCol).getValues();
  const ids = [];
  let n = 0;
  for (let i = 0; i < vals.length; i++) {
    const vazia = vals[i].join("") === "";
    const atual = vals[i][ci];
    if (!vazia && (atual === "" || atual === null || atual === undefined)) {
      ids.push([Utilities.getUuid()]);
      n++;
    } else ids.push([atual]);
  }
  if (n) sh.getRange(2, ci + 1, last - 1, 1).setValues(ids);
  return n;
}
// Folha + cabeçalhos + linhas normalizadas (com ids garantidos). Chamar dentro do bloqueio.
function horarioFolha_() {
  const sh = sheet_(SHEETS.HORARIO);
  migrateAddCols_(sh, ["id"]);
  horarioPreencherIdsFolha_(sh);
  const headers = sh
    .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
    .getValues()[0];
  const rows = rowsToObjects_(sh).map(horarioNorm_);
  return { sh: sh, headers: headers, rows: rows };
}
// Acrescenta blocos (já validados) no fim, escrevendo as horas como TEXTO "HH:MM".
function horarioAcrescentar_(st, blocos) {
  if (!blocos.length) return;
  const sh = st.sh,
    h = st.headers;
  const rows = blocos.map((b) =>
    h.map((k) => {
      if (k === "salaId") return b.salaId;
      if (k === "diaSemana") return b.dia;
      if (k === "inicio") return b.inicio;
      if (k === "fim") return b.fim;
      if (k === "tipo") return b.tipo;
      if (k === "etiqueta") return b.etiqueta;
      if (k === "id") return b.id;
      return "";
    }),
  );
  const start = Math.max(sh.getLastRow() + 1, 2);
  ["inicio", "fim"].forEach((k) => {
    const c = h.indexOf(k);
    if (c >= 0) sh.getRange(start, c + 1, rows.length, 1).setNumberFormat("@");
  });
  sh.getRange(start, 1, rows.length, h.length).setValues(rows);
}
function horarioAtualizar_(st, linha, b) {
  const sh = st.sh,
    h = st.headers;
  const set = (k, v, texto) => {
    const c = h.indexOf(k) + 1;
    if (c < 1) return;
    const cell = sh.getRange(linha._row, c);
    if (texto) cell.setNumberFormat("@");
    cell.setValue(v);
  };
  set("salaId", b.salaId);
  set("diaSemana", b.dia);
  set("inicio", b.inicio, true);
  set("fim", b.fim, true);
  set("tipo", b.tipo);
  set("etiqueta", b.etiqueta);
}
function horarioFim_() {
  SpreadsheetApp.flush();
  pcCtxInvalidar_(); // efeito imediato: o posto e a mesa já leem o horário novo
}
function horarioValidar_(b, salas) {
  b = b || {};
  const sala = salas.find(
    (s) => String(s.id) === String(b.salaId == null ? "" : b.salaId),
  );
  if (!sala) return { error: "sala_invalida" };
  const dia = Number(b.dia);
  if (!(dia >= 1 && dia <= 5 && Math.floor(dia) === dia))
    return { error: "dia_invalido" };
  const re = /^\d{1,2}:\d{2}$/;
  const ti = String(b.inicio == null ? "" : b.inicio).trim(),
    tf = String(b.fim == null ? "" : b.fim).trim();
  const ini = re.test(ti) ? pcHHMMToMin_(ti) : null,
    fim = re.test(tf) ? pcHHMMToMin_(tf) : null;
  if (ini === null || fim === null) return { error: "hora_invalida" };
  if (fim <= ini) return { error: "fim_antes_inicio" };
  const tipo = String(b.tipo || "");
  if (tipo !== "aula" && tipo !== "clube") return { error: "tipo_invalido" };
  const et = String(b.etiqueta == null ? "" : b.etiqueta)
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (et.length > HORARIO_ETIQUETA_MAX) return { error: "etiqueta_longa" };
  return {
    bloco: {
      salaId: String(sala.id),
      salaNome: sala.nome,
      dia: dia,
      inicio: hhmm_(ini),
      fim: hhmm_(fim),
      tipo: tipo,
      etiqueta: safeText_(et, HORARIO_ETIQUETA_MAX),
    },
  };
}
// Duplicado exato (sala, dia, horas e tipo iguais) bloqueia; sobreposição do mesmo tipo só avisa.
function horarioConflitos_(lista, b, ignoreId) {
  let duplicado = false;
  const sobrepostos = [];
  const ini = pcHHMMToMin_(b.inicio),
    fim = pcHHMMToMin_(b.fim);
  lista.forEach((r) => {
    if (
      r.invalido ||
      (ignoreId && r.id === ignoreId) ||
      r.salaId !== b.salaId ||
      r.dia !== b.dia
    )
      return;
    const ri = pcHHMMToMin_(r.inicio),
      rf = pcHHMMToMin_(r.fim);
    if (r.tipo === b.tipo && ri === ini && rf === fim) {
      duplicado = true;
      return;
    }
    if (r.tipo === b.tipo && ini < rf && ri < fim) sobrepostos.push(r);
  });
  return { duplicado: duplicado, sobrepostos: sobrepostos };
}
function horarioAvisoTexto_(r) {
  return (
    "Sobrepõe-se a " +
    (r.etiqueta ? "«" + r.etiqueta + "» " : "") +
    "(" +
    r.inicio +
    "–" +
    r.fim +
    "), do mesmo tipo."
  );
}
function horarioOrigemDeSala_(sala) {
  const n = normName_(sala && sala.nome);
  return (
    PC_SALAS_CONFIG.find((c) => c.chaves.some((k) => normName_(k) === n)) ||
    null
  );
}
function horarioFundir_(atuais, candidatos) {
  const novos = [];
  let ignorados = 0;
  candidatos.forEach((b) => {
    const c = horarioConflitos_(atuais.concat(novos), b, "");
    if (c.duplicado) {
      ignorados++;
      return;
    }
    novos.push(Object.assign({}, b, { id: newId_() }));
  });
  return { novos: novos, ignorados: ignorados };
}

function api_adminHorariosLer(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const salas = rowsToObjects_(sheet_(SHEETS.SAL))
    .map((s) => ({ id: s.id, nome: s.nome }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
  let rows = rowsToObjects_(sheet_(SHEETS.HORARIO)).map(horarioNorm_);
  if (rows.some((r) => !r.id)) {
    const st = withStockLock_(horarioFolha_);
    if (!st || !st.rows) return { ok: false, error: "ocupado" };
    rows = st.rows;
  }
  rows.sort(
    (a, b) =>
      String(a.salaId).localeCompare(String(b.salaId)) ||
      a.dia - b.dia ||
      String(a.inicio).localeCompare(String(b.inicio)),
  );
  return {
    ok: true,
    salas: salas,
    blocos: rows.map(horarioPublico_),
    escola: {
      inicio: hhmm_(SCHOOL.start),
      fim: hhmm_(SCHOOL.end),
      aula: SCHOOL.lesson,
      meia: SCHOOL.half,
      intervalo: SCHOOL.brk,
    },
    origem: salas.filter((s) => !!horarioOrigemDeSala_(s)).map((s) => s.id),
  };
}

// Cria ou edita um bloco. "editar:true" exige que o id exista; sem "editar", um id já existente é atualizado (pedido repetido).
function api_adminHorarioGuardar(token, b) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const salas = rowsToObjects_(sheet_(SHEETS.SAL));
  const v = horarioValidar_(b, salas);
  if (v.error) return { ok: false, error: v.error };
  const bl = v.bloco;
  const r = withStockLock_(function () {
    const st = horarioFolha_();
    const idPedido = String((b && b.id) || "");
    const existente = idPedido ? st.rows.find((x) => x.id === idPedido) : null;
    if (b && b.editar && !existente)
      return { ok: false, error: "nao_encontrado" };
    const c = horarioConflitos_(st.rows, bl, existente ? existente.id : "");
    if (c.duplicado) return { ok: false, error: "duplicado" };
    let id;
    if (existente) {
      id = existente.id;
      horarioAtualizar_(st, existente, bl);
    } else {
      id = pickId_(idPedido, st.rows).id;
      horarioAcrescentar_(st, [Object.assign({}, bl, { id: id })]);
    }
    horarioFim_();
    return {
      ok: true,
      id: id,
      editado: !!existente,
      bloco: {
        id: id,
        salaId: bl.salaId,
        dia: bl.dia,
        inicio: bl.inicio,
        fim: bl.fim,
        tipo: bl.tipo,
        etiqueta: bl.etiqueta,
        invalido: false,
      },
      avisos: c.sobrepostos.map(horarioAvisoTexto_),
    };
  });
  if (r && r.ok)
    horarioLog_(
      (r.editado ? "editou" : "criou") +
        " bloco: " +
        horarioResumoBloco_(bl.salaNome, bl),
    );
  return r;
}

function api_adminHorarioApagar(token, ids) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const lista = (Array.isArray(ids) ? ids : [ids])
    .map((x) => String(x == null ? "" : x))
    .filter(Boolean);
  if (!lista.length || lista.length > 500)
    return { ok: false, error: "lista_vazia" };
  const set = {};
  lista.forEach((i) => {
    set[i] = true;
  });
  const nomes = horarioSalaNomes_();
  const r = withStockLock_(function () {
    const st = horarioFolha_();
    const del = st.rows.filter((x) => set[x.id]);
    if (del.length) {
      deleteRowsOf_(st.sh, del);
      horarioFim_();
    }
    return { ok: true, removidos: del.length, del: del };
  });
  if (r && r.ok && r.del.length) {
    horarioLog_(
      "apagou " +
        r.del.length +
        " bloco(s): " +
        r.del
          .slice(0, 4)
          .map((x) => horarioResumoBloco_(nomes[x.salaId], x))
          .join(" | "),
    );
  }
  return r && r.ok ? { ok: true, removidos: r.removidos } : r;
}

// o = { modo:'sala', salaOrigem, salaDestino, substituir } ou { modo:'dia', salaOrigem, diaOrigem, diasDestino:[1..5], substituir }
function api_adminHorarioCopiar(token, o) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  o = o || {};
  const salas = rowsToObjects_(sheet_(SHEETS.SAL));
  const so = salas.find((s) => String(s.id) === String(o.salaOrigem || ""));
  if (!so) return { ok: false, error: "sala_invalida" };
  const substituir = o.substituir === true;
  let sd = null,
    dias = [],
    diaOrigem = 0;
  if (o.modo === "sala") {
    sd = salas.find((s) => String(s.id) === String(o.salaDestino || ""));
    if (!sd) return { ok: false, error: "sala_invalida" };
    if (String(sd.id) === String(so.id))
      return { ok: false, error: "mesma_sala" };
  } else if (o.modo === "dia") {
    diaOrigem = Number(o.diaOrigem);
    if (
      !(diaOrigem >= 1 && diaOrigem <= 5 && Math.floor(diaOrigem) === diaOrigem)
    )
      return { ok: false, error: "dia_invalido" };
    const vistos = {};
    (Array.isArray(o.diasDestino) ? o.diasDestino : []).forEach((d) => {
      d = Number(d);
      if (
        d >= 1 &&
        d <= 5 &&
        Math.floor(d) === d &&
        d !== diaOrigem &&
        !vistos[d]
      ) {
        vistos[d] = true;
        dias.push(d);
      }
    });
    if (!dias.length) return { ok: false, error: "sem_destino" };
    sd = so;
  } else return { ok: false, error: "modo_invalido" };

  const r = withStockLock_(function () {
    const st = horarioFolha_();
    let candidatos = [];
    let apagar = [];
    if (o.modo === "sala") {
      const orig = st.rows.filter(
        (x) => x.salaId === String(so.id) && !x.invalido,
      );
      candidatos = orig.map((x) => ({
        salaId: String(sd.id),
        dia: x.dia,
        inicio: x.inicio,
        fim: x.fim,
        tipo: x.tipo,
        etiqueta: x.etiqueta,
      }));
      if (substituir)
        apagar = st.rows.filter((x) => x.salaId === String(sd.id));
    } else {
      const orig = st.rows.filter(
        (x) => x.salaId === String(so.id) && x.dia === diaOrigem && !x.invalido,
      );
      dias.forEach((d) => {
        orig.forEach((x) =>
          candidatos.push({
            salaId: String(so.id),
            dia: d,
            inicio: x.inicio,
            fim: x.fim,
            tipo: x.tipo,
            etiqueta: x.etiqueta,
          }),
        );
      });
      if (substituir)
        apagar = st.rows.filter(
          (x) => x.salaId === String(so.id) && dias.indexOf(x.dia) !== -1,
        );
    }
    if (!candidatos.length) return { ok: false, error: "nada_a_copiar" }; // nunca apaga o destino sem ter o que pôr no lugar
    const apagarIds = {};
    apagar.forEach((x) => {
      apagarIds[x.id] = true;
    });
    const atuais = st.rows.filter((x) => !apagarIds[x.id]);
    const f = horarioFundir_(atuais, candidatos);
    if (apagar.length) deleteRowsOf_(st.sh, apagar);
    horarioAcrescentar_(st, f.novos);
    horarioFim_();
    return {
      ok: true,
      criados: f.novos.length,
      ignorados: f.ignorados,
      removidos: apagar.length,
    };
  });
  if (r && r.ok) {
    horarioLog_(
      o.modo === "sala"
        ? "copiou o horário de " +
            so.nome +
            " para " +
            sd.nome +
            " (" +
            r.criados +
            " criados, " +
            r.ignorados +
            " repetidos ignorados, " +
            r.removidos +
            " removidos)"
        : "copiou " +
            (DIAS_SEMANA[diaOrigem] || "") +
            " de " +
            so.nome +
            " para " +
            dias.map((d) => DIAS_SEMANA[d]).join(", ") +
            " (" +
            r.criados +
            " criados, " +
            r.removidos +
            " removidos)",
    );
  }
  return r;
}

// lista = [{salaId?, dia, inicio, fim, tipo, etiqueta}] (aceita uma sala fixa ou blocos com salaId próprio).
function api_adminHorarioImportar(token, salaId, lista, substituir) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (!Array.isArray(lista) || !lista.length)
    return { ok: false, error: "lista_vazia" };
  if (lista.length > HORARIO_IMPORT_MAX)
    return { ok: false, error: "lista_grande" };
  const salas = rowsToObjects_(sheet_(SHEETS.SAL));
  const salaMap = {};
  salas.forEach((s) => {
    salaMap[String(s.id)] = s;
  });
  const defSala = salaMap[String(salaId || "")] || null;
  const subst = substituir === true;
  const r = withStockLock_(function () {
    const st = horarioFolha_();
    const targetSalas = {};
    if (defSala) targetSalas[String(defSala.id)] = true;
    lista.forEach((it) => {
      const sid = String((it && it.salaId) || (defSala && defSala.id) || "");
      if (salaMap[sid]) targetSalas[sid] = true;
    });
    if (!Object.keys(targetSalas).length)
      return { ok: false, error: "sala_invalida" };

    const atuais = subst
      ? st.rows.filter((x) => !targetSalas[String(x.salaId)])
      : st.rows;
    const novos = [];
    const results = [];
    lista.forEach((it, i) => {
      const sid = String((it && it.salaId) || (defSala && defSala.id) || "");
      const v = horarioValidar_(
        Object.assign({}, it && typeof it === "object" ? it : {}, {
          salaId: sid,
        }),
        salas,
      );
      if (v.error) {
        results.push({ indice: i, estado: "ignorado", motivo: v.error });
        return;
      }
      const c = horarioConflitos_(atuais.concat(novos), v.bloco, "");
      if (c.duplicado) {
        results.push({ indice: i, estado: "ignorado", motivo: "duplicado" });
        return;
      }
      novos.push(Object.assign({}, v.bloco, { id: newId_() }));
      results.push({
        indice: i,
        estado: "criado",
        aviso: c.sobrepostos.length ? horarioAvisoTexto_(c.sobrepostos[0]) : "",
      });
    });
    if (!novos.length)
      return { ok: false, error: "nada_a_importar", results: results };
    let removidos = 0;
    if (subst) {
      const salasSubst = {};
      novos.forEach((b) => {
        salasSubst[String(b.salaId)] = true;
      });
      if (defSala) salasSubst[String(defSala.id)] = true;
      const del = st.rows.filter((x) => salasSubst[String(x.salaId)]);
      removidos = del.length;
      if (del.length) deleteRowsOf_(st.sh, del);
    }
    horarioAcrescentar_(st, novos);
    horarioFim_();
    const nomesSalas = Object.keys(targetSalas)
      .map((id) => (salaMap[id] ? salaMap[id].nome : id))
      .join(", ");
    return {
      ok: true,
      criados: novos.length,
      ignorados: lista.length - novos.length,
      removidos: removidos,
      salasNome: nomesSalas,
      results: results,
    };
  });
  if (r && r.ok)
    horarioLog_(
      "importou " +
        r.criados +
        " bloco(s) para " +
        (r.salasNome || (defSala ? defSala.nome : "salas")) +
        (subst ? " (substituindo " + r.removidos + ")" : "") +
        ", " +
        r.ignorados +
        " ignorado(s)",
    );
  return r;
}

// Substitui os blocos de UMA sala pelos de arranque. Só por ação explícita (confirmar === true).
function api_adminHorarioRepor(token, salaId, confirmar) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  if (confirmar !== true) return { ok: false, error: "sem_confirmacao" };
  const sala = rowsToObjects_(sheet_(SHEETS.SAL)).find(
    (s) => String(s.id) === String(salaId || ""),
  );
  if (!sala) return { ok: false, error: "sala_invalida" };
  const origem = horarioOrigemDeSala_(sala);
  if (!origem) return { ok: false, error: "sem_origem" };
  const r = withStockLock_(function () {
    const st = horarioFolha_();
    const del = st.rows.filter((x) => x.salaId === String(sala.id));
    const cand = origem.horario.map((b) => ({
      salaId: String(sala.id),
      dia: b[0],
      inicio: b[1],
      fim: b[2],
      tipo: b[3],
      etiqueta: b[4],
    }));
    const f = horarioFundir_([], cand);
    if (del.length) deleteRowsOf_(st.sh, del);
    horarioAcrescentar_(st, f.novos);
    horarioFim_();
    return { ok: true, removidos: del.length, criados: f.novos.length };
  });
  if (r && r.ok)
    horarioLog_(
      "repôs os horários de origem de " +
        sala.nome +
        " (" +
        r.removidos +
        " removidos, " +
        r.criados +
        " criados)",
    );
  return r;
}

/* ---- dias sem aulas (folha CalendarioSalas) ---- */
function calDataTexto_(v) {
  if (Object.prototype.toString.call(v) === "[object Date]")
    return Utilities.formatDate(v, tz_(), "yyyy-MM-dd");
  return String(v == null ? "" : v)
    .trim()
    .slice(0, 10);
}
function calDataValida_(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return false;
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}
function calDiasEntre_(de, ate) {
  const out = [];
  const a = de.split("-").map(Number),
    b = ate.split("-").map(Number);
  let t = Date.UTC(a[0], a[1] - 1, a[2]);
  const fim = Date.UTC(b[0], b[1] - 1, b[2]);
  while (t <= fim && out.length <= CAL_MAX_DIAS) {
    const d = new Date(t);
    out.push(
      d.getUTCFullYear() +
        "-" +
        pad2_(d.getUTCMonth() + 1) +
        "-" +
        pad2_(d.getUTCDate()),
    );
    t += 86400000;
  }
  return out;
}
function calNorm_(r) {
  return {
    id: String(r.id == null ? "" : r.id),
    data: calDataTexto_(r.data),
    salaId: String(r.salaId == null ? "" : r.salaId),
    motivo: String(r.motivo == null ? "" : r.motivo),
    tipo: String(r.tipo || ""),
    _row: r._row,
  };
}
function api_adminCalendarioLer(token) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const nomes = horarioSalaNomes_();
  const salas = Object.keys(nomes)
    .map((id) => ({ id: id, nome: nomes[id] }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome)));
  const dias = rowsToObjects_(sheet_(SHEETS.CAL))
    .map(calNorm_)
    .filter((d) => d.id && calDataValida_(d.data))
    .sort(
      (a, b) =>
        a.data.localeCompare(b.data) ||
        String(a.salaId).localeCompare(String(b.salaId)),
    )
    .map((d) => ({
      id: d.id,
      data: d.data,
      salaId: d.salaId,
      sala: d.salaId ? nomes[d.salaId] || "(sala eliminada)" : "",
      motivo: d.motivo,
      tipo: d.tipo,
    }));
  return {
    ok: true,
    salas: salas,
    dias: dias,
    hoje: localParts_(new Date()).day,
  };
}
// d = { de, ate (opcional), salaId ('' = todas), motivo, tipo:'sem_aulas' }. Um dia por linha; repetidos são ignorados.
function api_adminCalendarioGuardar(token, d) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  d = d || {};
  if (String(d.tipo || "sem_aulas") !== "sem_aulas")
    return { ok: false, error: "tipo_nao_suportado" };
  const de = String(d.de || "").trim();
  const ate = String(d.ate || "").trim() || de;
  if (!calDataValida_(de) || !calDataValida_(ate) || ate < de)
    return { ok: false, error: "datas_invalidas" };
  const dias = calDiasEntre_(de, ate);
  if (dias.length > CAL_MAX_DIAS)
    return { ok: false, error: "intervalo_grande" };
  const motivo = safeText_(
    String(d.motivo == null ? "" : d.motivo).replace(/[\r\n]+/g, " "),
    100,
  );
  if (!motivo.trim()) return { ok: false, error: "motivo_em_falta" };
  const nomes = horarioSalaNomes_();
  const salaId = String(d.salaId || "").trim();
  if (salaId && !nomes[salaId]) return { ok: false, error: "sala_invalida" };
  const r = withStockLock_(function () {
    const sh = sheet_(SHEETS.CAL);
    migrateAddCols_(sh, ["id", "data", "salaId", "motivo", "tipo", "criadoEm"]);
    const headers = sh
      .getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1))
      .getValues()[0];
    const existentes = {};
    rowsToObjects_(sh)
      .map(calNorm_)
      .forEach((x) => {
        existentes[x.data + "|" + x.salaId + "|" + x.tipo] = true;
      });
    const novos = [];
    let ignorados = 0;
    dias.forEach((dia) => {
      if (existentes[dia + "|" + salaId + "|sem_aulas"]) {
        ignorados++;
        return;
      }
      novos.push({
        id: newId_(),
        data: dia,
        salaId: salaId,
        motivo: motivo,
        tipo: "sem_aulas",
        criadoEm: nowIso_(),
      });
    });
    if (novos.length) {
      const start = Math.max(sh.getLastRow() + 1, 2);
      const cData = headers.indexOf("data");
      if (cData >= 0)
        sh.getRange(start, cData + 1, novos.length, 1).setNumberFormat("@"); // texto: senão o Sheets converte em data
      sh.getRange(start, 1, novos.length, headers.length).setValues(
        novos.map((n) => headers.map((k) => (n[k] === undefined ? "" : n[k]))),
      );
      horarioFim_();
    }
    return {
      ok: true,
      criados: novos.length,
      ignorados: ignorados,
      dias: novos.map((n) => ({
        id: n.id,
        data: n.data,
        salaId: n.salaId,
        sala: salaId ? nomes[salaId] : "",
        motivo: n.motivo,
        tipo: n.tipo,
      })),
    };
  });
  if (r && r.ok && r.criados)
    horarioLog_(
      "marcou " +
        r.criados +
        " dia(s) sem aulas (" +
        de +
        (ate !== de ? " a " + ate : "") +
        ", " +
        (salaId ? nomes[salaId] : "todas as salas") +
        "): " +
        motivo,
    );
  return r;
}
function api_adminCalendarioApagar(token, ids) {
  if (!checkAdmin_(token)) return { ok: false, error: "sessao_invalida" };
  const lista = (Array.isArray(ids) ? ids : [ids])
    .map((x) => String(x == null ? "" : x))
    .filter(Boolean);
  if (!lista.length || lista.length > 500)
    return { ok: false, error: "lista_vazia" };
  const set = {};
  lista.forEach((i) => {
    set[i] = true;
  });
  const nomes = horarioSalaNomes_();
  const r = withStockLock_(function () {
    const sh = sheet_(SHEETS.CAL);
    const del = rowsToObjects_(sh)
      .map(calNorm_)
      .filter((x) => set[x.id]);
    if (del.length) {
      deleteRowsOf_(sh, del);
      horarioFim_();
    }
    return { ok: true, removidos: del.length, del: del };
  });
  if (r && r.ok && r.del.length)
    horarioLog_(
      "apagou " +
        r.del.length +
        " dia(s) sem aulas: " +
        r.del
          .slice(0, 5)
          .map(
            (x) =>
              x.data +
              " (" +
              (x.salaId ? nomes[x.salaId] || "sala" : "todas") +
              ")",
          )
          .join(", "),
    );
  return r && r.ok ? { ok: true, removidos: r.removidos } : r;
}