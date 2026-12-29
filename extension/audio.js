(() => {
  "use strict";
  // Only rank known stereo variants within the current track.
  const order = [774, 141, 251, 140, 250, 249, 139];
  const NativeRequest = window.Request;
  const nativeFetch = window.fetch;
  const bodies = new WeakMap();
  const music = location.hostname === "music.youtube.com";
  let enabled = false,
    deadline = null,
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
      // null means no timeout. Zero leaves the original request untouched.
      const ms = Number.isFinite(c.fastMs) ? c.fastMs : 550;
      deadline = c.fast ? Math.max(0, Math.min(5000, Math.round(ms))) : null;
      if (
        !enabled ||
        (!deadline && ["timeout", "different"].includes(session?.reason))
      )
        reset();
    } catch {}
  });
  document.addEventListener("yt-navigate-start", reset);
  // An itag can refer to several tracks (including DRC). Report the range
  // YouTube lists rather than guessing the instantaneous VBR or active variant.
  function describe(formats, current) {
    if (!current) return {};
    const rows = formats.filter(
      (f) => Number(f.itag) === current && f.mimeType?.startsWith("audio/"),
    );
    const unique = (xs) =>
      [...new Set(xs.filter((x) => Number.isFinite(x) && x > 0))].sort(
        (a, b) => a - b,
      );
    const bounds = (xs) => (xs.length > 1 ? [xs[0], xs.at(-1)] : xs);
    const codecs = [
      ...new Set(
        rows
          .map((f) => f.mimeType.match(/codecs="([^"]+)"/)?.[1])
          .filter(Boolean),
      ),
    ];
    const name = codecs.length === 1 ? codecs[0] : "";
    return {
      codec: /^opus/i.test(name)
        ? "Opus"
        : /^mp4a\.40/i.test(name)
          ? "AAC"
          : name.slice(0, 20),
      kbps: bounds(
        unique(
          rows.map((f) => Math.round((f.averageBitrate || f.bitrate) / 1000)),
        ),
      ),
      hz: bounds(unique(rows.map((f) => Number(f.audioSampleRate)))),
      channels: bounds(unique(rows.map((f) => Number(f.audioChannels)))),
    };
  }
  // The active player can be an ad while getPlayerResponse still describes
  // the main video. Never join their tracks on an itag alone.
  function readPlayback(p, response, inAd) {
    let stats;
    try {
      stats = p?.getVideoStats?.();
    } catch {}
    const responseId = response?.videoDetails?.videoId;
    let current = Number.parseInt(stats?.afmt) || 0;
    let playingId = stats?.debug_videoId;
    let codec = "";
    if (!current || inAd) {
      try {
        const nerds = p?.getStatsForNerds?.();
        const id = nerds?.video_id_and_cpn?.split(" / ")[0];
        const audio = nerds?.codecs?.match(
          /\b(opus|mp4a[.\d]*|vorbis|ac-3|ec-3)\s*\((\d+)\)/i,
        );
        if (
          audio &&
          (!current || Number(audio[2]) === current) &&
          (!playingId || !id || id === playingId)
        ) {
          current = Number(audio[2]);
          codec = /^mp4a/i.test(audio[1])
            ? "AAC"
            : /^opus/i.test(audio[1])
              ? "Opus"
              : audio[1];
          playingId ||= id;
        }
      } catch {}
    }
    let metadata = response;
    if (inAd) {
      metadata = undefined;
      let adId;
      try {
        adId = p.getVideoData?.(2)?.video_id;
      } catch {}
      // At ad boundaries the player can briefly expose the previous video.
      if (playingId && playingId === responseId && adId !== playingId) {
        return { current: 0, details: {}, formats: [] };
      }
      if (playingId && adId === playingId && playingId === responseId) {
        metadata = response;
      } else if (playingId && playingId !== responseId) {
        try {
          const embedded = p.getEmbeddedPlayerResponse?.();
          if (embedded?.videoDetails?.videoId === playingId)
            metadata = embedded;
        } catch {}
      }
    } else if (playingId && responseId && playingId !== responseId) {
      metadata = undefined;
    }
    const stream = metadata?.streamingData;
    const formats = stream?.adaptiveFormats || [];
    const details = describe(formats, current);
    if (!details.codec && codec) details.codec = codec;
    return { current, details, formats };
  }
  window.addEventListener("best-audio-check", () => {
    try {
      const p = player(),
        inAd = p && advertising(p);
      const video = p?.getVideoData?.();
      const active = video?.video_id === session?.id ? session : null;
      const response = p?.getPlayerResponse?.();
      const { current, details, formats } = readPlayback(p, response, inAd);
      const rows = formats.filter((f) => f.mimeType?.startsWith("audio/"));
      const live =
        !inAd &&
        (response?.videoDetails?.isLive ||
          response?.videoDetails?.isLiveContent ||
          video?.isLive);
      const unsupported = live
        ? "live"
        : !rows.length
          ? ""
          : rows.some((f) => !order.includes(f.itag) || f.audioChannels > 2)
            ? "track"
            : new Set(rows.map((f) => f.audioTrack?.id || "")).size > 1
              ? "language"
              : "";
      const target =
        inAd || unsupported
          ? 0
          : active?.target ||
            order.find((id) => rows.some((f) => f.itag === id)) ||
            0;
      const state = {
        mode: inAd ? "ad" : !enabled ? "off" : active?.mode || "native",
        current,
        ...details,
        target,
        reason: inAd
          ? ""
          : unsupported ||
            (deadline === 0 ? "immediate" : active?.reason || ""),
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
    if (!target) return;
    if (new Set(candidates.map((f) => f.itag)).size === 1)
      return { target, unchanged: true };
    const best = candidates.filter((f) => f.itag === target);
    const variant = (f) => JSON.stringify([!!f.isDrc, !!f.isVb]);
    if (candidates.some((f) => !best.some((b) => variant(f) === variant(b))))
      return;
    // Never broaden an explicit track list or synthesize an unadvertised format.
    let matches = best;
    if (ids.length && !ids.includes(target)) {
      // Only replace a lower explicit choice if its complete track identity
      // maps to the same variant in the advertised higher tier.
      const explicit = selected.map((f, i) => {
        const options = candidates.filter((c) => c.itag === ids[i]);
        return options.find((c) => {
          const encoded = format(c);
          return (
            encoded.length === f.raw.length &&
            encoded.every((b, j) => b === f.raw[j])
          );
        });
      });
      if (explicit.some((f) => !f)) return;
      matches = best.filter((f) =>
        explicit.some((x) => variant(x) === variant(f)),
      );
      if (!matches.length) return;
    }
    const parts = fields.filter((f) => f.field !== 16).map((f) => f.raw);
    if (ids.includes(target)) {
      if (ids.every((id) => id === target)) return { target, unchanged: true };
      parts.push(
        ...selected.filter((_, i) => ids[i] === target).map((f) => f.raw),
      );
    } else {
      if (matches.some((f) => !f.lastModified || (f.xtags || "").length > 1024))
        return;
      parts.push(...matches.map(format));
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
    const video = p.getVideoData?.(),
      response = p.getPlayerResponse?.(),
      detail = response?.videoDetails,
      stream = response?.streamingData;
    if (
      !detail?.videoId ||
      detail.isLive ||
      detail.isLiveContent ||
      video?.isLive ||
      video?.video_id !== detail.videoId ||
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
    if (s.mode === "fallback" || (deadline && s.pending)) return;
    const choice = select(bytes, stream.adaptiveFormats);
    if (!choice) {
      s.reason = "track";
      return;
    }
    s.reason = "";
    if (choice.unchanged) {
      s.target = choice.target;
      return;
    }
    s.target = choice.target;
    const cur = actual(p);
    if (cur === s.target) {
      s.mode = "best";
      if (deadline) return;
    }
    if (
      cur &&
      (!order.includes(cur) || order.indexOf(cur) < order.indexOf(s.target))
    )
      return;
    if (
      deadline &&
      (s.attempts >= 2 || (s.attempts && cur && cur !== s.target))
    ) {
      s.reason = "different";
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
          deadline !== 0 &&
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
    const timeout = deadline ? setTimeout(abort, deadline) : null;
    req.signal.addEventListener("abort", abort, { once: true });
    s.pending = true;
    s.attempts++;
    s.mode = "trying";
    const attemptNumber = s.attempts;
    try {
      const res = await nativeFetch.call(
        window,
        new NativeRequest(req.clone(), { body, signal: controller.signal }),
      );
      if (res.ok) {
        setTimeout(() => {
          try {
            if (
              session !== s ||
              s.mode === "fallback" ||
              attemptNumber !== s.attempts ||
              advertising(p)
            )
              return;
            s.mode =
              actual(p) === s.target
                ? "best"
                : deadline
                  ? "fallback"
                  : "requested";
            if (s.mode === "fallback") s.reason = "different";
          } catch {
            s.mode = "fallback";
          }
        }, 1400);
        return res;
      }
      s.mode = "fallback";
      s.reason = "server";
      if (![400, 408, 415, 422].includes(res.status)) return res;
      res.body?.cancel().catch(() => {});
    } catch (e) {
      s.mode = "fallback";
      s.reason = controller.signal.aborted ? "timeout" : "network";
      if (req.signal.aborted || s !== session) {
        if (req.signal.aborted) {
          s.mode = "native";
          s.reason = "";
        }
        throw e;
      }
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
      if (
        enabled &&
        deadline !== 0 &&
        data &&
        !args[1] &&
        !req.signal.aborted &&
        !req.bodyUsed
      ) {
        try {
          const action = plan(req, data);
          if (action) return attempt(req, action);
        } catch {
          if (session) {
            session.mode = "fallback";
            session.reason = "track";
          }
        }
      }
      return Reflect.apply(target, self, args);
    },
  });
})();
