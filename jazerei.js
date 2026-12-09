// Roda na página /importar da Já Zerei. Entrega pra página o que a extensão
// copiou (Backloggd ou YGP) e apaga a cópia depois que a página confirma.
// Nada sai daqui pra outro lugar: a página só grava quando a pessoa confirma.
//
// A cópia é de UMA conta da Já Zerei (02/12: copiou, trocou de conta e a
// outra conta viu os mesmos jogos). A página manda junto do pedido uma
// impressão digital da conta logada (um código embaralhado do id, nunca o id):
//  - a primeira conta que abre a cópia vira a dona dela;
//  - se outra conta abrir o /importar, a cópia é apagada na hora;
//  - sem login, só aparece cópia que ainda não tem dona.
// Cópia com mais de 2 h (JZ_COPY_TTL_MS, config.js) também é apagada.
(function () {
  "use strict";

  function post(msg) { window.postMessage(msg, location.origin); }

  function send(owner) {
    chrome.storage.local.get(JZ_COPY_KEY, function (data) {
      var payload = data && data[JZ_COPY_KEY];
      if (payload && jzCopyIsStale(payload)) {
        chrome.storage.local.remove(JZ_COPY_KEY);
        payload = null;
      }
      if (payload && payload.owner && owner && payload.owner !== owner) {
        chrome.storage.local.remove(JZ_COPY_KEY); // é de outra conta da Já Zerei
        payload = null;
      }
      if (payload && payload.owner && !owner) payload = null; // sem login: não mostra cópia que já tem dona
      if (payload && owner && !payload.owner) {
        payload.owner = owner;
        var copy = {};
        copy[JZ_COPY_KEY] = payload;
        chrome.storage.local.set(copy);
      }
      post(payload ? { type: "jz-import-backloggd", payload: payload } : { type: "jz-import-empty" });
    });
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var msg = event.data || {};
    if (msg.type === "jz-import-request") {
      var owner = typeof msg.owner === "string" && /^[a-f0-9]{16,64}$/.test(msg.owner) ? msg.owner : null;
      send(owner);
    }
    if (msg.type === "jz-import-received") chrome.storage.local.remove(JZ_COPY_KEY);
  });

  // Avisa que a extensão está aqui; a página responde com o pedido (e a conta).
  post({ type: "jz-import-ready" });
})();
