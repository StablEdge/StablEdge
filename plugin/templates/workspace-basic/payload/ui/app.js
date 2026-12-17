const context = document.querySelector("#context");
const prompt = document.querySelector("#prompt");
const output = document.querySelector("#output");
let snapshotVersion = 1;

async function publishSnapshot() {
  return window.stabledgePlugin.context.publish({
    version: snapshotVersion,
    draft: prompt.value,
    available_actions: [{ name: "draft.set", payload: { text: "string" } }],
  });
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  context.textContent = `${host.plugin_id} / ${host.workspace_id} / ${host.placement}`;
  prompt.value = (await window.stabledgePlugin.storage.get("draft")) ?? "";
  // 首次 publish 成功后宿主才会把本 Workspace 标记为可绑定。
  await publishSnapshot();
}
if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

document.querySelector("#save").addEventListener("click", async () => {
  await window.stabledgePlugin.storage.set("draft", prompt.value);
  snapshotVersion += 1;
  await publishSnapshot();
  await window.stabledgePlugin.ui.setDirty(false);
});

window.addEventListener("input", () => window.stabledgePlugin.ui.setDirty(true));
window.stabledgePlugin.events.on("agent.custom", async ({ event, payload }) => {
  if (event !== "draft.set" || typeof payload?.text !== "string") {
    throw new Error(`unsupported action: ${String(event)}`);
  }
  prompt.value = payload.text;
  await window.stabledgePlugin.storage.set("draft", prompt.value);
  snapshotVersion += 1;
  await publishSnapshot();
  output.textContent = `Applied ${event}`;
});
