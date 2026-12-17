const $ = (selector) => document.querySelector(selector);
const eventList = $("#events");

function showError(error) {
  $("#error").textContent = error?.code ? String(error.code) : String(error);
}

function logEvent(name, payload) {
  const item = document.createElement("li");
  item.textContent = `${name} ${JSON.stringify(payload)}`;
  eventList.prepend(item);
  while (eventList.children.length > 20) eventList.lastElementChild.remove();
}

/** 所有按钮都在点击处理函数里直接调用 bridge：open / focus 需要用户激活。 */
function bind(selector, action) {
  $(selector).addEventListener("click", async () => {
    $("#error").textContent = "";
    try {
      await action();
    } catch (error) {
      showError(error);
    }
  });
}

async function initialize() {
  const context = await window.stabledgePlugin.ready();
  const win = window.stabledgePlugin.window;
  if (!win) {
    $("#support").textContent = "当前 StablEdge 版本不支持插件窗口（需要 0.4.5 或更高）。";
    for (const button of document.querySelectorAll("#opener button")) button.disabled = true;
    return;
  }
  const caps = await win.capabilities().catch(() => null);
  const inWindow = caps !== null;
  $("#surface").textContent = inWindow ? "窗口能力示例（窗口）" : "窗口能力示例（面板）";
  $("#opener").hidden = inWindow;
  $("#in-window").hidden = !inWindow;
  $("#caps").textContent = JSON.stringify(
    caps ?? { surface: context.placement, granted: context.granted_permissions },
    null,
    2,
  );
  win.on("opened", (payload) => logEvent("opened", payload));
  win.on("closed", (payload) => logEvent("closed", payload));
  win.on("focus_changed", (payload) => logEvent("focus_changed", payload));
}

bind("#open-app", () => window.stabledgePlugin.window.open("app_window"));
bind("#open-float", () => window.stabledgePlugin.window.open("float"));
bind("#open-system", () => window.stabledgePlugin.window.open("system_window"));
bind("#rename", () => window.stabledgePlugin.window.setTitle($("#title").value.trim() || "窗口"));
bind("#close", () => window.stabledgePlugin.window.close());
bind("#set-status", async () => {
  if (!window.stabledgePlugin.profile) throw new Error("profile API unavailable");
  await window.stabledgePlugin.profile.setStatus("demo_status", $("#status-text").value);
});
bind("#clear-status", async () => {
  if (!window.stabledgePlugin.profile) throw new Error("profile API unavailable");
  await window.stabledgePlugin.profile.setStatus("demo_status", "");
});

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
