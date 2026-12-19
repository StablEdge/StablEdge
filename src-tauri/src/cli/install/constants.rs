//! Agent 安装本地 CLI（W4b cli_install）的常量：安装器白名单、命令模板、超时、风险码。
//!
//! 「npm 全局 / pip 是否跑安装脚本」的默认值**只在这里定义一次**（[`CLI_INSTALL_RUN_SCRIPTS_DEFAULT`]）：
//! 是否加 `--ignore-scripts` / `--only-binary=:all:`、是否带 `runs_install_scripts` 风险码都由它推导，
//! sidecar 与前端只转述宿主给出的 args / risk，不留副本。
//!
//! 各平台不一样的那部分（能用哪些来源、pip 装到哪里）在 [`super::platform`]，这里的常量不分平台。
//! 系统包管理器来源自己的数据（提权程序、安装器、固定参数、包名规则、时限）在 [`super::system_pkg`]。

use super::system_pkg::ELEVATOR_PROGRAM;
use std::time::Duration;

/// 安装脚本开关：为真表示允许该安装器跑包的安装脚本（npm lifecycle / pip 源码构建）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunScripts {
    pub npm_global: bool,
    pub pip: bool,
}

/// 用户已确认（Q250）：npm 全局与 pip 默认允许安装脚本，审批卡上标 `runs_install_scripts`。
/// npx 固定不跑安装脚本（Agent 关不掉）；winget 没有这一项。
pub const CLI_INSTALL_RUN_SCRIPTS_DEFAULT: RunScripts = RunScripts {
    npm_global: true,
    pip: true,
};

/// 安装器白名单：来源名 → 允许解析到的程序名（去掉 `.exe` / `.cmd` 后缀、不区分大小写）。
/// 只用于校验来源与风险评估，不是无人值守放行名单（无人值守一律拒绝）。
pub const CLI_INSTALLER_ALLOWLIST: &[(&str, &[&str])] = &[
    (SOURCE_WINGET, &[WINGET_PROGRAM]),
    (SOURCE_NPM, &[NPM_PROGRAM, NPX_PROGRAM]),
    (SOURCE_PIP, &[PYTHON_PROGRAM]),
    (SOURCE_SYSTEM, &[ELEVATOR_PROGRAM]),
];
pub const SOURCE_WINGET: &str = "winget";
pub const SOURCE_NPM: &str = "npm";
pub const SOURCE_PIP: &str = "pip";
/// 系统包管理器：经带图形授权的提权程序，以管理员身份执行系统自带的安装器（见 [`super::system_pkg`]）。
pub const SOURCE_SYSTEM: &str = "system";

/// 安装器程序名（按 PATH / PATHEXT 解析成绝对路径后执行，不经 shell）。
pub const WINGET_PROGRAM: &str = "winget";
pub const NPM_PROGRAM: &str = "npm";
pub const NPX_PROGRAM: &str = "npx";
pub const PYTHON_PROGRAM: &str = "python";
/// pip 装进用户级目录时用的解释器文件名；PATH 里逐目录找它。
pub const PYTHON_EXE_FILE: &str = "python.exe";

/// 商店别名目录（`WindowsApps\python*.exe` 是安装引导，不是解释器），pip 跳过它（按路径段、不区分大小写）。
pub const WINDOWS_APPS_DIR_NAME: &str = "WindowsApps";
/// winget 只以商店别名形式存在时的位置：`%LOCALAPPDATA%\Microsoft\WindowsApps\winget.exe`。
pub const ENV_LOCALAPPDATA: &str = "LOCALAPPDATA";
pub const WINDOWS_APPS_SEGMENTS: &[&str] = &["Microsoft", WINDOWS_APPS_DIR_NAME];
pub const WINGET_EXE_FILE: &str = "winget.exe";
/// 去扩展名比对白名单时认的后缀。
pub const PROGRAM_EXTENSIONS: &[&str] = &[".exe", ".cmd", ".bat"];
/// 经批处理入口执行的后缀：参数里不能有 `CMD_UNSAFE_CHARS`。
pub const BATCH_EXTENSIONS: &[&str] = &["cmd", "bat"];

/// 命令模板：`winget install --id <pkg> --exact …`。
pub const WINGET_ARGS_HEAD: &[&str] = &["install", "--id"];
pub const WINGET_ARGS_TAIL: &[&str] = &[
    "--exact",
    "--source",
    "winget",
    "--silent",
    "--accept-source-agreements",
    "--accept-package-agreements",
    "--disable-interactivity",
];
/// `npm install --global --prefix <应用自有 prefix> --no-fund --no-audit [--ignore-scripts] <pkg>`。
/// prefix 走命令行参数：npm 配置里命令行优先级最高，用户的 `NPM_CONFIG_PREFIX` 或 .npmrc 里的 prefix
/// 都盖不过它；审批卡上也能看到装到哪里。
pub const NPM_GLOBAL_ARGS: &[&str] = &["install", "--global"];
pub const NPM_PREFIX_FLAG: &str = "--prefix";
pub const NPM_GLOBAL_ARGS_TAIL: &[&str] = &["--no-fund", "--no-audit"];
pub const NPM_IGNORE_SCRIPTS_FLAG: &str = "--ignore-scripts";
/// `python -m pip install [--user] --no-input --disable-pip-version-check [--only-binary=:all:] <pkg>`。
/// `--user` 只在落点是用户级目录（[`PipTarget::UserSite`](super::platform::PipTarget)）时带。
pub const PIP_ARGS_HEAD: &[&str] = &["-m", "pip", "install"];
pub const PIP_USER_FLAG: &str = "--user";
pub const PIP_ARGS_TAIL: &[&str] = &["--no-input", "--disable-pip-version-check"];
pub const PIP_ONLY_BINARY_FLAG: &str = "--only-binary=:all:";

/// 包名允许的标点（其余只能是 ASCII 字母数字）；不得以 `-` 开头（防止被当成开关）。
pub const PACKAGE_EXTRA_CHARS: &[char] = &['@', '/', '.', '_', '-'];
pub const PACKAGE_FORBIDDEN_LEAD: char = '-';
/// npm 包名长度上限 214；其他来源沿用同一上限。
pub const PACKAGE_MAX_LEN: usize = 214;
pub const SCOPE_MARK: char = '@';
pub const SCOPE_SEPARATOR: char = '/';
pub const VERSION_MARK: char = '@';
/// 包名不能以这些字符开头（`.` 开头是相对路径、`_` 开头 npm 不收）。
pub const NAME_FORBIDDEN_LEADS: &[char] = &['.', '_'];
/// 本地包文件后缀（不区分大小写）：npm 会把 `foo.tgz` / `x.tar` 当本地文件装，pip 会把
/// `.whl` / `.zip` / `.tar.gz` 当本地包装。包名本体（去掉版本 / extras）或整串以这些结尾一律拒绝。
pub const LOCAL_PACKAGE_SUFFIXES: &[&str] = &[
    ".tgz", ".tar", ".tar.gz", ".tar.bz2", ".tar.xz", ".whl", ".zip", ".egg",
];
/// 剥离 pip 版本约束 / extras / 环境标记时的切分字符（取第一个出现处之前的部分）。
pub const PACKAGE_SPEC_DELIMITERS: &[char] = &['[', '=', '<', '>', '!', '~', ';', ' '];
/// 安装器工作目录（每次调用新建的空临时目录）的名字前缀。
pub const CLI_INSTALL_WORKDIR_PREFIX: &str = "stabledge-cli-install-";

/// 安装超时（秒）：超时由 `run_oneshot` 回收进程，结果带 `partial_install_hint`。
pub const CLI_INSTALL_TIMEOUT_SECS: u64 = 600;
/// 安装输出的截断上限（字节）；失败时只把末尾一段写进消息。
pub const CLI_INSTALL_OUTPUT_MAX_BYTES: usize = 16_384;
pub const INSTALL_FAILURE_DETAIL_MAX_CHARS: usize = 400;
/// 安装后定位用的探测（`npm prefix -g`、pip user scripts）等待上限。
pub const CLI_INSTALL_PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// winget 视为成功的返回码：已安装、没有可用更新、安装器报已安装（winget-cli returnCodes.md）。
pub const WINGET_OK_EXIT_CODES: &[i32] = &[
    0x8A15_0061_u32 as i32,
    0x8A15_002B_u32 as i32,
    0x8A15_010D_u32 as i32,
];
pub const EXIT_SUCCESS: i32 = 0;

/// 风险码：npm 全局 / pip 可能从源码构建并执行安装脚本。
pub const RISK_RUNS_INSTALL_SCRIPTS: &str = "runs_install_scripts";
/// 风险码：已登记同名条目（有路径或是 npx 来源），安装后不改动原登记、只重新检测。
pub const RISK_EXISTING_ENTRY_KEPT: &str = "existing_entry_kept";
/// 风险码：以管理员身份安装，密码框弹在这台电脑的屏幕上，要有人在电脑前输入管理员密码。
/// 取值与 `security::approval_ticket::decide::RISK_NEEDS_ADMIN` 相同（有测试对齐）：带这个码的安装，
/// 宿主审批核验一律要一张用户本人点过的批准，安全确认关闭、「本轮始终允许」、无人值守的权限档都免不掉。
pub const RISK_NEEDS_ADMIN: &str = "needs_admin";
/// 风险码：装的是系统软件包，留在系统里，卸载应用时不会移除。
pub const RISK_STAYS_IN_SYSTEM: &str = "stays_in_system";
/// 风险码：开始安装后不能取消（装到一半被结束会损坏系统的软件包数据库）。
pub const RISK_CANNOT_BE_CANCELLED: &str = "cannot_be_cancelled";
