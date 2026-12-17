const status = document.querySelector("#status");
const note = document.querySelector("#note");
const output = document.querySelector("#output");
let saveTimer;

async function publishContext() {
  await window.stabledgePlugin.context.publish({
    kind: "idea-note",
    note: note.value,
    updated_at: new Date().toISOString(),
  });
}

async function initialize() {
  const host = await window.stabledgePlugin.ready();
  status.textContent = `${host.placement} · ${host.theme}`;
  note.value = (await window.stabledgePlugin.storage.get("idea")) ?? "";
  await window.stabledgePlugin.ui.setDirty(false);
  await publishContext();
}
if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", initialize, { once: true });

note.addEventListener("input", () => {
  void window.stabledgePlugin.ui.setDirty(true);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(async () => {
    await window.stabledgePlugin.storage.set("idea", note.value);
    await publishContext();
    await window.stabledgePlugin.ui.setDirty(false);
    status.textContent = "已自动保存";
  }, 400);
});

document.querySelector("#clear").addEventListener("click", async () => {
  note.value = "";
  output.textContent = "便签已在插件内清空。";
  await window.stabledgePlugin.storage.delete("idea");
  await publishContext();
  await window.stabledgePlugin.ui.setDirty(false);
});

for (const button of document.querySelectorAll("[data-placement]")) {
  button.addEventListener("click", () =>
    window.stabledgePlugin.ui.requestPlacement(button.dataset.placement),
  );
}

window.stabledgePlugin.events.on("agent.custom", (event) => {
  const action = event?.event;
  const payload = event?.payload ?? {};
  if (action === "replace_note" && typeof payload.content === "string") {
    note.value = payload.content;
  } else if (action === "append_note" && typeof payload.content === "string") {
    note.value = `${note.value}${note.value ? "\n" : ""}${payload.content}`;
  } else if (action === "clear_note") {
    note.value = "";
  } else {
    output.textContent = `忽略未知操作：${String(action)}`;
    return;
  }
  void window.stabledgePlugin.storage.set("idea", note.value);
  void publishContext();
  output.textContent = JSON.stringify({ action, payload }, null, 2);
  status.textContent = "Agent 已更新便签";
});
