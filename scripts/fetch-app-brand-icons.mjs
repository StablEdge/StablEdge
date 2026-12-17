// 一次性脚本：准备「在哪里打开」用的内置应用品牌图标库。
//
// 数据源：simple-icons（CC0-1.0）。与彩色的官方 logo 不同，这里统一输出
// `fill="currentColor"` 的单色图形：右键菜单在深色 / 浅色两种主题下都能用，
// 不会出现白底方块，也与菜单里其它线框图标同一视觉重量。
//
// simple-icons 没有的品牌（WPS / 钉钉 / 飞书 / 企业微信 / WinRAR / Bandizip /
// Foxit / SumatraPDF / Typora / Beyond Compare / XMind / QQ浏览器 / 360浏览器）
// 以各家官网 favicon 转成的 32px PNG 随仓库提交；本脚本遇到同名 PNG 会跳过，
// 不会把 PNG 覆盖成 SVG。
//
// 运行：
//   node scripts/fetch-app-brand-icons.mjs --dry   # 只打印将写入的清单
//   node scripts/fetch-app-brand-icons.mjs         # 下载 SVG 到 src/assets/app-brand-icons/
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "..", "src", "assets", "app-brand-icons");
const CDN = "https://cdn.jsdelivr.net/npm/simple-icons@latest";
const DRY = process.argv.includes("--dry");

// slug 即 simple-icons 的图标文件名（品牌名的规范化形式）。
const SLUGS = [
  // 编辑器 / IDE
  "visualstudiocode",
  "cursor",
  "windsurf",
  "vscodium",
  "pycharm",
  "intellijidea",
  "webstorm",
  "clion",
  "goland",
  "rider",
  "phpstorm",
  "androidstudio",
  "sublimetext",
  "zedindustries",
  "notepadplusplus",
  "arduino",
  // 办公
  "microsoftword",
  "microsoftexcel",
  "microsoftpowerpoint",
  "microsoftoffice",
  // 浏览器
  "googlechrome",
  "microsoftedge",
  "firefox",
  "brave",
  "opera",
  "vivaldi",
  "safari",
  "arc",
  // 其它常用 / 国产应用
  "wechat",
  "tencentqq",
  "windowsterminal",
  // 更多 IDE / 编辑器
  "trae",
  "datagrip",
  "eclipseide",
  "vim",
  "neovim",
  "gnuemacs",
  "xcode",
  // 办公 / 文档
  "libreoffice",
  "onlyoffice",
  "typora",
  // 浏览器
  "torproject",
  // 设计 / 图片
  "adobephotoshop",
  "adobeillustrator",
  "figma",
  "sketch",
  // 压缩 / PDF / 播放器
  "7zip",
  "adobeacrobatreader",
  "vlcmediaplayer",
  // 终端 / 数据库 / API / 协作
  "iterm2",
  "warp",
  "dbeaver",
  "mysql",
  "postman",
  "insomnia",
  "apifox",
  "notion",
  "obsidian",
  "docker",
  "github",
  "sourcetree",
];

/** 去掉标题、统一成 currentColor，并给一个正方形 viewBox 尺寸。 */
function normalize(svg) {
  return svg.replace(/<title>[\s\S]*?<\/title>/, "").replace(/<svg\b([^>]*)>/, (_full, attrs) => {
    const cleaned = attrs.replace(/\s(?:fill|width|height)="[^"]*"/g, "");
    return `<svg${cleaned} fill="currentColor" width="24" height="24" aria-hidden="true" focusable="false">`;
  });
}

async function main() {
  if (DRY) {
    for (const slug of SLUGS) console.log(slug);
    return;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  let downloaded = 0;
  let skipped = 0;
  const missing = [];
  for (const slug of SLUGS) {
    const dest = join(OUT_DIR, `${slug}.svg`);
    if (existsSync(dest) || existsSync(join(OUT_DIR, `${slug}.png`))) {
      skipped++;
      continue;
    }
    const res = await fetch(`${CDN}/icons/${slug}.svg`);
    if (!res.ok) {
      missing.push(`${slug}(${res.status})`);
      continue;
    }
    writeFileSync(dest, normalize(await res.text()), "utf8");
    downloaded++;
  }
  console.log(`下载 ${downloaded} 个、跳过 ${skipped} 个 -> src/assets/app-brand-icons/`);
  if (missing.length) console.log(`源缺失（回退系统图标）: ${missing.join(", ")}`);
}

await main();
