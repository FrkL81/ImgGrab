// ImgGrab — background.js — v1.7
//
// v1.7: las descargas ahora reciben una LISTA de URLs candidatas
// (por orden de preferencia) y se usa la primera que realmente existe.
// Motivo: en X el sufijo ":orig" / name=orig no siempre es válido para
// todos los tipos de miniatura (ext_tw_video_thumb, amplify_video_thumb,
// tweet_video_thumb). Antes, si esa URL daba 404, chrome.downloads
// fallaba en silencio y parecía que "no funcionaba".
// Si ninguna URL sirve, se responde ok:false y el content script puede
// recurrir a capturar un fotograma del <video>.

// Verifica con HEAD (los host_permissions evitan el bloqueo CORS desde
// el service worker). Solo se verifica cuando hay más de una candidata;
// con una sola URL se descarga directo, como en v1.6.
async function pickWorkingUrl(urls) {
  const list = (urls || []).filter(Boolean);
  if (list.length <= 1) return list[0] || null;

  let sawHttpFailure = false;
  for (const u of list) {
    try {
      const r = await fetch(u, { method: "HEAD", cache: "no-store" });
      if (r.ok) return u;
      sawHttpFailure = true;
    } catch (e) {
      // Error de red (no un 404): no concluimos nada sobre esta URL.
    }
  }
  // Si TODAS fallaron por red (sin respuesta HTTP), intentamos la primera
  // de todos modos; si hubo 404/403, no hay nada descargable.
  return sawHttpFailure ? null : list[0];
}

async function downloadFirstWorking(urls) {
  const url = await pickWorkingUrl(urls);
  if (!url) return false;
  return new Promise((resolve) => {
    chrome.downloads.download(
      { url, saveAs: false, conflictAction: "uniquify" },
      (id) => {
        const failed = chrome.runtime.lastError || id === undefined;
        resolve(!failed);
      },
    );
  });
}

// 1. Descargas desde el botón flotante
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.accion === "descargar") {
    const urls = Array.isArray(request.urls)
      ? request.urls
      : request.url
        ? [request.url]
        : [];
    downloadFirstWorking(urls).then((ok) => sendResponse({ ok }));
    return true; // respuesta asíncrona
  }
});

// 2. Menú Contextual (Clic derecho)
chrome.runtime.onInstalled.addListener(() => {
  // removeAll evita "Duplicate menu item" al actualizar la extensión.
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "descargar-imagen",
      title: "Descargar esta imagen",
      contexts: ["image"],
    });
    chrome.contextMenus.create({
      id: "descargar-enlace",
      title: "Descargar imagen enlazada",
      contexts: ["link"],
    });
    // v1.7: este item también atiende videos/GIFs de X. En X, el clic
    // derecho sobre un video casi nunca llega como contexto "video"
    // (hay capas transparentes encima), llega como "page". Si la pestaña
    // no es una imagen, se le pide al content script que descargue la
    // miniatura (o un fotograma) del video que esté bajo el cursor.
    chrome.contextMenus.create({
      id: "descargar-pestaña",
      title: "Descargar imagen o miniatura de video aquí",
      contexts: ["page", "frame"],
    });
    chrome.contextMenus.create({
      id: "descargar-video-miniatura",
      title: "Descargar miniatura del video",
      contexts: ["video"],
    });
  });
});

function askContentScript(tab, info, action) {
  if (!tab || !tab.id) return;
  const opts = { frameId: info && info.frameId ? info.frameId : 0 };
  chrome.tabs.sendMessage(tab.id, { action }, opts).catch(() => {});
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "descargar-imagen" && info.srcUrl) {
    downloadFirstWorking([info.srcUrl]);
    return;
  }
  if (info.menuItemId === "descargar-enlace" && info.linkUrl) {
    downloadFirstWorking([info.linkUrl]);
    return;
  }
  if (info.menuItemId === "descargar-pestaña") {
    if (tab && tab.url && /\.(jpe?g|png|gif|webp|bmp|svg)(\?.*)?$/i.test(tab.url)) {
      downloadFirstWorking([tab.url]);
    } else {
      askContentScript(tab, info, "downloadVideoThumb");
    }
    return;
  }
  // info.srcUrl en un <video> es la URL del video (a menudo blob:), NO el
  // poster. Por eso se le pide al content script, que ve el <video> real.
  if (info.menuItemId === "descargar-video-miniatura") {
    askContentScript(tab, info, "downloadVideoThumb");
  }
});

// 3. ¡EL ATAJO DE TECLADO MÁGICO! (Alt+D)
// v1.7: el content script decide y descarga (con la misma cadena de
// respaldo que el botón). Se envía solo al frame principal para evitar
// descargas dobles si hay iframes con imágenes.
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "download-center-post") {
    askContentScript(tab, { frameId: 0 }, "downloadCenter");
  }
});
