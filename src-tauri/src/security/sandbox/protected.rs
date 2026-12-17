//! 沙箱可写根的落点检查。受保护目录分两类（[`ProtectedKind`]）：应用数据根 =
//! `DataRoot::sandbox_protected_app_data_roots()`（产品目录保护那一份，Linux 上再加整个本机应用
//! 目录）+ 以应用标识命名的目录（[`register_app_identifier_dirs`]，
//! 含 WebView2 登录态）+ 调用方追加的（插件数据根），遮挡时拒写也拒读；安装目录（可执行文件
//! 所在目录，与 `ProductScope` 的硬保护同源）只拒写。判定在 [`super::SandboxPolicy::validate`]：
//!
//! - 等于受保护目录：拒绝（`SANDBOX_WORKSPACE_PROTECTED`），遮挡后可写范围什么都不剩。
//! - 落在受保护目录里：与 `fs_guard::product_blocking_root_kind` 同口径，默认拒绝，只放行
//!   调用方注入的豁免子树（对话产出目录、子代理工作树、当前账号默认知识库）。
//! - 包住受保护目录（任意深度，如项目绑在用户主目录）：不拒绝，[`ProtectedRoots::contained_in`] 返回
//!   被包住的目录交后端遮挡。Windows 断开它的继承（见 `windows_acl_deny.rs`）；授权掩码不含
//!   `DELETE` / `FILE_DELETE_CHILD`，脚本改不了它各级上级的名。还不会遮挡的平台后端遇到包住时仍拒绝。
//!
//! 比较前规范化：存在的路径 canonicalize（解开联接 / 符号链接），不存在的部分拼到最深的已存在祖先
//! 上；去掉 `\\?\` 前缀；按组件、不分大小写比较（区分大小写的卷上只会多拒、不会漏拒）。

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

/// Windows verbatim UNC 前缀（`\\?\UNC\server\share` ≡ `\\server\share`）。
const VERBATIM_UNC_PREFIX: &str = r"\\?\UNC\";
/// Windows verbatim 前缀（`\\?\C:\x` ≡ `C:\x`）。
const VERBATIM_PREFIX: &str = r"\\?\";
/// 去掉 verbatim UNC 前缀后补回的普通 UNC 引导。
const UNC_LEAD: &str = r"\\";
/// 根组件的比较键：`\` 与 `/` 都折成同一个键。
const ROOT_KEY: &str = "/";

/// 受保护目录的类别，决定被可写根包住时遮挡多少。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProtectedKind {
    /// 应用数据根（含 Skill 快照基目录）：拒写也拒读。
    AppData,
    /// 安装目录：只拒写，运行时等资源照常可读。
    Install,
}

/// 可写根包住的一个受保护目录。两个路径都是规范化后的真实路径（见模块文档）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContainedProtected {
    pub writable_root: PathBuf,
    pub path: PathBuf,
    pub kind: ProtectedKind,
}

impl ContainedProtected {
    /// `run_root` 严格落在本受保护目录里时，返回两者之间的各级目录（不含两端，由浅到深）；
    /// 否则 `None`。拒读遮挡要给这些目录单独放行「读属性 + 遍历」，运行根才走得到。
    pub fn passage_to(&self, run_root: &Path) -> Option<Vec<PathBuf>> {
        let resolved = resolve(run_root);
        let (inner, outer) = (key(&resolved), key(&self.path));
        if inner.len() <= outer.len() || !is_within(&inner, &outer) {
            return None;
        }
        let mut passage: Vec<PathBuf> = resolved
            .ancestors()
            .skip(1)
            .take(inner.len() - outer.len() - 1)
            .map(Path::to_path_buf)
            .collect();
        passage.reverse();
        Some(passage)
    }
}

/// 以应用标识命名的目录（Tauri `app_*_dir`）：`%LOCALAPPDATA%\<identifier>` 里是默认 WebView2 数据
/// 与 HTTP 插件 cookie 库（登录态）。identifier 随渠道不同，由 setup 从运行时取来登记，不写死。
static APP_IDENTIFIER_DIRS: OnceLock<Vec<PathBuf>> = OnceLock::new();

/// setup 时登记以应用标识命名的目录，去重后保存（嵌套的由 `contained_in` 去掉）；只认第一次。
pub fn register_app_identifier_dirs(mut dirs: Vec<PathBuf>) {
    dirs.sort();
    dirs.dedup();
    let _ = APP_IDENTIFIER_DIRS.set(dirs);
}

/// 已登记的以应用标识命名的目录（只读）；还没登记时为 `None`，`detect` 按空名单处理。
pub(crate) fn app_identifier_dirs() -> Option<&'static [PathBuf]> {
    APP_IDENTIFIER_DIRS.get().map(Vec::as_slice)
}

/// 注入给沙箱策略的受保护目录名单与豁免子树。
#[derive(Debug, Clone)]
pub struct ProtectedRoots {
    roots: Vec<(PathBuf, ProtectedKind)>,
    exempt_subtrees: Vec<PathBuf>,
}

impl ProtectedRoots {
    /// 用显式的应用数据根名单构造（测试与调用方自定义名单用）。
    pub fn new(app_data_roots: Vec<PathBuf>) -> Self {
        Self {
            roots: app_data_roots
                .into_iter()
                .map(|root| (root, ProtectedKind::AppData))
                .collect(),
            exempt_subtrees: Vec::new(),
        }
    }

    /// 追加应用数据类的受保护目录（如配到应用数据根外的插件数据根，里面有插件网页的登录态）。
    pub fn with_app_data_roots(mut self, app_data_roots: Vec<PathBuf>) -> Self {
        self.roots.extend(
            app_data_roots
                .into_iter()
                .map(|root| (root, ProtectedKind::AppData)),
        );
        self
    }

    /// 追加安装目录类的受保护目录（遮挡时只拒写）。
    pub fn with_install_roots(mut self, install_roots: Vec<PathBuf>) -> Self {
        self.roots.extend(
            install_roots
                .into_iter()
                .map(|root| (root, ProtectedKind::Install)),
        );
        self
    }

    /// 宿主的真实名单：应用数据根（直接读 `sandbox_protected_app_data_roots`，再加 setup 时登记的
    /// 以应用标识命名的目录）+ 安装目录。
    pub fn detect() -> Self {
        let data_root = crate::storage::data_root::current();
        let mut app_data = data_root.sandbox_protected_app_data_roots();
        app_data.extend(app_identifier_dirs().into_iter().flatten().cloned());
        let install_dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf));
        Self::new(app_data).with_install_roots(install_dir.into_iter().collect())
    }

    /// 追加「落在受保护目录里也允许作可写根」的子树，口径见模块文档。
    pub fn with_exempt_subtrees(mut self, subtrees: Vec<PathBuf>) -> Self {
        self.exempt_subtrees.extend(subtrees);
        self
    }

    /// 可写根是否必须拒绝：等于某个受保护目录，或落在里面且不在豁免子树内。
    /// 包住受保护目录不在此列，见 [`Self::contained_in`]。
    pub fn rejects(&self, writable_root: &Path) -> bool {
        let writable = comparable(writable_root);
        let mut inside_protected = false;
        for (root, _) in &self.roots {
            let root = comparable(root);
            if root.is_empty() {
                continue;
            }
            if root == writable {
                return true;
            }
            inside_protected |= is_within(&writable, &root);
        }
        inside_protected
            && !self
                .exempt_subtrees
                .iter()
                .map(PathBuf::as_path)
                .map(comparable)
                .any(|subtree| !subtree.is_empty() && is_within(&writable, &subtree))
    }

    /// 可写根严格包住的受保护目录（不存在的也列出：遮挡前由后端建出来，免得脚本抢先在
    /// 原位置造一个同名目录）。同一目录在名单里出现两次时只列一次，应用数据类优先；
    /// 落在另一个应用数据类目录里的不再单列（外层断开继承后整棵子树已无本次授权，少断一次）。
    pub fn contained_in(&self, writable_root: &Path) -> Vec<ContainedProtected> {
        let writable_resolved = resolve(writable_root);
        let writable = key(&writable_resolved);
        let mut contained: Vec<ContainedProtected> = Vec::new();
        for (root, kind) in &self.roots {
            let resolved = resolve(root);
            let root_key = key(&resolved);
            if writable.is_empty() || root_key.len() <= writable.len() {
                continue;
            }
            if !is_within(&root_key, &writable) {
                continue;
            }
            match contained
                .iter_mut()
                .find(|item| key(&item.path) == root_key)
            {
                Some(existing) if *kind == ProtectedKind::AppData => existing.kind = *kind,
                Some(_) => {}
                None => contained.push(ContainedProtected {
                    writable_root: writable_resolved.clone(),
                    path: resolved,
                    kind: *kind,
                }),
            }
        }
        let covers = |outer: &ContainedProtected, inner: &ContainedProtected| {
            let (outer_key, inner_key) = (key(&outer.path), key(&inner.path));
            outer.kind == ProtectedKind::AppData
                && inner_key.len() > outer_key.len()
                && is_within(&inner_key, &outer_key)
        };
        let snapshot = contained.clone();
        contained.retain(|inner| !snapshot.iter().any(|outer| covers(outer, inner)));
        contained
    }
}

/// `child` 是否等于 `base` 或位于其下（按组件）。
fn is_within(child: &[String], base: &[String]) -> bool {
    child.starts_with(base)
}

/// 规范化后按组件拆成的比较键（小写）。
fn comparable(path: &Path) -> Vec<String> {
    key(&resolve(path))
}

/// 已规范化路径的比较键：按组件拆开并折叠大小写。
fn key(resolved: &Path) -> Vec<String> {
    resolved
        .components()
        .filter_map(|component| match component {
            Component::Prefix(prefix) => Some(prefix.as_os_str().to_string_lossy().to_lowercase()),
            Component::RootDir => Some(ROOT_KEY.to_owned()),
            Component::CurDir => None,
            Component::ParentDir => Some(Component::ParentDir.as_os_str().to_string_lossy().into()),
            Component::Normal(name) => Some(name.to_string_lossy().to_lowercase()),
        })
        .collect()
}

/// 存在的路径整体 canonicalize；否则词法规范化，再用最深的已存在祖先 canonicalize 后拼回余下部分。
fn resolve(path: &Path) -> PathBuf {
    let plain = strip_verbatim(path);
    if let Ok(canonical) = plain.canonicalize() {
        return strip_verbatim(&canonical);
    }
    let lexical = lexical_normalize(&std::path::absolute(&plain).unwrap_or(plain));
    let mut tail: Vec<OsString> = Vec::new();
    let mut ancestor = lexical.as_path();
    loop {
        if let Ok(canonical) = ancestor.canonicalize() {
            let mut resolved = strip_verbatim(&canonical);
            resolved.extend(tail.iter().rev());
            return resolved;
        }
        match (ancestor.parent(), ancestor.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                ancestor = parent;
            }
            _ => return lexical,
        }
    }
}

/// 去掉 `\\?\` / `\\?\UNC\` 前缀；其余写法原样返回。
fn strip_verbatim(path: &Path) -> PathBuf {
    let Some(text) = path.to_str() else {
        return path.to_path_buf();
    };
    if let Some(rest) = text.strip_prefix(VERBATIM_UNC_PREFIX) {
        return PathBuf::from(format!("{UNC_LEAD}{rest}"));
    }
    text.strip_prefix(VERBATIM_PREFIX)
        .map_or_else(|| path.to_path_buf(), PathBuf::from)
}

/// 折叠 `.` 与 `..`（不越过根）；只用于不存在的路径。
fn lexical_normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                let at_root = matches!(
                    normalized.components().next_back(),
                    None | Some(Component::Prefix(_) | Component::RootDir)
                );
                if !at_root {
                    normalized.pop();
                }
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

#[cfg(test)]
#[path = "protected_contain_tests.rs"]
mod contain_tests;
#[cfg(test)]
#[path = "protected_tests.rs"]
mod tests;
