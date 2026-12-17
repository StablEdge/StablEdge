/**
 * prepare-runtimes 的具名常量：退出码、环境变量名、目录布局、超时。
 * 布局与 src-tauri/src/runtime_bin.rs 的非 Windows 分支同口径。
 */

export const LOG_PREFIX = "[prepare-runtimes]";
export const SUPPORTED_PLATFORM = "linux";

export const EXIT = {
  OK: 0,
  UNEXPECTED: 1,
  USAGE: 2,
  UNSUPPORTED_PLATFORM: 3,
  LOCK_INVALID: 4,
  TARGET_NOT_EMPTY: 5,
  DOWNLOAD_FAILED: 6,
  CHECKSUM_MISMATCH: 7,
  EXTRACT_FAILED: 8,
  PIP_FAILED: 9,
  RELOCATE_FAILED: 10,
  SELF_CHECK_FAILED: 11,
  LINK_FIX_FAILED: 12,
  OMIT_FAILED: 13,
  LICENSE_FAILED: 14,
};

export const RUNTIME = {
  PYTHON: "python",
  NODE: "node",
  RIPGREP: "ripgrep",
};
export const RUNTIME_NAMES = [RUNTIME.PYTHON, RUNTIME.NODE, RUNTIME.RIPGREP];

/** 每样运行时一个镜像前缀变量，替换锁文件里的 defaultMirror。 */
export const MIRROR_ENV = {
  [RUNTIME.PYTHON]: "STABLEDGE_PYTHON_MIRROR",
  [RUNTIME.NODE]: "STABLEDGE_NODE_MIRROR",
  [RUNTIME.RIPGREP]: "STABLEDGE_RIPGREP_MIRROR",
};

/** process.arch → 锁文件 archs 的键（上游包名用的写法）。 */
export const ARCH_KEYS = {
  x64: "x86_64",
  arm64: "aarch64",
};

export const CLI_OPTION = {
  ONLY: "only",
  DRY_RUN: "dry-run",
  CACHE_DIR: "cache-dir",
  RESOURCES_DIR: "resources-dir",
  HELP: "help",
};

export const LOCK_FILE_NAME = "runtimes.lock.json";
export const LOCK_SCHEMA_VERSION = 1;

/** 锁文件里每项都必须非空的字段；模板里引用到的占位符另行校验。 */
export const LOCK_REQUIRED_ENTRY_FIELDS = [
  "version",
  "defaultMirror",
  "pathTemplate",
  "fileTemplate",
];
export const LOCK_REQUIRED_ARCH_FIELDS = ["target", "sha256"];
export const TEMPLATE_FILE_VAR = "file";
export const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
export const PLACEHOLDER_PATTERN = /\{([a-zA-Z0-9_]+)\}/g;

/** 资源目录 = <仓库根>/src-tauri/resources。 */
export const RESOURCES_REL = ["src-tauri", "resources"];

/** 各运行时相对资源目录的放置位置；ripgrep 的 Linux 源目录由 Linux 配置映射到包内 ripgrep/。 */
export const TARGET_REL = {
  [RUNTIME.PYTHON]: ["python"],
  [RUNTIME.NODE]: ["node"],
  [RUNTIME.RIPGREP]: ["linux", "ripgrep"],
};

/** 目标目录里唯一允许预先存在的条目（仓库里跟踪的说明文件）。 */
export const ALLOWED_PREEXISTING = ["README.md"];

export const PYTHON_BIN_DIR = "bin";
export const PYTHON_EXE = "python3";
/** 不带版本号的名字：终端里直接敲 python 时要落到内置这一份。 */
export const PYTHON_ALIAS = "python";
export const NODE_BIN_DIR = "bin";
export const NODE_EXE = "node";
export const NPM_SCRIPT = "npm";
export const NPX_SCRIPT = "npx";
export const RG_EXE = "rg";
/**
 * ripgrep 上游包里的许可文件，原名原样放在 rg 旁边随包分发（和 resources/ffmpeg/ 的做法一致）：
 * COPYING 说明双许可，另两个是两份许可的全文。Node 的 LICENSE 在上游包根目录，跟着整包解出来；
 * Python 的不在包根（见下面 PYTHON_LICENSE_FILE），要单独挪一份。
 */
export const RG_LICENSE_FILES = ["COPYING", "LICENSE-MIT", "UNLICENSE"];
/** check-bundle.mjs 的 darwin 清单要求 bin/pip3，Linux 沿用同一布局。 */
export const PIP_SCRIPT = "pip3";
/**
 * 发版检查 scripts/check-release-resources.mjs 要求：Python 资源目录除了 README.md 还有别的文件时，
 * 根上必须有这份许可文件。python-build-standalone 把它放在 lib/python<主.次>/LICENSE.txt，
 * 包根没有，所以解压后由 runtimes-license.mjs 照原样复制一份到根上（内容不改）。
 */
export const PYTHON_LICENSE_FILE = "LICENSE.txt";

/** 解压后必须存在的相对路径（相对各自目标目录），缺失说明 strip 层数或包结构不对。 */
export const EXPECTED_LAYOUT = {
  [RUNTIME.PYTHON]: [
    [PYTHON_BIN_DIR, PYTHON_EXE],
    [PYTHON_BIN_DIR, PIP_SCRIPT],
  ],
  [RUNTIME.NODE]: [
    [NODE_BIN_DIR, NODE_EXE],
    [NODE_BIN_DIR, NPM_SCRIPT],
    [NODE_BIN_DIR, NPX_SCRIPT],
  ],
  [RUNTIME.RIPGREP]: [[RG_EXE], ...RG_LICENSE_FILES.map((file) => [file])],
};

export const TAR_COMMAND = "tar";
/**
 * --skip-old-files：目标目录只允许预先有 README.md，而 Node 包顶层也带 README.md，
 * 跳过已存在文件既保住仓库说明又满足“不覆盖已有文件”。
 * --no-same-owner：容器里以 root 解压时不把属主改成上游打包机的 uid。
 * --preserve-permissions：不受当前 umask 影响，保住可执行位。
 */
export const TAR_BASE_FLAGS = [
  "--extract",
  "--no-same-owner",
  "--preserve-permissions",
  "--skip-old-files",
];

export const PIP_MODULE_INSTALL = ["-m", "pip", "install"];
export const PIP_INSTALL_FLAGS = ["--disable-pip-version-check", "--no-warn-script-location"];
/** 内置 Python 预装库的锁清单（pip requirements 格式，每个包带 sha256），由 lock-python-libs.mjs 生成。 */
export const PYTHON_LIBS_LOCK_NAME = "python-libs.lock.txt";
/**
 * --require-hashes：清单里没有的包、哈希对不上的文件一律装不上，被带进来的依赖也必须在清单里。
 * --only-binary：不在构建机上现编源码包（清单里记的也只有 wheel 的哈希）。
 */
export const PIP_LOCK_FLAGS = ["--require-hashes", "--only-binary=:all:"];
export const PIP_REQUIREMENT_FLAG = "--requirement";
/** 只解析不安装；--ignore-installed 让已经装过库的解释器也给出完整清单。 */
export const PIP_RESOLVE_FLAGS = [
  "--dry-run",
  "--ignore-installed",
  "--only-binary=:all:",
  "--quiet",
];
export const PIP_REPORT_FLAG = "--report";
/** 自检和 pip 都不应看到构建机用户 site-packages 里的库。 */
export const PYTHON_ISOLATION_ENV = { PYTHONNOUSERSITE: "1" };

const MINUTE_MS = 60 * 1000;
export const DOWNLOAD_TIMEOUT_MS = 30 * MINUTE_MS;
export const PIP_TIMEOUT_MS = 20 * MINUTE_MS;
export const PROBE_TIMEOUT_MS = 2 * MINUTE_MS;

export const PARTIAL_SUFFIX = ".part";
export const TEMP_CACHE_PREFIX = "stabledge-runtimes-";

/** 判定二进制只看文件头这么多字节里有没有 NUL。 */
export const SNIFF_BYTES = 8192;
export const SHEBANG_MARK = "#!";
export const LINE_FEED = "\n";
/**
 * 可重定位首行：sh 与 Python 双解释。sh 执行 exec 那行，用脚本真实所在目录的 python3
 * 重新执行脚本；Python 把这两行当成一个字符串字面量忽略掉。
 */
export const SH_WRAPPER_FIRST_LINE = "#!/bin/sh";
export const SH_WRAPPER_EXEC_PREFIX = "'''exec' ";
export const SH_WRAPPER_END_LINE = "' '''";
export const SH_WRAPPER_LINES = 3;
export const RELOCATABLE_HEADER = [
  SH_WRAPPER_FIRST_LINE,
  `${SH_WRAPPER_EXEC_PREFIX}"$(dirname -- "$(realpath -- "$0")")/${PYTHON_EXE}" "$0" "$@"`,
  SH_WRAPPER_END_LINE,
].join(LINE_FEED);

export const BYTES_PER_MIB = 1024 * 1024;

/**
 * 打包工具不保留符号链接，一律换成目标文件的副本：指向大文件的链接让包里多出整份副本，
 * 指向脚本的链接换成副本后脚本按相对位置找不到自己的库。所以解压出来的每个链接都必须
 * 命中下面一条规则（按顺序取第一条命中的），一条都不中就判失败，升级运行时版本后多出来的
 * 链接不会悄悄进包。
 *   PROMOTE   链接指向的真文件改名成链接的名字，原名字换成启动脚本
 *   LAUNCHER  链接换成启动脚本：执行同目录的 run；passTarget 为真时把链接原来指向的文件作为第一个参数
 *   DROP      只在编译链接时用得上的名字，删掉链接（不动它指向的文件）
 *   KEEP      留给打包工具复制，目标不得超过 KEEP_LINK_MAX_BYTES
 */
export const LINK_OP = {
  PROMOTE: "promote",
  LAUNCHER: "launcher",
  DROP: "drop",
  KEEP: "keep",
};
export const KEEP_LINK_MAX_BYTES = 64 * 1024;
/** match 对的是相对各自目标目录、用 / 分隔的路径。 */
export const LINK_RULES = {
  [RUNTIME.PYTHON]: [
    // runtime_bin.rs 用的是 bin/python3，让它是真正的程序，不经过启动脚本。
    { match: /^bin\/python3$/, op: LINK_OP.PROMOTE },
    { match: /^bin\/python$/, op: LINK_OP.LAUNCHER, run: PYTHON_EXE },
    // 运行时找的是带 .1.0 的那个名字；不带的只给编译器的 -l 参数用。
    { match: /^lib\/libpython[0-9]+\.[0-9]+\.so$/, op: LINK_OP.DROP },
    { match: /^(share\/terminfo|share\/man|lib\/pkgconfig)\//, op: LINK_OP.KEEP },
    { match: /^bin\/(2to3|idle3|pydoc3|python3-config)$/, op: LINK_OP.KEEP },
  ],
  [RUNTIME.NODE]: [
    {
      match: /^bin\/(npm|npx|corepack)$/,
      op: LINK_OP.LAUNCHER,
      run: NODE_EXE,
      passTarget: true,
    },
  ],
  [RUNTIME.RIPGREP]: [],
};

/**
 * 准备好之后从内置运行时里去掉的文件。每条写明去掉的是什么（what）、为什么（why）；match 对的是
 * 相对各自目标目录、用 / 分隔的路径。每条必须正好对上一个普通文件：一个都对不上（上游改了名字或
 * 不再带它）、对上好几个，都判失败，这样升级运行时版本时这张表会被人重新看一遍。表外的文件一个都不删。
 */
export const OMIT_RULES = {
  [RUNTIME.PYTHON]: [
    {
      what: "标准库 crypt 模块的编译部分（_crypt 扩展模块）",
      match:
        /^lib\/python[0-9]+\.[0-9]+\/lib-dynload\/_crypt\.cpython-[0-9]+-[a-z0-9_]+-linux-gnu\.so$/,
      why:
        "它要系统提供 libcrypt.so.1，Fedora 43～45 只装本包时没有这个库，装后检查报缺库；" +
        "内置 Python 里只有它要这个库。crypt 模块从 3.11 起弃用、3.13 已删，应用和预装库都不用。" +
        "crypt.py 留着：去掉后 import crypt 报的是 ImportError，写明 _crypt 没有随 CPython 构建",
    },
  ],
  [RUNTIME.NODE]: [],
  [RUNTIME.RIPGREP]: [],
};

/**
 * 冻结辅助程序之后才去掉的文件（slim-runtimes.mjs，出包流程里排在冻结那一步后面），写法和 OMIT_RULES 一样。
 * 不能在准备运行时的时候就去掉：冻结用的 PyInstaller 在 Linux 上要找到解释器的共享库、把它打进冻结出来的程序，
 * 找不到就失败。冻结出来的程序带着自己那一份，之后去掉内置这一份不影响它们。
 */
export const AFTER_FREEZE_OMIT_RULES = {
  [RUNTIME.PYTHON]: [
    {
      what: "解释器的共享库（libpython3.x.so.1.0）",
      match: /^lib\/libpython[0-9]+\.[0-9]+\.so\.1\.0$/,
      why:
        "瘦身-8（维护者 12-01 代定，37 MiB）：bin/python3 自己静态带着解释器（12-02 在笔记本上 readelf 看过，" +
        "NEEDED 里没有它，扩展模块要的 Py 符号由 python3 导出），这份只给把 Python 嵌进别的程序用，应用不嵌。" +
        "包检查另查包里没有一个 ELF 点名要它（package-io.mjs 的 libpythonNeededFailures）",
    },
    {
      what: "稳定 ABI 的转发库（libpython3.so）",
      match: /^lib\/libpython3\.so$/,
      why:
        "它只是把符号转给 libpython3.x.so.1.0 的空壳，NEEDED 点名要那一份；那一份去掉以后它留着只会加载失败。" +
        "abi3 扩展模块在 Linux 上不链接它",
    },
  ],
  [RUNTIME.NODE]: [],
  [RUNTIME.RIPGREP]: [],
};

/** 进包时一共去掉的：两张表合起来。包检查按它查包里一个都没有（package-omitted.mjs）。 */
export const PACKAGED_OMIT_RULES = Object.fromEntries(
  RUNTIME_NAMES.map((name) => [name, [...OMIT_RULES[name], ...AFTER_FREEZE_OMIT_RULES[name]]]),
);

export const LAUNCHER_MODE = 0o755;
/** 写进启动脚本双引号里的路径只允许这些字符，免得要处理 shell 转义。 */
export const LAUNCHER_SAFE_PATH = /^[A-Za-z0-9._+@/-]+$/;
export const LAUNCHER_HERE_LINE = 'here="$(dirname -- "$(realpath -- "$0")")"';
