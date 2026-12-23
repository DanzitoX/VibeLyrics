const DEFAULTS = { enabled: true, background: true, mode: "original", lang: "pt", fontSize: 22 };

chrome.storage.sync.get(DEFAULTS).then((settings) => {
  // Interruptores (liga/desliga)
  for (const name of ["enabled", "background"]) {
    const field = document.getElementById(name);
    field.checked = settings[name];
    field.addEventListener("change", () => chrome.storage.sync.set({ [name]: field.checked }));
  }
  // Modo de exibição
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.checked = radio.value === settings.mode;
    radio.addEventListener("change", () => chrome.storage.sync.set({ mode: radio.value }));
  }
  // Idioma e tamanho da letra
  const lang = document.getElementById("lang");
  lang.value = settings.lang;
  lang.addEventListener("change", () => chrome.storage.sync.set({ lang: lang.value }));
  const size = document.getElementById("fontSize");
  size.value = settings.fontSize;
  size.addEventListener("change", () => chrome.storage.sync.set({ fontSize: Number(size.value) }));
});
