(() => {
  let state = {};
  const send = (config) =>
    window.dispatchEvent(
      new CustomEvent("best-audio-config", {
        detail: JSON.stringify(config),
      }),
    );
  window.addEventListener("best-audio-status", (e) => {
    if (typeof e.detail !== "string" || e.detail.length > 300) return;
    try {
      state = JSON.parse(e.detail);
    } catch {}
  });
  const load = () =>
    chrome.storage.local
      .get({ enabled: true, fast: false, music: true })
      .then(send);
  chrome.storage.onChanged.addListener(load);
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message === "status") {
      window.dispatchEvent(new Event("best-audio-check"));
      reply(state);
    }
  });
  load();
})();
