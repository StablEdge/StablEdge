//! 用户可见路径派生（Projects home、按账号的知识库默认路径、旧整机共享知识库识别）。

use super::db::constants::{
    KNOWLEDGE_BASE_DIR, ME_CORE_CONFIG_FILE, ME_CORE_DIR, ME_CORE_PROVIDERS_DIR, PROJECTS_HOME_DIR,
    STABLEDGE_HOME_DIR,
};
use std::path::{Path, PathBuf};

/// Windows extended-length 前缀；比较路径时与不带前缀的写法视为同一路径。
const VERBATIM_PREFIX: &str = r"\\?\";
/// 去掉 [`VERBATIM_PREFIX`] 后，UNC 路径剩下的 `UNC\` 段。
const VERBATIM_UNC_SEGMENT: &str = r"UNC\";
/// UNC 路径（`\\server\share`）开头的分隔符个数；比较键保留它，其余重复分隔符折叠成一个。
const UNC_LEADING_SEPARATORS: usize = 2;
/// 比较键统一使用的分隔符。
const KEY_SEPARATOR: char = '/';
/// 当前目录段；比较时忽略。
const CURRENT_DIR_SEGMENT: &str = ".";

/// 默认 `~/StablEdge/Projects`；e2e 数据根覆盖时主目录换成临时目录下的 `home`。
pub fn default_projects_home() -> PathBuf {
    let home = super::data_root::user_home_dir().unwrap_or_else(|| PathBuf::from("."));
    projects_home_under(&home)
}

/// 给定主目录下的默认项目主目录。
pub fn projects_home_under(home: &Path) -> PathBuf {
    home.join(STABLEDGE_HOME_DIR).join(PROJECTS_HOME_DIR)
}

/// 当前账号的默认知识库 `<user_root>/KnowledgeBase`（0.4.5 起按账号隔离）。
///
/// `user_root` 即 `tenants/<租户>/users/<用户>`；e2e 数据根覆盖时它本身就在临时目录下，
/// 默认知识库随之落在临时目录里，不需要另做处理。
pub fn default_kb_path(user_root: &Path) -> PathBuf {
    user_root.join(KNOWLEDGE_BASE_DIR)
}

/// 本地模型核心的数据目录 `<user_root>/me-core`（StablEdge Me，总对齐稿 v0.3 §4.3）。
pub fn me_core_dir(user_root: &Path) -> PathBuf {
    user_root.join(ME_CORE_DIR)
}

/// 本地模型核心目录里 Agent 可以改的两项：`config.yaml` 与 `providers/`（§6）。
/// `data/`（信任表、用量）、`logs/`、`files/` 仍受产品目录保护；没有本地核心的形态返回空。
pub fn me_core_agent_editable(user_root: &Path) -> Vec<PathBuf> {
    if !crate::flavor::caps::LOCAL_MODEL_CORE {
        return Vec::new();
    }
    let dir = me_core_dir(user_root);
    vec![
        dir.join(ME_CORE_CONFIG_FILE),
        dir.join(ME_CORE_PROVIDERS_DIR),
    ]
}

/// 0.4.5 之前的整机共享默认知识库 `~/StablEdge/KnowledgeBase`。
///
/// 只用来识别旧配置与提示用户，任何账号都不再默认读写它（0.4.5 P0：不迁移、不认领、不删除）。
/// e2e 数据根覆盖时主目录换成临时目录下的 `home`，不会指向真实主目录。
pub fn legacy_shared_kb_path() -> PathBuf {
    let home = super::data_root::user_home_dir().unwrap_or_else(|| PathBuf::from("."));
    legacy_shared_kb_path_under(&home)
}

/// 给定主目录下的旧整机共享知识库路径。
pub fn legacy_shared_kb_path_under(home: &Path) -> PathBuf {
    home.join(STABLEDGE_HOME_DIR).join(KNOWLEDGE_BASE_DIR)
}

/// 路径比较键：去掉 `\\?\`、统一分隔符、折叠重复分隔符与 `.` 段、去掉末尾分隔符；
/// Windows 上 `\` 与 `/` 都算分隔符且不分大小写。只做字符串处理，不访问文件系统。
fn comparable_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let raw = match raw.strip_prefix(VERBATIM_PREFIX) {
        Some(rest) => match rest.strip_prefix(VERBATIM_UNC_SEGMENT) {
            Some(unc) => format!(r"\\{unc}"),
            None => rest.to_owned(),
        },
        None => raw.into_owned(),
    };
    let unified = if cfg!(windows) {
        raw.replace('\\', "/")
    } else {
        raw
    };
    let leading = unified.len() - unified.trim_start_matches(KEY_SEPARATOR).len();
    let mut key = KEY_SEPARATOR
        .to_string()
        .repeat(leading.min(UNC_LEADING_SEPARATORS));
    let body = unified
        .split(KEY_SEPARATOR)
        .filter(|segment| !segment.is_empty() && *segment != CURRENT_DIR_SEGMENT)
        .collect::<Vec<_>>()
        .join(&KEY_SEPARATOR.to_string());
    key.push_str(&body);
    if cfg!(windows) {
        key.to_lowercase()
    } else {
        key
    }
}

/// 规范化后两个路径是否指向同一位置（大小写、分隔符、末尾斜杠、`\\?\` 前缀的差异都忽略）。
pub fn paths_equivalent(a: &Path, b: &Path) -> bool {
    comparable_path_key(a) == comparable_path_key(b)
}

/// `child` 是否就是 `base` 或落在 `base` 之下（规范化后按整段比较，`a/kb-x` 不算在 `a/kb` 下）。
pub fn path_within(child: &Path, base: &Path) -> bool {
    let (child_key, base_key) = (comparable_path_key(child), comparable_path_key(base));
    child_key == base_key
        || child_key
            .strip_prefix(base_key.trim_end_matches(KEY_SEPARATOR))
            .is_some_and(|rest| rest.starts_with(KEY_SEPARATOR))
}

/// `path` 是否就是 `home` 下的旧整机共享默认知识库（规范化比较，见 [`paths_equivalent`]）。
pub fn is_legacy_shared_kb_path(path: &Path, home: &Path) -> bool {
    paths_equivalent(path, &legacy_shared_kb_path_under(home))
}

/// 按当前主目录判断 `path` 是否为旧整机共享默认知识库。
pub fn is_current_legacy_shared_kb_path(path: &Path) -> bool {
    let home = super::data_root::user_home_dir().unwrap_or_else(|| PathBuf::from("."));
    is_legacy_shared_kb_path(path, &home)
}

/// 旧共享知识库目录是否存在且非空。只看有没有任何条目，不读文件内容、不向外返回文件名。
pub fn legacy_shared_kb_present_at(path: &Path) -> bool {
    std::fs::read_dir(path)
        .map(|mut entries| entries.next().is_some())
        .unwrap_or(false)
}

#[cfg(test)]
#[path = "paths_ext_tests.rs"]
mod tests;
