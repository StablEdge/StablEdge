import assert from "node:assert/strict";
import test from "node:test";

import { TERMINAL_EXCLUDED_RESOURCE_PREFIXES } from "../tui-dist-lib.mjs";
import {
  ALLOWED_ROOTS,
  APPARMOR_SHARE_DIR,
  BIN_DIR,
  CLI_PROGRAM,
  DEB_GLIBC_DEPEND,
  DEB_PKEXEC_DEPEND,
  DESKTOP_BIN_PROGRAMS,
  DESKTOP_ENTRY_FILE,
  DESKTOP_REQUIRED_EXECUTABLES,
  ENTRY_TYPE,
  HOST_PROGRAM,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  MAX_INSTALLED_BYTES,
  MIN_INSTALLED_BYTES,
  PACKAGE_KIND_FILE,
  PKG_HOMEPAGE,
  PKG_KIND,
  PKG_LICENSE,
  PKG_MAINTAINER,
  PKG_NAME,
  PKG_SUMMARY,
  REQUIRED_DEPENDS,
  REQUIRED_FILES,
  REQUIRED_RECOMMENDS,
  RPM_FILE_CHOOSER_RECOMMENDS,
  RPM_FONT_RECOMMENDS,
  RPM_GLIBC_DEPEND,
  RPM_PKEXEC_DEPEND,
  SEPLUGIN_MIME_FILE,
  SHARED_PACKAGE_FILES,
  TERMINAL_BIN_LINKS,
  TERMINAL_BIN_PROGRAMS,
  TERMINAL_REQUIRED_EXECUTABLES,
  TUI_CLIENT_NAME,
  TUI_PROGRAM,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";
import { checkEntries, checkMetadata, parseDebFields } from "./package-core.mjs";
import {
  DEFAULT_FLAVOR,
  DESKTOP_ONLY_ROOTS,
  DESKTOP_SPEC,
  PKG_FLAVOR,
  TERMINAL_DEPENDS,
  TERMINAL_DROPPED_ROOTS,
  TERMINAL_EXCLUDED_PLUGIN_DIRS,
  TERMINAL_PKG_NAME,
  TERMINAL_PKG_SUMMARY,
  TERMINAL_RECOMMENDS,
  dependNames,
  droppedFromTerminal,
  flavorSpec,
  packageFileName,
} from "./package-flavor.mjs";
import { packagedSources } from "./package-payload.mjs";
import { debUpdaterFacts, rpmUpdaterFacts, updaterFailures } from "./package-updater-rules.mjs";

const VERSION = "0.4.5";
const REVISION = "1";
const FILE_MODE = 0o644;
const EXEC_MODE = 0o755;
const LINK_MODE = 0o777;
const LONG_TEXT = "StablEdge runs agent tasks on your own computer.";
/** 让总大小落在上下限之间的一个大文件。 */
const PAYLOAD = `${INSTALL_PREFIX}/payload.bin`;
const PAYLOAD_BYTES = (MIN_INSTALLED_BYTES + MAX_INSTALLED_BYTES) / 2;
const ICON = "/usr/share/icons/hicolor/32x32/apps/stabledge.png";
const PLUGIN_FILE = `${TERMINAL_EXCLUDED_PLUGIN_DIRS[0]}plugin.json`;
const PACKAGE_BYTES = 350_000_000;
const SEP = "\u001f";
const RPM_FACTS = `0${SEP}779404862`;
const TERMINAL = flavorSpec(PKG_FLAVOR.TERMINAL);
/** 把登记的值按字面放进正则。 */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function file(path, mode = FILE_MODE, size = 1) {
  return { path, type: ENTRY_TYPE.FILE, mode, owner: "0", group: "0", size };
}

function dir(path) {
  return { path, type: ENTRY_TYPE.DIR, mode: EXEC_MODE, owner: "0", group: "0", size: 0 };
}

function link(path, target) {
  const size = Buffer.byteLength(target);
  return {
    path,
    type: ENTRY_TYPE.LINK,
    mode: LINK_MODE,
    owner: "0",
    group: "0",
    size,
    link: target,
  };
}

/** 一份合格的包内容：两种包型都有的部分，加这种包型必须有的程序、文件、软链。 */
function goodEntries(spec) {
  return [
    dir("/usr"),
    dir("/usr/bin"),
    dir("/usr/lib"),
    dir("/usr/share"),
    dir(INSTALL_PREFIX),
    ...spec.requiredExecutables.map((path) => file(path, EXEC_MODE)),
    ...spec.requiredFiles.map((path) => file(path)),
    ...Object.entries(spec.binLinks).map(([path, target]) => link(path, target)),
    file(PAYLOAD, EXEC_MODE, PAYLOAD_BYTES),
  ];
}

function goodMeta(spec, kind) {
  const base = {
    kind,
    name: spec.name,
    arch: kind === PKG_KIND.DEB ? "amd64" : "x86_64",
    depends: [...spec.requiredDepends[kind]],
    recommends: [...spec.requiredRecommends[kind]],
    summary: spec.summary,
    description: LONG_TEXT,
    homepage: PKG_HOMEPAGE,
  };
  return kind === PKG_KIND.DEB
    ? { ...base, version: `${VERSION}-${REVISION}`, maintainer: PKG_MAINTAINER }
    : { ...base, version: VERSION, release: REVISION, license: PKG_LICENSE };
}

function debFacts(extraFields) {
  const text = `Package: x\nVersion: ${VERSION}-${REVISION}\nInstalled-Size: 769650\n${extraFields}`;
  return debUpdaterFacts(parseDebFields(text));
}

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

/** 不合格项正好这几条（顺序不管），每条各对上一个模式。 */
function assertFailures(failures, patterns) {
  assert.equal(failures.length, patterns.length, failures.join(" | "));
  for (const pattern of patterns) {
    assert.ok(
      failures.some((failure) => pattern.test(failure)),
      `${pattern} 没对上：${failures.join(" | ")}`,
    );
  }
}

test("纯图形的期望值就是原来那几张表；不给包型就按它查", () => {
  assert.equal(DEFAULT_FLAVOR, PKG_FLAVOR.DESKTOP);
  assert.equal(flavorSpec(DEFAULT_FLAVOR), DESKTOP_SPEC);
  assert.equal(DESKTOP_SPEC.name, PKG_NAME);
  assert.equal(DESKTOP_SPEC.summary, PKG_SUMMARY);
  assert.equal(DESKTOP_SPEC.requiredDepends, REQUIRED_DEPENDS);
  assert.equal(DESKTOP_SPEC.requiredRecommends, REQUIRED_RECOMMENDS);
  assert.equal(DESKTOP_SPEC.recommendsExact, false);
  assert.equal(DESKTOP_SPEC.requiredFiles, REQUIRED_FILES);
  assert.equal(DESKTOP_SPEC.binPrograms, DESKTOP_BIN_PROGRAMS);
  assert.equal(DESKTOP_SPEC.requiredExecutables, DESKTOP_REQUIRED_EXECUTABLES);
  assert.deepEqual(DESKTOP_SPEC.binLinks, {});
  assert.equal(DESKTOP_SPEC.allowedRoots, ALLOWED_ROOTS);
  assert.equal(DESKTOP_SPEC.sharedFiles, SHARED_PACKAGE_FILES);
  assert.deepEqual(DESKTOP_SPEC.conflicts, []);
  assert.equal(DESKTOP_SPEC.outsideNote, "");
  assert.equal(DESKTOP_SPEC.neededCovered, false);
  assert.equal(DESKTOP_SPEC.packageKind, false);
  // Q-296、Q-321 甲：图形包的主程序改名，/usr/bin/stabledge 是命令行小程序；终端版那两个程序和标记文件不许有。
  assert.ok(
    DESKTOP_BIN_PROGRAMS.includes(MAIN_PROGRAM) && DESKTOP_BIN_PROGRAMS.includes(CLI_PROGRAM),
  );
  assert.equal(MAIN_PROGRAM, `${BIN_DIR}/stabledge-desktop`);
  assert.equal(CLI_PROGRAM, `${BIN_DIR}/stabledge`);
  assert.deepEqual(DESKTOP_SPEC.forbiddenPaths, [TUI_PROGRAM, HOST_PROGRAM, PACKAGE_KIND_FILE]);
  const entries = goodEntries(DESKTOP_SPEC);
  assert.deepEqual(checkEntries(entries), checkEntries(entries, DESKTOP_SPEC));
  assert.deepEqual(checkEntries(entries).failures, []);
  for (const kind of Object.values(PKG_KIND)) {
    assert.deepEqual(checkMetadata(goodMeta(DESKTOP_SPEC, kind), VERSION, REVISION), []);
  }
});

test("不认识的包型直接报错，不当成默认的那种", () => {
  assert.throws(() => flavorSpec("tui"), /不认识的包型 "tui"；只认 desktop、terminal/);
  assert.throws(() => flavorSpec(undefined), /不认识的包型/);
  assert.throws(() => flavorSpec("toString"), /不认识的包型/);
});

test("纯终端的依赖照 §9.2 自己列：不要图形、声卡、专注的库；带会话总线命令和 glibc 下限；只推荐 pkexec", () => {
  assert.equal(TERMINAL.name, TERMINAL_PKG_NAME);
  assert.notEqual(TERMINAL.name, PKG_NAME);
  assert.equal(TERMINAL.summary, TERMINAL_PKG_SUMMARY);
  assert.notEqual(TERMINAL.summary, PKG_SUMMARY);
  assert.deepEqual(TERMINAL.requiredDepends[PKG_KIND.DEB], [
    "git",
    "bubblewrap",
    "libdbus-1-3",
    "libssl3",
    "zlib1g",
    "liblzma5",
    "libc6",
  ]);
  assert.deepEqual(
    TERMINAL.requiredDepends[PKG_KIND.RPM],
    dependNames(TERMINAL_DEPENDS[PKG_KIND.RPM]),
  );
  assert.ok(TERMINAL_DEPENDS[PKG_KIND.DEB].includes(DEB_GLIBC_DEPEND));
  assert.ok(TERMINAL.requiredDepends[PKG_KIND.RPM].includes(RPM_GLIBC_DEPEND));
  // 客户端只用 setsid 拉起宿主、不套私有总线（12-02）：dbus-run-session 所在的包不该再写。
  for (const kind of Object.values(PKG_KIND)) {
    for (const dep of TERMINAL_DEPENDS[kind])
      assert.doesNotMatch(dep, /dbus-daemon|^dbus\b(?!-)/, dep);
  }
  for (const kind of Object.values(PKG_KIND)) {
    for (const dep of TERMINAL.requiredDepends[kind]) {
      assert.doesNotMatch(dep, /webkit|gtk|asound|pipewire|xcb|gstreamer|pkexec|polkit/, dep);
    }
    assert.deepEqual(checkMetadata(goodMeta(TERMINAL, kind), VERSION, REVISION, TERMINAL), []);
  }
  assert.deepEqual(TERMINAL.glibcDepend, {
    [PKG_KIND.DEB]: "libc6",
    [PKG_KIND.RPM]: RPM_GLIBC_DEPEND,
  });
  assert.equal(TERMINAL.neededCovered, true);
  assert.equal(TERMINAL.requiredRecommends, TERMINAL_RECOMMENDS);
  assert.equal(TERMINAL.recommendsExact, true);
  assert.deepEqual(TERMINAL_RECOMMENDS, {
    [PKG_KIND.DEB]: [DEB_PKEXEC_DEPEND],
    [PKG_KIND.RPM]: [RPM_PKEXEC_DEPEND],
  });
  // 依赖只取名字：版本约束去掉，二选一按原顺序连起来。
  assert.deepEqual(dependNames(["libc6 (>= 2.35)", "dbus-daemon | dbus (>= 1)", "git"]), [
    "libc6",
    "dbus-daemon | dbus",
    "git",
  ]);
});

test("纯终端：推荐依赖多一条就不合格（从图形包漏过来的字体、文件管理器），少一条也不合格", () => {
  const leaked = [...RPM_FONT_RECOMMENDS, ...RPM_FILE_CHOOSER_RECOMMENDS];
  const more = goodMeta(TERMINAL, PKG_KIND.RPM);
  more.recommends.push(...leaked);
  assertOneFailure(
    checkMetadata(more, VERSION, REVISION, TERMINAL),
    /^推荐依赖里多了：default-fonts-ar, default-fonts-bn, default-fonts-th, nautilus（纯终端包的推荐依赖是单独列的）$/,
  );
  const none = { ...goodMeta(TERMINAL, PKG_KIND.DEB), recommends: [] };
  assertOneFailure(
    checkMetadata(none, VERSION, REVISION, TERMINAL),
    new RegExp(`^推荐依赖里缺：${literal(DEB_PKEXEC_DEPEND)}$`),
  );
  // 图形包只查必备的在不在，多带一条不管。
  const desktop = goodMeta(DESKTOP_SPEC, PKG_KIND.RPM);
  desktop.recommends.push("extra-fonts");
  assert.deepEqual(checkMetadata(desktop, VERSION, REVISION), []);
});

test("纯终端：/usr/bin 是宿主、客户端、辅助程序加一条软链；许带的位置只剩三处；必备文件少桌面那两个、多标记文件", () => {
  assert.equal(TERMINAL.binPrograms, TERMINAL_BIN_PROGRAMS);
  assert.equal(TERMINAL.requiredExecutables, TERMINAL_REQUIRED_EXECUTABLES);
  assert.ok(
    TERMINAL_BIN_PROGRAMS.includes(HOST_PROGRAM) && TERMINAL_BIN_PROGRAMS.includes(TUI_PROGRAM),
  );
  assert.ok(
    !TERMINAL_BIN_PROGRAMS.includes(MAIN_PROGRAM) && !TERMINAL_BIN_PROGRAMS.includes(CLI_PROGRAM),
  );
  assert.deepEqual(TERMINAL.binLinks, TERMINAL_BIN_LINKS);
  assert.deepEqual(TERMINAL_BIN_LINKS, { [CLI_PROGRAM]: TUI_CLIENT_NAME });
  assert.deepEqual(TERMINAL.forbiddenPaths, [MAIN_PROGRAM, ...TERMINAL_EXCLUDED_PLUGIN_DIRS]);
  assert.equal(TERMINAL.packageKind, true);
  for (const root of DESKTOP_ONLY_ROOTS) assert.ok(ALLOWED_ROOTS.includes(root), root);
  assert.deepEqual(TERMINAL.allowedRoots, [
    `${BIN_DIR}/`,
    `${INSTALL_PREFIX}/`,
    `${APPARMOR_SHARE_DIR}/`,
  ]);
  assert.deepEqual(
    REQUIRED_FILES.filter((path) => !TERMINAL.requiredFiles.includes(path)),
    [DESKTOP_ENTRY_FILE, SEPLUGIN_MIME_FILE],
  );
  assert.deepEqual(
    TERMINAL.requiredFiles.filter((path) => !REQUIRED_FILES.includes(path)),
    [PACKAGE_KIND_FILE],
  );
  assert.deepEqual(TERMINAL.sharedFiles, {});
  // 安装脚本要用的文件两种包型一样；纯终端包不比类型登记那一份。
  assert.deepEqual(
    Object.keys(packagedSources(PKG_KIND.DEB, TERMINAL.sharedFiles)),
    Object.keys(packagedSources(PKG_KIND.DEB)).filter((path) => path !== SEPLUGIN_MIME_FILE),
  );
  assert.deepEqual(packagedSources(PKG_KIND.RPM, TERMINAL.sharedFiles), {});
});

test("纯终端不带的插件和出包时过滤资源用的是同一份（只差安装目录前缀）", () => {
  assert.deepEqual(
    TERMINAL_EXCLUDED_PLUGIN_DIRS,
    TERMINAL_EXCLUDED_RESOURCE_PREFIXES.map((prefix) => `${INSTALL_PREFIX}/${prefix}`),
  );
  for (const dir of TERMINAL_EXCLUDED_PLUGIN_DIRS) assert.ok(dir.endsWith("/"), dir);
});

test("纯终端包的清单：合格的一份通过；桌面那几处各算越界；主程序、窗口插件各算不该进", () => {
  const good = goodEntries(TERMINAL);
  assert.deepEqual(checkEntries(good, TERMINAL).failures, []);
  for (const extra of [
    DESKTOP_ENTRY_FILE,
    ICON,
    SEPLUGIN_MIME_FILE,
    UPDATE_HELPER_PROGRAM,
    UPDATE_POLICY_FILE,
  ]) {
    const failures = checkEntries([...good, file(extra)], TERMINAL).failures;
    assertOneFailure(failures, /落在允许位置之外（纯终端包不带桌面入口、图标、类型登记/);
    assert.ok(failures[0].endsWith(extra), failures[0]);
    // 同一个文件放进图形包不算越界。
    const desktop = checkEntries([...goodEntries(DESKTOP_SPEC), file(extra)]).failures;
    assert.deepEqual(
      desktop.filter((failure) => failure.includes("允许位置")),
      [],
      extra,
    );
  }
  for (const extra of [file(MAIN_PROGRAM, EXEC_MODE), file(PLUGIN_FILE)]) {
    assertOneFailure(
      checkEntries([...good, extra], TERMINAL).failures,
      new RegExp(`^不该进纯终端包的东西（纯终端包不带图形主程序.*：${literal(extra.path)}$`),
    );
  }
  // 窗口插件以外的内置插件照带。
  const otherPlugin = file(`${INSTALL_PREFIX}/builtin-plugins/com.stabledge.other/plugin.json`);
  assert.deepEqual(checkEntries([...good, otherPlugin], TERMINAL).failures, []);
});

test("纯终端包的软链：只许 /usr/bin/stabledge 一条、必须指向 stabledge-tui；图形包里一条软链都不许", () => {
  const withoutLink = goodEntries(TERMINAL).filter((entry) => entry.path !== CLI_PROGRAM);
  assertOneFailure(
    checkEntries(withoutLink, TERMINAL).failures,
    new RegExp(`^缺软链：${literal(CLI_PROGRAM)} → ${TUI_CLIENT_NAME}$`),
  );
  // 放成了一个普通文件（比如图形包的命令行小程序没去掉）也是缺软链，不另报多出的名字。
  assertOneFailure(
    checkEntries([...withoutLink, file(CLI_PROGRAM, EXEC_MODE)], TERMINAL).failures,
    /^缺软链：/,
  );
  assertOneFailure(
    checkEntries([...withoutLink, link(CLI_PROGRAM, "/usr/bin/stabledge-tui")], TERMINAL).failures,
    new RegExp(
      `^软链 ${literal(CLI_PROGRAM)} 指向 "/usr/bin/stabledge-tui"，应为 ${TUI_CLIENT_NAME}$`,
    ),
  );
  // 别处的软链照旧不许。
  assertOneFailure(
    checkEntries(
      [...goodEntries(TERMINAL), link(`${INSTALL_PREFIX}/node/bin/corepack`, "x")],
      TERMINAL,
    ).failures,
    /^不是普通文件或目录：/,
  );
  const desktop = goodEntries(DESKTOP_SPEC).filter((entry) => entry.path !== CLI_PROGRAM);
  assertFailures(checkEntries([...desktop, link(CLI_PROGRAM, TUI_CLIENT_NAME)]).failures, [
    new RegExp(`^不是普通文件或目录：${literal(CLI_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(CLI_PROGRAM)}$`),
  ]);
});

test("两种包拿错包型查都过不了，报的都说得出是哪一种的东西", () => {
  assertFailures(checkEntries(goodEntries(DESKTOP_SPEC), TERMINAL).failures, [
    new RegExp(`^落在允许位置之外.*${literal(DESKTOP_ENTRY_FILE)}`),
    new RegExp(`^不该进纯终端包的东西.*：${literal(MAIN_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(HOST_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(TUI_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(PACKAGE_KIND_FILE)}$`),
    /^缺软链：/,
  ]);
  assertFailures(checkEntries(goodEntries(TERMINAL)).failures, [
    new RegExp(
      `^不该进纯图形包的东西.*：${[HOST_PROGRAM, TUI_PROGRAM, PACKAGE_KIND_FILE].map(literal).join(".*")}`,
    ),
    new RegExp(`^不是普通文件或目录：${literal(CLI_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(MAIN_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(CLI_PROGRAM)}$`),
    new RegExp(`^缺文件：${literal(DESKTOP_ENTRY_FILE)}$`),
    new RegExp(`^缺文件：${literal(SEPLUGIN_MIME_FILE)}$`),
  ]);

  for (const kind of Object.values(PKG_KIND)) {
    const wrong = checkMetadata(goodMeta(DESKTOP_SPEC, kind), VERSION, REVISION, TERMINAL);
    // 图形包的 pkexec 是硬依赖，不在推荐里，所以纯终端那一条推荐报缺。
    assertFailures(wrong, [
      /包名是 "stabledge"，应为 stabledge-tui/,
      /^依赖里缺：/,
      /^推荐依赖里缺：/,
      /^推荐依赖里多了：/,
      /摘要是 /,
    ]);
    const reverse = checkMetadata(goodMeta(TERMINAL, kind), VERSION, REVISION);
    assertFailures(reverse, [
      /包名是 "stabledge-tui"，应为 stabledge/,
      /^依赖里缺：/,
      /^推荐依赖里缺：/,
      /摘要是 /,
    ]);
  }
});

test("冲突声明：纯终端包必须正好声明和图形包冲突；图形包什么都不许声明", () => {
  assert.deepEqual(TERMINAL.conflicts, [PKG_NAME]);
  const conflicts = TERMINAL.conflicts;
  const debOk = debFacts("Conflicts: stabledge\n");
  assert.deepEqual(updaterFailures(debOk, PACKAGE_BYTES, conflicts), []);
  assertOneFailure(updaterFailures(debOk, PACKAGE_BYTES), /包声明了 Conflicts（stabledge）/);
  // 带版本约束的写法只取名字。
  const versioned = debFacts("Conflicts: stabledge (<< 9)\n");
  assert.deepEqual(updaterFailures(versioned, PACKAGE_BYTES, conflicts), []);

  assertOneFailure(
    updaterFailures(debFacts(""), PACKAGE_BYTES, conflicts),
    /Conflicts 是 ""，应正好是 stabledge/,
  );
  assertOneFailure(
    updaterFailures(debFacts("Conflicts: stabledge, other\n"), PACKAGE_BYTES, conflicts),
    /Conflicts 是 "stabledge, other"，应正好是 stabledge/,
  );
  assertOneFailure(
    updaterFailures(debFacts("Conflicts: stabledge-internal\n"), PACKAGE_BYTES, conflicts),
    /应正好是 stabledge/,
  );
  // 别的会卸包的声明照旧不许。
  assertOneFailure(
    updaterFailures(debFacts("Conflicts: stabledge\nBreaks: other\n"), PACKAGE_BYTES, conflicts),
    /包声明了 Breaks（other）/,
  );

  const rpm = (texts) => rpmUpdaterFacts(RPM_FACTS, texts);
  const rpmOk = rpm({ Conflicts: "stabledge\n", Obsoletes: "" });
  assert.deepEqual(updaterFailures(rpmOk, PACKAGE_BYTES, conflicts), []);
  assertOneFailure(updaterFailures(rpmOk, PACKAGE_BYTES), /包声明了 Conflicts（stabledge）/);
  assertOneFailure(
    updaterFailures(rpm({ Conflicts: "\n", Obsoletes: "" }), PACKAGE_BYTES, conflicts),
    /Conflicts 是 ""，应正好是 stabledge/,
  );
  assertOneFailure(
    updaterFailures(rpm({ Conflicts: "stabledge\n", Obsoletes: "stabledge\n" }), 1, conflicts),
    /包声明了 Obsoletes（stabledge）/,
  );
});

test("改纯终端包时去掉哪些条目：桌面那几处、图形包的两个程序、窗口插件，和只通到桌面那几处的上级目录；别的都留", () => {
  assert.deepEqual(TERMINAL_DROPPED_ROOTS, [
    ...DESKTOP_ONLY_ROOTS,
    MAIN_PROGRAM,
    CLI_PROGRAM,
    ...TERMINAL_EXCLUDED_PLUGIN_DIRS,
  ]);
  const droppedFiles = [
    DESKTOP_ENTRY_FILE,
    ICON,
    SEPLUGIN_MIME_FILE,
    UPDATE_HELPER_PROGRAM,
    UPDATE_POLICY_FILE,
    MAIN_PROGRAM,
    CLI_PROGRAM,
    PLUGIN_FILE,
  ];
  for (const file of droppedFiles) assert.equal(droppedFromTerminal(file, false), true, file);
  const droppedDirs = [
    "/usr/share/applications",
    "/usr/share/icons",
    "/usr/share/icons/hicolor",
    "/usr/share/icons/hicolor/32x32/apps",
    "/usr/share/mime",
    "/usr/share/mime/packages",
    "/usr/libexec",
    "/usr/libexec/stabledge",
    "/usr/share/polkit-1",
    "/usr/share/polkit-1/actions",
    ...TERMINAL_EXCLUDED_PLUGIN_DIRS.map((root) => root.replace(/\/$/, "")),
  ];
  for (const dir of droppedDirs) assert.equal(droppedFromTerminal(dir, true), true, dir);
  // 通到桌面那几处、也通到该留的东西的目录要留；该留的位置自己和它底下的都留。
  const keptDirs = [
    "/usr",
    "/usr/share",
    "/usr/share/stabledge",
    APPARMOR_SHARE_DIR,
    BIN_DIR,
    INSTALL_PREFIX,
    `${INSTALL_PREFIX}/python`,
    `${INSTALL_PREFIX}/builtin-plugins`,
    `${INSTALL_PREFIX}/builtin-plugins/com.stabledge.other`,
  ];
  for (const dir of keptDirs) assert.equal(droppedFromTerminal(dir, true), false, dir);
  for (const file of [
    ...DESKTOP_REQUIRED_EXECUTABLES,
    PAYLOAD,
    `${APPARMOR_SHARE_DIR}/stabledge`,
  ]) {
    const dropped = file === MAIN_PROGRAM || file === CLI_PROGRAM;
    assert.equal(droppedFromTerminal(file, false), dropped, file);
  }
  // 名字只是开头像的不算：按整段路径比，不按字符串开头比。
  assert.equal(droppedFromTerminal("/usr/share/applications-extra/x", false), false);
  assert.equal(droppedFromTerminal(`${UPDATE_POLICY_FILE}.bak`, false), false);
  assert.equal(droppedFromTerminal(`${MAIN_PROGRAM}-extra`, false), false);
  // 一个和上级目录同名的普通文件不是「只为通到那几处才带着的目录」，留给包检查去报越界。
  assert.equal(droppedFromTerminal("/usr/share/icons", false), false);
  // 去掉以后剩下的，正好落在纯终端包许带的位置里。
  for (const root of DESKTOP_ONLY_ROOTS) {
    assert.ok(!TERMINAL.allowedRoots.includes(root), root);
    assert.equal(droppedFromTerminal(root.replace(/\/$/, ""), root.endsWith("/")), true, root);
  }
});

test("包文件名：两种包型同一种写法，只差包名", () => {
  const name = (spec, kind) => packageFileName(spec, kind, VERSION, "3");
  assert.equal(name(DESKTOP_SPEC, PKG_KIND.DEB), "stabledge_0.4.5-3_amd64.deb");
  assert.equal(name(DESKTOP_SPEC, PKG_KIND.RPM), "stabledge-0.4.5-3.x86_64.rpm");
  assert.equal(name(TERMINAL, PKG_KIND.DEB), "stabledge-tui_0.4.5-3_amd64.deb");
  assert.equal(name(TERMINAL, PKG_KIND.RPM), "stabledge-tui-0.4.5-3.x86_64.rpm");
});
