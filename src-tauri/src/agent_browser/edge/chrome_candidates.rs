//! Linux 上后台浏览器和专用 Chrome 可以用哪些浏览器：配置数据，代码里不按发行版或浏览器分支。
//!
//! [`CANDIDATES`] 的顺序就是优先顺序：有 Google Chrome 先用它，没有（或都太旧）再用 Chromium。
//! 每一项只描述「怎么认出它」：`PATH` 里找哪些命令名、`--version` 的输出以什么开头、主版本
//! 至少多少。两者的调试协议、管道用法、资料目录用法一样，启动参数的差别（见 `flavor`）按
//! 「Chromium 系」统一处理，不在这里分。
//!
//! 要再加一种（比如别的 Chromium 衍生版），在表里加一项即可；查找逻辑见 [`super::locate_in`]。
//!
//! [`UNSUPPORTED_PACKAGINGS`] 是另一张表：认得出、但这一版不支持的打包方式（12-02 用户定：snap 版
//! 不支持，认出来时让用户装 Google Chrome）。snap 版浏览器读不到家目录下的隐藏目录，而后台浏览器的
//! 资料目录就在应用数据目录（`~/.local/share/...`）里。

use super::super::locate::MIN_MAJOR_VERSION;

/// 一种可用的浏览器。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Candidate {
    /// 日志和给模型的报错里用的名字。
    pub name: &'static str,
    /// 依次在 `PATH` 里找的命令名。
    pub commands: &'static [&'static str],
    /// `<命令> --version` 输出的开头，后面隔着空白跟 `a.b.c.d` 四段版本号。
    pub version_prefix: &'static str,
    /// 主版本至少多少；和 Windows 上的 Edge 用同一条底线（同一套调试协议）。
    pub min_major: u32,
}

/// 一种认得出但不支持的打包方式。两条线索任一对上就算。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct UnsupportedPackaging {
    /// 日志和报错里用的名字。
    pub name: &'static str,
    /// `PATH` 里命中的路径在这些目录下（按路径分段比，不按字符串前缀）：不用再问版本。
    pub path_prefixes: &'static [&'static str],
    /// `--version` 输出里版本号后面的某个词是这些之一（不分大小写）：系统目录里转调它的包装脚本靠这条认。
    pub version_markers: &'static [&'static str],
    /// 报错里建议用户改装的浏览器。
    pub advice_browser: &'static str,
}

/// snap：`/snap/bin/chromium` 是指向 snap 本体的软链；系统软件源里的 `chromium-browser` 有时只是转调
/// snap 的脚本，它的 `--version` 形如 `Chromium 131.0.6778.85 snap`。
pub const UNSUPPORTED_PACKAGINGS: [UnsupportedPackaging; 1] = [UnsupportedPackaging {
    name: "snap",
    path_prefixes: &["/snap"],
    version_markers: &["snap"],
    advice_browser: "Google Chrome",
}];

/// 查找顺序。命令名按各家官方包或主流发行版包里实际装的写：
/// - Google Chrome 官方 deb、rpm：`google-chrome-stable`、`google-chrome`（Ubuntu 24.04 核对过）；
/// - Chromium：Debian、Arch 装的是 `chromium`，Fedora 装的是 `chromium-browser`。输出形如
///   `Chromium 131.0.6778.85 built on Debian …`、`Chromium 131.0.6778.85 Fedora Project`。
pub const CANDIDATES: [Candidate; 2] = [
    Candidate {
        name: "Google Chrome",
        commands: &["google-chrome-stable", "google-chrome"],
        version_prefix: "Google Chrome",
        min_major: MIN_MAJOR_VERSION,
    },
    Candidate {
        name: "Chromium",
        commands: &["chromium", "chromium-browser"],
        version_prefix: "Chromium",
        min_major: MIN_MAJOR_VERSION,
    },
];
