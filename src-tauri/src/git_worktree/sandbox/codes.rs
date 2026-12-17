//! 沙箱 / 分支接口的错误码（0.4.5 起新增的放这里；更早的仍在 `mod.rs`），登记见
//! `docs/error-codes.md`。小写：原样交给主 Agent（sidecar `delegate_host_errors.py` 白名单同值）。

/// 集成分支建在对话原来的项目里（`base_root` 不在对话当前作用域内，对话已换项目），不能应用：
/// 否则改动会写回旧项目，绕过作用域。
pub const ERROR_INTEGRATION_OUT_OF_SCOPE: &str = "integration_out_of_scope";
