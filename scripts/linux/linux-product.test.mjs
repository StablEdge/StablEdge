import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LINUX_PRODUCT,
  LINUX_PRODUCT,
  LINUX_PRODUCT_ENV,
  layoutOf,
  linuxProduct,
  productFiles,
  resolveLinuxProduct,
} from "./linux-product.mjs";
import { GENERATED_DOC_DIR } from "./linux-product-table.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TAURI_DIR = "src-tauri";
const PATHS_SCRIPT = "scripts/linux/linux-product-paths.mjs";
const OFFICIAL = linuxProduct(LINUX_PRODUCT.OFFICIAL);
const ME = linuxProduct(LINUX_PRODUCT.ME);
const ALL = [OFFICIAL, ME];
const PKG_KINDS = ["deb", "rpm"];
/** 官方版两份 Linux 配置：打包工具按平台自动叠的 tauri.linux.conf.json，加出包时传的那几份。 */
const PLATFORM_CONFIG = "src-tauri/tauri.linux.conf.json";

const readRepo = (relative) => fs.readFileSync(path.join(REPO_ROOT, relative), "utf8");
const readJson = (relative) => JSON.parse(readRepo(relative));
const fromTauriDir = (relative) => path.posix.relative(TAURI_DIR, relative);

/** RFC 7396 合并（打包工具叠配置的规则）：null 删键，对象逐层合，别的整个换掉。 */
function mergePatch(target, patch) {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const base =
    target !== null && typeof target === "object" && !Array.isArray(target) ? target : {};
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = mergePatch(out[key], value);
  }
  return out;
}

/** 这个形态叠完以后的配置；仓库里还没有的那几份（Me 的 tauri.me.conf.json 等合入 Me 才有）跳过。 */
function mergedConfig(product) {
  return [PLATFORM_CONFIG, ...product.tauriConfigs]
    .filter((relative) => fs.existsSync(path.join(REPO_ROOT, relative)))
    .reduce((merged, relative) => mergePatch(merged, readJson(relative)), {});
}

function probePaths(product) {
  const result = spawnSync(process.execPath, [PATHS_SCRIPT], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, [LINUX_PRODUCT_ENV]: product.product },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("不设形态是官方版；不认识的值报错，不猜", () => {
  assert.equal(DEFAULT_LINUX_PRODUCT, LINUX_PRODUCT.OFFICIAL);
  assert.equal(resolveLinuxProduct({}), OFFICIAL);
  assert.equal(resolveLinuxProduct({ [LINUX_PRODUCT_ENV]: "" }), OFFICIAL);
  assert.equal(resolveLinuxProduct({ [LINUX_PRODUCT_ENV]: LINUX_PRODUCT.ME }), ME);
  assert.throws(
    () => resolveLinuxProduct({ [LINUX_PRODUCT_ENV]: "team" }),
    /不认识的 Linux 产品形态/,
  );
});

test("官方版的布局和改形态以前逐字相同", () => {
  const layout = layoutOf(OFFICIAL);
  assert.equal(layout.installPrefix, "/usr/lib/stabledge");
  assert.equal(layout.mainProgramName, "stabledge-desktop");
  assert.equal(layout.sandboxProgram, "/usr/bin/stabledge-sandbox");
  assert.equal(layout.apparmorPackaged, "/usr/share/stabledge/apparmor/stabledge-sandbox");
  assert.equal(layout.updateHelperProgram, "/usr/libexec/stabledge/stabledge-update-helper");
  assert.equal(layout.updatePolicyName, "com.stabledge.update.policy");
  assert.equal(layout.desktopEntryFile, "/usr/share/applications/stabledge.desktop");
  assert.equal(layout.stateDir, "/var/lib/stabledge");
  assert.equal(layout.updateCacheDir, "/var/cache/stabledge");
  // 纯终端包这次不改名（终端命令改名对齐表 v2 Q3）。
  assert.equal(layout.terminalPkgName, "stabledge-tui");
  assert.equal(layout.tuiClientName, "stabledge-tui");
  assert.equal(layout.hostName, "stabledge-host");
  assert.equal(OFFICIAL.terminalCommand, "stabledge");
});

test("Me 的纯终端包：包 stabledge-me-tui，命令 /usr/bin/seme，和自己的图形包互斥（Q-L1、Q-L2）", () => {
  const layout = layoutOf(ME);
  assert.equal(ME.terminal, true);
  assert.equal(layout.terminalPkgName, "stabledge-me-tui");
  assert.equal(layout.tuiClientName, "stabledge-me-tui");
  assert.equal(layout.hostName, "stabledge-me-host");
  assert.equal(ME.terminalCommand, "seme");
  assert.notEqual(ME.terminalSummary, OFFICIAL.terminalSummary);
  const { terminal, desktopForbidden } = probePaths(ME);
  assert.equal(terminal.name, "stabledge-me-tui");
  assert.equal(terminal.summary, ME.terminalSummary);
  assert.deepEqual(terminal.conflicts, [ME.pkgName]);
  assert.deepEqual(terminal.binLinks, { "/usr/bin/seme": "stabledge-me-tui" });
  assert.deepEqual(
    [...terminal.binPrograms].sort(),
    [
      "/usr/bin/stabledge-me-host",
      "/usr/bin/stabledge-me-tui",
      `/usr/bin/${layout.sidecarName}`,
      `/usr/bin/${layout.connectorName}`,
      layout.sandboxProgram,
    ].sort(),
  );
  // 图形包不许带纯终端包的东西，也不许带它的命令 seme（Me 的图形包不带命令行小程序）。
  for (const forbidden of [
    "/usr/bin/stabledge-me-tui",
    "/usr/bin/stabledge-me-host",
    "/usr/bin/seme",
  ]) {
    assert.ok(desktopForbidden.includes(forbidden), forbidden);
  }
  // 许可、声明跟着程序走：纯终端包也必须带，内容和源文件逐字节相同。
  for (const [name, source] of Object.entries(ME.docFiles)) {
    const target = `${layout.docDir}/${name}`;
    assert.equal(terminal.sharedFiles[target], source, name);
    assert.ok(terminal.requiredFiles.includes(target), name);
  }
});

test("官方版的纯终端包和改形态以前一样：/usr/bin/stabledge → stabledge-tui，图形包里同一路径的命令行小程序照旧放行", () => {
  const { terminal, desktopForbidden } = probePaths(OFFICIAL);
  assert.equal(terminal.name, "stabledge-tui");
  assert.deepEqual(terminal.binLinks, { "/usr/bin/stabledge": "stabledge-tui" });
  assert.deepEqual(terminal.conflicts, [OFFICIAL.pkgName]);
  assert.ok(!desktopForbidden.includes("/usr/bin/stabledge"));
});

test("Me 的布局每一项都和官方版不同，路径也不落在官方版的目录里", () => {
  const official = layoutOf(OFFICIAL);
  const me = layoutOf(ME);
  const officialDirs = [
    official.installPrefix,
    official.apparmorShareDir,
    official.updateHelperDir,
  ];
  for (const [key, value] of Object.entries(me)) {
    assert.notEqual(value, official[key], key);
    for (const dir of officialDirs) assert.ok(!value.startsWith(`${dir}/`), `${key}=${value}`);
  }
  for (const key of ["urlScheme", "polkitPrefix", "pkgName", "displayName"]) {
    assert.notEqual(ME[key], OFFICIAL[key], key);
  }
});

test("包检查期望的文件两两没有交集，各自的放行目录也不收对方的文件", () => {
  const probed = ALL.map(probePaths);
  probed.forEach((paths, index) => assert.equal(paths.product, ALL[index].product));
  for (const [a, b] of [
    [probed[0], probed[1]],
    [probed[1], probed[0]],
  ]) {
    const inA = new Set(a.files);
    assert.deepEqual(
      b.files.filter((file) => inA.has(file)),
      [],
      `${a.product} 和 ${b.product}`,
    );
    for (const file of b.files) {
      const root = a.roots.find((dir) => (dir.endsWith("/") ? file.startsWith(dir) : file === dir));
      assert.equal(root, undefined, `${b.product} 的 ${file} 落在 ${a.product} 的 ${root}`);
    }
  }
});

test("叠完以后两个形态的配置里，装进系统的文件没有交集", () => {
  const files = ALL.map((product) => {
    const linux = mergedConfig(product).bundle.linux;
    return new Set(PKG_KINDS.flatMap((kind) => Object.keys(linux[kind].files ?? {})));
  });
  assert.deepEqual(
    [...files[1]].filter((file) => files[0].has(file)),
    [],
  );
});

test("tauri.me.linux.conf.json 和 Me 的布局、产品表一致", () => {
  const layout = layoutOf(ME);
  const files = productFiles(ME);
  const conf = readJson(ME.tauriConfigs.at(-1));
  assert.equal(conf.productName, ME.pkgName);
  assert.equal(conf.mainBinaryName, layout.mainProgramName);
  assert.deepEqual(
    conf.bundle.externalBin.map((entry) => path.posix.basename(entry)),
    [layout.sidecarName, layout.connectorName],
  );
  assert.equal(conf.bundle.license, ME.license);
  assert.equal(conf.bundle.homepage, ME.homepage);
  assert.equal(conf.bundle.shortDescription, ME.summary);
  assert.deepEqual(conf.bundle.fileAssociations, []);
  const linux = mergedConfig(ME).bundle.linux;
  const docs = Object.keys(ME.docFiles).map((name) => `${layout.docDir}/${name}`);
  for (const kind of PKG_KINDS) {
    assert.equal(linux[kind].desktopTemplate, fromTauriDir(files.DESKTOP_TEMPLATE), kind);
    assert.deepEqual(
      Object.keys(linux[kind].files).sort(),
      [layout.sandboxProgram, ...docs, ...(kind === "deb" ? [layout.apparmorPackaged] : [])].sort(),
      kind,
    );
    assert.equal(linux[kind].files[layout.sandboxProgram], `binaries/${layout.sandboxName}`);
  }
  assert.equal(linux.deb.files[layout.apparmorPackaged], fromTauriDir(files.APPARMOR_PROFILE));
  assert.equal(linux.deb.postInstallScript, fromTauriDir(files.DEB_POSTINST));
  assert.equal(linux.deb.postRemoveScript, fromTauriDir(files.DEB_POSTRM));
  assert.equal(linux.rpm.postRemoveScript, fromTauriDir(files.RPM_POSTUN));
  for (const [name, source] of Object.entries(ME.docFiles)) {
    const target = `${layout.docDir}/${name}`;
    assert.equal(path.posix.join(TAURI_DIR, linux.deb.files[target]), source);
    // 出包前生成的（不入库）不要求仓库里有；缺了 tauri build 和包检查会失败。
    if (!source.startsWith(GENERATED_DOC_DIR)) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, source)), source);
    }
  }
});

test("verify-install.sh 两个形态的字面量和布局一致", () => {
  const script = readRepo("scripts/linux/verify-install.sh");
  for (const product of ALL) {
    const layout = layoutOf(product);
    const start = script.indexOf(`\n  ${product.product})\n`);
    assert.ok(start > 0, product.product);
    const block = script.slice(start, script.indexOf(";;", start));
    for (const [name, value] of [
      ["INSTALL_PREFIX", layout.installPrefix],
      ["MAIN_PACKAGE_NAME", product.pkgName],
      ["TERMINAL_PACKAGE_NAME", layout.terminalPkgName],
      ["URL_SCHEME_MIME", `x-scheme-handler/${product.urlScheme}`],
      ["DESKTOP_ENTRY", layout.desktopEntryName],
      ["SEPLUGIN_REGISTERED", product.seplugin ? "1" : "0"],
    ]) {
      assert.ok(block.includes(`readonly ${name}="${value}"`), `${product.product} ${name}`);
    }
  }
});

test("宿主 linux_package_layout.rs 锁的值和布局一致", () => {
  const source = readRepo("src-tauri/src/linux_package_layout.rs");
  const expected = (product) => {
    const layout = layoutOf(product);
    return {
      PACKAGE_NAME: product.pkgName,
      SANDBOX_LAUNCHER: layout.sandboxProgram,
      APPARMOR_PACKAGED: layout.apparmorPackaged,
      UPDATE_HELPER: layout.updateHelperProgram,
      SIDECAR_FROZEN: product.frozenHelpers["agent-sidecar"],
      SIDECAR_RELEASE: layout.sidecarName,
      PACKAGE_KIND_FILE: layout.packageKindFile,
    };
  };
  for (const [product, fnName] of [
    [OFFICIAL, "official_layout_is_locked"],
    [ME, "me_layout_is_locked"],
  ]) {
    const start = source.indexOf(`fn ${fnName}()`);
    assert.ok(start > 0, fnName);
    const body = source.slice(start, source.indexOf("\n    }\n", start));
    const locked = Object.fromEntries(
      [...body.matchAll(/assert_eq!\(\s*(\w+),\s*"([^"]+)"\s*,?\s*\)/g)].map((match) => [
        match[1],
        match[2],
      ]),
    );
    for (const [name, value] of Object.entries(locked)) {
      assert.equal(value, expected(product)[name], `${fnName} ${name}`);
    }
    assert.ok(Object.keys(locked).length >= 4, fnName);
  }
  assert.ok(source.includes(`"${ME.pkgName}"`) && source.includes(`"${OFFICIAL.pkgName}"`));
});

test("前端 linuxPackageLayout.ts 的包名和 AppArmor 路径规则和布局一致", () => {
  const source = readRepo("src/platform/linuxPackageLayout.ts");
  assert.ok(source.includes(`const ME_FLAVOR = "${ME.viteFlavor}";`));
  assert.ok(source.includes(`const OFFICIAL_PACKAGE = "${OFFICIAL.pkgName}";`));
  assert.ok(source.includes(`const ME_PACKAGE = "${ME.pkgName}";`));
  // 同一条推法：把包名代进 TS 里的模板，结果和布局相同。
  for (const product of ALL) {
    const layout = layoutOf(product);
    const pkg = product.pkgName;
    const name = `${pkg}-sandbox`;
    const etc = path.posix.dirname(layout.apparmorProfile);
    assert.ok(source.includes('const APPARMOR_ETC_DIR = "/etc/apparmor.d";'));
    assert.equal(`${etc}/${name}`, layout.apparmorProfile);
    assert.equal(`${etc}/disable/${name}`, layout.apparmorDisableLink);
    assert.equal(`/usr/share/${pkg}/apparmor/${name}`, layout.apparmorPackaged);
  }
  assert.ok(source.includes("packaged: `/usr/share/${pkg}/apparmor/${name}`"));
  assert.ok(source.includes("disableLink: `${APPARMOR_ETC_DIR}/disable/${name}`"));
});
