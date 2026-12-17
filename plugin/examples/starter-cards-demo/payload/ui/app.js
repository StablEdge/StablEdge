// 示例卡演示面板：笔记只存在本页内存里，重点是验证「打开插件」卡能把这里打开，
// 以及用 chat.insertChip 把清单里声明的包裹放进对话输入框（要用户点按钮，放入后不发送）。
const TEXT = {
  "zh-CN": {
    inserted: "已放进对话输入框，发不发由你决定。",
    failed: "没能放进输入框：",
  },
  "en-US": {
    title: "Last note",
    hint: "The “Open plugin” example card opened this panel: the host called the Worker's starter.open_last, which returned opens to ask the host to show it.",
    insert: "Add this note to the chat",
    inserted: "Added to the message box. You decide whether to send it.",
    failed: "Couldn't add it to the message box: ",
  },
};

/** 清单 contributions.chat_chips 里声明的包裹 id。 */
const CHIP_ID = "weekly-report";
/** 包裹上显示的文字最多 40 个字符（宿主超限会拒绝，不截断）。 */
const LABEL_MAX_CHARS = 40;
/** 包裹说明文字最多 2000 个字符。 */
const TEXT_MAX_CHARS = 2000;
const clamp = (value, max) => Array.from(value).slice(0, max).join("");

const locale = navigator.language;
const zh = locale.startsWith("zh");
const text = TEXT[locale] ?? (zh ? null : TEXT["en-US"]);
const messages = text ?? TEXT["zh-CN"];
if (text && !zh) {
  document.documentElement.lang = locale;
  document.getElementById("title").textContent = text.title;
  document.getElementById("hint").textContent = text.hint;
  document.getElementById("insert-chip").textContent = text.insert;
}

const note = document.getElementById("note");
const status = document.getElementById("insert-status");

document.getElementById("insert-chip").addEventListener("click", async () => {
  const plugin = window.stabledgePlugin;
  if (!plugin) return;
  const body = note.value.trim();
  const firstLine = body.split("\n")[0] ?? "";
  try {
    // 必须在点击里调：宿主按用户手势放行。label / text 覆盖清单里的静态内容，附件沿用清单。
    await plugin.chat.insertChip({
      chip: CHIP_ID,
      ...(firstLine ? { label: clamp(firstLine, LABEL_MAX_CHARS) } : {}),
      ...(body ? { text: clamp(body, TEXT_MAX_CHARS) } : {}),
    });
    status.textContent = messages.inserted;
  } catch (error) {
    status.textContent = `${messages.failed}${error?.code ?? String(error)}`;
  }
});
