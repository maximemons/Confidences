/**
 * Vidéo d'une page : un lien YouTube, un lien Vimeo, ou un lien direct vers un
 * fichier vidéo (.mp4, .webm…). Rien n'est stocké dans la confidence à part
 * l'adresse et les réglages de lecture : les vidéos ne tiendraient pas dans la
 * limite de 1 Mio d'un document Firestore.
 *
 * Une page affiche une image OU une vidéo (`slide.mediaType`), jamais les deux.
 * Le cadrage (format, position, taille, contour) est partagé avec l'image :
 * il est lu dans `slide.image` (voir normalizeImage).
 *
 * Réglages de lecture (`slide.video`) :
 *  - autoplay : démarrer dès l'arrivée sur la page (sinon, bouton ▶) ;
 *  - muted    : son coupé au départ (sinon, son activé) ;
 *  - loop     : relancer la vidéo à la fin.
 */

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID = /^\d{5,12}$/;
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i;
const YOUTUBE_HOSTS = ["youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"];
const EMBED_RATIO = 16 / 9;

export const VIDEO_ERRORS = {
  invalid: "Ce lien n'est pas valide. Collez l'adresse complète de la vidéo.",
  insecure: "Le lien doit commencer par https://.",
  unreadable:
    "Impossible de lire cette vidéo. Vérifiez que le lien mène directement à un fichier vidéo (MP4 conseillé) et qu'il est accessible publiquement."
};

/* ---------------- Analyse d'un lien ---------------- */

/**
 * Analyse un lien collé par l'utilisateur.
 * Renvoie `{ kind, provider, id, hash, url }` ou `{ error }`.
 *  - YouTube / Vimeo : `kind: "embed"`, lecteur intégré (l'adresse du lecteur est
 *    reconstruite à partir de l'identifiant, jamais copiée telle quelle) ;
 *  - tout autre lien https : `kind: "file"`, lu comme un fichier vidéo
 *    (vérifié ensuite avec probeVideoFile).
 */
export function parseVideoUrl(input) {
  let u;
  try {
    u = new URL(String(input || "").trim());
  } catch {
    return { error: VIDEO_ERRORS.invalid };
  }
  if (u.protocol === "http:") return { error: VIDEO_ERRORS.insecure };
  if (u.protocol !== "https:") return { error: VIDEO_ERRORS.invalid };

  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const base = { kind: "embed", provider: "", id: "", hash: "", url: u.href };

  let ytId = "";
  if (host === "youtu.be") ytId = parts[0] || "";
  else if (YOUTUBE_HOSTS.includes(host)) {
    if (parts[0] === "watch") ytId = u.searchParams.get("v") || "";
    else if (["shorts", "embed", "live", "v"].includes(parts[0])) ytId = parts[1] || "";
  }
  if (ytId) {
    return YOUTUBE_ID.test(ytId)
      ? { ...base, provider: "youtube", id: ytId }
      : { error: VIDEO_ERRORS.invalid };
  }

  if (host === "vimeo.com" || host === "player.vimeo.com") {
    const idIndex = parts.findIndex((p) => VIMEO_ID.test(p));
    if (idIndex === -1) return { error: VIDEO_ERRORS.invalid };
    // Vidéos non répertoriées : le « hash » suit l'identifiant (ou vient en ?h=).
    const next = parts[idIndex + 1] || "";
    const hash = VIMEO_HASH.test(next) ? next : u.searchParams.get("h") || "";
    return {
      ...base,
      provider: "vimeo",
      id: parts[idIndex],
      hash: VIMEO_HASH.test(hash) ? hash : ""
    };
  }

  return { kind: "file", provider: "", id: "", hash: "", url: u.href };
}

/**
 * Vérifie qu'un lien direct est bien une vidéo lisible par ce navigateur
 * (accessible, format et codec pris en charge). Résout avec les dimensions.
 */
export function probeVideoFile(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    let done = false;
    const finish = (ok, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      if (ok) resolve(value);
      else reject(new Error(VIDEO_ERRORS.unreadable));
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    video.addEventListener("loadedmetadata", () =>
      finish(true, { width: video.videoWidth, height: video.videoHeight, duration: video.duration })
    );
    video.addEventListener("error", () => finish(false));
    video.src = url;
  });
}

/* ---------------- Réglages de la page ---------------- */

/** Complète `slide.video` (pages créées avant la vidéo : aucune vidéo). */
export function normalizeVideo(slide) {
  const v = slide.video && typeof slide.video === "object" ? slide.video : (slide.video = {});
  v.kind = v.kind === "embed" || v.kind === "file" ? v.kind : "";
  v.provider = v.provider === "youtube" || v.provider === "vimeo" ? v.provider : "";
  v.id = typeof v.id === "string" ? v.id : "";
  v.hash = typeof v.hash === "string" ? v.hash : "";
  v.url = typeof v.url === "string" ? v.url : "";
  v.autoplay = v.autoplay !== false; // par défaut : lecture automatique
  v.muted = v.muted !== false; // par défaut : son coupé au départ
  v.loop = v.loop === true; // par défaut : pas de boucle
  return v;
}

/** Retire la vidéo d'une page (les réglages de lecture sont conservés). */
export function clearVideo(slide) {
  const v = normalizeVideo(slide);
  v.kind = "";
  v.provider = "";
  v.id = "";
  v.hash = "";
  v.url = "";
}

/**
 * Vidéo à afficher pour cette page, ou null : la page est en mode « vidéo »
 * et le lien enregistré est exploitable. Ne modifie pas la page.
 */
export function activeVideo(slide) {
  if (slide?.mediaType !== "video" || !slide.video || typeof slide.video !== "object") return null;
  const v = slide.video;
  const ok =
    v.kind === "embed"
      ? (v.provider === "youtube" && YOUTUBE_ID.test(v.id || "")) ||
        (v.provider === "vimeo" && VIMEO_ID.test(v.id || "") && (!v.hash || VIMEO_HASH.test(v.hash)))
      : v.kind === "file" && /^https:\/\//i.test(v.url || "");
  if (!ok) return null;
  return {
    kind: v.kind,
    provider: v.provider || "",
    id: v.id || "",
    hash: v.hash || "",
    url: v.url || "",
    autoplay: v.autoplay !== false,
    muted: v.muted !== false,
    loop: v.loop === true
  };
}

export function videoLabel(v) {
  if (v.provider === "youtube") return "YouTube";
  if (v.provider === "vimeo") return "Vimeo";
  return "Fichier vidéo";
}

/* ---------------- Rendu ---------------- */

const PLAY_BADGE =
  '<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="30" fill="rgba(0,0,0,.55)"/><path d="M26 20l20 12-20 12z" fill="#fff"/></svg>';

/**
 * Dimensionne le cadre de la vidéo en unités de conteneur (cqw / cqh), comme
 * une image : « Remplir » = un cadre de N % de la page, « Ajuster » = la vidéo
 * entière, à ses proportions, dans ce cadre. `ratio` peut n'être connu qu'après
 * le chargement des métadonnées (fichier vidéo).
 */
function sizeBox(box, im, ratio, whenRatioKnown) {
  const s = im.scale;
  box.style.width = `${s}cqw`;
  box.style.height = `${s}cqh`;
  if (im.fit !== "contain") return;
  const apply = (r) => {
    if (!r || !Number.isFinite(r)) return;
    box.style.width = `min(${s}cqw, ${+(s * r).toFixed(3)}cqh)`;
    box.style.height = `min(${s}cqh, ${+(s / r).toFixed(3)}cqw)`;
  };
  if (ratio) apply(ratio);
  else whenRatioKnown?.(apply);
}

function makeBox(im) {
  const box = document.createElement("div");
  box.className = "slide__media";
  // left/top en % de la page puis translate en % du cadre : même logique que l'image.
  box.style.left = `${im.posX}%`;
  box.style.top = `${im.posY}%`;
  box.style.transform = `translate(-${im.posX}%, -${im.posY}%)`;
  if (im.borderWidth > 0) {
    box.style.border = `calc(${im.borderWidth} * 0.4cqmin) solid ${im.borderColor}`;
  }
  return box;
}

function fillStyle(el, im) {
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.objectFit = im.fit === "contain" ? "contain" : "cover";
  el.style.objectPosition = `${im.posX}% ${im.posY}%`;
}

function addBadge(box) {
  const badge = document.createElement("span");
  badge.className = "slide__video-badge";
  badge.innerHTML = PLAY_BADGE;
  box.appendChild(badge);
}

function embedUrl(v, { autoplay, muted }) {
  if (v.provider === "youtube") {
    const p = new URLSearchParams({
      autoplay: autoplay ? "1" : "0",
      mute: muted ? "1" : "0",
      controls: "0",
      playsinline: "1",
      rel: "0",
      modestbranding: "1",
      iv_load_policy: "3",
      disablekb: "1",
      fs: "0",
      enablejsapi: "1",
      origin: location.origin
    });
    if (v.loop) {
      p.set("loop", "1");
      p.set("playlist", v.id);
    }
    return `https://www.youtube-nocookie.com/embed/${v.id}?${p}`;
  }
  const p = new URLSearchParams({
    autoplay: autoplay ? "1" : "0",
    muted: muted ? "1" : "0",
    loop: v.loop ? "1" : "0",
    playsinline: "1",
    controls: "0",
    title: "0",
    byline: "0",
    portrait: "0",
    dnt: "1"
  });
  if (v.hash) p.set("h", v.hash);
  return `https://player.vimeo.com/video/${v.id}?${p}`;
}

/**
 * Dessine la vidéo dans `wrap` (le calque de l'image : position absolue, plein cadre).
 *  - `live: false` (éditeur, miniatures) : image fixe + pastille ▶, rien ne se
 *    lit et aucun lecteur tiers n'est chargé ;
 *  - `live: true` (lecteur) : vrai lecteur. Renvoie un contrôleur
 *    ({ state, muted, soundBlocked, start, play, pause, setMuted, subscribe, destroy }).
 */
export function renderVideoMedia(wrap, v, im, live) {
  const box = makeBox(im);
  wrap.appendChild(box);
  return live ? renderLive(box, v, im) : (renderStatic(box, v, im), null);
}

function renderStatic(box, v, im) {
  if (v.kind === "file") {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    fillStyle(video, im);
    sizeBox(box, im, 0, (apply) =>
      video.addEventListener("loadedmetadata", () => apply(video.videoWidth / video.videoHeight), { once: true })
    );
    // #t=0.001 : affiche la première image sans lancer la lecture (iOS).
    video.src = `${v.url}#t=0.001`;
    video.addEventListener("error", () => markError(box));
    box.appendChild(video);
  } else {
    sizeBox(box, im, EMBED_RATIO);
    if (v.provider === "youtube") {
      const img = document.createElement("img");
      img.alt = "";
      fillStyle(img, im);
      img.src = `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`;
      box.appendChild(img);
    } else {
      box.classList.add("slide__media--placeholder");
      const label = document.createElement("span");
      label.className = "slide__media-label";
      label.textContent = "Vimeo";
      box.appendChild(label);
    }
  }
  addBadge(box);
}

function markError(box) {
  if (box.querySelector(".slide__media-error")) return;
  const msg = document.createElement("span");
  msg.className = "slide__media-error";
  msg.textContent = "Vidéo indisponible";
  box.appendChild(msg);
}

/* ---- Lecture (lecteur) ---- */

function baseController() {
  const listeners = new Set();
  const ctl = {
    state: "idle", // idle (jamais lancée) | playing | paused | ended
    muted: true,
    soundBlocked: false, // le son voulu a été refusé par le navigateur
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit() {
      listeners.forEach((fn) => fn(ctl));
    },
    clearListeners() {
      listeners.clear();
    }
  };
  return ctl;
}

function renderLive(box, v, im) {
  return v.kind === "file" ? liveFile(box, v, im) : liveEmbed(box, v, im);
}

function liveFile(box, v, im) {
  const ctl = baseController();
  const video = document.createElement("video");
  video.playsInline = true;
  video.preload = "auto";
  video.loop = v.loop;
  video.muted = v.muted;
  video.controls = false;
  ctl.muted = v.muted;
  fillStyle(video, im);
  sizeBox(box, im, 0, (apply) =>
    video.addEventListener("loadedmetadata", () => apply(video.videoWidth / video.videoHeight), { once: true })
  );
  video.src = v.url;
  video.addEventListener("error", () => markError(box));
  box.appendChild(video);

  video.addEventListener("play", () => {
    ctl.state = "playing";
    ctl.emit();
  });
  video.addEventListener("pause", () => {
    if (video.ended) return;
    ctl.state = "paused";
    ctl.emit();
  });
  video.addEventListener("ended", () => {
    ctl.state = "ended";
    ctl.emit();
  });
  video.addEventListener("volumechange", () => {
    ctl.muted = video.muted || video.volume === 0;
    ctl.emit();
  });

  ctl.play = async () => {
    try {
      if (video.ended) video.currentTime = 0;
      await video.play();
    } catch {
      // Son refusé (pas encore de geste de l'utilisateur) : on démarre sans le son.
      if (!video.muted) {
        video.muted = true;
        ctl.soundBlocked = true;
        try {
          await video.play();
        } catch {
          /* la lecture démarrera au toucher du bouton ▶ */
        }
      }
    }
    ctl.emit();
  };
  ctl.pause = () => video.pause();
  ctl.setMuted = (muted) => {
    video.muted = muted;
    if (!muted) {
      if (video.volume === 0) video.volume = 1;
      ctl.soundBlocked = false;
    }
    ctl.muted = muted;
    ctl.emit();
  };
  ctl.start = () => {
    if (v.autoplay) ctl.play();
  };
  ctl.destroy = () => {
    ctl.clearListeners();
    video.pause();
    video.removeAttribute("src");
    video.load();
  };
  return ctl;
}

function liveEmbed(box, v, im) {
  const ctl = baseController();
  const youtube = v.provider === "youtube";
  const origin = youtube ? "https://www.youtube-nocookie.com" : "https://player.vimeo.com";

  // Un navigateur ne lance pas un son sans geste préalable du lecteur : dans ce
  // cas on démarre sans le son, et le bouton « son » reste mis en avant.
  const soundAllowed = navigator.userActivation?.hasBeenActive ?? false;
  const startMuted = v.muted || !soundAllowed;
  ctl.muted = startMuted;
  ctl.soundBlocked = !v.muted && !soundAllowed;

  sizeBox(box, im, EMBED_RATIO);
  const iframe = document.createElement("iframe");
  iframe.title = "Vidéo";
  iframe.tabIndex = -1;
  iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture");
  iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  iframe.style.border = "0";
  iframe.style.pointerEvents = "none"; // les touchers servent à changer de page
  if (im.fit === "contain") {
    iframe.style.width = "100%";
    iframe.style.height = "100%";
  } else {
    // « Remplir » : le lecteur est agrandi pour couvrir le cadre, l'excédent est rogné.
    box.style.containerType = "size";
    iframe.style.position = "absolute";
    iframe.style.width = `max(100cqw, ${+(100 * EMBED_RATIO).toFixed(3)}cqh)`;
    iframe.style.height = `max(100cqh, ${+(100 / EMBED_RATIO).toFixed(3)}cqw)`;
    iframe.style.left = `${im.posX}%`;
    iframe.style.top = `${im.posY}%`;
    iframe.style.transform = `translate(-${im.posX}%, -${im.posY}%)`;
  }
  iframe.src = embedUrl(v, { autoplay: v.autoplay, muted: startMuted });
  box.appendChild(iframe);

  const send = (msg) => {
    try {
      iframe.contentWindow?.postMessage(JSON.stringify(msg), origin);
    } catch {
      /* lecteur pas encore prêt */
    }
  };
  const command = youtube
    ? (func, args = []) => send({ event: "command", func, args })
    : (method, value) => send(value === undefined ? { method } : { method, value });

  const onMessage = (e) => {
    if (e.source !== iframe.contentWindow) return;
    let data = e.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (!data || typeof data !== "object") return;
    let next = null;
    if (youtube) {
      const code = data.event === "onStateChange" ? data.info : data.info?.playerState;
      if (code === 1) next = "playing";
      else if (code === 2) next = "paused";
      else if (code === 0) next = "ended";
      if (typeof data.info?.muted === "boolean") ctl.muted = data.info.muted;
    } else if (data.event === "play") next = "playing";
    else if (data.event === "pause") next = "paused";
    else if (data.event === "ended") next = "ended";
    if (next) ctl.state = next;
    ctl.emit();
  };
  window.addEventListener("message", onMessage);

  iframe.addEventListener("load", () => {
    if (youtube) {
      send({ event: "listening", id: 1, channel: "widget" });
    } else {
      ["play", "pause", "ended"].forEach((value) => send({ method: "addEventListener", value }));
    }
  });

  ctl.play = () => {
    ctl.state = "playing";
    youtube ? command("playVideo") : command("play");
    ctl.emit();
  };
  ctl.pause = () => {
    ctl.state = "paused";
    youtube ? command("pauseVideo") : command("pause");
    ctl.emit();
  };
  ctl.setMuted = (muted) => {
    if (youtube) {
      command(muted ? "mute" : "unMute");
      if (!muted) command("setVolume", [100]);
    } else {
      command("setMuted", muted);
      if (!muted) command("setVolume", 1);
    }
    ctl.muted = muted;
    if (!muted) ctl.soundBlocked = false;
    ctl.emit();
  };
  ctl.start = () => {
    // La lecture automatique est demandée dans l'adresse du lecteur.
    if (v.autoplay) {
      ctl.state = "playing";
      ctl.emit();
    }
  };
  ctl.destroy = () => {
    ctl.clearListeners();
    window.removeEventListener("message", onMessage);
    iframe.src = "about:blank";
  };
  return ctl;
}
