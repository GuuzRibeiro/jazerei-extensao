// Janelinha do ícone da extensão. Pergunta pra aba aberta (se for o Backloggd,
// o YGP ou a conta da Epic Games) quem está logado e manda começar a cópia;
// fora deles, oferece abrir um dos três. Se já tem cópia guardada, oferece
// abrir a Já Zerei.
(function () {
  "use strict";
  var msg = document.getElementById("msg");
  var go = document.getElementById("go");
  var go2 = document.getElementById("go2");
  var go3 = document.getElementById("go3");
  var go4 = document.getElementById("go4");
  var open = document.getElementById("open");
  open.href = JZ_IMPORT_URL;

  chrome.storage.local.get(JZ_COPY_KEY, function (data) {
    var copy = data && data[JZ_COPY_KEY];
    if (!copy) return;
    if (jzCopyIsStale(copy)) chrome.storage.local.remove(JZ_COPY_KEY); // mais de 2 h: apaga
    else {
      if (copy.source === "ygp" || copy.source === "epic" || copy.source === "steam") open.href = JZ_IMPORT_URL.replace("origem=backloggd", "origem=" + copy.source);
      open.hidden = false;
    }
  });

  function notOnSite() {
    msg.textContent = "Abra o Backloggd, o YGP, a Steam ou a Epic Games pra começar.";
    go.textContent = "Abrir o Backloggd";
    go.hidden = false;
    go.onclick = function () { chrome.tabs.create({ url: "https://backloggd.com/" }); window.close(); };
    go2.hidden = false;
    go2.onclick = function () { chrome.tabs.create({ url: "https://yourgamerprofile.com/" }); window.close(); };
    // Na Epic, a biblioteca vem do histórico de pedidos da conta.
    go3.hidden = false;
    go3.onclick = function () { chrome.tabs.create({ url: "https://accounts.epicgames.com/account/transactions/purchases" }); window.close(); };
    // Na Steam, as análises ficam no perfil (a extensão acha o seu sozinha).
    go4.hidden = false;
    go4.onclick = function () { chrome.tabs.create({ url: "https://steamcommunity.com/my/recommended/" }); window.close(); };
  }

  chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
    var tab = tabs && tabs[0];
    if (!tab || tab.id == null) return notOnSite();
    chrome.tabs.sendMessage(tab.id, { type: "jz-status" }, function (res) {
      if (chrome.runtime.lastError || !res) return notOnSite();
      var site = res.site || "Backloggd";
      var em = site === "Epic Games" || site === "Steam" ? "na " : "no ";
      if (!res.loggedIn) {
        msg.textContent = "Entre " + em + site + " primeiro.";
        return;
      }
      if (res.state === "busy") {
        msg.textContent = "Copiando… acompanhe na página.";
        return;
      }
      // A Epic e a Steam não dizem o nome de quem está logado.
      msg.textContent = res.username ? "@" + res.username + " " + em + site : "Sua conta " + em + site;
      go.hidden = false;
      go.onclick = function () {
        chrome.tabs.sendMessage(tab.id, { type: "jz-start" }, function () { window.close(); });
      };
      // Ler de novo (04/12): já copiou nesta página, ou tem cópia guardada.
      if (res.state === "done" || !open.hidden) {
        go2.hidden = false;
        go2.textContent = "↻ Ler de novo";
        go2.onclick = function () {
          chrome.tabs.sendMessage(tab.id, { type: "jz-restart" }, function () { window.close(); });
        };
        if (res.state === "done") go.hidden = true;
      }
    });
  });
})();
