//! 注入 SDK 的 Agent Lite 与账号片段：`stabledgePlugin.agent.lite`、`stabledgePlugin.account`。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行。依赖其中的 `request`，以及截图片段的
//! `captureProvider`、窗口片段的 `userActivated`（都是函数声明，调用时已就绪）。片段经
//! [`prepend_to`] 拼在截图片段之前：`agentApi` 定义时就要引用 `agentLiteApi`。
//! 脚本只做参数整形；能不能用（权限、界面种类、手势）一律由宿主裁决并返回明确错误码。

use crate::plugin::generated_workspace_protocol::methods;

/// 把本片段放在 `following`（截图片段）之前，供 `sdk_script::render` 拼接。
pub(super) fn prepend_to(following: String) -> String {
    format!("{}\n{following}", render())
}

fn render() -> String {
    format!(
        r#"const agentLiteApi = Object.freeze({{
  // 与 agent.trigger 同一写法：字符串是 {{ message }} 简写；截图先在本地取，宿主拒绝时原样抛给插件。
  send: async (options) => {{
    const fields = typeof options === "string" ? {{ message: options }} : (options || {{}});
    const providerId = fields.capture_provider_id;
    const captured = providerId ? await captureProvider(providerId) : null;
    return request("{agent_lite_send}", {{
      message: fields.message,
      thread: fields.thread,
      model_key: fields.model_key,
      summon: fields.summon,
      capture_provider_id: providerId,
      capture_blob_id: captured && captured.ref.blob_id
    }});
  }},
  stop: (threadId) => request("{agent_lite_stop}", {{ thread_id: threadId }}),
  threads: Object.freeze({{
    list: () => request("{agent_lite_threads_list}"),
    get: (threadId, options = {{}}) => request("{agent_lite_threads_get}", {{
      thread_id: threadId,
      limit: options.limit,
      before: options.before
    }})
  }}),
  models: Object.freeze({{ list: () => request("{agent_lite_models_list}") }}),
  projects: Object.freeze({{ list: () => request("{agent_lite_projects_list}") }}),
  // 手势判法同 window.open：浏览器在消息事件上附带激活状态，宿主据此核实，插件自报不算数。
  reveal: (threadId) => request("{agent_lite_reveal}", {{
    thread_id: threadId,
    user_activated: userActivated()
  }})
}});
const accountApi = Object.freeze({{
  balance: Object.freeze({{ get: () => request("{account_balance_get}") }}),
  usage: Object.freeze({{
    byModel: () => request("{account_usage_by_model}"),
    get: () => request("{account_usage_get}")
  }})
}});"#,
        agent_lite_send = methods::AGENT_LITE_SEND,
        agent_lite_stop = methods::AGENT_LITE_STOP,
        agent_lite_threads_list = methods::AGENT_LITE_THREADS_LIST,
        agent_lite_threads_get = methods::AGENT_LITE_THREADS_GET,
        agent_lite_models_list = methods::AGENT_LITE_MODELS_LIST,
        agent_lite_projects_list = methods::AGENT_LITE_PROJECTS_LIST,
        agent_lite_reveal = methods::AGENT_LITE_REVEAL,
        account_balance_get = methods::ACCOUNT_BALANCE_GET,
        account_usage_by_model = methods::ACCOUNT_USAGE_BY_MODEL,
        account_usage_get = methods::ACCOUNT_USAGE_GET,
    )
}

#[cfg(test)]
#[path = "sdk_agent_lite_script_tests.rs"]
mod tests;
