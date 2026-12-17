//! 注入 SDK 的桥请求片段：`request(method, params)` 与回包结算 `settleBridgeReply(message)`，
//! SDK 里所有宿主调用都经它发出。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行；依赖其中的 `context`。插件的 Promise 必须结束：
//! `postMessage` 同步抛错（结构化克隆失败）时就地以 `PLUGIN_WORKSPACE_INVALID_REQUEST` 拒绝；
//! 宿主始终不回包时以 `PLUGIN_WORKSPACE_BRIDGE_TIMEOUT` 拒绝。兜底时限 = 宿主 `bridgeDeadlineMs`
//! 同一算法 + [`SDK_TIMEOUT_SLACK_MS`]：只要宿主还活着，总是宿主的回包先到，兜底不会误杀长请求。
//!
//! JS 主体是不经 `format!` 的原样字符串，数值与名称由 [`render`] 以 `const` 前缀注入。

use crate::plugin::generated_workspace_protocol::{errors, methods};

// 以下 6 个与前端 `bridgeConstants.ts` / `bridgeMessaging.ts` 同名常量取值一致，
// 由 vitest `sdkBridgeRequest.test.ts` 读本文件校验。
pub(crate) const DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS: u64 = 30_000;
/// `agent.lite.send`、`agent.trigger` 要等宿主受理一轮 Agent（前端引擎最多等 90 秒）。
pub(crate) const AGENT_SEND_BRIDGE_TIMEOUT_MS: u64 = 100_000;
const MIN_PLUGIN_WORKER_TIMEOUT_MS: u64 = 100;
const MAX_PLUGIN_WORKER_TIMEOUT_MS: u64 = 120_000;
/// 15 分钟：`runtime.*` 走 Agent 运行时。
const RUNTIME_OPERATION_TIMEOUT_MS: u64 = 900_000;
const WORKER_TIMEOUT_SLACK_MS: u64 = 5_000;
/// SDK 兜底比宿主 deadline 再晚这么久，留给宿主回包在主线程排队与投递。
const SDK_TIMEOUT_SLACK_MS: u64 = 5_000;
/// 与宿主 `bridgeDeadlineMs` 的 `runtime.` 判断一致。
const RUNTIME_OPERATION_PREFIX: &str = "runtime.";
// 余量为 0 就会与宿主同时到期，抄在宿主回包之前拒绝。
const _: () = assert!(SDK_TIMEOUT_SLACK_MS > 0);

const REQUEST_SCRIPT: &str = r#"const pending = new Map();
let sequence = 0;
// 与宿主 bridgeMessaging.ts 的 bridgeDeadlineMs 同一算法：宿主按它给每条请求计时并回 BRIDGE_TIMEOUT。
function hostBridgeDeadlineMs(method, params) {
  if (AGENT_SEND_METHODS.includes(method)) return AGENT_SEND_BRIDGE_TIMEOUT_MS;
  if (method !== WORKER_INVOKE_METHOD) return DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS;
  const fields = params && typeof params === "object" ? params : {};
  if (typeof fields.operation === "string" && fields.operation.startsWith(RUNTIME_OPERATION_PREFIX)) {
    return RUNTIME_OPERATION_TIMEOUT_MS;
  }
  const requested = typeof fields.timeout_ms === "number"
    ? Math.min(MAX_PLUGIN_WORKER_TIMEOUT_MS, Math.max(MIN_PLUGIN_WORKER_TIMEOUT_MS, fields.timeout_ms))
    : DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS;
  return requested + WORKER_TIMEOUT_SLACK_MS;
}
function bridgeFailure(message, code) {
  return Object.assign(new Error(message), { code, retryable: false });
}
function request(method, params = {}) {
  const requestId = `${Date.now().toString(36)}-${(++sequence).toString(36)}`;
  return new Promise((resolve, reject) => {
    // 兜底只在宿主完全没回包时生效：比宿主 deadline 晚 SDK_TIMEOUT_SLACK_MS。
    const timer = setTimeout(() => {
      if (!pending.delete(requestId)) return;
      reject(bridgeFailure("Bridge request timed out: the host never answered", BRIDGE_TIMEOUT_CODE));
    }, hostBridgeDeadlineMs(method, params) + SDK_TIMEOUT_SLACK_MS);
    pending.set(requestId, { resolve, reject, timer });
    try {
      // includeUserActivation：让浏览器在消息事件上附带本 iframe 的用户激活状态，宿主据此核实
      // params.user_activated（插件自报不算数）；targetOrigin 仍为 "*"，与改前一致。
      window.parent.postMessage({
        protocol_version: context.protocolVersion,
        instance_id: context.instanceId,
        nonce: context.nonce,
        request_id: requestId,
        method,
        params
      }, { targetOrigin: "*", includeUserActivation: true });
    } catch (error) {
      // 结构化克隆失败（函数、DOM 节点等）在这里同步抛出，宿主收不到请求，只能就地拒绝。
      clearTimeout(timer);
      pending.delete(requestId);
      const reason = String((error && error.message) || error);
      reject(bridgeFailure(`Bridge request could not be sent: ${reason}`, INVALID_REQUEST_CODE));
    }
  });
}
// 只认 pending 里还在的 request_id；兜底超时后迟到的回包返回 false，由调用方当作无关报文忽略。
function settleBridgeReply(message) {
  const entry = pending.get(message.request_id);
  if (!entry) return false;
  pending.delete(message.request_id);
  clearTimeout(entry.timer);
  if (message.ok) entry.resolve(message.result);
  else entry.reject(Object.assign(new Error(message.error?.message || "Plugin bridge failed"), message.error));
  return true;
}"#;

/// 渲染请求片段：`const` 前缀注入时限、方法名与错误码，后接原样 JS 主体。
pub(super) fn render() -> String {
    format!(
        "const DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS = {DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS};\n\
         const MIN_PLUGIN_WORKER_TIMEOUT_MS = {MIN_PLUGIN_WORKER_TIMEOUT_MS};\n\
         const MAX_PLUGIN_WORKER_TIMEOUT_MS = {MAX_PLUGIN_WORKER_TIMEOUT_MS};\n\
         const RUNTIME_OPERATION_TIMEOUT_MS = {RUNTIME_OPERATION_TIMEOUT_MS};\n\
         const WORKER_TIMEOUT_SLACK_MS = {WORKER_TIMEOUT_SLACK_MS};\n\
         const SDK_TIMEOUT_SLACK_MS = {SDK_TIMEOUT_SLACK_MS};\n\
         const AGENT_SEND_BRIDGE_TIMEOUT_MS = {AGENT_SEND_BRIDGE_TIMEOUT_MS};\n\
         const AGENT_SEND_METHODS = [{agent_lite_send}, {agent_trigger}];\n\
         const WORKER_INVOKE_METHOD = {worker_invoke};\n\
         const RUNTIME_OPERATION_PREFIX = {runtime_prefix};\n\
         const BRIDGE_TIMEOUT_CODE = {bridge_timeout};\n\
         const INVALID_REQUEST_CODE = {invalid_request};\n\
         {REQUEST_SCRIPT}",
        worker_invoke = js_string(methods::WORKER_INVOKE),
        agent_lite_send = js_string(methods::AGENT_LITE_SEND),
        agent_trigger = js_string(methods::AGENT_TRIGGER),
        runtime_prefix = js_string(RUNTIME_OPERATION_PREFIX),
        bridge_timeout = js_string(errors::PLUGIN_WORKSPACE_BRIDGE_TIMEOUT),
        invalid_request = js_string(errors::PLUGIN_WORKSPACE_INVALID_REQUEST),
    )
}

fn js_string(value: &str) -> String {
    serde_json::Value::from(value).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_script_injects_deadlines_and_error_codes() {
        let source = render();
        for line in [
            "const DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS = 30000;",
            "const MIN_PLUGIN_WORKER_TIMEOUT_MS = 100;",
            "const MAX_PLUGIN_WORKER_TIMEOUT_MS = 120000;",
            "const RUNTIME_OPERATION_TIMEOUT_MS = 900000;",
            "const WORKER_TIMEOUT_SLACK_MS = 5000;",
            "const SDK_TIMEOUT_SLACK_MS = 5000;",
            "const AGENT_SEND_BRIDGE_TIMEOUT_MS = 100000;",
            r#"const RUNTIME_OPERATION_PREFIX = "runtime.";"#,
        ] {
            assert!(source.contains(line), "missing `{line}`");
        }
        assert!(source.contains(&format!(
            r#"const WORKER_INVOKE_METHOD = "{}";"#,
            methods::WORKER_INVOKE
        )));
        assert!(source.contains(&format!(
            r#"const AGENT_SEND_METHODS = ["{}", "{}"];"#,
            methods::AGENT_LITE_SEND,
            methods::AGENT_TRIGGER
        )));
        assert!(source.contains(&format!(
            r#"const BRIDGE_TIMEOUT_CODE = "{}";"#,
            errors::PLUGIN_WORKSPACE_BRIDGE_TIMEOUT
        )));
        assert!(source.contains(&format!(
            r#"const INVALID_REQUEST_CODE = "{}";"#,
            errors::PLUGIN_WORKSPACE_INVALID_REQUEST
        )));
        assert!(source.ends_with(REQUEST_SCRIPT));
    }

    #[test]
    fn request_script_never_leaves_a_promise_pending() {
        let source = render();
        // 兜底超时：到期从 pending 删除并拒绝；时限 = 宿主 deadline + SDK 余量。
        assert!(source.contains("hostBridgeDeadlineMs(method, params) + SDK_TIMEOUT_SLACK_MS"));
        assert!(source.contains("if (!pending.delete(requestId)) return;"));
        assert!(source.contains("bridgeFailure(\"Bridge request timed out"));
        assert!(source.contains("BRIDGE_TIMEOUT_CODE));"));
        // postMessage 同步抛错：清定时器与 pending，以平台错误码拒绝。
        let failed = source
            .split("} catch (error) {")
            .nth(1)
            .and_then(|rest| rest.split("function settleBridgeReply").next())
            .expect("postMessage catch block");
        assert!(failed.contains("clearTimeout(timer);"));
        assert!(failed.contains("pending.delete(requestId);"));
        assert!(failed.contains("INVALID_REQUEST_CODE"));
        // 回包清定时器；超时后迟到的回包查不到 pending，返回 false。
        assert!(source.contains("clearTimeout(entry.timer);"));
        assert!(source.contains("if (!entry) return false;"));
    }

    #[test]
    fn request_script_lets_the_browser_attach_user_activation() {
        let source = render();
        // 宿主读消息事件上的 userActivation 核实用户点击，发送方不带这个选项时它是 null。
        assert!(source.contains(r#"}, { targetOrigin: "*", includeUserActivation: true });"#));
        assert!(!source.contains(r#"}, "*");"#));
    }
}
