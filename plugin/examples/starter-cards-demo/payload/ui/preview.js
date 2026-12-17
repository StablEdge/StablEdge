// 示例卡「查看」浮层的预览页：给用户先看看这张卡会带来什么。
// - starterView.context() 拿到点开的是哪张卡（card_id）和清单里的 view.ref，据此挑要展示的模板；
// - 「就用这个」调 starterView.apply()：宿主执行那张卡本来的动作（这张是放入对话包裹）并关闭浮层，
//   不能指定别的卡，每个浮层只能成功一次；必须在点击里调；
// - 「复制大纲」只用浏览器剪贴板，不经宿主。
const TEMPLATES = {
  weekly: {
    "zh-CN": {
      title: "周报模板",
      outline: ["本周完成：按项目列出做完的事和结果", "进行中：进度、风险和预计完成时间", "下周计划：最重要的三件事", "需要的支持：要谁帮什么忙"],
    },
    "en-US": {
      title: "Weekly report template",
      outline: ["Done this week: what was finished, by project", "In progress: status, risks and expected dates", "Next week: the three most important things", "Help needed: who can help with what"],
    },
  },
};

const TEXT = {
  "zh-CN": {
    hint: "这是示例卡「查看」浮层：先看看这张卡会带来什么，满意再用。",
    apply: "✓ 就用这个",
    copy: "复制大纲",
    copied: "已复制。",
    failed: "没能完成：",
  },
  "en-US": {
    hint: "This is the example card's preview: see what the card brings before you use it.",
    apply: "✓ Use this",
    copy: "Copy outline",
    copied: "Copied.",
    failed: "Couldn't finish: ",
  },
};

const $ = (id) => document.getElementById(id);
const status = $("status");

function pick(table, locale) {
  return table[locale] ?? (locale.startsWith("zh") ? table["zh-CN"] : table["en-US"]);
}

function render(locale, ref) {
  const template = pick(TEMPLATES[ref] ?? TEMPLATES.weekly, locale);
  const text = pick(TEXT, locale);
  document.documentElement.lang = locale;
  $("title").textContent = template.title;
  $("hint").textContent = text.hint;
  $("apply").textContent = text.apply;
  $("copy").textContent = text.copy;
  $("outline").replaceChildren(
    ...template.outline.map((line) => Object.assign(document.createElement("li"), { textContent: line })),
  );
  return { template, text };
}

async function main() {
  const plugin = window.stabledgePlugin;
  if (!plugin) return;
  await plugin.ready();
  const context = plugin.starterView?.context() ?? null;
  const locale = context?.locale ?? navigator.language;
  const { template, text } = render(locale, context?.ref ?? "weekly");

  $("apply").addEventListener("click", async () => {
    try {
      // 成功后宿主会关闭浮层，这里不用再做什么。
      await plugin.starterView.apply();
    } catch (error) {
      status.textContent = `${text.failed}${error?.code ?? String(error)}`;
    }
  });

  $("copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(template.outline.join("\n"));
      status.textContent = text.copied;
    } catch (error) {
      status.textContent = `${text.failed}${error?.name ?? String(error)}`;
    }
  });
}

void main();
