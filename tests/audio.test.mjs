import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
const src = readFileSync(
  new URL("../extension/audio.js", import.meta.url),
  "utf8",
);
const url = "https://media.googlevideo.com/videoplayback?sabr=1&id=demo";
const original = [10, 1, 0, 42, 1, 0, 72, 1];
function fixture({
  ad = false,
  live = false,
  tracks = [140, 249, 250, 251],
  current = 0,
  enabled = true,
  music = true,
  hostname = "www.youtube.com",
  fast = false,
  fastMs = 550,
  failure,
  custom,
} = {}) {
  const doc = new EventTarget(),
    win = new EventTarget(),
    calls = [],
    timers = [];
  const p = {
    classList: { contains: () => ad },
    querySelector: () => true,
    getVideoData: () => ({ video_id: "a" }),
    getVideoStats: () => ({ afmt: current }),
    getPlayerResponse: () => ({
      videoDetails: { videoId: "a", isLiveContent: live },
      streamingData: {
        serverAbrStreamingUrl: url,
        adaptiveFormats:
          custom ||
          tracks.map((itag) => ({
            mimeType: "audio/webm",
            itag,
            lastModified: "123",
          })),
      },
    }),
  };
  doc.querySelector = () => p;
  win.Request = Request;
  win.fetch = async (req) => {
    calls.push([...new Uint8Array(await req.arrayBuffer())]);
    if (calls.length === 1) {
      if (failure === "network") throw Error();
      if (failure === "delay")
        return new Promise((_, reject) => {
          req.signal.addEventListener("abort", () => reject(Error()));
          timers[0]();
        });
      if (failure) return new Response("", { status: failure });
    }
    return new Response("ok");
  };
  vm.runInNewContext(src, {
    window: win,
    document: doc,
    location: { hostname },
    Uint8Array,
    URL,
    TextEncoder,
    AbortController,
    CustomEvent,
    setTimeout: (fn, ms) => {
      fn.ms = ms;
      return timers.push(fn);
    },
    clearTimeout: () => {},
  });
  win.dispatchEvent(
    new CustomEvent("best-audio-config", {
      detail: JSON.stringify({ enabled, music, fast, fastMs }),
    }),
  );
  const run = (body = original, path = url) =>
    win.fetch(
      new win.Request(path, { method: "POST", body: new Uint8Array(body) }),
    );
  const status = () => {
    let value;
    win.addEventListener(
      "best-audio-status",
      (e) => (value = JSON.parse(e.detail)),
      { once: true },
    );
    win.dispatchEvent(new Event("best-audio-check"));
    return value;
  };
  return { calls, run, timers, p, status };
}
test("preserves original fields and selects 251", async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.calls, [[...original, 130, 1, 5, 8, 251, 1, 16, 123]]);
});
test("higher tier wins only when listed", async () => {
  const f = fixture({ tracks: [251, 141, 774] });
  await f.run();
  assert.deepEqual(f.calls[0].slice(-5), [8, 134, 6, 16, 123]);
});
test("preserves explicit track details", async () => {
  const f = fixture();
  const best = [130, 1, 5, 8, 251, 1, 16, 3];
  await f.run([...original, 130, 1, 3, 8, 250, 1, ...best]);
  assert.deepEqual(f.calls[0], [...original, ...best]);
});
for (const [name, opts] of Object.entries({
  ads: { ad: true },
  live: { live: true },
  disabled: { enabled: false },
  single: { tracks: [140] },
  alreadyBest: { current: 251 },
  musicOff: { hostname: "music.youtube.com", music: false },
  multi: {
    custom: ["ko", "en"].map((id, i) => ({
      itag: [251, 140][i],
      mimeType: "audio/webm",
      lastModified: "123",
      audioTrack: { id },
    })),
  },
  unknown: { tracks: [251, 999] },
})) {
  test(name + " passes through", async () => {
    const f = fixture({ ...opts, fast: true });
    await f.run();
    assert.deepEqual(f.calls, [original]);
  });
}
test("malformed, unrelated and preselected inputs stay intact", async () => {
  const f = fixture();
  const lower = [...original, 130, 1, 3, 8, 250, 1];
  await f.run([255]);
  await f.run(original, url + "x");
  await f.run(lower);
  assert.deepEqual(f.calls, [[255], original, lower]);
});
for (const failure of [400, "network", "delay"]) {
  test("one native retry then bypass: " + failure, async () => {
    const f = fixture({ failure, fast: true });
    assert.equal((await f.run()).status, 200);
    await f.run();
    assert.equal(f.calls.length, 3);
    assert.deepEqual(f.calls.slice(1), [original, original]);
  });
}
test("no extra retry on rate limit", async () => {
  const f = fixture({ failure: 429 });
  assert.equal((await f.run()).status, 429);
  assert.equal(f.calls.length, 1);
});
test("unexpected audio after successful response releases control", async () => {
  const f = fixture({ fast: true });
  await f.run();
  f.p.getVideoStats = () => ({ afmt: 250 });
  f.timers.at(-1)();
  await f.run();
  assert.deepEqual(f.calls[1], original);
});
test("strict mode has no deadline and keeps preferring highest even after a lower response", async () => {
  const f = fixture({ current: 250 });
  for (let i = 0; i < 4; i++) {
    await f.run();
    f.timers.at(-1)();
  }
  assert.equal(f.timers.length, 4);
  assert.equal(
    f.calls.every((c) => c.length > original.length),
    true,
  );
  assert.equal(f.status().mode, "requested");
});
test("fast mode uses chosen timeout and reports why it fell back", async () => {
  const f = fixture({ fast: true, fastMs: 900, failure: "delay" });
  await f.run();
  assert.equal(f.timers[0].ms, 900);
  assert.equal(f.status().reason, "timeout");
});
test("reads advertised range of current lower tier even when switched off", () => {
  const f = fixture({
    enabled: false,
    current: 250,
    custom: [65000, 71000].map((bitrate) => ({
      itag: 250,
      bitrate,
      audioChannels: 2,
      audioSampleRate: "48000",
      mimeType: 'audio/webm; codecs="opus"',
    })),
  });
  assert.deepEqual(f.status().kbps, [65, 71]);
  assert.deepEqual(f.status().channels, [2]);
  assert.deepEqual(f.status().hz, [48000]);
  assert.equal(f.status().codec, "Opus");
});
test("strict mode upgrades an explicit matching lower variant", async () => {
  const f = fixture({ current: 250 });
  await f.run([...original, 130, 1, 5, 8, 250, 1, 16, 123]);
  assert.deepEqual(f.calls[0].slice(-5), [8, 251, 1, 16, 123]);
});

test("ads report the active format without reusing main video bitrate or target", async () => {
  const f = fixture({
    ad: true,
    current: 140,
    custom: [
      {
        itag: 140,
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 132000,
        audioSampleRate: "44100",
        audioChannels: 2,
      },
    ],
  });
  f.p.getVideoStats = () => ({ debug_videoId: "ad", afmt: "140" });
  await f.run();
  const state = f.status();
  assert.equal(state.mode, "ad");
  assert.equal(state.current, 140);
  assert.equal(state.target, 0);
  assert.deepEqual(state.kbps, []);
  assert.deepEqual(f.calls, [original]);
  f.p.getEmbeddedPlayerResponse = () => ({
    videoDetails: { videoId: "ad" },
    streamingData: {
      adaptiveFormats: [
        {
          itag: 140,
          mimeType: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 96000,
          audioSampleRate: "48000",
          audioChannels: 2,
        },
      ],
    },
  });
  assert.deepEqual(f.status().kbps, [96]);
});
test("stats for nerds recovers audio for an ad without afmt", () => {
  const f = fixture({ ad: true });
  f.p.getStatsForNerds = () => ({
    codecs: "avc1.4D4015 (133) / mp4a.40.2 (140)",
    video_id_and_cpn: "ad / token",
  });
  assert.equal(f.status().current, 140);
  assert.equal(f.status().codec, "AAC");
  f.p.getStatsForNerds = () => ({ codecs: "avc1.4D4015 (133)" });
  assert.equal(f.status().current, 0);
});
test("live audio is reported with its own specs and no preference", async () => {
  const f = fixture({
    live: true,
    current: 140,
    custom: [
      {
        itag: 140,
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 144000,
        audioSampleRate: "44100",
        audioChannels: 2,
      },
    ],
  });
  await f.run();
  const state = f.status();
  assert.equal(state.reason, "live");
  assert.equal(state.target, 0);
  assert.equal(state.codec, "AAC");
  assert.deepEqual(state.kbps, [144]);
  assert.deepEqual(state.hz, [44100]);
  assert.deepEqual(state.channels, [2]);
  assert.deepEqual(f.calls, [original]);
});
test("a live player without a live manifest flag is also left alone", async () => {
  const f = fixture({ current: 250 });
  f.p.getVideoData = () => ({ video_id: "a", isLive: true });
  await f.run();
  assert.equal(f.status().reason, "live");
  assert.deepEqual(f.calls, [original]);
});
test("a stale main video at the ad boundary does not supply ad quality", () => {
  const f = fixture({ ad: true, current: 251 });
  f.p.getVideoData = (type) => ({ video_id: type === 2 ? "ad" : "a" });
  f.p.getVideoStats = () => ({ debug_videoId: "a", afmt: 251 });
  assert.equal(f.status().mode, "ad");
  assert.equal(f.status().current, 0);
});
test("ad playback can still report codecs if the video stats call fails", () => {
  const f = fixture({ ad: true });
  f.p.getVideoStats = () => {
    throw new Error("not ready");
  };
  f.p.getStatsForNerds = () => ({
    video_id_and_cpn: "ad / token",
    codecs: "avc1.4d4015 (133) / opus (251)",
  });
  assert.equal(f.status().current, 251);
  assert.equal(f.status().codec, "Opus");
});

test("zero wait leaves the original request untouched without starting a timer", async () => {
  const f = fixture({ fast: true, fastMs: 0, current: 250 });
  await f.run();
  assert.deepEqual(f.calls, [original]);
  assert.equal(f.timers.length, 0);
  assert.equal(f.status().reason, "immediate");
});
test("turning fast mode off ignores a saved zero wait", async () => {
  const f = fixture({ fast: false, fastMs: 0, current: 250 });
  await f.run();
  assert.notDeepEqual(f.calls[0], original);
  assert.equal(f.status().target, 251);
  assert.equal(f.status().mode, "trying");
});
for (const fastMs of [10, 25, 550, 2500, 4750, 5000]) {
  test(
    "fast mode honours " + fastMs + " ms before a native retry",
    async () => {
      const f = fixture({ fast: true, fastMs, failure: "delay" });
      await f.run();
      assert.equal(f.timers[0].ms, fastMs);
      assert.equal(f.calls.length, 2);
      assert.deepEqual(f.calls[1], original);
    },
  );
}
