//! `!call <插件> <worker> <方法> [JSON]`：不经模型的直通，清单直接读注册表，调用直接进
//! Worker Broker。权限口径与 [`super::cli_plugin`] 一致，只对 full 档开放。
use super::cli_plugin::{has_full_permission, listed, pick_plugin, NEEDS_FULL, STATUS_ENABLED};
use super::config::ChannelConfig;
use crate::plugin_worker::types::{WorkerCaller, WorkerExecutionPolicy, WorkerInvokeRequest};
use crate::state::AppState;

/// 调用结果最多回多少字符。Worker 可以返回一整份文档，IM 里得先截住。
const CALL_RESULT_MAX_CHARS: usize = 1500;

/// 调用失败时最多回多少字符的错误详情。
const CALL_ERROR_MAX_CHARS: usize = 300;

/// `!call <plugin> <worker> <method> [json]` 的参数。
#[derive(Debug, PartialEq, Eq)]
pub(super) struct CallArgs<'a> {
    plugin_id: &'a str,
    worker_id: &'a str,
    method: &'a str,
    /// 原样保留的 JSON 文本，省略时是 `{}`。
    params_json: &'a str,
}

/// 前三段按空白切，剩下**整段**当 JSON。
///
/// 不能对 JSON 也按空白切：`{"q": "hello world"}` 里的空格是内容。
pub(super) fn parse_call(args: &str) -> Option<CallArgs<'_>> {
    let mut rest = args.trim();
    let mut fields = [""; 3];
    for field in fields.iter_mut() {
        let cut = rest.find(char::is_whitespace).unwrap_or(rest.len());
        (*field, rest) = (&rest[..cut], rest[cut..].trim_start());
        if field.is_empty() {
            return None;
        }
    }
    let params_json = if rest.is_empty() { "{}" } else { rest };
    Some(CallArgs {
        plugin_id: fields[0],
        worker_id: fields[1],
        method: fields[2],
        params_json,
    })
}

/// `!call`：让一个已启用插件的 Worker 干一件事。
pub(super) async fn call(
    state: &AppState,
    config: &ChannelConfig,
    thread_id: &str,
    args: &str,
) -> String {
    let Some(parsed) = parse_call(args) else {
        return "用法：`!call <插件序号或 id> <worker> <方法> [JSON 参数]`。".to_owned();
    };
    if serde_json::from_str::<serde_json::Value>(parsed.params_json).is_err() {
        // 先挡住：坏 JSON 到了 broker 那里只会换回一句含糊的失败，而这里能直接说清哪一步错了。
        return "参数不是合法的 JSON。示例：`!call demo main echo {\"text\":\"hi\"}`".to_owned();
    }
    if !has_full_permission(state, config, thread_id).await {
        return NEEDS_FULL.to_owned();
    }
    let records = match state.plugin_manager.registry().list() {
        Ok(records) => listed(records),
        Err(error) => {
            tracing::warn!(error = %error, "channel cli could not read the plugin registry");
            return "没能读到插件清单。".to_owned();
        }
    };
    let ids: Vec<String> = records
        .iter()
        .map(|record| record.plugin_id.clone())
        .collect();
    let plugin_id = match pick_plugin(parsed.plugin_id, &ids) {
        Ok(plugin_id) => plugin_id.to_owned(),
        Err(reply) => return reply,
    };
    let Some(record) = records
        .into_iter()
        .find(|record| record.plugin_id == plugin_id)
    else {
        return format!("没装 `{plugin_id}` 这个插件。发 `!plugins` 看清单。");
    };
    if record.status != STATUS_ENABLED {
        // 没启用的插件在 broker 那里只会得到一句含糊的失败，而这里能直接给出下一步。
        return format!("`{plugin_id}` 还没启用。先发 `!plugin on {plugin_id}`。");
    }
    let request = WorkerInvokeRequest {
        client_request_id: Some(uuid::Uuid::new_v4().to_string()),
        caller: WorkerCaller {
            plugin_id: plugin_id.clone(),
            plugin_version: record.version,
            worker_id: parsed.worker_id.to_owned(),
            // 无界面调用没有工作区实例，这个字段在宿主那侧只作审计标签用。
            worker_instance_id: format!("channel-cli:{}", parsed.worker_id),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: Some(thread_id.to_owned()),
            stream_id: None,
            user_id: None,
            origin: crate::plugin_worker::types::WorkerCallerOrigin::Channel,
        },
        service_id: None,
        method: parsed.method.to_owned(),
        params_json: parsed.params_json.to_owned(),
        policy: granted_policy(state, &plugin_id, parsed.worker_id),
        timeout_ms: None,
    };
    match state.worker_broker.invoke(request).await {
        Ok(result) => truncate(&result.result_json, CALL_RESULT_MAX_CHARS),
        Err(error) => {
            tracing::warn!(error = %error, plugin_id = %plugin_id, "channel cli worker call failed");
            format!(
                "这次调用没有成功：{}",
                truncate(&error, CALL_ERROR_MAX_CHARS)
            )
        }
    }
}

/// 策略不给人在 IM 里选，用桌面端授予这个 Worker 的那一档；没有授权就是 sandbox。
///
/// Broker 要求请求策略与授权完全一致，写死 sandbox 会让 trusted 与本电脑模式的 Worker 永远
/// 调不通。授权本身只能在桌面端给，这里不会因此放宽任何东西。
fn granted_policy(state: &AppState, plugin_id: &str, worker_id: &str) -> WorkerExecutionPolicy {
    let grants = state
        .plugin_manager
        .registry()
        .list_worker_policy_grants(plugin_id)
        .unwrap_or_default();
    match grants
        .iter()
        .find(|grant| grant.worker_id == worker_id)
        .map(|grant| grant.policy.as_str())
    {
        Some("trusted") => WorkerExecutionPolicy::Trusted,
        Some("unrestricted") => WorkerExecutionPolicy::Unrestricted,
        _ => WorkerExecutionPolicy::Sandbox,
    }
}

fn truncate(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    let head: String = text.chars().take(max_chars).collect();
    format!("{head}…（内容过长，已截断）")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_params_keep_their_spaces() {
        // 只有前三段按空白切；JSON 里的空格是内容，切了就成了坏 JSON。
        let parsed = parse_call(r#"demo main echo {"text": "hello world"}"#).expect("parsed");
        assert_eq!(
            parsed,
            CallArgs {
                plugin_id: "demo",
                worker_id: "main",
                method: "echo",
                params_json: r#"{"text": "hello world"}"#,
            }
        );
    }

    #[test]
    fn params_default_to_an_empty_object() {
        let parsed = parse_call("  demo   main   ping  ").expect("parsed");
        assert_eq!(parsed.params_json, "{}", "省略参数不该变成空串送进 broker");
    }

    #[test]
    fn an_incomplete_call_is_rejected_instead_of_guessed() {
        // 少一段就没法组出调用；猜一个 worker 名调过去比回用法危险。
        assert!(parse_call("").is_none());
        assert!(parse_call("demo").is_none());
        assert!(parse_call("demo main").is_none());
    }

    #[test]
    fn a_long_result_is_cut_with_a_visible_marker() {
        let long = "x".repeat(CALL_RESULT_MAX_CHARS + 10);
        let cut = truncate(&long, CALL_RESULT_MAX_CHARS);
        assert!(cut.ends_with("（内容过长，已截断）"), "截断必须看得出来");
        assert!(truncate("short", CALL_RESULT_MAX_CHARS).ends_with("short"));
    }
}
