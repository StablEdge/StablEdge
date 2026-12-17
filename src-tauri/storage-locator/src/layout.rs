//! 数据根与账号目录形状。

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// 数据根目录名：`<系统配置目录>/StablEdge`（Windows 为 `%APPDATA%\StablEdge`），与 bundle identifier 无关。
/// 个人版（feature `me`）是 `StablEdge Me`，与宿主 `flavor::PRODUCT_DIR` 同源，两个形态互不覆盖。
#[cfg(not(feature = "me"))]
pub const DATA_DIR_NAME: &str = "StablEdge";
#[cfg(feature = "me")]
pub const DATA_DIR_NAME: &str = "StablEdge Me";
pub const SYSTEM_DB_FILE: &str = "system.db";
pub const USER_DB_FILE: &str = "user.db";

/// 多租户根段（`<config_dir>/tenants`），P4-1 引入。P11 后真实 tenant id
/// 进 JWT claim，**段名本身**不变。
pub const TENANTS: &str = "tenants";
/// `tenants/<tid>` 之下的 user 段（`tenants/<tid>/users`），P4-1 引入。
pub const USERS: &str = "users";

/// JWT 缺少 tenant claim 或尚未登录时使用的默认 tenant id。
///
/// **命名口径**：与 P2-4 keyring `user` 字段前缀对齐——keyring user 形如
/// `default:<user_hash>:session`，本常量 `"default"` 即对应那条前缀的第一段；
/// 路径形状里 `tenants/<DEFAULT_TENANT_ID>/users/<user_hash>` 与 keyring 的
/// 三段命名（tenant / user / slot）天然对齐，P11 替换值时一处生效。
///
/// **不要**对它再做 hash 派生：`tenant_id` 在 SSE 事件 `reason` /
/// `TENANT_REVOKED` 清理路径上需要直接和后端契约比对，引入 hash 反而要
/// 维护双向映射（与 P2-4 同口径）。
pub const DEFAULT_TENANT_ID: &str = "default";

const USER_HASH_LEN: usize = 16;
const FALLBACK_CONFIG_DIR: &str = ".";

/// 生产环境的数据根目录 `<系统配置目录>/StablEdge`。
pub fn default_config_dir() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from(FALLBACK_CONFIG_DIR))
        .join(DATA_DIR_NAME)
}

/// 计算 `user_root` 的**唯一**拼接点（P4-1 引入）。
///
/// 形状：`<config_dir>/<TENANTS>/<tenant_id>/<USERS>/<user_hash>`。
/// 调用方禁止在外部再次手写 `tenants` / `users` 字面量；段名如需重命名，改这里即可。
pub fn tenant_user_root(config_dir: &Path, tenant_id: &str, user_hash: &str) -> PathBuf {
    config_dir
        .join(TENANTS)
        .join(tenant_id)
        .join(USERS)
        .join(user_hash)
}

/// Derive a short hex directory name from `user_id`.
/// Uses the raw UUID hex (no dashes), first 16 chars.
pub fn user_id_to_hash(user_id: &str) -> String {
    let clean: String = user_id.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    if clean.len() >= USER_HASH_LEN {
        return clean[..USER_HASH_LEN].to_lowercase();
    }
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    user_id.hash(&mut hasher);
    let h = hasher.finish();
    let mut buf = String::with_capacity(USER_HASH_LEN);
    let _ = write!(buf, "{:016x}", h);
    buf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuid_user_id_uses_first_sixteen_hex_digits() {
        assert_eq!(
            user_id_to_hash("1A2B3C4D-5E6F-7081-92A3-B4C5D6E7F809"),
            "1a2b3c4d5e6f7081"
        );
    }

    #[test]
    fn short_user_id_falls_back_to_stable_hex_hash() {
        let hash = user_id_to_hash("jmm");
        assert_eq!(hash.len(), USER_HASH_LEN);
        assert_eq!(hash, user_id_to_hash("jmm"));
    }

    #[test]
    fn tenant_user_root_shape() {
        let root = tenant_user_root(Path::new("C"), "t", "u");
        assert_eq!(
            root,
            Path::new("C")
                .join("tenants")
                .join("t")
                .join("users")
                .join("u")
        );
    }
}
