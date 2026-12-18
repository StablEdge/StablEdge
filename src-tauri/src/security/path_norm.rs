//! 路径归一化与前缀无关的包含判定，供 [`crate::security::fs_guard`] 与
//! [`crate::security::product_scope`] 共用。
//!
//! 抽出的动机：两个模块都要回答"这个已解析路径是否落在某个根目录下"，
//! 而 Windows 的 `\\?\` extended-length 前缀会让一侧 canonicalize、另一侧
//! 未 canonicalize 的 `starts_with` 静默失配。判定口径必须只有一处实现，
//! 否则安全边界会在两个模块之间出现缝隙。

use std::path::{Component, Path, PathBuf};

/// 尽力 canonicalize；路径不存在时原样返回，绝不 panic。
///
/// 安全判定依赖它把 `..`、符号链接与大小写差异折叠掉；失败时的原样回退
/// 只会让判定更保守（比较字符串前缀），不会放宽边界。
pub(crate) fn norm(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// 去掉 Windows `\\?\` extended-length 前缀。
#[cfg(target_os = "windows")]
pub(crate) fn strip_unc_prefix(path: &Path) -> &Path {
    path.to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(Path::new)
        .unwrap_or(path)
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn strip_unc_prefix(path: &Path) -> &Path {
    path
}

/// 字符串版去 verbatim 前缀：`\\?\UNC\srv\share` 还原成 `\\srv\share`，`\\?\D:\x` 还原成 `D:\x`。
/// 用在按文本切分的路径（如 `成员:/路径` 别名）上，不然 `\\?\D:` 会被当成别名切开。
pub(crate) fn strip_verbatim_str(path: &str) -> std::borrow::Cow<'_, str> {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return std::borrow::Cow::Owned(format!(r"\\{rest}"));
    }
    std::borrow::Cow::Borrowed(path.strip_prefix(r"\\?\").unwrap_or(path))
}

/// 转成 Windows extended-length（`\\?\`）绝对路径，内部读写不受 MAX_PATH（260）限制。
///
/// 先用 [`std::path::absolute`] 归一（补全相对路径、统一分隔符、折叠 `.` / `..`；verbatim
/// 路径不做这些归一，必须在加前缀之前做完），再加前缀：盘符路径加 `\\?\`，UNC 路径
/// `\\server\share` 转成 `\\?\UNC\server\share`；已带 verbatim 前缀的原样返回。设备命名空间
/// （`\\.\`）拒绝。只用于进程内部，对外输出仍走 [`external_string`]。
#[cfg(target_os = "windows")]
pub(crate) fn to_verbatim(path: &Path) -> std::io::Result<PathBuf> {
    use std::path::Prefix;
    enum Kind {
        Verbatim,
        Disk,
        Unc,
    }
    let invalid = || std::io::Error::from(std::io::ErrorKind::InvalidInput);
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        if prefix.kind().is_verbatim() {
            return Ok(path.to_path_buf());
        }
    }
    let absolute = std::path::absolute(path)?;
    let kind = match absolute.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(_) => Kind::Disk,
            Prefix::UNC(..) => Kind::Unc,
            other if other.is_verbatim() => Kind::Verbatim,
            _ => return Err(invalid()),
        },
        _ => return Err(invalid()),
    };
    match kind {
        Kind::Verbatim => Ok(absolute),
        Kind::Disk => {
            let mut verbatim = std::ffi::OsString::from(r"\\?\");
            verbatim.push(absolute.as_os_str());
            Ok(PathBuf::from(verbatim))
        }
        Kind::Unc => {
            let rest = absolute
                .to_str()
                .and_then(|text| text.strip_prefix(r"\\"))
                .ok_or_else(invalid)?;
            Ok(PathBuf::from(format!(r"\\?\UNC\{rest}")))
        }
    }
}

/// 把已解析路径转成**交给外部**的字符串：落库、发给前端、传给 explorer.exe。
///
/// `canonicalize()` 在 Windows 上必然加上 `\\?\` verbatim 前缀。Win32 API 认这个
/// 前缀，所以本机读写文件一切正常，问题只在路径离开进程的那一刻爆发：前端按
/// URL 规则编码后得到 `file:////%3F/D:/...`（`?` 变成 `%3F`），页面直接打不开；
/// `explorer /select,` 拿到它则**静默失败**——不报错也不定位。凡是路径出口都走
/// 这里，别把内部表示漏出去。
pub(crate) fn external_string(path: &Path) -> String {
    strip_unc_prefix(path).to_string_lossy().into_owned()
}

/// 忽略 `\\?\` 前缀的按组件 `starts_with`。
///
/// 按**组件**而非字符串比较，`D:\repo-extra` 不会被判定为落在 `D:\repo` 下。
pub(crate) fn path_starts_with(child: &Path, base: &Path) -> bool {
    strip_unc_prefix(child).starts_with(strip_unc_prefix(base))
}

/// 把落在 `old_root` 下（含等于它）的路径换到 `new_root` 下；不在其下返回 `None`。
///
/// 按组件比较，忽略 `\\?\` 前缀与 `/`、`\` 的差别，Windows 上不分大小写；剩余部分逐段接在
/// `new_root` 后面（统一成本机分隔符）。项目重定位改写落库路径用它（0.4.7），不用 SQL `LIKE`。
///
/// 新根在旧根里面（搬进了原目录的子目录）时，已经落在新根下的值视为改过了，返回 `None`，
/// 保证重跑不会再套一层。
pub(crate) fn rebase_under(path: &Path, old_root: &Path, new_root: &Path) -> Option<PathBuf> {
    let rest = rest_under(path, old_root)?;
    let nested = rest_under(new_root, old_root).is_some_and(|mut tail| tail.next().is_some());
    if nested && rest_under(path, new_root).is_some() {
        return None;
    }
    let mut out = strip_unc_prefix(new_root).to_path_buf();
    for component in rest {
        out.push(component.as_os_str());
    }
    Some(out)
}

/// `path` 落在 `root` 下（含等于）时返回剩余的组件；按组件比，Windows 上不分大小写。
fn rest_under<'a>(path: &'a Path, root: &Path) -> Option<std::path::Components<'a>> {
    let mut rest = strip_unc_prefix(path).components();
    for expected in strip_unc_prefix(root).components() {
        let actual = rest.next()?;
        let same = if cfg!(windows) {
            actual.as_os_str().to_string_lossy().to_lowercase()
                == expected.as_os_str().to_string_lossy().to_lowercase()
        } else {
            actual == expected
        };
        if !same {
            return None;
        }
    }
    Some(rest)
}

/// [`rebase_under`] 的字符串版：输入输出都是落库 / 记录里的路径文本。
pub(crate) fn rebase_str(value: &str, old_root: &Path, new_root: &Path) -> Option<String> {
    rebase_under(Path::new(value), old_root, new_root).map(|path| external_string(&path))
}

/// 路径是否为文件系统根 / 盘符根（不含任何具名段）。
///
/// 白名单校验用：把 `D:\` 或 `/` 加进白名单等于让软保护层完全失效。
pub(crate) fn is_filesystem_root(path: &Path) -> bool {
    !strip_unc_prefix(path)
        .components()
        .any(|c| matches!(c, Component::Normal(_)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_starts_with_ignores_verbatim_prefix() {
        let base = PathBuf::from(if cfg!(windows) { "C:\\repo" } else { "/repo" });
        let child = base.join("plugin");
        assert!(path_starts_with(&child, &base));
    }

    #[test]
    fn strip_verbatim_str_restores_disk_and_unc_paths() {
        assert_eq!(strip_verbatim_str(r"\\?\D:\repo\a.md"), r"D:\repo\a.md");
        assert_eq!(strip_verbatim_str(r"\\?\UNC\srv\share\a"), r"\\srv\share\a");
        assert_eq!(strip_verbatim_str(r"D:\repo"), r"D:\repo");
        assert_eq!(strip_verbatim_str("web:/src"), "web:/src");
    }

    /// 兄弟目录共享字符串前缀时不得误判为"落在根内"。
    #[test]
    fn path_starts_with_compares_whole_components() {
        let base = PathBuf::from(if cfg!(windows) { "C:\\repo" } else { "/repo" });
        let sibling = PathBuf::from(if cfg!(windows) {
            "C:\\repo-extra"
        } else {
            "/repo-extra"
        });
        assert!(!path_starts_with(&sibling, &base));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn to_verbatim_normalizes_then_prefixes() {
        assert_eq!(
            to_verbatim(Path::new(r"C:\a\.\b\..\c/d")).unwrap(),
            PathBuf::from(r"\\?\C:\a\c\d")
        );
        let relative = to_verbatim(Path::new("rel-dir")).unwrap();
        let expected = std::env::current_dir().unwrap().join("rel-dir");
        assert_eq!(strip_unc_prefix(&relative), strip_unc_prefix(&expected));
        assert!(relative.to_string_lossy().starts_with(r"\\?\"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn to_verbatim_keeps_existing_prefix_and_converts_unc() {
        // 已带前缀：原样返回，不重复加，也不再折叠 `..`。
        for raw in [r"\\?\C:\x\..\y", r"\\?\UNC\server\share\z"] {
            assert_eq!(to_verbatim(Path::new(raw)).unwrap(), PathBuf::from(raw));
        }
        assert_eq!(
            to_verbatim(Path::new(r"\\server\share\dir\..\file.txt")).unwrap(),
            PathBuf::from(r"\\?\UNC\server\share\file.txt")
        );
        assert!(to_verbatim(Path::new(r"\\.\pipe\name")).is_err());
    }

    #[test]
    fn rebase_under_swaps_prefix_by_components() {
        let (old, new) = if cfg!(windows) {
            (PathBuf::from(r"C:\Work\Proj"), PathBuf::from(r"D:\moved"))
        } else {
            (PathBuf::from("/work/proj"), PathBuf::from("/moved"))
        };
        assert_eq!(rebase_under(&old, &old, &new), Some(new.clone()));
        assert_eq!(
            rebase_under(&old.join("src").join("a.rs"), &old, &new),
            Some(new.join("src").join("a.rs"))
        );
        let sibling = PathBuf::from(format!("{}-extra", old.display()));
        assert_eq!(rebase_under(&sibling, &old, &new), None);
        assert_eq!(
            rebase_under(&new.join("x"), &old, &new),
            None,
            "已改过的不再匹配"
        );
        // 搬进原目录的子目录：改过一次的值重跑不再套一层。
        let inner = old.join("inner");
        let once = rebase_under(&old.join("a.rs"), &old, &inner).unwrap();
        assert_eq!(once, inner.join("a.rs"));
        assert_eq!(rebase_under(&once, &old, &inner), None);
        assert_eq!(rebase_under(&old, &old, &old), Some(old.clone()));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn rebase_under_ignores_case_separators_and_verbatim_prefix() {
        let old = Path::new(r"C:\Work\Proj");
        let new = Path::new(r"D:\moved");
        assert_eq!(
            rebase_str(r"\\?\c:/work/PROJ/src\a.rs", old, new).as_deref(),
            Some(r"D:\moved\src\a.rs")
        );
    }

    #[test]
    fn filesystem_root_is_recognised() {
        assert!(is_filesystem_root(Path::new(if cfg!(windows) {
            "C:\\"
        } else {
            "/"
        })));
        assert!(!is_filesystem_root(Path::new(if cfg!(windows) {
            "C:\\repo"
        } else {
            "/repo"
        })));
    }
}
