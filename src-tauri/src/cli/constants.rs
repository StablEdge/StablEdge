//! 本地 CLI 登记表的常量：文件名、检测参数、扫描候选、字段上限。

use std::time::Duration;

/// 登记表文件，位于 `<user_root>` 下（存储域 `user.cli_tools`）；内容是 `CliToolEntry` 数组。
pub const CLI_TOOLS_FILE_NAME: &str = "cli_tools.json";

/// 检测命令的参数：只取版本，不做别的。
pub const VERSION_ARG: &str = "--version";
/// `--version` 的等待上限（W4a 契约：3 秒）。
pub const DETECT_TIMEOUT: Duration = Duration::from_secs(3);
/// 版本行的字符上限：超出截断，免得异常输出撑大登记表。
pub const VERSION_MAX_CHARS: usize = 120;

/// 名称：首字符为字母或数字，其余为字母、数字、`.`、`_`、`-`，总长不超过 64。
pub const NAME_MAX_LEN: usize = 64;
pub const NAME_EXTRA_CHARS: &[char] = &['.', '_', '-'];
/// 用途说明的字符上限（与 MCP 摘要上限一致）。
pub const SUMMARY_MAX_CHARS: usize = 200;
/// 每个 CLI 最多登记几个密钥环境变量名（与一条命令最多注入的变量数一致）。
pub const SECRET_ENV_NAMES_MAX: usize = crate::security::secret_env::MAX_INJECT;

/// 扫描候选：常见的命令行工具（只按名字在 PATH 里找，不安装）。推荐目录里的 CLI（飞书、钉钉、
/// glab 等）由 `catalog::scan_names` 追加，用途预填也取目录数据（0.4.7 P2 起不在这里登记供应商）。
pub const SCAN_CANDIDATES: &[&str] = &[
    "gh",
    "git",
    "ffmpeg",
    "aws",
    "kubectl",
    "docker",
    "node",
    "npm",
    "python",
    "az",
    "gcloud",
    "terraform",
];

/// npx 条目（契约 §2.1）：按需下载执行的命令与确认版本用的 npm。Windows 上由 PATHEXT 解析成 `.cmd`。
pub const NPX_COMMAND: &str = "npx";
pub const NPM_COMMAND: &str = "npm";
/// `npm view <spec> version`：只问注册表这个精确版本在不在，不下载、不安装。
pub const NPM_VIEW_ARG: &str = "view";
pub const NPM_VIEW_FIELD: &str = "version";
/// `npm view` 要走网络，等待上限与 `--version` 的 3 秒分开。
pub const NPM_VIEW_TIMEOUT: Duration = Duration::from_secs(10);
/// 模型调用 npx 条目的写法：`npx --yes <spec>`（不弹交互确认）。
pub const NPX_YES_FLAG: &str = "--yes";
/// `npxIgnoreScripts` 为真时加在 spec 前的开关（不跑包的安装脚本）；npx 把 spec 前的 npm 布尔
/// 配置当开关解析，经 flatOptions 传到 arborist reify（npm 10 `bin/npx-cli.js`、`libnpmexec`）。
pub const NPX_IGNORE_SCRIPTS_FLAG: &str = "--ignore-scripts";
/// npx spec 的唯一规则，与前端 `src/features/abilities/cli/` 的正则逐字同义：`<包名>@<x.y.z[-pre]>`，
/// 包名只能小写、可带 `@scope/`，主 / 次 / 修订号无前导 0。前端的 `\d` 在这里写成 `[0-9]`
/// （Rust regex 的 `\d` 默认匹配 Unicode 数字，JS 只匹配 ASCII）；两个命名分组之外完全相同。
pub const NPX_SPEC_PATTERN: &str = r"^(?P<package>(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*)@(?P<version>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$";
pub const NPX_SPEC_PACKAGE_GROUP: &str = "package";
pub const NPX_SPEC_VERSION_GROUP: &str = "version";

/// 事件 payload 的 `name` 为空串表示整表变化（扫描、全部重新检测）。
pub const CATALOG_ALL: &str = "";
