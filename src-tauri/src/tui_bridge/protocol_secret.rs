//! 敏感方法表（K-ZERO）：参数里带密码、令牌、授权码、桥 token 这类值的桥方法。
//!
//! 两端各有一份同样的表：终端在 `tui/src/protocol/secret_methods.rs`（写线上字面值），本文件的
//! 单测读那份文件核对两边一致。以后新增带密钥的方法，往两边各加一行即可，分派、清零都不用改。
//!
//! 宿主怎么用：连接循环把请求行读进会清零的缓冲（[`super::line_reader`]，能清到哪一层见那边），
//! 分派函数分派完以后对表里的方法调 [`scrub_request`]，把 `params` 里所有字符串清零再释放。
//! 业务函数只借用 `params` 里的值；需要自己留副本的，副本用 `Zeroizing<String>`。

use serde_json::Value;
use zeroize::Zeroize;

use super::protocol::{account, browser, connect, manage, methods, sync, Request};

/// 带密钥的方法（线上名）。顺序无关；两端一致由单测钉住。
pub(super) const SENSITIVE_METHODS: &[&str] = &[
    // 握手带桥文件里的 token。
    methods::HELLO,
    methods::AUTH_LOGIN,
    account::methods::AUTH_CHANGE_PASSWORD,
    // 钥匙串密码（Q-323 甲）。
    account::methods::AUTH_KEYRING_UNLOCK,
    connect::methods::CHANNEL_ACCOUNT_CREATE,
    account::methods::FORGE_ACCOUNT_ADD,
    sync::methods::ISSUE_SYNC_CREDENTIALS_SAVE,
    manage::methods::MCP_SECRET_SET,
    methods::PLUGIN_OAUTH_CLIENT_SECRET_SET,
    // 粘回来的回调地址里带授权码。
    methods::PLUGIN_OAUTH_COMPLETE_MANUAL,
    methods::MCP_OAUTH_COMPLETE_MANUAL,
    account::methods::QUESTION_SECRET_SUBMIT,
    // 保管箱密码（C9）。
    browser::methods::CREDENTIALS_UPSERT,
    // SSH 密码或私钥口令（支9a）：upsert 顶层 `secret`，test / trust 测草稿时的 `draft.secret`。
    super::projects::names::methods::REMOTE_HOSTS_UPSERT,
    super::projects::names::methods::REMOTE_HOSTS_TEST,
    super::projects::names::methods::REMOTE_HOSTS_TRUST,
    // 远端控制账号凭据；`proxy_url` 可能带 `user:pass@`（支9a）。
    connect::methods::CHANNEL_ACCOUNT_SET_SECRET,
    connect::methods::CHANNEL_ACCOUNT_UPDATE,
    // StablEdge Me 的模型 Key（团队版不认这个方法，列着无害）。
    super::me_core::names::methods::ME_KEY_SET,
];

/// 这个方法的参数要不要在用完后清零。
pub(super) fn is_sensitive(method: &str) -> bool {
    SENSITIVE_METHODS.contains(&method)
}

/// 把一个 JSON 值里所有字符串（含嵌套对象、数组里的）就地清零。对象的键是参数名，不动。
pub(super) fn scrub(value: &mut Value) {
    match value {
        Value::String(text) => text.zeroize(),
        Value::Array(items) => items.iter_mut().for_each(scrub),
        Value::Object(map) => map.values_mut().for_each(scrub),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

/// 表里的方法：把请求的 `params` 清零（分派完、请求释放前调）。别的方法不动。
pub(super) fn scrub_request(request: &mut Request) {
    if is_sensitive(&request.method) {
        scrub(&mut request.params);
    }
}

#[cfg(test)]
#[path = "protocol_secret_tests.rs"]
mod tests;
