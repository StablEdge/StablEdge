/**
 * 真起 rpmbuild 的测试：先打一个假的图形包（几个小文件），再从它改出纯终端包。
 * 没有 rpm、rpmbuild 的机器上跳过（Windows、没装 rpm 工具的开发机）；出包镜像里有，门禁在那里跑。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CLI_PROGRAM,
  DESKTOP_ENTRY_FILE,
  HOST_PROGRAM,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  PACKAGE_KIND_FILE,
  PKG_KIND,
  PKG_NAME,
  PKG_SUMMARY,
  SEPLUGIN_MIME_FILE,
  TOOL,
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
import { rpmFileName, rpmSpecText } from "./terminal-rpm-spec.mjs";
import { buildTerminalRpm, readRpm } from "./terminal-rpm.mjs";

const RPMBUILD = "rpmbuild";
// rpm2cpio 没有 --version（不带参数是等标准输入），所以问 shell 这个命令在不在；没有 sh 的机器（Windows）也算没有。
const HAS_TOOLS = [TOOL.RPM, RPMBUILD, "rpm2cpio", "cpio"].every(
  (tool) => spawnSync("sh", ["-c", 'command -v "$1"', "sh", tool]).status === 0,
);
const SKIP = HAS_TOOLS ? false : "这台机器没有 rpm、rpmbuild、rpm2cpio、cpio";
const SOURCE_MACRO = "test_source_tree";
const ICON = "/usr/share/icons/hicolor/32x32/apps/stabledge.png";
const ODD_FILE = `${INSTALL_PREFIX}/docx/[Content_Types].xml`;
const POSTUN_BODY =
  'if [ "$1" -eq 0 ]; then\n  rm -rf /usr/lib/stabledge-test-never-there\nfi\nexit 0';
const SANDBOX = "/usr/bin/stabledge-sandbox";
const REMOVED = [
  MAIN_PROGRAM,
  CLI_PROGRAM,
  `${TERMINAL_EXCLUDED_PLUGIN_DIRS[0]}plugin.json`,
  DESKTOP_ENTRY_FILE,
  ICON,
  SEPLUGIN_MIME_FILE,
  UPDATE_HELPER_PROGRAM,
  UPDATE_POLICY_FILE,
];
const KEPT = [SANDBOX, ODD_FILE, `${INSTALL_PREFIX}/100%.txt`, `${INSTALL_PREFIX}/empty`];
const PROGRAMS = [SANDBOX, MAIN_PROGRAM, CLI_PROGRAM, UPDATE_HELPER_PROGRAM];
const ADDED_BODIES = { [HOST_PROGRAM]: "fake host\n", [TUI_PROGRAM]: "fake tui client\n" };
const ADDED = [HOST_PROGRAM, TUI_PROGRAM, "/usr/bin/stabledge", PACKAGE_KIND_FILE];

/** 另编的两个程序（假的）放到 dir/bin，返回 { 包里的路径: 磁盘上的文件 }。 */
function writePrograms(dir) {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  return Object.fromEntries(
    Object.entries(ADDED_BODIES).map(([program, body]) => {
      const file = path.join(bin, path.basename(program));
      fs.writeFileSync(file, body);
      return [program, file];
    }),
  );
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function tool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf-8" });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-rpm-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTree(root) {
  for (const file of [...KEPT, ...REMOVED]) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.endsWith("empty") ? "" : `content of ${file}\n`);
    fs.chmodSync(target, PROGRAMS.includes(file) ? 0o755 : 0o644);
  }
}

/** 打一个假主包；overrides 盖掉 spec 用的各项。返回包文件。 */
function buildMain(dir, overrides = {}) {
  const tree = path.join(dir, "tree");
  writeTree(tree);
  const file = (filePath, mode) => ({ path: filePath, mode });
  const facts = {
    name: PKG_NAME,
    version: "0.4.6",
    release: "1",
    arch: tool(TOOL.RPM, ["--eval", "%{_arch}"]).trim(),
    summary: PKG_SUMMARY,
    license: "LicenseRef-Proprietary",
    url: "https://stabledge.com",
    payloadCompressor: "",
    payloadFlags: "",
    digestAlgo: "8",
    description: "Fake package, 100% for tests.\nSecond line.",
    requires: ["/bin/sh"],
    recommends: ["no-such-font-package", "xorg-x11-server-Xvfb"],
    conflicts: [],
    files: [
      file(INSTALL_PREFIX, 0o040755),
      ...[...KEPT, ...REMOVED].map((filePath) => file(filePath, 0o100644)),
    ],
    ...overrides,
  };
  const work = path.join(dir, "main-work");
  const outDir = path.join(dir, "main");
  const postun = path.join(work, "postun");
  fs.mkdirSync(path.join(work, "top"), { recursive: true });
  fs.writeFileSync(postun, POSTUN_BODY);
  const specFile = path.join(work, "main.spec");
  const installLines = [
    'rm -rf "$RPM_BUILD_ROOT"',
    'mkdir -p "$RPM_BUILD_ROOT"',
    `cp -a "%{${SOURCE_MACRO}}/." "$RPM_BUILD_ROOT/"`,
  ];
  const scriptFiles = { POSTUN: { file: postun, interpreter: "/bin/sh" } };
  fs.writeFileSync(specFile, rpmSpecText(facts, { installLines, scriptFiles }));
  const defines = {
    _topdir: path.join(work, "top"),
    _rpmdir: outDir,
    _rpmfilename: "%%{NAME}-%%{VERSION}-%%{RELEASE}.%%{ARCH}.rpm",
    [SOURCE_MACRO]: tree,
  };
  const args = ["-bb", specFile, "--buildroot", path.join(work, "root")];
  for (const [name, value] of Object.entries(defines)) args.push("--define", `${name} ${value}`);
  tool(RPMBUILD, args);
  return path.join(outDir, rpmFileName(facts));
}

const byPath = (files) => Object.fromEntries(files.map((file) => [file.path, file]));

test(
  "改包：去掉该去掉的、加上宿主客户端软链和标记，别的逐项相同，脚本照搬，包名、依赖、冲突换成纯终端包的",
  { skip: SKIP },
  (t) => {
    const dir = tempDir(t);
    const mainFile = buildMain(dir);
    const main = readRpm(mainFile);
    const outDir = path.join(dir, "terminal");
    const done = buildTerminalRpm({ mainRpm: mainFile, outDir, programs: writePrograms(dir) });
    const built = readRpm(done.file);

    assert.equal(path.basename(done.file), rpmFileName({ ...main.info, name: TERMINAL_PKG_NAME }));
    // 工作目录建在放新包的目录底下，做完要删干净。
    assert.deepEqual(fs.readdirSync(outDir), [path.basename(done.file)]);
    assert.deepEqual(done.removed.map((file) => file.path).sort(), [...REMOVED].sort());
    assert.deepEqual(done.added.map((file) => file.path).sort(), [...ADDED].sort());
    assert.equal(done.kept, built.files.length);

    assert.deepEqual(
      built.files.map((file) => file.path).sort(),
      [INSTALL_PREFIX, ...KEPT, ...ADDED].sort(),
    );
    const before = byPath(main.files);
    const after = byPath(built.files);
    for (const kept of [INSTALL_PREFIX, ...KEPT]) assert.deepEqual(after[kept], before[kept], kept);
    assert.equal(before[SANDBOX].mode, 0o100755);
    for (const [program, body] of Object.entries(ADDED_BODIES)) {
      assert.deepEqual(
        [after[program].mode, after[program].size, after[program].digest],
        [0o100755, Buffer.byteLength(body), sha256(body)],
        program,
      );
    }
    assert.deepEqual(
      [
        after[PACKAGE_KIND_FILE].mode,
        after[PACKAGE_KIND_FILE].size,
        after[PACKAGE_KIND_FILE].digest,
      ],
      [0o100644, 3, sha256(PKG_KIND.RPM)],
    );
    assert.deepEqual(
      [after["/usr/bin/stabledge"].mode, after["/usr/bin/stabledge"].size],
      [0o120777, "stabledge-tui".length],
    );

    assert.equal(built.info.name, TERMINAL_PKG_NAME);
    assert.equal(built.info.summary, TERMINAL_PKG_SUMMARY);
    for (const same of ["version", "release", "arch", "epoch", "license", "url", "description"]) {
      assert.equal(built.info[same], main.info[same], same);
    }
    // rpmbuild 另会给脚本的解释器和 rpmlib 能力加几条，只查自己登记的都在。
    for (const name of TERMINAL_DEPENDS[PKG_KIND.RPM])
      assert.ok(built.requires.includes(name), name);
    // 主包推荐的不带过来，新包里只有纯终端包自己登记的。
    assert.deepEqual(built.recommends, TERMINAL_RECOMMENDS[PKG_KIND.RPM]);
    assert.deepEqual(built.refusedRelations, { Conflicts: [PKG_NAME], Obsoletes: [] });
    assert.deepEqual(Object.keys(built.scripts), ["POSTUN"]);
    assert.equal(built.scripts.POSTUN.body.trimEnd(), POSTUN_BODY);
    assert.equal(built.scripts.POSTUN.interpreter, "/bin/sh");
    assert.deepEqual(built.unsupportedScripts, []);
  },
);

test("改包：压过的主包照同一种压法重压", { skip: SKIP }, (t) => {
  const dir = tempDir(t);
  const mainFile = buildMain(dir, { payloadCompressor: "gzip", payloadFlags: "9" });
  const done = buildTerminalRpm({
    mainRpm: mainFile,
    outDir: path.join(dir, "terminal"),
    programs: writePrograms(dir),
  });
  const { info } = readRpm(done.file);
  assert.equal(info.payloadCompressor, "gzip");
  assert.equal(info.payloadFlags, "9");
});

test(
  "改包：主包自己声明了冲突、不像图形包、给的程序不对，都不改，也不留下文件",
  { skip: SKIP },
  (t) => {
    const dir = tempDir(t);
    const outDir = path.join(dir, "terminal");
    const programs = writePrograms(dir);
    const declared = buildMain(dir, { conflicts: ["old-stabledge"] });
    assert.throws(
      () => buildTerminalRpm({ mainRpm: declared, outDir, programs }),
      /主包自己声明了 Conflicts/,
    );
    const other = buildMain(path.join(dir, "other"), { name: "other" });
    assert.throws(() => buildTerminalRpm({ mainRpm: other, outDir, programs }), /包名是 "other"/);
    const plain = buildMain(path.join(dir, "plain"));
    assert.throws(
      () =>
        buildTerminalRpm({
          mainRpm: plain,
          outDir,
          programs: { [HOST_PROGRAM]: programs[HOST_PROGRAM] },
        }),
      /缺 \/usr\/bin\/stabledge-tui/,
    );
    assert.equal(fs.existsSync(outDir), false);
    assert.throws(
      () => buildTerminalRpm({ mainRpm: declared, outDir: path.join(dir, "a b"), programs }),
      /放新包的目录.*带着空白/,
    );
  },
);
