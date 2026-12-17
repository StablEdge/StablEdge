//! `ai_runtime` 各字段的取值规则。
//!
//! 单独成文件不只是为了行数：这些函数是宿主对"插件能说什么"的全部约束，放在一
//! 起才看得出它们的共同立场——宁可拒装，也不要在运行期对着一个半合法的取值临场
//! 决定怎么办。

use crate::plugin::manifest::{safe_relative, ManifestError};

use super::{AiRuntimeRequest, AiRuntimeResponse, MAX_LIST};

/// 允许克隆源码的主机。白名单而非黑名单：`runtime.ai` 会在沙箱外执行这些源码，
/// 来源必须是可追溯、可举报、且本身有滥用治理的托管方。要加新主机就得改这里——
/// 这是一次需要被 review 的宿主改动，正是它存在的意义。
const SOURCE_HOSTS: &[&str] = &["github.com"];

pub(super) fn ensure(condition: bool) -> Result<(), ManifestError> {
    if condition {
        Ok(())
    } else {
        Err(ManifestError::InvalidField("ai_runtime"))
    }
}

/// 源码地址策略：https + 白名单主机 + 无认证信息 + `owner/repo.git` 两段路径。
///
/// 拒绝 userinfo（`https://user:pass@host/`）是因为它既是凭据泄露，也是 URL 解析
/// 歧义的经典入口——把 `@` 前的部分当主机名读的解析器并不罕见。路径卡死两段是为
/// 了让 `..` 归一化后的残留形态（`/b.git`）也落在合法形状之外。
pub(super) fn validate_source_url(raw: &str) -> Result<(), ManifestError> {
    let parsed = url::Url::parse(raw).map_err(|_| ManifestError::InvalidField("ai_runtime"))?;
    let host = parsed.host_str().unwrap_or_default();
    let segments = parsed
        .path()
        .trim_start_matches('/')
        .split('/')
        .collect::<Vec<_>>();
    ensure(
        parsed.scheme() == "https"
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.port().is_none()
            && parsed.query().is_none()
            && parsed.fragment().is_none()
            && SOURCE_HOSTS.contains(&host)
            && segments.len() == 2
            && segments.iter().all(|segment| valid_token(segment))
            && segments[1].ends_with(".git"),
    )
}

pub(super) fn valid_revision(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn valid_python_version(value: &str) -> bool {
    matches!(value, "3.10" | "3.11" | "3.12" | "3.13")
}

/// 通用短标识：字段名、extras、确认位。
pub(super) fn valid_token(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

/// 锁定版本的包名，如 `imageio-ffmpeg==0.6.0`。不接受区间与 URL：那样装到什么
/// 版本取决于解析当天的索引状态，和固定 revision 的初衷相悖。
pub(super) fn valid_pinned(value: &str) -> bool {
    value
        .split_once("==")
        .is_some_and(|(name, version)| valid_token(name) && valid_token(version))
}

/// `--fp16` 这类开关。只收长选项且不带值：带值就要考虑注入与转义，收益不抵风险。
pub(super) fn valid_flag(value: &str) -> bool {
    value.starts_with("--") && valid_token(value.trim_start_matches('-'))
}

/// companion 兼容旧版本时可请求宿主额外下发的令牌环境变量名。
pub(super) fn valid_env_name(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
        && value
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_uppercase() || byte == b'_')
}

pub(super) fn valid_repository_id(value: &str) -> bool {
    value
        .split_once('/')
        .is_some_and(|(owner, name)| valid_token(owner) && valid_token(name))
}

/// 模型文件相对路径，最多一层子目录（如 `qwen0.6bemo4-merge/config.json`）。
pub(super) fn valid_model_file(value: &str) -> bool {
    let segments = value.split('/').collect::<Vec<_>>();
    !value.contains('\\')
        && safe_relative(std::path::Path::new(value))
        && (1..=2).contains(&segments.len())
        && segments.iter().all(|segment| valid_token(segment))
}

pub(super) fn valid_script_name(value: &str) -> bool {
    valid_token(value) && !value.starts_with('.') && value.contains('.')
}

/// 相对运行时根的目录，最多四层；拒绝绝对路径、`.`、`..` 与 Windows 分隔符。
pub(super) fn valid_runtime_relative_path(value: &str) -> bool {
    let segments = value.split('/').collect::<Vec<_>>();
    !value.contains('\\')
        && safe_relative(std::path::Path::new(value))
        && (1..=4).contains(&segments.len())
        && segments
            .iter()
            .all(|segment| valid_token(segment) && !segment.starts_with('.'))
}

/// 请求路径：绝对、无 traversal、无 query。宿主用它拼 `{base}{path}`。
pub(super) fn validate_path(value: &str) -> Result<(), ManifestError> {
    ensure(
        value.starts_with('/')
            && (2..=128).contains(&value.len())
            && !value.contains("//")
            && !value.contains("..")
            && value.trim_start_matches('/').split('/').all(valid_token),
    )
}

/// 透传值：单行、可打印 ASCII。multipart 段值里出现 CR/LF 就是头注入。
pub(super) fn valid_value(value: &str) -> bool {
    value.len() <= 256 && value.bytes().all(|byte| (0x20..0x7f).contains(&byte))
}

pub(super) fn valid_header_name(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

impl AiRuntimeRequest {
    pub(super) fn validate(&self) -> Result<(), ManifestError> {
        validate_path(&self.path)?;
        ensure((1..=3600).contains(&self.timeout_secs))?;
        ensure(self.confirmations.len() <= MAX_LIST)?;
        ensure(self.confirmations.iter().all(|item| valid_token(item)))?;
        ensure(self.fields.len() <= MAX_LIST)?;
        ensure(self.blobs.len() <= MAX_LIST)?;
        ensure(self.constants.len() <= MAX_LIST)?;
        // 同名部件会让 multipart 出现重复段，对端拿到哪个取决于实现，必须禁掉。
        let mut names = std::collections::HashSet::new();
        for name in self
            .fields
            .iter()
            .map(|field| field.name.as_str())
            .chain(self.blobs.iter().map(|blob| blob.name.as_str()))
            .chain(self.constants.keys().map(String::as_str))
        {
            ensure(valid_token(name) && names.insert(name))?;
        }
        ensure(
            self.fields
                .iter()
                .all(|field| field.default.as_deref().is_none_or(valid_value)),
        )?;
        ensure(
            self.constants
                .values()
                .all(|value| valid_value(value.as_str())),
        )?;
        ensure(
            self.blobs
                .iter()
                .all(|blob| valid_script_name(&blob.file_name)),
        )?;
        self.response.validate()
    }
}

impl AiRuntimeResponse {
    pub(super) fn validate(&self) -> Result<(), ManifestError> {
        // 文件名只对 blob 有意义。给 json/text 也配一个不是无害的冗余，而是两种
        // 读法各自成立的声明——落盘还是不落盘，看谁先读到哪个字段。
        ensure(match (self.kind.as_str(), self.file_name.as_deref()) {
            ("blob", Some(name)) => valid_script_name(name),
            ("json" | "text", None) => true,
            _ => false,
        })?;
        ensure(self.headers.len() <= MAX_LIST)?;
        ensure(self.headers.iter().all(|header| valid_header_name(header)))
    }
}
