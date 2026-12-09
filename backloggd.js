// Roda em todas as páginas do Backloggd. Com a pessoa logada, aparece o botão
// "Levar pra Já Zerei" no canto, e a janelinha do ícone da extensão também
// consegue mandar começar. Sempre copia o perfil de QUEM ESTÁ LOGADO, nunca o
// de outra pessoa: perfil, jogados, jogando, backlog, wishlist, curtidos e
// reviews. Quem entende o HTML é o site (src/features/importar/backloggd.ts):
// aqui só tem o trabalho braçal de abrir e copiar.
//
// Velocidade (02/12: "demorou muito, pode ter gente com 1000 jogos"):
// até 3 páginas de lista e 4 páginas de review ao mesmo tempo, com pausas
// curtas, e cada página tenta de novo se o Backloggd falhar.
(function () {
  "use strict";

  var LIST_WORKERS = 3;
  var REVIEW_WORKERS = 4;
  var PAUSE_MS = 250;
  var MAX_PAGES_PER_LIST = 250; // ~9.000 jogos por lista; passou disso, avisa (cappedLists)
  var LISTS = [
    { kind: "played", path: "games/played/", label: "Jogados" },
    { kind: "playing", path: "games/playing/", label: "Jogando" },
    { kind: "backlog", path: "games/backlog/", label: "Backlog" },
    { kind: "wishlist", path: "games/wishlist/", label: "Wishlist" },
    { kind: "liked", path: "likes/games/", label: "Curtidos" },
    { kind: "reviews", path: "reviews/", label: "Reviews" },
  ];

  function loggedUser() {
    var el = document.querySelector("#navbarDropdown");
    return el ? el.textContent.replace(/\s+/g, " ").trim() : "";
  }

  var me = loggedUser();
  var state = "idle"; // idle | busy | done
  var retryBtn = null;

  // "Ler de novo" (04/12): apaga a cópia guardada e copia de novo.
  function restart() {
    if (state === "busy") return;
    chrome.storage.local.remove(JZ_COPY_KEY, function () { state = "idle"; start(); });
  }

  // Cópia esquecida há mais de 2 h (a pessoa nunca importou): apaga.
  chrome.storage.local.get(JZ_COPY_KEY, function (data) {
    if (data && data[JZ_COPY_KEY] && jzCopyIsStale(data[JZ_COPY_KEY])) chrome.storage.local.remove(JZ_COPY_KEY);
  });

  // A janelinha do ícone pergunta o estado e pode mandar começar.
  chrome.runtime.onMessage.addListener(function (msg, _sender, reply) {
    if (!msg) return;
    if (msg.type === "jz-status") reply({ loggedIn: !!me, username: me, state: state });
    if (msg.type === "jz-start") {
      if (me && state === "idle") start();
      reply({ ok: !!me });
    }
    if (msg.type === "jz-restart") {
      if (me && state !== "busy") restart();
      reply({ ok: !!me });
    }
  });

  if (!me) return; // deslogado: nada na tela (a janelinha avisa pra entrar)

  var base = location.origin + "/u/" + encodeURIComponent(me) + "/";

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // Tira o que pesa e não interessa (scripts, estilos, ícones), fica o conteúdo.
  function slim(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script, style, link, svg, noscript, iframe").forEach(function (el) { el.remove(); });
    var main = doc.querySelector("main") || doc.body;
    return main ? main.innerHTML : "";
  }

  var capped = {}; // listas que passaram do limite de páginas
  function lastPage(html, kind) {
    var max = 1, re = /[?&]page=(\d+)/g, m;
    while ((m = re.exec(html))) max = Math.max(max, Number(m[1]));
    if (max > MAX_PAGES_PER_LIST && kind) capped[kind] = true;
    return Math.min(max, MAX_PAGES_PER_LIST);
  }

  // Busca com nova tentativa: o Backloggd às vezes recusa (pressa, 429, rede).
  async function getPage(url) {
    var waits = [0, 1500, 4000, 8000];
    var lastErr;
    for (var i = 0; i < waits.length; i++) {
      if (waits[i]) await sleep(waits[i]);
      try {
        var res = await fetch(url, { credentials: "include" });
        if (res.ok) return await res.text();
        lastErr = new Error("HTTP " + res.status);
        if (res.status === 404) break;
      } catch (err) {
        lastErr = err;
      }
    }
    var fail = lastErr instanceof Error ? lastErr : new Error("falhou " + url);
    fail.jzStep = "site"; // a mensagem de erro diz que foi o Backloggd
    throw fail;
  }

  // Roda as tarefas com N "trabalhadores" ao mesmo tempo.
  async function pool(tasks, workers, run) {
    var next = 0;
    async function worker() {
      while (next < tasks.length) {
        var task = tasks[next++];
        await run(task);
        await sleep(PAUSE_MS);
      }
    }
    var all = [];
    for (var w = 0; w < Math.min(workers, tasks.length); w++) all.push(worker());
    await Promise.all(all);
  }

  // ── Interface ───────────────────────────────────────────────────────────
  var art = chrome.runtime.getURL("icons/mico-caixa.png");
  var logo = chrome.runtime.getURL("icons/jazerei.svg");
  var root = document.createElement("div");
  root.className = "jz-import";
  root.innerHTML =
    '<div class="jz-import__launcher">' +
    '<button type="button" class="jz-import__btn" title="Copia os seus jogos do Backloggd pra Já Zerei">' +
    '<img class="jz-import__mico" alt="" src="' + art + '">' +
    '<span class="jz-import__btn-text"><strong>Levar pra Já Zerei</strong>' +
    "<small>@" + escapeHtml(me) + "</small></span></button>" +
    '<button type="button" class="jz-import__hide" title="Esconder" aria-label="Esconder">×</button></div>' +
    '<div class="jz-import__panel" hidden>' +
    '<img class="jz-import__mico" alt="" src="' + art + '">' +
    '<div class="jz-import__body"><strong class="jz-import__title">Copiando seus jogos…</strong>' +
    '<span class="jz-import__status">Começando</span>' +
    '<div class="jz-import__bar"><i></i></div>' +
    '<ul class="jz-import__steps">' +
    LISTS.map(function (l) { return '<li data-kind="' + l.kind + '">' + l.label + "</li>"; }).join("") +
    '<li data-kind="spoilers">Spoilers</li></ul>' +
    '<a class="jz-import__open" target="_blank" rel="noopener" hidden>Abrir na <img alt="Já Zerei" src="' + logo + '"></a>' +
    '<button type="button" class="jz-import__retry" hidden title="Apaga a cópia e lê tudo de novo">↻ Ler de novo</button></div></div>';
  document.body.appendChild(root);

  var launcher = root.querySelector(".jz-import__launcher");
  var btn = root.querySelector(".jz-import__btn");
  var panel = root.querySelector(".jz-import__panel");
  var title = root.querySelector(".jz-import__title");
  var status = root.querySelector(".jz-import__status");
  var bar = root.querySelector(".jz-import__bar i");
  var openLink = root.querySelector(".jz-import__open");
  retryBtn = root.querySelector(".jz-import__retry");
  retryBtn.addEventListener("click", function () { restart(); });
  openLink.href = JZ_IMPORT_URL;

  root.querySelector(".jz-import__hide").addEventListener("click", function () { launcher.hidden = true; });
  btn.addEventListener("click", function () { start(); });

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function show(text, progress) {
    status.textContent = text;
    if (typeof progress === "number") bar.style.width = Math.max(4, Math.min(100, progress)) + "%";
  }

  function mark(kind, cls) {
    var li = root.querySelector('.jz-import__steps li[data-kind="' + kind + '"]');
    if (li) li.className = cls;
  }

  async function start() {
    if (state !== "idle") return;
    state = "busy";
    capped = {}; // cada cópia começa do zero
    launcher.hidden = true;
    panel.hidden = false;
    if (retryBtn) retryBtn.hidden = true;
    title.textContent = "Copiando seus jogos…";
    var started = Date.now();
    var pages = [];
    var done = 0, total = 1 + LISTS.length;
    var tick = function (label) {
      done++;
      show(label + " · " + done + " de " + total + " páginas", (done / total) * 85);
    };
    try {
      pages.push({ kind: "profile", url: base, html: slim(await getPage(base)) });
      tick("Perfil");

      // 1ª página de cada lista: descobre quantas páginas cada uma tem.
      var firsts = {};
      LISTS.forEach(function (l) { mark(l.kind, "is-doing"); });
      await pool(LISTS, LIST_WORKERS, async function (list) {
        var html = await getPage(base + list.path);
        firsts[list.kind] = html;
        pages.push({ kind: list.kind, url: base + list.path, html: slim(html) });
        var extra = lastPage(html, list.kind) - 1;
        total += extra;
        tick(list.label);
        if (extra === 0) mark(list.kind, "is-done");
      });

      // O resto das páginas de todas as listas, de 3 em 3. Se uma página
      // mostrar páginas mais pra frente (a numeração do Backloggd pode não
      // mostrar a última de cara), elas entram na fila na hora.
      var rest = [];
      var known = {};
      var left = {};
      LISTS.forEach(function (list) {
        known[list.kind] = lastPage(firsts[list.kind] || "", list.kind);
        for (var n = 2; n <= known[list.kind]; n++) rest.push({ list: list, n: n });
        left[list.kind] = known[list.kind] - 1;
      });
      await pool(rest, LIST_WORKERS, async function (t) {
        var url = base + t.list.path + "?page=" + t.n;
        var html = await getPage(url);
        pages.push({ kind: t.list.kind, url: url, html: slim(html) });
        var lp = lastPage(html, t.list.kind);
        if (lp > known[t.list.kind]) {
          for (var n = known[t.list.kind] + 1; n <= lp; n++) rest.push({ list: t.list, n: n });
          left[t.list.kind] += lp - known[t.list.kind];
          total += lp - known[t.list.kind];
          known[t.list.kind] = lp;
        }
        tick(t.list.label + " (página " + t.n + ")");
        if (--left[t.list.kind] === 0) mark(t.list.kind, "is-done");
      });
      LISTS.forEach(function (l) { mark(l.kind, "is-done"); });

      // Spoiler: na lista de reviews o Backloggd NÃO mostra o aviso pro próprio
      // autor, só na página de cada review ("This review contains spoilers!").
      var reviewIds = [];
      pages.forEach(function (p) {
        if (p.kind !== "reviews") return;
        var re = /\/review\/(\d+)\//g, m;
        while ((m = re.exec(p.html))) if (reviewIds.indexOf(m[1]) === -1) reviewIds.push(m[1]);
      });
      var spoilerReviewIds = [];
      var checked = 0;
      mark("spoilers", "is-doing");
      await pool(reviewIds, REVIEW_WORKERS, async function (id) {
        var html = await getPage(base + "review/" + id + "/");
        if (/contains spoilers/i.test(html)) spoilerReviewIds.push(id);
        checked++;
        show("Conferindo spoilers · " + checked + " de " + reviewIds.length, 85 + (checked / reviewIds.length) * 14);
      });
      mark("spoilers", "is-done");

      show("Quase lá…", 100);
      var copy = {};
      copy[JZ_COPY_KEY] = {
        source: "backloggd",
        version: 1,
        username: me,
        collectedAt: new Date().toISOString(),
        pages: pages,
        spoilerReviewIds: spoilerReviewIds,
        cappedLists: Object.keys(capped),
        maxPages: MAX_PAGES_PER_LIST,
      };
      await jzSaveCopy(copy);
      var secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      var cappedNote = Object.keys(capped).length ? JZ_CAPPED_NOTE + MAX_PAGES_PER_LIST + ". " : "";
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
      show(jzCopyErrorText(err, "O Backloggd"), 100);
      launcher.hidden = false;
      console.warn("[Já Zerei] importação:", err);
    }
  }
})();
