// Vite 插件：KaTeX 样式只留 woff2 字体（图形主程序瘦身 G6）。
//
// katex.min.css 每个 @font-face 都列了 woff2、woff、ttf 三种，Vite 会把三种都打进包
// （20 个字体，woff 约 0.30 MB、ttf 约 0.51 MB）。WebView2 和 WebKitGTK 都支持 woff2，
// 永远用不到后两种，所以在 vite:css 处理 url() 之前把它们从 src 列表里删掉。
// KaTeX 升级后写法变了、删不干净时直接报错，免得体积悄悄回涨。

export const KATEX_WOFF2_ONLY_PLUGIN_NAME = "katex-woff2-only";
const KATEX_CSS_ID = /[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css$/;
const QUERY_START = "?";
// `,url(fonts/X.woff) format("woff")` 或 `,url(fonts/X.ttf) format("truetype")`；woff2 不匹配。
const LEGACY_FONT_SRC =
  /,\s*url\(\s*["']?[^)"']+\.(?:woff|ttf)["']?\s*\)\s*format\(\s*["'](?:woff|truetype)["']\s*\)/g;
const LEGACY_FONT_URL = /\.(?:woff|ttf)["']?\s*\)/;

export function isKatexCss(id) {
  return KATEX_CSS_ID.test(id.split(QUERY_START)[0]);
}

/** 删掉 @font-face src 里的 woff、ttf 两项；返回删后的样式和删了几项。 */
export function stripLegacyKatexFonts(css) {
  let removed = 0;
  const code = css.replace(LEGACY_FONT_SRC, () => {
    removed += 1;
    return "";
  });
  return { code, removed, leftover: LEGACY_FONT_URL.test(code) };
}

export function katexWoff2Only() {
  return {
    name: KATEX_WOFF2_ONLY_PLUGIN_NAME,
    enforce: "pre",
    transform(code, id) {
      if (!isKatexCss(id)) return null;
      const out = stripLegacyKatexFonts(code);
      if (out.removed === 0 || out.leftover) {
        this.error(
          `${KATEX_WOFF2_ONLY_PLUGIN_NAME}: ${id} 里的 woff/ttf 没有删干净（删了 ${out.removed} 项），` +
            "KaTeX 的 @font-face 写法可能变了，请更新 scripts/vite-katex-woff2-only.mjs",
        );
      }
      return { code: out.code, map: null };
    },
  };
}
