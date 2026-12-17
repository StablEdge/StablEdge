//! 受保护产品目录的**两级**判定 + 插件创建模式的运行期放行。
//!
//! 历史实现把"产品目录"拉成一张无条件黑名单，在 dev 构建下会顺着
//! `target/debug → target → src-tauri → 仓库根` 把**整个源码仓库**拉黑，
//! 且 `access_scope` 调成 `full` 也无法解除。后果是 Agent 在桌面端既读不到
//! 插件源码，也执行不了 `plugin:pack` —— 插件开发链路在产品内彻底不可用。
//!
//! 这里把黑名单拆成两级：
//!
//! - **硬保护**（[`ProductScope::hard`]）：正在运行的可执行文件所在目录。
//!   挡的是"Agent 覆写自己的二进制"，任何放行都不得解除。
//! - **软保护**（[`ProductScope::soft`]）：dev 构建推导出的源码仓库根
//!   （[`ProductRootKind::DevSource`]），以及 `<config_dir>/StablEdge` 应用数据
//!   目录（[`ProductRootKind::AppData`]）。默认拦截，可被放行。
//!
//! 两类软保护根的风险完全不同，所以判定要带类别：**正式安装包下不存在源码仓库
//! 根**（`dev_source_root` 只认严格的 cargo 布局），软保护实际只剩应用数据目录，
//! 而它装的是登录凭据与 `user.db`。历史文案不分类别地提示"把该目录加入白名单"，
//! 在正式版里等于在教用户放行自己的凭据目录。
//!
//! 放行只有一条通道：[`ProductScope::mode_grants`]，即插件创建模式开启期间的运行期
//! 授予，不落配置、关闭模式即消失，排在硬保护之后生效。用户配置里的持久白名单 0.4.6 起
//! 已删（旧值只在加载时计数、不生效）。授予条目的校验见 [`ProductScope::validate_entry`]
//! 与 [`crate::security::fs_guard`]（那里才知道 `user_root`）。
//!
//! 判定口径与 [`crate::security::fs_guard`] 共用
//! [`crate::security::path_norm`]，避免两处出现缝隙。

use crate::security::path_norm::{is_filesystem_root, norm, path_starts_with, strip_unc_prefix};
use std::path::{Path, PathBuf};

/// dev 构建下 `target/<profile>` 的 profile 段名。
const CARGO_PROFILE_DIRS: &[&str] = &["debug", "release"];
/// cargo 构建产物根目录段名。
const CARGO_TARGET_DIR: &str = "target";
/// Tauri crate 目录段名（`<仓库根>/src-tauri`）。
const TAURI_CRATE_DIR: &str = "src-tauri";
/// `<config_dir>` 之下的应用数据目录段名（仅测试布局用；运行期取 `storage::data_root`）。
#[cfg(test)]
const APP_CONFIG_DIR: &str = stabledge_storage_locator::DATA_DIR_NAME;

/// 受保护根的类别。
///
/// 区分两类软保护根是为了让拒绝文案分岸：dev 源码仓库是构建布局的副作用，开启
/// 插件创建模式即可放行；应用数据目录承载凭据与 `user.db`，**任何情况下都不该
/// 引导用户整体放行**，只有其中的插件安装目录例外。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProductRootKind {
    /// 正在运行的可执行文件目录（硬保护）。
    Executable,
    /// dev 构建从 `target/{debug,release}` 上溯得到的源码仓库根（软保护）。
    DevSource,
    /// `<config_dir>/StablEdge` 应用数据目录（软保护）。
    AppData,
}

/// 放行条目（插件创建模式授予）校验失败原因。文案在 IPC 层直接透给用户，因此写成完整句子。
#[derive(Debug, PartialEq, Eq)]
pub enum AllowlistRejection {
    NotAbsolute,
    HasTraversal,
    NotADirectory,
    FilesystemRoot,
    InsideHardRoot,
    /// 落在应用数据目录内，且不是插件安装目录。
    InsideAppDataRoot,
}

impl AllowlistRejection {
    pub fn message(&self, path: &Path) -> String {
        match self {
            Self::NotAbsolute => format!("白名单目录必须是绝对路径：{}", path.display()),
            Self::HasTraversal => format!("白名单目录不能包含 `..` 段：{}", path.display()),
            Self::NotADirectory => format!("白名单目录不存在或不是目录：{}", path.display()),
            Self::FilesystemRoot => format!(
                "不能把盘符根 / 文件系统根加入白名单，这会让产品目录保护完全失效：{}",
                path.display()
            ),
            Self::InsideHardRoot => format!(
                "该目录位于应用程序可执行文件目录内，属于永不可解除的硬保护范围：{}",
                path.display()
            ),
            Self::InsideAppDataRoot => format!(
                "该目录位于 StablEdge 应用数据目录内（含登录凭据与本地数据库），\
                 只有其中的插件安装目录可以放行：{}",
                path.display()
            ),
        }
    }
}

/// 两级产品目录 + 插件创建模式的运行期授予。
#[derive(Clone, Default)]
pub struct ProductScope {
    /// 永不可被放行。
    hard: Vec<PathBuf>,
    /// 默认拦截，可被模式授予解除。
    soft: Vec<(PathBuf, ProductRootKind)>,
    /// 插件创建模式开启期间的运行期授予，不落配置、关模式即消失。
    mode_grants: Vec<PathBuf>,
}

impl ProductScope {
    /// 从当前进程环境推导两级目录。
    ///
    /// 硬保护恒为可执行文件所在目录。软保护包含 `<config_dir>/StablEdge`；
    /// 当可执行文件位于 `target/{debug,release}` 时，额外把上溯得到的源码
    /// 仓库根算作软保护——它被拦截纯粹是 dev 构建路径布局的副作用，而插件
    /// 源码、打包脚本与 `dist/` 产物都在其中。
    pub fn detect() -> Self {
        let mut hard = super::other_products::hard_roots();
        let mut soft = Vec::new();

        if let Ok(exe) = std::env::current_exe() {
            let exe = norm(&exe);
            if let Some(exe_dir) = exe.parent() {
                hard.push(exe_dir.to_path_buf());
                if let Some(source_root) = dev_source_root(exe_dir) {
                    soft.push((source_root, ProductRootKind::DevSource));
                }
            }
        }

        // 数据根统一取自 `storage::data_root`；e2e 覆盖生效时正式数据根也照样保护。
        for app_data in crate::storage::data_root::current().protected_app_data_roots() {
            soft.push((norm(&app_data), ProductRootKind::AppData));
        }

        Self {
            hard,
            soft,
            mode_grants: Vec::new(),
        }
    }

    /// 用显式根目录构造，仅供测试。
    #[cfg(test)]
    pub fn from_roots(hard: Vec<PathBuf>, soft: Vec<(PathBuf, ProductRootKind)>) -> Self {
        Self {
            hard,
            soft,
            mode_grants: Vec::new(),
        }
    }

    /// dev 构建推导出的源码仓库根；正式安装包下为 `None`。
    pub fn dev_source_root(&self) -> Option<&Path> {
        self.soft_root_of(ProductRootKind::DevSource)
    }

    /// `<config_dir>/StablEdge` 应用数据目录。
    pub fn app_data_root(&self) -> Option<&Path> {
        self.soft_root_of(ProductRootKind::AppData)
    }

    fn soft_root_of(&self, kind: ProductRootKind) -> Option<&Path> {
        self.soft
            .iter()
            .find(|(_, k)| *k == kind)
            .map(|(path, _)| path.as_path())
    }

    /// 覆盖插件创建模式的运行期授予（关闭模式时传空清除）；条目按 [`norm`] 归一后存储。
    /// 硬保护始终优先于授予。
    pub fn set_mode_grants(&mut self, entries: &[PathBuf]) {
        self.mode_grants = entries.iter().map(|p| norm(p)).collect();
    }

    /// 校验一个待放行的目录（插件创建模式授予前调用）。
    pub fn validate_entry(&self, path: &Path) -> Result<PathBuf, AllowlistRejection> {
        if !path.is_absolute() {
            return Err(AllowlistRejection::NotAbsolute);
        }
        if path.components().any(|c| c.as_os_str() == "..") {
            return Err(AllowlistRejection::HasTraversal);
        }
        if !path.is_dir() {
            return Err(AllowlistRejection::NotADirectory);
        }
        let resolved = norm(path);
        if is_filesystem_root(&resolved) {
            return Err(AllowlistRejection::FilesystemRoot);
        }
        if self
            .hard
            .iter()
            .any(|root| path_starts_with(&resolved, root))
        {
            return Err(AllowlistRejection::InsideHardRoot);
        }
        Ok(resolved)
    }

    /// 判定一个**已解析**的绝对路径是否落在受保护产品目录内。
    ///
    /// 返回命中的根目录与其类别（用于错误文案），`None` 表示放行。硬保护优先于
    /// 放行通道；软保护仅在没有模式授予覆盖该路径时才拦截。
    /// 附带命中根的类别。
    ///
    /// 拒绝文案必须按类别分岸，否则会出现"提示用户放行自己的凭据目录"这种反向
    /// 引导，所以这里不提供丢弃类别的简化版本——调用方要么用类别，要么显式
    /// 忽略。
    pub fn blocking_root_kind(&self, resolved: &Path) -> Option<(&Path, ProductRootKind)> {
        if let Some(root) = self
            .hard
            .iter()
            .find(|root| path_starts_with(resolved, root))
        {
            return Some((root.as_path(), ProductRootKind::Executable));
        }
        if self.is_allowlisted(resolved) {
            return None;
        }
        self.soft
            .iter()
            .find(|(root, _)| path_starts_with(resolved, root))
            .map(|(root, kind)| (root.as_path(), *kind))
    }

    fn is_allowlisted(&self, resolved: &Path) -> bool {
        self.mode_grants
            .iter()
            .any(|allowed| path_starts_with(resolved, allowed))
    }

    /// 判定一条 shell 命令文本是否引用了受保护产品目录。
    ///
    /// 入参必须已转小写并把 `/` 归一为 `\`（与调用方
    /// [`crate::security::server::routes::shell`] 的既有口径一致）。
    ///
    /// 软保护的放行方式是**先从命令文本里抹掉所有授予路径出现处**再匹配：
    /// 授予 `D:\repo` 时，`D:\repo\plugin\x` 被抹成 ` \plugin\x` 不再命中
    /// 软根；而只授予了 `D:\repo\plugin` 时，`D:\repo\src-tauri` 仍会命中。
    /// 硬保护始终对原始文本匹配，不受抹除影响。
    ///
    /// `exempt_subtrees` 的**子路径**同样视作放行（例如位于应用数据目录内、但必须
    /// 可被命令读写的 `conversations_dir`）：只抹掉 `<根>\` 形式的出现处，`<根>`
    /// 本身与同名前缀的兄弟目录不受豁免；命令里有指向上级目录的点时豁免整体
    /// 不生效（见 [`has_parent_dots`]）——`<根>\..\user.db` 抹掉前缀后就不再含软根文本。
    pub fn command_blocking_root(
        &self,
        command: &str,
        exempt_subtrees: &[PathBuf],
    ) -> Option<&Path> {
        if let Some(root) = self
            .hard
            .iter()
            .find(|root| command.contains(&match_key(root)))
        {
            return Some(root.as_path());
        }

        let mut probe = command.to_string();
        for allowed in &self.mode_grants {
            probe = probe.replace(&match_key(allowed), " ");
        }
        if !has_parent_dots(command) {
            for exempt in exempt_subtrees {
                probe = probe.replace(&format!("{}\\", match_key(exempt)), " ");
            }
        }
        self.soft
            .iter()
            .find(|(root, _)| probe.contains(&match_key(root)))
            .map(|(root, _)| root.as_path())
    }

    /// 当前**实际生效**的拦截根目录：硬保护恒列出，软保护仅在未被模式授予
    /// 整体覆盖时列出。供 `/secure/config/scope` 如实回报边界。
    pub fn effective_blocked_roots(&self) -> Vec<&Path> {
        self.hard
            .iter()
            .map(PathBuf::as_path)
            .chain(
                self.soft
                    .iter()
                    .filter(|(root, _)| !self.is_allowlisted(root))
                    .map(|(root, _)| root.as_path()),
            )
            .collect()
    }
}

/// 从可执行文件目录上溯 dev 源码仓库根。
///
/// 仅当布局严格为 `<根>/src-tauri/target/{debug,release}` 时才认定，避免把
/// 安装目录的父目录（可能是 `C:\Program Files`）误判成源码仓库。
fn dev_source_root(exe_dir: &Path) -> Option<PathBuf> {
    let profile = exe_dir.file_name()?.to_str()?;
    if !CARGO_PROFILE_DIRS.contains(&profile) {
        return None;
    }
    let target = exe_dir.parent()?;
    if target.file_name()?.to_str()? != CARGO_TARGET_DIR {
        return None;
    }
    let crate_dir = target.parent()?;
    if crate_dir.file_name()?.to_str()? != TAURI_CRATE_DIR {
        return None;
    }
    crate_dir.parent().map(Path::to_path_buf)
}

/// 路径 → 命令文本匹配用的小写反斜杠形式。
///
/// 必须先剥掉 `\\?\`：根目录经 [`norm`] canonicalize 后会带上该前缀，而
/// Agent 写在命令里的路径不会，带前缀比对永远匹配不上。
fn match_key(path: &Path) -> String {
    strip_unc_prefix(path)
        .to_string_lossy()
        .to_lowercase()
        .replace('/', "\\")
}

/// 命令文本里是否有可能指向上级目录的点。
///
/// 恰好两个点一律算（含 `cd ..`、`1..10`）；三个以上的点贴着 `\` 也算。
/// 其余三个以上的点（Python / numpy 的 `...`、省略号文案）不算，否则脚本里
/// 随手一个 `[...,None]` 就会让会话产物目录的豁免整体失效。
fn has_parent_dots(command: &str) -> bool {
    let bytes = command.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'.' {
            index += 1;
            continue;
        }
        let start = index;
        while index < bytes.len() && bytes[index] == b'.' {
            index += 1;
        }
        let run = index - start;
        let touches_separator =
            (start > 0 && bytes[start - 1] == b'\\') || bytes.get(index) == Some(&b'\\');
        if run == 2 || (run > 2 && touches_separator) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests;
