// Roda na conta da Epic Games (accounts.epicgames.com/account/* e
// www.epicgames.com/account/*; em 04/12 a página de compras era
// accounts.epicgames.com/account/transactions/purchases). Na página de
// transações aparece o botão "Levar pra Já Zerei", e a janelinha do ícone
// também consegue mandar começar. Copia o histórico de pedidos de QUEM ESTÁ
// LOGADO, com a sessão que a pessoa já tem aberta, e nada mais.
//
// Quem entende os pedidos é o site (src/features/importar/epic.ts): aqui só
// tem o trabalho braçal de copiar. Se a Epic mudar o formato, o conserto sai
// no site, sem versão nova da extensão.
//
// Ninguém conferiu o formato de verdade ainda (04/12, falta conta pra testar).
// O caminho principal é o endereço JSON que a própria página usa pra listar os
// pedidos, de página em página (nextPageToken). Se ele falhar, a extensão lê a
// tabela que está na tela. A cópia leva um diagnóstico curto (páginas,
// pedidos, nomes dos campos), sem dado pessoal, pra gente entender o formato.
(function () {
  "use strict";

  var HISTORY_PATH = "/account/v2/payment/ajaxGetOrderHistory";
  // 04/12 (num teste): a leitura parou na página 11 de uma conta com muito
  // mais. Agora vai até a lista acabar de verdade: o teto só existe pra não
  // girar pra sempre (nenhuma conta real chega lá), e se o JSON parar antes
  // do fim, a extensão lê a tela também e junta as duas.
  var MAX_PAGES = 5000;     // trava de segurança; passou disso, avisa (cappedLists)
  var PAUSE_MS = 600;       // pausa entre páginas (sem pressa: evita o "429")
  var MAX_SHOW_MORE = 1500; // cliques em "Mostrar mais" / "Próxima" na leitura da tela
  var PARTIAL_EVERY = 5;    // a cada 5 páginas, guarda o que já leu (aba fechada no meio)
  var MAX_TEXT = 300000;    // texto da tabela, no máximo
  // Campos que nunca saem da página da Epic: dado pessoal, de pagamento ou de
  // identificação do pedido. O site não precisa de nenhum deles.
  var PRIVATE_KEY = /e-?mail|address|endere|billing|phone|telefone|card|cart[aã]o|payment.?(method|instrument|account)|instrument|^ip$|ip.?address|tax.?id|^vat|vat.?(id|number)|cpf|document|first.?name|last.?name|full.?name|account.?id|identity|^user|customer|order.?id|transaction.?id|receipt|invoice|recibo|nota.?fiscal/i;

  var state = "idle"; // idle | busy | done
  var retryBtn = null;

  // "Ler de novo" (04/12): apaga a cópia guardada e copia de novo.
  function restart() {
    if (state === "busy") return;
    chrome.storage.local.remove(JZ_COPY_KEY, function () { state = "idle"; start(); });
  }
  var root, launcher, panel, title, status, bar, openLink;

  function onTransactions() {
    return /\/account\/transactions/.test(location.pathname);
  }

  // A janelinha do ícone pergunta o estado e pode mandar começar.
  chrome.runtime.onMessage.addListener(function (msg, _sender, reply) {
    if (!msg) return;
    // A Epic só deixa abrir /account/ com login: se a página abriu, tem alguém logado.
    if (msg.type === "jz-status") reply({ loggedIn: true, username: displayName, state: state, site: "Epic Games" });
    if (msg.type === "jz-start") {
      if (state === "idle") start();
      reply({ ok: true });
    }
    if (msg.type === "jz-restart") {
      if (state !== "busy") restart();
      reply({ ok: true });
    }
  });

  // Cópia esquecida há mais de 2 h (a pessoa nunca importou): apaga.
  chrome.storage.local.get(JZ_COPY_KEY, function (data) {
    if (data && data[JZ_COPY_KEY] && jzCopyIsStale(data[JZ_COPY_KEY])) chrome.storage.local.remove(JZ_COPY_KEY);
  });

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function tagged(step, message) {
    var err = new Error(message);
    err.jzStep = step;
    return err;
  }

  // ── Leitura pelo JSON ───────────────────────────────────────────────────

  // Uma página do histórico, com nova tentativa se a Epic recusar (pressa,
  // 429, rede). 401/403 ou tela de login = sessão caiu.
  async function getJson(url) {
    var waits = [0, 2000, 5000, 10000, 20000];
    var lastErr = null;
    for (var i = 0; i < waits.length; i++) {
      if (waits[i]) await sleep(waits[i]);
      var res;
      try {
        res = await fetch(url, { credentials: "include", headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" } });
      } catch (err) {
        lastErr = err;
        continue;
      }
      if (res.status === 401 || res.status === 403) throw tagged("login", "HTTP " + res.status);
      if (res.redirected && /\/id\/login|\/login/i.test(res.url)) throw tagged("login", "foi pra tela de login");
      if (res.status === 404 || res.status === 400) throw tagged("format", "HTTP " + res.status);
      if (!res.ok) { lastErr = new Error("HTTP " + res.status); continue; }
      var text = await res.text();
      try {
        return JSON.parse(text);
      } catch (e) {
        // 04/12: em accounts.epicgames.com o endereço devolve a própria página
        // (HTML com "Sign in" no menu). Não é sessão caída: lê a tabela.
        throw tagged("format", "não veio JSON");
      }
    }
    throw tagged("site", lastErr && lastErr.message ? lastErr.message : "não respondeu");
  }

  var LIST_KEYS = ["orders", "orderHistory", "transactions", "results", "items", "data"];

  function findOrders(data, depth) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== "object" || depth > 2) return null;
    for (var i = 0; i < LIST_KEYS.length; i++) {
      if (Array.isArray(data[LIST_KEYS[i]])) return data[LIST_KEYS[i]];
    }
    for (var j = 0; j < LIST_KEYS.length; j++) {
      var inner = data[LIST_KEYS[j]];
      if (inner && typeof inner === "object") {
        var found = findOrders(inner, (depth || 0) + 1);
        if (found) return found;
      }
    }
    return null;
  }

  function nextToken(data, depth) {
    if (!data || typeof data !== "object" || depth > 2) return null;
    var keys = ["nextPageToken", "nextToken", "next_page_token", "nextCursor", "cursor"];
    for (var i = 0; i < keys.length; i++) {
      var v = data[keys[i]];
      if ((typeof v === "string" && v) || typeof v === "number") return String(v);
    }
    var nested = [data.paging, data.pagination, data.data];
    for (var j = 0; j < nested.length; j++) {
      var t = nextToken(nested[j], (depth || 0) + 1);
      if (t) return t;
    }
    return null;
  }

  // ── Valor das compras (08/12) ───────────────────────────────────────────
  // O preço nunca sai da página da Epic: cada valor vira "Pago" ou "Grátis"
  // aqui mesmo. A Já Zerei só precisa saber se o jogo foi comprado ou pego de
  // graça. Nos campos de preço do JSON, o número vira 1 (pago) ou 0 (grátis).
  var MONEY = /-?\s*(?:r\$|us\$|\$|€|£|¥)\s*-?\s*\d[\d.,]*|-?\s*\d[\d.,]*\s*(?:r\$|brl|usd|eur|gbp)\b/gi;
  var MONEY_KEY = /amount|price|pre[cç]o|total|^value$|valor|discount|desconto|^fmt|formatted|display|tax|imposto|cost|custo/i;

  function moneyWord(text) {
    return /[1-9]/.test(text) ? "Pago" : "Grátis";
  }

  // Troca cada valor do texto por "Pago"/"Grátis", separado por `sep`.
  function maskMoney(text, sep) {
    return String(text).replace(MONEY, function (m) { return sep + moneyWord(m) + sep; });
  }

  // Copia o pedido sem os campos pessoais e sem valores, com tamanho limitado.
  function scrub(value, depth, money) {
    if (value == null || typeof value === "boolean") return value;
    if (typeof value === "number") return money ? (value === 0 ? 0 : 1) : value;
    if (typeof value === "string") {
      var t = value.length > 300 ? value.slice(0, 300) : value;
      // Campo de preço com número ("R$ 47,49", "4749"): só pago ou grátis.
      if (money && /\d/.test(t)) return moneyWord(t);
      return t.replace(MONEY, function (m) { return " - " + moneyWord(m); }).replace(/\s+/g, " ").trim();
    }
    if (depth >= 4) return null;
    if (Array.isArray(value)) return value.slice(0, 60).map(function (v) { return scrub(v, depth + 1, money); });
    if (typeof value === "object") {
      var out = {};
      Object.keys(value).slice(0, 60).forEach(function (k) {
        if (!PRIVATE_KEY.test(k)) out[k] = scrub(value[k], depth + 1, money || MONEY_KEY.test(k));
      });
      return out;
    }
    return null;
  }

  // ── Diagnóstico (só contagens e nomes de campos) ────────────────────────
  var diag;

  function tally(map, value) {
    if (typeof value !== "string" || !value || value.length > 40) return;
    if (Object.keys(map).length >= 12 && !(value in map)) return;
    map[value] = (map[value] || 0) + 1;
  }

  function shapeOf(v) {
    if (typeof v === "number") return "número";
    if (typeof v === "string") return v.replace(/\d/g, "#").slice(0, 20);
    if (v && typeof v === "object") return "objeto: " + Object.keys(v).slice(0, 6).join(",");
    return null;
  }

  function itemsOf(order) {
    var keys = ["items", "lineItems", "line_items", "orderItems", "products", "offers", "entries"];
    for (var i = 0; i < keys.length; i++) if (Array.isArray(order[keys[i]])) return order[keys[i]];
    return [];
  }

  function noteOrders(list, data) {
    if (!diag.responseKeys) diag.responseKeys = data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data).slice(0, 20) : [];
    list.forEach(function (o) {
      if (!o || typeof o !== "object") return;
      if (!diag.orderKeys) diag.orderKeys = Object.keys(o).filter(function (k) { return !PRIVATE_KEY.test(k); }).slice(0, 30);
      tally(diag.orderTypes, o.orderType || o.type);
      tally(diag.statuses, o.orderStatus || o.status);
      var total = o.presentmentTotal !== undefined ? o.presentmentTotal : o.total;
      var shape = shapeOf(total);
      if (shape && diag.totalShapes.indexOf(shape) === -1 && diag.totalShapes.length < 6) diag.totalShapes.push(shape);
      itemsOf(o).forEach(function (it) {
        if (!it || typeof it !== "object") return;
        if (!diag.itemKeys) diag.itemKeys = Object.keys(it).filter(function (k) { return !PRIVATE_KEY.test(k); }).slice(0, 30);
        tally(diag.itemTypes, it.offerType || it.type || it.itemType);
      });
    });
  }

  // Um número de total que a Epic mande junto (se mandar), pra saber se acabou.
  function totalOf(data) {
    if (!data || typeof data !== "object") return null;
    var keys = ["total", "totalCount", "total_count", "totalOrders", "totalItems", "totalResults", "count"];
    for (var i = 0; i < keys.length; i++) {
      var v = Number(data[keys[i]]);
      if (Number.isFinite(v) && v > 0) return { key: keys[i], value: v };
    }
    return null;
  }

  async function readHistory(onPage, onPartial) {
    var orders = [];
    var token = "";
    var seen = {};
    var locale = document.documentElement.lang || "pt-BR";
    for (var page = 0; page < MAX_PAGES; page++) {
      var url = location.origin + HISTORY_PATH + "?sortDir=DESC&sortBy=DATE&nextPageToken=" + encodeURIComponent(token) + "&locale=" + encodeURIComponent(locale);
      var data;
      try {
        data = await getJson(url);
      } catch (err) {
        if (page === 0) throw err;
        // Parou no meio: fica o que já veio; a tela completa o resto.
        diag.stoppedBy = "error";
        diag.jsonError = err && err.message ? String(err.message).slice(0, 80) : "erro";
        diag.stoppedAtPage = page + 1;
        return orders;
      }
      diag.pages = page + 1;
      var list = findOrders(data, 0);
      if (!list) {
        if (page === 0) throw tagged("format", "sem lista de pedidos");
        diag.stoppedBy = "format";
        diag.stoppedAtPage = page + 1;
        return orders;
      }
      noteOrders(list, data);
      if (page === 0) diag.firstPageSize = list.length;
      diag.lastPageSize = list.length;
      diag.lastResponseKeys = data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data).slice(0, 20) : [];
      var total = totalOf(data);
      if (total) diag.total = total;
      list.forEach(function (o) { orders.push(scrub(o, 0, false)); });
      diag.orders = orders.length;
      onPage(page + 1, orders.length);
      if (onPartial && (page + 1) % PARTIAL_EVERY === 0) await onPartial(orders);
      var next = nextToken(data, 0);
      diag.lastHadToken = !!next;
      if (!next || list.length === 0) { diag.stoppedBy = "end"; return orders; }
      if (seen[next]) { diag.stoppedBy = "repeat"; return orders; }
      seen[next] = true;
      token = next;
      await sleep(PAUSE_MS);
    }
    diag.stoppedBy = "limit"; // ainda tinha página: o site avisa
    return orders;
  }

  // ── Nome de exibição da Epic (0.7.4, 05/12) ─────────────────────────────
  // "A extensão deve botar o nome da Epic pra galera adicionar no perfil."
  // A ajuda da Epic diz que o nome fica no campo "Display name" das
  // configurações da conta. Ninguém conferiu numa conta de verdade ainda, então
  // a extensão tenta, nesta ordem, sem nunca mandar nada pra fora da Epic:
  //   1. a própria página: campo "Display name" ou elemento com displayName;
  //   2. a página de configurações (/account/personal), na mesma sessão;
  //   3. o endereço JSON das configurações antigas (/account/v2/personal/ajaxGet).
  // Nos dados embutidos só vale "displayName" perto de "accountId" ou "email"
  // (é a conta, não um jogo). Do e-mail e do id, nada é guardado: só o nome.
  // Não achou: fica null e a Já Zerei não mostra nada.
  var NAME_OK = /^[\p{L}\p{N}_\-. ]{3,16}$/u;
  var NAME_LABEL = /^(display ?name|nome de exibi[cç][aã]o|nome p[uú]blico)$/i;
  var NAME_ATTR = '[data-testid*="display-name" i], [data-testid*="displayname" i], [class*="displayName" i], [class*="display-name" i], [id*="displayName" i]';
  var NAME_INPUT = 'input[name="displayName" i], input[id="displayName" i], input[name*="display_name" i], input[autocomplete="nickname"]';
  var NAME_IN_DATA = /"(?:accountId|epicAccountId|email)"(?:[^{}]|\{[^{}]*\}){0,400}?"displayName"\s*:\s*(?:\{\s*"value"\s*:\s*)?"([^"\\]{3,40})"|"displayName"\s*:\s*(?:\{\s*"value"\s*:\s*)?"([^"\\]{3,40})"\}?(?:[^{}]|\{[^{}]*\}){0,400}?"(?:accountId|epicAccountId|email)"/;
  var displayName = null;

  function okName(v) {
    if (typeof v !== "string") return null;
    v = v.replace(/\s+/g, " ").trim();
    return NAME_OK.test(v) ? v : null;
  }

  function nameFromData(text) {
    var m = NAME_IN_DATA.exec(String(text || ""));
    return m ? okName(m[1] || m[2]) : null;
  }

  function nameFromDoc(doc, live) {
    // Campo do formulário de configurações.
    var inputs = doc.querySelectorAll(NAME_INPUT);
    for (var i = 0; i < inputs.length; i++) {
      var v = okName(inputs[i].value || inputs[i].getAttribute("value"));
      if (v) return v;
    }
    // O rótulo "Display name" e o que vem logo depois dele.
    var labels = doc.querySelectorAll("label, dt, span, p, div, h3, h4");
    for (var j = 0; j < labels.length && j < 4000; j++) {
      var el = labels[j];
      if (live && mine(el)) continue;
      var txt = (el.textContent || "").replace(/s+/g, " ").trim();
      if (txt.length > 30 || !NAME_LABEL.test(txt)) continue;
      var target = el.getAttribute("for") && doc.getElementById(el.getAttribute("for"));
      if (target && okName(target.value)) return okName(target.value);
      var box = el.parentElement;
      for (var up = 0; up < 3 && box; up++, box = box.parentElement) {
        var input = box.querySelector("input");
        if (input && okName(input.value)) return okName(input.value);
        var parts = String(box.innerText || box.textContent || "").split(/\n+/).map(function (t) { return t.trim(); }).filter(Boolean);
        var at = parts.findIndex(function (t) { return NAME_LABEL.test(t); });
        if (at >= 0 && okName(parts[at + 1])) return okName(parts[at + 1]);
      }
    }
    // Elemento marcado como displayName (menu da conta, por exemplo).
    var marked = doc.querySelectorAll(NAME_ATTR);
    for (var k = 0; k < marked.length; k++) {
      if (live && mine(marked[k])) continue;
      var first = String(marked[k].innerText || marked[k].textContent || "").split(/\n+/)[0];
      if (okName(first)) return okName(first);
    }
    // Dados que a página traz embutidos.
    var scripts = doc.querySelectorAll("script:not([src])");
    for (var s = 0; s < scripts.length; s++) {
      var fromData = nameFromData(scripts[s].textContent);
      if (fromData) return fromData;
    }
    return null;
  }

  async function fetchText(url) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 6000);
    try {
      var res = await fetch(url, { credentials: "include", signal: ctrl.signal, headers: { Accept: "text/html,application/json" } });
      if (!res.ok || (res.redirected && /\/login/i.test(res.url))) return null;
      return await res.text();
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function readDisplayName() {
    try {
      var here = nameFromDoc(document, true);
      if (here) { diag.nameFrom = "página"; return here; }
      var html = await fetchText(location.origin + "/account/personal");
      if (html) {
        var parsed = new DOMParser().parseFromString(html, "text/html");
        var fromSettings = nameFromDoc(parsed, false) || nameFromData(html);
        if (fromSettings) { diag.nameFrom = "configurações"; return fromSettings; }
      }
      var json = await fetchText(location.origin + "/account/v2/personal/ajaxGet");
      var fromJson = json && nameFromData(json);
      if (fromJson) { diag.nameFrom = "json"; return fromJson; }
    } catch (e) {
      console.warn("[Já Zerei] nome da Epic:", e);
    }
    diag.nameFrom = null;
    return null;
  }

  // ── Leitura pela tabela da tela (se o JSON falhar) ──────────────────────

  function mine(el) {
    return root && root.contains(el);
  }

  function countRows() {
    return document.querySelectorAll("table tr, [role='row']").length;
  }

  function findShowMore() {
    var re = /^(mostrar mais|carregar mais|ver mais|show more|load more|see more|view more)$/i;
    var els = document.querySelectorAll("button, a, [role='button']");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (mine(el) || el.disabled) continue;
      if (re.test((el.innerText || el.textContent || "").replace(/\s+/g, " ").trim())) return el;
    }
    return null;
  }

  // Cada linha da tabela vira uma linha de texto, com as células separadas
  // por tab; cada linha de texto dentro da célula vira uma célula.
  function tableText() {
    var lines = [];
    var rows = document.querySelectorAll("table tr, [role='row']");
    rows.forEach(function (tr) {
      if (mine(tr)) return;
      var cells = tr.querySelectorAll("td, th, [role='cell'], [role='gridcell'], [role='columnheader']");
      var texts = [];
      (cells.length ? Array.prototype.slice.call(cells) : [tr]).forEach(function (c) {
        maskMoney(String(c.innerText || ""), "\n").split(/\n+/).forEach(function (t) {
          t = t.replace(/\s+/g, " ").trim();
          if (t) texts.push(t);
        });
      });
      if (texts.length) lines.push(texts.join("\t"));
    });
    if (lines.length === 0) {
      // Sem tabela: o texto da área principal da página, linha por linha.
      var main = document.querySelector("main") || document.body;
      if (root) root.style.display = "none"; // o painel não entra no texto
      lines = String(main.innerText || "").split(/\n+/).map(function (t) {
        return maskMoney(t, "\t").replace(/ *\t[\s\t]*/g, "\t").replace(/^\t+|\t+$/g, "").replace(/ +/g, " ").trim();
      }).filter(Boolean);
      if (root) root.style.display = "";
    }
    diag.domRows = lines.length;
    return lines.join("\n").slice(0, MAX_TEXT);
  }

  // ── Compras pela tela (04/12, layout de accounts.epicgames.com) ─────────
  // A lista de compras não é <table>: cada compra é um bloco com a data
  // ("May 17, 2026"), "Purchased" + o nome, o preço ("- R$0.00") e a loja.
  // A extensão acha cada compra pelo conteúdo: o menor bloco que tem uma data
  // e um preço. Assim não depende das classes da Epic.

  var MONTHS = "(?:jan|fev|feb|mar|abr|apr|mai|may|jun|jul|ago|aug|set|sep|out|oct|nov|dez|dec)[a-zç]*\\.?";
  var DATE_TEXT = new RegExp(
    "(?:\\d{1,2}\\s+(?:de\\s+)?)?" + MONTHS + "(?:\\s+(?:de\\s+)?\\d{1,2},?)?\\s+(?:de\\s+)?\\d{4}" +
      "|\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b",
    "i"
  );
  var PRICE_TEXT = /(?:r\$|us\$|\$|€|£|¥)\s*-?\s*\d|\d[\d.,]*\s*(?:r\$|brl|usd|eur)\b|^\s*-?\s*(?:free|gr[aá]tis|gratuito)\s*$/i;
  // Pedaço de data quebrado em duas linhas: "May 17," + "2026".
  var DATE_HEAD = new RegExp("^(?:\\d{1,2}\\s+(?:de\\s+)?)?" + MONTHS + "(?:\\s+(?:de\\s+)?\\d{1,2})?,?$", "i");

  function purchaseRows() {
    var scope = document.querySelector("main") || document.body;
    var walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    var rows = [];
    while (walker.nextNode()) {
      var el = walker.currentNode.parentElement;
      if (!el || mine(el) || !PRICE_TEXT.test(walker.currentNode.nodeValue || "")) continue;
      // Sobe até o menor bloco que também tem uma data: é a compra.
      var cur = el;
      for (var up = 0; up < 10 && cur && cur !== scope; up++) {
        if (DATE_TEXT.test(cur.innerText || "")) {
          if (rows.indexOf(cur) === -1) rows.push(cur);
          break;
        }
        cur = cur.parentElement;
      }
    }
    // Se um bloco achado tem outro achado dentro, fica o de dentro.
    return rows.filter(function (r) {
      return !rows.some(function (o) { return o !== r && r.contains(o); });
    });
  }

  // Detalhe de compra aberta (setinha): número do pedido, forma de pagamento,
  // cartão e e-mail nunca saem da página.
  var PRIVATE_TEXT = /\b(order id|order number|id do pedido|n[uú]mero do pedido|transaction id|id da transa[cç][aã]o|payment method|forma de pagamento|m[eé]todo de pagamento|invoice|receipt|recibo|nota fiscal|billing|cobran[cç]a)\b|[•∙●]|\*{2,}|\S+@\S+\.\S+/i;

  // Uma compra vira uma linha de texto, com as partes separadas por tab.
  function rowLine(row) {
    var parts = maskMoney(String(row.innerText || ""), "\n").split(/\n+/).map(function (t) { return t.replace(/\s+/g, " ").trim(); }).filter(function (t) { return t && !PRIVATE_TEXT.test(t); });
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (DATE_HEAD.test(p) && /^\d{4}$/.test(parts[i + 1] || "")) { p = p + " " + parts[i + 1]; i++; }
      else if (/^epic games$/i.test(p) && /^store$/i.test(parts[i + 1] || "")) { p = "Epic Games Store"; i++; }
      out.push(p);
    }
    return out.join("\t");
  }

  function findNextPage() {
    var els = document.querySelectorAll("button, a, [role='button']");
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (mine(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
      var label = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
      var text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      if (/^(next|next page|pr[oó]xim[ao]|pr[oó]xima p[aá]gina|›|»|>)$/i.test(text) || /^(next|next page|pr[oó]xim[ao]( p[aá]gina)?)$/i.test(label)) return el;
    }
    return null;
  }

  // Lê as compras, abrindo "Mostrar mais" ou passando "Próxima" até acabar.
  async function readPurchases(onStep) {
    var lines = [];
    var seen = {};
    function collect() {
      var added = 0;
      purchaseRows().forEach(function (r) {
        var line = rowLine(r);
        if (line && !seen[line]) { seen[line] = true; lines.push(line); added++; }
      });
      return added;
    }
    collect();
    diag.domPages = 1;
    for (var i = 0; i < MAX_SHOW_MORE; i++) {
      var more = findShowMore();
      var next = more ? null : findNextPage();
      var btn = more || next;
      if (!btn) break;
      btn.click();
      var added = 0;
      for (var w = 0; w < 4 && added === 0; w++) {
        await sleep(w === 0 ? 900 : 1200);
        added = collect();
      }
      if (added === 0) break;
      diag.domPages++;
      onStep(lines.length);
    }
    diag.domMode = "compras";
    return lines;
  }

  async function readTable(onStep) {
    // Layout de compras (accounts.epicgames.com): blocos com data e preço.
    var purchases = await readPurchases(onStep);
    if (purchases.length > 0) {
      diag.domRows = purchases.length;
      return purchases.join("\n").slice(0, MAX_TEXT);
    }
    // Senão, a tabela de antes (ou o texto da página).
    diag.domMode = "tabela";
    for (var i = 0; i < MAX_SHOW_MORE; i++) {
      var btn = findShowMore();
      if (!btn) break;
      var before = countRows();
      btn.click();
      await sleep(1200);
      if (countRows() <= before) {
        await sleep(1800);
        if (countRows() <= before) break;
      }
      onStep(countRows());
    }
    return tableText();
  }

  // ── Interface (a mesma do Backloggd, backloggd.css) ─────────────────────

  function mount() {
    if (root) return;
    var art = chrome.runtime.getURL("icons/mico-caixa.png");
    var logo = chrome.runtime.getURL("icons/jazerei.svg");
    root = document.createElement("div");
    root.className = "jz-import";
    root.innerHTML =
      '<div class="jz-import__launcher">' +
      '<button type="button" class="jz-import__btn" title="Copia os seus jogos da Epic pra Já Zerei">' +
      '<img class="jz-import__mico" alt="" src="' + art + '">' +
      '<span class="jz-import__btn-text"><strong>Levar pra Já Zerei</strong>' +
      "<small>Sua biblioteca da Epic</small></span></button>" +
      '<button type="button" class="jz-import__hide" title="Esconder" aria-label="Esconder">×</button></div>' +
      '<div class="jz-import__panel" hidden>' +
      '<img class="jz-import__mico" alt="" src="' + art + '">' +
      '<div class="jz-import__body"><strong class="jz-import__title">Copiando seus jogos…</strong>' +
      '<span class="jz-import__status">Começando</span>' +
      '<div class="jz-import__bar"><i></i></div>' +
      '<ul class="jz-import__steps"><li data-kind="orders">Jogos</li></ul>' +
      '<a class="jz-import__open" target="_blank" rel="noopener" hidden>Abrir na <img alt="Já Zerei" src="' + logo + '"></a>' +
    '<button type="button" class="jz-import__retry" hidden title="Apaga a cópia e lê tudo de novo">↻ Ler de novo</button></div></div>';
    document.body.appendChild(root);
    launcher = root.querySelector(".jz-import__launcher");
    panel = root.querySelector(".jz-import__panel");
    title = root.querySelector(".jz-import__title");
    status = root.querySelector(".jz-import__status");
    bar = root.querySelector(".jz-import__bar i");
    openLink = root.querySelector(".jz-import__open");
    retryBtn = root.querySelector(".jz-import__retry");
    retryBtn.addEventListener("click", function () { restart(); });
    openLink.href = JZ_IMPORT_URL.replace("origem=backloggd", "origem=epic");
    root.querySelector(".jz-import__hide").addEventListener("click", function () { launcher.hidden = true; });
    root.querySelector(".jz-import__btn").addEventListener("click", function () { start(); });
  }

  function show(text, progress) {
    status.textContent = text;
    if (typeof progress === "number") bar.style.width = Math.max(4, Math.min(100, progress)) + "%";
  }

  function mark(cls) {
    var li = root.querySelector('.jz-import__steps li[data-kind="orders"]');
    if (li) li.className = cls;
  }

  async function start() {
    if (state !== "idle") return;
    mount();
    root.style.display = "";
    state = "busy";
    diag = { orderTypes: {}, statuses: {}, itemTypes: {}, totalShapes: [], pages: 0, orders: 0, stoppedBy: null, jsonError: null };
    launcher.hidden = true;
    panel.hidden = false;
    if (retryBtn) retryBtn.hidden = true;
    panel.classList.remove("is-done");
    openLink.hidden = true;
    title.textContent = "Copiando seus jogos…";
    mark("is-doing");
    var started = Date.now();
    // O nome da Epic é lido junto com os jogos (0.7.4); se falhar, os jogos vêm igual.
    var namePromise = readDisplayName();
    try {
      var via = "json";
      var orders = [];
      var domText = null;
      // Cópia do jeito que está, pra guardar no meio (aba fechada) e no fim.
      function buildCopy(stage) {
        var c = {};
        c[JZ_COPY_KEY] = {
          source: "epic",
          version: 1,
          username: null,
          displayName: displayName, // 0.7.4: nome de exibição da Epic (ou null)
          collectedAt: new Date().toISOString(),
          via: via,
          orders: orders,
          domText: domText,
          diag: Object.assign({}, diag, stage ? { stoppedBy: stage } : {}),
          cappedLists: diag.stoppedBy === "limit" ? ["orders"] : [],
          maxPages: MAX_PAGES,
        };
        return c;
      }
      try {
        orders = await readHistory(
          function (pages, got) {
            show("Lendo seus jogos · página " + pages, 8 + 82 * (1 - 1 / (1 + pages / 6)));
          },
          async function (soFar) {
            orders = soFar;
            try { await jzSaveCopy(buildCopy("partial")); } catch (e) { /* tenta de novo nas próximas páginas */ }
          }
        );
        // O JSON parou antes do fim (erro, formato, página repetida) ou a Epic
        // diz que tem mais do que veio: lê a tela também e junta as duas.
        var short = diag.total && diag.total.value > orders.length;
        if (orders.length > 0 && (diag.stoppedBy !== "end" || short)) {
          show("Lendo seus jogos · conferindo o resto…", 92);
          domText = await readTable(function () { show("Lendo seus jogos · conferindo o resto…", 94); });
          if (domText) via = "json+dom";
        }
      } catch (err) {
        // O JSON não veio (04/12: na página nova ele nem existe): lê a tela.
        // Só diz "entre na conta" se a tela também estiver vazia.
        console.warn("[Já Zerei] histórico da Epic em JSON falhou, lendo a tela:", err);
        diag.jsonError = err && err.message ? String(err.message).slice(0, 80) : "erro";
        via = "dom";
        show("Lendo seus jogos…", 40);
        domText = await readTable(function () { show("Lendo seus jogos…", 60); });
        if (!domText && err && err.jzStep === "login") throw err;
      }
      if (via === "json" && orders.length === 0) {
        // O JSON veio vazio: confere a tabela da tela antes de dizer que não tem nada.
        show("Lendo seus jogos…", 60);
        domText = await readTable(function () { show("Lendo seus jogos…", 70); });
        if (domText) via = "dom";
      }
      diag.via = via;
      mark("is-done");

      show("Quase lá…", 100);
      displayName = await namePromise;
      var capped = diag.stoppedBy === "limit";
      await jzSaveCopy(buildCopy(null));
      console.info("[Já Zerei] diagnóstico da Epic:", diag);
      var secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      // 05/12: a pessoa vê "jogos", nunca "pedidos".
      var cappedNote = capped ? "Sua conta é enorme: veio só até a página " + MAX_PAGES + ". " : "";
      title.textContent = "Jogos copiados";
      show("Pronto em " + secs + " s. " + cappedNote + "Falta só conferir na Já Zerei.", 100);
      panel.classList.add("is-done");
      // Abrir sozinho depois de vários segundos seria barrado como pop-up: a pessoa clica.
      openLink.hidden = false;
      if (retryBtn) retryBtn.hidden = false;
      state = "done";
    } catch (err) {
      state = "idle";
      title.textContent = "Não deu certo";
      if (err && err.jzStep === "login") show("Entre na sua conta da Epic e abra de novo a página de compras.", 100);
      else show(jzCopyErrorText(err, "A Epic"), 100);
      launcher.hidden = false;
      console.warn("[Já Zerei] importação da Epic:", err, diag);
    }
  }

  // A conta da Epic é uma página só que troca de aba sem recarregar: o botão
  // aparece só nas transações (copiando ou pronto, o painel fica).
  function sync() {
    if (onTransactions()) {
      mount();
      root.style.display = "";
    } else if (root && state === "idle") {
      root.style.display = "none";
    }
  }
  sync();
  setInterval(sync, 1000);
})();
