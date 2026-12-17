import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  LAUNCHER_BUNDLE_SOURCE,
  LAUNCHER_CRATE,
  LAUNCHER_NAME,
  LAUNCHER_PROTO_SOURCE,
  REQUIRED_PROTO_SOURCE,
  STATIC_RUSTFLAG,
  TARGET_TRIPLE,
  TAURI_DIR,
  buildPlan,
  expectedVersionLine,
  rustU32Constant,
} from "./build-sandbox-launcher.mjs";
import { bundledFile as cliFile } from "./build-tui-client.mjs";
import {
  BIN_DIR,
  CLI_PROGRAM,
  PKG_KIND,
  SANDBOX_PROGRAM,
  STATIC_PROGRAMS,
} from "./package-constants.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const RELEASE_CONFIG_URL = new URL(`${TAURI_DIR}/tauri.linux-release.conf.json`, REPO_ROOT_URL);
const LAUNCHER_MANIFEST_URL = new URL(`${LAUNCHER_CRATE}/Cargo.toml`, REPO_ROOT_URL);
const REPO = path.resolve("/repo");

test("构建命令：按锁文件、指定目标和目标目录；静态链接选项接在环境里已有的后面，不丢也不重复设", () => {
  const plan = buildPlan(REPO, { PATH: "/usr/bin" });
  const crateDir = path.join(REPO, "src-tauri", "sandbox-launcher");
  assert.equal(plan.cwd, crateDir);
  assert.ok(plan.args.includes("--locked") && plan.args.includes("--release"));
  assert.equal(plan.args[plan.args.indexOf("--target") + 1], TARGET_TRIPLE);
  const targetDir = plan.args[plan.args.indexOf("--target-dir") + 1];
  assert.equal(targetDir, path.join(crateDir, "target"));
  assert.equal(plan.product, path.join(targetDir, TARGET_TRIPLE, "release", LAUNCHER_NAME));
  assert.equal(plan.env.RUSTFLAGS, STATIC_RUSTFLAG);
  assert.equal(plan.env.PATH, "/usr/bin");
  const kept = buildPlan(REPO, { RUSTFLAGS: "-C debuginfo=0" });
  assert.equal(kept.env.RUSTFLAGS, `-C debuginfo=0 ${STATIC_RUSTFLAG}`);
});

test("产物放的位置就是打包配置取它的位置：deb、rpm 都把它装成 /usr/bin/stabledge-sandbox", () => {
  const plan = buildPlan(REPO, {});
  assert.equal(plan.destination, path.join(REPO, TAURI_DIR, "binaries", LAUNCHER_NAME));
  assert.equal(SANDBOX_PROGRAM, `${BIN_DIR}/${LAUNCHER_NAME}`);
  assert.deepEqual(STATIC_PROGRAMS, [SANDBOX_PROGRAM]);
  const { linux } = JSON.parse(readFileSync(RELEASE_CONFIG_URL, "utf8")).bundle;
  // 这份配置给图形包多装的就是这两个程序：启动器，和命令行小程序 /usr/bin/stabledge（Q-321 甲，
  // build-tui-client.mjs cli 编出来放在那）。终端版客户端和宿主不在这里：图形包不带它们（Q-296）。
  const expected = {
    [SANDBOX_PROGRAM]: LAUNCHER_BUNDLE_SOURCE,
    [CLI_PROGRAM]: "binaries/stabledge",
  };
  assert.deepEqual(cliFile(), { [CLI_PROGRAM]: "binaries/stabledge" });
  for (const kind of Object.values(PKG_KIND)) {
    assert.deepEqual(linux[kind].files, expected, kind);
  }
});

test("版本行：取 crate 清单里 [package] 的版本；仓库里那份读得出来，读不出时报错", () => {
  assert.equal(
    expectedVersionLine('[package]\nname = "stabledge-sandbox"\nversion = "1.2.3"\n'),
    "stabledge-sandbox 1.2.3",
  );
  assert.match(
    expectedVersionLine(readFileSync(LAUNCHER_MANIFEST_URL, "utf8")),
    /^stabledge-sandbox \d+\.\d+\.\d+$/,
  );
  assert.throws(() => expectedVersionLine('[package]\nname = "x"\n'), /读不出版本号/);
});

test("接口代数：仓库里启动器报的数和宿主要求的数都读得出来，启动器的不低于宿主要求的", () => {
  // 读不出来（文件挪了、常量改名或改了写法）会在这里抛错，这条测试就不过。
  const read = ({ file, name }) =>
    rustU32Constant(readFileSync(new URL(file, REPO_ROOT_URL), "utf8"), name);
  const [reported, required] = [read(LAUNCHER_PROTO_SOURCE), read(REQUIRED_PROTO_SOURCE)];
  assert.ok(
    reported >= required,
    `启动器报 ${reported}，宿主要求至少 ${required}：这样出的包沙箱用不了`,
  );
});

test("读 Rust 常量：带不带 pub 都认；注释里提到的不算；读不出、写成算式、出现两处都报错", () => {
  const name = "SOME_PROTO";
  for (const [line, value] of [
    ["pub const SOME_PROTO: u32 = 3;", 3],
    ["pub(super) const SOME_PROTO: u32 = 12;", 12],
    ["    pub(in crate::a) const SOME_PROTO : u32=7 ;", 7],
    ["const SOME_PROTO: u32 = 0;", 0],
  ]) {
    const source = `//! 见 [\`SOME_PROTO\`]。\n/// 改 SOME_PROTO 时一起改。\n// const SOME_PROTO: u32 = 99;\n${line}\nfn f() {}\n`;
    assert.equal(rustU32Constant(source, name), value, line);
  }
  for (const source of [
    "",
    "/// SOME_PROTO 在别处\n",
    "pub const SOME_PROTO: u32 = OTHER + 1;\n",
    "pub const SOME_PROTO: u64 = 3;\n",
    "pub const SOME_PROTO_OLD: u32 = 3;\n",
    "pub const SOME_PROTO: u32 = 1;\nconst SOME_PROTO: u32 = 2;\n",
  ]) {
    assert.throws(() => rustU32Constant(source, name), /正好有一处/, JSON.stringify(source));
  }
});
