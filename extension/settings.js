const el = (id) => document.getElementById(id);
for (let i = 0; i < 91; i++) {
  const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const amp =
    4 + Math.pow(Math.sin(i * 0.072 + 0.25), 4) * 23 + Math.sin(i * 0.3) * 3;
  const h = amp * (0.4 + 0.6 * Math.abs(Math.sin(i * 3.84)));
  const y = 42 + Math.sin(i * 0.12) * 7;
  line.setAttribute("d", `M${i * 4} ${y - h}v${2 * h}`);
  line.setAttribute("stroke", i < 49 ? "#b7aaff" : "#94f6ee");
  line.setAttribute("stroke-width", "2.3");
  line.setAttribute("stroke-linecap", "round");
  line.setAttribute("opacity", 0.4 + (0.55 * i) / 90);
  el("wave").append(line);
}
const defaults = { enabled: true, fast: false, music: true };
let config, timer;
async function show() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let r = {};
  if (tab)
    try {
      r = (await chrome.tabs.sendMessage(tab.id, "status")) || {};
    } catch {}
  document.body.classList.toggle("off", !config.enabled);
  el("fast").disabled = el("music").disabled = !config.enabled;
  const desc = {
    off: [
      "자동 선택 꺼짐",
      "YouTube 기본 재생",
      "음질 선택을 YouTube에 맡겨요.",
    ],
    ad: [
      "광고 재생 중",
      "광고가 끝나면 적용",
      "광고의 재생 설정은 바꾸지 않아요.",
    ],
    trying: [
      "음질 확인 중",
      "최고 음질 요청 중",
      "응답이 늦으면 기본 재생으로 돌아가요.",
    ],
    best: [
      "재생 중",
      "최고 음질로 재생 중",
      "이 영상에서 선택한 음질로 재생하고 있어요.",
    ],
    fallback: [
      "자동 복귀",
      "YouTube 기본 재생",
      "이 영상에서는 더 이상 재시도하지 않아요.",
    ],
    native: [
      "자동 선택 켜짐",
      "YouTube 기본 재생",
      "지원되는 영상에서만 음질을 조정해요.",
    ],
    idle: [
      "자동 선택 켜짐",
      "최고 음질 우선",
      "가능한 음질 중 가장 높은 단계를 먼저 요청해요.",
    ],
  };
  const mode = !config.enabled
    ? "off"
    : r.mode === "best" && (!r.current || r.current !== r.target)
      ? "native"
      : r.mode;
  const row = Object.hasOwn(desc, mode) ? desc[mode] : desc.idle;
  const codec = {
    774: "Opus",
    251: "Opus",
    250: "Opus",
    249: "Opus",
    141: "AAC",
    140: "AAC",
    139: "AAC",
  }[Number(r.current)];
  el("status").textContent = row[0];
  el("title").textContent = row[1];
  el("hint").textContent =
    codec && mode === "best"
      ? `현재 오디오  /  ${codec} (${Number(r.current)})`
      : row[2];
}
async function start() {
  config = await chrome.storage.local.get(defaults);
  for (const key of Object.keys(defaults)) {
    const input = el(key);
    input.checked = config[key];
    input.onchange = async () => {
      config[key] = input.checked;
      await chrome.storage.local.set({ [key]: input.checked });
      el("saved").textContent = "저장됨";
      clearTimeout(timer);
      timer = setTimeout(() => (el("saved").textContent = ""), 1400);
      await show();
    };
  }
  await show();
  if (innerWidth < 520) setInterval(show, 1400);
}
start();
