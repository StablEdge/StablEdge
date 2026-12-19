import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PYTHON_OFFICE_LIBS } from "../check-python-office-libs.mjs";
import {
  LOCK_PATH,
  PrepareError,
  assertSupportedPlatform,
  blockingEntries,
  buildPlan,
  buildTarArgs,
  dirSize,
  fillTemplate,
  inspectTargetDir,
  parseCliArgs,
  pipInstallArgs,
  relocateScripts,
  relocateShebang,
  resolveArchKey,
  resolveDownload,
  run,
  scriptPointsInto,
  sha256File,
  sha256Matches,
  validateLock,
  versionOutputMatches,
} from "./prepare-runtimes.mjs";
import {
  EXIT,
  MIRROR_ENV,
  RELOCATABLE_HEADER,
  RG_EXE,
  RG_LICENSE_FILES,
  RUNTIME_NAMES,
} from "./runtimes-constants.mjs";

const ARCH = "x86_64";
const ALL = { runtimes: RUNTIME_NAMES, arch: ARCH };
// 仅为测试拼地址用的占位值，不是任何真实发布。
const FAKE = {
  python: { version: "3.12.99", release: "20990101" },
  node: { version: "22.99.0" },
  ripgrep: { version: "99.0.0" },
};
const FAKE_SHA = "a".repeat(64);
const PREFIX = "/opt/res/python";
const REQUIRED_TAR_FLAGS = [
  "--extract",
  "--no-same-owner",
  "--preserve-permissions",
  "--skip-old-files",
];
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function repoLock() {
  return JSON.parse(fs.readFileSync(LOCK_PATH, "utf-8"));
}

function filledLock() {
  const lock = repoLock();
  for (const [name, fields] of Object.entries(FAKE)) {
    Object.assign(lock.runtimes[name], fields);
    lock.runtimes[name].archs[ARCH].sha256 = FAKE_SHA;
  }
  return lock;
}

function blankLock() {
  const lock = filledLock();
  for (const [name, fields] of Object.entries(FAKE)) {
    for (const key of Object.keys(fields)) lock.runtimes[name][key] = "";
    lock.runtimes[name].archs[ARCH].sha256 = "";
  }
  return lock;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prepare-runtimes-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function assertCode(code) {
  return (err) => err instanceof PrepareError && err.code === code;
}

test("仓库锁文件结构完整：三样都按架构留了位置，填上占位值即通过校验", () => {
  const lock = repoLock();
  for (const name of RUNTIME_NAMES) {
    assert.ok(lock.runtimes[name].archs[ARCH].target, `${name} 缺 ${ARCH}.target`);
  }
  assert.deepEqual(validateLock(filledLock(), ALL), []);
});

test("版本、release、sha256 为空时逐项指出", () => {
  assert.deepEqual(validateLock(blankLock(), ALL).sort(), [
    "node.archs.x86_64.sha256",
    "node.version",
    "python.archs.x86_64.sha256",
    "python.release",
    "python.version",
    "ripgrep.archs.x86_64.sha256",
    "ripgrep.version",
  ]);
});

test("只校验本次要准备的运行时", () => {
  const lock = blankLock();
  lock.runtimes.node = filledLock().runtimes.node;
  assert.deepEqual(validateLock(lock, { runtimes: ["node"], arch: ARCH }), []);
});

test("版本系列不符、sha256 格式不对、缺架构、schema 不对都报错", () => {
  const lock = filledLock();
  lock.runtimes.python.version = "3.13.0";
  lock.runtimes.node.archs[ARCH].sha256 = "xyz";
  const problems = validateLock(lock, ALL);
  assert.ok(problems.some((p) => p.startsWith("python.version")));
  assert.ok(problems.some((p) => p.startsWith("node.archs.x86_64.sha256")));
  assert.deepEqual(validateLock(filledLock(), { runtimes: ["ripgrep"], arch: "aarch64" }), [
    "ripgrep.archs.aarch64",
  ]);
  const wrongSchema = validateLock({ ...filledLock(), schemaVersion: 2 }, ALL);
  assert.ok(wrongSchema[0].startsWith("schemaVersion"));
  assert.equal(validateLock(null, ALL).length, 1);
});

test("默认下载地址按锁文件模板拼接，文件名里的 + 在 URL 中编码", () => {
  const lock = filledLock();
  const python = resolveDownload("python", lock.runtimes.python, ARCH, {});
  assert.equal(
    python.file,
    "cpython-3.12.99+20990101-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
  );
  assert.equal(
    python.url,
    "https://github.com/astral-sh/python-build-standalone/releases/download/20990101/" +
      "cpython-3.12.99%2B20990101-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
  );
  assert.equal(python.overridden, false);
  const node = resolveDownload("node", lock.runtimes.node, ARCH, {});
  assert.equal(node.url, "https://nodejs.org/dist/v22.99.0/node-v22.99.0-linux-x64.tar.xz");
  const rg = resolveDownload("ripgrep", lock.runtimes.ripgrep, ARCH, {});
  assert.equal(
    rg.url,
    "https://github.com/BurntSushi/ripgrep/releases/download/99.0.0/" +
      "ripgrep-99.0.0-x86_64-unknown-linux-musl.tar.gz",
  );
  // 程序和它的许可文件一起解：锁文件里列的成员要和常量里的清单对得上。
  assert.deepEqual(
    rg.members,
    [RG_EXE, ...RG_LICENSE_FILES].map((file) => `ripgrep-99.0.0-x86_64-unknown-linux-musl/${file}`),
  );
  assert.equal(rg.sha256, FAKE_SHA);
});

test("镜像环境变量逐项覆盖前缀，去掉末尾斜杠，空值不生效", () => {
  const lock = filledLock();
  const env = { [MIRROR_ENV.node]: "https://mirror.example/node//", [MIRROR_ENV.python]: "  " };
  const node = resolveDownload("node", lock.runtimes.node, ARCH, env);
  assert.equal(node.url, "https://mirror.example/node/v22.99.0/node-v22.99.0-linux-x64.tar.xz");
  assert.equal(node.overridden, true);
  assert.equal(node.mirrorEnv, MIRROR_ENV.node);
  const python = resolveDownload("python", lock.runtimes.python, ARCH, env);
  assert.equal(python.overridden, false);
  const rg = resolveDownload("ripgrep", lock.runtimes.ripgrep, ARCH, env);
  assert.equal(rg.overridden, false);
});

test("模板占位符没有值时报锁文件错误", () => {
  assert.equal(fillTemplate("a-{x}", { x: "1" }), "a-1");
  assert.throws(() => fillTemplate("a-{y}", { x: "1" }), assertCode(EXIT.LOCK_INVALID));
  assert.throws(() => fillTemplate("a-{x}", { x: " " }), assertCode(EXIT.LOCK_INVALID));
});

test("sha256 比对忽略大小写，格式不对一律不匹配", async (t) => {
  assert.equal(sha256Matches(ABC_SHA256.toUpperCase(), ABC_SHA256), true);
  assert.equal(sha256Matches(ABC_SHA256, FAKE_SHA), false);
  assert.equal(sha256Matches("", ""), false);
  assert.equal(sha256Matches(undefined, ABC_SHA256), false);
  const file = path.join(tempDir(t), "abc.bin");
  fs.writeFileSync(file, "abc");
  assert.equal(await sha256File(file), ABC_SHA256);
});

test("目标目录判定：不存在或只有 README.md 视为空，其余条目都挡住", (t) => {
  assert.deepEqual(blockingEntries(["README.md"]), []);
  assert.deepEqual(blockingEntries(["z", "README.md", ".keep"]), [".keep", "z"]);
  const root = tempDir(t);
  assert.deepEqual(inspectTargetDir(path.join(root, "missing")), []);
  fs.writeFileSync(path.join(root, "README.md"), "x");
  assert.deepEqual(inspectTargetDir(root), []);
  fs.mkdirSync(path.join(root, "bin"));
  assert.deepEqual(inspectTargetDir(root), ["bin"]);
});

test("首行指向安装目录的脚本改成可重定位写法，正文保留", () => {
  const body = "import sys\nsys.exit(0)\n";
  const out = relocateShebang(`#!${PREFIX}/bin/python3.12\n${body}`, [PREFIX]);
  assert.equal(out, `${RELOCATABLE_HEADER}\n${body}`);
  assert.equal(relocateShebang(out, [PREFIX]), null, "改写结果不应再被识别为待改写");
  assert.equal(relocateShebang(`#!${PREFIX}/bin/python3`, [`${PREFIX}/`]), RELOCATABLE_HEADER);
});

test("pip 的 /bin/sh 包装写法同样识别并改写", () => {
  const wrapper = `#!/bin/sh\n'''exec' "${PREFIX}/bin/python3.12" "$0" "$@"\n' '''\nimport x\n`;
  assert.equal(scriptPointsInto(wrapper, [PREFIX]), true);
  assert.equal(relocateShebang(wrapper, [PREFIX]), `${RELOCATABLE_HEADER}\nimport x\n`);
});

test("不指向安装目录、带参数、前缀只是名字相近的首行都不改", () => {
  assert.equal(relocateShebang("#!/usr/bin/python3\nx\n", [PREFIX]), null);
  assert.equal(relocateShebang("#!/usr/bin/env python3\nx\n", [PREFIX]), null);
  assert.equal(relocateShebang(`#!${PREFIX}2/bin/python3\nx\n`, [PREFIX]), null);
  assert.equal(relocateShebang(`#!${PREFIX}/bin/python3 -E\nx\n`, [PREFIX]), null);
  assert.equal(relocateShebang("plain text\n", [PREFIX]), null);
});

test("relocateScripts 只改文本脚本，跳过二进制、符号链接，带参数的记为残留", (t) => {
  const bin = tempDir(t);
  const target = path.join(bin, "pdfplumber");
  const other = path.join(bin, "foreign");
  const binary = path.join(bin, "python3.12");
  const withArgs = path.join(bin, "flagged");
  fs.writeFileSync(target, `#!${PREFIX}/bin/python3.12\nimport x\n`);
  fs.writeFileSync(other, "#!/usr/bin/env python3\nimport y\n");
  const elfLike = [Buffer.from(`#!${PREFIX}/bin/python3\n`), Buffer.from([0, 1])];
  fs.writeFileSync(binary, Buffer.concat(elfLike));
  fs.writeFileSync(withArgs, `#!${PREFIX}/bin/python3 -E\nimport z\n`);
  let linked = true;
  try {
    fs.symlinkSync("pdfplumber", path.join(bin, "link"));
  } catch {
    linked = false; // Windows 无创建符号链接权限时跳过这一项
  }
  const binaryBefore = fs.readFileSync(binary);
  const { rewritten, leftover } = relocateScripts(bin, [PREFIX]);
  assert.deepEqual(rewritten, [target]);
  assert.deepEqual(leftover, [withArgs]);
  assert.equal(fs.readFileSync(target, "utf-8"), `${RELOCATABLE_HEADER}\nimport x\n`);
  assert.equal(fs.readFileSync(other, "utf-8"), "#!/usr/bin/env python3\nimport y\n");
  assert.deepEqual(fs.readFileSync(binary), binaryBefore);
  if (linked) assert.equal(fs.lstatSync(path.join(bin, "link")).isSymbolicLink(), true);
});

test("命令行参数：缺省三样、--only 限定、非法值与未知参数报用法错误", () => {
  const defaults = parseCliArgs([]);
  assert.deepEqual(defaults.runtimes, RUNTIME_NAMES);
  assert.equal(defaults.dryRun, false);
  assert.equal(defaults.cacheDir, null);
  const only = parseCliArgs(["--only", "node", "--dry-run", "--cache-dir", "/c"]);
  assert.deepEqual(only.runtimes, ["node"]);
  assert.equal(only.dryRun, true);
  assert.equal(only.cacheDir, "/c");
  assert.throws(() => parseCliArgs(["--only", "git"]), assertCode(EXIT.USAGE));
  assert.throws(() => parseCliArgs(["--force"]), assertCode(EXIT.USAGE));
  assert.throws(() => parseCliArgs(["--cache-dir", ""]), assertCode(EXIT.USAGE));
});

test("非 Linux 平台、未知架构直接拒绝", () => {
  assert.doesNotThrow(() => assertSupportedPlatform("linux"));
  assert.throws(() => assertSupportedPlatform("win32"), assertCode(EXIT.UNSUPPORTED_PLATFORM));
  assert.equal(resolveArchKey("x64"), "x86_64");
  assert.equal(resolveArchKey("arm64"), "aarch64");
  assert.throws(() => resolveArchKey("ia32"), assertCode(EXIT.UNSUPPORTED_PLATFORM));
});

test("tar 参数保住链接与权限、不覆盖已有文件，ripgrep 只解出 rg 和许可文件并放到 linux/ripgrep", () => {
  const args = buildTarArgs("/c/a.tar.gz", "/r/python", 1, []);
  for (const flag of REQUIRED_TAR_FLAGS) {
    assert.ok(args.includes(flag), flag);
  }
  assert.ok(args.includes("--strip-components=1"));
  const resources = path.join(path.sep, "res");
  const planOptions = { ...ALL, env: {}, resourcesDir: resources, cacheDir: "/c" };
  const plan = buildPlan(filledLock(), planOptions);
  const rg = plan.find((step) => step.name === "ripgrep");
  assert.equal(rg.targetDir, path.join(resources, "linux", "ripgrep"));
  const memberPrefix = "ripgrep-99.0.0-x86_64-unknown-linux-musl/";
  assert.deepEqual(
    rg.tarArgs.filter((arg) => arg.startsWith(memberPrefix)),
    [RG_EXE, ...RG_LICENSE_FILES].map((file) => `${memberPrefix}${file}`),
  );
  assert.equal(plan.find((step) => step.name === "node").targetDir, path.join(resources, "node"));
});

test("pip 只按锁清单装、必须对上哈希、不现编源码包；命令里不列库名，不带任何源地址", () => {
  const args = pipInstallArgs("/s/python-libs.lock.txt");
  assert.deepEqual(args.slice(-2), ["--requirement", "/s/python-libs.lock.txt"]);
  assert.ok(args.includes("--require-hashes"));
  assert.ok(args.includes("--only-binary=:all:"));
  for (const lib of PYTHON_OFFICE_LIBS) assert.ok(!args.includes(lib.pip), lib.pip);
  assert.ok(!args.some((arg) => arg.includes("index") || arg.includes("://")));
});

test("版本输出按整词比对", () => {
  assert.equal(versionOutputMatches("Python 3.12.10\n", "3.12.10"), true);
  assert.equal(versionOutputMatches("Python 3.12.10", "3.12.1"), false);
  assert.equal(versionOutputMatches("v22.99.0", "22.99.0"), true);
  assert.equal(versionOutputMatches("ripgrep 99.0.0\n\nfeatures:+pcre2", "99.0.0"), true);
  assert.equal(versionOutputMatches("", "1"), false);
});

test("dirSize 汇总文件大小", (t) => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, "a"));
  fs.writeFileSync(path.join(root, "a", "x"), "12345");
  fs.writeFileSync(path.join(root, "y"), "123");
  assert.equal(dirSize(root), 8);
});

test("run：非 Linux 拒绝；dry-run 不下载不建缓存；锁文件空或目录非空分别报错", async (t) => {
  const root = tempDir(t);
  const lockPath = path.join(root, "lock.json");
  const resourcesDir = path.join(root, "res");
  const cacheDir = path.join(root, "cache");
  const linux = { platform: "linux", arch: "x64", env: {}, lockPath };
  fs.writeFileSync(lockPath, JSON.stringify(filledLock()));
  const argv = ["--dry-run", "--resources-dir", resourcesDir, "--cache-dir", cacheDir];

  const windows = { ...linux, platform: "win32" };
  await assert.rejects(run(argv, windows), assertCode(EXIT.UNSUPPORTED_PLATFORM));
  assert.equal(await run(argv, linux), EXIT.OK);
  assert.equal(fs.existsSync(cacheDir), false);
  assert.equal(fs.existsSync(resourcesDir), false);

  fs.mkdirSync(path.join(resourcesDir, "node"), { recursive: true });
  fs.writeFileSync(path.join(resourcesDir, "node", "README.md"), "x");
  assert.equal(await run(argv, linux), EXIT.OK);
  fs.writeFileSync(path.join(resourcesDir, "node", "leftover"), "x");
  await assert.rejects(run(argv, linux), assertCode(EXIT.TARGET_NOT_EMPTY));
  assert.equal(await run([...argv, "--only", "python"], linux), EXIT.OK);

  fs.writeFileSync(lockPath, JSON.stringify(blankLock()));
  await assert.rejects(run(argv, linux), (err) => {
    return err.code === EXIT.LOCK_INVALID && err.message.includes("python.release");
  });
});
