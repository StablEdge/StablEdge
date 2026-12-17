import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { CHECK_OPTION, PKG_KIND, PKG_NAME } from "./package-constants.mjs";
import { PKG_FLAVOR, TERMINAL_PKG_NAME } from "./package-flavor.mjs";
import {
  REPACK_OPTION,
  REPACK_SCRIPT,
  TERMINAL_BUNDLE_DIR,
  TERMINAL_PACKAGES_ENV,
  TerminalPackagesError,
  listingDifferences,
  repackArgs,
  resolveTerminalPackages,
  scriptDifferences,
  terminalArtifactPaths,
  terminalCheckArgs,
} from "./terminal-packages.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const BUNDLE = path.resolve("/t/release/bundle");
const MAIN = { deb: "/b/deb/main.deb", rpm: "/b/rpm/main.rpm" };
const PROGRAMS = { host: "/t/no-gui/release/stabledge-host", tui: "/t/release/stabledge-tui" };
const TERMINAL = terminalArtifactPaths(BUNDLE, "0.4.6", "2");
const BOTH = [PKG_KIND.DEB, PKG_KIND.RPM];
const describe = (entry) => entry.what;

test("开关：不设、空、none 都是不出；deb、rpm、两种都认，顺序固定；别的值报错不猜", () => {
  const resolve = (value) => resolveTerminalPackages({ [TERMINAL_PACKAGES_ENV]: value });
  assert.deepEqual(resolveTerminalPackages({}), []);
  assert.deepEqual(resolve(""), []);
  assert.deepEqual(resolve("none"), []);
  assert.deepEqual(resolve("deb"), [PKG_KIND.DEB]);
  assert.deepEqual(resolve("rpm"), [PKG_KIND.RPM]);
  assert.deepEqual(resolve("deb,rpm"), BOTH);
  assert.deepEqual(resolve("rpm,deb"), BOTH);
  for (const bad of ["all", "1", "deb,deb", "deb, rpm", "deb,none", "DEB", ","]) {
    assert.throws(() => resolve(bad), TerminalPackagesError, bad);
  }
  assert.throws(() => resolve("all"), /"all" 不认识；只认 none、deb、rpm、deb,rpm/);
});

test("位置和名字：放在 bundle/terminal/ 下，名字的写法和图形包一样、只是包名不同", () => {
  const dir = path.join(BUNDLE, TERMINAL_BUNDLE_DIR);
  assert.deepEqual(TERMINAL, {
    dir,
    deb: path.join(dir, `${TERMINAL_PKG_NAME}_0.4.6-2_amd64.deb`),
    rpm: path.join(dir, `${TERMINAL_PKG_NAME}-0.4.6-2.x86_64.rpm`),
  });
});

test("改包、包检查的参数：只带这一次要出的那几种，另编的两个程序总要给；改包脚本真在仓库里", () => {
  assert.deepEqual(repackArgs(BOTH, MAIN, TERMINAL, PROGRAMS), [
    REPACK_SCRIPT,
    `--${REPACK_OPTION.OUT_DIR}`,
    TERMINAL.dir,
    `--${REPACK_OPTION.HOST}`,
    PROGRAMS.host,
    `--${REPACK_OPTION.TUI}`,
    PROGRAMS.tui,
    `--${REPACK_OPTION.DEB}`,
    MAIN.deb,
    `--${REPACK_OPTION.RPM}`,
    MAIN.rpm,
  ]);
  assert.deepEqual(repackArgs([PKG_KIND.RPM], MAIN, TERMINAL, PROGRAMS).slice(7), [
    "--rpm",
    MAIN.rpm,
  ]);
  assert.deepEqual(terminalCheckArgs(BOTH, TERMINAL), [
    `--${CHECK_OPTION.FLAVOR}`,
    PKG_FLAVOR.TERMINAL,
    `--${CHECK_OPTION.DEB}`,
    TERMINAL.deb,
    `--${CHECK_OPTION.RPM}`,
    TERMINAL.rpm,
  ]);
  assert.deepEqual(terminalCheckArgs([PKG_KIND.DEB], TERMINAL).slice(2), ["--deb", TERMINAL.deb]);
  assert.ok(existsSync(new URL(REPACK_SCRIPT, REPO_ROOT_URL)));
});

test("逐项对：少了、多了、哪一项不一样、同一个路径出现两次，都说得出；太多时只列前几条", () => {
  const entry = (entryPath, what = "a") => ({ path: entryPath, what });
  const expected = [entry("/a"), entry("/b"), entry("/c")];
  assert.deepEqual(listingDifferences(expected, expected, describe), []);
  assert.deepEqual(
    listingDifferences(expected, [entry("/a"), entry("/b", "x"), entry("/d")], describe),
    ["/b：应为 a，实际 x", "少了 /c", "多了 /d"],
  );
  assert.deepEqual(listingDifferences(expected, [...expected, entry("/a")], describe), [
    "同一个路径出现了不止一次",
  ]);
  const many = listingDifferences(expected, [], describe, 2);
  assert.deepEqual(many, ["少了 /a", "少了 /b", "……共 3 处"]);
});

test("脚本对一遍：正文结尾的空白不比；正文不同、少了、多了都报", () => {
  const scripts = { POSTUN: { body: "rm -rf /x\n" } };
  assert.deepEqual(scriptDifferences(scripts, { POSTUN: { body: "rm -rf /x" } }), []);
  assert.deepEqual(scriptDifferences(scripts, { POSTUN: { body: "rm -rf /y\n" } }), [
    "脚本 POSTUN 的正文和主包的不一样",
  ]);
  assert.deepEqual(scriptDifferences(scripts, {}), ["脚本 POSTUN 的正文和主包的不一样"]);
  assert.deepEqual(scriptDifferences({}, { POSTIN: { body: "true" } }), ["多了脚本 POSTIN"]);
});

test("同口径：真装检查脚本认纯终端包用的包名、包型名，和包检查是同一套；它那一串不问桌面的东西", () => {
  const verify = readFileSync(new URL("scripts/linux/verify-install.sh", REPO_ROOT_URL), "utf8");
  const declares = (name, value) => verify.includes(`readonly ${name}="${value}"`);
  assert.ok(declares("MAIN_PACKAGE_NAME", PKG_NAME));
  assert.ok(declares("TERMINAL_PACKAGE_NAME", TERMINAL_PKG_NAME));
  assert.ok(declares("TERMINAL_FLAVOR", PKG_FLAVOR.TERMINAL));
  const start = verify.indexOf('readonly TERMINAL_INNER="');
  const inner = verify.slice(start, verify.indexOf('readonly INNER="'));
  assert.ok(start > 0 && inner.length > 0);
  assert.ok(
    inner.includes(`--${CHECK_OPTION.INSTALLED} --${CHECK_OPTION.FLAVOR} \${TERMINAL_FLAVOR}`),
  );
  // 装后检查之后不补装任何东西；它自己推荐的包只问源里有没有（问的那个函数先定义），排在卸载前面，
  // 推荐了谁是问装好的包自己的；最后照样卸载。客户端只用 setsid 拉起宿主（12-02），没有「套一句空命令」那段。
  const order = [
    "${INSTALL}",
    "--installed",
    "${REPO_HAS}",
    "${TERMINAL_RECOMMENDS_CHECK}",
    "${REMOVE_PREFIX_CHECK}",
  ];
  const at = order.map((part) => inner.indexOf(part));
  assert.ok(
    at.every((position, index) => position >= 0 && (index === 0 || position > at[index - 1])),
    JSON.stringify(at),
  );
  for (const absent of [
    "SCHEME_CHECK",
    "SEPLUGIN_CHECK",
    "FONTS_CHECK",
    "MIME_DB_CHECK",
    "TERMINAL_HEADLESS_CHECK",
    "dbus-run-session",
  ]) {
    assert.ok(!inner.includes(absent), absent);
  }
});
