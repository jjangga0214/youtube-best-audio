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
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: () => {},
  });
  win.dispatchEvent(
    new CustomEvent("best-audio-config", {
      detail: JSON.stringify({ enabled, music }),
    }),
  );
  const run = (body = original, path = url) =>
    win.fetch(
      new win.Request(path, { method: "POST", body: new Uint8Array(body) }),
    );
  return { calls, run, timers, p };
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
    const f = fixture(opts);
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
    const f = fixture({ failure });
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
  const f = fixture();
  await f.run();
  f.p.getVideoStats = () => ({ afmt: 250 });
  f.timers.at(-1)();
  await f.run();
  assert.deepEqual(f.calls[1], original);
});
