/**
 * 内置应用品牌图标（simple-icons，单色 `currentColor`）。
 *
 * 图标库覆盖常见编辑器 / IDE、Office、浏览器与几个国产应用；菜单项优先用这里的
 * 图形，取不到时才退回宿主从 exe 提取的图标。与彩色 logo 相比，单色图形在深色 /
 * 浅色主题下都可读，也不会出现白底方块。
 *
 * 资源由 `scripts/fetch-app-brand-icons.mjs` 生成到 `src/assets/app-brand-icons/`。
 */
const RAW = import.meta.glob("../../assets/app-brand-icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** 少数应用（WPS / 钉钉 / 飞书 / 企业微信）只有官网 favicon，以 PNG 提供。 */
const IMAGES = import.meta.glob("../../assets/app-brand-icons/*.png", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

const HTML_BY_SLUG: Record<string, string> = {};
const IMAGE_BY_SLUG: Record<string, string> = {};
for (const [path, raw] of Object.entries(RAW)) {
  const slug = path
    .split("/")
    .pop()
    ?.replace(/\.svg$/, "");
  if (slug) HTML_BY_SLUG[slug] = raw;
}
for (const [path, url] of Object.entries(IMAGES)) {
  const slug = path
    .split("/")
    .pop()
    ?.replace(/\.png$/, "");
  if (slug) IMAGE_BY_SLUG[slug] = url;
}

/** 编辑器 id（宿主 `EDITORS` 清单）→ simple-icons slug；表外的走系统图标。 */
export const EDITOR_BRAND_SLUG: Record<string, string> = {
  vscode: "visualstudiocode",
  "vscode-insiders": "visualstudiocode",
  vscodium: "vscodium",
  cursor: "cursor",
  trae: "trae",
  windsurf: "windsurf",
  pycharm: "pycharm",
  idea: "intellijidea",
  webstorm: "webstorm",
  clion: "clion",
  goland: "goland",
  rider: "rider",
  phpstorm: "phpstorm",
  "android-studio": "androidstudio",
  sublime: "sublimetext",
  zed: "zedindustries",
  notepadpp: "notepadplusplus",
  arduino: "arduino",
  rustrover: "rustrover",
  wps: "wps",
  msword: "microsoftword",
  msexcel: "microsoftexcel",
  mspowerpoint: "microsoftpowerpoint",
};

/** 默认浏览器 id（exe 名去扩展名）→ simple-icons slug。 */
export const BROWSER_BRAND_SLUG: Record<string, string> = {
  msedge: "microsoftedge",
  chrome: "googlechrome",
  firefox: "firefox",
  brave: "brave",
  opera: "opera",
  vivaldi: "vivaldi",
  safari: "safari",
  arc: "arc",
};

/** slug → 内联 SVG；未知 slug 返回 null（调用方回退系统图标 / 线框图标）。 */
export function brandIconHtml(slug: string | undefined): string | null {
  return slug ? (HTML_BY_SLUG[slug] ?? null) : null;
}

/** slug → 图片地址（仅 favicon 类应用有）；其余返回 null。 */
export function brandIconSrc(slug: string | undefined): string | null {
  return slug ? (IMAGE_BY_SLUG[slug] ?? null) : null;
}

export function editorBrandIconHtml(editorId: string): string | null {
  return brandIconHtml(EDITOR_BRAND_SLUG[editorId]);
}

export function editorBrandIconSrc(editorId: string): string | null {
  return brandIconSrc(EDITOR_BRAND_SLUG[editorId]);
}

export function browserBrandIconHtml(browserId: string | undefined): string | null {
  return browserId ? brandIconHtml(BROWSER_BRAND_SLUG[browserId]) : null;
}
