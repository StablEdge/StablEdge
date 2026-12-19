//! 敏感方法表（K-ZERO）：参数里带密码、令牌、授权码、桥 token 的方法。和宿主
//! `src-tauri/src/tui_bridge/protocol_secret.rs` 是同一张表：宿主单测读本文件的字面值核对两边一致，
//! 本文件的单测核对字面值和各协议模块的常量一致。以后新增带密钥的方法，两边各加一行。
//!
//! 客户端怎么用：[`crate::bridge::Bridge::request`] 写完这一行后，对表里的方法把序列化缓冲和
//! `params` 一起清零再释放（见 [`scrub`]）。

use serde_json::Value;
use zeroize::Zeroize;

/// 带密钥的方法（线上字面值，宿主单测按字面值比）。
pub const SENSITIVE_METHODS: &[&str] = &[
    "hello",
    "auth.login",
    "auth.change_password",
    // 钥匙串密码（Q-323 甲）。
    "auth.keyring_unlock",
    "channel.account.create",
    "forge.account.add",
    "issue_sync.credentials.save",
    "mcp.secret.set",
    "plugin.oauth.client_secret.set",
    "plugin.oauth.complete_manual",
    "mcp.oauth.complete_manual",
    "question.secret_submit",
    // 保管箱密码（C9）。
    "browser.credentials.upsert",
    // SSH 密码或私钥口令、远端控制账号凭据与可能带账号密码的代理地址（支9a）。
    "remote.hosts.upsert",
    "remote.hosts.test",
    "remote.hosts.trust",
    "channel.account.set_secret",
    "channel.account.update",
    // StablEdge Me 的模型 Key。
    "me.key.set",
];

/// 这个方法的参数要不要在用完后清零。
pub fn is_sensitive(method: &str) -> bool {
    SENSITIVE_METHODS.contains(&method)
}

/// 把一个 JSON 值里所有字符串（含嵌套的）就地清零；对象的键是参数名，不动。
pub fn scrub(value: &mut Value) {
    match value {
        Value::String(text) => text.zeroize(),
        Value::Array(items) => items.iter_mut().for_each(scrub),
        Value::Object(map) => map.values_mut().for_each(scrub),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

#[cfg(test)]
#[path = "secret_methods_tests.rs"]
mod tests;
