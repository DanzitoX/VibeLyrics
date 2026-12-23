// Service worker: faz as chamadas de rede (letra e tradução).
const LRCLIB = "https://lrclib.net/api/search";

// Pedidos em andamento por aba, para cancelar quando o vídeo muda.
const running = new Map();

async function request(url, options = {}, signal) {
  const timeout = AbortSignal.timeout(15000);
  const res = await fetch(url, { ...options, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

async function search({ artist, track, q }, signal) {
  const attempts = q
    ? [{ q }]
    : [
        artist ? { track_name: track, artist_name: artist } : null,
        { q: `${artist} ${track}`.trim() },
        { q: track },
      ].filter(Boolean);
  const found = new Map();
  for (const params of attempts) {
    const list = await request(`${LRCLIB}?${new URLSearchParams(params)}`, {}, signal);
    for (const item of list) found.set(item.id, item);
    if ([...found.values()].some((i) => i.syncedLyrics)) break;
  }
  return [...found.values()];
}

async function gtx(text, target, signal) {
  const data = await request(
    `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`,
    { method: "POST", body: new URLSearchParams({ q: text }) },
    signal
  );
  return { text: data[0].map((part) => part[0]).join(""), source: data[2] };
}

// Traduz em blocos; se o serviço juntar ou separar linhas, refaz uma a uma.
async function translate({ lines, target }, signal) {
  const chunks = [[]];
  let size = 0;
  for (const line of lines) {
    if (size + line.length > 1500 && chunks.at(-1).length) { chunks.push([]); size = 0; }
    chunks.at(-1).push(line);
    size += line.length + 1;
  }
  const out = [];
  const sources = {};
  for (const chunk of chunks) {
    const result = await gtx(chunk.join("\n"), target, signal);
    sources[result.source] = (sources[result.source] || 0) + chunk.length;
    let translated = result.text.split("\n");
    if (translated.length !== chunk.length) {
      translated = [];
      for (const line of chunk) translated.push(line.trim() ? (await gtx(line, target, signal)).text : "");
    }
    out.push(...translated);
  }
  const source = Object.keys(sources).sort((a, b) => sources[b] - sources[a])[0];
  return { lines: out, source };
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tab = sender.tab?.id;
  if (msg.type === "cancel") {
    running.get(tab)?.abort();
    running.delete(tab);
    return false;
  }
  const handler = { search, translate }[msg.type];
  if (!handler) return false;
  if (!running.has(tab)) running.set(tab, new AbortController());
  handler(msg, running.get(tab).signal)
    .then((data) => reply({ ok: true, data }))
    .catch((err) => reply({ ok: false, error: String(err.message || err) }));
  return true; // resposta assíncrona
});
