//! 凭据元数据（§11.1.1）：类型推断、类型与传输的匹配、导入时的 `stabledge.credentials`、
//! 「密钥」页视图。元数据只是展示信息，不进启动指纹；值只在钥匙串。

use super::super::constants::CONFIG_LIST_MAX_ITEMS;
use super::super::constants_credentials::{
    API_KEY_NAME_EXACT, API_KEY_NAME_SUFFIXES, AUTHORIZATION_HEADER, BEARER_SCHEME,
    META_FIELD_KIND, META_FIELD_SOURCE,
};
use super::super::constants_remote::HEADER_SECRET_NAMESPACE;
use super::super::constants_text::{
    SERVER_SECRET_REF_PREFIX, TRANSPORT_STDIO, VAR_OPEN, VAR_SECRET_PREFIX,
};
use super::super::secrets::{header_key, key_of_slot, normalize_key};
use super::super::types::{
    McpCredentialKind, McpCredentialMeta, McpCredentialSource, McpSecretStatus, McpServerDraft,
};
use super::client_cert_meta;
use super::interpolate::secret_refs;
use super::secret_like::{is_credential_name, is_secret_value, secret_slot};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashSet};

/// 对外键的规范形式：`header:<小写头名>` 或环境变量 slot；不合法返回 `None`。
/// `oauth:` 命名空间只归宿主登录流程管，用户可见的凭据元数据 / 命令一律不认（返回 `None`）。
pub fn canonical_key(key: &str) -> Option<String> {
    if super::super::secrets::is_oauth_key(key) {
        return None;
    }
    normalize_key(key).ok().map(|slot| key_of_slot(&slot))
}

pub fn is_header_key(key: &str) -> bool {
    key.starts_with(HEADER_SECRET_NAMESPACE)
}

/// 名称像 API Key：`x-api-key` / `api-key` / `*_API_KEY`（`-` 视同 `_`，大小写不敏感）。
pub fn is_api_key_name(name: &str) -> bool {
    let upper = name.trim().to_ascii_uppercase().replace('-', "_");
    API_KEY_NAME_EXACT.contains(&upper.as_str())
        || API_KEY_NAME_SUFFIXES
            .iter()
            .any(|suffix| upper.ends_with(suffix))
}

pub fn is_authorization(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case(AUTHORIZATION_HEADER)
}

pub fn has_bearer_prefix(value: &str) -> bool {
    value
        .trim_start()
        .get(..BEARER_SCHEME.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(BEARER_SCHEME))
}

/// 推断规则：`Authorization` 且值以 `Bearer ` 开头 → Bearer；名称像 API Key → API Key；
/// 其余请求头 → 自定义请求头；环境变量 → 环境变量密钥。`value` 未知时按非 Bearer 处理。
pub fn infer_kind(is_header: bool, name: &str, value: Option<&str>) -> McpCredentialKind {
    if is_header && is_authorization(name) && value.is_some_and(has_bearer_prefix) {
        McpCredentialKind::Bearer
    } else if is_api_key_name(name) {
        McpCredentialKind::ApiKey
    } else if is_header {
        McpCredentialKind::Header
    } else {
        McpCredentialKind::EnvSecret
    }
}

/// 类型能不能用在这个键上：Bearer 只能是 `header:authorization`，自定义请求头只能是请求头，
/// 环境变量密钥只能是环境变量，API Key 两者皆可。客户端证书只能是固定键 `CLIENT_CERT`。
pub fn kind_fits(kind: McpCredentialKind, key: &str) -> bool {
    let header = is_header_key(key);
    match kind {
        McpCredentialKind::ClientCert => client_cert_meta::fits(key),
        McpCredentialKind::Bearer => key == header_key(AUTHORIZATION_HEADER),
        McpCredentialKind::Header => header,
        McpCredentialKind::ApiKey => true,
        McpCredentialKind::EnvSecret => !header,
    }
}

/// 新增一行时由名称和类型得出对外键：请求头类（Bearer / 自定义请求头 / 远程的 API Key）
/// 用 `header:<小写名>`，其余用环境变量 slot。
pub fn key_for_new(transport: &str, kind: McpCredentialKind, name: &str) -> Option<String> {
    let name = name.trim();
    let header = match kind {
        McpCredentialKind::Bearer | McpCredentialKind::Header => true,
        McpCredentialKind::ApiKey => transport != TRANSPORT_STDIO,
        McpCredentialKind::EnvSecret => false,
        McpCredentialKind::ClientCert => return client_cert_meta::key_for_new(transport),
    };
    let raw = if header {
        header_key(name)
    } else {
        name.to_owned()
    };
    canonical_key(&raw)
}

/// 保存前校验元数据：键必须是规范形式，类型要和键匹配（客户端证书与传输的关系见 client_cert_meta）。
pub fn validate_meta(draft: &McpServerDraft) -> Result<(), String> {
    if draft.credentials.len() > CONFIG_LIST_MAX_ITEMS {
        return Err("too many credential entries".into());
    }
    for (key, meta) in &draft.credentials {
        if canonical_key(key).as_deref() != Some(key.as_str()) {
            return Err(format!("credential key `{key}` is not canonical"));
        }
        if !kind_fits(meta.kind, key) {
            return Err(format!("credential `{key}` cannot use this type"));
        }
    }
    Ok(())
}

/// 写进钥匙串的值：Bearer 类型只填令牌，这里补 `Bearer ` 前缀（已带则不重复）；其他原样写入。
pub fn stored_value(kind: McpCredentialKind, value: &str) -> String {
    if kind != McpCredentialKind::Bearer {
        return value.to_owned();
    }
    let token = value.trim();
    if has_bearer_prefix(token) {
        token.to_owned()
    } else {
        format!("{BEARER_SCHEME}{token}")
    }
}

/// 本服务器专用密钥引用 `${secret:mcp/<server>/<键>}` 里的规范键。
pub fn own_refs(draft: &McpServerDraft, value: &str) -> Vec<String> {
    let own_prefix = format!("{SERVER_SECRET_REF_PREFIX}{}/", draft.name);
    secret_refs(value)
        .into_iter()
        .filter_map(|reference| reference.strip_prefix(&own_prefix).and_then(canonical_key))
        .collect()
}

/// 配置（环境变量、请求头、参数）里引用的全部本服务器专用密钥。
pub fn referenced_keys(draft: &McpServerDraft) -> BTreeSet<String> {
    draft
        .env
        .values()
        .chain(draft.headers.values())
        .chain(draft.args.iter())
        .flat_map(|value| own_refs(draft, value))
        .collect()
}

/// 显示名：请求头取配置里的原始写法，环境变量取变量名；找不到就用键本身。
pub fn display_name(draft: &McpServerDraft, key: &str) -> String {
    if let Some(lower) = key.strip_prefix(HEADER_SECRET_NAMESPACE) {
        return draft
            .headers
            .keys()
            .find(|name| name.trim().eq_ignore_ascii_case(lower))
            .cloned()
            .unwrap_or_else(|| lower.to_owned());
    }
    draft
        .env
        .keys()
        .find(|name| secret_slot(name) == key)
        .cloned()
        .unwrap_or_else(|| key.to_owned())
}

/// 导入文本 `stabledge.credentials`：`{ "<键>": { "kind": …, "source": … } }`。
/// 来源只认「手动填写 / 从配置导入」，其余按导入；解析不了的条目跳过并提示。
pub fn parse_meta(
    value: Option<&Value>,
    warnings: &mut Vec<String>,
) -> BTreeMap<String, McpCredentialMeta> {
    let mut out = BTreeMap::new();
    let Some(Value::Object(map)) = value else {
        return out;
    };
    for (raw_key, entry) in map {
        let kind = entry
            .get(META_FIELD_KIND)
            .cloned()
            .and_then(|v| serde_json::from_value::<McpCredentialKind>(v).ok());
        let (Some(key), Some(kind)) = (canonical_key(raw_key), kind) else {
            warnings.push(format!("credential metadata `{raw_key}` ignored"));
            continue;
        };
        let source = match entry
            .get(META_FIELD_SOURCE)
            .cloned()
            .and_then(|v| serde_json::from_value::<McpCredentialSource>(v).ok())
        {
            Some(McpCredentialSource::Manual) => McpCredentialSource::Manual,
            _ => McpCredentialSource::Imported,
        };
        out.insert(
            key,
            McpCredentialMeta {
                kind,
                source,
                updated_at_ms: None,
            },
        );
    }
    out
}

/// 导入时要把明文搬进钥匙串的一组键值：`key_for` 把键名换成对外密钥键，
/// `move_all` 为 true 时不管像不像凭据都搬。
struct SecretSource<'a> {
    map: &'a mut BTreeMap<String, String>,
    key_for: fn(&str) -> String,
    move_all: bool,
}

/// 导入时把明文移出配置，原处换成 `${secret:mcp/<name>/<键>}` 引用；
/// 返回要写进钥匙串的 (slot, 明文) 与移入的键。
pub fn move_plaintext(
    draft: &mut McpServerDraft,
    name: &str,
    declared: &BTreeMap<String, McpCredentialMeta>,
) -> (Vec<(String, String)>, Vec<String>) {
    let mut secrets = Vec::new();
    let mut secret_keys = Vec::new();
    // 环境变量只搬像凭据的值；请求头的值一律搬进钥匙串（§11.1：配置里只留头名和引用）。
    let maps = [
        SecretSource {
            map: &mut draft.env,
            key_for: secret_slot,
            move_all: false,
        },
        SecretSource {
            map: &mut draft.headers,
            key_for: header_key,
            move_all: true,
        },
    ];
    for SecretSource {
        map,
        key_for,
        move_all,
    } in maps
    {
        for (key, value) in map.iter_mut() {
            if value.contains(VAR_OPEN) || value.is_empty() {
                continue;
            }
            let slot = key_for(key);
            if move_all
                || is_credential_name(key)
                || is_secret_value(value)
                || declared.contains_key(&slot)
            {
                secrets.push((slot.clone(), std::mem::take(value)));
                *value = format!(
                    "{VAR_OPEN}{VAR_SECRET_PREFIX}{SERVER_SECRET_REF_PREFIX}{name}/{slot}}}"
                );
                secret_keys.push(slot);
            }
        }
    }
    (secrets, secret_keys)
}

/// 导入时给移入钥匙串的每条凭据写元数据：类型优先取 `stabledge.credentials` 里声明的（与传输不匹配就丢弃并提示），
/// 否则按名称和明文推断；来源默认「从配置导入」。声明为 Bearer 的值缺前缀时补上。声明了但配置没引用的键丢弃。
pub fn import_meta(
    draft: &mut McpServerDraft,
    moved: &mut [(String, String)],
    mut declared: BTreeMap<String, McpCredentialMeta>,
    warnings: &mut Vec<String>,
) {
    declared.retain(|key, meta| {
        let fits = kind_fits(meta.kind, key);
        if !fits {
            warnings.push(format!(
                "credential `{key}` type does not fit; inferred instead"
            ));
        }
        fits
    });
    for (key, value) in moved.iter_mut() {
        let meta = declared
            .remove(key.as_str())
            .unwrap_or_else(|| McpCredentialMeta {
                kind: infer_kind(
                    is_header_key(key),
                    &display_name(draft, key),
                    Some(value.as_str()),
                ),
                source: McpCredentialSource::Imported,
                updated_at_ms: None,
            });
        *value = stored_value(meta.kind, value);
        draft.credentials.insert(key.clone(), meta);
    }
    let referenced = referenced_keys(draft);
    for (key, meta) in declared {
        if referenced.contains(&key) {
            draft.credentials.insert(key, meta);
        }
    }
}

/// 「密钥」页视图：引用到的与钥匙串里已有的键，再加客户端证书。没有元数据（R1 旧条目）按推断规则显示类型、
/// 来源为「未知」。`bearer_probe(key)` 只在宿主内判断已存值是否以 `Bearer ` 开头，值本身不出这个函数。
pub fn status_rows(
    draft: &McpServerDraft,
    set: &HashSet<String>,
    bearer_probe: impl Fn(&str) -> bool,
) -> Vec<McpSecretStatus> {
    let mut keys = referenced_keys(draft);
    keys.extend(set.iter().cloned());
    keys.into_iter()
        .map(|key| {
            let name = display_name(draft, &key);
            let meta = draft.credentials.get(&key);
            let header = is_header_key(&key);
            let kind = meta.map_or_else(
                || {
                    let bearer = header && is_authorization(&name) && bearer_probe(&key);
                    if bearer {
                        McpCredentialKind::Bearer
                    } else {
                        infer_kind(header, &name, None)
                    }
                },
                |meta| meta.kind,
            );
            McpSecretStatus {
                set: set.contains(&key),
                source: meta.map_or(McpCredentialSource::Unknown, |meta| meta.source),
                updated_at_ms: meta.and_then(|meta| meta.updated_at_ms),
                kind,
                name,
                key,
            }
        })
        .chain(client_cert_meta::status_row(draft))
        .collect()
}

#[cfg(test)]
#[path = "credentials_tests.rs"]
mod tests;
