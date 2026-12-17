// check:brand 与品牌生成器的单测：node --test scripts/check-brand.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

import { applyBrand } from "./brand-apply.mjs";
import {
  APP_ICON_FILE,
  BUNDLE_ICON_FILES,
  DEFAULT_BRAND_DIR,
  ENV_BRAND,
  ENV_UPDATER_ENDPOINT,
  IDENTITY_LOCK_MESSAGE,
  LOCKED_IDENTITY,
  MAX_IMAGE_BYTES,
  NSIS_BMP_SIZE,
} from "./brand/constants.mjs";
import {
  BrandError,
  REPO_ROOT,
  loadBrand,
  normalizeBrand,
  updaterEndpointProblems,
} from "./brand/load.mjs";
import * as appRenderer from "./brand/renderers/app.mjs";
import * as hostRenderer from "./brand/renderers/host.mjs";
import { applyBrandUpdater, prepareReleaseBrand } from "./brand/release-brand.mjs";
import { buildOverlay } from "./brand/renderers/tauri.mjs";
import { mergePatch, overlayProblems, runChecks } from "./check-brand.mjs";

const tempRoots = [];
after(() => tempRoots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tempBrandDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "brand-test-"));
  tempRoots.push(dir);
  for (const [name, content] of Object.entries(files))
    fs.writeFileSync(path.join(dir, name), content);
  return dir;
}

const BASE = Object.freeze({
  schemaVersion: 1,
  id: "northwind",
  displayName: "Northwind 助手",
  updater: { mode: "disabled" },
});

/** 安装器外壳要求三个链接都是 https 地址（非默认品牌不回落到我方地址）。 */
const LINKS = Object.freeze({
  terms: "https://northwind.example.com/terms",
  privacy: "https://northwind.example.com/privacy",
  download: "https://northwind.example.com/download",
});

function bmp(width, height) {
  const bytes = Buffer.alloc(54);
  bytes.write("BM", 0, "latin1");
  bytes.writeInt32LE(width, 18);
  bytes.writeInt32LE(height, 22);
  return bytes;
}

const ICO = Buffer.from([0, 0, 1, 0, 1, 0]);
const expectBrandError = (fn, pattern) =>
  assert.throws(fn, (error) => error instanceof BrandError && pattern.test(error.message));

describe("load", () => {
  test("默认品牌：身份层锁定值、poweredBy=false、isDefault", () => {
    const brand = loadBrand({ brandDir: DEFAULT_BRAND_DIR });
    assert.equal(brand.isDefault, true);
    assert.equal(brand.poweredBy, false);
    assert.equal(brand.displayName, "StablEdge");
    assert.deepEqual(brand.identity, { ...LOCKED_IDENTITY });
    assert.equal(brand.updater.mode, "env");
  });

  test("STABLEDGE_BRAND 不设时用 brand/default", () => {
    assert.equal(loadBrand({ env: {} }).brandDir, path.resolve(REPO_ROOT, DEFAULT_BRAND_DIR));
  });

  for (const key of Object.keys(LOCKED_IDENTITY)) {
    test(`identity.${key} 改值必须报错`, () => {
      const raw = { ...BASE, identity: { ...LOCKED_IDENTITY, [key]: "other-value" } };
      expectBrandError(
        () => normalizeBrand(raw, tempBrandDir()),
        new RegExp(IDENTITY_LOCK_MESSAGE),
      );
    });
  }

  test("identity 缺省时按锁定值补上", () => {
    assert.deepEqual(normalizeBrand({ ...BASE }, tempBrandDir()).identity, { ...LOCKED_IDENTITY });
  });

  test("非默认品牌：poweredBy 缺省为 true，installer 补缺省值", () => {
    const brand = normalizeBrand({ ...BASE }, tempBrandDir());
    assert.equal(brand.poweredBy, true);
    assert.equal(brand.installer.theme, "stabledge");
    assert.deepEqual(brand.installer.nsis, {
      headerImage: null,
      sidebarImage: null,
      installerIcon: null,
    });
  });

  test("非默认品牌必须显式写 updater.mode", () => {
    const raw = { ...BASE };
    delete raw.updater;
    expectBrandError(() => normalizeBrand(raw, tempBrandDir()), /updater\.mode/);
  });

  test("updater.mode 只能是 env / disabled", () => {
    const raw = { ...BASE, updater: { mode: "custom" } };
    expectBrandError(() => normalizeBrand(raw, tempBrandDir()), /updater\.mode/);
  });

  test("引用的文件必须存在、未知字段报错", () => {
    expectBrandError(
      () => normalizeBrand({ ...BASE, aboutLogo: "nope.png" }, tempBrandDir()),
      /aboutLogo/,
    );
    expectBrandError(() => normalizeBrand({ ...BASE, colour: "x" }, tempBrandDir()), /colour/);
  });
});

describe("updater 地址", () => {
  const nonDefault = (mode) => normalizeBrand({ ...BASE, updater: { mode } }, tempBrandDir());

  test("env 模式下落在我方域名（含子域名）就报错", () => {
    for (const endpoint of ["https://stabledge.com/u", "https://dl.stabledge.com/latest.json"]) {
      const env = { [ENV_UPDATER_ENDPOINT]: endpoint };
      assert.equal(updaterEndpointProblems(nonDefault("env"), env).length, 1, endpoint);
    }
  });

  test("部署方自己的域名、disabled 模式、默认品牌都放行", () => {
    const ours = { [ENV_UPDATER_ENDPOINT]: "https://stabledge.com/u" };
    const theirs = { [ENV_UPDATER_ENDPOINT]: "https://updates.northwind.example.com/x" };
    assert.deepEqual(updaterEndpointProblems(nonDefault("env"), theirs), []);
    assert.deepEqual(updaterEndpointProblems(nonDefault("disabled"), ours), []);
    const fake = { [ENV_UPDATER_ENDPOINT]: "https://notstabledge.com/x" };
    assert.deepEqual(updaterEndpointProblems(nonDefault("env"), fake), []);
    const brand = loadBrand({ brandDir: DEFAULT_BRAND_DIR });
    assert.deepEqual(updaterEndpointProblems(brand, ours), []);
  });

  test("applyBrand 把我方域名问题按 BrandError 抛出", () => {
    const dir = tempBrandDir({
      "brand.json": JSON.stringify({ ...BASE, updater: { mode: "env" } }),
    });
    const env = { [ENV_UPDATER_ENDPOINT]: "https://stabledge.com/u" };
    expectBrandError(() => applyBrand({ check: true, env, brandDir: dir }), /我方域名/);
  });
});

describe("tauri 叠加", () => {
  test("默认品牌叠加为空对象", () => {
    assert.deepEqual(buildOverlay(loadBrand({ brandDir: DEFAULT_BRAND_DIR }), REPO_ROOT), {});
  });

  test("显示层字段与 updater=disabled 写进允许的键", () => {
    const raw = { ...BASE, publisher: "Northwind", copyright: "© 2026 Northwind" };
    const overlay = buildOverlay(normalizeBrand(raw, tempBrandDir()), REPO_ROOT);
    assert.deepEqual(overlay, {
      bundle: {
        publisher: "Northwind",
        copyright: "© 2026 Northwind",
        createUpdaterArtifacts: false,
      },
    });
    assert.deepEqual(overlayProblems(overlay), []);
  });

  test("NSIS 图片校验 BMP 头与尺寸、ICO 头", () => {
    const { width, height } = NSIS_BMP_SIZE.headerImage;
    const side = NSIS_BMP_SIZE.sidebarImage;
    const dir = tempBrandDir({
      "header.bmp": bmp(width, height),
      "side.bmp": bmp(side.width, -side.height),
      "icon.ico": ICO,
      "wrong.bmp": bmp(width + 1, height),
      "fake.ico": Buffer.from("not an icon"),
    });
    const nsis = { headerImage: "header.bmp", sidebarImage: "side.bmp", installerIcon: "icon.ico" };
    const ok = normalizeBrand({ ...BASE, installer: { nsis } }, dir);
    const overlay = buildOverlay(ok, REPO_ROOT);
    assert.match(overlay.bundle.windows.nsis.headerImage, /header\.bmp$/);
    assert.deepEqual(overlayProblems(overlay), []);
    const wrongSize = normalizeBrand(
      { ...BASE, installer: { nsis: { headerImage: "wrong.bmp" } } },
      dir,
    );
    assert.throws(() => buildOverlay(wrongSize, REPO_ROOT), /150×57/);
    const notBmp = normalizeBrand(
      { ...BASE, installer: { nsis: { sidebarImage: "icon.ico" } } },
      dir,
    );
    assert.throws(() => buildOverlay(notBmp, REPO_ROOT), /BMP/);
    const notIco = normalizeBrand(
      { ...BASE, installer: { nsis: { installerIcon: "fake.ico" } } },
      dir,
    );
    assert.throws(() => buildOverlay(notIco, REPO_ROOT), /\.ico/);
  });

  test("禁用键与清单外的键都报出来", () => {
    const overlay = {
      identifier: "x",
      app: { windows: [] },
      bundle: { windows: { nsis: { installerHooks: "a", languages: [] } }, resources: {} },
      plugins: { updater: {} },
    };
    const problems = overlayProblems(overlay).join("\n");
    for (const key of ["identifier", "app", "installerHooks", "languages", "plugins"]) {
      assert.match(problems, new RegExp(`禁用键 \\S*${key}`));
    }
    assert.match(problems, /bundle\.resources 不在允许清单里/);
  });

  test("mergePatch 按 RFC 7396：对象逐键合并、数组整个替换、null 删除", () => {
    const merged = mergePatch({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, d: null });
    assert.deepEqual(merged, { a: { b: 1, c: [3] } });
  });
});

describe("生成物", () => {
  test("app：aboutLogo 嵌 data URL、许可协议去 BOM 嵌入", () => {
    const dir = tempBrandDir({ "logo.svg": "<svg/>", "LICENSE.txt": "\uFEFF许可" });
    const raw = { ...BASE, aboutLogo: "logo.svg", license: { file: "LICENSE.txt" } };
    const values = appRenderer.appBrandValues(normalizeBrand(raw, dir));
    assert.equal(
      values.aboutLogo,
      `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    );
    assert.equal(values.licenseText, "许可");
    assert.equal(values.poweredByName, "StablEdge");
    assert.equal(values.isDefault, false);
    assert.equal(values.appIcon, null);
  });

  test("app：icons.dir 设了就嵌 128x128.png 的 data URL，超过 256KB 报错", () => {
    const dir = tempBrandDir();
    const icons = path.join(dir, "icons");
    fs.mkdirSync(icons);
    for (const name of BUNDLE_ICON_FILES) fs.writeFileSync(path.join(icons, name), "x");
    const brand = normalizeBrand({ ...BASE, icons: { dir: "icons" } }, dir);
    assert.equal(
      appRenderer.appBrandValues(brand).appIcon,
      `data:image/png;base64,${Buffer.from("x").toString("base64")}`,
    );
    fs.writeFileSync(path.join(icons, APP_ICON_FILE), Buffer.alloc(MAX_IMAGE_BYTES + 1));
    assert.throws(() => appRenderer.appBrandValues(brand), /128x128\.png.*超过上限/);
  });

  test("app：默认品牌 brand.ts 是纯静态模块，appIcon 为 null", () => {
    const [file] = appRenderer.render(loadBrand({ brandDir: DEFAULT_BRAND_DIR }));
    assert.doesNotMatch(file.content, /^import /m);
    assert.match(file.content, /appIcon: null,/);
    assert.match(file.content, /\n} as const;\n$/);
  });

  test("host：DISPLAY_NAME 按 Rust 字面量转义，IS_DEFAULT 取 isDefault", () => {
    assert.equal(hostRenderer.rustString('a"b\\c\n\u0001'), '"a\\"b\\\\c\\n\\u{1}"');
    const [file] = hostRenderer.render(normalizeBrand({ ...BASE }, tempBrandDir()));
    assert.match(file.content, /pub const DISPLAY_NAME: &str = "Northwind 助手";/);
    assert.match(file.content, /pub const IS_DEFAULT: bool = false;/);
  });

  test("默认品牌生成物与已提交的一致，check:brand 全部通过", () => {
    assert.deepEqual(applyBrand({ check: true, brandDir: DEFAULT_BRAND_DIR }).drifted, []);
    assert.deepEqual(runChecks({ env: {} }), []);
  });

  test("release：默认品牌不加 --config、不动更新器", () => {
    const releaseBrand = prepareReleaseBrand({ env: {} });
    assert.deepEqual(releaseBrand.configArgs, []);
    assert.equal(releaseBrand.updaterDisabled, false);
    const updater = { enabled: true, required: false };
    assert.equal(applyBrandUpdater(updater, releaseBrand), updater);
  });

  test("release：updater.mode=disabled 强制关更新器，与 REQUIRED=1 同设报错", () => {
    const disabled = { updaterDisabled: true };
    assert.deepEqual(applyBrandUpdater({ enabled: true, required: false }, disabled), {
      enabled: false,
      required: false,
    });
    expectBrandError(
      () => applyBrandUpdater({ enabled: true, required: true }, disabled),
      /REQUIRED/,
    );
  });

  test("STABLEDGE_BRAND 指向非默认品牌时一并校验（我方 updater 域名报错）", () => {
    const dir = tempBrandDir({
      "brand.json": JSON.stringify({ ...BASE, legalLinks: LINKS, updater: { mode: "env" } }),
    });
    const env = { [ENV_BRAND]: dir, [ENV_UPDATER_ENDPOINT]: "https://stabledge.com/latest.json" };
    assert.match(runChecks({ env }).join("\n"), /我方域名/);
  });
});
