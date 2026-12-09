// Roda nos perfis da Comunidade Steam (desde a 0.8.0, 08/12). Com a pessoa
// logada, aparece o botão "Levar pra Já Zerei" no próprio perfil, e a
// janelinha do ícone também consegue mandar começar. Sempre copia as análises
// de QUEM ESTÁ LOGADO, nunca as de outra pessoa.
//
// A lista vem da mesma página que a Steam mostra em Perfil › Análises
// (/recommended/), de 10 em 10, com pausa entre as páginas. Daqui só sai o
// que a Já Zerei usa: o jogo (número na Steam), o polegar, as horas, a data e
// o texto. Quem entende o conteúdo é o site (src/features/importar/steam.ts).
(function () {
  "use strict";

  var PAUSE_MS = 700;   // a Steam devolve 429 quando a gente corre
  var MAX_PAGES = 100;  // trava de segurança (1.000 análises); passou disso, avisa (cappedLists)
  var capped = [];

  var me = null;        // SteamID64 de quem está logado
  var profileUrl = null; // endereço do perfil de quem está logado
  var state = "idle";   // idle | busy | done
  var retryBtn = null;

  function restart() {
    if (state === "busy") return;
    chrome.storage.local.remove(JZ_COPY_KEY, function () { state = "idle"; start(); });
  }

  // Quem está logado: a própria página da Steam escreve o g_steamID (false
  // quando ninguém entrou). O endereço do perfil sai do menu da conta.
  (function readMe() {
    var html = document.documentElement ? document.documentElement.innerHTML : "";
    var m = html.match(/g_steamID\s*=\s*"(\d{17})"/);
    me = m ? m[1] : null;
    if (!me) return;
    var link = document.querySelector("#global_actions a.user_avatar, a.user_avatar.playerAvatar");
    var href = link && link.getAttribute("href");
    profileUrl = href && /^https:\/\/steamcommunity\.com\/(id|profiles)\/[^/?#]+\/?$/.test(href)
      ? href.replace(/\/?$/, "/")
      : "https://steamcommunity.com/profiles/" + me + "/";
  })();

  function onOwnProfile() {
    if (!me) return false;
    var here = location.href.split(/[?#]/)[0].replace(/\/?$/, "/");
    return here.indexOf(profileUrl) === 0 || here.indexOf("https://steamcommunity.com/profiles/" + me + "/") === 0;
  }

  chrome.runtime.onMessage.addListener(function (msg, _sender, reply) {
    if (!msg) return;
    if (msg.type === "jz-status") {
      reply({ loggedIn: !!me, username: null, state: state, site: "Steam" });
      return;
    }
    if (msg.type === "jz-start") {
      if (me && state === "idle") start();
      reply({ ok: !!me });
      return;
    }
    if (msg.type === "jz-restart") {
      if (me && state !== "busy") restart();
      reply({ ok: !!me });
    }
  });

  chrome.storage.local.get(JZ_COPY_KEY, function (data) {
    if (data && data[JZ_COPY_KEY] && jzCopyIsStale(data[JZ_COPY_KEY])) chrome.storage.local.remove(JZ_COPY_KEY);
  });

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function getText(url) {
    var waits = [0, 2000, 5000, 10000];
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
    fail.jzStep = "site";
    throw fail;
  }

  // Texto da análise: <br> vira quebra de linha; o resto fica só o texto.
  function reviewText(el) {
    if (!el) return "";
    var copy = el.cloneNode(true);
    copy.querySelectorAll("br").forEach(function (br) { br.replaceWith("\n"); });
    copy.querySelectorAll("div, p, li, blockquote").forEach(function (b) { b.append("\n"); });
    return (copy.textContent || "").replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // Uma página da lista: só o que a Já Zerei usa de cada análise.
  function readPage(html) {
    var doc = new DOMParser().parseFromString(html, "text/html");
    var out = [];
    doc.querySelectorAll(".review_box").forEach(function (box) {
      var link = box.querySelector('.leftcol a[href*="/app/"]');
      var app = link && (link.getAttribute("href") || "").match(/\/app\/(\d+)/);
      if (!app) return;
      var thumb = box.querySelector(".thumb img");
      var src = (thumb && thumb.getAttribute("src")) || "";
      var content = box.querySelector(".rightcol .content");
      var hours = box.querySelector(".hours");
      var posted = box.querySelector(".posted");
      out.push({
        appId: app[1],
        recommended: /thumbsUp/i.test(src) ? true : /thumbsDown/i.test(src) ? false : null,
        text: reviewText(content),
        hasSpoiler: !!(content && content.querySelector(".bb_spoiler")),
        hoursText: hours ? hours.textContent.replace(/\s+/g, " ").trim() : null,
        postedText: posted ? posted.textContent.replace(/\s+/g, " ").trim() : null,
      });
    });
    var info = doc.querySelector(".workshopBrowsePagingInfo");
    var count = info && info.textContent.match(/of\s+([\d,.]+)/i);
    var total = count ? Number(count[1].replace(/[,.]/g, "")) : NaN;
    // Tem próxima página quando o "›" é um link (na última ele vira texto).
    var next = Array.prototype.some.call(doc.querySelectorAll(".workshopBrowsePagingControls a.pagebtn"), function (a) {
      return a.textContent.trim() === ">";
    });
    return { reviews: out, total: Number.isFinite(total) ? total : null, next: next };
  }

  // ── Interface (a mesma do Backloggd, backloggd.css) ─────────────────────
  var root, launcher, panel, title, status, bar, openLink;
  var STEPS = [{ kind: "reviews", label: "Análises" }];

  function mount() {
    var art = chrome.runtime.getURL("icons/mico-caixa.png");
    var logo = chrome.runtime.getURL("icons/jazerei.svg");
    root = document.createElement("div");
    root.className = "jz-import";
    root.innerHTML =
      '<div class="jz-import__launcher"' + (onOwnProfile() ? "" : " hidden") + ">" +
      '<button type="button" class="jz-import__btn" title="Copia as suas análises da Steam pra Já Zerei">' +
      '<img class="jz-import__mico" alt="" src="' + art + '">' +
      '<span class="jz-import__btn-text"><strong>Levar pra Já Zerei</strong>' +
      "<small>Suas análises da Steam</small></span></button>" +
      '<button type="button" class="jz-import__hide" title="Esconder" aria-label="Esconder">×</button></div>' +
      '<div class="jz-import__panel" hidden>' +
      '<img class="jz-import__mico" alt="" src="' + art + '">' +
      '<div class="jz-import__body"><strong class="jz-import__title">Copiando suas análises…</strong>' +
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
    openLink.href = JZ_IMPORT_URL.replace("origem=backloggd", "origem=steam");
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
    capped = [];
    launcher.hidden = true;
    panel.hidden = false;
    if (retryBtn) retryBtn.hidden = true;
    title.textContent = "Copiando suas análises…";
    var started = Date.now();
    try {
      mark("reviews", "is-doing");
      var reviews = [];
      var seen = {};
      var total = null;
      var page = 1;
      for (; page <= MAX_PAGES; page++) {
        // Em inglês só pra ler a data e as horas sempre do mesmo jeito.
        var got = readPage(await getText(profileUrl + "recommended/?l=english&p=" + page));
        if (got.total != null) total = got.total;
        got.reviews.forEach(function (r) { if (!seen[r.appId]) { seen[r.appId] = true; reviews.push(r); } });
        show("Análises · " + reviews.length + (total ? " de " + total : ""), total ? (reviews.length / total) * 95 : 50);
        if (got.reviews.length === 0 || !got.next || (total != null && reviews.length >= total)) break;
        await sleep(PAUSE_MS);
      }
      if (page > MAX_PAGES) capped.push("reviews");
      mark("reviews", "is-done");

      show("Quase lá…", 100);
      var copy = {};
      copy[JZ_COPY_KEY] = {
        source: "steam",
        version: 1,
        collectedAt: new Date().toISOString(),
        reviews: reviews,
        cappedLists: capped.slice(),
        maxPages: MAX_PAGES,
      };
      await jzSaveCopy(copy);
      var secs = Math.max(1, Math.round((Date.now() - started) / 1000));
      title.textContent = reviews.length ? "Análises copiadas" : "Nenhuma análise achada";
      show(reviews.length
        ? "Pronto em " + secs + " s. " + (capped.length ? JZ_CAPPED_NOTE + MAX_PAGES + ". " : "") + "Falta dar as notas na Já Zerei."
        : "Você ainda não escreveu análise na Steam.", 100);
      panel.classList.add("is-done");
      openLink.hidden = reviews.length === 0;
      if (retryBtn) retryBtn.hidden = false;
      state = "done";
    } catch (err) {
      state = "idle";
      title.textContent = "Não deu certo";
      show(jzCopyErrorText(err, "A Steam"), 100);
      launcher.hidden = !onOwnProfile();
      console.warn("[Já Zerei] importação da Steam:", err);
    }
  }

  if (me) mount();
})();
