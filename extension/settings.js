const el = (id) => document.getElementById(id);
const defaults = { enabled: true, fast: false, music: true, fastMs: 550 };
let config,
  timer,
  port,
  watching,
  revision = 0;
const canvas = el("wave"),
  ctx = canvas.getContext("2d");
const levels = new Uint8Array(80);
const paint = ctx.createLinearGradient(0, 0, 720, 0);
paint.addColorStop(0, "#b9aaff");
paint.addColorStop(1, "#90ffea");
function draw(level) {
  levels.copyWithin(0, 1);
  levels[79] = level;
  ctx.clearRect(0, 0, 720, 104);
  ctx.fillStyle = paint;
  for (let i = 0; i < 80; i++) {
    const h = 2 + levels[i] * 0.43;
    ctx.globalAlpha = 0.32 + i / 120;
    ctx.fillRect(i * 9 + 2, 52 - h, 5, h * 2);
  }
}
function monitor(id) {
  if (id === watching) return;
  port?.disconnect();
  port = null;
  watching = id;
  levels.fill(0);
  draw(0);
  if (id === undefined) return;
  const channel = chrome.tabs.connect(id, { name: "wave" });
  port = channel;
  channel.onMessage.addListener((level) => {
    if (channel === port) {
      if (level === null) levels.fill(0);
      draw(level);
    }
  });
  channel.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (channel === port) {
      watching = port = undefined;
      levels.fill(0);
      draw(0);
    }
  });
}
function range(values, scale = 1) {
  return values?.map((x) => x / scale).join("–");
}
function render(r) {
  const { current, target, mode, reason } = r;
  const reasons = {
    timeout: "대기 시간 초과",
    server: "서버 요청 거절",
    network: "연결 오류",
    language: "여러 언어 트랙",
    track: "지원하지 않는 형식",
    live: "라이브 방송",
    different: "다른 음질 수신",
    immediate: "대기 시간 0초",
  };
  const off = !config.enabled || mode === "off";
  const matched = current && target === current;
  const summary = () => {
    if (mode === "ad") return "광고 재생 중";
    if (reason === "live") return "라이브 재생 중";
    if (off) return "자동 선택 꺼짐";
    if (mode === "fallback" && reasons[reason])
      return "기본 재생 / " + reasons[reason];
    if (matched) return "최고 음질로 재생 중";
    if (reasons[reason]) return "기본 재생 / " + reasons[reason];
    if (current && target && ["requested", "best"].includes(mode))
      return "기본 재생 / 다른 음질 수신";
    if (mode === "trying") return "최고 음질 요청 중";
    if (mode === "fallback") return "기본 재생 / 요청 실패";
    return current ? "기본 재생 / 음질 지정 불가" : "자동 선택 켜짐";
  };
  el("status").textContent = summary();
  el("spec").textContent = "";
  if (current) {
    const codec =
      r.codec ||
      {
        774: "Opus",
        251: "Opus",
        250: "Opus",
        249: "Opus",
        141: "AAC",
        140: "AAC",
        139: "AAC",
      }[current] ||
      "오디오";
    const rate = range(r.kbps),
      hz = range(r.hz, 1000),
      ch = range(r.channels);
    el("title").textContent = rate ? codec + " " + rate + " kbps" : codec;
    el("hint").textContent = [
      hz && hz + " kHz",
      ch && ({ 1: "모노", 2: "스테레오" }[ch] || ch + "채널"),
      "포맷 " + current,
    ]
      .filter(Boolean)
      .join("  /  ");
    el("spec").textContent = rate
      ? "YouTube 제공 비트레이트"
      : "비트레이트 미제공";
  } else {
    const automatic = mode === "ad" || reason === "live";
    el("title").textContent = automatic
      ? "음질 정보 미제공"
      : off
        ? "YouTube 기본 재생"
        : "최고 음질 우선";
    el("hint").textContent = automatic
      ? "YouTube 기본 재생 중"
      : "YouTube에서 재생하면 현재 음질이 표시돼요";
  }
}
async function show() {
  const serial = ++revision;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const options = Boolean(await chrome.tabs.getCurrent?.());
  const tabs = options
    ? await chrome.tabs.query({ audible: true, currentWindow: true })
    : [tab];
  let r = {},
    id;
  for (const t of tabs) {
    if (!t?.id) continue;
    try {
      const result = await chrome.tabs.sendMessage(t.id, "status");
      if (result?.mode) {
        r = result;
        id = t.id;
        break;
      }
    } catch {}
  }
  if (serial !== revision) return;
  render(r);
  monitor(!document.hidden && r.current && r.mode !== "ad" ? id : undefined);
}
function controls() {
  document.body.classList.toggle("off", !config.enabled);
  el("fast").disabled = el("music").disabled = !config.enabled;
  el("threshold").hidden = !config.enabled || !config.fast;
  const ms = waitScale.milliseconds(el("fastMs").valueAsNumber);
  const time = waitScale.label(ms);
  el("waitLabel").textContent =
    ms === 0 ? "즉시 기본 재생" : "기본 재생으로 돌아가기까지";
  el("time").textContent = time;
  el("fastMs").setAttribute("aria-valuetext", time);
}
async function start() {
  draw(0);
  config = await chrome.storage.local.get(defaults);
  el("fastMs").max = waitScale.max;
  for (const ms of [0, 250, 1000, 2000, 5000]) {
    const tick = document.createElement("span");
    tick.textContent = waitScale.label(ms);
    tick.style.left = (100 * waitScale.position(ms)) / waitScale.max + "%";
    el("ticks").append(tick);
  }
  for (const key of Object.keys(defaults)) {
    const input = el(key);
    if (key === "fastMs") {
      input.valueAsNumber = waitScale.position(config.fastMs);
      input.oninput = controls;
    } else input.checked = config[key];
    input.onchange = async () => {
      config[key] =
        key === "fastMs"
          ? waitScale.milliseconds(input.valueAsNumber)
          : input.checked;
      controls();
      await chrome.storage.local.set({ [key]: config[key] });
      el("saved").textContent = "저장됨";
      clearTimeout(timer);
      timer = setTimeout(() => (el("saved").textContent = ""), 1400);
      await show();
    };
  }
  controls();
  await show();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) monitor();
    else show();
  });
  window.addEventListener("pagehide", () => monitor());
  setInterval(() => {
    if (!document.hidden) show();
  }, 1200);
}
start();
