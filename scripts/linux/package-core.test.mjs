import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  BUNDLED_PROGRAM,
  CLI_PROGRAM,
  DEB_CJK_FONT_RECOMMENDS,
  DEB_PIPEWIRE_DEPEND,
  DEB_TRAY_DEPEND,
  DEB_XCB_DEPEND,
  DESKTOP_REQUIRED_EXECUTABLES,
  ENTRY_TYPE,
  HOST_PROGRAM,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  MAX_INSTALLED_BYTES,
  MIME_PACKAGES_DIR,
  MIN_INSTALLED_BYTES,
  OFFICE_WORKER_RUNTIME_DEPS,
  PACKAGE_KIND_FILE,
  PKG_HOMEPAGE,
  PKG_KIND,
  PKG_LICENSE,
  PKG_MAINTAINER,
  PKG_SUMMARY,
  PORTAL_RECOMMENDS,
  REQUIRED_DEPENDS,
  REQUIRED_FILES,
  REQUIRED_RECOMMENDS,
  RPM_CJK_FONT_RECOMMENDS,
  RPM_FIELD_SEP,
  RPM_FILE_CHOOSER_RECOMMENDS,
  RPM_INFO_SEP,
  RPM_MEDIA_PLUGINS_DEPEND,
  RPM_PIPEWIRE_DEPEND,
  RPM_TRAY_DEPEND,
  RPM_XCB_DEPEND,
  SEPLUGIN_EXTENSION,
  SEPLUGIN_MIME_FILE,
  SEPLUGIN_MIME_SOURCE,
  SEPLUGIN_MIME_TYPE,
  TUI_PROGRAM,
} from "./package-constants.mjs";
import {
  checkEntries,
  checkMetadata,
  debMetadata,
  dependencyClauses,
  parseDebFields,
  parseRpmListing,
  parseTarListing,
  permStringToMode,
  rpmInfoQuery,
  rpmMetadata,
} from "./package-core.mjs";

const VERSION = "0.4.5";
const REVISION = "1";
const SUMMARY = PKG_SUMMARY;
const LINUX_CONFIG_URL = new URL("../../src-tauri/tauri.linux.conf.json", import.meta.url);
const SHARED_CONFIG_URL = new URL("../../src-tauri/tauri.conf.json", import.meta.url);
const REPO_ROOT_URL = new URL("../../", import.meta.url);
const OFFICE_WORKER_MANIFEST_URL = new URL("../../office-worker/package.json", import.meta.url);
const LONG_TEXT = "StablEdge runs agent tasks on your own computer.";
const FILE_MODE = 0o644;
const EXEC_MODE = 0o755;
/** 让总大小落在上下限之间的一个大文件。 */
const PAYLOAD = `${INSTALL_PREFIX}/payload.bin`;
const PAYLOAD_BYTES = (MIN_INSTALLED_BYTES + MAX_INSTALLED_BYTES) / 2;

/**
 * 11-13 试打的 deb 的 `dpkg-deb -f` 原样输出：维护者落到标识符第二段，摘要落回 Cargo.toml 的内部描述，
 * 产品说明是打包工具的空值。那时主程序还不录音，依赖里没有 ALSA；也还没有修订号，版本只有三段。
 */
const DEB_FIELDS_1113 = `Package: stabledge
Version: 0.4.5
Architecture: amd64
Installed-Size: 1361218
Maintainer: agent-desktop
Priority: optional
Depends: git, bubblewrap, libayatana-appindicator3-1, libwebkit2gtk-4.1-0, libgtk-3-0
Description: Desktop AI Agent with LangGraph + Rust Security Gateway
 (none)
`;

function file(path, mode = FILE_MODE, size = 1) {
  return { path, type: ENTRY_TYPE.FILE, mode, owner: "0", group: "0", size };
}

function dir(path) {
  return { path, type: ENTRY_TYPE.DIR, mode: EXEC_MODE, owner: "0", group: "0", size: 0 };
}

/** 一份合格的包内容；各用例在它上面改一处。 */
function goodEntries() {
  return [
    dir("/usr"),
    dir("/usr/bin"),
    dir("/usr/lib"),
    dir(INSTALL_PREFIX),
    dir("/usr/share/icons/hicolor/32x32/apps"),
    ...DESKTOP_REQUIRED_EXECUTABLES.map((path) => file(path, EXEC_MODE)),
    ...REQUIRED_FILES.map((path) => file(path)),
    file(`${INSTALL_PREFIX}/python/README.md`),
    file(`${INSTALL_PREFIX}/tap.json`),
    file("/usr/share/icons/hicolor/32x32/apps/stabledge.png"),
    file(PAYLOAD, EXEC_MODE, PAYLOAD_BYTES),
  ];
}

/** 这种包必备的推荐依赖里去掉 dropped 那几条。 */
function withoutRecommends(kind, dropped) {
  return REQUIRED_RECOMMENDS[kind].filter((dep) => !dropped.includes(dep));
}

function goodMeta(kind) {
  const base = {
    kind,
    name: "stabledge",
    arch: kind === PKG_KIND.DEB ? "amd64" : "x86_64",
    depends: [...REQUIRED_DEPENDS[kind], "extra"],
    recommends: [...REQUIRED_RECOMMENDS[kind]],
    summary: SUMMARY,
    description: LONG_TEXT,
    homepage: PKG_HOMEPAGE,
  };
  return kind === PKG_KIND.DEB
    ? { ...base, version: `${VERSION}-${REVISION}`, maintainer: PKG_MAINTAINER }
    : { ...base, version: VERSION, release: REVISION, license: PKG_LICENSE };
}

function failuresOf(entries) {
  return checkEntries(entries).failures;
}

function assertOneFailure(failures, pattern) {
  assert.equal(failures.length, 1, failures.join(" | "));
  assert.match(failures[0], pattern);
}

/** 把登记的值按字面放进正则：期望的值只写在常量文件一处，测试里不再抄一遍。 */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("权限串换成数字：普通、同组可写、setuid、setgid、sticky，大写表示没有执行位", () => {
  assert.equal(permStringToMode("-rwxr-xr-x"), 0o755);
  assert.equal(permStringToMode("-rw-rw-r--"), 0o664);
  assert.equal(permStringToMode("-rwsr-xr-x"), 0o4755);
  assert.equal(permStringToMode("-rwSr--r--"), 0o4644);
  assert.equal(permStringToMode("-rwxr-sr-x"), 0o2755);
  assert.equal(permStringToMode("drwxrwxrwt"), 0o1777);
  assert.equal(permStringToMode("drwxrwxrwT"), 0o1776);
});

test("tar 清单：路径统一成 / 开头，认出目录、链接、硬链接，看不懂的行直接报错", () => {
  const entries = parseTarListing(
    [
      "drwxr-xr-x 0/0               0 2026-11-13 16:12 usr/bin",
      "-rwxr-xr-x 0/0       179241408 2026-11-13 16:12 usr/bin/stabledge",
      "drwxr-xr-x 0/0               0 2026-11-13 16:12 ./usr/lib/stabledge/",
      "-rw-rw-r-- 1000/1000       905 2026-11-13 16:12 ./usr/lib/stabledge/a b.txt",
      "lrwxrwxrwx 0/0               0 2026-11-13 16:12 usr/lib/stabledge/npm -> ../lib/npm-cli.js",
      "hrwxr-xr-x 0/0               0 2026-11-13 16:12 usr/bin/copy link to usr/bin/stabledge",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.path, entry.type]),
    [
      ["/usr/bin", ENTRY_TYPE.DIR],
      ["/usr/bin/stabledge", ENTRY_TYPE.FILE],
      ["/usr/lib/stabledge", ENTRY_TYPE.DIR],
      ["/usr/lib/stabledge/a b.txt", ENTRY_TYPE.FILE],
      ["/usr/lib/stabledge/npm", ENTRY_TYPE.LINK],
      ["/usr/bin/copy", ENTRY_TYPE.OTHER],
    ],
  );
  assert.deepEqual(entries[1], {
    path: "/usr/bin/stabledge",
    type: ENTRY_TYPE.FILE,
    mode: EXEC_MODE,
    owner: "0",
    group: "0",
    size: 179241408,
    link: "",
  });
  // 软链记下指向（4590d76ac 起查 /usr/bin 里的宿主、客户端软链用）。
  assert.equal(entries[4].link, "../lib/npm-cli.js");
  assert.equal(entries[3].mode, 0o664);
  assert.equal(entries[3].owner, "1000");
  assert.throws(() => parseTarListing("tar: This does not look like a tar archive"), /看不懂/);
});

test("rpm 清单：八进制权限拆成类型和权限位，认出目录、链接、特权能力，看不懂的行直接报错", () => {
  const line = (...fields) => fields.join(RPM_FIELD_SEP);
  const entries = parseRpmListing(
    [
      line("100775", "root", "root", "179241408", "(none)", "/usr/bin/stabledge"),
      line("40755", "root", "root", "0", "", "/usr/lib/stabledge"),
      line("100664", "root", "root", "905", "", "/usr/lib/stabledge/git/README.md"),
      line("120777", "root", "root", "17", "", "/usr/lib/stabledge/npm"),
      line("104755", "wna", "wna", "10", "cap_net_raw=ep", "/usr/lib/stabledge/helper"),
    ].join("\n"),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.type, entry.mode]),
    [
      [ENTRY_TYPE.FILE, 0o775],
      [ENTRY_TYPE.DIR, 0o755],
      [ENTRY_TYPE.FILE, 0o664],
      [ENTRY_TYPE.LINK, 0o777],
      [ENTRY_TYPE.FILE, 0o4755],
    ],
  );
  assert.equal(entries[0].size, 179241408);
  assert.equal(entries[4].owner, "wna");
  assert.deepEqual(
    entries.map((entry) => entry.caps),
    ["", "", "", "", "cap_net_raw=ep"],
  );
  assert.throws(() => parseRpmListing("error: open of x.rpm failed"), /看不懂/);
});

test("deb 字段：续行接在上一个字段后面；依赖只取名字，带版本约束和二选一的都拆开", () => {
  const fields = parseDebFields(DEB_FIELDS_1113);
  assert.equal(fields.Maintainer, "agent-desktop");
  assert.equal(
    fields.Description,
    "Desktop AI Agent with LangGraph + Rust Security Gateway\n(none)",
  );
  assert.deepEqual(dependencyClauses("git, libc6 (>= 2.35), pkexec | policykit-1 ,", ","), [
    "git",
    "libc6",
    "pkexec | policykit-1",
  ]);
});

test("11-13 试打的 deb：没带修订号、维护者占位、缺手写的依赖和推荐依赖、摘要不对、空的产品说明、没有主页都被指出，其余合格", () => {
  const failures = checkMetadata(debMetadata(DEB_FIELDS_1113), VERSION, REVISION);
  assert.equal(failures.length, 7, failures.join(" | "));
  assert.match(failures[0], /版本是 0\.4\.5，应为 0\.4\.5-1/);
  assert.match(failures[1], /维护者是 "agent-desktop"/);
  // 那一版还没有应用内更新，也就没写 pkexec，也没有专注链的那两个库；现在的依赖表里都有，所以一并报缺。
  assert.match(
    failures[2],
    /依赖里缺：libasound2t64 \| libasound2, libdbus-1-3, libssl3, pkexec, libpipewire-0\.3-0t64 \| libpipewire-0\.3-0, libxcb1$/,
  );
  // 那一版没有 Recommends 这一栏，读出来是空表，必备的推荐都报缺。
  assert.deepEqual(debMetadata(DEB_FIELDS_1113).recommends, []);
  assert.equal(failures[3], `推荐依赖里缺：${REQUIRED_RECOMMENDS[PKG_KIND.DEB].join(", ")}`);
  assert.match(failures[4], /摘要是 "Desktop AI Agent with LangGraph/);
  assert.match(failures[5], /产品说明/);
  assert.match(failures[6], new RegExp(`主页是 ""，应为 "${literal(PKG_HOMEPAGE)}"`));
  // deb 的 control 没有许可这一栏，不向 deb 要；带了 Homepage 就只剩前六条。
  const withHomepage = debMetadata(`${DEB_FIELDS_1113}Homepage: ${PKG_HOMEPAGE}\n`);
  assert.equal(withHomepage.homepage, PKG_HOMEPAGE);
  assert.equal(checkMetadata(withHomepage, VERSION, REVISION).length, 6);
  // 带了 Recommends：和依赖一样只取名字，二选一的按原顺序留着。
  const recommends =
    "fonts-lohit-beng-bengali (>= 2) | fonts-noto-core, fonts-tlwg-garuda-ttf|fonts-noto-core, " +
    "fonts-noto-cjk, xdg-desktop-portal";
  const withFonts = debMetadata(`${DEB_FIELDS_1113}Recommends: ${recommends}\n`);
  assert.deepEqual(withFonts.recommends, REQUIRED_RECOMMENDS[PKG_KIND.DEB]);
  assert.equal(checkMetadata(withFonts, VERSION, REVISION).length, 6);
});

test("打包配置和检查常量同口径：维护者、一句话简介、许可、主页是同一个值，手写的依赖都在必备表里", () => {
  const { bundle } = JSON.parse(readFileSync(LINUX_CONFIG_URL, "utf8"));
  assert.equal(bundle.publisher, PKG_MAINTAINER);
  assert.equal(bundle.shortDescription, PKG_SUMMARY);
  assert.equal(bundle.license, PKG_LICENSE);
  assert.equal(bundle.homepage, PKG_HOMEPAGE);
  // 规划 11-23 定：这两项只写 Linux 配置。共用的那份也是 Windows 安装包的配置，不在那里写。
  const shared = JSON.parse(readFileSync(SHARED_CONFIG_URL, "utf8")).bundle;
  assert.equal(shared.license, undefined);
  assert.equal(shared.homepage, undefined);
  for (const kind of Object.values(PKG_KIND)) {
    for (const dep of bundle.linux[kind].depends) {
      assert.ok(REQUIRED_DEPENDS[kind].includes(dep), `${kind} 配置里的 ${dep} 没进必备表`);
    }
    // 推荐依赖打包工具一条也不自动写，配置里写的就是包里带的：两边必须正好一样。
    assert.deepEqual(bundle.linux[kind].recommends ?? [], REQUIRED_RECOMMENDS[kind], kind);
  }
  // 中日韩字体只有 deb 推荐（Fedora 的默认桌面本来就装着），文件对话框要的文件管理器只有 rpm 推荐：
  // 为什么见常量那里的说明。这里防的是顺手「两边补齐」。
  for (const dep of DEB_CJK_FONT_RECOMMENDS) {
    assert.ok(REQUIRED_RECOMMENDS[PKG_KIND.DEB].includes(dep), dep);
  }
  for (const dep of RPM_CJK_FONT_RECOMMENDS) {
    assert.ok(!REQUIRED_RECOMMENDS[PKG_KIND.RPM].includes(dep), dep);
  }
  for (const dep of RPM_FILE_CHOOSER_RECOMMENDS) {
    assert.ok(REQUIRED_RECOMMENDS[PKG_KIND.RPM].includes(dep), dep);
    assert.ok(!REQUIRED_RECOMMENDS[PKG_KIND.DEB].includes(dep), dep);
  }
  // 专注（11-26）：链接的两个库两种包都手写成硬依赖（打包工具不会自动写），门户服务两种包都推荐。
  // 托盘（12-03）：tauri 成了 gui feature 后面的可选依赖以后打包工具不再自动写，也手写。
  for (const dep of [DEB_PIPEWIRE_DEPEND, DEB_XCB_DEPEND, DEB_TRAY_DEPEND]) {
    assert.ok(bundle.linux[PKG_KIND.DEB].depends.includes(dep), dep);
  }
  for (const dep of [RPM_PIPEWIRE_DEPEND, RPM_XCB_DEPEND, RPM_TRAY_DEPEND]) {
    assert.ok(bundle.linux[PKG_KIND.RPM].depends.includes(dep), dep);
  }
  for (const kind of Object.values(PKG_KIND)) {
    for (const dep of PORTAL_RECOMMENDS) {
      assert.ok(REQUIRED_RECOMMENDS[kind].includes(dep), `${kind} ${dep}`);
    }
  }
  // 音视频插件包只有 rpm 要自己写：Fedora 的 WebKitGTK 对它只是推荐；Debian、Ubuntu 上是 WebKitGTK 的硬依赖。
  assert.ok(bundle.linux[PKG_KIND.RPM].depends.includes(RPM_MEDIA_PLUGINS_DEPEND));
  assert.ok(REQUIRED_DEPENDS[PKG_KIND.RPM].includes(RPM_MEDIA_PLUGINS_DEPEND));
  assert.deepEqual(
    bundle.linux[PKG_KIND.DEB].depends.filter((dep) => /gstreamer/.test(dep)),
    [],
  );
  const declared = JSON.parse(readFileSync(OFFICE_WORKER_MANIFEST_URL, "utf8")).dependencies;
  for (const dep of OFFICE_WORKER_RUNTIME_DEPS) {
    assert.ok(dep in declared, `office-worker 没声明依赖 ${dep}，必备文件表过时了`);
  }
});

test(".seplugin 文件类型：打包配置、类型说明文件、检查常量三处写的是同一个类型和同一个扩展名", () => {
  const { bundle } = JSON.parse(readFileSync(LINUX_CONFIG_URL, "utf8"));
  // Linux 上打包工具只用 mimeType 这一个字段（写进桌面入口的 MimeType），不填就等于没登记。
  assert.equal(bundle.fileAssociations.length, 1);
  const [association] = bundle.fileAssociations;
  assert.deepEqual(association.ext, [SEPLUGIN_EXTENSION]);
  assert.equal(association.mimeType, SEPLUGIN_MIME_TYPE);
  // 说明文件里的值从正文读出来比，不另抄一份。
  const xml = readFileSync(new URL(SEPLUGIN_MIME_SOURCE, REPO_ROOT_URL), "utf8");
  const all = (pattern) => [...xml.matchAll(pattern)].map((match) => match[1]);
  assert.deepEqual(all(/<mime-type type="([^"]*)"/g), [SEPLUGIN_MIME_TYPE]);
  assert.deepEqual(all(/<glob pattern="([^"]*)"/g), [`*.${SEPLUGIN_EXTENSION}`]);
  // 文件管理器里这种文件用应用的图标：图标名就是主程序名（打包工具给桌面入口的 Icon 填的也是它）。
  assert.deepEqual(all(/<icon name="([^"]*)"/g), [MAIN_PROGRAM.split("/").at(-1)]);
});

test(".seplugin 类型说明的位置：只放行 packages 这一层，系统生成的类型数据库带进包里报错", () => {
  assert.ok(SEPLUGIN_MIME_FILE.startsWith(`${MIME_PACKAGES_DIR}/`));
  assert.ok(REQUIRED_FILES.includes(SEPLUGIN_MIME_FILE));
  const upper = [dir("/usr/share"), dir("/usr/share/mime"), dir(MIME_PACKAGES_DIR)];
  assert.deepEqual(failuresOf([...goodEntries(), ...upper]), []);
  assertOneFailure(
    failuresOf([...goodEntries(), file("/usr/share/mime/mime.cache")]),
    /落在允许位置之外：\/usr\/share\/mime\/mime\.cache/,
  );
  const without = goodEntries().filter((entry) => entry.path !== SEPLUGIN_MIME_FILE);
  assertOneFailure(failuresOf(without), /缺文件.*stabledge-seplugin\.xml/);
});

test("rpm 元数据：按分隔符拆字段，依赖一行一条只取名字；合格的两种包都没有不合格项", () => {
  assert.equal(rpmInfoQuery().split(RPM_INFO_SEP).length, 8);
  // 说明有多行，排在最后；许可和主页在它前面。
  const lastThree = ["%{LICENSE}", "%{URL}", "%{DESCRIPTION}"].join(RPM_INFO_SEP);
  assert.ok(rpmInfoQuery().endsWith(lastThree));
  const info = [
    "stabledge",
    VERSION,
    "1",
    "x86_64",
    SUMMARY,
    PKG_LICENSE,
    PKG_HOMEPAGE,
    `${LONG_TEXT}\nSecond line.`,
  ].join(RPM_INFO_SEP);
  const requires = [...REQUIRED_DEPENDS[PKG_KIND.RPM], "rpmlib(FileDigests) <= 4.6.0-1"].join("\n");
  // 推荐依赖和硬依赖一样一行一条，可能带版本约束；包没有推荐依赖时 rpm 什么也不输出。
  const recommends = [...REQUIRED_RECOMMENDS[PKG_KIND.RPM], "extra-fonts >= 2"].join("\n");
  const meta = rpmMetadata(info, requires, `${recommends}\n`);
  assert.deepEqual(meta.recommends, [...REQUIRED_RECOMMENDS[PKG_KIND.RPM], "extra-fonts"]);
  assert.deepEqual(rpmMetadata(info, requires, "").recommends, []);
  assert.equal(meta.release, "1");
  assert.equal(meta.license, PKG_LICENSE);
  assert.equal(meta.homepage, PKG_HOMEPAGE);
  assert.equal(meta.description, `${LONG_TEXT}\nSecond line.`);
  assert.ok(meta.depends.includes("rpmlib(FileDigests)"));
  assert.deepEqual(checkMetadata(meta, VERSION, REVISION), []);
  assert.deepEqual(checkMetadata(goodMeta(PKG_KIND.DEB), VERSION, REVISION), []);
});

test("元数据逐项：包名、版本、架构、依赖、摘要、说明、修订号、许可、主页各自报错", () => {
  const cases = [
    [PKG_KIND.DEB, { name: "agent-desktop" }, /包名/],
    [PKG_KIND.DEB, { version: "0.4.51" }, /版本是 0\.4\.51/],
    [PKG_KIND.DEB, { version: VERSION }, /版本是 0\.4\.5，应为 0\.4\.5-1/],
    [PKG_KIND.DEB, { version: `${VERSION}-rc1` }, /版本/],
    [PKG_KIND.DEB, { arch: "arm64" }, /架构/],
    [PKG_KIND.DEB, { depends: ["git"] }, /依赖里缺：bubblewrap/],
    // 只带了一条、一条没带（没有推荐依赖的包读出来是空表）都报，缺的逐条列出。
    [
      PKG_KIND.RPM,
      { recommends: withoutRecommends(PKG_KIND.RPM, ["default-fonts-bn", "default-fonts-th"]) },
      /^推荐依赖里缺：default-fonts-bn, default-fonts-th$/,
    ],
    // 文件对话框要的文件管理器（rpm）、中日韩字体（deb）没带，各自报缺（11-25 加的两条）。
    [
      PKG_KIND.RPM,
      { recommends: withoutRecommends(PKG_KIND.RPM, RPM_FILE_CHOOSER_RECOMMENDS) },
      /^推荐依赖里缺：nautilus$/,
    ],
    [
      PKG_KIND.DEB,
      { recommends: withoutRecommends(PKG_KIND.DEB, DEB_CJK_FONT_RECOMMENDS) },
      /^推荐依赖里缺：fonts-noto-cjk$/,
    ],
    [PKG_KIND.RPM, { recommends: [] }, /^推荐依赖里缺：default-fonts-ar, /],
    // deb 的备选写反了（大包在前）也算缺：一个都没装的系统上 apt 装的是第一个。
    [
      PKG_KIND.DEB,
      {
        recommends: [
          "fonts-noto-core | fonts-lohit-beng-bengali",
          "fonts-tlwg-garuda-ttf | fonts-noto-core",
          ...DEB_CJK_FONT_RECOMMENDS,
          ...PORTAL_RECOMMENDS,
        ],
      },
      /^推荐依赖里缺：fonts-lohit-beng-bengali \| fonts-noto-core$/,
    ],
    [PKG_KIND.DEB, { summary: "" }, /摘要/],
    [PKG_KIND.RPM, { description: "(none)" }, /产品说明/],
    [PKG_KIND.RPM, { version: `${VERSION}.1` }, /版本/],
    [PKG_KIND.RPM, { release: "1.fc44" }, /release/],
    // 11-23 第九轮的 rpm 这一栏是空的；写成别的许可名也不行，必须是登记的那个。
    [PKG_KIND.RPM, { license: "" }, new RegExp(`License 是 ""，应为 "${literal(PKG_LICENSE)}"`)],
    [PKG_KIND.RPM, { license: "MIT" }, /License 是 "MIT"/],
    // rpm 没填 URL 时查出来是 (none)，deb 没有 Homepage 时是空的。
    [PKG_KIND.RPM, { homepage: "(none)" }, /主页是 "\(none\)"/],
    [PKG_KIND.DEB, { homepage: "" }, /主页是 ""/],
    [PKG_KIND.DEB, { homepage: "https://stabledge.com" }, /主页是 "https:\/\/stabledge\.com"/],
  ];
  for (const [kind, change, pattern] of cases) {
    assertOneFailure(checkMetadata({ ...goodMeta(kind), ...change }, VERSION, REVISION), pattern);
  }
});

test("期望的版本本身不合规则时，和它一字不差的包也不合格：小程序认不出这种写法", () => {
  const deb = (version, revision) =>
    checkMetadata(
      { ...goodMeta(PKG_KIND.DEB), version: `${version}-${revision}` },
      version,
      revision,
    );
  const rpm = (version, release) =>
    checkMetadata({ ...goodMeta(PKG_KIND.RPM), version, release }, version, release);
  assertOneFailure(deb("0.4.5-beta.1", "2"), /不是 1～2147483647 的整数/);
  assertOneFailure(deb("0.4", "2"), /不是三段数字/);
  assertOneFailure(deb(VERSION, "02"), /修订号 "02"/);
  assertOneFailure(rpm("0.4.5~rc1", "2"), /不是三段数字/);
  assertOneFailure(rpm(VERSION, "2.fc44"), /修订号 "2\.fc44"/);
  assertOneFailure(rpm(VERSION, "0"), /修订号 "0"/);
});

test("合格的包内容没有不合格项，总大小只算普通文件", () => {
  const { failures, installedBytes } = checkEntries(goodEntries());
  assert.deepEqual(failures, []);
  assert.ok(installedBytes > PAYLOAD_BYTES);
});

test("属主、权限、类型：非 root、同组可写、setuid、符号链接各自报错，只列前几个并给总数", () => {
  const owned = { ...file(`${INSTALL_PREFIX}/x`), owner: "1000" };
  assertOneFailure(failuresOf([...goodEntries(), owned]), /属主不是 root：.*\/x/);
  const groupOwned = { ...file(`${INSTALL_PREFIX}/x`), group: "wna" };
  assertOneFailure(failuresOf([...goodEntries(), groupOwned]), /属主不是 root/);
  assertOneFailure(
    failuresOf([...goodEntries(), file(`${INSTALL_PREFIX}/x`, 0o664)]),
    /同组或其他人可写/,
  );
  assertOneFailure(failuresOf([...goodEntries(), file(`${INSTALL_PREFIX}/x`, 0o4755)]), /setuid/);
  const link = { ...file(`${INSTALL_PREFIX}/node/bin/corepack`, 0o777), type: ENTRY_TYPE.LINK };
  assertOneFailure(failuresOf([...goodEntries(), link]), /不是普通文件或目录/);
  const many = Array.from({ length: 8 }, (_, index) => file(`${INSTALL_PREFIX}/w${index}`, 0o666));
  assertOneFailure(failuresOf([...goodEntries(), ...many]), /w0, .*w4 等 8 个$/);
});

test("位置：允许位置之外的文件和目录报错，/usr/bin 里多出的名字报错，上层目录不算越界", () => {
  assertOneFailure(
    failuresOf([...goodEntries(), file("/etc/stabledge.conf")]),
    /落在允许位置之外：\/etc\/stabledge\.conf/,
  );
  assertOneFailure(failuresOf([...goodEntries(), dir("/opt/stabledge")]), /落在允许位置之外/);
  assertOneFailure(
    failuresOf([...goodEntries(), file("/usr/bin/python3", 0o755)]),
    /\/usr\/bin 里多出的名字：\/usr\/bin\/python3/,
  );
  // Q-296：纯终端包的程序、标记文件混进图形包，单独一条说清楚，不再算「多出的名字」。
  assertOneFailure(
    failuresOf([
      ...goodEntries(),
      file(TUI_PROGRAM, EXEC_MODE),
      file(HOST_PROGRAM, EXEC_MODE),
      file(PACKAGE_KIND_FILE),
    ]),
    /^不该进纯图形包的东西.*：\/usr\/bin\/stabledge-tui, \/usr\/bin\/stabledge-host, \/usr\/lib\/stabledge\/package-kind$/,
  );
  assert.deepEqual(failuresOf([...goodEntries(), dir("/usr/share"), dir("/usr/share/icons")]), []);
});

test("Windows 程序：exe、dll 报错（不分大小写），pip 自带的启动器模板不报", () => {
  const pipStub = `${INSTALL_PREFIX}/python/lib/python3.12/site-packages/pip/_vendor/distlib/t64.exe`;
  assert.deepEqual(failuresOf([...goodEntries(), file(pipStub)]), []);
  const bad = [file(`${INSTALL_PREFIX}/ffmpeg/ffmpeg.exe`), file(`${INSTALL_PREFIX}/x/A.DLL`)];
  assertOneFailure(failuresOf([...goodEntries(), ...bad]), /Windows 程序.*ffmpeg\.exe, .*A\.DLL$/);
});

test("必备文件：缺 npm、主程序不是文件、python3 没有执行位、缺 office-worker 的依赖各自报错", () => {
  const without = (path) => goodEntries().filter((entry) => entry.path !== path);
  assertOneFailure(failuresOf(without(BUNDLED_PROGRAM.NPM)), /缺文件：.*node\/bin\/npm$/);
  assertOneFailure(failuresOf(without(REQUIRED_FILES[0])), /缺文件/);
  assertOneFailure(
    failuresOf([...without(MAIN_PROGRAM), dir(MAIN_PROGRAM)]),
    /缺文件：\/usr\/bin\/stabledge-desktop$/,
  );
  // Q-321 甲：图形包也带命令行小程序 /usr/bin/stabledge，而且是普通文件。
  assertOneFailure(failuresOf(without(CLI_PROGRAM)), /缺文件：\/usr\/bin\/stabledge$/);
  assertOneFailure(
    failuresOf([...without(BUNDLED_PROGRAM.PYTHON3), file(BUNDLED_PROGRAM.PYTHON3, FILE_MODE)]),
    /没有可执行权限：.*python3（权限 644）/,
  );
  // 11-13 的试验包：打包机没装过 office-worker 的依赖，整个依赖目录都不在包里。
  const noWorkerDeps = failuresOf(
    goodEntries().filter((entry) => !entry.path.includes("/office-worker/node_modules/")),
  );
  assert.equal(noWorkerDeps.length, OFFICE_WORKER_RUNTIME_DEPS.length, noWorkerDeps.join(" | "));
  assert.match(noWorkerDeps[0], /缺文件：.*\/office-worker\/node_modules\/jszip\/package\.json$/);
});

test("占位目录：安装目录下只有 README.md 的目录报错，带了真内容的不报", () => {
  assertOneFailure(
    failuresOf([...goodEntries(), file(`${INSTALL_PREFIX}/git/README.md`)]),
    /只有 README\.md 占位.*\/usr\/lib\/stabledge\/git$/,
  );
  const real = [file(`${INSTALL_PREFIX}/git/README.md`), file(`${INSTALL_PREFIX}/git/bin/git`)];
  assert.deepEqual(failuresOf([...goodEntries(), ...real]), []);
});

test("总大小：超过上限和低于下限各自报错", () => {
  const sized = (bytes) => [
    ...goodEntries().filter((entry) => entry.path !== PAYLOAD),
    file(PAYLOAD, EXEC_MODE, bytes),
  ];
  assertOneFailure(failuresOf(sized(MAX_INSTALLED_BYTES)), /超过上限/);
  assertOneFailure(failuresOf(sized(1)), /低于下限/);
});

test("修订号：两种包各自对同一个期望值，带的不是它就报，所以两边不一致一定有一边被指出", () => {
  const deb = { ...goodMeta(PKG_KIND.DEB), version: `${VERSION}-2` };
  const rpm = goodMeta(PKG_KIND.RPM);
  assertOneFailure(checkMetadata(deb, VERSION, REVISION), /版本是 0\.4\.5-2，应为 0\.4\.5-1/);
  assert.deepEqual(checkMetadata(rpm, VERSION, REVISION), []);
  assert.deepEqual(checkMetadata(deb, VERSION, "2"), []);
  assertOneFailure(checkMetadata(rpm, VERSION, "2"), /release 是 "1"，应为修订号 2/);
});
