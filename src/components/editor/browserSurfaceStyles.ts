/**
 * 浏览器标签占位容器（原生子 WebView 盖在它上面）的样式。
 *
 * 网页标签让网站自己决定颜色：网页没给背景时按浏览器默认白底显示，所以容器用不跟主题反转的
 * 纸面色（与 HTML 预览 iframe 同一个 token），也不继承宿主的 color-scheme。加载中 / 打开失败的
 * 提示画在这层白纸上，文字取纸面墨色，深色主题下也看得清。
 */
export const BROWSER_SURFACE_CLASS =
  "relative h-full w-full bg-preview-paper text-preview-ink/60 [color-scheme:normal]";
