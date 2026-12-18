//! MH 随包交付的两份数据（对齐稿 v0.1 §8.3.6）：宿主只读，规则与 `scripts/me-mh-bundle.mjs` 一致。
//!
//! - `mh-auth-styles.json`：`auth_style` → Key 填进哪个头、加什么前缀。出口代填（`net.upstream`
//!   的 `UpstreamAuthority` 实现）按它写头；协议头、带换行的前缀一律不认。
//! - `mh-preset-origins.json`：预设服务商的默认 origin（保存 Key 时可直接登记进信任表），
//!   以及不带 Key 的本机探测地址（`{origin, path}`；出口只按其中的 origin 认随包本机默认地址）。
//!
//! 安装包里在 `resource_dir/me-data/`；debug 构建找不到时退回源码树里拷入的组件目录。
//! 读不出来或校验不过时整份当作不可用：带 Key 的出站一律拒绝，不猜。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use reqwest::header::HeaderName;
use serde::Deserialize;
use serde_json::Value;

use super::origins::normalize_origin;

/// 宿主认识的 schema 版本（与 `me-mh-bundle.mjs` 的 `KNOWN_SCHEMA_VERSION` 一致）。
pub(crate) const SCHEMA_VERSION: u64 = 1;
pub(crate) const DIR_NAME: &str = "me-data";
pub(crate) const AUTH_STYLES_FILE: &str = "mh-auth-styles.json";
pub(crate) const PRESET_ORIGINS_FILE: &str = "mh-preset-origins.json";

/// 只能由宿主自己写、不许按鉴权描述代填的头（小写）。
const PROTOCOL_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "te",
    "trailer",
    "proxy-authorization",
    "proxy-connection",
    "cookie",
];

/// 一种 `auth_style` 怎么代填。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum AuthStyle {
    /// 写一个头：`name: prefix + key`。
    Header { name: HeaderName, prefix: String },
    /// 自签类 Key（宿主签出短期凭据再填），方案甲下新加类型要先问用户，目前拒绝。
    SelfSigned,
    /// 不带 Key（本机服务）。
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LocalProbe {
    pub origin: String,
    pub path: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct MeData {
    pub auth_styles: BTreeMap<String, AuthStyle>,
    pub default_origins: BTreeSet<String>,
    pub local_probes: Vec<LocalProbe>,
}

impl MeData {
    pub(crate) fn auth_style(&self, name: &str) -> Option<&AuthStyle> {
        self.auth_styles.get(name)
    }

    /// 这个 origin 是不是随包本机预设的默认地址（某条探测的 origin）。只比 origin、不比 path：
    /// MH 探测、发现模型、取模型详情走的路径各家不同（`/api/tags`、`/v1/models/capabilities`……），
    /// 逐条对 path 会把默认地址上的正常请求拒掉（0.4.6 热修）。方法由调用方把关。
    pub(crate) fn is_local_default(&self, origin: &str) -> bool {
        self.local_probes.iter().any(|probe| probe.origin == origin)
    }
}

#[derive(Deserialize)]
struct AuthStylesDoc {
    schema_version: u64,
    styles: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
struct PresetOriginsDoc {
    schema_version: u64,
    default_origins: Vec<String>,
    local_probes: Vec<ProbeDoc>,
}

#[derive(Deserialize)]
struct ProbeDoc {
    origin: String,
    path: String,
}

fn check_version(file: &str, version: u64) -> Result<(), String> {
    if version == SCHEMA_VERSION {
        Ok(())
    } else {
        Err(format!("{file}: unknown schema_version {version}"))
    }
}

fn parse_style(name: &str, value: &Value) -> Result<AuthStyle, String> {
    let fail = |why: &str| Err(format!("{AUTH_STYLES_FILE}: {name} {why}"));
    let Some(object) = value.as_object() else {
        return if value.is_null() {
            Ok(AuthStyle::None)
        } else {
            fail("must be an object or null")
        };
    };
    if object.len() == 1 && object.get("self_signed") == Some(&Value::Bool(true)) {
        return Ok(AuthStyle::SelfSigned);
    }
    if object.get("placement").and_then(Value::as_str) != Some("header") {
        return fail("only placement=header / self_signed / null");
    }
    let Some(raw_name) = object.get("name").and_then(Value::as_str) else {
        return fail("name must be a string");
    };
    // HeaderName 只收 token 字符，并统一成小写。
    let Ok(header) = HeaderName::from_bytes(raw_name.as_bytes()) else {
        return fail("name is not a header token");
    };
    if PROTOCOL_HEADERS.contains(&header.as_str()) {
        return fail("name is a protocol header");
    }
    match object.get("prefix").and_then(Value::as_str) {
        Some(prefix) if !prefix.contains(['\r', '\n', '\0']) => Ok(AuthStyle::Header {
            name: header,
            prefix: prefix.to_owned(),
        }),
        _ => fail("prefix must be a string without line breaks"),
    }
}

fn check_origin(where_: &str, origin: &str) -> Result<String, String> {
    match normalize_origin(origin) {
        Some(normalized) if normalized == origin => Ok(normalized),
        _ => Err(format!(
            "{PRESET_ORIGINS_FILE}: {where_} is not a normalized origin: {origin}"
        )),
    }
}

/// 解析两份数据（已读成文本）；任何一处不合规则就整份报错。
pub(crate) fn parse(auth_styles: &str, preset_origins: &str) -> Result<MeData, String> {
    let auth: AuthStylesDoc =
        serde_json::from_str(auth_styles).map_err(|e| format!("{AUTH_STYLES_FILE}: {e}"))?;
    check_version(AUTH_STYLES_FILE, auth.schema_version)?;
    let auth_styles = auth
        .styles
        .iter()
        .map(|(name, value)| Ok((name.clone(), parse_style(name, value)?)))
        .collect::<Result<_, String>>()?;

    let preset: PresetOriginsDoc =
        serde_json::from_str(preset_origins).map_err(|e| format!("{PRESET_ORIGINS_FILE}: {e}"))?;
    check_version(PRESET_ORIGINS_FILE, preset.schema_version)?;
    let default_origins = preset
        .default_origins
        .iter()
        .enumerate()
        .map(|(i, origin)| check_origin(&format!("default_origins[{i}]"), origin))
        .collect::<Result<_, String>>()?;
    let local_probes = preset
        .local_probes
        .into_iter()
        .enumerate()
        .map(|(i, probe)| {
            let origin = check_origin(&format!("local_probes[{i}].origin"), &probe.origin)?;
            let path_ok = probe.path.starts_with('/')
                && !probe.path.contains(|c: char| c == '?' || c == '#' || c.is_whitespace());
            if !path_ok {
                return Err(format!(
                    "{PRESET_ORIGINS_FILE}: local_probes[{i}].path must start with / and carry no query"
                ));
            }
            Ok(LocalProbe {
                origin,
                path: probe.path,
            })
        })
        .collect::<Result<_, String>>()?;

    Ok(MeData {
        auth_styles,
        default_origins,
        local_probes,
    })
}

/// 从一个 `me-data/` 目录读。
pub(crate) fn load(dir: &Path) -> Result<MeData, String> {
    let read =
        |file: &str| std::fs::read_to_string(dir.join(file)).map_err(|e| format!("{file}: {e}"));
    parse(&read(AUTH_STYLES_FILE)?, &read(PRESET_ORIGINS_FILE)?)
}

fn bundled_dir() -> Option<PathBuf> {
    let installed = crate::runtime_path::registered_resource_dir()
        .map(|dir| dir.join(DIR_NAME))
        .filter(|dir| dir.is_dir());
    #[cfg(debug_assertions)]
    let installed = installed.or_else(|| {
        let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("stabledge-mh")
            .join(DIR_NAME);
        dev.is_dir().then_some(dev)
    });
    installed
}

/// 随包那份（进程内只读一次）。不可用时返回 `None`，原因记一次 error 日志。
pub(crate) fn bundled() -> Option<&'static MeData> {
    static DATA: OnceLock<Option<MeData>> = OnceLock::new();
    DATA.get_or_init(|| {
        let result = bundled_dir()
            .ok_or_else(|| format!("{DIR_NAME}/ not found"))
            .and_then(|dir| load(&dir));
        result
            .map_err(|error| tracing::error!(%error, "[me-core] me-data unavailable"))
            .ok()
    })
    .as_ref()
}

#[cfg(test)]
#[path = "me_data_tests.rs"]
mod tests;
