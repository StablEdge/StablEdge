//! 可在手机上填写的密钥类卡片：前端登记的形状、登记校验、下行表单 body（docs/手机随行配对方案.md §6.22）。
//!
//! 这里只有卡片参数（变量名、域名、主机、对话），**不含任何值**。
use serde::{Deserialize, Serialize};
use specta::Type;

/// 一张 `secret_env` 卡最多几个变量（与 `SECRET_ENV_GROUP_MAX` 一致）。
pub const MAX_FIELDS: usize = crate::security::secret_env::SECRET_ENV_REQUEST_MAX;
/// 题目文字上限，与手机 snapshot 的题目裁剪一致（`QUESTION_TEXT_LIMIT`）。
pub const TITLE_MAX_CHARS: usize = 500;
/// need id 前缀（snapshot `NEED_QUESTION`）。
pub const NEED_PREFIX: &str = "q:";

/// 五种可在手机上填写的卡（与前端 `MOBILE_SECRET_FORM_KINDS` 一致）。生成的 TS 类型名为
/// `MobileSecretKind`；本模块内部沿用短名 `CardKind`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MobileSecretKind {
    Credential,
    SecretEnv,
    SecretEnvDelete,
    SecretEnvTokenGrant,
    SecretEnvRemoteGrant,
}

pub use MobileSecretKind as CardKind;

impl CardKind {
    /// 手机提交时必须带的 `action`。
    pub fn action(self) -> &'static str {
        match self {
            Self::Credential | Self::SecretEnv => "save",
            Self::SecretEnvDelete => "delete",
            Self::SecretEnvTokenGrant | Self::SecretEnvRemoteGrant => "allow",
        }
    }
}

/// 前端登记的一张卡（来自桌面卡片的 spec）。
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MobileSecretCard {
    /// `q:<questionId>`，与 snapshot 的 need id 相同。
    pub need_id: String,
    pub conversation_id: String,
    pub kind: CardKind,
    pub title: String,
    /// `secret_env` 要填的变量 / 删除卡要删的变量 / 主机授权卡要授权的变量。
    #[serde(default)]
    pub names: Vec<String>,
    /// 已有值、会被覆盖的变量。
    #[serde(default)]
    pub existing: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub group: Option<String>,
    /// `credential` 的站点域名。
    #[serde(default)]
    pub domain: String,
    /// `secret_env_remote_grant` 的主机显示名与 SSH profile。
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub profile_id: String,
    /// 卡片所属对话（`secret_env*` 写入时用）。
    #[serde(default)]
    pub thread_id: Option<String>,
    /// 截止时刻（Unix 毫秒）；`None` 为不限时。
    #[serde(default)]
    pub expires_at: Option<i64>,
}

/// 桌面卡片抢锁的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MobileSecretClaim {
    /// 没登记（没有有能力的手机），桌面照常处理。
    NotArmed,
    /// 桌面抢到了，处理完用 `mobile_secret_settle` 关闭或放回。
    Claimed,
    /// 手机正在提交或已经写入，桌面不要再处理。
    Phone,
}

/// 登记参数是否合法；出错时返回字段名（不含值）。
pub fn validate(card: &MobileSecretCard) -> Result<(), &'static str> {
    if !card.need_id.starts_with(NEED_PREFIX) || card.need_id.len() == NEED_PREFIX.len() {
        return Err("needId");
    }
    if card.names.len() > MAX_FIELDS {
        return Err("names");
    }
    let needs_names = matches!(
        card.kind,
        CardKind::SecretEnv | CardKind::SecretEnvDelete | CardKind::SecretEnvRemoteGrant
    );
    if needs_names && card.names.is_empty() {
        return Err("names");
    }
    match card.kind {
        CardKind::Credential if card.domain.is_empty() => Err("domain"),
        CardKind::SecretEnvRemoteGrant if card.profile_id.is_empty() => Err("profileId"),
        CardKind::SecretEnvTokenGrant if card.thread_id.as_deref().unwrap_or("").is_empty() => {
            Err("threadId")
        }
        _ => Ok(()),
    }
}

/// `secret.form` 的 body（不含任何值）。
pub fn form_body(card: &MobileSecretCard, token: &str) -> serde_json::Value {
    let fields: Vec<serde_json::Value> = match card.kind {
        CardKind::Credential | CardKind::SecretEnvTokenGrant => Vec::new(),
        _ => card
            .names
            .iter()
            .map(|name| {
                let overwrite = card.kind == CardKind::SecretEnv && card.existing.contains(name);
                serde_json::json!({ "name": name, "overwrite": overwrite })
            })
            .collect(),
    };
    serde_json::json!({
        "need_id": card.need_id,
        "conversation_id": card.conversation_id,
        "card_token": token,
        "kind": card.kind,
        "title": card.title.chars().take(TITLE_MAX_CHARS).collect::<String>(),
        "fields": fields,
        "description": card.description,
        "group": card.group,
        "domain": card.domain,
        "host": card.host,
        "expires_at": card.expires_at,
    })
}

/// `secret.form.closed` 的 body。
pub fn closed_body(need_id: &str, reason: &str) -> serde_json::Value {
    serde_json::json!({ "need_id": need_id, "reason": reason })
}
