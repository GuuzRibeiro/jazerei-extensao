// Pra onde a extensão manda o que copiou.
var JZ_IMPORT_URL = "https://jazerei.com/importar?origem=backloggd";

// A cópia (Backloggd ou YGP) some sozinha depois de 2 h se a pessoa não importar
// (03/12: 24 h era tempo demais).
var JZ_COPY_KEY = "jzImportBackloggd";
var JZ_COPY_TTL_MS = 2 * 60 * 60 * 1000;

function jzCopyIsStale(copy) {
  var at = copy && Date.parse(copy.collectedAt);
  return !at || Date.now() - at > JZ_COPY_TTL_MS;
}

// Perfil enorme: cada lista vem até este número de páginas. Se passar, a
// cópia leva a lista em cappedLists e a Já Zerei avisa na tela.
var JZ_CAPPED_NOTE = "Seu perfil é enorme: algumas listas vieram só até a página ";

// Texto do erro da cópia. Diz o que aconteceu de verdade: o site não
// respondeu (jzStep "site"), o navegador não guardou (jzStep "save") ou
// outra coisa.
function jzCopyErrorText(err, siteName) {
  if (err && err.jzStep === "site") return siteName + " não respondeu, mesmo tentando de novo. Espere uns minutos e tente outra vez.";
  if (err && (err.jzStep === "save" || /quota/i.test(String(err.message)))) return "O navegador não conseguiu guardar a cópia. Tente de novo; se continuar, fale com a gente.";
  return "Algo deu errado ao copiar. Tente de novo; se continuar, fale com a gente.";
}

// Guarda a cópia; erro aqui é do navegador, não do site.
async function jzSaveCopy(copy) {
  try {
    await chrome.storage.local.set(copy);
  } catch (err) {
    if (err && typeof err === "object") err.jzStep = "save";
    throw err;
  }
}
