/**
 * check-package 的具名常量：包名、安装布局、必须有的文件、依赖、权限和体积上限。
 * 布局与 src-tauri/tauri.linux.conf.json、tauri.linux-release.conf.json 同口径。
 * 包名、安装布局、元数据按产品形态取（linux-product.mjs，环境变量 STABLEDGE_LINUX_PRODUCT，不设是官方版）。
 */
import {
  CURRENT_LAYOUT as LAYOUT,
  CURRENT_PRODUCT as PRODUCT,
  CURRENT_PRODUCT_FILES as PRODUCT_FILES,
  LINUX_BIN_DIR,
  POLKIT_ACTIONS_DIR as POLKIT_DIR,
} from "./linux-product.mjs";
import { BYTES_PER_MIB, RG_LICENSE_FILES } from "./runtimes-constants.mjs";

export const CHECK_LOG_PREFIX = "[check-package]";

export const CHECK_EXIT = {
  OK: 0,
  FAILED: 1,
  USAGE: 2,
  UNSUPPORTED_PLATFORM: 3,
};

export const CHECK_OPTION = {
  DEB: "deb",
  RPM: "rpm",
  FLAVOR: "flavor",
  INSTALLED: "installed",
  ROOT: "root",
  VERSION: "version",
  REVISION: "revision",
  HELP: "help",
};

export const PKG_KIND = { DEB: "deb", RPM: "rpm" };

export const PKG_NAME = PRODUCT.pkgName;
/** 与 GPG 签名用的名称一致；包里写成别的值说明构建没带 Linux 配置，或者还留着占位。 */
export const PKG_MAINTAINER = "StablEdge <info@stabledge.com>";
/** 用户 11-20 定的一句话简介（英文）；写成别的值说明构建没带 Linux 配置，落回了 Cargo.toml 的内部描述。 */
export const PKG_SUMMARY = PRODUCT.summary;
/**
 * 用户 11-23 定：rpm 的 License 栏写这个名字（专有软件）。打包配置里不写的话 rpm 的这一栏是空的（11-23 第九轮的包）。
 * deb 的 control 没有这一栏，首版也不带协议正文，所以只查 rpm。
 */
export const PKG_LICENSE = PRODUCT.license;
/**
 * 用户 11-23 定的主页：rpm 的 URL、deb 的 Homepage。维护者邮箱和下载页用的是另一个域名，是有意分开的，
 * 不要拿它们来对。这个地址只写在这里和 tauri.linux.conf.json 两处。
 */
export const PKG_HOMEPAGE = PRODUCT.homepage;
export const PKG_ARCH = { [PKG_KIND.DEB]: "amd64", [PKG_KIND.RPM]: "x86_64" };

/**
 * 修订号的唯一来源，相对仓库根，内容是一个正整数，两种包都必须带这个修订号。文件不在就不能出包、
 * 不能检查、不能登记。写法的规则在 version-rule.mjs。每个产品形态一份（releaseFilesDir）。
 */
export const PACKAGE_REVISION_FILE = `${PRODUCT.releaseFilesDir}/package-revision`;
/** 包上的版本号取这个文件顶层的 version：官方版 package.json，Me 是它自己的 tauri 配置。 */
export const VERSION_SOURCE_FILE = PRODUCT.versionFile;
/**
 * Linux 包要出的版本号，相对仓库根，内容是一行三段数字。它不决定包上的版本（那个取 VERSION_SOURCE_FILE），
 * 只用来把关：和那个版本不一致就不能出包、不能检查、不能登记。合并主分支时升版本号的
 * 那一笔会跟着进来，没有这一道，包会不声不响地换成新版本号。要换号就改这个文件，并把修订号归 1。
 */
export const PACKAGE_VERSION_FILE = `${PRODUCT.releaseFilesDir}/package-version`;

/** 打包工具在没有配置对应内容时写进去的字样；出现在说明、摘要里都算占位。 */
export const PLACEHOLDER_TEXTS = ["(none)"];

export const BIN_DIR = LINUX_BIN_DIR;
export const INSTALL_PREFIX = LAYOUT.installPrefix;
/**
 * 图形版主程序（tauri 的 mainBinaryName）。Q-321 用户 12-02 定甲：主程序改名 stabledge-desktop，
 * /usr/bin/stabledge 让给命令行小程序。桌面入口的 Exec、图标名都按它起（打包工具的规矩）。
 */
export const MAIN_PROGRAM_NAME = LAYOUT.mainProgramName;
export const MAIN_PROGRAM = `${BIN_DIR}/${MAIN_PROGRAM_NAME}`;
export const SIDECAR_PROGRAM = `${BIN_DIR}/${LAYOUT.sidecarName}`;
export const CONNECTOR_PROGRAM = `${BIN_DIR}/${LAYOUT.connectorName}`;
/** 沙箱启动器。路径不能改：AppArmor 配置按这个路径登记，用户机器上可能长期留着旧版配置。 */
export const SANDBOX_PROGRAM = LAYOUT.sandboxProgram;
/**
 * 终端版客户端（tui/ 的 feature client-bin，由 build-tui-client.mjs 编）：在终端里对话，连在跑的宿主，
 * 或者拉起同目录的纯终端宿主；自己不带宿主，不链图形界面的库（规则在 package-tui.mjs）。
 * 主 crate 里有一个同名的程序（带内嵌宿主，给 Windows 用），它不该进 Linux 包。只进纯终端包（Q-296）。
 * 包里的名字由包名推出（<包名>-tui：官方版 stabledge-tui，Me stabledge-me-tui），cargo 的 bin 名不变。
 */
export const TUI_CLIENT_NAME = LAYOUT.tuiClientName;
export const TUI_PROGRAM = `${BIN_DIR}/${TUI_CLIENT_NAME}`;
/**
 * 命令行小程序（tui/ 的 feature cli-bin，bin 名 stabledge，只有无界面的 acp、exec 等子命令）。Q-316/318、
 * Q-321 甲：图形包里 /usr/bin/stabledge 是它；纯终端包里同一个路径是指向 stabledge-tui 的软链。
 */
export const CLI_NAME = "stabledge";
export const CLI_PROGRAM = `${BIN_DIR}/${CLI_NAME}`;
/**
 * 纯终端宿主（src-tauri 的 bin stabledge-host，`--no-default-features --features terminal-host` 编，不链 WebKitGTK）。
 * 只进纯终端包（Q-296）。终端版客户端在同目录找它（tui/src/bridge/spawn_linux.rs）。包里的名字是 <包名>-host。
 */
export const HOST_NAME = LAYOUT.hostName;
export const HOST_PROGRAM = `${BIN_DIR}/${HOST_NAME}`;
/** 两种包都带的辅助程序。 */
const HELPER_PROGRAMS = [SIDECAR_PROGRAM, CONNECTOR_PROGRAM, SANDBOX_PROGRAM];
/**
 * /usr/bin 是所有软件共用的目录，每种包只允许放自己那几个名字（package-flavor.mjs 按包型取）。
 * 图形包：主程序、命令行小程序、三个辅助程序；不许有终端版客户端和纯终端宿主（Q-296）。
 * Me 不带命令行小程序（合入清单：三个平台一致）。
 */
export const DESKTOP_BIN_PROGRAMS = [
  MAIN_PROGRAM,
  ...(PRODUCT.cli ? [CLI_PROGRAM] : []),
  ...HELPER_PROGRAMS,
];
/** 纯终端包：纯终端宿主、终端版客户端、三个辅助程序；另有一个软链，见 TERMINAL_BIN_LINKS。没有图形主程序。 */
export const TERMINAL_BIN_PROGRAMS = [HOST_PROGRAM, TUI_PROGRAM, ...HELPER_PROGRAMS];
/**
 * 纯终端包里用户敲的命令（产品表 terminalCommand）：官方版是 /usr/bin/stabledge（和图形包里的命令行小程序
 * 同一个路径，两个包互斥），Me 是 /usr/bin/seme。
 */
export const TERMINAL_COMMAND_PROGRAM = `${BIN_DIR}/${PRODUCT.terminalCommand}`;
/** 纯终端包里唯一许有的软链：包里的路径 → 指向（同目录里的名字，相对写法）。 */
export const TERMINAL_BIN_LINKS = { [TERMINAL_COMMAND_PROGRAM]: TUI_CLIENT_NAME };
/** 两种包里所有可能出现的我们自己编的程序，给只按名字认程序、不分包型的地方用。 */
export const ALL_BIN_PROGRAMS = [...new Set([...DESKTOP_BIN_PROGRAMS, ...TERMINAL_BIN_PROGRAMS])];
/** 纯客户端：不许链图形界面的库、大小有上限（package-tui.mjs）。 */
export const CLIENT_PROGRAMS = [TUI_PROGRAM, CLI_PROGRAM];
/**
 * 纯终端包的标记文件（对齐稿 v2 §9.2）：内容是 deb 或 rpm，不带换行，宿主读的时候去首尾空白。
 * 只有纯终端包带；以后两种包许共存时这个路径会撞，到时再改。
 */
export const PACKAGE_KIND_FILE = LAYOUT.packageKindFile;
/**
 * 必须静态链接的程序。动态链接的程序启动时经过动态加载器，LD_PRELOAD 能把别的库塞进去；
 * 启动器是给沙箱把门的，不能留这个口子（见 src-tauri/sandbox-launcher/src/outer.rs 文件头）。
 */
export const STATIC_PROGRAMS = [SANDBOX_PROGRAM];
/** 沙箱启动器的 AppArmor 配置和装卸它的 deb 脚本：仓库里的目录（相对仓库根）和包里放配置的目录。 */
export const APPARMOR_SOURCE_DIR = "src-tauri/sandbox-launcher/apparmor";
export const APPARMOR_SHARE_DIR = LAYOUT.apparmorShareDir;
/** rpm 卸载后执行的脚本（%postun）：仓库里的源文件（相对仓库根）。 */
export const RPM_POSTUN_SOURCE = PRODUCT_FILES.RPM_POSTUN;
/**
 * 更新安装小程序放安装包的缓存目录（src-tauri/update-helper/src/constants.rs 的 ADMIN_CACHE_DIR）。
 * 它是小程序头一次运行时建的，不在任何包的清单里，只能靠卸载后脚本删：deb 在 purge 时删，rpm 在真卸载时删。
 */
export const UPDATE_CACHE_DIR = LAYOUT.updateCacheDir;
export const UPDATE_HELPER_CONSTANTS_SOURCE = "src-tauri/update-helper/src/constants.rs";
/**
 * 更新安装小程序（src-tauri/update-helper）：应用内更新下载好新包以后，pkexec 以 root 身份起它来装。
 * 授权文件告诉 pkexec「这个路径上的这个程序可以在输过管理员密码后以 root 运行」。
 * 两个文件只有带应用内更新的包才带，同有同无（规则在 package-update-helper.mjs）。
 * 两个路径都不能改：授权文件按小程序的绝对路径授权，用户机器上旧版主程序也按这个路径调它。
 */
export const UPDATE_HELPER_NAME = LAYOUT.updateHelperName;
export const UPDATE_HELPER_CRATE = "src-tauri/update-helper";
export const UPDATE_HELPER_DIR = LAYOUT.updateHelperDir;
/** 随包文档（产品表 docFiles）所在的目录；rpm 只登记里面的文件，卸载后的脚本删这个空目录。 */
export const DOC_DIR = LAYOUT.docDir;
export const UPDATE_HELPER_PROGRAM = LAYOUT.updateHelperProgram;
export const POLKIT_ACTIONS_DIR = POLKIT_DIR;
export const UPDATE_POLICY_NAME = LAYOUT.updatePolicyName;
export const UPDATE_POLICY_FILE = `${POLKIT_ACTIONS_DIR}/${UPDATE_POLICY_NAME}`;
export const UPDATE_POLICY_SOURCE = PRODUCT_FILES.UPDATE_POLICY;
/** 桌面入口：应用菜单里的图标和「用它打开」都认这个文件。 */
export const DESKTOP_ENTRY_FILE = LAYOUT.desktopEntryFile;
/**
 * .seplugin（插件包）这种文件的类型名，和把它登记进系统的说明文件：装到 SEPLUGIN_MIME_FILE，
 * 源文件在仓库的 SEPLUGIN_MIME_SOURCE（相对仓库根）。打包工具只会把类型名写进桌面入口的 MimeType，
 * 不会装这份说明文件；没有它，系统认不出扩展名是 .seplugin 的文件是这种类型，双击到不了应用。
 */
export const SEPLUGIN_MIME_TYPE = "application/x-stabledge-plugin";
export const SEPLUGIN_EXTENSION = "seplugin";
export const MIME_PACKAGES_DIR = "/usr/share/mime/packages";
export const SEPLUGIN_MIME_FILE = `${MIME_PACKAGES_DIR}/stabledge-seplugin.xml`;
export const SEPLUGIN_MIME_SOURCE = "src-tauri/linux/stabledge-seplugin.xml";
/**
 * 随包文档（产品表 docFiles）：包里的路径 → 源文件。和 .seplugin 的类型说明不同，纯终端包也要带：许可、
 * 声明跟着程序走，不跟着桌面走（package-flavor.mjs）。
 */
export const DOC_PACKAGE_FILES = Object.fromEntries(
  Object.entries(PRODUCT.docFiles).map(([name, source]) => [`${LAYOUT.docDir}/${name}`, source]),
);
/**
 * 图形包靠打包配置的 files 装的文件：包里的路径 → 仓库里的源文件（相对仓库根）。
 * 只给某一种包的安装脚本用的文件不在这里，在 HOOK_PAYLOAD_FILES。
 * Me 不登记 .seplugin，另带第三方声明（/usr/share/doc/stabledge-me/）。
 */
export const SHARED_PACKAGE_FILES = {
  ...(PRODUCT.seplugin ? { [SEPLUGIN_MIME_FILE]: SEPLUGIN_MIME_SOURCE } : {}),
  ...DOC_PACKAGE_FILES,
};
/** 应用里开终端时让 bash 加载的集成脚本。 */
export const TERMINAL_INTEGRATION_SCRIPT = `${INSTALL_PREFIX}/terminal/bash-integration.sh`;

/** 内置运行时里用户和宿主会直接调用的程序；装好的包上逐个执行。 */
export const BUNDLED_PROGRAM = {
  PYTHON3: `${INSTALL_PREFIX}/python/bin/python3`,
  PYTHON: `${INSTALL_PREFIX}/python/bin/python`,
  PIP: `${INSTALL_PREFIX}/python/bin/pip`,
  PIP3: `${INSTALL_PREFIX}/python/bin/pip3`,
  NODE: `${INSTALL_PREFIX}/node/bin/node`,
  NPM: `${INSTALL_PREFIX}/node/bin/npm`,
  NPX: `${INSTALL_PREFIX}/node/bin/npx`,
  RG: `${INSTALL_PREFIX}/ripgrep/rg`,
  FFMPEG: `${INSTALL_PREFIX}/ffmpeg/ffmpeg`,
};
const FFMPEG_DIR = `${INSTALL_PREFIX}/ffmpeg`;
export const PYTHON_INSTALL_DIR = `${INSTALL_PREFIX}/python`;
/**
 * ELF 点名要解释器共享库的写法：libpython3.12.so.1.0、libpython3.so，有的带 $ORIGIN/../lib/ 前缀。
 * 瘦身-8 以后包里没有这两个库，谁要它们谁就装好起不来（package-io.mjs 的 libpythonNeededFailures）。
 */
export const LIBPYTHON_PATTERN = /(^|\/)libpython[0-9.]*\.so(\.[0-9]+)*$/;
/**
 * 自己编的 ffmpeg 旁边必须跟着的文件：LGPL 要求随程序附上许可文本，构建记录和说明告诉用户
 * 它是怎么编的、源码在哪。文件名和 Windows 那份（scripts/check-release-ffmpeg.mjs）相同，
 * 由 ffmpeg-linux.test.mjs 比对。
 */
export const FFMPEG_LICENSE_FILES = ["COPYING.LGPLv2.1", "FFMPEG-LICENSE.md", "OPUS-COPYING"];
export const FFMPEG_BUILD_INFO_FILE = "build-info.txt";
export const FFMPEG_README_FILE = "README.txt";

/**
 * 我们自己编的程序最高能要求的 glibc 版本，等于支持的最老系统 Ubuntu 22.04 自带的版本。
 * 在更新的系统上直接编出来的主程序会超线（11-20 在笔记本上编的要求 2.39），要进 22.04 容器构建。
 */
export const MAX_GLIBC_VERSION = "2.35";

/** 必须有、必须能执行的文件：这种包型的 /usr/bin 程序加内置运行时的程序。 */
export const requiredExecutables = (binPrograms) => [
  ...binPrograms,
  ...Object.values(BUNDLED_PROGRAM),
];
export const DESKTOP_REQUIRED_EXECUTABLES = requiredExecutables(DESKTOP_BIN_PROGRAMS);
export const TERMINAL_REQUIRED_EXECUTABLES = requiredExecutables(TERMINAL_BIN_PROGRAMS);
const OFFICE_WORKER_DIR = `${INSTALL_PREFIX}/office-worker`;
/**
 * Office 文档处理进程启动时就要加载的三个库，和 scripts/check-bundle.mjs 里那份（没导出）同口径。
 * 它们的目录不进 git，打包机上没装过依赖时旧配置照样能打出包：11-13 的试验包就缺了这一整块。
 */
export const OFFICE_WORKER_RUNTIME_DEPS = ["jszip", "pptxgenjs", "@xmldom/xmldom"];
/**
 * 技能运行时（跑 TypeScript 技能脚本的 tsx）随包带的三样，各取一个代表文件：tsx 自己、它用的 esbuild、
 * esbuild 在这个平台上的程序。这个目录和 Office 那三个库一样不进 git，靠出包前按它自己的锁
 *（src-tauri/resources/skill-runtime/package-lock.json）装出来；平台程序是按装的那台机器选的，所以点名要
 * linux-x64 这一个。包里的位置按 tauri.conf.json 的映射写的（11-26 加这几条时还没有一个带它的包可以对照）。
 * 这里只查在不在，跑不跑得起来不在这里查。
 */
const SKILL_RUNTIME_MODULES_DIR = `${INSTALL_PREFIX}/skill-runtime/node_modules`;
export const SKILL_RUNTIME_FILES = [
  "tsx/package.json",
  "esbuild/package.json",
  "@esbuild/linux-x64/bin/esbuild",
];
export const REQUIRED_FILES = [
  DESKTOP_ENTRY_FILE,
  // 两种包都靠打包配置的 files 自己装；漏了包照样打得出来，只是双击 .seplugin 没反应。
  ...Object.keys(SHARED_PACKAGE_FILES),
  `${OFFICE_WORKER_DIR}/worker.mjs`,
  `${OFFICE_WORKER_DIR}/package.json`,
  ...OFFICE_WORKER_RUNTIME_DEPS.map(
    (dep) => `${OFFICE_WORKER_DIR}/node_modules/${dep}/package.json`,
  ),
  ...SKILL_RUNTIME_FILES.map((file) => `${SKILL_RUNTIME_MODULES_DIR}/${file}`),
  // 分发别人的程序要附上它的许可文本；rg 是单独解出来的一个文件，许可文件漏解了包照样打得出来。
  ...RG_LICENSE_FILES.map((file) => `${INSTALL_PREFIX}/ripgrep/${file}`),
  ...[...FFMPEG_LICENSE_FILES, FFMPEG_BUILD_INFO_FILE, FFMPEG_README_FILE].map(
    (file) => `${FFMPEG_DIR}/${file}`,
  ),
  // 没带的话包照样打得出来，要到用户开终端才报找不到。
  TERMINAL_INTEGRATION_SCRIPT,
];

/**
 * 包里的文件只能落在这些位置；多出别的位置要先在这里登记，免得误装进系统目录。
 * /usr/share/mime/ 下只放行 packages/ 这一层（我们装的 .seplugin 类型说明）：它旁边的 mime.cache、globs
 * 等是系统照说明文件生成的数据库，包里带了就会盖掉用户机器上别的类型。
 */
export const ALLOWED_ROOTS = [
  `${BIN_DIR}/`,
  `${INSTALL_PREFIX}/`,
  "/usr/share/applications/",
  "/usr/share/icons/hicolor/",
  ...(PRODUCT.seplugin ? [`${MIME_PACKAGES_DIR}/`] : []),
  ...(Object.keys(PRODUCT.docFiles).length > 0 ? [`${LAYOUT.docDir}/`] : []),
  `${APPARMOR_SHARE_DIR}/`,
  // 这两处是给更新安装小程序的。授权文件的目录是所有软件共用的，只放行我们那一个文件名；
  // 这两个目录里多出别的名字由 package-update-helper.mjs 拦。
  `${UPDATE_HELPER_DIR}/`,
  UPDATE_POLICY_FILE,
];

/**
 * Windows 程序在 Linux 上用不了，出现在包里说明把 Windows 那份资源整目录带了进来
 *（11-20 的包里就带着 Windows 版的 ffmpeg.exe）。
 */
export const WINDOWS_PROGRAM_PATTERN = /\.(exe|dll)$/i;
/**
 * 例外：pip 自带的几个 Windows 启动器模板（给 Windows 上的命令行入口用）。它们是上游 pip 的
 * 一部分，删掉就不再是原样的 pip；除此之外不放行任何 Windows 程序。
 */
export const ALLOWED_WINDOWS_PROGRAMS = [
  new RegExp(
    `^${INSTALL_PREFIX}/python/lib/python[0-9.]+/site-packages/pip/_vendor/distlib/[^/]+\\.exe$`,
  ),
];

/**
 * 仓库里 Linux 版的随包程序放在 src-tauri/resources/linux/ 下，打包配置把它们挪到安装目录的第一层。
 * 主程序在包里的位置找不到文件时会回头看这一层（src-tauri/src/runtime_bin.rs 的
 * or_linux_source_layout，给直接拿仓库目录当资源目录的单测用）。这一层进了包，说明某条映射漏写了，
 * 而且那条回退会在用户机器上生效，把问题盖住。
 */
export const SOURCE_LAYOUT_DIR = "linux";
export const SOURCE_LAYOUT_PATTERN = new RegExp(`^${INSTALL_PREFIX}/${SOURCE_LAYOUT_DIR}(/|$)`);

/** 安装目录下第一层的目录如果只有这个文件，就是仓库里的说明占位，运行时没准备。 */
export const PLACEHOLDER_ONLY_FILE = "README.md";

/** deb 一条依赖里可替换的包名之间的写法。声卡库把真包名写前面，旧名留给 t64 改名之前的系统。 */
export const DEB_ALTERNATIVE_JOIN = " | ";
export const DEB_ALSA_DEPEND = ["libasound2t64", "libasound2"].join(DEB_ALTERNATIVE_JOIN);
/**
 * WebKitGTK 放音视频要的基础插件包（autoaudiosink 只由它提供）。界面一启动就放启动动画的视频。
 * 11-24 第十轮的包在没装它的 Fedora 44 容器里：应用报找不到 autoaudiosink，网页进程没了，窗口出不来。
 * Fedora 43、44、45 的 webkit2gtk4.1 对它只是「推荐」，关掉弱依赖的系统上不会装，所以 rpm 自己写成硬依赖。
 * Debian 12、13 和 Ubuntu 22.04、24.04 的 libwebkit2gtk-4.1-0 对 gstreamer1.0-plugins-good 本来就是硬依赖，
 * deb 不用写。这里写包名不写库名：插件不是主程序链接的库，没有库名可写。
 */
export const RPM_MEDIA_PLUGINS_DEPEND = "gstreamer1-plugins-good";
/**
 * 提供 pkexec 的包：应用内更新靠它以 root 身份起更新安装小程序，没有它新包下载下来装不上。
 * 11-20 在七个承诺的系统上查过：Ubuntu 22.04、24.04 和 Debian 12、13 都有 pkexec 这个包名
 *（22.04 上它已经是独立的包，不叫 policykit-1）；Fedora 43、44、45 的 /usr/bin/pkexec 归 polkit。
 * 不带应用内更新的包也写这一条：依赖表是配置里的一张固定的表，不跟着这次出包带不带更新变。
 */
export const DEB_PKEXEC_DEPEND = "pkexec";
export const RPM_PKEXEC_DEPEND = "polkit";
/**
 * 专注（盯显示器、盯窗口）新链接的两个系统库，11-26 加。主程序是动态链接它们的，没有就起不来，所以写成
 * 硬依赖；纯终端包用的是同一个主程序，一样要。
 *
 * PipeWire 客户端库（Wayland 上经门户服务拿到画面以后从它读帧）。deb：Ubuntu 24.04 上真包名是
 * libpipewire-0.3-0t64（它 Provides 旧名），Ubuntu 22.04、Debian 12 上是 libpipewire-0.3-0；和声卡库一样真包名写前面。
 * rpm 写库名，Fedora 43 上由 pipewire-libs 提供。11-25 在这四个系统的裸容器里真装过：版本依次是 1.0.5、0.3.48、
 * 0.3.65、1.4.11，都装得上；Debian 13 和 Fedora 44、45 没装过。不写版本下限：主程序是对着 Ubuntu 22.04 的 0.3.48
 * 头文件编的，按承诺的最老系统来，试编的小程序要的 pw_、spa_ 符号在 0.3.48 的库里都有。
 * 代价：只是库，不要求 PipeWire 的守护程序；但 Ubuntu 22.04 的库包「推荐」pipewire、Fedora 43 的对它是弱依赖，
 * 包管理器按默认设置会把守护程序一起装上（同一次量的：22.04 不装推荐的 6 个包、默认 83 个包），没有桌面的机器上
 * 用不着，纯终端包的安装说明要写上不装它的命令（规划 11-25 定）。
 *
 * xcb（X11 上取画面、列窗口）：用到的几个扩展的结构是 xcb 这个 crate 自己生成的，按它的源码只链 libxcb.so.1 一个库
 *（11-25 读的 xcb 1.7.0 源码；带专注的主程序出包以后要拿它实际的 NEEDED 再对一遍）。GTK 本来就会把它带进来，
 * 这里点名写着，不靠别人带。
 */
export const DEB_PIPEWIRE_DEPEND = ["libpipewire-0.3-0t64", "libpipewire-0.3-0"].join(
  DEB_ALTERNATIVE_JOIN,
);
export const RPM_PIPEWIRE_DEPEND = "libpipewire-0.3.so.0()(64bit)";
export const DEB_XCB_DEPEND = "libxcb1";
export const RPM_XCB_DEPEND = "libxcb.so.1()(64bit)";
/**
 * 托盘（tauri 的 tray-icon 运行时加载这个库）。方案 C 以后 tauri 是 gui feature 后面的可选依赖，打包工具认不出
 * 应用开了 tray-icon，不再自动写它（12-03 p1203d 包检查拦下），所以也在 tauri.linux.conf.json 里手写。
 */
export const DEB_TRAY_DEPEND = "libayatana-appindicator3-1";
export const RPM_TRAY_DEPEND = "libayatana-appindicator3.so.1()(64bit)";

/**
 * 两种包都必须声明的依赖。deb 写包名，rpm 写库名（各发行版包名不同，库名一样；音视频插件包例外，见上）。
 * 版本约束不比对，只看名字在不在。
 * 打包工具只自动写 webkit、gtk 这两条（托盘本来也自动写，方案 C 以后不写了，见 DEB_TRAY_DEPEND），
 * 其余的要在 tauri.linux.conf.json 里手写：
 * 主程序直接链接的库里，ALSA（录音）、D-Bus（钥匙串）、OpenSSL、PipeWire（专注）不保证被那三条间接带上，
 * 漏写的话装得上但一启动就报缺库。Fedora 45 默认的 OpenSSL 已经不是 3，libssl.so.3 在
 * 单独的兼容包里，只有按库名声明才装得上它。Ubuntu 24.04 上 libasound2 是虚名且有两个提供者，
 * 干净系统会装成缺符号的 OSS 兼容库、主程序启动即退，所以真包名 libasound2t64 写在前面。
 */
export const REQUIRED_DEPENDS = {
  [PKG_KIND.DEB]: [
    "git",
    "bubblewrap",
    DEB_ALSA_DEPEND,
    "libdbus-1-3",
    "libssl3",
    DEB_PKEXEC_DEPEND,
    DEB_PIPEWIRE_DEPEND,
    DEB_XCB_DEPEND,
    "libwebkit2gtk-4.1-0",
    "libgtk-3-0",
    DEB_TRAY_DEPEND,
  ],
  [PKG_KIND.RPM]: [
    "git",
    "bubblewrap",
    "libasound.so.2()(64bit)",
    "libdbus-1.so.3()(64bit)",
    "libssl.so.3()(64bit)",
    "libcrypto.so.3()(64bit)",
    RPM_MEDIA_PLUGINS_DEPEND,
    RPM_PKEXEC_DEPEND,
    RPM_PIPEWIRE_DEPEND,
    RPM_XCB_DEPEND,
    "libwebkit2gtk-4.1.so.0()(64bit)",
    "libgtk-3.so.0()(64bit)",
    RPM_TRAY_DEPEND,
  ],
};

/**
 * 界面语言里阿拉伯文、孟加拉文、泰文的字体。应用自己不带字体，系统里没有认得这三种文字的字体时，语言菜单里
 * 这三行是空白（虚拟机实测碰到过）。写成「推荐」不写成硬依赖：缺了只是这三行不显示，应用照样能用；包管理器
 * 默认会装推荐的包，关掉这个设置的系统上不装，那是用户自己选的。
 *
 * rpm：Fedora 43、44、45 的源里都有这三个按语言起名的字体总包，各带进一款 Noto 字体。11-25 在三个系统的裸容器里
 * 装过：装前三种语言都是 0 个字体家族，装后各 1 个；Fedora 44 上连依赖 8 个包，下载 302 KiB、装上 452 KiB。
 */
export const RPM_FONT_RECOMMENDS = ["default-fonts-ar", "default-fonts-bn", "default-fonts-th"];
/**
 * deb：11-25 按默认桌面会装的字体包量过四个系统。Ubuntu 22.04、24.04 三种语言本来都有字体；Debian 12、13
 * 的默认桌面阿拉伯文有（DejaVu），孟加拉文、泰文是 0。所以只推荐这两种，各用一个一二百 K 的小字体包，每条后面
 * 跟一个备选 fonts-noto-core（一个包管几十种文字，下载 12M）：一条里只要有一个已经装着，apt 就什么都不加——
 * Ubuntu 22.04 默认装着前面的小包、24.04 默认装着 fonts-noto-core，两边都不多装东西；Debian 上两个都没有，
 * 装前面的小包（Debian 12 上连它们自己推荐的共 4 个包，下载 375 kB、装上 812 kB）。四个系统的源里这三个包都有。
 * 备选要写在后面：一条里一个都没装时 apt 装的是第一个。
 */
export const DEB_FONT_RECOMMENDS = [
  "fonts-lohit-beng-bengali | fonts-noto-core",
  "fonts-tlwg-garuda-ttf | fonts-noto-core",
];
/**
 * 中文、日文、韩文的字体。界面语言里有这三种，对话、文件和网页里的中文更不只在语言菜单那一处：系统里一款认得它们的
 * 字体都没有时，这些字画出来是方框。和上面三种文字一样写成「推荐」，只写给默认装出来没有这种字体的系统。
 *
 * deb，图形包和纯终端包都推荐。11-25 按默认桌面会装的字体包量过四个系统：Ubuntu 22.04、24.04 的默认桌面
 * 本来就装着 fonts-noto-cjk（已经装着的系统上 apt 什么都不加）；Debian 12、13 的默认桌面（英文安装）简体中文、韩文
 * 是 0，日文有 1 个。同一天在四个系统的裸容器里真装过（不装推荐的）：只多这一个包，下载 56.5～61.2 MB、装上
 * 93.2～93.4 MB，装之前简体中文、日文、韩文都是 0，装之后各 15 个字体家族。
 */
export const DEB_CJK_FONT_RECOMMENDS = ["fonts-noto-cjk"];
/**
 * rpm，只有纯终端包推荐（package-flavor.mjs）。Fedora 按用途起名的字体总包，带进一款中日韩合一的 Noto 字体。
 * 11-25 在 Fedora 43、44、45 的裸容器里量过：装之前简体中文、日文、韩文都是 0；不装推荐的装它，连带进来的
 * google-noto-sans-cjk-vf-fonts 共 2 个包，下载 14 MiB、装上 31 MiB，装之后三种各 1 个字体家族。
 * 图形包的 rpm 不写这一条：同一次让 dnf 模拟装默认工作站那一套（workstation-product-environment），三个版本
 * 要装的包里都已经有 default-fonts-cjk-sans、-mono、-serif 和它们带的字体，默认桌面不缺。
 */
export const RPM_CJK_FONT_RECOMMENDS = ["default-fonts-cjk-sans"];
/**
 * glibc 下限（对齐稿 v2 §9.2）：我们自己编的程序最高只许要求 MAX_GLIBC_VERSION（编译容器是 Ubuntu 22.04），
 * 纯终端包把它写进依赖，装不上的系统在装的时候就说清楚，不等到起不来。图形包靠 GTK、WebKitGTK 那几条带进来。
 * 写法里有版本，dependencyClauses、rpm 查依赖都只取名字，比对时 deb 是 libc6、rpm 是整串（括号里没有空格）。
 */
export const DEB_GLIBC_DEPEND = "libc6 (>= 2.35)";
export const RPM_GLIBC_DEPEND = "libc.so.6(GLIBC_2.35)(64bit)";
/**
 * rpm：GNOME 桌面上经门户服务出的「打开」「保存」文件对话框，xdg-desktop-portal-gnome 是转交给文件管理器来画的。
 * 11-23 在没装 nautilus 的 Fedora 44 虚拟机里量到：系统自带的文本编辑器按保存，等 20 秒也没有对话框，用户日志里是
 * `Delegated FileChooser call failed: The name is not activatable`；装上（连依赖 8 个包，下载 3 MiB、多占 17 MiB）
 * 对话框就出来了。量到的是系统自带的编辑器，应用自己的文件对话框走不走这条路没有单独量过；装在精简过的桌面上
 * 碰到了很难看出原因，所以先写成「推荐」。deb 不写：同一天在没装 nautilus 的 Ubuntu 24.04 虚拟机里（只有
 * xdg-desktop-portal-gtk）保存对话框出得来。纯终端包没有桌面上的对话框，不带这一条。
 * 代价：不是 GNOME 的系统上 dnf 按默认设置也会把它装上，没有桌面库的系统上带进来的很多（11-25 在 Fedora 43、44、45
 * 的裸容器里问过，不装推荐的也要 219～275 个包、下载 171～193 MiB、装上 660～708 MiB）。真装检查因此不装它，只问
 * 源里有没有这个名字（verify-install.sh 的 SESSION_ONLY_RECOMMENDS，同口径）。
 */
export const RPM_FILE_CHOOSER_RECOMMENDS = ["nautilus"];
/**
 * 门户服务，11-26 加，两种包都推荐：专注在 Wayland 上盯显示器、盯窗口，是经它让用户点选并拿到画面的。写成「推荐」
 * 不写成硬依赖：X11 上不经它，缺了只是 Wayland 上这一项用不了。只写门户服务本身，不点名后端（-gnome、-kde、-gtk
 * 跟桌面走，桌面自己会带）。11-25 查过 Ubuntu 22.04、24.04，Debian 12，Fedora 43 的源里都是这个名字
 *（版本 1.14.4、1.18.4、1.16.0、1.20.4）；Debian 13 和 Fedora 44、45 没查过，真装检查会逐个系统问源里有没有。
 * 纯终端包没有桌面会话，不带这一条。
 */
export const PORTAL_RECOMMENDS = ["xdg-desktop-portal"];
/**
 * 推荐的包里只在桌面会话里才用得上的那几个：真装检查在裸容器里不装它们，只问源里有没有这个名字
 *（verify-install.sh 的 SESSION_ONLY_RECOMMENDS，同口径，由 package-desktop.test.mjs 比对）。文件管理器为什么不装
 * 见上面；门户服务要有会话总线和桌面的后端才起得来，裸容器里装上也验不出什么（它在裸容器里要带进多少包没量过）。
 */
export const SESSION_ONLY_RECOMMENDS = [...RPM_FILE_CHOOSER_RECOMMENDS, ...PORTAL_RECOMMENDS];
/**
 * 图形包必须带的推荐依赖，只看名字在不在（deb 的一条是「甲 | 乙」，连顺序一起比）。打包配置里写的必须
 * 正好是这几条（package-core.test.mjs 比对）。纯终端包的另列，在 package-flavor.mjs。
 */
export const REQUIRED_RECOMMENDS = {
  [PKG_KIND.DEB]: [...DEB_FONT_RECOMMENDS, ...DEB_CJK_FONT_RECOMMENDS, ...PORTAL_RECOMMENDS],
  [PKG_KIND.RPM]: [...RPM_FONT_RECOMMENDS, ...RPM_FILE_CHOOSER_RECOMMENDS, ...PORTAL_RECOMMENDS],
};
/**
 * 真装检查（verify-install.sh）把包推荐的那几个装上以后，逐个问系统有没有认得这种语言的字体；写法是 fontconfig
 * 认的语言代号。和脚本里的 FONT_LANGS 同口径，由 package-desktop.test.mjs 比对。只问两种包都推荐了字体的那三种：
 * 中日韩文只有 deb 推荐，装上以后有没有字体是单独量的（见 DEB_CJK_FONT_RECOMMENDS）；它的名字写错的话补装那一步就过不去。
 */
export const FONT_CHECK_LANGS = ["ar", "bn", "th"];
/** 查 rpm 的推荐依赖用的选项，输出一行一条，没有就是空的。 */
export const RPM_RECOMMENDS_QUERY = "--recommends";

export const ENTRY_TYPE = { FILE: "file", DIR: "dir", LINK: "link", OTHER: "other" };
/**
 * 打包工具把符号链接都换成了副本，包里出现别的类型说明有东西绕过了它。唯一的例外是包型自己登记的软链
 *（纯终端包里用户敲的那条命令，TERMINAL_BIN_LINKS，package-flavor.mjs 的 binLinks），连指向一起查。
 */
export const ALLOWED_ENTRY_TYPES = [ENTRY_TYPE.FILE, ENTRY_TYPE.DIR];
export const ROOT_OWNER_NAMES = ["root", "0"];

const SETUID_BIT = 0o4000;
const SETGID_BIT = 0o2000;
const GROUP_WRITE_BIT = 0o020;
const OTHER_WRITE_BIT = 0o002;
/** 同组可写和其他人可写；准备内置运行时的时候就去掉（runtimes-modes.mjs），不等到包检查才报。 */
export const SHARED_WRITE_BITS = GROUP_WRITE_BIT | OTHER_WRITE_BIT;
/** 同组可写、其他人可写、带特权位的文件装成 root 属主后是提权入口，一律不许进包。 */
export const FORBIDDEN_MODE_BITS = SETUID_BIT | SETGID_BIT | SHARED_WRITE_BITS;
export const ANY_EXEC_BITS = 0o111;
export const PERMISSION_MASK = 0o7777;
/** 报错里权限按八进制显示，和 ls、chmod 用的写法一致。 */
export const OCTAL = 8;
export const FILE_TYPE_MASK = 0o170000;
export const FILE_TYPE_BITS = {
  0o100000: ENTRY_TYPE.FILE,
  0o040000: ENTRY_TYPE.DIR,
  0o120000: ENTRY_TYPE.LINK,
};

/**
 * 装到磁盘上的总大小上限，只降不升。11-13 的包是 1360 MiB，其中约 395 MiB 是符号链接被换成
 * 副本多出来的；去掉副本、Python 换成去掉调试信息的那一版之后，11-20 的包是 730.5 MiB。
 * 上限比它多留约 70 MiB，给还没进包的 Linux 版 ffmpeg 和更新小程序；一个大文件的副本
 * （node 约 119 MiB、主程序约 180 MiB）再混进来会直接破线。
 */
export const MAX_INSTALLED_BYTES = 800 * BYTES_PER_MIB;
/** 低于这个大小说明内置运行时或 sidecar 没打进去。 */
export const MIN_INSTALLED_BYTES = 500 * BYTES_PER_MIB;

/** 一次报错最多列这么多条路径，其余只报个数：权限出错时往往是上万个文件一起错。 */
export const MAX_LISTED_PATHS = 5;

export const VERSION_FLAG = "--version";
/** ffmpeg 的选项都是单横线，不认 --version。 */
export const FFMPEG_VERSION_FLAG = "-version";
/** npm、npx、pip 的版本跟着运行时走，不单独锁，只要求输出里有一个版本号样子的词。 */
export const VERSION_LIKE = /(^|\s)v?\d+\.\d+(\.\d+)?(\s|$)/;
/** 装好的包上执行程序时用的 PATH：不含内置目录，证明各程序不靠 PATH 找同伴。 */
export const CLEAN_PATH = "/usr/bin:/bin";

/** deb 控制区里打包工具自己写的两个文件，不算安装脚本。 */
export const DEB_CONTROL_BASE = ["control", "md5sums"];
/** rpm 里会在安装、卸载、校验时以 root 身份执行的内容：各阶段脚本和三类触发器。 */
export const RPM_HOOK_TAGS = [
  "PREIN",
  "POSTIN",
  "PREUN",
  "POSTUN",
  "PRETRANS",
  "POSTTRANS",
  "VERIFYSCRIPT",
  "TRIGGERSCRIPTS",
  "FILETRIGGERSCRIPTS",
  "TRANSFILETRIGGERSCRIPTS",
];
/**
 * 登记的安装脚本：包里的名字 → 仓库里的源文件（相对仓库根）。deb 的名字是控制区成员名
 * （postinst、prerm、conffiles、triggers 等），rpm 的名字是 RPM_HOOK_TAGS 里的标签。
 * 这些内容装包时以 root 身份生效，包里多一个、少一个或和源文件对不上都不放行。
 *
 * deb 的两个脚本装卸沙箱启动器的 AppArmor 配置：Ubuntu 24.04 默认不许普通程序建 user namespace，
 * 不挂这份配置 bubblewrap 起不来（规则见 src-tauri/sandbox-launcher/apparmor/README.md）。
 * rpm 不带这两个：Fedora 用 SELinux，不用 AppArmor。
 *
 * rpm 带一段卸载后脚本：包的清单里目录只登记了安装目录本身，卸载时文件删了、子目录全留着
 *（11-21 在 Fedora 44 上实测留下 2083 个空目录）。脚本只在真卸载时删这些空目录，升级时不动。
 * deb 不用：dpkg 自己会删空了的目录。
 *
 * 两种包的卸载后脚本还各管一件：删更新安装小程序的缓存目录（UPDATE_CACHE_DIR）。deb 只在 purge 时删，
 * rpm 没有 purge，在真卸载时删；升级时都不动（小程序可能正从里面装包）。
 */
export const REGISTERED_HOOKS = {
  [PKG_KIND.DEB]: {
    postinst: PRODUCT_FILES.DEB_POSTINST,
    postrm: PRODUCT_FILES.DEB_POSTRM,
  },
  [PKG_KIND.RPM]: {
    POSTUN: RPM_POSTUN_SOURCE,
  },
};
/**
 * 安装脚本要用到的只读文件：包里的路径 → 仓库里的源文件（相对仓库根）。登记在哪种包下，就只有
 * 那种包带、而且必须带：脚本找不到它会不声不响地什么都不装，别的包带着它则没有东西来管它。
 * AppArmor 配置不直接放进包的 /etc/apparmor.d/：那是 AppArmor 4.0 的写法，老系统加载会报错，
 * 由 postinst 在需要的系统上复制过去。
 */
export const HOOK_PAYLOAD_FILES = {
  [PKG_KIND.DEB]: {
    [LAYOUT.apparmorPackaged]: PRODUCT_FILES.APPARMOR_PROFILE,
  },
  [PKG_KIND.RPM]: {},
};
/** 安装脚本要用的文件是数据，不该能执行。 */
export const HOOK_PAYLOAD_MODE = 0o644;

export const TOOL = { DPKG_DEB: "dpkg-deb", RPM: "rpm", SHELL: "sh" };
/**
 * dpkg-deb -c 显示的是包里写的属主名字，名字可以和数字 id 对不上；装到系统里算数的是数字 id，
 * 所以自己接 tar 并要求按数字显示。包文件路径用位置参数传，不拼进命令文本。
 */
export const DEB_LISTING_SCRIPT = 'dpkg-deb --fsys-tarfile "$1" | tar --numeric-owner -tvf -';
export const DEB_CONTROL_LISTING_SCRIPT = 'dpkg-deb --ctrl-tarfile "$1" | tar -tf -';
/**
 * 把包里匹配 $3 的文件取到目录 $2。成员名 deb 不带前导 ./、rpm 带（11-20 实测），
 * 所以都用通配，不写死完整路径。
 */
export const EXTRACT_SCRIPT = {
  [PKG_KIND.DEB]: 'dpkg-deb --fsys-tarfile "$1" | tar -x -C "$2" --wildcards --no-anchored "$3"',
  [PKG_KIND.RPM]: 'cd "$2" && rpm2cpio "$1" | cpio -id --quiet "*/$3"',
};
/**
 * 要查 glibc 要求的程序，都是我们自己编的：取文件用的通配 → 取出来的程序（binPrograms 是这种包型的
 * /usr/bin 程序，软链不在内）。分开取是因为缺一组时另一组照样要查。内置的 Python、Node、rg 是上游编好的，
 * 不在这里查，靠装好的包上逐个执行。
 */
export const glibcChecked = (binPrograms) => [
  [`${BIN_DIR.slice(1)}/${PKG_NAME}*`, binPrograms],
  [BUNDLED_PROGRAM.FFMPEG.slice(1), [BUNDLED_PROGRAM.FFMPEG]],
];
export const EXTRACT_DIR_PREFIX = "stabledge-check-package-";
/** 一万多个文件的清单约 1.5 MB，留足余量。 */
export const MAX_TOOL_OUTPUT_BYTES = 64 * BYTES_PER_MIB;

/** rpm --queryformat 的字段分隔；文件名里不会出现制表符。 */
export const RPM_FIELD_SEP = "\t";
export const RPM_FILE_QUERY = [
  "%{FILEMODES:octal}",
  "%{FILEUSERNAME}",
  "%{FILEGROUPNAME}",
  "%{FILESIZES}",
  "%{FILECAPS}",
  "%{FILENAMES}",
  // 软链的指向，不是软链的是空的。放在文件名后面：旧的五栏写法照样解得出前面几栏。
  "%{FILELINKTOS}",
].join(RPM_FIELD_SEP);
/**
 * 没有特权能力时这一栏的两种写法：整个包都没有这个标签时 rpm 输出 (none)（11-20 的包就是这样），
 * 包里有别的文件带了而这个文件没带时是空的（11-20 用现做的小包实测）。
 */
export const RPM_NO_CAPS = ["", "(none)"];
/** 顺序和 package-core.mjs 的 rpmMetadata 拆字段的顺序一致；说明可以有多行，必须放在最后。 */
export const RPM_INFO_TAGS = [
  "NAME",
  "VERSION",
  "RELEASE",
  "ARCH",
  "SUMMARY",
  "LICENSE",
  "URL",
  "DESCRIPTION",
];
/** 用一个不会出现在正文里的标记隔开各字段。 */
export const RPM_INFO_SEP = "\u001f";

export const DEB_FIELD = {
  PACKAGE: "Package",
  VERSION: "Version",
  ARCH: "Architecture",
  MAINTAINER: "Maintainer",
  HOMEPAGE: "Homepage",
  DEPENDS: "Depends",
  RECOMMENDS: "Recommends",
  DESCRIPTION: "Description",
};
/** tar -tv 一行：权限串、属主/属组、大小、日期、时间、路径（链接后面还有 " -> 目标"）。 */
export const TAR_LINE_PATTERN = /^(\S{10})\s+([^/\s]+)\/(\S+)\s+(\d+)\s+\S+\s+\S+\s+(.+)$/;
export const TAR_LINK_ARROW = " -> ";
export const TAR_HARDLINK_MARK = " link to ";
export const TAR_TYPE_CHARS = { "-": ENTRY_TYPE.FILE, d: ENTRY_TYPE.DIR, l: ENTRY_TYPE.LINK };
