/**
 * build-packages 的纯逻辑：构建机合不合格、出包分哪几步、每步跑什么、产物叫什么名字。
 * 不读盘、不起进程，build-packages.mjs 照这里给的清单执行。
 */
import path from "node:path";

import { RELEASE_I18N_GATES } from "../i18n-release-gates.mjs";
import { BUILD_CHANNEL, BUILD_CHANNEL_ENV } from "../release-channel.mjs";
import { UPDATER_ENV, splitUpdaterEndpoints } from "../release-updater.mjs";
import { TARGET_TRIPLE } from "./build-sandbox-launcher.mjs";
import { APP_VERSION_ENV, PROGRAM, stagedProgram } from "./build-tui-client.mjs";
import { bundleFilesOverride as updateHelperFiles } from "./build-update-helper.mjs";
import { CURRENT_PRODUCT, LINUX_PRODUCT, layoutOf, linuxProduct } from "./linux-product.mjs";
import {
  CHECK_OPTION,
  MAX_GLIBC_VERSION,
  PKG_ARCH,
  PKG_KIND,
  PKG_NAME,
} from "./package-constants.mjs";
import { compareDotted } from "./package-elf.mjs";
import { DESKTOP_SPEC, packageFileName } from "./package-flavor.mjs";
import { updaterKeyId } from "./package-product.mjs";
import {
  CLI_OPTION as RUNTIMES_OPTION,
  PYTHON_BIN_DIR,
  PYTHON_EXE,
  RESOURCES_REL,
  RUNTIME,
  SUPPORTED_PLATFORM,
} from "./runtimes-constants.mjs";
import { PIP_CONSTRAINT_ENV, freezeConstraintEnv } from "./sidecar-constraints-core.mjs";
import { DRIFT_OPTION } from "./sidecar-openapi-core.mjs";
import { SIDECAR_ENV } from "./sidecar-smoke-core.mjs";
import { repackArgs, terminalArtifactPaths, terminalCheckArgs } from "./terminal-packages.mjs";

export const SUPPORTED_ARCH = "x64";
/** 出包时一并传给打包工具的 Linux 正式包配置，相对仓库根。 */
export const RELEASE_CONFIG = "src-tauri/tauri.linux-release.conf.json";
/** 辅助程序冻结出来放在这里（python/build.py 写死的位置），相对仓库根。 */
export const BINARIES_DIR = "src-tauri/binaries";
/** 包里的辅助程序比冻结出来的多这个前缀（Q-14：只在 Linux 改名）。 */
export const HELPER_PREFIX = `${PKG_NAME}-`;
/**
 * 这个产品形态依次传给打包工具的配置（linux-product.mjs 的 tauriConfigs），官方版就是 RELEASE_CONFIG 这一份。
 * 最后一份定包里辅助程序的名字（externalBin）。
 */
export const PRODUCT_TAURI_CONFIGS = CURRENT_PRODUCT.tauriConfigs;
export const HELPER_CONFIG = PRODUCT_TAURI_CONFIGS.at(-1);

export const TASK = {
  /** 起一个进程，退出码不是 0 就中止。 */
  RUN: "run",
  /** 把冻结出来的辅助程序按包里的名字再放一份。 */
  PREFIX_HELPERS: "prefix-helpers",
  /** 冻结之后把构建虚拟环境里实际装的和约束清单对一遍（sidecar-constraints.mjs 的 checkSidecarDeps）。 */
  CHECK_HELPER_DEPS: "check-helper-deps",
  /** 确认两个包是这一次构建出来的，再给 deb 补上修订号。 */
  APPLY_REVISION: "apply-revision",
};

/**
 * 调用方要「提前开放插件」的包时设的环境变量（11-23 加的，只给内部试用）：默认不开放插件的构建上，
 * 这样出的包开放插件。只认 1；不设、空、0 都是不开。正式渠道的包不能带。图形版现在默认就开放插件
 * （用户 11-23 15:5x 更正、12-04 再确认），这个开关对图形包已不起作用，只对不开放的构建有意义。
 */
export const PLUGINS_PREVIEW_ENV = "STABLEDGE_BUILD_PLUGINS_PREVIEW";
/**
 * 打包那一步传给前端构建和主程序编译的开关，两边读的是同一个变量（src/platform/hostPlugins.ts、
 * src-tauri/src/plugin/availability.rs）。只在打包那一步设：前面几步门禁验的是默认的样子。
 */
export const PLUGINS_PREVIEW_BUILD_ENV = "VITE_STABLEDGE_PLUGINS_PREVIEW";
const SWITCH = { ON: "1", OFF: "0" };
/** 前端构建认的产品形态开关（Me 分支的 src/platform/buildFlavor.ts）。 */
export const VITE_FLAVOR_ENV = "VITE_STABLEDGE_FLAVOR";

const NPM = "npm";
const NPM_CI_ARGS = ["ci", "--no-audit", "--no-fund"];
const PYTHON_DIR = "python";
const FREEZE_SCRIPT = "build.py";
/** build.py 自己建的虚拟环境，相对仓库根；冻结辅助程序要的库都在里面，生成代码的检查也用它。 */
export const BUILD_VENV_PYTHON = ["python", "build_venv", "bin", "python"];
/**
 * 约束清单和官方版不是同一份的形态（Me）另建的虚拟环境，相对仓库根：按官方版的约束装 requirements-build.txt，
 * 生成代码的检查用它（仓库里的生成物是对着这套依赖生成的，门禁也用它），再拿它导的 OpenAPI 和形态自己那套比。不进包。
 */
export const REFERENCE_VENV_DIR = ["python", "codegen_venv"];
const VENV_PYTHON = ["bin", "python"];
const BUILD_REQUIREMENTS = "requirements-build.txt";
/** 出包路上用到 Python 的步骤不许往内置 Python 的目录里写字节码缓存：那个目录整个进包。 */
export const NO_BYTECODE_ENV = { PYTHONDONTWRITEBYTECODE: "1" };
/**
 * 编进包里的 Rust 程序（主程序、命令行小程序、终端版客户端、纯终端宿主）时去掉符号表（瘦身-9）：只在这几步给 cargo，
 * 不改 Cargo.toml 的发布档（Windows 发版和开发构建不受影响）。内置的 node 另由 slim-runtimes.mjs 去（python3 上游已去过，不再去）。
 */
export const RELEASE_STRIP_ENV = { CARGO_PROFILE_RELEASE_STRIP: "symbols" };
/** 主程序声明了 required-features = ["gui"]，打包工具只看命令行的 --features（不认 default），不带就跳过它。 */
const GUI_FEATURE = "gui";
const BUNDLE_DIR = "bundle";
const BUNDLE_TARGETS = [PKG_KIND.DEB, PKG_KIND.RPM];
const ROOT_UID = 0;

/** 这台机器能不能出正式包；返回问题清单，空的就是能。glibc 取自 Node 的运行时报告，uid 是执行出包的用户。 */
export function preflightProblems({ platform, arch, glibc, uid }) {
  if (platform !== SUPPORTED_PLATFORM || arch !== SUPPORTED_ARCH) {
    return [`只能在 ${SUPPORTED_PLATFORM} ${SUPPORTED_ARCH} 上出包，当前 ${platform} ${arch}`];
  }
  if (!glibc) return ["读不出这台机器的 glibc 版本（不是 glibc 系统？）"];
  if (compareDotted(glibc, MAX_GLIBC_VERSION) > 0) {
    // 编出来的程序会带上构建机的 glibc 要求，装到老系统上起不来；包检查到最后才会报，这里先拦住。
    return [
      `这台机器的 glibc 是 ${glibc}，高于支持的最老系统的 ${MAX_GLIBC_VERSION}：` +
        "要在构建镜像里出包（scripts/linux/builder/Containerfile）",
    ];
  }
  if (uid === ROOT_UID) {
    // 权限检查对 root 不起作用，「只读文件写不进去」这类 Rust 测试必然不过；那要编完才报，这里先拦住。
    return [
      "不能以 root 出包：构建容器要用普通用户跑" +
        "（podman run --userns=keep-id，见 scripts/linux/builder/Containerfile）",
    ];
  }
  return [];
}

/**
 * python/build.py 只按团队版的名字冻结（agent-sidecar-<三元组>，即 frozenHelpers 的键）。形态的冻结名
 * 不同时（Me 是 agent-sidecar-me，和 Windows、开发构建同名，见 scripts/me-binaries.mjs），先复制成那个名字，
 * helperCopies 再从它取：返回 [{ from, to }]，都相对仓库根；名字相同的形态返回空。
 */
export function frozenRenames(product = CURRENT_PRODUCT) {
  return Object.entries(product.frozenHelpers)
    .filter(([built, frozen]) => built !== frozen)
    .map(([built, frozen]) => ({
      from: `${BINARIES_DIR}/${built}-${TARGET_TRIPLE}`,
      to: `${BINARIES_DIR}/${frozen}-${TARGET_TRIPLE}`,
    }));
}

/**
 * 冻结出来的辅助程序要按包里的名字再放一份：返回 [{ from, to }]，都相对仓库根。
 * 名字取自正式包配置的 externalBin，那份配置和宿主的名字表（src-tauri/src/sidecar/bin_names.rs）有单测锁着。
 * 去掉前缀以后按形态的 frozenHelpers 换成冻结出来的名字（Me 冻结出来的是 agent-sidecar-me 这样的）。
 */
export function helperCopies(releaseConfig, product = CURRENT_PRODUCT) {
  const prefix = `${product.pkgName}-`;
  const config = product.tauriConfigs.at(-1);
  const entries = releaseConfig?.bundle?.externalBin;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`${config} 里没有 bundle.externalBin`);
  }
  return entries.map((entry) => {
    const name = path.posix.basename(entry);
    if (!name.startsWith(prefix) || path.posix.dirname(entry) !== "binaries") {
      throw new Error(`${config} 的 externalBin 应为 binaries/${prefix}<名字>：${entry}`);
    }
    const frozen = product.frozenHelpers[name.slice(prefix.length)];
    if (!frozen) {
      throw new Error(`${config} 的 externalBin 里有不认识的辅助程序：${entry}`);
    }
    return {
      from: `${BINARIES_DIR}/${frozen}-${TARGET_TRIPLE}`,
      to: `${BINARIES_DIR}/${name}-${TARGET_TRIPLE}`,
    };
  });
}

/** 冻结后冒烟的那个辅助程序（相对仓库根）：PREFIX_HELPERS 按包里的名字放好的那一份，就是进包的字节。 */
export function smokeHelperPath(product = CURRENT_PRODUCT) {
  return `${BINARIES_DIR}/${layoutOf(product).sidecarName}-${TARGET_TRIPLE}`;
}

/**
 * 打包工具打出来的两个包（图形包）的位置。debBuilt 是打包工具刚打出来的名字，deb 是补上修订号以后的。
 * 文件名的写法和纯终端包是同一条（package-flavor.mjs 的 packageFileName）。
 * terminal 是从这两个包改出来的纯终端包的位置 { dir, deb, rpm }；这一次出不出、出哪几种另由调用方定。
 * 只出图形版的形态（产品表 terminal 为 false）没有纯终端包，terminal 是 null。
 */
export function artifactPaths(releaseDir, version, revision, product = CURRENT_PRODUCT) {
  const debDir = path.join(releaseDir, BUNDLE_DIR, PKG_KIND.DEB);
  const rpmDir = path.join(releaseDir, BUNDLE_DIR, PKG_KIND.RPM);
  return {
    terminal: product.terminal
      ? terminalArtifactPaths(path.join(releaseDir, BUNDLE_DIR), version, revision)
      : null,
    // 打包工具对 deb 没有修订号配置，先出不带修订号的，再由 apply-revision 补。
    debBuilt: path.join(debDir, `${PKG_NAME}_${version}_${PKG_ARCH[PKG_KIND.DEB]}.deb`),
    deb: path.join(debDir, packageFileName(DESKTOP_SPEC, PKG_KIND.DEB, version, revision)),
    rpm: path.join(rpmDir, packageFileName(DESKTOP_SPEC, PKG_KIND.RPM, version, revision)),
  };
}

export class PluginsPreviewError extends Error {
  constructor(message) {
    super(message);
    this.name = "PluginsPreviewError";
  }
}

/**
 * 这次出包要不要提前开放插件。channel 是 release-channel 的 resolvePackagingChannel 的结果。
 * 三种情况报错（抛 PluginsPreviewError），不猜调用方的意思：值不是 1、0、空；正式渠道要求开放；
 * 调用方直接设了打包那一步才用的变量（那样前面几步门禁也会在「开放」的状态下跑）。
 */
export function resolvePluginsPreview(env, channel) {
  if (env[PLUGINS_PREVIEW_BUILD_ENV] !== undefined) {
    throw new PluginsPreviewError(
      `不要直接设 ${PLUGINS_PREVIEW_BUILD_ENV}，它只在打包那一步由本脚本设；要提前开放插件请设 ${PLUGINS_PREVIEW_ENV}=${SWITCH.ON}`,
    );
  }
  const raw = env[PLUGINS_PREVIEW_ENV];
  if (raw === undefined || raw === "" || raw === SWITCH.OFF) return false;
  if (raw !== SWITCH.ON) {
    throw new PluginsPreviewError(
      `${PLUGINS_PREVIEW_ENV}=${JSON.stringify(raw)} 不认识；只认 ${SWITCH.ON}（开）和 ${SWITCH.OFF}（不开）`,
    );
  }
  if (channel === BUILD_CHANNEL.RELEASE) {
    throw new PluginsPreviewError(
      `正式渠道的包不能提前开放插件：去掉 ${PLUGINS_PREVIEW_ENV}，或者改用 ${BUILD_CHANNEL.INTERNAL} 渠道`,
    );
  }
  return true;
}

/**
 * 这次出包的产品形态本身允不允许；返回问题清单，空的就是允许。channel 是构建渠道，updater 是
 * resolveUpdaterConfig 的结果，terminalPackages 是这次要出的纯终端包。配置文件在不在由调用方查（要读盘）。
 */
export function productProblems({ product = CURRENT_PRODUCT, channel, updater, terminalPackages }) {
  const problems = [];
  const release = channel === BUILD_CHANNEL.RELEASE;
  if (terminalPackages.length > 0 && !product.terminal) {
    problems.push(`${product.pkgName} 只出图形版，不出纯终端包：去掉纯终端包的开关`);
  }
  if (release && !product.licenseApproved) {
    problems.push(`${product.pkgName} 的许可（${product.license}）还没定稿，只能出测试包`);
  }
  if (updater.enabled) {
    const keyId = updaterKeyId(updater.pubkey);
    if (product.forbiddenUpdaterKeyIds.includes(keyId)) {
      problems.push(`${product.pkgName} 不能用这把更新公钥（${keyId}）：要用它自己的一把`);
    }
  }
  if (release && product.updaterManifests !== null) {
    const expected = product.updaterManifests.map((manifest) => manifest.endpoint).join(" ");
    const actual = (updater.endpoints ?? splitUpdaterEndpoints(updater.endpoint)).join(" ");
    if (!updater.required) {
      problems.push(`${product.pkgName} 的正式包必须带应用内更新：设 ${UPDATER_ENV.REQUIRED}=1`);
    } else if (actual !== expected) {
      problems.push(`${product.pkgName} 的更新地址必须依次是 ${expected}，现在是 ${actual}`);
    }
  }
  return problems;
}

/**
 * tauri build 的参数。rpmRelease 是 apply-revision 的 rpmReleaseConfig(修订号)；
 * updaterOverride 是 release-updater 的 updaterConfigOverride 的结果，不带更新时为 null。
 * 带更新时再多一段：把更新安装小程序和它的授权文件装进两种包。不带更新的包不带这两个文件。
 * 产品形态决定多开哪些 feature、依次传哪几份配置（官方版只有 gui 和 RELEASE_CONFIG）。
 */
export function tauriBuildArgs(rpmRelease, updaterOverride, product = CURRENT_PRODUCT) {
  return [
    "build",
    // 发版是无人值守的：缺什么都应当直接失败，不能停下来等输入。
    "--ci",
    // 和 Windows 发版脚本一样只开 gui：不开 terminal-host，纯终端宿主不编也不进图形包（Q-296）。
    "--features",
    [GUI_FEATURE, ...product.cargoFeatures].join(","),
    // 固定带：更新私钥不上 Linux 构建机，配了更新公钥时打包工具也不该去找私钥；GPG 签名在出包之后单独做。
    "--no-sign",
    "--bundles",
    BUNDLE_TARGETS.join(","),
    ...product.tauriConfigs.flatMap((config) => ["--config", config]),
    "--config",
    JSON.stringify(rpmRelease),
    ...(updaterOverride
      ? [
          "--config",
          JSON.stringify(updaterOverride),
          "--config",
          JSON.stringify(updateHelperFiles()),
        ]
      : []),
  ];
}

function npmRun(script, extraArgs = [], env = {}) {
  const args = ["run", script, ...(extraArgs.length > 0 ? ["--", ...extraArgs] : [])];
  return { kind: TASK.RUN, label: script, command: NPM, args, env };
}

/**
 * 约束清单和官方版不是同一份的形态（Me）：生成代码的检查之前按官方版的约束另建一个虚拟环境（REFERENCE_VENV_DIR），
 * 检查用它；检查之后拿它和形态自己的构建虚拟环境各导一份 OpenAPI 比（sidecar-openapi-drift.mjs）。
 * 返回 { before, after, python }；官方版那份的形态什么都不加，python 为 null（检查照旧用构建虚拟环境）。
 */
function referenceVenvTasks({ repoRoot, node, env, product, bundledPython, buildVenvPython }) {
  const reference = linuxProduct(LINUX_PRODUCT.OFFICIAL).sidecarConstraints;
  if (product.sidecarConstraints === reference) return { before: [], after: [], python: null };
  const venv = path.join(repoRoot, ...REFERENCE_VENV_DIR);
  const python = path.join(venv, ...VENV_PYTHON);
  return {
    python,
    before: [
      {
        kind: TASK.RUN,
        label: "reference-venv",
        command: bundledPython,
        args: ["-m", "venv", "--clear", venv],
        env: NO_BYTECODE_ENV,
      },
      {
        kind: TASK.RUN,
        label: "reference-venv-deps",
        command: python,
        args: [
          "-m",
          "pip",
          "install",
          "--no-cache-dir",
          "--disable-pip-version-check",
          "-r",
          BUILD_REQUIREMENTS,
        ],
        cwd: PYTHON_DIR,
        env: { ...NO_BYTECODE_ENV, ...freezeConstraintEnv(repoRoot, env, reference) },
        reportEnv: [PIP_CONSTRAINT_ENV],
      },
    ],
    after: [
      {
        kind: TASK.RUN,
        label: "sidecar-openapi-drift",
        command: node,
        args: [
          "scripts/linux/sidecar-openapi-drift.mjs",
          `--${DRIFT_OPTION.REFERENCE}`,
          python,
          `--${DRIFT_OPTION.PRODUCT}`,
          buildVenvPython,
        ],
      },
    ],
  };
}

/**
 * 出包的全部步骤，按顺序执行，任何一步失败就中止。
 * ctx：repoRoot、node（当前 node 的路径）、cacheDir（运行时下载缓存，可空）、version（这次出包的版本号）、rpmRelease、
 * updater（release-updater 的 resolveUpdaterConfig 的结果）、updaterOverride（同一模块 updaterConfigOverride 的结果）、
 * artifacts（artifactPaths 的结果）、env（当前环境变量，只用来看调用方有没有自己指定 Python、
 * 这一次放不放开辅助程序依赖的约束）、pluginsPreview（resolvePluginsPreview 的结果，不给就是不开）、
 * terminalPackages（terminal-packages.mjs 的 resolveTerminalPackages 的结果：这一次要出的纯终端包的种类，不给就是不出）、
 * mhSidecarEnv（me-mh-linux.mjs 的 resolveMhSidecarEnv 给的 env：辅助程序带本地模型组件时只给冻结那一步的变量，不给就是不带）。
 * 任务上的 reportEnv 是一组环境变量名：起这个子进程之前，把它拿到的环境里这几个变量的值（或「没有」）打进日志。
 * 两个 Python 的路径给绝对的：用它们的进程工作目录在 python/ 下，相对路径会找错地方。
 */
export function buildSteps(ctx) {
  const { repoRoot, node, cacheDir, rpmRelease, updater, updaterOverride, artifacts, env } = ctx;
  const { version } = ctx;
  const pluginsPreview = ctx.pluginsPreview === true;
  const terminalPackages = ctx.terminalPackages ?? [];
  const product = ctx.product ?? CURRENT_PRODUCT;
  const mhSidecarEnv = ctx.mhSidecarEnv ?? {};
  // 命令行小程序只有带它的形态才编（Me 不带）；客户端和宿主只进纯终端包。
  const tuiPrograms = [
    ...(product.cli ? [PROGRAM.CLI] : []),
    ...(terminalPackages.length > 0 ? [PROGRAM.TUI, PROGRAM.HOST] : []),
  ];
  // Rust 测试和包里的主程序开同一组形态 feature：否则验的是官方版的路径。
  const productFeatureArgs =
    product.cargoFeatures.length > 0 ? ["--features", product.cargoFeatures.join(",")] : [];
  const bundledPython = path.join(
    repoRoot,
    ...RESOURCES_REL,
    RUNTIME.PYTHON,
    PYTHON_BIN_DIR,
    PYTHON_EXE,
  );
  const buildVenvPython = path.join(repoRoot, ...BUILD_VENV_PYTHON);
  const referenceSteps = referenceVenvTasks({
    repoRoot,
    node,
    env,
    product,
    bundledPython,
    buildVenvPython,
  });
  // 生成代码的检查要导入辅助程序的源码，构建镜像自带的 Python 没装那些库。调用方指定了就听调用方的。
  const codegenEnv =
    env.PYTHON || env.PYTHON_BIN ? {} : { PYTHON: referenceSteps.python ?? buildVenvPython };
  return [
    {
      id: "deps",
      title: "前端和构建工具的依赖按锁文件重装（其中几个包原样进安装包，不用构建机上碰巧留着的）",
      tasks: [{ kind: TASK.RUN, label: "npm ci", command: NPM, args: NPM_CI_ARGS }],
    },
    {
      id: "gates",
      title: "不用先构建就能跑的门禁（放最前面：不过就不白花后面几十分钟）",
      tasks: [
        npmRun("check:version"),
        ...RELEASE_I18N_GATES.map((gate) => npmRun(gate.script)),
        npmRun("check:release-linux"),
        // Me 按它自己的 me 渠道查（产品表 releaseCheckChannel）：它不带我们的服务器表。
        npmRun(
          "check:release",
          [],
          product.releaseCheckChannel ? { [BUILD_CHANNEL_ENV]: product.releaseCheckChannel } : {},
        ),
        npmRun("check:upgrade-fixtures"),
        npmRun("check:scope-tokens", ["--release"]),
      ],
    },
    {
      id: "runtimes",
      title: "内置运行时（Python、Node、ripgrep）",
      tasks: [
        {
          kind: TASK.RUN,
          label: "prepare-runtimes",
          command: node,
          args: [
            "scripts/linux/prepare-runtimes.mjs",
            ...(cacheDir ? [`--${RUNTIMES_OPTION.CACHE_DIR}`, cacheDir] : []),
          ],
          // 装随包 Python 库的这一步有自己带哈希的锁清单，不该带着辅助程序的约束：日志里留一行作证。
          reportEnv: [PIP_CONSTRAINT_ENV],
        },
      ],
    },
    {
      id: "helpers",
      title:
        "冻结两个辅助程序（用刚准备好的内置 Python），核对装的依赖，按包里的名字再放一份，" +
        "再按这个形态起一次 agent-sidecar",
      tasks: [
        {
          kind: TASK.RUN,
          label: "python build.py",
          // 用内置 Python：构建镜像自带的版本不够新；用户机器上跑的也正是这一份。
          command: bundledPython,
          args: [FREEZE_SCRIPT],
          cwd: PYTHON_DIR,
          // 约束只给这一个子进程（它里面的 pip 按 requirements-build.txt 装构建依赖），不进整个出包流程的环境。
          // 本地模型组件的几个变量也一样：只有 python/build_extras.py 认它们。
          // 形态和运行时同一个变量（python/app/flavor.py）：Me 不设成 me 的话，团队版路由会被打进 Me 的二进制；
          // 团队形态则打进按字符串 import 的路由，打完 build.py 自己跑一次路由自检。
          env: {
            ...NO_BYTECODE_ENV,
            ...freezeConstraintEnv(repoRoot, env, product.sidecarConstraints),
            ...mhSidecarEnv,
            [SIDECAR_ENV.FLAVOR]: product.sidecarFlavor,
          },
          reportEnv: [PIP_CONSTRAINT_ENV, ...Object.keys(mhSidecarEnv), SIDECAR_ENV.FLAVOR],
        },
        // 排在改名之前：装出来的版本不对就停在这里，不让这样冻结出来的程序往打包的位置放。
        { kind: TASK.CHECK_HELPER_DEPS },
        { kind: TASK.PREFIX_HELPERS },
        // 12-15 官方版辅助程序缺模块（按名字 import 的路由没冻结进去），包检查全过、到虚拟机里才发现：
        // 冻结完就按形态起一次，走完握手才往下（sidecar-smoke.mjs）。
        {
          kind: TASK.RUN,
          label: "sidecar-smoke",
          command: node,
          args: [
            "scripts/linux/sidecar-smoke.mjs",
            "--binary",
            smokeHelperPath(product),
            "--flavor",
            product.sidecarFlavor,
          ],
        },
      ],
    },
    {
      // 排在冻结之后：PyInstaller 要用解释器的共享库，冻结完才能删。后面所有步骤用的就是瘦过的这一份。
      id: "slim-runtimes",
      title: "内置运行时瘦身：去掉解释器的共享库（瘦身-8），去掉 node 的符号表（瘦身-9），再冒烟",
      tasks: [
        {
          kind: TASK.RUN,
          label: "slim-runtimes",
          command: node,
          args: ["scripts/linux/slim-runtimes.mjs"],
        },
      ],
    },
    {
      id: "launcher",
      title: "沙箱启动器（静态链接）",
      tasks: [
        {
          kind: TASK.RUN,
          label: "build-sandbox-launcher",
          command: node,
          args: ["scripts/linux/build-sandbox-launcher.mjs"],
        },
      ],
    },
    // 只有带应用内更新的包才带这个小程序：它以 root 身份运行，用不上就不该进包。
    ...(updater.enabled
      ? [
          {
            id: "update-helper",
            title: "更新安装小程序（静态链接，内置和主程序同一把更新公钥）和它的授权文件",
            tasks: [
              {
                kind: TASK.RUN,
                label: "build-update-helper",
                command: node,
                args: ["scripts/linux/build-update-helper.mjs"],
                // 公钥明着给：编进小程序的和写进主程序配置的是同一个值，不靠子进程碰巧继承到。
                env: { [UPDATER_ENV.PUBKEY]: updater.pubkey },
              },
            ],
          },
        ]
      : []),
    ...(tuiPrograms.length > 0
      ? [
          {
            id: "tui-client",
            title:
              terminalPackages.length > 0
                ? "另编的三个程序：命令行小程序（进图形包）、终端版客户端和纯终端宿主（进纯终端包）；编完当场查没链图形界面的库、版本对得上"
                : "命令行小程序（进图形包；编完当场查没链图形界面的库、版本对得上）",
            tasks: [
              {
                kind: TASK.RUN,
                label: "build-tui-client",
                command: node,
                // 小程序图形包也带（Q-321 甲），带它的形态每次都编；客户端和宿主只进纯终端包（Q-296），不出就不编。
                args: ["scripts/linux/build-tui-client.mjs", ...tuiPrograms],
                // 版本明着给：它是编译时写进客户端的，要和包的版本是同一个值，不靠环境里碰巧有。
                env: { [APP_VERSION_ENV]: version, ...RELEASE_STRIP_ENV },
              },
            ],
          },
        ]
      : []),
    {
      id: "office-worker",
      title: "office-worker 的依赖按锁文件重装（不入库却随包分发）",
      tasks: [npmRun("office-worker:install")],
    },
    {
      id: "build-gates",
      title: "要编译的门禁：生成的代码是最新的、升级用例、Rust 测试",
      tasks: [
        ...referenceSteps.before,
        npmRun("check:codegen", [], codegenEnv),
        ...referenceSteps.after,
        // 先单独编主 crate 的单元测试目标，再跑升级用例：cargo test 一次会同时起两个 rustc 编主 crate
        //（库本身和它的单元测试目标），两个都要十几 G 内存，撞在一起会顶满出包容器的内存上限（12-04 p1204b 实测 36.8G）。
        // 分两步就不会同时编；特性和 profile 和下一项一样，下一项直接复用这里编好的。只编测试用的 debug 产物，不碰包里的 release 产物。
        {
          kind: TASK.RUN,
          label: "build-lib-tests",
          command: node,
          args: [
            "scripts/run-cargo.mjs",
            "test",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            "--lib",
            "--no-run",
            ...productFeatureArgs,
          ],
        },
        npmRun("test:e2e:upgrade"),
        npmRun("test:rust", productFeatureArgs),
      ],
    },
    {
      // 排在所有可能执行内置 Python 的步骤之后、打包之前：装库时留下的缓存是按时间校验的，这一步删掉重编
      //（已经是按内容校验、和源文件对得上的留着不动，同一份副本上再出包时一个文件也不写）；
      // 放早了，后面的步骤只要有谁执行了内置 Python，又会写进按时间校验的。
      id: "bytecode",
      title: "内置 Python 的字节码缓存重编成按内容校验的（deb 装好后按时间校验的缓存全部失效）",
      tasks: [
        {
          kind: TASK.RUN,
          label: "compile-bytecode",
          command: node,
          args: ["scripts/linux/compile-bytecode.mjs"],
        },
      ],
    },
    {
      id: "bundle",
      title: "前端构建、编译主程序、打 deb 和 rpm",
      tasks: [
        {
          kind: TASK.RUN,
          label: "tauri build",
          command: node,
          args: ["scripts/tauri.mjs", ...tauriBuildArgs(rpmRelease, updaterOverride, product)],
          // 更新开关、插件开关和 Windows 发版脚本一样显式给值，不靠前端的默认。缓存已经编好，这一步里谁再用到内置 Python 也不许写。
          env: {
            ...NO_BYTECODE_ENV,
            ...RELEASE_STRIP_ENV,
            VITE_STABLEDGE_UPDATER_ENABLED: updater.enabled ? "1" : "0",
            [PLUGINS_PREVIEW_BUILD_ENV]: pluginsPreview ? SWITCH.ON : SWITCH.OFF,
            // 前端按它切到 Me 的界面和路径（src/platform/buildFlavor.ts、linuxPackageLayout.ts）。
            ...(product.viteFlavor ? { [VITE_FLAVOR_ENV]: product.viteFlavor } : {}),
          },
        },
        { kind: TASK.APPLY_REVISION },
      ],
    },
    // 排在补修订号之后：纯终端包的版本、修订号是从图形包上照抄的。
    ...(terminalPackages.length > 0
      ? [
          {
            id: "terminal-packages",
            title: `从刚打出来的包改出纯终端包（${terminalPackages.join("、")}；去掉图形部分，放进另编的宿主和客户端）`,
            tasks: [
              {
                kind: TASK.RUN,
                label: "repack-terminal",
                command: node,
                args: repackArgs(terminalPackages, artifacts, artifacts.terminal, {
                  host: stagedProgram(repoRoot, PROGRAM.HOST),
                  tui: stagedProgram(repoRoot, PROGRAM.TUI),
                }),
              },
            ],
          },
        ]
      : []),
    {
      id: "check",
      title: "包检查",
      tasks: [
        {
          kind: TASK.RUN,
          label: "check-package",
          command: node,
          args: [
            "scripts/linux/check-package.mjs",
            `--${CHECK_OPTION.DEB}`,
            artifacts.deb,
            `--${CHECK_OPTION.RPM}`,
            artifacts.rpm,
          ],
        },
        ...(terminalPackages.length > 0
          ? [
              {
                kind: TASK.RUN,
                label: "check-package（纯终端包）",
                command: node,
                args: [
                  "scripts/linux/check-package.mjs",
                  ...terminalCheckArgs(terminalPackages, artifacts.terminal),
                ],
              },
            ]
          : []),
      ],
    },
  ];
}
