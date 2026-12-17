/**
 * 包型：同一次出包出两种包，各有 deb、rpm。包检查的期望值按包型取（flavorSpec），不给就是纯图形。
 * Q-296（12-01 维护者定）：只有纯图形、纯终端两种，图形包不带终端版客户端和纯终端宿主。
 *
 * - 纯图形（desktop）：打包工具直接打出来的，包名 stabledge。主程序 stabledge-desktop，另带命令行小程序
 *   /usr/bin/stabledge（Q-321 甲）；带桌面入口、图标、.seplugin 类型登记；带应用内更新时带更新安装小程序和它的授权文件。
 * - 纯终端（terminal）：包名 <包名>-tui（官方版 stabledge-tui，Me stabledge-me-tui），给没有桌面的机器。辅助程序、
 *   内置运行时和图形包是同一份；没有图形主程序和命令行小程序，换成纯终端宿主 <包名>-host 和终端版客户端
 *   <包名>-tui，用户敲的命令是指向客户端的软链（官方版 /usr/bin/stabledge，Me /usr/bin/seme）；不带桌面入口、图标、
 *   类型登记，不带要开窗口的内置插件；随包文档（许可、声明）照带；首批不带应用内更新；带标记文件 package-kind。
 *   依赖照对齐稿 v2 §9.2 自己列，不从图形包带；和同一个形态的图形包装的是同一批路径，所以声明和它冲突。
 *
 * 纯逻辑，不碰文件系统、不起子进程。
 */
import path from "node:path";

import { CURRENT_LAYOUT, CURRENT_PRODUCT } from "./linux-product.mjs";
import { programLiteralRules } from "./package-product.mjs";
import {
  ALLOWED_ROOTS,
  CLI_PROGRAM,
  DEB_GLIBC_DEPEND,
  DEB_PKEXEC_DEPEND,
  DESKTOP_BIN_PROGRAMS,
  DESKTOP_ENTRY_FILE,
  DESKTOP_REQUIRED_EXECUTABLES,
  DOC_PACKAGE_FILES,
  HOST_PROGRAM,
  INSTALL_PREFIX,
  MAIN_PROGRAM,
  MIME_PACKAGES_DIR,
  PACKAGE_KIND_FILE,
  PKG_ARCH,
  PKG_KIND,
  PKG_NAME,
  PKG_SUMMARY,
  REQUIRED_DEPENDS,
  REQUIRED_FILES,
  REQUIRED_RECOMMENDS,
  RPM_GLIBC_DEPEND,
  RPM_PKEXEC_DEPEND,
  SHARED_PACKAGE_FILES,
  TERMINAL_BIN_LINKS,
  TERMINAL_BIN_PROGRAMS,
  TERMINAL_REQUIRED_EXECUTABLES,
  TUI_PROGRAM,
  UPDATE_HELPER_DIR,
  UPDATE_POLICY_FILE,
} from "./package-constants.mjs";

export const PKG_FLAVOR = { DESKTOP: "desktop", TERMINAL: "terminal" };
export const DEFAULT_FLAVOR = PKG_FLAVOR.DESKTOP;

/** 和包里的终端版客户端同名：在没有桌面的机器上，用户要的就是这个程序。 */
export const TERMINAL_PKG_NAME = CURRENT_LAYOUT.terminalPkgName;
/** 包管理器的列表里和图形包并排显示，要一眼分得出。 */
export const TERMINAL_PKG_SUMMARY = CURRENT_PRODUCT.terminalSummary;

const APPLICATIONS_ROOT = `${path.posix.dirname(DESKTOP_ENTRY_FILE)}/`;
const ICONS_ROOT = "/usr/share/icons/hicolor/";
/**
 * 只有图形包才有的位置：桌面入口、图标、类型登记，更新安装小程序和它的授权文件。
 * 纯终端包里这几处有东西就算越界；纯终端包的文件从图形包整理好的目录里取时，删的也是这几处。
 */
export const DESKTOP_ONLY_ROOTS = [
  APPLICATIONS_ROOT,
  ICONS_ROOT,
  `${MIME_PACKAGES_DIR}/`,
  `${UPDATE_HELPER_DIR}/`,
  UPDATE_POLICY_FILE,
];

/** 随包文档两种包都带，不算只有图形包才有的文件。 */
const DESKTOP_ONLY_FILES = [
  DESKTOP_ENTRY_FILE,
  ...Object.keys(SHARED_PACKAGE_FILES).filter((file) => !Object.hasOwn(DOC_PACKAGE_FILES, file)),
];
/**
 * 纯终端包的命令软链里，图形包自己不在同一个路径上放东西的那几条：图形包里出现就算越界。官方版的
 * /usr/bin/stabledge 在图形包里是命令行小程序，不在这里；Me 的 /usr/bin/seme 在这里。
 */
const TERMINAL_ONLY_LINKS = Object.keys(TERMINAL_BIN_LINKS).filter(
  (link) => !DESKTOP_BIN_PROGRAMS.includes(link),
);

/**
 * 纯终端包的硬依赖，照对齐稿 v2 §9.2 写，出包时原样写进包里（带版本约束）。宿主不链 WebKitGTK、GTK、托盘，
 * 也不开听写和专注取帧（U1 选甲），所以 ALSA、PipeWire、xcb、rpm 的音视频插件都不写；留 git、bubblewrap（Q-12）、
 * D-Bus 客户端库（钥匙串）、OpenSSL、zlib（内置 Python 程序的启动器）、liblzma（宿主的 zip 解压），加 glibc 下限。不再带 dbus-run-session 所在的包（12-02 规划 348613569：
 * 客户端只用 setsid 拉起宿主，不套私有总线；没有会话总线时凭据存文件）。
 * 写得对不对最后以程序点名要的库为准（package-needed.mjs）。
 */
export const TERMINAL_DEPENDS = {
  [PKG_KIND.DEB]: [
    "git",
    "bubblewrap",
    "libdbus-1-3",
    "libssl3",
    "zlib1g",
    "liblzma5",
    DEB_GLIBC_DEPEND,
  ],
  [PKG_KIND.RPM]: [
    "git",
    "bubblewrap",
    "libdbus-1.so.3()(64bit)",
    "libssl.so.3()(64bit)",
    "libcrypto.so.3()(64bit)",
    "libz.so.1()(64bit)",
    "liblzma.so.5()(64bit)",
    RPM_GLIBC_DEPEND,
  ],
};

/**
 * 纯终端包的推荐依赖，正好这几条。单独列、不从图形包带：那边的推荐都是给桌面上的窗口用的。
 * 只有 pkexec 这一条（§9.2：从硬依赖降成推荐，宿主装系统包时会用到）。原来推荐的中日韩字体去掉了：
 * 那是给在虚拟屏幕里跑的图形主程序画字用的，纯终端宿主不画字，终端里显示什么字由用户自己的终端决定。
 */
export const TERMINAL_RECOMMENDS = {
  [PKG_KIND.DEB]: [DEB_PKEXEC_DEPEND],
  [PKG_KIND.RPM]: [RPM_PKEXEC_DEPEND],
};

/**
 * 纯终端包不带的内置插件（安装目录下的位置）。和 scripts/tui-dist-lib.mjs 的
 * TERMINAL_EXCLUDED_RESOURCE_PREFIXES 同口径（package-flavor.test.mjs 比对）；这里不直接 import 它：
 * 包检查要能只拷 scripts/linux 到测试机上跑。电脑操控要屏幕和窗口（Linux 图形包也不带），SE Office、邮箱助手
 * 的清单里 ui.window 是必需权限，纯终端宿主开不了插件窗口。
 */
export const TERMINAL_EXCLUDED_PLUGIN_DIRS = [
  "builtin-plugins/com.stabledge.pc-control/",
  "builtin-plugins/com.stabledge.se-office/",
  "builtin-plugins/com.stabledge.mail-assistant/",
].map((dir) => `${INSTALL_PREFIX}/${dir}`);

/** 依赖只取名字（去掉版本约束），和包检查读出来的写法一样；可替换的几个按原顺序用 " | " 连。 */
export function dependNames(depends) {
  return depends.map((clause) =>
    clause
      .split("|")
      .map((item) => item.trim().split(/\s+/, 1)[0])
      .join(" | "),
  );
}

/**
 * 一种包型的期望值。各字段：
 * - name、summary：包名、一句话简介；
 * - requiredDepends、requiredRecommends：按 deb、rpm 分的必备依赖、必备推荐依赖；
 * - recommendsExact：推荐依赖是不是必须正好等于 requiredRecommends，多一条也算不合格；
 * - requiredFiles：必须有的文件（不含程序）；
 * - binPrograms：/usr/bin 下正好这几个程序（软链另列在 binLinks）；requiredExecutables：必须有、必须能执行的
 *  （binPrograms 加内置运行时的程序）；
 * - binLinks：许有、而且必须有的软链（包里的路径 → 指向）；
 * - forbiddenPaths：别的包型才有的东西，出现就报（以 / 结尾的是整个目录），forbiddenNote 说明为什么；
 * - allowedRoots：包里的文件只能落在这些位置；outsideNote 接在「落在允许位置之外」后面，说明这种包型为什么更窄；
 * - sharedFiles：不经安装脚本、内容要和仓库源文件逐字节相同的文件（包里的路径 → 源文件）；
 * - conflicts：必须声明冲突的包名，正好这几个；空的就是什么都不许声明；
 * - inAppUpdate：可不可以带应用内更新。可以的按「主程序、小程序、授权文件同有同无」查；不可以的那两个文件
 *   落在允许位置之外；
 * - desktopEntry：装好以后系统里该不该有桌面入口；
 * - neededCovered：要不要查「声明的硬依赖盖住了程序点名要的库」（package-needed.mjs），glibcDepend 是 glibc 那一条
 *   的名字（按 deb、rpm 分）；
 * - packageKind：带不带标记文件 PACKAGE_KIND_FILE（内容必须是包的类型）；
 * - forbiddenPythonDists：包里任何一段路径以这些名字开头就不放行（package-product.mjs，Me 禁 lang 系）；
 * - programLiterals：要扫字面量的程序和规则 { programs, required, forbidden }（package-product.mjs 的
 *   programLiteralRules），null 不扫。只扫纯终端包自己编的宿主和客户端；图形包的主程序由出包前的门禁管。
 */
const SPECS = {
  [PKG_FLAVOR.DESKTOP]: {
    flavor: PKG_FLAVOR.DESKTOP,
    label: "纯图形",
    name: PKG_NAME,
    summary: PKG_SUMMARY,
    requiredDepends: REQUIRED_DEPENDS,
    requiredRecommends: REQUIRED_RECOMMENDS,
    recommendsExact: false,
    requiredFiles: REQUIRED_FILES,
    binPrograms: DESKTOP_BIN_PROGRAMS,
    requiredExecutables: DESKTOP_REQUIRED_EXECUTABLES,
    binLinks: {},
    forbiddenPaths: [
      TUI_PROGRAM,
      HOST_PROGRAM,
      PACKAGE_KIND_FILE,
      ...(CURRENT_PRODUCT.cli ? [] : [CLI_PROGRAM]),
      ...TERMINAL_ONLY_LINKS,
    ],
    forbiddenNote: CURRENT_PRODUCT.cli
      ? "（Q-296：图形包不带终端版客户端、纯终端宿主和纯终端包的标记文件）"
      : "（这个形态只出图形版：不带命令行小程序、终端版客户端、纯终端宿主和标记文件）",
    allowedRoots: ALLOWED_ROOTS,
    outsideNote: "",
    sharedFiles: SHARED_PACKAGE_FILES,
    conflicts: [],
    inAppUpdate: true,
    desktopEntry: true,
    neededCovered: false,
    glibcDepend: null,
    packageKind: false,
    forbiddenPythonDists: CURRENT_PRODUCT.forbiddenPythonDists,
    programLiterals: null,
  },
  [PKG_FLAVOR.TERMINAL]: {
    flavor: PKG_FLAVOR.TERMINAL,
    label: "纯终端",
    name: TERMINAL_PKG_NAME,
    summary: TERMINAL_PKG_SUMMARY,
    requiredDepends: {
      [PKG_KIND.DEB]: dependNames(TERMINAL_DEPENDS[PKG_KIND.DEB]),
      [PKG_KIND.RPM]: dependNames(TERMINAL_DEPENDS[PKG_KIND.RPM]),
    },
    // 多一条也不行：多出来的只会是从图形包漏过来的。
    requiredRecommends: TERMINAL_RECOMMENDS,
    recommendsExact: true,
    requiredFiles: [
      ...REQUIRED_FILES.filter((file) => !DESKTOP_ONLY_FILES.includes(file)),
      PACKAGE_KIND_FILE,
    ],
    binPrograms: TERMINAL_BIN_PROGRAMS,
    requiredExecutables: TERMINAL_REQUIRED_EXECUTABLES,
    binLinks: TERMINAL_BIN_LINKS,
    forbiddenPaths: [MAIN_PROGRAM, ...TERMINAL_EXCLUDED_PLUGIN_DIRS],
    forbiddenNote: "（纯终端包不带图形主程序，也不带要开窗口的内置插件）",
    allowedRoots: ALLOWED_ROOTS.filter((root) => !DESKTOP_ONLY_ROOTS.includes(root)),
    outsideNote: "（纯终端包不带桌面入口、图标、类型登记、更新安装小程序和它的授权文件）",
    // 随包文档取自图形包，内容照样和仓库里的源文件逐字节比（Me 的许可、声明就靠这一条）。
    sharedFiles: { ...DOC_PACKAGE_FILES },
    conflicts: [PKG_NAME],
    inAppUpdate: false,
    desktopEntry: false,
    neededCovered: true,
    glibcDepend: {
      [PKG_KIND.DEB]: dependNames([DEB_GLIBC_DEPEND])[0],
      [PKG_KIND.RPM]: dependNames([RPM_GLIBC_DEPEND])[0],
    },
    packageKind: true,
    forbiddenPythonDists: CURRENT_PRODUCT.forbiddenPythonDists,
    programLiterals: {
      programs: [TUI_PROGRAM, HOST_PROGRAM],
      ...programLiteralRules(CURRENT_PRODUCT),
    },
  },
};

export const DESKTOP_SPEC = SPECS[PKG_FLAVOR.DESKTOP];

/**
 * 纯终端包从图形包里整处去掉的位置（以 / 结尾的是整个目录）：只有图形包才有的那几处、图形包的 /usr/bin 程序里
 * 纯终端包没有的（主程序、命令行小程序）、纯终端包不许带的。只为通到这几处才带着的上级目录另由
 * droppedFromTerminal 判断。
 */
export const TERMINAL_DROPPED_ROOTS = [
  ...DESKTOP_ONLY_ROOTS,
  ...DESKTOP_BIN_PROGRAMS.filter(
    (program) => !SPECS[PKG_FLAVOR.TERMINAL].binPrograms.includes(program),
  ),
  ...SPECS[PKG_FLAVOR.TERMINAL].forbiddenPaths.filter(
    (root) => !DESKTOP_BIN_PROGRAMS.includes(root),
  ),
];

/** 包型的名字 → 它的期望值；不认识的名字抛错，不猜。 */
export function flavorSpec(flavor) {
  if (!Object.hasOwn(SPECS, flavor)) {
    const known = Object.values(PKG_FLAVOR).join("、");
    throw new Error(`不认识的包型 ${JSON.stringify(flavor)}；只认 ${known}`);
  }
  if (flavor === PKG_FLAVOR.TERMINAL && !CURRENT_PRODUCT.terminal) {
    throw new Error(`${CURRENT_PRODUCT.pkgName} 只出图形版，没有纯终端包`);
  }
  return SPECS[flavor];
}

/** root 管不管着 entryPath：以 / 结尾的是整个目录（连目录自己），不带的是单个文件。 */
export function within(entryPath, root) {
  return root.endsWith("/")
    ? entryPath === root.slice(0, -1) || entryPath.startsWith(root)
    : entryPath === root;
}

function isAbove(directory, root) {
  return root.startsWith(`${directory}/`);
}

/**
 * 纯终端包的文件取自图形包整理好的内容（对齐稿 v2 §9.2「出包工具只换输入」）：图形包里的这个条目在纯终端包里
 * 去不去掉（entryPath 是装好以后的绝对路径，不带结尾的斜杠）。去掉的是只有图形包才有的那几处、图形包的
 * /usr/bin 程序（主程序、命令行小程序；/usr/bin/stabledge 在纯终端包里另放软链）、要开窗口的内置插件；外加只为
 * 通到那几处才带着的上级目录（deb 把每一级目录都列成条目，比如 /usr/share/icons）：它底下已经没有纯终端包
 * 许带的东西，留着就是一个落在允许位置之外的空目录。纯终端包新加的东西（宿主、客户端、软链、标记文件）见
 * terminal-stage.mjs。
 */
export function droppedFromTerminal(entryPath, isDirectory) {
  if (TERMINAL_DROPPED_ROOTS.some((root) => within(entryPath, root))) return true;
  if (!isDirectory) return false;
  const kept = SPECS[PKG_FLAVOR.TERMINAL].allowedRoots;
  return (
    DESKTOP_ONLY_ROOTS.some((root) => isAbove(entryPath, root)) &&
    !kept.some((root) => isAbove(entryPath, root) || within(entryPath, root))
  );
}

/** 带着修订号的包文件名。两种包型的写法一样，只是包名不同。 */
export function packageFileName(spec, kind, version, revision) {
  const arch = PKG_ARCH[kind];
  return kind === PKG_KIND.DEB
    ? `${spec.name}_${version}-${revision}_${arch}.deb`
    : `${spec.name}-${version}-${revision}.${arch}.rpm`;
}
