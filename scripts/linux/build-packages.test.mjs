import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { resolveUpdaterConfig, updaterConfigOverride } from "../release-updater.mjs";
import { rpmReleaseConfig } from "./apply-revision.mjs";
import {
  PLUGINS_PREVIEW_BUILD_ENV,
  PLUGINS_PREVIEW_ENV,
  PluginsPreviewError,
  RELEASE_CONFIG,
  RELEASE_STRIP_ENV,
  TASK,
  artifactPaths,
  buildSteps,
  helperCopies,
  preflightProblems,
  resolvePluginsPreview,
  tauriBuildArgs,
} from "./build-packages-core.mjs";
import { APP_VERSION_ENV, stagedProgram } from "./build-tui-client.mjs";
import { bundleFilesOverride as updateHelperFiles } from "./build-update-helper.mjs";
import { CHECK_OPTION, MAX_GLIBC_VERSION, PKG_KIND } from "./package-constants.mjs";
import { PKG_FLAVOR } from "./package-flavor.mjs";
import {
  DEPS_MODE_ENV,
  DEPS_MODE_FLOAT,
  PIP_CONSTRAINT_ENV,
  constraintsPath,
} from "./sidecar-constraints-core.mjs";
import { REPACK_SCRIPT } from "./terminal-packages.mjs";

const REPO_ROOT_URL = new URL("../../", import.meta.url);
const PACKAGE_JSON = JSON.parse(readFileSync(new URL("package.json", REPO_ROOT_URL), "utf8"));
const RELEASE_CONF = JSON.parse(readFileSync(new URL(RELEASE_CONFIG, REPO_ROOT_URL), "utf8"));
const RELEASE_DIR = path.resolve("/t/release");
const VERSION = "0.4.5";
const ARTIFACTS = artifactPaths(RELEASE_DIR, VERSION, "2");
const NODE = "/opt/node/bin/node";
const REPO = path.resolve("/repo");
const NO_UPDATER = resolveUpdaterConfig("linux", {});
const WITH_UPDATER = resolveUpdaterConfig("linux", {
  STABLEDGE_UPDATER_PUBKEY: "PUBKEY",
  STABLEDGE_UPDATER_ENDPOINT: "https://u.example/{{bundle_type}}/{{current_version}}",
});

function steps(overrides = {}) {
  return buildSteps({
    repoRoot: REPO,
    node: NODE,
    cacheDir: null,
    version: VERSION,
    rpmRelease: rpmReleaseConfig("2"),
    updater: NO_UPDATER,
    updaterOverride: updaterConfigOverride(NO_UPDATER),
    artifacts: ARTIFACTS,
    env: {},
    ...overrides,
  });
}

function runTasks(list) {
  return list.flatMap((step) => step.tasks).filter((task) => task.kind === TASK.RUN);
}

function freezeTask(env = {}) {
  return runTasks(steps({ env })).find((task) => task.label === "python build.py");
}

test("构建机：只认 linux x64；glibc 读不出或高于上限都不能出包，正好等于上限可以；root 不能出包", () => {
  const ok = { platform: "linux", arch: "x64", glibc: MAX_GLIBC_VERSION, uid: 1000 };
  assert.deepEqual(preflightProblems(ok), []);
  assert.deepEqual(preflightProblems({ ...ok, glibc: "2.31" }), []);
  assert.match(preflightProblems({ ...ok, glibc: "2.39" })[0], /构建镜像/);
  assert.match(preflightProblems({ ...ok, glibc: undefined })[0], /读不出/);
  assert.match(preflightProblems({ ...ok, platform: "win32" })[0], /只能在 linux x64/);
  assert.match(preflightProblems({ ...ok, arch: "arm64" })[0], /只能在 linux x64/);
  assert.match(preflightProblems({ ...ok, uid: 0 })[0], /不能以 root 出包.*keep-id/);
  // 先报更根本的那个：机器不对时不必再说用户不对。
  assert.match(preflightProblems({ ...ok, glibc: "2.39", uid: 0 })[0], /构建镜像/);
});

test("辅助程序改名：名字取自正式包配置，冻结出来的那份不带前缀；配置写得不对就报错", () => {
  assert.deepEqual(helperCopies(RELEASE_CONF), [
    {
      from: "src-tauri/binaries/agent-sidecar-x86_64-unknown-linux-gnu",
      to: "src-tauri/binaries/stabledge-agent-sidecar-x86_64-unknown-linux-gnu",
    },
    {
      from: "src-tauri/binaries/channel-connector-x86_64-unknown-linux-gnu",
      to: "src-tauri/binaries/stabledge-channel-connector-x86_64-unknown-linux-gnu",
    },
  ]);
  assert.throws(() => helperCopies({ bundle: {} }), /没有 bundle\.externalBin/);
  const unprefixed = { bundle: { externalBin: ["binaries/agent-sidecar"] } };
  assert.throws(() => helperCopies(unprefixed), /应为 binaries\/stabledge-/);
  const elsewhere = { bundle: { externalBin: ["other/stabledge-agent-sidecar"] } };
  assert.throws(() => helperCopies(elsewhere), /应为 binaries\/stabledge-/);
});

test("产物名：deb 先出不带修订号的再补上，rpm 直接带；两个包带同一个修订号", () => {
  const bundle = path.join(RELEASE_DIR, "bundle");
  assert.equal(ARTIFACTS.debBuilt, path.join(bundle, "deb", "stabledge_0.4.5_amd64.deb"));
  assert.equal(ARTIFACTS.deb, path.join(bundle, "deb", "stabledge_0.4.5-2_amd64.deb"));
  assert.equal(ARTIFACTS.rpm, path.join(bundle, "rpm", "stabledge-0.4.5-2.x86_64.rpm"));
  // 纯终端包另放一个目录：和主包同目录的话，按「目录里的包」取文件的脚本会把两种包混在一起。
  assert.deepEqual(ARTIFACTS.terminal, {
    dir: path.join(bundle, "terminal"),
    deb: path.join(bundle, "terminal", "stabledge-tui_0.4.5-2_amd64.deb"),
    rpm: path.join(bundle, "terminal", "stabledge-tui-0.4.5-2.x86_64.rpm"),
  });
});

test("产物名：只出图形版的形态没有纯终端包的位置，算图形包时也不去问纯终端包", () => {
  assert.equal(artifactPaths(RELEASE_DIR, VERSION, "2", { terminal: false }).terminal, null);
});

test("tauri build：不等输入、不走打包工具的签名、只出 deb 和 rpm，带上正式包配置和修订号", () => {
  const args = tauriBuildArgs(rpmReleaseConfig("2"), null);
  assert.equal(args[0], "build");
  assert.ok(args.includes("--ci") && args.includes("--no-sign"));
  // 只开 gui：主程序要它才编；不开 terminal-host，宿主不进图形包。
  assert.deepEqual(
    args.filter((_, index) => args[index - 1] === "--features"),
    ["gui"],
  );
  assert.equal(args[args.indexOf("--bundles") + 1], "deb,rpm");
  const configs = args.filter((_, index) => args[index - 1] === "--config");
  assert.equal(configs[0], RELEASE_CONFIG);
  assert.deepEqual(JSON.parse(configs[1]), { bundle: { linux: { rpm: { release: "2" } } } });
  assert.equal(configs.length, 2);
});

test("带应用内更新时：公钥和地址进配置、前端开关打开，但仍然不让打包工具签名、不出更新签名文件", () => {
  const override = updaterConfigOverride(WITH_UPDATER);
  const bundle = runTasks(steps({ updater: WITH_UPDATER, updaterOverride: override })).find(
    (task) => task.label === "tauri build",
  );
  assert.equal(bundle.env.VITE_STABLEDGE_UPDATER_ENABLED, "1");
  assert.ok(bundle.args.includes("--no-sign"));
  const configs = bundle.args.filter((_, index) => bundle.args[index - 1] === "--config");
  assert.deepEqual(JSON.parse(configs[2]), {
    plugins: {
      updater: {
        pubkey: "PUBKEY",
        endpoints: ["https://u.example/{{bundle_type}}/{{current_version}}"],
      },
    },
  });
  // 再多一段：把更新安装小程序和授权文件装进两种包。不带更新时没有这一段（上一条测试：只有两段）。
  assert.deepEqual(JSON.parse(configs[3]), updateHelperFiles());
  assert.equal(configs.length, 4);
});

test("更新安装小程序：只在带应用内更新时编，排在沙箱启动器之后、打包之前，公钥明着传给它", () => {
  const override = updaterConfigOverride(WITH_UPDATER);
  const withUpdater = steps({ updater: WITH_UPDATER, updaterOverride: override });
  const ids = withUpdater.map((step) => step.id);
  assert.equal(ids.indexOf("update-helper"), ids.indexOf("launcher") + 1);
  assert.ok(ids.indexOf("update-helper") < ids.indexOf("bundle"));
  assert.deepEqual(
    ids.filter((id) => id !== "update-helper"),
    steps().map((step) => step.id),
  );
  const [task] = withUpdater.find((step) => step.id === "update-helper").tasks;
  assert.equal(task.command, NODE);
  assert.deepEqual(task.args, ["scripts/linux/build-update-helper.mjs"]);
  assert.deepEqual(task.env, { STABLEDGE_UPDATER_PUBKEY: "PUBKEY" });
  assert.ok(!steps().some((step) => step.id === "update-helper"));
  assert.ok(!runTasks(steps()).some((other) => other.label === "build-update-helper"));
});

test("另编的程序：小程序每次都编，客户端和宿主只在出纯终端包时编；排在打包之前，版本明着传、去符号", () => {
  const override = updaterConfigOverride(WITH_UPDATER);
  const script = "scripts/linux/build-tui-client.mjs";
  const cases = [
    [steps(), [script, "cli"]],
    [steps({ updater: WITH_UPDATER, updaterOverride: override }), [script, "cli"]],
    [steps({ terminalPackages: [PKG_KIND.DEB] }), [script, "cli", "tui", "host"]],
  ];
  for (const [list, args] of cases) {
    const ids = list.map((step) => step.id);
    assert.ok(ids.indexOf("launcher") < ids.indexOf("tui-client"));
    assert.ok(ids.indexOf("tui-client") < ids.indexOf("bundle"));
    const [task, ...rest] = list.find((step) => step.id === "tui-client").tasks;
    assert.deepEqual(rest, []);
    assert.equal(task.command, NODE);
    assert.deepEqual(task.args, args);
    assert.deepEqual(task.env, { [APP_VERSION_ENV]: VERSION, ...RELEASE_STRIP_ENV });
  }
  // 版本只给这一步，别的步骤不带。
  const carriers = runTasks(steps()).filter((task) => APP_VERSION_ENV in (task.env ?? {}));
  assert.deepEqual(
    carriers.map((task) => task.label),
    ["build-tui-client"],
  );
});

test("步骤顺序：先装依赖，再跑不用构建的门禁；运行时→冻结→改名在编译之前；打包后先补修订号再做包检查", () => {
  const list = steps();
  assert.deepEqual(
    list.map((step) => step.id),
    [
      "deps",
      "gates",
      "runtimes",
      "helpers",
      "slim-runtimes",
      "launcher",
      "tui-client",
      "office-worker",
      "build-gates",
      "bytecode",
      "bundle",
      "check",
    ],
  );
  const byId = Object.fromEntries(list.map((step) => [step.id, step.tasks]));
  assert.deepEqual(byId.deps[0].args, ["ci", "--no-audit", "--no-fund"]);
  assert.deepEqual(
    byId.helpers.map((task) => task.kind),
    [TASK.RUN, TASK.CHECK_HELPER_DEPS, TASK.PREFIX_HELPERS, TASK.RUN],
  );
  assert.deepEqual(
    byId.bundle.map((task) => task.kind),
    [TASK.RUN, TASK.APPLY_REVISION],
  );
  assert.deepEqual(byId.check[0].args.slice(1), ["--deb", ARTIFACTS.deb, "--rpm", ARTIFACTS.rpm]);
});

test("门禁一项不少：Windows 发版脚本跑的那些加上 Linux 自己的；用到的 npm 脚本都存在", () => {
  const labels = runTasks(steps())
    .filter((task) => task.command === "npm" && task.args[0] === "run")
    .map((task) => task.label);
  for (const script of [
    "check:version",
    "check:i18n-keys",
    "check:i18n-complete",
    "check:release",
    "check:release-linux",
    "check:upgrade-fixtures",
    "check:scope-tokens",
    "check:codegen",
    "test:e2e:upgrade",
    "test:rust",
    "office-worker:install",
  ]) {
    assert.ok(labels.includes(script), script);
  }
  for (const label of labels) assert.ok(PACKAGE_JSON.scripts[label], label);
  const scope = runTasks(steps()).find((task) => task.label === "check:scope-tokens");
  assert.deepEqual(scope.args, ["run", "check:scope-tokens", "--", "--release"]);
});

test("编译门禁里主 crate 的单元测试目标先单独编（不和库本身同时编），只编 debug，再跑升级用例", () => {
  const gates = steps().find((step) => step.id === "build-gates").tasks;
  const labels = gates.map((task) => task.label);
  const first = labels.indexOf("build-lib-tests");
  assert.ok(first >= 0 && first < labels.indexOf("test:e2e:upgrade"), labels.join(","));
  const args = gates[first].args;
  assert.ok(args.includes("--lib") && args.includes("--no-run"), args.join(" "));
  assert.ok(
    !args.includes("--release") && !args.some((arg) => arg.startsWith("--features")),
    args.join(" "),
  );
});

test("冻结用内置 Python、不留字节码缓存；生成代码的检查用冻结时建的环境，调用方指定了 Python 就不覆盖", () => {
  const freeze = runTasks(steps()).find((task) => task.label === "python build.py");
  assert.equal(
    freeze.command,
    path.join(REPO, "src-tauri", "resources", "python", "bin", "python3"),
  );
  assert.equal(freeze.cwd, "python");
  assert.equal(freeze.env.PYTHONDONTWRITEBYTECODE, "1");
  const codegen = (env) =>
    runTasks(steps({ env })).find((task) => task.label === "check:codegen").env;
  assert.deepEqual(codegen({}), {
    PYTHON: path.join(REPO, "python", "build_venv", "bin", "python"),
  });
  assert.deepEqual(codegen({ PYTHON: "/usr/bin/python3.12" }), {});
  assert.deepEqual(codegen({ PYTHON_BIN: "/usr/bin/python3.12" }), {});
});

test("辅助程序依赖的约束只给冻结那一个子进程，放开时不给，写错的值不算放开；装随包库和冻结两步都把这个变量打进日志", () => {
  const noBytecode = { PYTHONDONTWRITEBYTECODE: "1", STABLEDGE_FLAVOR: "release" };
  const pinned = { ...noBytecode, [PIP_CONSTRAINT_ENV]: constraintsPath(REPO) };
  assert.deepEqual(freezeTask().env, pinned);
  assert.deepEqual(freezeTask({ [DEPS_MODE_ENV]: DEPS_MODE_FLOAT }).env, noBytecode);
  assert.deepEqual(freezeTask({ [DEPS_MODE_ENV]: "Float" }).env, pinned);
  const all = runTasks(steps());
  const labels = (tasks) => tasks.map((task) => task.label);
  const carriers = all.filter((task) => PIP_CONSTRAINT_ENV in (task.env ?? {}));
  assert.deepEqual(labels(carriers), ["python build.py"]);
  const reported = all.filter((task) => task.reportEnv?.includes(PIP_CONSTRAINT_ENV));
  assert.deepEqual(labels(reported), ["prepare-runtimes", "python build.py"]);
});

test("冻结之后先把实际装的和约束对一遍，再按包里的名字放，再起一次冒烟；放开时也对", () => {
  const kinds = (env) => {
    const helpers = steps({ env }).find((step) => step.id === "helpers");
    return helpers.tasks.map((task) => task.label ?? task.kind);
  };
  const expected = [
    "python build.py",
    TASK.CHECK_HELPER_DEPS,
    TASK.PREFIX_HELPERS,
    "sidecar-smoke",
  ];
  assert.deepEqual(kinds({}), expected);
  assert.deepEqual(kinds({ [DEPS_MODE_ENV]: DEPS_MODE_FLOAT }), expected);
});

test("编字节码缓存排在所有可能用到 Python 的步骤之后、打包之前；编完以后打包那一步不许再写缓存", () => {
  const list = steps();
  const ids = list.map((step) => step.id);
  const at = ids.indexOf("bytecode");
  assert.equal(at, ids.indexOf("bundle") - 1);
  // 可能用到 Python 的任务：直接执行内置 Python 的、准备运行时（装库）的、瘦身后的冒烟、生成代码的检查、Rust 测试。
  const usesPython = (task) =>
    task.kind === TASK.RUN &&
    (task.command.endsWith("python3") ||
      ["prepare-runtimes", "slim-runtimes", "check:codegen", "test:rust"].includes(task.label));
  const stepsUsingPython = ids.filter((_, index) => list[index].tasks.some(usesPython));
  assert.deepEqual(stepsUsingPython, ["runtimes", "helpers", "slim-runtimes", "build-gates"]);
  for (const id of stepsUsingPython) assert.ok(ids.indexOf(id) < at, id);
  assert.deepEqual(list[at].tasks, [
    {
      kind: TASK.RUN,
      label: "compile-bytecode",
      command: NODE,
      args: ["scripts/linux/compile-bytecode.mjs"],
    },
  ]);
  const bundle = runTasks(list).find((task) => task.label === "tauri build");
  assert.equal(bundle.env.PYTHONDONTWRITEBYTECODE, "1");
});

test("下载缓存目录给了才传给 prepare-runtimes；不带应用内更新时打包那一步显式关掉前端开关", () => {
  const runtimes = (cacheDir) =>
    runTasks(steps({ cacheDir })).find((task) => task.label === "prepare-runtimes").args;
  assert.deepEqual(runtimes(null), ["scripts/linux/prepare-runtimes.mjs"]);
  assert.deepEqual(runtimes("/cache"), [
    "scripts/linux/prepare-runtimes.mjs",
    "--cache-dir",
    "/cache",
  ]);
  const bundle = runTasks(steps()).find((task) => task.label === "tauri build");
  assert.equal(bundle.command, NODE);
  assert.equal(bundle.env.VITE_STABLEDGE_UPDATER_ENABLED, "0");
});

test("提前开放插件：只认 1；不设、空、0 不开；别的值、正式渠道要开、直接设打包那一步的变量都报错", () => {
  const ask = (value) => ({ [PLUGINS_PREVIEW_ENV]: value });
  assert.equal(resolvePluginsPreview(ask("1"), "internal"), true);
  for (const env of [{}, ask(""), ask("0")]) {
    assert.equal(resolvePluginsPreview(env, "internal"), false);
    assert.equal(resolvePluginsPreview(env, "release"), false);
  }
  assert.throws(() => resolvePluginsPreview(ask("true"), "internal"), PluginsPreviewError);
  assert.throws(() => resolvePluginsPreview(ask("1"), "release"), /正式渠道/);
  for (const value of ["1", "0"]) {
    const direct = { [PLUGINS_PREVIEW_BUILD_ENV]: value };
    assert.throws(() => resolvePluginsPreview(direct, "internal"), /不要直接设/);
  }
});

test("纯终端包：不出时步骤和原来一样；要出时排在补修订号之后、包检查之前，两种包型各查一遍", () => {
  const plain = steps();
  assert.deepEqual(steps({ terminalPackages: [] }), plain);
  // 另编的客户端和宿主放在哪，改包就从哪取。
  const programs = ["--host", stagedProgram(REPO, "host"), "--tui", stagedProgram(REPO, "tui")];
  assert.equal(programs[1], path.join(REPO, "src-tauri", "binaries", "stabledge-host"));
  assert.equal(programs[3], path.join(REPO, "src-tauri", "binaries", "stabledge-tui"));
  assert.ok(!plain.some((step) => step.id === "terminal-packages"));
  assert.ok(!runTasks(plain).some((task) => task.args?.includes(REPACK_SCRIPT)));

  const { terminal } = ARTIFACTS;
  const both = steps({ terminalPackages: [PKG_KIND.DEB, PKG_KIND.RPM] });
  const ids = both.map((step) => step.id);
  // 步骤只多一步改包；另编那一步多编两个程序（上面「另编的程序」那条查）。
  assert.deepEqual(
    ids.filter((id) => id !== "terminal-packages"),
    plain.map((step) => step.id),
  );
  assert.equal(ids.indexOf("terminal-packages"), ids.indexOf("bundle") + 1);
  assert.equal(ids.indexOf("check"), ids.indexOf("terminal-packages") + 1);
  const byId = Object.fromEntries(both.map((step) => [step.id, step.tasks]));
  // 从带着修订号的主包改：补修订号在上一步，改出来的包名才带得上修订号。
  assert.deepEqual(byId["terminal-packages"], [
    {
      kind: TASK.RUN,
      label: "repack-terminal",
      command: NODE,
      args: [
        REPACK_SCRIPT,
        "--out-dir",
        terminal.dir,
        ...programs,
        "--deb",
        ARTIFACTS.deb,
        "--rpm",
        ARTIFACTS.rpm,
      ],
    },
  ]);
  const plainCheck = plain.find((step) => step.id === "check").tasks;
  assert.deepEqual(byId.check.slice(0, plainCheck.length), plainCheck);
  const added = byId.check.slice(plainCheck.length);
  assert.equal(added.length, 1);
  assert.equal(added[0].command, plainCheck[0].command);
  assert.deepEqual(added[0].args, [
    plainCheck[0].args[0],
    `--${CHECK_OPTION.FLAVOR}`,
    PKG_FLAVOR.TERMINAL,
    "--deb",
    terminal.deb,
    "--rpm",
    terminal.rpm,
  ]);

  const rpmOnly = steps({ terminalPackages: [PKG_KIND.RPM] });
  const tasks = Object.fromEntries(rpmOnly.map((step) => [step.id, step.tasks]));
  assert.deepEqual(tasks["terminal-packages"][0].args.slice(3), [
    ...programs,
    "--rpm",
    ARTIFACTS.rpm,
  ]);
  assert.deepEqual(tasks.check.at(-1).args.slice(3), ["--rpm", terminal.rpm]);
});

test("提前开放插件：开关只传给打包那一步，不开时显式给 0；其余各步都不带", () => {
  const bundleEnv = (overrides) =>
    runTasks(steps(overrides)).find((task) => task.label === "tauri build").env;
  assert.equal(bundleEnv({})[PLUGINS_PREVIEW_BUILD_ENV], "0");
  assert.equal(bundleEnv({ pluginsPreview: true })[PLUGINS_PREVIEW_BUILD_ENV], "1");
  const others = runTasks(steps({ pluginsPreview: true })).filter(
    (task) => task.label !== "tauri build",
  );
  for (const task of others) {
    assert.equal(task.env?.[PLUGINS_PREVIEW_BUILD_ENV], undefined, task.label);
  }
});
