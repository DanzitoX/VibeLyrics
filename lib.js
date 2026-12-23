// Funções puras: leitura de LRC, limpeza de título e escolha da melhor letra.
(function (root) {
  "use strict";

  function parseLrc(text) {
    const out = [];
    const offsetTag = /\[offset:\s*([+-]?\d+)\s*\]/i.exec(text || "");
    const shift = offsetTag ? Number(offsetTag[1]) / 1000 : 0;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const stamps = [];
      let rest = raw.trim();
      let m;
      // Uma linha pode ter vários tempos: [00:10.00][01:20.00] refrão
      while ((m = /^\[(\d{1,3}):(\d{2}(?:[.:]\d{1,3})?)\]/.exec(rest))) {
        stamps.push(Number(m[1]) * 60 + parseFloat(m[2].replace(":", ".")));
        rest = rest.slice(m[0].length).trimStart();
      }
      for (const t of stamps) out.push({ time: Math.max(0, t - shift), text: rest.trim() });
    }
    return out.sort((a, b) => a.time - b.time);
  }

  // Índice da última linha cujo tempo já passou (busca binária).
  function activeIndex(lines, time) {
    let lo = 0, hi = lines.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].time <= time) { found = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return found;
  }

  // Linha vazia, só notas musicais ou marcação como [Instrumental].
  const INSTRUMENTAL = /^\s*(?:[♪♫🎵.\s]*|[♪♫\s]*instrumental[♪♫\s]*|[[(]\s*(?:instrumental|solo[^\])]*|guitar solo|interlude|intro|outro|music|m[úu]sica)\s*[\])])\s*$/iu;

  // O LRC só diz quando cada verso COMEÇA. Aqui estimamos quando ele termina,
  // para mostrar "♪" nas introduções, solos e pausas longas.
  // "src" é a posição na letra original (usada para achar a tradução certa).
  function buildTimeline(raw) {
    const out = [];
    const wait = (time) => {
      if (!out.length || !out[out.length - 1].gap) out.push({ time, text: "", src: null, gap: true });
    };
    if (raw.length && raw[0].time > 3) wait(0);
    raw.forEach((line, i) => {
      if (INSTRUMENTAL.test(line.text)) return wait(line.time);
      out.push({ time: line.time, text: line.text, src: i, gap: false });
      const words = line.text.split(/\s+/).length;
      const end = line.time + Math.min(10, Math.max(5, words * 0.8 + 2));
      const next = raw[i + 1] ? raw[i + 1].time : Infinity;
      if (next - end > 6) wait(end);
    });
    return out;
  }

  const NOISE = /(official|oficial|video|v[ií]deo|clipe|clip|audio|[áa]udio|lyrics?|letra|legendado|tradu[çc][ãa]o|visualizer|remaster(ed)?|\bhd\b|\b4k\b|\bm\/?v\b|ao vivo|\blive\b)/i;

  function stripNoise(s) {
    return s
      .replace(/[(\[【{][^)\]】}]*[)\]】}]/g, (g) => (NOISE.test(g) || /\b(feat|ft|part)\b/i.test(g) ? " " : g))
      .replace(/\s[|｜].*$/, "")
      .replace(/\b(feat|ft)\.?\s.*$/i, "")
      .replace(/\b(official (music )?video|official audio|clipe oficial|v[ií]deo oficial|lyric video)\b/gi, " ")
      .replace(/["“”]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function parseTitle(title, channel) {
    const ch = String(channel || "")
      .replace(/\s*-\s*Topic$/i, "")
      .replace(/VEVO$/i, "")
      .replace(/\s*(official|oficial)$/i, "")
      .trim();
    const parts = String(title || "").split(/\s+[-–—]\s+/);
    if (parts.length >= 2) {
      const artist = stripNoise(parts[0]);
      const track = stripNoise(parts[1]);
      if (artist && track) return { artist, track };
    }
    return { artist: ch, track: stripNoise(String(title || "")) };
  }

  const norm = (s) =>
    String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  function similarity(a, b) {
    const x = norm(a), y = norm(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    const A = new Set(x.split(" ")), B = new Set(y.split(" "));
    let common = 0;
    for (const w of A) if (B.has(w)) common++;
    return common / Math.max(A.size, B.size);
  }

  // Ordena os resultados. Aceita também título invertido ("Música - Artista").
  function rank(results, query, duration) {
    return (results || [])
      .filter((r) => r && (r.syncedLyrics || r.plainLyrics))
      .map((r) => {
        const straight = [similarity(r.trackName, query.track), similarity(r.artistName, query.artist)];
        const swapped = [similarity(r.trackName, query.artist), similarity(r.artistName, query.track)];
        const [t, a] = straight[0] + straight[1] >= swapped[0] + swapped[1] ? straight : swapped;
        const diff = duration && r.duration ? Math.abs(r.duration - duration) : 30;
        const score = t * 5 + a * 3 + (r.syncedLyrics ? 2 : 0) + Math.max(0, 2 - diff / 10);
        return { ...r, score, titleMatch: t };
      })
      .sort((x, y) => y.score - x.score);
  }

  const api = { parseLrc, buildTimeline, activeIndex, parseTitle, stripNoise, similarity, rank };
  if (typeof module !== "undefined") module.exports = api;
  else root.YTSL = api;
})(this);
