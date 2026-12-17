//! 路径规范化（UNC 前缀、`..` 段）、私有数据目录（`.sd` / `.stabledge` 及内部版变体）识别，
//! 以及 terminal 日志子树的只读豁免与落盘位置。

use super::*;

impl FileSecurityGuard {
    pub(super) fn norm(p: &Path) -> PathBuf {
        crate::security::path_norm::norm(p)
    }

    pub(super) fn strip_unc_prefix(p: &Path) -> &Path {
        crate::security::path_norm::strip_unc_prefix(p)
    }

    /// Component-wise `starts_with` that ignores the Windows `\\?\` prefix.
    pub(super) fn path_starts_with(child: &Path, base: &Path) -> bool {
        crate::security::path_norm::path_starts_with(child, base)
    }

    /// 不存在路径的纯解析：向上找最近**已存在**的祖先目录 canonicalize，
    /// 再拼回其余路径段。不产生任何写盘副作用——目录物化推迟到通过全部
    /// 安全检查后的写入层（[`Self::write_file_bytes`] 的 `create_dir_all`）。
    ///
    /// 之前绝对路径分支要求"直接父目录必须已存在"，Agent 在工作区新建
    /// `plugin-src/payload/ui/…` 这类多级文件树时 `file_write` 一律 404；
    /// 相对路径分支则在校验前就 `create_dir_all`，副作用先于产品目录 /
    /// 作用域检查发生。两个分支统一为无副作用的祖先解析。`..` 段已在
    /// [`Self::validate_path`] 入口整体拒绝，拼回的段不可能向上逃逸。
    pub(super) fn resolve_with_pending_segments(
        target: &Path,
        original: &str,
    ) -> Result<PathBuf, SecurityError> {
        let mut pending: Vec<std::ffi::OsString> = Vec::new();
        let mut ancestor = target;
        loop {
            let segment = ancestor
                .file_name()
                .ok_or_else(|| SecurityError::PathNotFound(original.to_string()))?;
            pending.push(segment.to_os_string());
            ancestor = ancestor
                .parent()
                .ok_or_else(|| SecurityError::PathNotFound(original.to_string()))?;
            if ancestor.exists() {
                break;
            }
        }
        let mut resolved = ancestor
            .canonicalize()
            .map_err(|_| SecurityError::PathNotFound(original.to_string()))?;
        for segment in pending.iter().rev() {
            resolved.push(segment);
        }
        Ok(resolved)
    }

    /// 私有数据目录的拒绝文案。文件工具与 Agent 浏览器（`browser` 模块）共用这一处，
    /// 模型看到的口径才一致。
    pub(super) fn private_data_denial(path: &str) -> SecurityError {
        SecurityError::PathTraversal(format!(
            "Path '{}' is inside a protected private data directory",
            path
        ))
    }

    pub(super) fn is_private_data_component(name: &OsStr) -> bool {
        let name = name.to_string_lossy();
        PRIVATE_DATA_COMPONENTS
            .iter()
            .any(|blocked| name.eq_ignore_ascii_case(blocked))
    }

    pub(super) fn path_has_private_data_component(path: &Path) -> bool {
        Self::strip_unc_prefix(path)
            .components()
            .any(|component| matches!(component, Component::Normal(name) if Self::is_private_data_component(name)))
    }

    /// 只读口径的私有目录判定：与 [`Self::path_has_private_data_component`] 相同，
    /// 唯一例外是 [`AGENT_READABLE_PRIVATE_SUBTREE`]（terminal 日志）及其下的文件。
    ///
    /// 日志是 Agent 自己命令的输出，截断提示会把路径交给它自行检索；私有目录里的
    /// 其它内容仍不可见。必须传入已 canonicalize 的路径，符号链接逃逸由此消解。
    pub(super) fn path_has_private_data_component_for_read(path: &Path) -> bool {
        let names: Vec<&OsStr> = Self::strip_unc_prefix(path)
            .components()
            .filter_map(|component| match component {
                Component::Normal(name) => Some(name),
                _ => None,
            })
            .collect();
        let mut index = 0;
        while index < names.len() {
            if !Self::is_private_data_component(names[index]) {
                index += 1;
                continue;
            }
            if !Self::starts_readable_subtree(&names[index..]) {
                return true;
            }
            index += AGENT_READABLE_PRIVATE_SUBTREE.len();
        }
        false
    }

    /// [`Self::path_has_private_data_component_for_read`] 的公开包装（语义不变）：检索路由
    /// 按它兜底丢弃落在私有目录（terminal 日志子树除外）里的结果行。
    pub fn is_private_for_read(path: &Path) -> bool {
        Self::path_has_private_data_component_for_read(path)
    }

    /// 路径是否落在 Agent 可读的 terminal 日志子树内（且不触碰其它私有目录）。
    /// 检索层据此对该子树放开 rg 的忽略规则。
    pub fn is_agent_readable_log_path(path: &Path) -> bool {
        Self::path_has_private_data_component(path)
            && !Self::path_has_private_data_component_for_read(path)
    }

    /// Agent 命令的 terminal 日志应落在哪个项目根下。
    ///
    /// 按「对话所属项目根」而不是命令 cwd 定位：子目录里跑的命令不会把日志散落到
    /// `<子目录>/.stabledge`，工作树里的命令也写回原项目（工作树会被回收）。这样用户终端与
    /// 各窗口 Agent 的日志都在 `<项目根>/.stabledge/.cache/terminal_log/`，另一个窗口可以接手。
    /// 联调组取包含 cwd 的成员根；cwd 不在任何项目内时回落到对话的项目根。
    pub fn terminal_log_root_for_thread(&self, cwd: &Path, thread_id: Option<&str>) -> PathBuf {
        let logical = self.logical_cwd_for_thread(thread_id);
        let Some(tid) = thread_id else {
            return logical;
        };
        if let Some(overlay) = crate::git_worktree::session(tid) {
            if Self::path_starts_with(cwd, &Self::norm(&overlay.project_root)) {
                return logical;
            }
        }
        self.thread_scopes
            .resolve(tid)
            .local_roots()
            .into_iter()
            .map(|root| Self::norm(&root))
            .filter(|root| Self::path_starts_with(cwd, root))
            .max_by_key(|root| root.components().count())
            .unwrap_or(logical)
    }

    fn starts_readable_subtree(names: &[&OsStr]) -> bool {
        names.len() >= AGENT_READABLE_PRIVATE_SUBTREE.len()
            && AGENT_READABLE_PRIVATE_SUBTREE
                .iter()
                .zip(names)
                .all(|(expected, actual)| actual.to_string_lossy().eq_ignore_ascii_case(expected))
    }

    /// 命令文本是否引用了私有数据目录（`.sd` / `.stabledge`）。
    ///
    /// 只在**路径段边界**上匹配：命中要求前后都是分隔符 / 引号 / 文本端点。
    /// 裸子串匹配会把官方插件 ID 命名空间 `com.stabledge.*` 一并误伤——
    /// Agent 连 `New-Item com.stabledge.xxx` 都会被拦，无法创建插件源码目录。
    pub fn contains_private_data_reference(text: &str) -> bool {
        let lower = text.to_ascii_lowercase();
        PRIVATE_DATA_COMPONENTS
            .iter()
            .any(|blocked| Self::contains_as_path_segment(&lower, blocked))
    }

    /// `needle` 是否以完整路径段 / 独立 token 的形式出现在 `haystack` 里。
    ///
    /// `C:\ws\.stabledge\cache`、`cd .stabledge`、`".sd"` 命中；
    /// `com.stabledge.perf-monitor`、`file.sdk` 不命中。
    pub(super) fn contains_as_path_segment(haystack: &str, needle: &str) -> bool {
        let bytes = haystack.as_bytes();
        let mut search_from = 0;
        while let Some(offset) = haystack[search_from..].find(needle) {
            let start = search_from + offset;
            let end = start + needle.len();
            let boundary_before = start == 0 || Self::is_segment_boundary(bytes[start - 1]);
            let boundary_after = end == bytes.len() || Self::is_segment_boundary(bytes[end]);
            if boundary_before && boundary_after {
                return true;
            }
            search_from = start + 1;
        }
        false
    }

    /// 路径段边界字符：路径分隔符、空白、引号与常见命令行标点。
    pub(super) fn is_segment_boundary(byte: u8) -> bool {
        matches!(
            byte,
            b'\\'
                | b'/'
                | b' '
                | b'\t'
                | b'\n'
                | b'\r'
                | b'"'
                | b'\''
                | b'`'
                | b'='
                | b'('
                | b')'
                | b','
                | b';'
                | b'&'
                | b'|'
                | b'<'
                | b'>'
        )
    }
}
