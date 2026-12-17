// 安装器品牌渲染器：默认品牌快照（与已提交的生成物逐字节一致、符合 prettier）、四套主题的输出、校验报错路径。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { ENV_TAURI_CONFIG, shellBrandEnv } from "../../installer-shell-release.mjs";
import {
  BrandInstallerError,
  MAX_IMAGE_BYTES,
  OUTPUT_CSS,
  OUTPUT_JS,
  OUTPUT_RS,
  listThemes,
  render,
} from "./installer.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CTX = { repoRoot: REPO_ROOT };

/** 实现契约 §2 的默认 brand.json 经 load.mjs 规范化后的结果。 */
const DEFAULT_BRAND = Object.freeze({
  schemaVersion: 1,
  id: "default",
  displayName: "StablEdge",
  publisher: "",
  copyright: "",
  shortDescription: "",
  website: "",
  supportEmail: "",
  icons: { dir: null },
  aboutLogo: null,
  license: { file: null },
  legalLinks: {
    terms: "https://stabledge.com/terms",
    privacy: "https://stabledge.com/privacy",
    download: "https://stabledge.com/download",
  },
  poweredBy: false,
  updater: { mode: "env" },
  installer: {
    theme: "stabledge",
    colors: null,
    orb: null,
    logo: null,
    hero: null,
    copy: {},
    nsis: { headerImage: null, sidebarImage: null, installerIcon: null },
  },
  identity: {
    identifier: "com.agent-desktop.app",
    productName: "StablEdge",
    deepLinkScheme: "stabledge",
    dataDirName: "StablEdge",
    runValueName: "StablEdge",
  },
  isDefault: true,
  brandDir: path.join(REPO_ROOT, "brand", "default"),
});

const CSS_HEADER =
  "/* 由 scripts/brand-apply.mjs 生成，勿手改。只写 CSS 变量覆盖，显隐规则在 styles.css。 */\n";

const DEFAULT_JS = `// 由 scripts/brand-apply.mjs 生成，勿手改。外壳界面由 brand.js 读取，见 scripts/brand/renderers/installer.mjs。
"use strict";
window.__BRAND__ = Object.freeze({
  displayName: "StablEdge",
  scheme: "system",
  logo: null,
  hero: "orb",
  titleGradient: true,
  poweredBy: false,
  poweredByName: "StablEdge",
  legalLinks: {
    terms: "https://stabledge.com/terms",
    privacy: "https://stabledge.com/privacy",
    download: "https://stabledge.com/download",
  },
  copy: {},
});
`;

const DEFAULT_RS = `//! 由 scripts/brand-apply.mjs 生成，勿手改。
//! 外壳的品牌显示名与法律链接；身份常量（安装目录、卸载键、Run 值名等）不在这里，见 \`constants.rs\`。

/// 窗口标题里的产品显示名。
pub const DISPLAY_NAME: &str = "StablEdge";
/// 欢迎页「用户协议」链接。
pub const TERMS_URL: &str = "https://stabledge.com/terms";
/// 欢迎页「隐私政策」链接。
pub const PRIVACY_URL: &str = "https://stabledge.com/privacy";
/// 拦截页「下载最新版」链接。
pub const DOWNLOAD_URL: &str = "https://stabledge.com/download";
`;

const LIGHT_CSS = `${CSS_HEADER}:root {
  --brand-500: #0e9f8e;
  --brand-400: #2bb5a3;
}
body:not(.dark) {
  --wna-primary: #0e9f8e;
  --wna-primary-bg: color-mix(in srgb, #0e9f8e 12%, #fff);
  --pane-glow: color-mix(in srgb, #0e9f8e 12%, transparent);
  --orb-void: #0b3b36;
}
body.dark {
  --brand-500: #0e9f8e;
  --brand-400: #2bb5a3;
  --wna-primary: #2bb5a3;
  --wna-primary-bg: color-mix(in srgb, #0e9f8e 18%, transparent);
  --pane-glow: color-mix(in srgb, #0e9f8e 12%, transparent);
  --orb-void: #02201d;
}
.orb {
  --hot: #effffc;
  --bright: #8ee8db;
  --mid: #14b8a6;
  --deep: #0b6b62;
  --cool: #67e8f9;
}
`;

const PLAIN_CSS = `${CSS_HEADER}:root {
  --brand-500: #3f3f46;
  --brand-400: #52525b;
}
body:not(.dark) {
  --wna-primary: #3f3f46;
  --wna-primary-bg: color-mix(in srgb, #3f3f46 12%, #fff);
  --pane-glow: color-mix(in srgb, #3f3f46 12%, transparent);
}
body.dark {
  --brand-500: #e4e4e7;
  --brand-400: #f4f4f5;
  --wna-primary: #f4f4f5;
  --wna-primary-bg: color-mix(in srgb, #e4e4e7 18%, transparent);
  --pane-glow: color-mix(in srgb, #3f3f46 12%, transparent);
  --on-primary: #09090b;
}
`;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const LOGO_INNER = '<rect width="8" height="8" rx="1.6" fill="var(--brand-500)"/>';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brand-installer-"));

/** 示例部署方品牌（设计稿的 Northwind），只换主题和要测的 installer 字段。 */
function sample(installer = {}, extra = {}) {
  return {
    ...structuredClone({ ...DEFAULT_BRAND }),
    id: "northwind",
    displayName: "Northwind 助手",
    poweredBy: true,
    isDefault: false,
    brandDir: tmpDir,
    ...extra,
    installer: { ...structuredClone(DEFAULT_BRAND.installer), ...installer },
  };
}

function writeTmp(name, content) {
  fs.writeFileSync(path.join(tmpDir, name), content);
  return name;
}

const byPath = (outputs) => Object.fromEntries(outputs.map((o) => [o.path, o.content]));

function brandData(js) {
  const sandbox = { window: {} };
  vm.runInNewContext(js, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window.__BRAND__));
}

function expectError(brand, pattern) {
  assert.throws(
    () => render(brand, CTX),
    (e) => e instanceof BrandInstallerError && pattern.test(e.message),
  );
}

test("预置主题就是四套", () => {
  assert.deepEqual(listThemes(REPO_ROOT), ["dark", "light", "plain", "stabledge"]);
});

test("默认品牌：三份生成物的快照", () => {
  const out = byPath(render(DEFAULT_BRAND, CTX));
  assert.deepEqual(Object.keys(out), [OUTPUT_JS, OUTPUT_CSS, OUTPUT_RS]);
  assert.equal(out[OUTPUT_JS], DEFAULT_JS);
  assert.equal(out[OUTPUT_CSS], CSS_HEADER);
  assert.equal(out[OUTPUT_RS], DEFAULT_RS);
});

test("默认品牌：生成物与仓库里已提交的文件逐字节一致", () => {
  for (const { path: rel, content } of render(DEFAULT_BRAND, CTX)) {
    assert.equal(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"), content, rel);
  }
});

test("生成物本身符合 prettier，brand-apply --check 不会因格式化漂移", async () => {
  const prettier = await import("prettier");
  const outputs = [DEFAULT_BRAND, ...listThemes(REPO_ROOT).map((theme) => sample({ theme }))]
    .flatMap((brand) => render(brand, CTX))
    .filter((o) => o.path !== OUTPUT_RS);
  for (const { path: rel, content } of outputs) {
    const filepath = path.join(REPO_ROOT, rel);
    const options = { ...(await prettier.resolveConfig(filepath)), filepath };
    assert.equal(await prettier.format(content, options), content, rel);
  }
});

test("stabledge 主题：非默认品牌也不覆盖任何 CSS 变量", () => {
  const out = byPath(render(sample({ theme: "stabledge" }), CTX));
  assert.equal(out[OUTPUT_CSS], CSS_HEADER);
  const data = brandData(out[OUTPUT_JS]);
  assert.equal(data.scheme, "system");
  assert.equal(data.logo, null);
  assert.equal(data.hero, "orb");
  assert.equal(data.titleGradient, true);
  assert.equal(data.displayName, "Northwind 助手");
  assert.equal(data.poweredBy, true);
  assert.equal(data.poweredByName, "StablEdge");
});

test("light 主题：固定浅色，示例青绿主色和青绿品牌球", () => {
  const out = byPath(render(sample({ theme: "light" }), CTX));
  assert.equal(out[OUTPUT_CSS], LIGHT_CSS);
  assert.equal(brandData(out[OUTPUT_JS]).scheme, "light");
});

test("dark 主题：固定深色，深色主色", () => {
  const out = byPath(render(sample({ theme: "dark" }), CTX));
  assert.match(
    out[OUTPUT_CSS],
    /:root \{\n {2}--brand-500: #22b8a5;\n {2}--brand-400: #4fd1bf;\n\}/,
  );
  assert.match(out[OUTPUT_CSS], /body\.dark \{[^}]*--wna-primary: #4fd1bf;/);
  assert.match(out[OUTPUT_CSS], /\.orb \{[^}]*--mid: #14b8a6;/);
  assert.equal(brandData(out[OUTPUT_JS]).scheme, "dark");
});

test("plain 主题：中性灰，不显示品牌球和标志，标题不用渐变", () => {
  const out = byPath(render(sample({ theme: "plain" }), CTX));
  assert.equal(out[OUTPUT_CSS], PLAIN_CSS);
  const data = brandData(out[OUTPUT_JS]);
  assert.equal(data.scheme, "system");
  assert.equal(data.logo, "none");
  assert.equal(data.hero, "none");
  assert.equal(data.titleGradient, false);
});

test("installer.colors / orb 覆盖主题预置，颜色统一小写", () => {
  const brand = sample({
    theme: "light",
    colors: { primary: "#AA0000", primaryHover: "#bb1111", darkPrimary: "#cc2222" },
    orb: { mid: "#123456", voidDark: "#000001" },
  });
  const css = byPath(render(brand, CTX))[OUTPUT_CSS];
  assert.match(css, /--brand-500: #aa0000;/);
  assert.match(css, /body\.dark \{\n {2}--brand-500: #cc2222;\n {2}--brand-400: #bb1111;/);
  assert.match(css, /--mid: #123456;/);
  assert.match(css, /--hot: #effffc;/);
  assert.match(css, /--orb-void: #000001;/);
});

test("installer.copy 映射到欢迎页、完成页副标题的 locale 键", () => {
  const brand = sample({
    copy: { "zh-CN": { welcomeTagline: "装好就能用" }, "en-US": { doneTagline: "Enjoy" } },
  });
  const data = brandData(byPath(render(brand, CTX))[OUTPUT_JS]);
  assert.deepEqual(data.copy, {
    "zh-CN": { "welcome.taglinePre": "装好就能用", "welcome.taglineEm": "" },
    "en-US": { "done.taglinePre": "Enjoy", "done.taglineEm": "", "done.taglinePost": "" },
  });
});

test("标志 SVG 嵌进 #logo symbol，主视觉图片转 data URL", () => {
  const logo = writeTmp(
    "logo.svg",
    `<?xml version="1.0"?>\n<svg viewBox="0 0 8 8">\n  ${LOGO_INNER}\n</svg>\n`,
  );
  const png = Buffer.concat([Buffer.from(PNG_SIGNATURE), Buffer.alloc(16)]);
  const hero = writeTmp("hero.png", png);
  const data = brandData(byPath(render(sample({ theme: "plain", logo, hero }), CTX))[OUTPUT_JS]);
  assert.equal(data.logo, LOGO_INNER);
  assert.equal(data.hero, `data:image/png;base64,${png.toString("base64")}`);
  const none = brandData(byPath(render(sample({ logo: "none" }), CTX))[OUTPUT_JS]);
  assert.equal(none.logo, "none");
});

test("Rust 生成物：显示名里的引号和反斜杠按 Rust 字面量转义", () => {
  const rs = byPath(render(sample({}, { displayName: 'A "B" \\ C' }), CTX))[OUTPUT_RS];
  assert.match(rs, /pub const DISPLAY_NAME: &str = "A \\"B\\" \\\\ C";/);
});

test("校验报错带字段路径", () => {
  const big = Buffer.concat([Buffer.from(PNG_SIGNATURE), Buffer.alloc(MAX_IMAGE_BYTES)]);
  const cases = [
    [sample({ theme: "neon" }), /^brand\.installer\.theme: /],
    [sample({ colors: { primary: "#abc", primaryHover: "#ffffff" } }), /colors\.primary: 颜色/],
    [sample({ colors: { primary: "#aaaaaa" } }), /colors\.primaryHover: 必填/],
    [
      sample({ colors: { primary: "#aaaaaa", primaryHover: "#bbbbbb", accent: "#cccccc" } }),
      /colors\.accent/,
    ],
    [sample({ orb: { mid: "teal" } }), /brand\.installer\.orb\.mid: 颜色/],
    [
      sample({ logo: writeTmp("wide.svg", '<svg viewBox="0 0 16 16"><path d="M0 0h1"/></svg>') }),
      /logo: viewBox/,
    ],
    [
      sample({ logo: writeTmp("evil.svg", '<svg viewBox="0 0 8 8"><script>x()</script></svg>') }),
      /logo: SVG 里不能有脚本/,
    ],
    [
      sample({ logo: writeTmp("ev.svg", '<svg viewBox="0 0 8 8" onload="x()"><path/></svg>') }),
      /logo: SVG 里不能有脚本/,
    ],
    [sample({ logo: writeTmp("logo.png", Buffer.from(PNG_SIGNATURE)) }), /logo: 标志必须是 SVG/],
    [sample({ logo: "missing.svg" }), /logo: 读不到文件/],
    [sample({ hero: writeTmp("big.png", big) }), /hero: 文件 \d+ 字节，超过上限/],
    [sample({ hero: writeTmp("hero.jpg", "x") }), /hero: 主视觉只支持/],
    [sample({ hero: writeTmp("fake.png", "not a png") }), /hero: 文件内容不是 PNG/],
    [sample({ copy: { "ja-JP": { welcomeTagline: "x" } } }), /copy\.ja-JP/],
    [sample({ copy: { "zh-CN": { title: "x" } } }), /copy\.zh-CN\.title/],
    [sample({ copy: { "zh-CN": { welcomeTagline: "" } } }), /copy\.zh-CN\.welcomeTagline/],
    [sample({}, { displayName: " " }), /^brand\.displayName: /],
    [
      sample({}, { legalLinks: { ...DEFAULT_BRAND.legalLinks, terms: "http://x" } }),
      /legalLinks\.terms/,
    ],
    [sample({}, { poweredBy: "yes" }), /^brand\.poweredBy: /],
  ];
  for (const [brand, pattern] of cases) expectError(brand, pattern);
});

test("外壳构建环境：默认品牌不设 TAURI_CONFIG，非默认品牌只叠加 productName", () => {
  assert.deepEqual(shellBrandEnv(DEFAULT_BRAND), {});
  const env = shellBrandEnv(sample());
  assert.deepEqual(Object.keys(env), [ENV_TAURI_CONFIG]);
  assert.deepEqual(JSON.parse(env[ENV_TAURI_CONFIG]), { productName: "Northwind 助手 Setup" });
});
