// ImgGrab — content.js — v1.7.1
//  v1.7.1: Instagram — videos sin poster (blob:) → miniatura hermana o fotograma.
//
// RESUMEN DE VERSIONES
//  v1.6: añade <video poster> como candidato (miniatura de videos/GIFs).
//  v1.7: robustez ante cambios de X:
//   - Cada imagen/miniatura genera una LISTA de URLs candidatas
//     (calidad máxima → variante 4096x4096 → URL original) y el
//     background usa la primera que responde 200.
//   - Miniatura del video: poster → <img>/background-image dentro del
//     reproductor → FOTOGRAMA capturado del <video> con canvas (respaldo
//     cuando X no expone ninguna URL de miniatura).
//   - Se reconoce tweet_video_thumb (miniaturas de GIFs).
//   - Detección de X con comparación exacta de host (antes
//     hostname.includes("x.com") también coincidía con netflix.com, etc.).
//   - El botón muestra ✅ / 🎞️ / ⚠️ durante un instante como diagnóstico.
//   No se descarga el MP4: en X suele ser blob:/HLS.
//

const DEBUG = false; // true → registra en la consola de la página con prefijo [ImgGrab]
function log(...args) {
  if (DEBUG) console.log("[ImgGrab]", ...args);
}

// 1. Botón Flotante Global
let downloadBtn = document.createElement("div");
downloadBtn.innerHTML = "⬇️";
downloadBtn.style.position = "fixed";
downloadBtn.style.color = "white";
downloadBtn.style.borderRadius = "50%";
downloadBtn.style.width = "35px";
downloadBtn.style.height = "35px";
downloadBtn.style.display = "none";
downloadBtn.style.alignItems = "center";
downloadBtn.style.justifyContent = "center";
downloadBtn.style.zIndex = "2147483647";
downloadBtn.style.boxShadow = "0 4px 12px rgba(0,0,0,0.4)";
downloadBtn.style.fontSize = "18px";
downloadBtn.style.transition =
  "opacity 0.12s ease-out, transform 0.12s ease-out, filter 0.12s ease-out, box-shadow 0.12s ease-out";
downloadBtn.style.opacity = "0";
downloadBtn.style.filter = "none";
downloadBtn.title = "Clic para descargar (Shift+Clic o Clic Derecho para ocultar)";

// 🔑 CLAVE ANTI-PARPADEO: el botón nunca intercepta eventos del mouse.
// El mousemove "lo atraviesa" y llega directo a la imagen de abajo,
// así que su propia presencia nunca puede confundir la detección.
downloadBtn.style.pointerEvents = "none";

// 🎨 Estilos base para el efecto hover (se aplican/quitan a mano, ver más abajo)
const BUTTON_SHADOW_DEFAULT = "0 4px 12px rgba(0,0,0,0.4)";
const BUTTON_SHADOW_HOVER = "0 6px 18px rgba(0,0,0,0.55)";
const BUTTON_FILTER_HOVER = "brightness(1.18)";
const BUTTON_ICON_DEFAULT = "⬇️";

// 🧠 Variables para la lógica de "No Molestar"
// currentTarget = { el, kind: "img" | "bg" | "svg" | "video", raw }
//   raw = URL tal como la ve la página (sin mejorar). Puede ser "" en un
//   <video> sin miniatura: en ese caso se captura un fotograma.
let currentTarget = null;

// Última posición del ratón y último <video> bajo un clic derecho.
let lastMouseX = null;
let lastMouseY = null;
let lastContextVideo = null;
let suppressTarget = null;

// 🛡️ Anti-clic-accidental
const BUTTON_ARM_DELAY_MS = 150;
let buttonShownAt = 0;

// 🛡️ Evita doble descarga por doble-clic accidental
const DOWNLOAD_COOLDOWN_MS = 500;
let lastDownloadAt = 0;

function initButton() {
  if (document.body) document.body.appendChild(downloadBtn);
}
if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", initButton);
else initButton();

// ───────────────────────── Utilidades de sitio / URL ─────────────────────────

function isXHost() {
  const h = window.location.hostname;
  return (
    h === "x.com" ||
    h === "twitter.com" ||
    h.endsWith(".x.com") ||
    h.endsWith(".twitter.com")
  );
}

// Sitios donde un <video> sin miniatura sigue siendo candidato (fotograma).
// Fuera de ellos se exige miniatura, para no poner el botón sobre cualquier
// reproductor (YouTube, etc.).
function allowsFrameFallback() {
  return isXHost() || window.location.hostname.includes("instagram.com");
}

// Rutas de pbs.twimg.com que aceptan los parámetros de calidad:
//   /media/…                          fotos
//   /ext_tw_video_thumb/…, /amplify_video_thumb/…   miniaturas de video
//   /tweet_video_thumb/…              miniaturas de GIF
const TWIMG_MEDIA_RE =
  /pbs\.twimg\.com\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|ext_tw_video|amplify_video|tweet_video)\//i;

function isTwimgMedia(url) {
  return TWIMG_MEDIA_RE.test(url || "");
}

// 🧠 ¿Es una URL "placeholder" típica de lazy-loading? (base64 diminuto, etc.)
function looksLikePlaceholder(url) {
  if (!url) return true;
  if (url.startsWith("data:") && url.length < 200) return true;
  return false;
}

// 🧠 Ajuste de URL de X/Twitter para máxima calidad (lógica original).
function upgradeQuality(url) {
  if (!url) return url;
  if (!(isXHost() && isTwimgMedia(url))) return url;

  if (url.includes("name=")) {
    url = url.replace(/name=[a-zA-Z0-9x]+/, "name=orig");
  } else if (url.includes("?format=") || url.includes("&format=")) {
    url = url + "&name=orig";
  } else if (url.match(/\.(jpg|jpeg|png|gif|webp):[a-zA-Z0-9x]+/i)) {
    url = url.replace(
      /:(thumb|small|medium|large|900x900|1080x1080|orig)/i,
      ":orig",
    );
  } else if (url.match(/\.(jpg|jpeg|png|gif|webp)(\?|$)/i)) {
    url = url.replace(/(\.(jpg|jpeg|png|gif|webp))/i, "$1:orig");
  }
  return url;
}

// 🧠 Lista de URLs candidatas, de mejor a peor. El background usa la
// primera que responda 200. Fuera de X devuelve solo la URL original.
function buildUrlCandidates(raw) {
  if (!raw) return [];
  const list = [];

  if (isXHost() && isTwimgMedia(raw)) {
    // 1) La mejora de calidad de siempre (:orig / name=orig)
    list.push(upgradeQuality(raw));
    // 2) Forma canónica ?format=…&name=4096x4096
    try {
      const u = new URL(raw);
      const m = u.pathname.match(/\.(jpg|jpeg|png|webp)(?::\w+)?$/i);
      const fmt = (u.searchParams.get("format") || (m ? m[1] : "jpg")).toLowerCase();
      const cleanPath = u.pathname
        .replace(/:\w+$/, "")
        .replace(/\.(jpg|jpeg|png|webp)$/i, "");
      list.push(`${u.origin}${cleanPath}?format=${fmt}&name=4096x4096`);
    } catch (e) {}
  }
  // 3) Tal cual la página la muestra (o única candidata fuera de X)
  list.push(raw);
  return [...new Set(list.filter(Boolean))];
}

// ───────────────────────── Extracción de URLs ─────────────────────────

// 🧠 URL "cruda" de un <img>, con soporte de lazy-loading y srcset (IG)
function getRawUrlFromImg(imgNode) {
  let url = imgNode.currentSrc || imgNode.src;

  if (window.location.hostname.includes("instagram.com") && imgNode.srcset) {
    try {
      const parts = imgNode.srcset.split(",").map((s) => s.trim().split(" "));
      parts.sort((a, b) => (parseInt(b[1]) || 0) - (parseInt(a[1]) || 0));
      if (parts.length > 0 && parts[0][0]) url = parts[0][0];
    } catch (e) {}
  }

  if (looksLikePlaceholder(url)) {
    const lazyAttrs = [
      "data-src",
      "data-lazy-src",
      "data-original",
      "data-srcset",
      "data-actualsrc",
    ];
    for (const attr of lazyAttrs) {
      const val = imgNode.getAttribute(attr);
      if (val && !looksLikePlaceholder(val)) {
        url = val.split(",")[0].trim().split(" ")[0];
        break;
      }
    }
  }
  return url;
}

// 🧠 URL cruda de una imagen puesta como CSS background-image
function getRawBackgroundUrl(el) {
  const bg = window.getComputedStyle(el).backgroundImage;
  if (!bg || bg === "none") return null;
  const match = bg.match(/url\(["']?([^"')]+)["']?\)/);
  if (!match || !match[1]) return null;
  if (looksLikePlaceholder(match[1])) return null;
  return match[1];
}

// 🧠 URL cruda de un <image> dentro de SVG
function getRawSvgUrl(el) {
  const href = el.getAttribute("href") || el.getAttribute("xlink:href");
  if (!href || looksLikePlaceholder(href)) return null;
  return href;
}

// ¿Sirve esta URL como miniatura descargable? (no blob:, no placeholder)
function usableThumbUrl(url) {
  return !!url && !url.startsWith("blob:") && !looksLikePlaceholder(url);
}

// 🧠 Miniatura de un <video>. Orden:
//   1) atributo poster
//   2) <img> dentro del reproductor (X a veces deja la miniatura como <img>)
//   3) background-image de algún elemento del reproductor
// Devuelve "" si no hay ninguna (entonces se captura un fotograma).
function getRawUrlFromVideo(videoNode) {
  if (!videoNode) return "";

  const poster = videoNode.poster || videoNode.getAttribute("poster") || "";
  if (usableThumbUrl(poster)) return poster;

  let container = null;
  try {
    container =
      videoNode.closest('[data-testid="videoPlayer"]') ||
      videoNode.closest('[data-testid="videoComponent"]') ||
      videoNode.closest('[data-testid="tweetPhoto"]') ||
      videoNode.parentElement;
  } catch (e) {}
  if (!container) return "";

  try {
    // 2) <img>: preferir miniaturas de video de twimg; si no, la primera usable
    let fallbackImg = "";
    for (const img of container.querySelectorAll("img")) {
      const u = getRawUrlFromImg(img);
      if (!usableThumbUrl(u)) continue;
      if (/video_thumb/i.test(u)) return u;
      if (!fallbackImg) fallbackImg = u;
    }
    if (fallbackImg) return fallbackImg;

    // 3) background-image (acotado para no recorrer árboles enormes)
    const nodes = container.querySelectorAll("div, span");
    const max = Math.min(nodes.length, 150);
    for (let i = 0; i < max; i++) {
      const u = getRawBackgroundUrl(nodes[i]);
      if (usableThumbUrl(u)) return u;
    }
  } catch (e) {}

  // 4) Ancestros (hasta 5 niveles): en Instagram la portada suele ser un
  // <img> hermana del <video>, no un hijo de su contenedor inmediato.
  // Solo se acepta una imagen de tamaño parecido al video (descarta avatares).
  try {
    const vr = videoNode.getBoundingClientRect();
    let p = videoNode.parentElement;
    for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
      for (const img of p.querySelectorAll("img")) {
        const ir = img.getBoundingClientRect();
        if (ir.width < vr.width * 0.6 || ir.height < vr.height * 0.6) continue;
        const u = getRawUrlFromImg(img);
        if (usableThumbUrl(u)) return u;
      }
    }
  } catch (e) {}
  return "";
}

// ───────────────────────── Fotograma de respaldo ─────────────────────────

// Captura el fotograma actual del <video> a JPEG. Funciona con blob:/MSE
// (mismo origen). Falla si el video no tiene datos aún o el canvas queda
// "tainted" (video cross-origin sin CORS, p. ej. un mp4 directo de GIF).
function captureVideoFrame(video) {
  return new Promise((resolve) => {
    try {
      if (!video || video.readyState < 2 || !video.videoWidth) {
        resolve(null);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.95);
    } catch (e) {
      log("captureVideoFrame falló:", e && e.name);
      resolve(null);
    }
  });
}

function saveBlob(blob, name) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = name;
  a.style.display = "none";
  (document.body || document.documentElement).appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
}

function frameFileName() {
  const m = location.pathname.match(/status\/(\d+)/);
  const id = m ? m[1] : "video";
  return `ImgGrab_${id}_frame_${Date.now()}.jpg`;
}

async function saveVideoFrame(video) {
  const blob = await captureVideoFrame(video);
  if (!blob) return false;
  saveBlob(blob, frameFileName());
  return true;
}

// ───────────────────────── Descarga unificada ─────────────────────────

function flashButton(symbol) {
  downloadBtn.textContent = symbol;
  setTimeout(() => {
    downloadBtn.textContent = BUTTON_ICON_DEFAULT;
  }, 900);
}

function sendDownload(urls) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ accion: "descargar", urls }, (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        resolve(res);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

// Descarga un candidato: primero por URL (con respaldo entre variantes) y,
// si es un video y no hubo URL válida, captura un fotograma.
async function triggerDownload(target) {
  if (!target) return;
  const urls = buildUrlCandidates(target.raw);
  log("descargar", target.kind, urls);

  if (urls.length) {
    const res = await sendDownload(urls);
    if (res && res.ok) {
      flashButton("✅");
      return;
    }
    log("ninguna URL funcionó");
  }

  if (target.kind === "video") {
    const ok = await saveVideoFrame(target.el);
    log("fotograma", ok);
    flashButton(ok ? "🎞️" : "⚠️");
    return;
  }
  flashButton("⚠️");
}

// ───────────────────────── Detección bajo el cursor ─────────────────────────

// 🎯 Recorre los elementos apilados visualmente bajo el cursor (no la
// cadena de ancestros) con elementsFromPoint, para atravesar capas
// transparentes de interacción (Instagram, X). Como downloadBtn tiene
// pointer-events:none, nunca aparece en la lista.
function findImageCandidate(e) {
  const path = document.elementsFromPoint(e.clientX, e.clientY);

  // 1️⃣ Un <img> real
  for (const el of path) {
    if (el instanceof Element && el.tagName === "IMG") {
      return { el, kind: "img", raw: getRawUrlFromImg(el) };
    }
  }

  // 2️⃣ Un <image> de SVG
  for (const el of path) {
    if (el instanceof Element && el.tagName.toLowerCase() === "image") {
      const raw = getRawSvgUrl(el);
      if (raw) return { el, kind: "svg", raw };
    }
  }

  // 2️⃣➕ Un <video> (videos y GIFs de X, Reels, etc.)
  // Con miniatura → se descarga la miniatura. Sin miniatura: en X se deja
  // como candidato de último recurso (fotograma) y antes se prueban los
  // background-image; en otros sitios no, para no poner el botón sobre
  // cualquier reproductor.
  let videoFallback = null;
  for (const el of path) {
    if (!(el instanceof Element) || el.tagName !== "VIDEO") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 30 || rect.height < 30) continue;
    const raw = getRawUrlFromVideo(el);
    if (raw) return { el, kind: "video", raw };
    if (!videoFallback && allowsFrameFallback()) videoFallback = { el, kind: "video", raw: "" };
  }

  // 3️⃣ Un elemento con background-image de tamaño razonable
  for (const el of path) {
    if (!(el instanceof Element)) continue;
    if (el === document.documentElement || el === document.body) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 30 || rect.height < 30) continue;
    const raw = getRawBackgroundUrl(el);
    if (raw) return { el, kind: "bg", raw };
  }

  // 4️⃣ Último recurso en X: fotograma del video
  return videoFallback;
}

function hideButton() {
  downloadBtn.style.display = "none";
  downloadBtn.style.opacity = "0";
  downloadBtn.style.filter = "none";
  downloadBtn.style.boxShadow = BUTTON_SHADOW_DEFAULT;
  currentTarget = null;
}

// 2. MOTOR RAYO X
let lastMove = 0;
document.addEventListener("mousemove", (e) => {
  lastMouseX = e.clientX;
  lastMouseY = e.clientY;
  if (e.timeStamp - lastMove < 50) return;
  lastMove = e.timeStamp;

  const candidate = findImageCandidate(e);
  const targetEl = candidate ? candidate.el : null;

  // 🛡️ LÓGICA "NO MOLESTAR"
  if (targetEl && targetEl === suppressTarget) {
    hideButton();
    return;
  }
  if (targetEl !== suppressTarget) {
    suppressTarget = null;
  }

  if (candidate) {
    const isNewTarget = !currentTarget || currentTarget.el !== candidate.el;
    currentTarget = candidate;

    let rect = candidate.el.getBoundingClientRect();
    if (rect.width > 30 && rect.height > 30) {
      downloadBtn.style.display = "flex";

      // 🎨 Camaleón de Color según la web
      if (window.location.hostname.includes("instagram.com")) {
        downloadBtn.style.background = "#E1306C";
      } else if (isXHost()) {
        downloadBtn.style.background = "#000000";
      } else {
        downloadBtn.style.background = "#1a73e8";
      }

      // 📍 Centrado sobre la imagen
      const centerX = rect.left + rect.width / 2 - 17.5;
      const centerY = rect.top + rect.height / 2 - 17.5;
      downloadBtn.style.left =
        Math.min(Math.max(5, centerX), window.innerWidth - 40) + "px";
      downloadBtn.style.top =
        Math.min(Math.max(5, centerY), window.innerHeight - 40) + "px";

      if (isNewTarget) {
        buttonShownAt = performance.now();
        downloadBtn.style.opacity = "0.55";
        downloadBtn.style.transform = "scale(0.9)";
        requestAnimationFrame(() => {
          downloadBtn.style.opacity = "1";
        });
        setTimeout(() => {
          if (currentTarget && currentTarget.el === candidate.el) {
            downloadBtn.style.transform = "scale(1)";
          }
        }, BUTTON_ARM_DELAY_MS);
      }

      // ✨ EFECTO HOVER manual (el botón tiene pointer-events:none)
      if (pointInButtonRect(e.clientX, e.clientY)) {
        downloadBtn.style.filter = BUTTON_FILTER_HOVER;
        downloadBtn.style.boxShadow = BUTTON_SHADOW_HOVER;
      } else {
        downloadBtn.style.filter = "none";
        downloadBtn.style.boxShadow = BUTTON_SHADOW_DEFAULT;
      }
    }
  } else {
    hideButton();
  }
});

// 3. CLIC / CLIC DERECHO — detectados a nivel de documento por coordenadas,
// ya que el botón (pointer-events:none) nunca recibe eventos directamente.
function pointInButtonRect(x, y) {
  if (downloadBtn.style.display !== "flex") return false;
  const rect = downloadBtn.getBoundingClientRect();
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

document.addEventListener(
  "click",
  (e) => {
    if (!pointInButtonRect(e.clientX, e.clientY)) return;
    if (!currentTarget) return;

    // Nunca dejar que la pulsación llegue al sitio (evita abrir el visor)
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    // 🙈 Shift/Ctrl/Cmd + clic = ocultar sin descargar
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      suppressTarget = currentTarget.el;
      hideButton();
      return;
    }

    // 🛡️ Anti-clic-accidental
    if (performance.now() - buttonShownAt < BUTTON_ARM_DELAY_MS) return;

    // 🛡️ Anti-doble-descarga
    if (performance.now() - lastDownloadAt < DOWNLOAD_COOLDOWN_MS) return;
    lastDownloadAt = performance.now();

    triggerDownload(currentTarget);
  },
  true,
);

document.addEventListener(
  "contextmenu",
  (e) => {
    if (!pointInButtonRect(e.clientX, e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    suppressTarget = currentTarget ? currentTarget.el : null;
    hideButton();
  },
  true,
);

// 3️⃣➕ En cada clic derecho recuerda qué <video> hay bajo el cursor
// (o null). El menú nativo de Chrome no entrega el poster ni, en X,
// siquiera el contexto "video" (capas transparentes encima).
document.addEventListener(
  "contextmenu",
  (e) => {
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    lastContextVideo = null;
    try {
      const stacked = document.elementsFromPoint(e.clientX, e.clientY);
      for (const el of stacked) {
        if (el instanceof Element && el.tagName === "VIDEO") {
          lastContextVideo = el;
          break;
        }
      }
    } catch (err) {}
  },
  true,
);

// ───────────────────────── Alt+D: post central ─────────────────────────

function findCenterTarget() {
  const posts = document.querySelectorAll(
    'article, [role="presentation"], [role="dialog"], .x1lliihq, [data-testid="tweet"]',
  );
  let bestPost = null;
  let minDistance = Infinity;
  const centerY = window.innerHeight / 2;
  posts.forEach((post) => {
    const rect = post.getBoundingClientRect();
    if (rect.height === 0) return;
    const postCenter = rect.top + rect.height / 2;
    const distance = Math.abs(postCenter - centerY);
    if (distance < minDistance) {
      minDistance = distance;
      bestPost = post;
    }
  });

  let best = null;
  let maxArea = 0;
  if (bestPost) {
    // Fotos: la <img> más grande del post
    bestPost.querySelectorAll("img").forEach((img) => {
      const r = img.getBoundingClientRect();
      const area = img.width * img.height || r.width * r.height;
      if (area > maxArea) {
        const raw = getRawUrlFromImg(img);
        if (raw) {
          maxArea = area;
          best = { el: img, kind: "img", raw };
        }
      }
    });
    // Videos / GIFs: el <video> más grande. En X cuenta aunque no tenga
    // miniatura (se capturará un fotograma); fuera de X solo con miniatura.
    bestPost.querySelectorAll("video").forEach((video) => {
      const r = video.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > maxArea) {
        const raw = getRawUrlFromVideo(video);
        if (raw || allowsFrameFallback()) {
          maxArea = area;
          best = { el: video, kind: "video", raw };
        }
      }
    });
  }

  // Fallback geométrico: video abierto en modal, sin post central
  if (!best) {
    try {
      const stacked = document.elementsFromPoint(
        window.innerWidth / 2,
        window.innerHeight / 2,
      );
      for (const el of stacked) {
        if (!(el instanceof Element)) continue;
        if (el.tagName === "VIDEO") {
          const raw = getRawUrlFromVideo(el);
          if (raw || allowsFrameFallback()) {
            best = { el, kind: "video", raw };
            break;
          }
        }
        if (el.tagName === "IMG") {
          const raw = getRawUrlFromImg(el);
          if (raw) {
            best = { el, kind: "img", raw };
            break;
          }
        }
      }
    } catch (e) {}
  }
  return best;
}

// 4. MENSAJES DEL BACKGROUND (Alt+D y menú contextual)
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "downloadCenter") {
    const target = findCenterTarget();
    log("Alt+D →", target && target.kind, target && target.raw);
    if (target) triggerDownload(target);
    sendResponse({ ok: !!target });
    return false;
  }

  if (request.action === "downloadVideoThumb") {
    let video =
      lastContextVideo && lastContextVideo.isConnected ? lastContextVideo : null;
    if (!video && lastMouseX !== null && lastMouseY !== null) {
      try {
        const stacked = document.elementsFromPoint(lastMouseX, lastMouseY);
        video = stacked.find((el) => el instanceof Element && el.tagName === "VIDEO") || null;
      } catch (e) {}
    }
    if (video) {
      // Acción explícita del usuario: se permite el fotograma en cualquier sitio.
      triggerDownload({ el: video, kind: "video", raw: getRawUrlFromVideo(video) });
    }
    sendResponse({ ok: !!video });
    return false;
  }
});
