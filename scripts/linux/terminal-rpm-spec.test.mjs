import assert from "node:assert/strict";
import test from "node:test";

import {
  CLI_PROGRAM,
  DESKTOP_ENTRY_FILE,
  HOST_PROGRAM,
  MAIN_PROGRAM,
  PACKAGE_KIND_FILE,
  PKG_KIND,
  PKG_SUMMARY,
  RPM_INFO_SEP,
  SEPLUGIN_MIME_FILE,
  TUI_PROGRAM,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";
import {
  TERMINAL_DEPENDS,
  TERMINAL_EXCLUDED_PLUGIN_DIRS,
  TERMINAL_PKG_NAME,
  TERMINAL_PKG_SUMMARY,
  TERMINAL_RECOMMENDS,
} from "./package-flavor.mjs";
import {
  REPACK_FILE_TAGS,
  REPACK_INFO_TAGS,
  describeRpmFile,
  fileQuery,
  infoQuery,
  interpreterQuery,
  isDir,
  parseFiles,
  parseInfo,
  payloadMacro,
  queryLines,
  repackInstallLines,
  repackProblems,
  requireBuildPath,
  rpmAddedFiles,
  rpmFileName,
  rpmSpecText,
  scriptQuery,
  specFilePath,
  specLiteral,
  terminalFacts,
} from "./terminal-rpm-spec.mjs";
import { terminalAdditions } from "./terminal-stage.mjs";

const FILE_MODE = 0o100644;
const PROGRAM_MODE = 0o100755;
const DIR_MODE = 0o040755;
const LINK_MODE = 0o120777;
const ICON = "/usr/share/icons/hicolor/32x32/apps/stabledge.png";
const ODD_NAME = "/usr/lib/stabledge/[Content_Types].xml";
const INFO = {
  name: "stabledge",
  version: "0.4.6",
  release: "1",
  arch: "x86_64",
  epoch: "0",
  summary: PKG_SUMMARY,
  license: "LicenseRef-Proprietary",
  url: "https://stabledge.com",
  payloadCompressor: "gzip",
  payloadFlags: "9",
  digestAlgo: "8",
  description: "Line one, 100% text.\nLine two.",
};

function file(filePath, mode = FILE_MODE, extra = {}) {
  const base = { owner: "root", group: "root", size: 5, digest: "abc", flags: "0" };
  return { path: filePath, mode, ...base, ...extra };
}

const SANDBOX = "/usr/bin/stabledge-sandbox";
const PLUGIN_FILE = `${TERMINAL_EXCLUDED_PLUGIN_DIRS[0]}plugin.json`;
const KEPT = [
  file("/usr/lib/stabledge", DIR_MODE, { size: 0, digest: "" }),
  file(SANDBOX, PROGRAM_MODE),
  file(ODD_NAME),
];
const REMOVED = [
  file(MAIN_PROGRAM, PROGRAM_MODE),
  file(CLI_PROGRAM, PROGRAM_MODE),
  file(PLUGIN_FILE),
  file(DESKTOP_ENTRY_FILE),
  file(ICON),
  file(SEPLUGIN_MIME_FILE),
  file(UPDATE_HELPER_PROGRAM, PROGRAM_MODE),
  file(UPDATE_POLICY_FILE),
];
const POSTUN = { body: "rm -rf /usr/lib/stabledge\n", interpreter: "/bin/sh" };
const MAIN = {
  info: INFO,
  requires: ["git", "rpmlib(CompressedFileNames) <= 3.0.4-1", "libgtk-3.so.0()(64bit)", "/bin/sh"],
  recommends: ["default-fonts-ar", "xorg-x11-server-Xvfb"],
  refusedRelations: { Conflicts: [], Obsoletes: [] },
  files: [...KEPT, ...REMOVED],
  scripts: { POSTUN },
  unsupportedScripts: [],
};
const OWN_RECOMMENDS = TERMINAL_RECOMMENDS[PKG_KIND.RPM];
const OWN_REQUIRES = TERMINAL_DEPENDS[PKG_KIND.RPM];
const INSTALL_LINES = ["true"];
/** 要加的条目，大小和摘要已经量好（terminal-rpm.mjs 量）。 */
const ADDITIONS = terminalAdditions(PKG_KIND.RPM, {
  [HOST_PROGRAM]: "/work/bin/stabledge-host",
  [TUI_PROGRAM]: "/work/bin/stabledge-tui",
}).map((addition) =>
  addition.type === "link" ? addition : { ...addition, size: 7, digest: "def" },
);
const ADDED = rpmAddedFiles(ADDITIONS);
const SCRIPT_FILES = { POSTUN: { file: "/work/scripts/postun", interpreter: "/bin/sh" } };

test("查询格式：单值的一次查完，文件一行一个，脚本和解释器不在时什么都不打", () => {
  assert.equal(infoQuery().split(RPM_INFO_SEP).length, REPACK_INFO_TAGS.length);
  assert.ok(infoQuery().startsWith("%{NAME}") && infoQuery().endsWith("%{DESCRIPTION}"));
  assert.match(fileQuery(), /^\[%\{FILEMODES:octal\}.*%\{FILENAMES\}\n\]$/s);
  assert.equal(scriptQuery("POSTUN"), "[%{POSTUN}]");
  assert.equal(interpreterQuery("POSTUN"), "[%{POSTUNPROG} ]");
  assert.deepEqual(queryLines(" a \r\n\n b >= 1\n"), ["a", "b >= 1"]);
});

test("读主包的各项：没压的负载、带类型位的权限；看不懂的就报错", () => {
  const values = { ...INFO, payloadCompressor: "(none)", payloadFlags: "(none)" };
  const order = ["name", "version", "release", "arch", "epoch", "summary", "license", "url"];
  const text = [
    ...order.map((key) => values[key]),
    values.payloadCompressor,
    values.payloadFlags,
    values.digestAlgo,
    `${values.description}\n`,
  ].join(RPM_INFO_SEP);
  assert.deepEqual(parseInfo(text), { ...INFO, payloadCompressor: "", payloadFlags: "" });
  assert.throws(() => parseInfo("only one segment"), /分出 1 段/);

  const line = (...parts) => `${parts.join(RPM_INFO_SEP)}\n`;
  const listing =
    line("40755", "root", "root", "0", "", "0", "/usr/lib/stabledge") +
    line("100755", "root", "root", "5", "abc", "0", SANDBOX);
  assert.deepEqual(parseFiles(listing), [KEPT[0], KEPT[1]]);
  assert.equal(isDir(KEPT[0]), true);
  assert.equal(isDir(KEPT[1]), false);
  assert.equal(REPACK_FILE_TAGS.length, 7);
  assert.throws(() => parseFiles(line("100755", "root", "/usr/bin/x")), /看不懂的 rpm 文件清单行/);
  assert.throws(() => parseFiles(line("x", "root", "root", "5", "a", "0", "/x")), /看不懂/);
});

test("能改的主包没有问题；不像主包、带着搬不过去的东西，各报各的", () => {
  assert.deepEqual(repackProblems(MAIN), []);
  const withInfo = (info) => repackProblems({ ...MAIN, info: { ...INFO, ...info } });
  assert.match(withInfo({ name: "other" })[0], /包名是 "other"/);
  assert.match(withInfo({ epoch: "1" })[0], /带着 epoch（1）/);
  assert.match(withInfo({ payloadCompressor: "lzma" })[0], /压缩方式是 lzma/);
  assert.deepEqual(withInfo({ payloadCompressor: "" }), []);

  const withFile = (extra) => repackProblems({ ...MAIN, files: [...MAIN.files, extra] });
  assert.match(
    withFile(file("/usr/bin/link", LINK_MODE))[0],
    /不是普通文件或目录：\/usr\/bin\/link 等 1 个/,
  );
  assert.match(withFile(file("/usr/bin/x", FILE_MODE, { owner: "builder" }))[0], /属主不是 root/);
  assert.match(withFile(file("/usr/bin/x", FILE_MODE, { group: "users" }))[0], /属主不是 root/);
  assert.match(withFile(file("/etc/x.conf", FILE_MODE, { flags: "1" }))[0], /带着文件标记/);
  assert.match(withFile(file("/usr/lib/stabledge/a b"))[0], /名字里有空白/);

  const scripted = { POSTUN: { ...POSTUN, interpreter: "/bin/sh -e" } };
  assert.match(repackProblems({ ...MAIN, scripts: scripted })[0], /POSTUN 的解释器带参数/);
  assert.match(
    repackProblems({ ...MAIN, unsupportedScripts: ["TRIGGERSCRIPTS"] })[0],
    /没法原样搬的脚本：TRIGGERSCRIPTS/,
  );
  const declared = { Conflicts: ["old-stabledge"], Obsoletes: [] };
  assert.match(
    repackProblems({ ...MAIN, refusedRelations: declared })[0],
    /主包自己声明了 Conflicts（old-stabledge）/,
  );
  assert.match(repackProblems({ ...MAIN, files: KEPT })[0], /没有纯终端包该去掉的东西/);
});

test("要加的条目：程序和标记文件带类型位、大小、摘要；软链的大小是指向的字节数，没有摘要", () => {
  const byPath = Object.fromEntries(ADDED.map((one) => [one.path, one]));
  assert.deepEqual(
    Object.keys(byPath).sort(),
    [PACKAGE_KIND_FILE, "/usr/bin/stabledge", HOST_PROGRAM, TUI_PROGRAM].sort(),
  );
  assert.deepEqual(
    byPath[HOST_PROGRAM],
    file(HOST_PROGRAM, PROGRAM_MODE, { size: 7, digest: "def" }),
  );
  assert.deepEqual(
    byPath[PACKAGE_KIND_FILE],
    file(PACKAGE_KIND_FILE, FILE_MODE, { size: 7, digest: "def" }),
  );
  assert.deepEqual(
    byPath["/usr/bin/stabledge"],
    file("/usr/bin/stabledge", LINK_MODE, { size: "stabledge-tui".length, digest: "" }),
  );
});

test("纯终端包的各项：换包名和简介，硬依赖、推荐依赖整栏换成自己的，声明冲突，去掉该去掉的、加上该加的", () => {
  const facts = terminalFacts(MAIN, ADDED);
  assert.equal(facts.name, TERMINAL_PKG_NAME);
  assert.equal(facts.summary, TERMINAL_PKG_SUMMARY);
  assert.equal(facts.version, INFO.version);
  // 主包的硬依赖（图形库）、推荐的字体一条也不带过来；不给就是纯终端包自己登记的那几条。
  assert.deepEqual(facts.requires, OWN_REQUIRES);
  assert.ok(!facts.requires.includes("libgtk-3.so.0()(64bit)"));
  assert.deepEqual(facts.recommends, OWN_RECOMMENDS);
  assert.ok(!facts.recommends.includes("default-fonts-ar"));
  const own = terminalFacts(MAIN, [], ["git"], []);
  assert.deepEqual([own.requires, own.recommends], [["git"], []]);
  assert.deepEqual(facts.conflicts, ["stabledge"]);
  assert.deepEqual(facts.files, [...KEPT, ...ADDED]);
  assert.deepEqual(facts.removedFiles, REMOVED);
  assert.deepEqual(facts.addedFiles, ADDED);
  assert.equal(facts.scripts, MAIN.scripts);
  assert.equal(rpmFileName(facts), `${TERMINAL_PKG_NAME}-0.4.6-1.x86_64.rpm`);
});

test("写进 spec 的字面：% 写两个，* ? [ 写成字符组；写不了的名字和路径直接拒", () => {
  assert.equal(specLiteral("100% done"), "100%% done");
  assert.equal(specFilePath(ODD_NAME), "/usr/lib/stabledge/[[]Content_Types].xml");
  assert.equal(specFilePath("/a*b?c%d"), "/a[*]b[?]c%%d");
  assert.equal(specFilePath("/usr/lib/libstdc++.so.6@x"), "/usr/lib/libstdc++.so.6@x");
  for (const bad of ["/a b", '/a"b', "/a{b}", "/a\\b"]) {
    assert.throws(() => specFilePath(bad), /%files 里写不了/);
  }
  assert.equal(requireBuildPath("目录", "/work/out-1.0_x"), "/work/out-1.0_x");
  for (const bad of ["/a b", "/a%b", "/a$b", "/a`b", "/a'b", '/a"b', "C:\\work"]) {
    assert.throws(() => requireBuildPath("目录", bad), /目录（.*）带着空白、引号/);
  }
});

test("负载照主包的压：没压就不压，压了就同一种、同一级", () => {
  assert.equal(payloadMacro("", ""), "w.ufdio");
  assert.equal(payloadMacro("gzip", "9"), "w9.gzdio");
  assert.equal(payloadMacro("zstd", "19"), "w19.zstdio");
  assert.equal(payloadMacro("xz", ""), "w.xzdio");
  assert.equal(payloadMacro("gzip", "9T4"), "w.gzdio");
  assert.throws(() => payloadMacro("lzma", "6"), /不认识的负载压缩方式/);
});

test("%install：把主包的负载取到构建根下，删掉该去掉的，再放上该加的", () => {
  const sourceMacros = { [HOST_PROGRAM]: "se_added_0", [TUI_PROGRAM]: "se_added_1" };
  const lines = repackInstallLines("main_rpm", { additions: ADDITIONS, sourceMacros });
  assert.ok(lines.includes('rpm2cpio "%{main_rpm}" | cpio -idm --quiet --no-absolute-filenames'));
  for (const removed of [
    "./usr/share/applications",
    "./usr/share/icons/hicolor",
    `.${UPDATE_POLICY_FILE}`,
    `.${MAIN_PROGRAM}`,
    `.${CLI_PROGRAM}`,
    `.${TERMINAL_EXCLUDED_PLUGIN_DIRS[0].replace(/\/$/, "")}`,
  ]) {
    assert.ok(lines.includes(`rm -rf -- "${removed}"`), removed);
  }
  const at = (pattern) => lines.findIndex((one) => pattern.test(one));
  assert.ok(lines.indexOf('cd "$RPM_BUILD_ROOT"') < at(/rpm2cpio/));
  assert.ok(lines.includes(`install -m 0755 -- "%{se_added_0}" ".${HOST_PROGRAM}"`));
  assert.ok(lines.includes(`install -m 0755 -- "%{se_added_1}" ".${TUI_PROGRAM}"`));
  assert.ok(lines.includes('ln -s -- "stabledge-tui" "./usr/bin/stabledge"'));
  assert.ok(lines.includes(`printf '%%s' 'rpm' > ".${PACKAGE_KIND_FILE}"`));
  assert.ok(lines.includes(`chmod 0644 ".${PACKAGE_KIND_FILE}"`));
  // 先删后加：/usr/bin/stabledge 在图形包里是命令行小程序，删掉以后才放软链。
  assert.ok(at(/^rm -rf -- "\.\/usr\/bin\/stabledge"$/) < at(/^ln -s/));
  assert.throws(
    () => repackInstallLines("m", { removeRoots: ["/usr/share/a b/"] }),
    /要去掉的位置/,
  );
  assert.throws(
    () => repackInstallLines("m", { additions: ADDITIONS, sourceMacros: {} }),
    /没有给来源文件的宏/,
  );
  const odd = ADDITIONS.map((one) => (one.content ? { ...one, content: "a'b" } : one));
  assert.throws(() => repackInstallLines("m", { additions: odd, sourceMacros }), /写不进 spec/);
});

test("spec：头、依赖、冲突、文件清单、脚本段都在；脚本正文不进 spec", () => {
  const spec = rpmSpecText(terminalFacts(MAIN, ADDED), {
    installLines: INSTALL_LINES,
    scriptFiles: SCRIPT_FILES,
  });
  const lines = spec.split("\n");
  for (const wanted of [
    "%global __os_install_post %{nil}",
    "%global _binary_payload w9.gzdio",
    "%global _binary_filedigest_algorithm 8",
    `Name: ${TERMINAL_PKG_NAME}`,
    "Version: 0.4.6",
    "Release: 1",
    `Summary: ${TERMINAL_PKG_SUMMARY}`,
    "AutoReqProv: no",
    ...OWN_REQUIRES.map((name) => `Requires: ${name}`),
    ...OWN_RECOMMENDS.map((name) => `Recommends: ${name}`),
    "Conflicts: stabledge",
    "Line one, 100%% text.",
    "%defattr(-,root,root,-)",
    "%dir /usr/lib/stabledge",
    SANDBOX,
    HOST_PROGRAM,
    TUI_PROGRAM,
    "/usr/bin/stabledge",
    PACKAGE_KIND_FILE,
    "/usr/lib/stabledge/[[]Content_Types].xml",
    "%postun -p /bin/sh -f /work/scripts/postun",
  ]) {
    assert.ok(lines.includes(wanted), wanted);
  }
  assert.ok(lines.indexOf("%install") < lines.indexOf("%files"));
  assert.equal(lines[lines.indexOf("%install") + 1], INSTALL_LINES[0]);
  assert.ok(!spec.includes(POSTUN.body.trim()));
  assert.ok(!spec.includes("rpmlib("));
  assert.ok(!lines.includes("Recommends: default-fonts-ar"));
  assert.ok(!lines.includes("Requires: libgtk-3.so.0()(64bit)"));
  // /usr/bin/stabledge 去掉的是命令行小程序，又以软链加回来，不在这里查。
  for (const removed of REMOVED.filter((one) => one.path !== CLI_PROGRAM)) {
    assert.ok(!lines.includes(removed.path), removed.path);
  }
  assert.ok(spec.endsWith("\n"));

  const noScripts = rpmSpecText(terminalFacts(MAIN, ADDED), { installLines: [], scriptFiles: {} });
  assert.doesNotMatch(noScripts, /%postun/);
  const badFile = { POSTUN: { file: "/work dir/postun", interpreter: "" } };
  assert.throws(
    () => rpmSpecText(terminalFacts(MAIN, ADDED), { installLines: [], scriptFiles: badFile }),
    /放脚本正文的文件/,
  );
});

test("比两个包里的条目：目录只比权限和属主，文件还比大小和摘要", () => {
  assert.equal(describeRpmFile(KEPT[0]), "40755 root:root");
  assert.equal(describeRpmFile(KEPT[1]), "100755 root:root 5 字节 abc");
  assert.equal(
    describeRpmFile(ADDED.find((one) => one.mode === LINK_MODE)),
    "120777 root:root 13 字节 ",
  );
});
