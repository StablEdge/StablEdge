/* 手动冒烟：真起 overlay.ps1，下发 init + 各状态 view，打印 ready / hotkeys / bar 回报，然后退出。
 * 只画覆盖层，不发送任何键鼠输入。运行：node plugin/com.stabledge.pc-control/tests/overlay-smoke.mjs [停留毫秒] [截图目录]
 * 给了截图目录时覆盖层以 capturable 模式启动（仅测试用），每个状态截一张全屏图，用来人工核对样式。 */
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OVERLAY_STYLE } from "../payload/worker/overlay-style.mjs";
import { HOTKEYS, VIEW } from "../payload/worker/overlay-constants.mjs";
import { buildView, asciiJson } from "../payload/worker/overlay-view.mjs";
import { RESUMED_BY } from "../payload/worker/control-constants.mjs";
import { FOLLOW_CONFIG, ENTER_FADE_MS, EDGE_SWEEP_MS, EXIT_FADE_MS } from "../payload/worker/overlay-session-constants.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "..", "payload", "worker", "overlay.ps1");
const DWELL_MS = Number(process.argv[2]) || 1500;
const READY_WAIT_MS = 20000;
const POINT = [400, 300];
const SHOT_DIR = process.argv[3] || null;
const SHOT_SETTLE_MS = 700;

function shoot(name) {
  const file = path.join(SHOT_DIR, `${name}.png`);
  const ps = "Add-Type -AssemblyName System.Drawing,System.Windows.Forms; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; " +
    "$m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); " +
    `$g.CopyFromScreen($b.X,$b.Y,0,0,$m.Size); $m.Save('${file}'); $g.Dispose(); $m.Dispose()`;
  execFileSync("powershell.exe", ["-NoProfile", "-Command", ps]);
  console.log("shot", file);
}

const proc = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT],
  { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
const events = [];
let buf = "";
proc.stdout.setEncoding("utf8");
proc.stdout.on("data", (c) => {
  buf += c; let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (l) { events.push(JSON.parse(l)); console.log("event", l); }
  }
});
proc.stderr.on("data", (d) => process.stderr.write(d));
const send = (m) => proc.stdin.write(`${asciiJson(m)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

send({ t: "init", style: OVERLAY_STYLE, hotkeys: HOTKEYS, follow: FOLLOW_CONFIG, capturable: Boolean(SHOT_DIR) });
const t0 = Date.now();
while (!events.some((e) => e.ev === "ready") && Date.now() - t0 < READY_WAIT_MS) await sleep(100);
if (!events.some((e) => e.ev === "ready")) { console.log("FAIL: no ready"); proc.kill(); process.exit(1); }
// 同轮继续新增的视图：暂停中有调用在挂起（hold）、卡片生效后的暂停 / 本轮结束（card）、没发过 token 的本轮结束（PARKED 保留「继续」）
const VARIANTS = [
  { name: VIEW.RUNNING, view: VIEW.RUNNING },
  { name: VIEW.PAUSED, view: VIEW.PAUSED },
  { name: "paused-hold", view: VIEW.PAUSED, holding: true },
  { name: "paused-live", view: VIEW.PAUSED, live: true },
  { name: "paused-card", view: VIEW.PAUSED, card: true },
  { name: VIEW.PARKED, view: VIEW.PARKED },
  { name: "parked-card", view: VIEW.PARKED, card: true },
  { name: "resumed-live", view: VIEW.RESUMED, resumedBy: RESUMED_BY.LIVE },
  { name: "resumed-redo", view: VIEW.RESUMED, resumedBy: RESUMED_BY.REDO },
  { name: VIEW.STOPPED, view: VIEW.STOPPED },
];
for (const { name, ...v } of VARIANTS) {
  send(buildView({ ...v, step: 3, what: "点击 · (400, 300)", anchor: POINT }));
  send({ t: "point", x: POINT[0], y: POINT[1], label: "点击 · (400, 300)", verb: "点击", sep: " · ", click: true, probe: true, probe_ms: 400 });
  if (SHOT_DIR) { await sleep(SHOT_SETTLE_MS); shoot(name); }
  await sleep(DWELL_MS);
}
// 会话：进入（淡入 + 边框扫开 + 光标跟随）→ 等待态「思考下一步…」→ 退出（淡出）
send(buildView({ view: VIEW.IDLE }));
await sleep(EXIT_FADE_MS);
send(buildView({ view: VIEW.RUNNING, step: 1, what: "点击 · (400, 300)", anchor: POINT, enter: true }));
send({ t: "point", x: POINT[0], y: POINT[1], label: "点击 · (400, 300)", verb: "点击", sep: " · ", click: true, probe: false, probe_ms: 400 });
await sleep(Math.max(ENTER_FADE_MS, EDGE_SWEEP_MS));
if (SHOT_DIR) { await sleep(SHOT_SETTLE_MS); shoot("session-enter"); }
send(buildView({ view: VIEW.WAITING, step: 1, anchor: POINT }));
if (SHOT_DIR) { await sleep(SHOT_SETTLE_MS); shoot("session-waiting"); }
await sleep(DWELL_MS);
const barBeforeExit = events.filter((e) => e.ev === "bar").length;
send(buildView({ view: VIEW.IDLE }));
await sleep(EXIT_FADE_MS * 2);
const barGone = events.slice(barBeforeExit).some((e) => e.ev === "bar" && e.rect === null);
console.log(barGone ? "session exit ok (bar reported null after fade)" : "FAIL: bar not hidden after session exit");
const followThrough = events.find((e) => e.ev === "ready")?.follow_click_through === true;
console.log(followThrough ? "follow layer click-through ok" : "FAIL: follow layer not click-through");
send({ t: "capture", id: 1, hide: true });
await sleep(200);
send({ t: "quit" });
await new Promise((r) => proc.on("exit", r));
const ok = events.some((e) => e.ev === "hotkeys") && events.some((e) => e.ev === "bar") && events.some((e) => e.ev === "ack") &&
  barGone && followThrough;
console.log(ok ? "ALL OK" : "FAIL: missing hotkeys/bar/ack event");
process.exit(ok ? 0 : 1);
