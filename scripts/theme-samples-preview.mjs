#!/usr/bin/env node
/**
 * 内置示例主题的预览页：读 src-tauri/resources/theme-samples/<名>/manifest.json（与宿主内嵌的同一份），
 * 主题没写的变量用 src/index.css 的官方默认值补齐（cssDefaults 与 tokens.md 同源），生成一个自包含 HTML：
 * 每套主题明暗各一张界面示意（侧栏、对话气泡、工具卡、输入框、主按钮、设置卡片），旁边附宿主预览图。
 *
 *   node scripts/theme-samples-preview.mjs <输出路径.html>
 *
 * 只写参数给的那一个文件；页面里的图片以内联 data URL 嵌入，离线可看。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cssDefaults } from "./user-theme-skill-doc.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLES_DIR = join(ROOT, "src-tauri", "resources", "theme-samples");
const SAMPLE_IDS = ["warm-paper", "midnight-contrast"];
const MODES = ["light", "dark"];
const REGION_VEIL_FLOOR = { app: 0.35, conversation: 0.72 };

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

const dataUrl = (path) => `data:image/png;base64,${readFileSync(path).toString("base64")}`;

/** 一种明暗下生效的变量表：官方浅色 →（深色时）官方深色 → 主题。 */
function effectiveVars(defaults, manifest, mode) {
  const vars = new Map(defaults.light);
  if (mode === "dark") for (const [name, value] of defaults.dark) vars.set(name, value);
  for (const [name, value] of Object.entries(manifest.tokens?.[mode] ?? {})) vars.set(name, value);
  return vars;
}

function styleAttr(vars) {
  return [...vars].map(([name, value]) => `${name}:${value}`).join(";");
}

function regionLayer(folder, manifest, region) {
  const spec = manifest.regions?.[region];
  if (!spec) return "";
  const veil = spec.veil ?? REGION_VEIL_FLOOR[region];
  const image = dataUrl(join(folder, spec.image));
  const fit = spec.fit ?? "cover";
  return `<div class="region" style="background-image:url(${image});background-size:${fit};opacity:${spec.opacity ?? 1}"></div><div class="veil" data-region="${region}" style="opacity:${veil}"></div>`;
}

function mock(folder, manifest, mode, defaults) {
  const vars = effectiveVars(defaults, manifest, mode);
  const label = mode === "light" ? "浅色" : "深色";
  return `<figure class="mock" style="${escapeHtml(styleAttr(vars))}">
  <figcaption>${label}</figcaption>
  <div class="app">
    ${regionLayer(folder, manifest, "app")}
    <aside class="sidebar">
      <div class="logo"><span class="mark"></span><b>StablEdge</b></div>
      <div class="row selected">配色方案讨论</div>
      <div class="row">周报整理</div>
      <div class="row muted">昨天 · 数据清洗脚本</div>
      <div class="row muted">上周 · 发布清单</div>
    </aside>
    <main class="conversation">
      ${regionLayer(folder, manifest, "conversation")}
      <div class="content">
        <div class="bubble">把设置页的主色换成暖一点的颜色</div>
        <p class="answer">好的，我先看一下当前主题用到的变量，再给你两版配色。</p>
        <div class="card">
          <div class="card-head"><span class="dot"></span><b>theme_pack</b><span class="tag">已完成</span></div>
          <p class="muted">对比度 6 项全部达标 · 包大小 18 KB</p>
        </div>
        <p class="secondary">预览弹窗已经打开，满意就点「导入并应用」。</p>
        <div class="settings">
          <div><b>示例主题</b><p class="muted">首次打开主题库时自动放进来。</p></div>
          <span class="switch"><i></i></span>
          <button class="ghost">导出</button><button class="primary">应用</button>
        </div>
        <div class="composer"><span class="muted">给 Agent 发消息…</span><button class="send">➤</button></div>
      </div>
    </main>
  </div>
</figure>`;
}

function sampleSection(id, defaults) {
  const folder = join(SAMPLES_DIR, id);
  const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
  const name = manifest.name["zh-CN"] ?? manifest.name.en ?? id;
  const description = manifest.description?.["zh-CN"] ?? "";
  const regions = Object.entries(manifest.regions ?? {})
    .map(([region, spec]) => `${region} · ${spec.image} · veil ${spec.veil}`)
    .join("；");
  return `<section>
  <h2>${escapeHtml(name)} <small>${escapeHtml(manifest.id)}</small></h2>
  <p>${escapeHtml(description)}</p>
  <p class="meta">区块背景：${escapeHtml(regions || "无")}；主色 浅 ${escapeHtml(manifest.tokens.light["--wna-primary"])} / 深 ${escapeHtml(manifest.tokens.dark["--wna-primary"])}</p>
  <div class="pair">${MODES.map((mode) => mock(folder, manifest, mode, defaults)).join("")}</div>
  <figure class="host"><figcaption>宿主预览图（preview.png，由 scripts/theme-samples.py render 生成）</figcaption><img alt="" src="${dataUrl(join(folder, "preview.png"))}"></figure>
</section>`;
}

const PAGE_CSS = `
body{margin:0;padding:32px;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;background:#f4f4f5;color:#18181b}
h1{font-size:22px;margin:0 0 4px}h2{font-size:18px;margin:32px 0 4px}h2 small{font-weight:400;color:#71717a;font-size:12px}
.meta{color:#52525b;font-size:12px}.pair{display:flex;gap:16px;flex-wrap:wrap}
figure{margin:0}figcaption{font-size:12px;color:#52525b;margin-bottom:6px}
.host img{width:640px;max-width:100%;border:1px solid #d4d4d8;border-radius:8px}.host{margin-top:16px}
.mock .app{position:relative;display:flex;width:560px;height:400px;overflow:hidden;border-radius:12px;
  background:var(--surface-app);color:var(--fg);box-shadow:0 1px 3px rgba(0,0,0,.15)}
.region{position:absolute;inset:0;background-position:center}
.veil{position:absolute;inset:0}.app>.veil{background:var(--surface-app)}.conversation>.veil{background:var(--workspace-conversation-surface)}
.sidebar{position:relative;width:150px;padding:12px 8px;font-size:12px;color:var(--sidebar-fg)}
.logo{display:flex;align-items:center;gap:6px;margin:0 6px 12px}.mark{width:16px;height:16px;border-radius:var(--radius-md);background:var(--wna-primary)}
.row{padding:5px 8px;border-radius:var(--radius-md);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.row.selected{background:var(--surface-row-selected)}.muted{color:var(--fg-muted)}.secondary{color:var(--fg-secondary)}
.conversation{position:relative;flex:1;margin:8px 8px 8px 0;border:1px solid var(--border-default);border-radius:var(--radius-pane);
  background:var(--workspace-conversation-surface);overflow:hidden}
.content{position:relative;display:flex;flex-direction:column;gap:8px;height:100%;box-sizing:border-box;padding:12px;font-size:12.5px}
.content p{margin:0}
.bubble{align-self:flex-end;max-width:80%;padding:6px 10px;border-radius:var(--radius-bubble);background:var(--user-message-bg)}
.card{padding:8px 10px;border:1px solid var(--border-default);border-radius:var(--radius-chat-block);background:var(--chat-block-bg)}
.card-head{display:flex;align-items:center;gap:6px}.dot{width:10px;height:10px;border-radius:50%;background:var(--wna-primary)}
.tag{margin-left:auto;font-size:11px;padding:0 6px;border-radius:var(--radius-sm);background:var(--wna-primary-bg);color:var(--fg-link)}
.settings{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius-lg);
  background:var(--surface-panel)}.settings>div{flex:1}
.switch{width:28px;height:16px;border-radius:999px;background:var(--switch-on);position:relative}
.switch i{position:absolute;right:2px;top:2px;width:12px;height:12px;border-radius:50%;background:var(--switch-thumb)}
button{font:inherit;font-size:12px;padding:3px 10px;border-radius:var(--radius-button);cursor:default}
.primary{border:0;background:var(--wna-primary);color:var(--on-accent)}
.ghost{border:1px solid var(--border-default);background:transparent;color:var(--fg)}
.composer{margin-top:auto;display:flex;align-items:flex-end;justify-content:space-between;min-height:56px;padding:10px 12px;
  border:1px solid var(--border-default);border-radius:var(--radius-chat-composer);background:var(--chat-composer-bg)}
.send{width:26px;height:26px;padding:0;border:0;border-radius:50%;background:var(--wna-primary);color:var(--on-accent)}
`;

function main() {
  const output = process.argv[2];
  if (!output) {
    console.error("用法：node scripts/theme-samples-preview.mjs <输出路径.html>");
    process.exit(1);
  }
  const defaults = cssDefaults(readFileSync(join(ROOT, "src", "index.css"), "utf8"));
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>P9 示例主题预览</title><style>${PAGE_CSS}</style></head>
<body>
<h1>P9 示例主题预览</h1>
<p class="meta">取值来自 src-tauri/resources/theme-samples/*/manifest.json（宿主内嵌的同一份）；主题没写的变量用 src/index.css 官方默认值。区块背景按「面板底色按 veil 不透明度盖在图上」近似，真实效果以 P7 渲染为准。</p>
${SAMPLE_IDS.map((id) => sampleSection(id, defaults)).join("\n")}
</body></html>
`;
  mkdirSync(dirname(resolve(output)), { recursive: true });
  writeFileSync(resolve(output), html, "utf8");
  console.log(`已写 ${resolve(output)}`);
}

main();
