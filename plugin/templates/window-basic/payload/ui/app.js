const surface = document.querySelector("#surface");
const statusLine = document.querySelector("#status");
const openButton = document.querySelector("#open");
const closeButton = document.querySelector("#close");
const renameButton = document.querySelector("#rename");
const titleInput = document.querySelector("#title");

function report(error) {
  statusLine.textContent = error?.code ? String(error.code) : String(error);
}

async function initialize() {
  await window.stabledgePlugin.ready();
  const win = window.stabledgePlugin.window;
  if (!win) {
    openButton.disabled = true;
    statusLine.textContent = "This StablEdge version does not support plugin windows.";
    return;
  }
  // capabilities() is only available inside a plugin window.
  const inWindow = await win.capabilities().then(
    () => true,
    () => false,
  );
  surface.textContent = inWindow ? "Plugin window" : "Plugin panel";
  openButton.hidden = inWindow;
  closeButton.hidden = !inWindow;
  renameButton.hidden = !inWindow;
  win.on("closed", ({ window_id, reason }) => {
    statusLine.textContent = `${window_id} closed (${reason})`;
  });
}

openButton.addEventListener("click", async () => {
  try {
    // Must run inside the click handler: window.open requires user activation.
    await window.stabledgePlugin.window.open("main_window");
  } catch (error) {
    report(error);
  }
});

closeButton.addEventListener("click", async () => {
  try {
    await window.stabledgePlugin.window.close();
  } catch (error) {
    report(error);
  }
});

renameButton.addEventListener("click", async () => {
  try {
    const title = titleInput.value.trim();
    if (title) await window.stabledgePlugin.window.setTitle(title);
  } catch (error) {
    report(error);
  }
});

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
