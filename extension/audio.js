(() => {
  "use strict";
  // Only rank known stereo variants within the current track.
  const order = [774, 141, 251, 140, 250, 249, 139];
  const NativeRequest = window.Request;
  const nativeFetch = window.fetch;
  const bodies = new WeakMap();
  const music = location.hostname === "music.youtube.com";
  let enabled = false,
    deadline = 1150,
    session;
  const player = () =>
    document.querySelector("#movie_player, ytmusic-player #player");
  const advertising = (p) =>
    p.classList.contains("ad-showing") ||
    p.classList.contains("ad-interrupting") ||
    p.getAdState?.() > 0;
  const actual = (p) => Number.parseInt(p?.getVideoStats?.()?.afmt) || 0;
  function reset() {
    session = undefined;
  }
  window.addEventListener("best-audio-config", (e) => {
    try {
      const c = JSON.parse(e.detail);
      enabled = c.enabled === true && (!music || c.music === true);
      deadline = c.fast ? 550 : 1150;
      if (!enabled) reset();
    } catch {}
  });
  document.addEventListener("yt-navigate-start", reset);
  window.addEventListener("best-audio-check", () => {
    try {
      const p = player(),
        inAd = p && advertising(p);
      const active =
        p && p.getVideoData?.()?.video_id === session?.id ? session : null;
      const state = {
        mode: !enabled ? "off" : inAd ? "ad" : active?.mode || "native",
        current: inAd ? 0 : actual(p),
        target: active?.target || 0,
      };
      window.dispatchEvent(
        new CustomEvent("best-audio-status", { detail: JSON.stringify(state) }),
      );
    } catch {}
  });

  // Preserve unknown protobuf fields byte for byte. Reject unsupported wire types.
  function scan(data) {
    let i = 0;
    function read() {
      let n = 0;
      for (let factor = 1; i < data.length && factor < 2 ** 70; factor *= 128) {
        const b = data[i++];
        n += (b & 127) * factor;
        if (b < 128) return n;
      }
      throw Error("truncated");
    }
    const fields = [];
    while (i < data.length) {
      const start = i,
        key = read(),
        field = Math.floor(key / 8),
        type = key % 8;
      if (!field || field > 536870911) throw Error("invalid field");
      let value;
      if (type === 0) value = read();
      else if (type === 1) i += 8;
      else if (type === 5) i += 4;
      else if (type === 2) {
        const len = read();
        value = data.subarray(i, i + len);
        i += len;
      } else throw Error("wire type");
      if (i > data.length) throw Error("size");
      fields.push({ field, value, raw: data.subarray(start, i) });
    }
    return fields;
  }
  function integer(n) {
    let value = BigInt(n);
    if (value < 0n || value >= 1n << 64n) throw Error("range");
    const out = [];
    while (value >= 128n) {
      out.push(Number(value & 127n) | 128);
      value >>= 7n;
    }
    return [...out, Number(value)];
  }
  function block(field, bytes) {
    return [...integer(field * 8 + 2), ...integer(bytes.length), ...bytes];
  }
  function format(f) {
    const bytes = [8, ...integer(f.itag), 16, ...integer(f.lastModified)];
    if (f.xtags) bytes.push(...block(3, new TextEncoder().encode(f.xtags)));
    return block(16, bytes);
  }
  function select(data, formats) {
    const fields = scan(data);
    if (
      ![1, 5].every((k) =>
        fields.some((f) => f.field === k && f.value instanceof Uint8Array),
      )
    )
      return;
    const selected = fields.filter((f) => f.field === 16);
    const ids = selected.map(
      (f) => scan(f.value).find((v) => v.field === 1)?.value,
    );
    const candidates = formats.filter((f) => f.mimeType?.startsWith("audio/"));
    if (
      !candidates.length ||
      candidates.some((f) => f.audioChannels > 2 || !order.includes(f.itag))
    )
      return;
    if (new Set(candidates.map((f) => f.audioTrack?.id || "")).size !== 1)
      return;
    if (ids.some((id) => !candidates.some((f) => f.itag === id))) return;
    const target = order.find((id) => candidates.some((f) => f.itag === id));
    if (!target || new Set(candidates.map((f) => f.itag)).size === 1) return;
    const best = candidates.filter((f) => f.itag === target);
    const variant = (f) => JSON.stringify([!!f.isDrc, !!f.isVb]);
    if (candidates.some((f) => !best.some((b) => variant(f) === variant(b))))
      return;
    // Never broaden an explicit track list or synthesize an unadvertised format.
    if (ids.length && !ids.includes(target)) return;
    const parts = fields.filter((f) => f.field !== 16).map((f) => f.raw);
    if (ids.length) {
      if (ids.every((id) => id === target)) return;
      parts.push(
        ...selected.filter((_, i) => ids[i] === target).map((f) => f.raw),
      );
    } else {
      if (best.some((f) => !f.lastModified || (f.xtags || "").length > 1024))
        return;
      parts.push(...best.map(format));
    }
    const body = new Uint8Array(parts.reduce((n, v) => n + v.length, 0));
    let pos = 0;
    for (const part of parts) {
      body.set(part, pos);
      pos += part.length;
    }
    return { body, target };
  }
  function plan(req, bytes) {
    const p = player();
    if (!p || advertising(p) || !p.querySelector("video")) return;
    const response = p.getPlayerResponse?.(),
      detail = response?.videoDetails,
      stream = response?.streamingData;
    if (
      !detail?.videoId ||
      detail.isLive ||
      detail.isLiveContent ||
      p.getVideoData?.()?.video_id !== detail.videoId ||
      !stream?.serverAbrStreamingUrl
    )
      return;
    const url = new URL(req.url),
      source = new URL(stream.serverAbrStreamingUrl);
    const key = url.searchParams.get("id");
    if (!key || key !== source.searchParams.get("id")) return;
    if (session?.key !== key || session?.id !== detail.videoId)
      session = { id: detail.videoId, key, mode: "native", attempts: 0 };
    const s = session;
    if (s.mode === "fallback" || s.pending) return;
    const choice = select(bytes, stream.adaptiveFormats);
    if (!choice) return;
    s.target = choice.target;
    const cur = actual(p);
    if (cur === s.target) {
      s.mode = "best";
      return;
    }
    if (
      cur &&
      (!order.includes(cur) || order.indexOf(cur) < order.indexOf(s.target))
    )
      return;
    if (s.attempts >= 2 || (s.attempts && cur && cur !== s.target)) {
      s.mode = "fallback";
      return;
    }
    return { s, body: choice.body, p };
  }
  // Keep the original request untouched, including its body and cancellation signal.
  window.Request = new Proxy(NativeRequest, {
    construct(target, args, newTarget) {
      const req = Reflect.construct(target, args, newTarget);
      try {
        if (
          enabled &&
          req.method === "POST" &&
          args[1]?.body instanceof Uint8Array &&
          args[1].body.length <= 65536
        ) {
          const u = new URL(req.url);
          if (
            u.protocol === "https:" &&
            u.hostname.endsWith(".googlevideo.com") &&
            u.pathname === "/videoplayback" &&
            u.searchParams.get("sabr") === "1"
          )
            bodies.set(req, args[1].body.slice());
        }
      } catch {}
      return req;
    },
  });
  async function attempt(req, { s, body, p }) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timeout = setTimeout(abort, deadline);
    req.signal.addEventListener("abort", abort, { once: true });
    s.pending = true;
    s.attempts++;
    s.mode = "trying";
    try {
      const res = await nativeFetch.call(
        window,
        new NativeRequest(req.clone(), { body, signal: controller.signal }),
      );
      if (res.ok) {
        setTimeout(() => {
          try {
            if (session !== s || advertising(p)) return;
            s.mode = actual(p) === s.target ? "best" : "fallback";
          } catch {
            s.mode = "fallback";
          }
        }, 1400);
        return res;
      }
      s.mode = "fallback";
      if (![400, 408, 415, 422].includes(res.status)) return res;
      res.body?.cancel().catch(() => {});
    } catch (e) {
      s.mode = "fallback";
      if (req.signal.aborted || s !== session) throw e;
    } finally {
      clearTimeout(timeout);
      req.signal.removeEventListener("abort", abort);
      s.pending = false;
    }
    return nativeFetch.call(window, req);
  }
  window.fetch = new Proxy(nativeFetch, {
    apply(target, self, args) {
      const req = args[0],
        data = bodies.get(req);
      if (enabled && data && !args[1] && !req.signal.aborted && !req.bodyUsed) {
        try {
          const action = plan(req, data);
          if (action) return attempt(req, action);
        } catch {
          if (session) session.mode = "fallback";
        }
      }
      return Reflect.apply(target, self, args);
    },
  });
})();
