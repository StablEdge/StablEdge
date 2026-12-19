import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { TAURI_DIR } from "./build-sandbox-launcher.mjs";
import {
  APP_VERSION_ENV,
  PROGRAM,
  PROGRAM_BUILDS,
  appVersionProblem,
  buildPlan,
  builtProblems,
  bundleSource,
  bundledFile,
  expectedVersionLine,
  featuresOf,
  parsePrograms,
  stagedProgram,
} from "./build-tui-client.mjs";
import {
  BIN_DIR,
  CLI_PROGRAM,
  HOST_PROGRAM,
  TUI_CLIENT_NAME,
  TUI_PROGRAM,
} from "./package-constants.mjs";
import { LINUX_PRODUCT, linuxProduct } from "./linux-product.mjs";
import { MAX_TUI_CLIENT_BYTES } from "./package-tui.mjs";

const REPO = path.resolve("/repo");
const VERSION = "0.4.6";
const ENV = { PATH: "/usr/bin", [APP_VERSION_ENV]: VERSION };
const after = (args, flag) => args[args.indexOf(flag) + 1];

test("三个程序各自怎么编：都按锁文件、只编那一个可执行文件、目标目录写明；宿主关掉默认 feature", () => {
  const expected = {
    [PROGRAM.CLI]: {
      manifest: ["tui", "Cargo.toml"],
      feature: "cli-bin",
      bin: "stabledge",
      dir: "tui-client",
    },
    [PROGRAM.TUI]: {
      manifest: ["tui", "Cargo.toml"],
      feature: "client-bin",
      bin: "stabledge-tui",
      dir: "tui-client",
    },
    [PROGRAM.HOST]: {
      manifest: ["src-tauri", "Cargo.toml"],
      feature: "terminal-host",
      bin: "stabledge-host",
      dir: "no-gui",
    },
  };
  assert.deepEqual(Object.keys(PROGRAM_BUILDS).sort(), Object.keys(expected).sort());
  for (const [program, want] of Object.entries(expected)) {
    const plan = buildPlan(REPO, ENV, program);
    assert.equal(plan.command, "cargo");
    assert.equal(plan.cwd, REPO);
    assert.equal(plan.args[0], "build");
    assert.ok(plan.args.includes("--locked") && plan.args.includes("--release"), program);
    assert.equal(after(plan.args, "--manifest-path"), path.join(REPO, ...want.manifest));
    assert.equal(plan.manifest, after(plan.args, "--manifest-path"));
    assert.equal(after(plan.args, "--features"), want.feature);
    assert.equal(after(plan.args, "--bin"), want.bin);
    assert.equal(plan.args.includes("--no-default-features"), program === PROGRAM.HOST, program);
    const targetDir = after(plan.args, "--target-dir");
    assert.equal(targetDir, path.join(REPO, "src-tauri", "target", want.dir));
    assert.equal(plan.product, path.join(targetDir, "release", want.bin));
    // 环境原样交给 cargo：版本就是经它到编译器手里的。
    assert.equal(plan.env, ENV);
    assert.equal(plan.version, VERSION);
  }
  assert.equal(buildPlan(REPO, {}, PROGRAM.TUI).version, "");
});

test("放的位置：src-tauri/binaries/<程序名>；图形包的打包配置只多装命令行小程序 /usr/bin/stabledge", () => {
  const installed = {
    [PROGRAM.CLI]: CLI_PROGRAM,
    [PROGRAM.TUI]: TUI_PROGRAM,
    [PROGRAM.HOST]: HOST_PROGRAM,
  };
  for (const [program, inPackage] of Object.entries(installed)) {
    const plan = buildPlan(REPO, ENV, program);
    assert.equal(plan.installed, inPackage);
    assert.equal(bundleSource(program), `binaries/${path.posix.basename(inPackage)}`);
    assert.equal(
      plan.destination,
      path.join(REPO, TAURI_DIR, "binaries", path.posix.basename(inPackage)),
    );
    assert.equal(stagedProgram(REPO, program), plan.destination);
  }
  assert.equal(TUI_PROGRAM, `${BIN_DIR}/${TUI_CLIENT_NAME}`);
  assert.deepEqual(bundledFile(), { [CLI_PROGRAM]: "binaries/stabledge" });
});

test("产品形态的 feature 只从产品表取：Me 的三个程序都多开 me，官方版不多开", () => {
  const official = linuxProduct(LINUX_PRODUCT.OFFICIAL);
  const me = linuxProduct(LINUX_PRODUCT.ME);
  for (const program of Object.values(PROGRAM)) {
    const own = PROGRAM_BUILDS[program].feature;
    assert.equal(featuresOf(program, official), own, program);
    assert.equal(featuresOf(program, me), [own, ...me.cargoFeatures].join(","), program);
    const plan = buildPlan(REPO, ENV, program, me);
    assert.equal(after(plan.args, "--features"), `${own},me`, program);
  }
});

test("命令行：至少给一个，都得认识，不许重复", () => {
  assert.deepEqual(parsePrograms(["cli"]), ["cli"]);
  assert.deepEqual(parsePrograms(["tui", "host", "cli"]), ["tui", "host", "cli"]);
  assert.throws(() => parsePrograms([]), /没说编哪个/);
  assert.throws(() => parsePrograms(["cli", "desktop"]), /不认识：desktop/);
  assert.throws(() => parsePrograms(["toString"]), /不认识/);
  assert.throws(() => parsePrograms(["tui", "tui"]), /给重了/);
});

test("编完查哪一套：小程序和客户端查链的库和大小，宿主只查链的库", () => {
  const gui = ["libgtk-3.so.0", "libc.so.6"];
  const big = MAX_TUI_CLIENT_BYTES + 1;
  for (const program of [PROGRAM.CLI, PROGRAM.TUI]) {
    const plan = buildPlan(REPO, ENV, program);
    assert.deepEqual(builtProblems(plan, { bytes: 1, libraries: ["libc.so.6"] }), [], program);
    assert.equal(builtProblems(plan, { bytes: big, libraries: ["libc.so.6"] }).length, 1, program);
    assert.equal(builtProblems(plan, { bytes: 1, libraries: gui }).length, 1, program);
  }
  const host = buildPlan(REPO, ENV, PROGRAM.HOST);
  assert.deepEqual(builtProblems(host, { bytes: big, libraries: ["libdbus-1.so.3"] }), []);
  assert.equal(builtProblems(host, { bytes: 1, libraries: gui }).length, 1);
});

test("版本：没给、给了空的、不是三段数字都不能编；给对了就是各自 --version 该打出的那一行", () => {
  assert.equal(appVersionProblem(VERSION), null);
  for (const missing of [undefined, ""]) {
    assert.match(appVersionProblem(missing), /^没有 STABLEDGE_APP_VERSION/);
  }
  for (const bad of ["0.4", "0.4.5-rc1", "0.4.5.1", "v0.4.5", " 0.4.5"]) {
    assert.match(appVersionProblem(bad), /^STABLEDGE_APP_VERSION 不能用：版本号/, bad);
  }
  assert.equal(expectedVersionLine(PROGRAM.TUI, VERSION), "stabledge-tui 0.4.6");
  assert.equal(expectedVersionLine(PROGRAM.CLI, VERSION), "stabledge 0.4.6");
  assert.equal(expectedVersionLine(PROGRAM.HOST, VERSION), "stabledge-host 0.4.6");
});
