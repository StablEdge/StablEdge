const context = document.querySelector("#context");
const prompt = document.querySelector("#prompt");
const output = document.querySelector("#output");

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  context.textContent = `${host.plugin_id} / ${host.workspace_id} / ${host.placement}`;
  prompt.value = (await window.stabledgePlugin.storage.get("draft")) ?? "";
  await window.stabledgePlugin.context.publish({ draft: prompt.value });
}
if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

document.querySelector("#save").addEventListener("click", async () => {
  await window.stabledgePlugin.storage.set("draft", prompt.value);
  await window.stabledgePlugin.context.publish({ draft: prompt.value });
  await window.stabledgePlugin.ui.setDirty(false);
});

window.addEventListener("input", () => window.stabledgePlugin.ui.setDirty(true));
window.stabledgePlugin.events.on("agent.custom", (event) => {
  output.textContent = JSON.stringify(event, null, 2);
});
