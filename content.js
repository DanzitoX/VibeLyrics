(() => {
  "use strict";
  const { parseLrc, buildTimeline, activeIndex, parseTitle, rank, similarity } = window.YTSL;

  const DEFAULTS = { enabled: true, mode: "original", lang: "pt", fontSize: 22, background: true, minimized: false };
  const LANGS = { pt: "Português", en: "Inglês", es: "Espanhol", fr: "Francês", it: "Italiano", de: "Alemão", ja: "Japonês", ko: "Coreano" };

  let settings = { ...DEFAULTS };
  let ui = null;
  let song = null;       // estado da música atual
  let generation = 0;    // descarta respostas de vídeos anteriores
  let userScrolledAt = 0;
  let waiting = null;    // { id, since } enquanto o título da página carrega
  let lastTitle = "";    // título do vídeo anterior (evita ler título velho)
  let background = null; // fundo animado
  let hue = -1;
  let paintedId = null;
  let css = "";

  const alive = () => !!chrome.runtime?.id;
  const videoEl = () => document.querySelector("video.html5-main-video") || document.querySelector("video");
  const videoId = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null);
  const adPlaying = () => !!document.querySelector(".html5-video-player.ad-showing");

  async function send(msg) {
    const res = await chrome.runtime.sendMessage(msg);
    if (!res?.ok) throw new Error(res?.error || "sem resposta");
    return res.data;
  }

  // ---------- armazenamento ----------
  const key = (id) => "video:" + id;
  async function loadSaved(id) {
    return (await chrome.storage.local.get(key(id)))[key(id)] || null;
  }
  async function save() {
    if (!song?.record) return;
    const { id } = song;
    const { index = [] } = await chrome.storage.local.get("index");
    const next = [id, ...index.filter((x) => x !== id)];
    const old = next.splice(100); // guarda só as 100 músicas mais recentes
    if (old.length) await chrome.storage.local.remove(old.map(key));
    await chrome.storage.local.set({ [key(id)]: { ...song.record, offset: song.offset }, index: next });
  }

  // ---------- interface ----------
  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }
  function button(label, title, onClick, className = "") {
    return el("button", { type: "button", textContent: label, title, className, onclick: onClick });
  }

  function createUI() {
    const host = el("div", { id: "vibe-host" });
    const shadow = host.attachShadow({ mode: "open" });
    shadow.append(el("style", { textContent: css }));

    // Impede que o YouTube trate o que se digita aqui como atalho (k, f, espaço...).
    for (const type of ["keydown", "keyup", "keypress"]) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }

    const title = el("strong");
    const artist = el("span");
    const collapse = button("⌃", "Minimizar", () => toggleMinimized(), "icon collapse-btn");
    const expand = button("⤢", "Tela grande", () => setExpanded(!ui.panel.classList.contains("expanded")), "icon expand-btn");
    const header = el("header", {},
      el("div", { className: "meta" }, title, artist),
      button("⌕", "Buscar outra letra", () => toggleSearch(), "icon search-btn"),
      expand,
      button("✕", "Desligar letras", () => { setExpanded(false); chrome.storage.sync.set({ enabled: false }); }, "icon close-btn"),
      collapse);
    header.onclick = (e) => { if (!e.target.closest("button")) toggleMinimized(); };

    const tabs = el("nav", { className: "tabs" });
    for (const [mode, label] of [["original", "Original"], ["translated", "Tradução"], ["both", "Ambas"]]) {
      const tab = button(label, label, () => chrome.storage.sync.set({ mode }));
      tab.dataset.mode = mode;
      tabs.append(tab);
    }
    const lang = el("select", { title: "Idioma da tradução", onchange: () => chrome.storage.sync.set({ lang: lang.value }) });
    for (const [code, name] of Object.entries(LANGS)) lang.append(el("option", { value: code, textContent: name }));
    tabs.append(lang);

    const input = el("input", { type: "search", placeholder: "Artista e nome da música" });
    const file = el("input", { type: "file", accept: ".lrc,.txt", hidden: true, onchange: () => importFile(file) });
    const results = el("ul");
    const search = el("form", { className: "search", hidden: true },
      el("div", { className: "row" }, input, el("button", { type: "submit", textContent: "Buscar" })),
      results,
      button("Usar um arquivo .lrc meu", "Carregar letra do computador", () => file.click(), "link"),
      file);
    search.onsubmit = (e) => { e.preventDefault(); manualSearch(input.value.trim()); };

    const status = el("p", { className: "status", role: "status" });
    const list = el("div", { className: "lines" });
    for (const type of ["wheel", "touchmove", "pointerdown"]) {
      list.addEventListener(type, () => (userScrolledAt = Date.now()), { passive: true });
    }

    const offsetLabel = el("output");
    const footer = el("footer", {},
      el("span", { textContent: "Ajuste" }),
      button("−0,5s", "Letra está adiantada: atrasar", () => nudge(-0.5)),
      offsetLabel,
      button("+0,5s", "Letra está atrasada: adiantar", () => nudge(0.5)),
      button("1º verso agora", "Clique no instante em que o primeiro verso começar a ser cantado", () => markFirstVerse()),
      el("small", { textContent: "VibeLyrics © Danilo Rodrigues · Fonte: LRCLIB" }));

    const body = el("div", { className: "body" }, tabs, search, status, list, footer);
    const panel = el("section", { className: "panel" }, header, body);
    const pill = button("♪ Mostrar letra", "Ligar as letras", () => chrome.storage.sync.set({ enabled: true }), "pill");
    shadow.append(panel, pill);
    ui = { host, panel, pill, title, artist, collapse, expand, lang, tabs, search, input, results, status, list, footer, offsetLabel };
    applySettings();
  }

  // Coloca o painel no topo da barra lateral (acima da playlist).
  function placeUI() {
    if (ui.panel.classList.contains("expanded")) {
      const top = document.fullscreenElement || document.body;
      if (ui.host.parentElement !== top) { top.append(ui.host); refresh(); }
      return;
    }
    const page = "ytd-watch-flexy:not([hidden]) ";
    const target = ["#secondary-inner", "#secondary", "#below"]
      .map((sel) => document.querySelector(page + sel))
      .find((node) => node && node.getClientRects().length);
    if (target && ui.host.parentElement !== target) { target.prepend(ui.host); refresh(); }
  }

  // Força o destaque e a rolagem a serem recalculados.
  const refresh = () => { if (song) song.current = -2; userScrolledAt = 0; };

  function setExpanded(on) {
    if (!ui) return;
    ui.panel.classList.toggle("expanded", on);
    ui.expand.title = on ? "Voltar para a lateral" : "Tela grande";
    applySettings();
    placeUI();
    refresh();
  }

  function toggleMinimized() {
    if (ui.panel.classList.contains("expanded")) return;
    chrome.storage.sync.set({ minimized: !settings.minimized });
  }

  function applySettings() {
    applyBackground();
    if (!ui) return;
    const minimized = settings.minimized && !ui.panel.classList.contains("expanded");
    ui.panel.hidden = !settings.enabled;
    ui.pill.hidden = settings.enabled;
    ui.panel.classList.toggle("minimized", minimized);
    ui.collapse.title = minimized ? "Abrir letra" : "Minimizar";
    ui.collapse.setAttribute("aria-expanded", String(!minimized));
    ui.panel.style.setProperty("--size", settings.fontSize + "px");
    ui.lang.value = settings.lang;
    ui.lang.hidden = settings.mode === "original";
    for (const tab of ui.tabs.querySelectorAll("button")) {
      tab.setAttribute("aria-pressed", String(tab.dataset.mode === settings.mode));
    }
    refresh();
  }

  // ---------- fundo animado ----------
  function applyBackground() {
    const id = videoId();
    const on = settings.background && !!id;
    document.documentElement.classList.toggle("vibe-bg-on", on);
    if (!on) return;
    if (!background) {
      background = el("div", { id: "vibe-bg" }, el("i"), el("i"), el("i"), el("i"));
      background.setAttribute("aria-hidden", "true");
    }
    if (!background.isConnected) document.body.prepend(background);
    if (paintedId === id) return;
    paintedId = id;
    // Cor base tirada do código do vídeo, sempre diferente da anterior.
    let next = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
    if (hue >= 0 && Math.abs(((next - hue + 540) % 360) - 180) < 60) next = (next + 110) % 360;
    hue = next;
    [0, 70, 160, 250].forEach((step, i) => {
      background.style.setProperty(`--vibe-c${i + 1}`, `hsl(${(hue + step) % 360} 95% 55%)`);
    });
  }

  const setStatus = (text) => { ui.status.textContent = text; ui.status.hidden = !text; };

  function toggleSearch(force) {
    ui.search.hidden = force === undefined ? !ui.search.hidden : !force;
    if (!ui.search.hidden) {
      ui.input.value = song ? `${song.query.artist} ${song.query.track}`.trim() : "";
      ui.input.focus();
    }
  }

  function nudge(delta) {
    if (!song) return;
    song.offset = Math.round((song.offset + delta) * 10) / 10;
    showOffset();
    save();
  }
  function showOffset() {
    const v = song?.offset || 0;
    ui.offsetLabel.textContent = (v > 0 ? "+" : "") + v.toFixed(1).replace(".", ",") + "s";
  }

  // Para vídeos com introdução: alinha o primeiro verso com o momento atual.
  function markFirstVerse() {
    const first = song?.synced && song.lines.find((line) => !line.gap);
    const video = videoEl();
    if (!first || !video || adPlaying()) return;
    song.offset = Math.round((first.time - video.currentTime) * 10) / 10;
    showOffset();
    refresh();
    save();
  }

  // ---------- letra ----------
  function pageInfo(late) {
    // Só lê o título quando a página já trocou para o vídeo atual.
    const flexy = document.querySelector("ytd-watch-flexy");
    if (flexy?.getAttribute("video-id") && flexy.getAttribute("video-id") !== videoId()) return null;
    let title = document.querySelector("ytd-watch-metadata h1")?.textContent.trim();
    let channel = document.querySelector("ytd-watch-metadata ytd-channel-name a")?.textContent.trim() || "";
    if (!title && late) title = document.title.replace(/^\(\d+\)\s*/, "").replace(/ - YouTube$/, "").trim();
    const duration = videoEl()?.duration;
    if (!late && title === lastTitle) return null; // a página ainda mostra o anterior
    if (!title || (!channel && !late) || !Number.isFinite(duration) || adPlaying()) return null;
    return { title, channel, duration };
  }

  async function loadSong(id, info) {
    const mine = ++generation;
    lastTitle = info.title;
    const query = parseTitle(info.title, info.channel);
    song = { id, query, duration: info.duration, offset: 0, lines: [], synced: false, record: null, current: -2 };
    ui.title.textContent = query.track;
    ui.artist.textContent = query.artist;
    ui.search.hidden = true;
    ui.results.replaceChildren();
    ui.list.replaceChildren();
    showOffset();
    setStatus("Procurando a letra…");
    try {
      const saved = await loadSaved(id);
      if (mine !== generation) return;
      if (saved) {
        song.offset = saved.offset || 0;
        showOffset();
        return useRecord(saved);
      }
      const found = rank(await send({ type: "search", ...query }), query, info.duration);
      if (mine !== generation) return;
      const best = found[0];
      // Sem título parecido, melhor não mostrar a letra de outra música.
      if (!best || best.titleMatch < 0.5) {
        if (await isInstrumental(query)) {
          if (mine === generation) setStatus("♪ Faixa instrumental, sem letra.");
          return;
        }
        if (mine !== generation) return;
        setStatus("Não achei a letra desta música. Toque em ⌕ para buscar ou carregar um .lrc.");
        return;
      }
      useRecord(toRecord(best));
      save();
    } catch (err) {
      if (mine !== generation) return;
      song.failed = true;
      setStatus("Não consegui buscar a letra (" + err.message + "). Toque em ⌕ para tentar de novo.");
    }
  }

  async function isInstrumental(query) {
    const all = await send({ type: "search", ...query });
    return all.some((r) => r.instrumental && similarity(r.trackName, query.track) >= 0.8);
  }

  const toRecord = (r) => ({
    track: r.trackName, artist: r.artistName,
    synced: r.syncedLyrics || null, plain: r.plainLyrics || null, translations: {},
  });

  function useRecord(record) {
    const timed = parseLrc(record.synced);
    song.record = { translations: {}, ...record };
    song.synced = timed.length > 0;
    song.raw = song.synced
      ? timed
      : String(record.plain || record.synced || "").split(/\r?\n/).map((text) => ({ time: null, text }));
    song.lines = song.synced ? buildTimeline(timed) : song.raw.map((line, src) => ({ ...line, src }));
    ui.title.textContent = record.track || song.query.track;
    ui.artist.textContent = record.artist || song.query.artist;
    ui.footer.classList.toggle("unsynced", !song.synced);
    render();
  }

  async function render() {
    if (!song?.record) return;
    const mine = generation, current = song, { mode, lang } = settings;
    const note = current.synced ? "" : "Esta letra não tem marcação de tempo.";
    let translation = mode === "original" ? null : current.record.translations[lang];
    if (mode !== "original" && !translation) {
      paint(null, "original");
      setStatus("Traduzindo…");
      try {
        translation = await send({ type: "translate", lines: current.raw.map((l) => l.text), target: lang });
        current.record.translations[lang] = translation;
        if (current === song) save();
      } catch (err) {
        if (mine === generation) setStatus("A tradução falhou (" + err.message + "). Mostrando a original.");
        return;
      }
      // O vídeo ou a preferência pode ter mudado enquanto traduzia.
      if (mine !== generation || current !== song || mode !== settings.mode || lang !== settings.lang) return;
    }
    if (translation && translation.source?.split("-")[0] === lang) {
      paint(null, "original");
      setStatus(`A música já está em ${LANGS[lang].toLowerCase()}.`);
      return;
    }
    paint(translation, mode);
    setStatus(note);
  }

  function paint(translation, mode) {
    ui.list.replaceChildren(...song.lines.map((line, i) => {
      const original = line.text || "♪";
      const translated = (line.src !== null && translation?.lines[line.src]?.trim()) || original;
      const node = el(song.synced ? "button" : "div", { className: line.gap ? "line gap" : "line" });
      if (line.gap) node.title = "Trecho sem letra";
      node.append(el("span", { textContent: mode === "translated" ? translated : original }));
      if (mode === "both" && translated !== original) node.append(el("small", { textContent: translated }));
      if (song.synced) {
        node.type = "button";
        node.onclick = () => {
          const video = videoEl();
          if (video && !adPlaying()) video.currentTime = Math.max(0, line.time - song.offset + 0.01);
          userScrolledAt = 0;
        };
      }
      return node;
    }));
    ui.list.classList.toggle("synced", song.synced);
    ui.list.scrollTop = 0;
    song.current = -2; // força o destaque a ser reaplicado
  }

  async function manualSearch(q) {
    if (!q || !song) return;
    const mine = generation;
    const note = (text) => ui.results.replaceChildren(el("li", { textContent: text }));
    note("Buscando…");
    try {
      const found = rank(await send({ type: "search", q }), song.query, song.duration).slice(0, 8);
      if (mine !== generation) return;
      if (!found.length) return note("Nada encontrado. Tente só o nome da música.");
      ui.results.replaceChildren(...found.map((r) => {
        const time = r.duration ? `${Math.floor(r.duration / 60)}:${String(Math.round(r.duration) % 60).padStart(2, "0")}` : "";
        const info = `${r.artistName} · ${time} · ${r.syncedLyrics ? "sincronizada" : "só texto"}`;
        const choose = button("", "Usar esta letra", () => {
          song.offset = 0;
          showOffset();
          useRecord(toRecord(r));
          toggleSearch(false);
          save();
        });
        choose.append(el("b", { textContent: r.trackName }), el("small", { textContent: info }));
        return el("li", {}, choose);
      }));
    } catch (err) {
      note("Erro na busca: " + err.message);
    }
  }

  async function importFile(input) {
    const file = input.files[0];
    input.value = "";
    if (!file || !song) return;
    const text = await file.text();
    const timed = parseLrc(text).length > 0;
    song.offset = 0;
    showOffset();
    useRecord({ track: song.query.track, artist: song.query.artist, synced: timed ? text : null, plain: timed ? null : text });
    toggleSearch(false);
    save();
  }

  // ---------- sincronização ----------
  function highlight() {
    if (!song?.synced || adPlaying()) return;
    const video = videoEl();
    if (!video) return;
    const index = activeIndex(song.lines, video.currentTime + song.offset + 0.1);
    if (index === song.current) return;
    const nodes = ui.list.children;
    if (!nodes.length) return;
    song.current = index;
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle("active", i === index);
      nodes[i].classList.toggle("past", i < index);
    }
    if (Date.now() - userScrolledAt > 4000) {
      const node = nodes[Math.max(index, 0)];
      ui.list.scrollTo({ top: node.offsetTop - ui.list.clientHeight * 0.35, behavior: "smooth" });
    }
  }

  // Roda a cada quadro da tela: o destaque acompanha o vídeo sem atraso.
  function frame() {
    if (!alive()) return;
    if (ui && settings.enabled && videoId() === song?.id) highlight();
    requestAnimationFrame(frame);
  }

  // Esquece a música atual e cancela buscas em andamento.
  function reset() {
    generation++;
    song = null;
    waiting = null;
    if (alive()) chrome.runtime.sendMessage({ type: "cancel" }).catch(() => {});
    if (!ui) return;
    ui.list.replaceChildren();
    ui.results.replaceChildren();
    ui.search.hidden = true;
    ui.title.textContent = "VibeLyrics";
    ui.artist.textContent = "";
    setStatus("Carregando o vídeo…");
  }

  // Cuida da navegação do YouTube (que não recarrega a página).
  function tick() {
    if (!alive()) { // a extensão foi recarregada: limpa tudo
      clearInterval(timer);
      ui?.host.remove();
      background?.remove();
      document.documentElement.classList.remove("vibe-bg-on");
      return;
    }
    const id = videoId();
    applyBackground();
    if (!id) {
      if (song || waiting) reset();
      if (ui) {
        if (ui.panel.classList.contains("expanded")) setExpanded(false);
        ui.host.remove();
      }
      return;
    }
    if (!ui) createUI();
    placeUI();

    if (song && song.id !== id) reset();
    if (!settings.enabled || song) return;
    if (waiting?.id !== id) {
      reset();
      waiting = { id, since: Date.now() };
    }
    // Pequena espera para o YouTube atualizar título e canal.
    const waited = Date.now() - waiting.since;
    const info = waited > 800 ? pageInfo(waited > 4000) : null;
    if (info) loadSong(id, info);
  }

  let timer;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [name, { newValue }] of Object.entries(changes)) settings[name] = newValue ?? DEFAULTS[name];
    applySettings();
    if (changes.mode || changes.lang) render();
  });
  document.addEventListener("yt-navigate-start", reset);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && ui?.panel.classList.contains("expanded")) setExpanded(false);
  }, true);
  document.addEventListener("fullscreenchange", () => ui && videoId() && placeUI());

  Promise.all([
    chrome.storage.sync.get(DEFAULTS),
    fetch(chrome.runtime.getURL("styles.css")).then((res) => res.text()),
  ]).then(([stored, text]) => {
    settings = stored;
    css = text;
    timer = setInterval(tick, 250);
    requestAnimationFrame(frame);
  });
})();
