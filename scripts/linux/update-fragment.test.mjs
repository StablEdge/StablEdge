import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { PRODUCTS, LINUX_PRODUCT } from "./linux-product-table.mjs";
import { PKG_KIND } from "./package-constants.mjs";
import { PLATFORM_KEYS, buildFragment } from "./update-fragment.mjs";

const ME = PRODUCTS[LINUX_PRODUCT.ME];
const [ME_GITHUB, ME_CN] = ME.updaterManifests;
const VERSION = "0.1.0";
const DEB = "stabledge-me_0.1.0-1_amd64.deb";
const RPM = "stabledge-me-0.1.0-1.x86_64.rpm";
const packages = {
  [PKG_KIND.DEB]: { name: DEB, signature: "c2lnLWRlYg==" },
  [PKG_KIND.RPM]: { name: RPM, signature: "c2lnLXJwbQ==" },
};
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// 和 Me 客户端 STATIC_MANIFEST_TARGET 的比对在 update-fragment-me-client.test.mjs，进 check:me:full：
// 那个常量只在 Me 的代码里，官方线上没有（规划 12-17 定）。

// Linux 的检查在宿主（update_staging/check_linux.rs），界面算的键不经过它。宿主不给更新插件设 target 时，
// 插件在静态清单里找的是 linux-x86_64-deb、linux-x86_64（tauri-plugin-updater get_urls），和片段的键对不上，
// 装好的 Me 每次检查都报找不到平台。这里核两件：包身份的通道常量就是片段的键；查询时把它设成 target。
test("宿主查更新时按包身份的通道设 target，通道常量和片段的键逐字一样", () => {
  const identity = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/package_identity.rs"),
    "utf8",
  );
  const rustConst = (name) => {
    const found = identity.match(new RegExp(`pub\\(crate\\) const ${name}: &str = "([^"]+)";`));
    assert.ok(found, `package_identity.rs 里找不到 ${name}`);
    return found[1];
  };
  assert.equal(PLATFORM_KEYS[PKG_KIND.DEB], rustConst("TARGET_DEB"));
  assert.equal(PLATFORM_KEYS[PKG_KIND.RPM], rustConst("TARGET_RPM"));
  const check = fs.readFileSync(
    path.join(REPO_ROOT, "src-tauri/src/update_staging/check_linux.rs"),
    "utf8",
  );
  const builder = check.match(/\.updater_builder\(\)([\s\S]*?)\.build\(\)/);
  assert.ok(builder, "check_linux.rs 里找不到 updater_builder() … build()");
  assert.match(builder[1], /\.target\(kind\.target\(\)\)/);
});

test("片段只带 Linux 两个键，地址是带版本的完整下载地址，版本不带修订号", () => {
  const { fragment, problems } = buildFragment({
    version: VERSION,
    download: ME_GITHUB.download,
    packages,
  });
  assert.deepEqual(problems, []);
  assert.equal(fragment.version, VERSION);
  assert.deepEqual(Object.keys(fragment.platforms).sort(), ["linux-deb", "linux-rpm"]);
  assert.equal(
    fragment.platforms[PLATFORM_KEYS[PKG_KIND.DEB]].url,
    `${ME.homepage}/releases/download/v${VERSION}/${DEB}`,
  );
  assert.equal(fragment.platforms[PLATFORM_KEYS[PKG_KIND.RPM]].signature, "c2lnLXJwbQ==");
});

// 用户 12-17 定：Me 加国内备用地址 stabledge.cn，排在 GitHub 前面；那份清单里的包从 stabledge.cn 下载。
test("Me 两份清单：国内备用在前、GitHub 在后，各自的包指向自己那边的下载地址", () => {
  assert.equal(ME.updaterManifests.length, 2);
  assert.equal(ME_CN.endpoint, "https://stabledge.cn/me/latest.json");
  assert.equal(ME_GITHUB.endpoint, `${ME.homepage}/releases/latest/download/latest.json`);
  const cn = buildFragment({ version: VERSION, download: ME_CN.download, packages }).fragment;
  assert.equal(
    cn.platforms[PLATFORM_KEYS[PKG_KIND.RPM]].url,
    `https://stabledge.cn/me/releases/${VERSION}/${RPM}`,
  );
  assert.equal(cn.platforms[PLATFORM_KEYS[PKG_KIND.DEB]].signature, "c2lnLWRlYg==");
});

test("缺包、缺签名、文件名带空格都不出片段", () => {
  const download = ME_GITHUB.download;
  const noRpm = buildFragment({
    version: VERSION,
    download,
    packages: { [PKG_KIND.DEB]: packages.deb },
  });
  assert.equal(noRpm.fragment, null);
  assert.match(noRpm.problems.join(), /缺 rpm 包/);
  const unsigned = { ...packages, [PKG_KIND.DEB]: { name: DEB, signature: "" } };
  assert.match(
    buildFragment({ version: VERSION, download, packages: unsigned }).problems.join(),
    /没有更新签名/,
  );
  const spaced = { ...packages, [PKG_KIND.RPM]: { name: "StablEdge Me.rpm", signature: "eA==" } };
  assert.match(
    buildFragment({ version: VERSION, download, packages: spaced }).problems.join(),
    /不能直接放进地址/,
  );
});

test("官方版不出片段（Linux 更新走 DAB 登记），Me 出", () => {
  assert.equal(PRODUCTS[LINUX_PRODUCT.OFFICIAL].updaterManifests, null);
  assert.ok(ME_GITHUB.download.startsWith(`${ME.homepage}/releases/download/`));
});
