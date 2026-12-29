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
      .get({ enabled: true, fast: false, fastMs: 550, music: true })
      .then(send);
  chrome.storage.onChanged.addListener(load);
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message === "status") {
      state = {};
      window.dispatchEvent(new Event("best-audio-check"));
      reply(state);
    }
  });
  load();
})();

// Analyse a local copy only while the popup is connected. Do not reroute
// playback through an AudioContext or transmit samples to another origin.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "wave") return;
  let video, stream, context, source, analyser, timer, failed;
  const samples = new Float32Array(2048);
  function release() {
    source?.disconnect();
    stream?.getTracks().forEach((track) => track.stop());
    context?.close().catch(() => {});
    stream = source = context = analyser = video = null;
  }
  function stop() {
    clearInterval(timer);
    release();
    window.removeEventListener("pagehide", stop);
  }
  function tick() {
    const v = document.querySelector(
      "#movie_player video, ytmusic-player video",
    );
    if (
      video &&
      (v !== video || stream?.getAudioTracks()[0]?.readyState === "ended")
    ) {
      release();
      port.postMessage(null);
    }
    if (
      !v ||
      v.paused ||
      v.ended ||
      v.muted ||
      v.closest(".ad-showing,.ad-interrupting") ||
      v === failed
    ) {
      if (video) {
        release();
        port.postMessage(null);
      }
      return;
    }
    try {
      if (!analyser) {
        video = v;
        stream = v.captureStream();
        stream.getVideoTracks().forEach((t) => t.stop());
        if (!stream.getAudioTracks().length) {
          failed = v;
          release();
          return;
        }
        context = new AudioContext();
        source = context.createMediaStreamSource(stream);
        analyser = context.createAnalyser();
        analyser.fftSize = samples.length;
        source.connect(analyser);
        context.resume().catch(() => {});
      }
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const x of samples) peak = Math.max(peak, Math.abs(x));
      port.postMessage(Math.min(100, Math.round(Math.sqrt(peak) * 100)));
    } catch {
      failed = v;
      release();
    }
  }
  timer = setInterval(tick, 50);
  window.addEventListener("pagehide", stop);
  port.onDisconnect.addListener(stop);
});
