//! 受信设备凭证的 keyring 条目名。
//!
//! 两类条目，都按「服务器源站」隔离，所以一张凭证只会发回签发它的那台服务器：
//!
//! - 凭证：`device_trust:v1:token:<hash(源站, user_uuid)>` → `{"token","expiresAt"}`。契约要求凭证
//!   绑定 user_uuid，按它存，改密 / 全部登出时手里有 user_uuid 就能直接定位。
//! - 别名：`device_trust:v1:alias:<hash(源站, 规范化登录名)>` → user_uuid。登录前只知道用户输入的
//!   登录名，靠它找到 user_uuid 再取凭证；同一账号用用户名或手机号登录都指向同一张凭证。
//!
//! 条目名只放 sha256 摘要的前缀，不把用户名、服务器地址明文写进系统凭据管理器的目标名。
//! 摘要是小写十六进制（`digest`），条目名整体不含大写字母：keyring 3 在 Windows 上把条目名拼进
//! 凭据的 TargetName（`{条目名}.{服务名}`），凭据管理器比较 TargetName 不区分大小写，若把登录名明文
//! 放进去，`Alice` 与 `alice` 会落到同一条凭据；先做摘要再取小写 hex，只差大小写的登录名摘要不同，
//! 在不区分大小写的比较下仍是两条。

use sha2::{Digest, Sha256};

/// 凭证条目名前缀。
pub const TOKEN_KEY_PREFIX: &str = "device_trust:v1:token:";
/// 登录名 → user_uuid 别名条目名前缀。
pub const ALIAS_KEY_PREFIX: &str = "device_trust:v1:alias:";
/// 条目名里摘要取前多少个十六进制字符（128 bit，足以避免碰撞）。
const KEY_HASH_HEX_LEN: usize = 32;
/// 拼摘要输入时源站与账号之间的分隔符（换行不会出现在源站或 uuid 里）。
const KEY_PART_SEPARATOR: &str = "\n";
/// `Url::origin()` 无法表示的源站（如 `file:`）序列化出来的值。
const OPAQUE_ORIGIN: &str = "null";
/// UB base URL 允许的协议（staging 是 http，生产是 https）。
const ALLOWED_SCHEMES: [&str; 2] = ["http", "https"];

/// 把 `{origin}/api/v1` 形式的 base URL 规范成源站（`scheme://host[:port]`，小写）。
///
/// 同一台服务器换了路径前缀仍是同一张凭证；解析失败或不是 http(s) 时返回 `None`，此时不带凭证。
pub fn normalize_origin(base_url: &str) -> Option<String> {
    let url = reqwest::Url::parse(base_url.trim()).ok()?;
    if !ALLOWED_SCHEMES.contains(&url.scheme()) {
        return None;
    }
    let origin = url.origin().ascii_serialization();
    (origin != OPAQUE_ORIGIN).then_some(origin)
}

/// 登录名规范化：只去首尾空白，保留大小写；全是空白时返回 `None`。
///
/// UB 用户名区分大小写：login 按 `username = 输入值` 原样比较，username 唯一索引是普通 btree，
/// `Alice` 与 `alice` 可以是两个账号。转小写会让两个账号共用一条别名、读出别人的 user_uuid。
/// trim 只会让键变少（首尾空白不同的输入归到一条），不会把两个账号串到一起。
/// 编码成大小写无关的条目名在 [`alias_key`] 里做，这里不动大小写。
pub fn normalize_login_name(login_name: &str) -> Option<String> {
    let normalized = login_name.trim();
    (!normalized.is_empty()).then(|| normalized.to_string())
}

/// 条目名里的账号段：sha256(源站 + 换行 + 账号) 的小写十六进制前缀。
///
/// 输出只含 `0-9a-f`，所以输入哪怕只差大小写，得到的摘要在不区分大小写的比较下也不同
/// （Windows 凭据管理器的 TargetName 就是这样比较的，见模块文档）。
fn digest(origin: &str, account: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(origin.as_bytes());
    hasher.update(KEY_PART_SEPARATOR.as_bytes());
    hasher.update(account.as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    hex[..KEY_HASH_HEX_LEN].to_string()
}

/// 凭证条目名。`origin` 须已经 [`normalize_origin`]。
pub fn token_key(origin: &str, user_uuid: &str) -> String {
    format!("{TOKEN_KEY_PREFIX}{}", digest(origin, user_uuid.trim()))
}

/// 别名条目名。`origin` 须已经 [`normalize_origin`]，`login_name` 须已经 [`normalize_login_name`]。
///
/// 两层原因决定了登录名段必须编码：UB 用户名区分大小写（`Alice`、`alice` 是两个账号），而
/// Windows 凭据管理器的 TargetName 不区分大小写；登录名经 `digest` 变成小写 hex 后，大小写不同的
/// 登录名得到不同的条目名，且不会只差大小写，与 [`token_key`] 同一种编码。
pub fn alias_key(origin: &str, login_name: &str) -> String {
    format!("{ALIAS_KEY_PREFIX}{}", digest(origin, login_name))
}
