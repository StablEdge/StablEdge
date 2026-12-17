const output = document.querySelector("#metrics");
let latest = null;

function uptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  return `${days}天${hours}时`;
}

function render() {
  if (!latest) return;
  const cpu = Math.round(latest.cpu_percent);
  const memory = Math.round(latest.memory_percent);
  output.textContent =
    innerWidth >= 230
      ? `CPU ${cpu}% · 内存 ${memory}% · 运行 ${uptime(latest.uptime_seconds)}`
      : innerWidth >= 185
        ? `CPU ${cpu}% · MEM ${memory}% · UP ${uptime(latest.uptime_seconds)}`
        : `CPU ${cpu}% · MEM ${memory}%`;
  output.title = `采样时间：${latest.sampled_at}`;
}

// 宿主 SDK 会自动设置 data-theme；这里保留是为了兼容不经过 SDK 注入的界面，
// 确认顶栏走 SDK 的 ready / theme_changed 后可删。TODO(2026-11-02)
function applyTheme({ theme } = {}) {
  if (theme) document.documentElement.dataset.theme = theme;
}

async function sample() {
  try {
    latest = await window.stabledgePlugin.services.invoke("host.system_metrics", "sample");
    render();
  } catch {
    // 保留最近一次有效值；从未成功时保留 HTML 中的占位值。
  }
}

window.addEventListener("resize", render);
async function initialize() {
  applyTheme(await window.stabledgePlugin.ready());
  window.stabledgePlugin.events.on("host.theme_changed", applyTheme);
  await sample();
  window.setInterval(sample, 2000);
}

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
