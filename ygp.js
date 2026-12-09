// Roda no YGP (yourgamerprofile.com). Com a pessoa logada, aparece o botão
// "Levar pra Já Zerei" no canto, e a janelinha do ícone também consegue
// mandar começar. Sempre copia o perfil de QUEM ESTÁ LOGADO, nunca o de outra
// pessoa.
//
// No YGP os dados vêm dos mesmos canais que a própria página do YGP usa pra
// mostrar o perfil (lista de jogos de 20 em 20 e cada review), no mesmo ritmo
// dela, com pausas. Quem entende o conteúdo é o site
// (src/features/importar/ygp.ts): aqui só tem o trabalho braçal de copiar.
(function () {
  "use strict";

  var PAGE = 20;          // a própria página do YGP pede de 20 em 20
  var PAUSE_MS = 250;
  var REVIEW_BATCH = 8;   // reviews pedidas juntas, como a página faz
  var MAX_PAGES = 300;    // trava de segurança (6.000 jogos por aba); passou disso, avisa (cappedLists)
  var capped = [];

  var me = null;
  var state = "idle"; // idle | busy | done
  var retryBtn = null;

  // "Ler de novo" (04/12): apaga a cópia guardada e copia de novo.
  function restart() {
    if (state === "busy") return;
    chrome.storage.local.remove(JZ_COPY_KEY, function () { state = "idle"; start(); });
  }

  // Quem está logado: o mesmo endereço que a página do YGP consulta. Só o nome
  // de usuário é lido; o resto da resposta é descartado na hora.
  var ready = fetch("/api/auth/get-session", { credentials: "include" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (s) {
      var u = s && s.user;
      var name = u && (u.username || u.displayUsername);
      me = typeof name === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(name) ? name : null;
    })
    .catch(function () { me = null; });

  // A janelinha do ícone pergunta o estado e pode mandar começar.
  chrome.runtime.onMessage.addListener(function (msg, _sender, reply) {
    if (!msg) return;
    if (msg.type === "jz-status") {
      ready.then(function () { reply({ loggedIn: !!me, username: me, state: state, site: "YGP" }); });
      return true;
    }
    if (msg.type === "jz-start") {
      ready.then(function () { if (me && state === "idle") start(); reply({ ok: !!me }); });
      return true;
    }
    if (msg.type === "jz-restart") {
      ready.then(function () { if (me && state !== "busy") restart(); reply({ ok: !!me }); });
      return true;
    }
  });

  // Cópia esquecida há mais de 2 h (a pessoa nunca importou): apaga.
  chrome.storage.local.get(JZ_COPY_KEY, function (data) {
    if (data && data[JZ_COPY_KEY] && jzCopyIsStale(data[JZ_COPY_KEY])) chrome.storage.local.remove(JZ_COPY_KEY);
  });

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  // Busca com nova tentativa: o YGP às vezes recusa (pressa, 429, rede).
  async function getText(url) {
    var waits = [0, 1500, 4000, 8000];
    var lastErr;
    for (var i = 0; i < waits.length; i++) {
      if (waits[i]) await sleep(waits[i]);
      try {
        var res = await fetch(url, { credentials: "include" });
        if (res.ok) return await res.text();
        lastErr = new Error("HTTP " + res.status);
        if (res.status === 404 || res.status === 400) break;
      } catch (err) {
        lastErr = err;
      }
    }
    var fail = lastErr instanceof Error ? lastErr : new Error("falhou " + url);
    fail.jzStep = "site"; // a mensagem de erro diz que foi o YGP
    throw fail;
  }

  // Chamada no formato que a página do YGP usa (várias juntas: "a,a?batch=1").
  async function trpc(proc, inputs) {
    var names = inputs.map(function () { return proc; }).join(",");
    var obj = {};
    inputs.forEach(function (x, i) { obj[i] = x; });
    var url = location.origin + "/trpc/" + names + "?batch=1&input=" + encodeURIComponent(JSON.stringify(obj));
    var arr = JSON.parse(await getText(url));
    return (Array.isArray(arr) ? arr : []).map(function (x) { return x && x.result ? x.result.data : null; });
  }

  // Só o que o site usa de cada jogo.
  function pick(g, tab) {
    return {
      gameSlug: g.gameSlug,
      title: g.title,
      rating: typeof g.rating === "number" ? g.rating : null,
      reviewId: g.reviewId || null,
      isPlaying: !!g.isPlaying,
      isFinished: !!g.isFinished,
      isCompleted: !!g.isCompleted,
      isAbandoned: !!g.isAbandoned,
      isPaused: !!g.isPaused,
      isBacklog: !!g.isBacklog,
      wishlist: tab === "wishlist",
      platform: g.platform || null,
      subPlatformLabel: g.subPlatformLabel || null,
    };
  }

  async function listTab(tab, onPage) {
    var out = [];
    var cursor = null;
    for (var n = 0; n < MAX_PAGES; n++) {
      var input = { username: me, limit: PAGE, tab: tab, sort: "recent", grouped: false, direction: "forward" };
      if (cursor != null) input.cursor = cursor;
      var data = (await trpc("profile.getGames", [input]))[0];
      var items = (data && data.items) || [];
      items.forEach(function (g) { if (g && g.gameSlug) out.push(pick(g, tab)); });
      onPage(out.length, data && data.tabCounts ? data.tabCounts[tab] : null);
      cursor = data && data.nextCursor != null ? data.nextCursor : null;
      if (cursor == null || items.length === 0) break;
      await sleep(PAUSE_MS);
    }
    // Saiu pelo limite com página ainda pela frente: avisa na Já Zerei.
    if (cursor != null && n === MAX_PAGES && capped.indexOf(tab) === -1) capped.push(tab);
    return out;
  }

  // Tira o que pesa e não interessa (scripts, estilos, ícones), fica o conteúdo.
  function slim(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script, style, link, svg, noscript, iframe").forEach(function (el) { el.remove(); });
    var main = doc.querySelector("main") || doc.body;
    return main ? main.innerHTML : "";
  }

  // ── Interface (a mesma do Backloggd, backloggd.css) ─────────────────────
  var root, launcher, panel, title, status, bar, openLink;
  var STEPS = [
    { kind: "games", label: "Jogos" },
    { kind: "wishlist", label: "Wishlist" },
    { kind: "reviews", label: "Reviews" },
    { kind: "favorites", label: "Favoritos" },
  ];

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function mount() {
    var art = chrome.runtime.getURL("icons/mico-caixa.png");
    var logo = chrome.runtime.getURL("icons/jazerei.svg");
    root = document.createElement("div");
    root.className = "jz-import";
    root.innerHTML =
      '<div class="jz-import__launcher">' +
      '<button type="button" class="jz-import__btn" title="Copia os seus jogos do YGP pra Já Zerei">' +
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
      STEPS.map(function (s) { return '<li data-kind="' + s.kind + '">' + s.label + "</li>"; }).join("") +
      "</ul>" +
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
    openLink.href = JZ_IMPORT_URL.replace("origem=backloggd", "origem=ygp");
    root.querySelector(".jz-import__hide").addEventListener("click", function () { launcher.hidden = true; });
    root.querySelector(".jz-import__btn").addEventListener("click", function () { start(); });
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
    if (state !== "idle" || !me) return;
    if (!root) mount();
    state = "busy";
    capped = []; // cada cópia começa do zero
    launcher.hidden = true;
    panel.hidden = false;
    if (retryBtn) retryBtn.hidden = true;
    title.textContent = "Copiando seus jogos…";
    var started = Date.now();
    try {
      mark("games", "is-doing");
      var games = await listTab("all", function (got, total) {
        show("Jogos · " + got + (total ? " de " + total : ""), total ? (got / total) * 60 : 30);
      });
      mark("games", "is-done");

      mark("wishlist", "is-doing");
      var wish = await listTab("wishlist", function (got) { show("Wishlist · " + got, 65); });
      mark("wishlist", "is-done");

      // Reviews: só as que existem (o jogo diz se tem), de 8 em 8.
      mark("reviews", "is-doing");
      var ids = [];
      games.concat(wish).forEach(function (g) { if (g.reviewId && ids.indexOf(g.reviewId) === -1) ids.push(g.reviewId); });
      var reviews = [];
      for (var i = 0; i < ids.length; i += REVIEW_BATCH) {
        var batch = ids.slice(i, i + REVIEW_BATCH);
        var got = await trpc("review.getReview", batch.map(function (id) { return { id: id }; }));
        got.forEach(function (rv) {
          var x = rv && (rv.review || rv);
          if (!x || !x.id) return;
          reviews.push({
            id: x.id,
            title: x.title || null,
            body: x.body || null,
            isSpoiler: x.isSpoiler === true,
            createdAt: x.createdAt || null,
            rating: typeof x.rating === "number" ? x.rating : null,
            platform: x.platform || null,
          });
        });
        show("Reviews · " + Math.min(i + REVIEW_BATCH, ids.length) + " de " + ids.length, 65 + ((i + REVIEW_BATCH) / Math.max(1, ids.length)) * 25);
        await sleep(PAUSE_MS);
      }
      mark("reviews", "is-done");

      // Favoritos: estão no HTML da página do perfil.
      mark("favorites", "is-doing");
      var profileHtml = slim(await getText(location.origin + "/" + encodeURIComponent(me)));
      mark("favorites", "is-done");

      show("Quase lá…", 100);
      var copy = {};
      copy[JZ_COPY_KEY] = {
        source: "ygp",
        version: 1,
        username: me,
        collectedAt: new Date().toISOString(),
        games: games.concat(wish),
        reviews: reviews,
        profileHtml: profileHtml,
        cappedLists: capped.slice(),
        maxPages: MAX_PAGES,
      };
      await jzSaveCopy(copy);
      var secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      var cappedNote = capped.length ? JZ_CAPPED_NOTE + MAX_PAGES + ". " : "";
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
      show(jzCopyErrorText(err, "O YGP"), 100);
      launcher.hidden = false;
      console.warn("[Já Zerei] importação do YGP:", err);
    }
  }

  ready.then(function () { if (me) mount(); });
})();
