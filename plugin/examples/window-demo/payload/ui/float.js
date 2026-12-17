const orb = document.querySelector("#orb");
const card = document.querySelector("#card");
const note = document.querySelector("#note");

function render(layoutId) {
  const isCard = layoutId === "card";
  orb.hidden = isCard;
  card.hidden = !isCard;
  document.body.classList.toggle("layout-card", isCard);
  document.body.classList.toggle("layout-orb", !isCard);
}

async function applyLayout(layoutId) {
  try {
    await window.stabledgePlugin.window.setLayout(layoutId);
    render(layoutId);
  } catch (error) {
    render("card");
    note.textContent = error?.code ? String(error.code) : String(error);
  }
}

async function initialize() {
  await window.stabledgePlugin.ready();
  const win = window.stabledgePlugin.window;
  if (!win) return;
  const caps = await win.capabilities();
  // 不假定 manifest 声明一定生效：按实际能力降级。
  document.body.classList.toggle("opaque", !caps.transparent);
  const hints = [];
  if (!caps.transparent) hints.push("当前平台不支持透明");
  if (!caps.always_on_top) hints.push("未置顶");
  if (caps.taskbar) hints.push("显示任务栏项");
  note.textContent = hints.join("；");
}

document.querySelector("#expand").addEventListener("click", () => void applyLayout("card"));
document.querySelector("#collapse").addEventListener("click", () => void applyLayout("orb"));

if (window.stabledgePlugin) void initialize();
else window.addEventListener("stabledge:ready", () => void initialize(), { once: true });
