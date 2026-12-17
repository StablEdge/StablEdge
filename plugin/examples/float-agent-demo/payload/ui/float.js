// 悬浮助手示例（Q459 窗口中继验收）：窗口里的 agent.lite / account 调用由宿主转主窗口代发，
// 事件由主窗口回推。插件这边写法与侧栏完全一样，不感知中继。

const PHASE_LABEL = {
  queued: "排队中",
  started: "已开始",
  tool: "调用工具",
  waiting: "等待你在主窗口处理",
  completed: "已完成",
  stopped: "已停止",
  failed: "失败",
  rejected: "被拒绝",
};
const TERMINAL_PHASES = new Set(["completed", "stopped", "failed", "rejected"]);

const $ = (selector) => document.querySelector(selector);
const form = $("#composer");
const input = $("#message");
const sendButton = $("#send");
const stopButton = $("#stop");
const revealButton = $("#reveal");
const statusLine = $("#status");
const reply = $("#reply");
const balanceChip = $("#balance");
const usageLine = $("#usage");

const state = { runId: null, threadId: null, busy: false };

function errorText(error) {
  if (error && error.code) return `${error.code}：${error.message || ""}`;
  return String(error);
}

function setStatus(text, isError = false) {
  statusLine.textContent = text;
  statusLine.classList.toggle("error", isError);
}

function setBusy(busy) {
  state.busy = busy;
  sendButton.disabled = busy;
  stopButton.disabled = !busy || !state.threadId;
  revealButton.disabled = !state.threadId;
}

async function refreshAccount() {
  const plugin = window.stabledgePlugin;
  try {
    const balance = await plugin.account.balance.get();
    if (balance.status !== "ok") balanceChip.textContent = "余额不可用";
    else if (balance.unlimited) balanceChip.textContent = "额度不限";
    else balanceChip.textContent = `余额 ${balance.remaining} ${balance.unit}`;
  } catch (error) {
    balanceChip.textContent = "余额 —";
    balanceChip.title = errorText(error);
  }
  try {
    const usage = await plugin.account.usage.get();
    usageLine.textContent =
      usage.status === "ok"
        ? `本月用量 ${usage.used} ${usage.unit} · ${usage.total_tokens} tokens`
        : "本月用量不可用";
  } catch (error) {
    usageLine.textContent = `本月用量 — ${errorText(error)}`;
  }
}

function onRunEvent(event) {
  if (!event || (state.runId && event.run_id !== state.runId)) return;
  state.threadId = event.thread_id || state.threadId;
  if (event.phase === "delta") reply.textContent += event.text || "";
  if (event.phase === "completed") reply.textContent = event.text || reply.textContent;
  const label = PHASE_LABEL[event.phase];
  if (label) {
    const detail = event.tool_name || event.reason || event.code || "";
    setStatus(detail ? `${label}（${detail}）` : label, event.phase === "failed");
  }
  if (TERMINAL_PHASES.has(event.phase)) {
    setBusy(false);
    void refreshAccount();
  } else {
    setBusy(true);
  }
}

async function send() {
  const message = input.value.trim();
  if (!message || state.busy) return;
  reply.textContent = "";
  state.runId = null;
  setStatus("发送中…");
  setBusy(true);
  try {
    // 新建一条对话，免得打断用户在主窗口里正在看的那条。
    const result = await window.stabledgePlugin.agent.lite.send({
      message,
      thread: { kind: "new", title: "悬浮助手" },
    });
    state.runId = result.run_id;
    state.threadId = result.thread_id;
    input.value = "";
    setStatus(result.queued ? PHASE_LABEL.queued : "已受理");
    setBusy(true);
  } catch (error) {
    setStatus(errorText(error), true);
    setBusy(false);
  }
}

async function stop() {
  if (!state.threadId) return;
  try {
    await window.stabledgePlugin.agent.lite.stop(state.threadId);
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

async function reveal() {
  if (!state.threadId) return;
  try {
    // 必须在用户点击里调：宿主按浏览器激活状态核实手势，然后把主窗口带到前台。
    await window.stabledgePlugin.agent.lite.reveal(state.threadId);
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

async function initialize() {
  const plugin = window.stabledgePlugin;
  await plugin.ready();
  const caps = plugin.window ? await plugin.window.capabilities() : null;
  // 不假定透明一定生效：按实际能力降级为主题底色。
  document.body.classList.toggle("opaque", !caps || !caps.transparent);
  plugin.events.on("agent.lite.run", onRunEvent);
  plugin.events.on("account.changed", () => void refreshAccount());
  await refreshAccount();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void send();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.ctrlKey) {
    event.preventDefault();
    void send();
  }
});
stopButton.addEventListener("click", () => void stop());
revealButton.addEventListener("click", () => void reveal());

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
