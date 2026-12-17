// 渲染器清单：brand-apply.mjs 按这里的顺序调用，每个渲染器
// `render(brand, ctx) => Array<{ path, content }>`（path 为仓库相对路径，`/` 分隔）。
import * as app from "./app.mjs";
import * as host from "./host.mjs";
import * as installer from "./installer.mjs";
import * as tauri from "./tauri.mjs";

export const RENDERERS = Object.freeze([
  { name: "tauri", render: tauri.render },
  { name: "app", render: app.render },
  { name: "host", render: host.render },
  { name: "installer", render: installer.render },
]);
