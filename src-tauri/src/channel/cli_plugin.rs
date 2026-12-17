//! 聊天框里的插件命令：`!plugins` / `!p <序号>` / `!plugin on|use|drop <序号>` / `!call ...`，
//! 以及远程轮次接入哪些插件。
//!
//! # 远程轮次怎样用上插件
//!
//! 桌面端的插件工作区以「宿主签发的 iframe 绑定」为身份，聊天对面的人没有界面，拿不到这种
//! 绑定。无界面插件走 Activation 绑定：常驻插件每轮签发，其余插件要在这条对话里
//! `!plugin use` 点名（对应桌面端在「对话插件」里点亮）。签发规则与桌面共用
//! [`crate::commands::agent::activation`]。
//!
//! `!call` 是不经模型的直通，见 [`super::cli_call`]。
//!
//! # 启用、接入与调用都卡在 full 档
//!
//! 启用一个插件等于让它的进程、Worker 和 Skill 在这台机器上跑起来；接入或调用 Worker 等于让
//! 插件按它的授权策略在这台机器上执行代码。影响面都超出单条对话，和「在项目里写个文件」不是
//! 一个量级，所以只对 full 档开放——那一档的语义本来就是「等同于本人坐在机器前」。低档位的
//! 远程轮次一个插件都不签发。
//!
//! 判定必须在宿主按对话反查账号档位（[`permission_for_thread`]），而不是看这条消息说了什么：
//! 一条 IM 消息不该能给自己提权。
use super::cli::Context;
use super::config::{ChannelConfig, RemotePermission};
use super::remote_authority::permission_for_thread;
use crate::commands::agent::activation::{
    activation_bindings, is_activatable, with_resident, Selection,
};
use crate::commands::agent::request::PluginBindingRequest;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::plugin::enable_flow::{enable, EnableDeps};
use crate::plugin::registry::PluginRecord;
use crate::state::AppState;

/// 清单里最多列几个插件；装得多的机器列全了是一屏刷不完的墙。
const PLUGIN_LIST_LIMIT: usize = 20;

/// 注册表里表示「已经跑起来了」的状态。其余（installed / disabled / error…）都要先 enable。
pub(super) const STATUS_ENABLED: &str = "enabled";

/// 权限不够时的统一口径：这件事只有用户自己能改，所以要指到桌面端去。
pub(super) const NEEDS_FULL: &str =
    "这个渠道账号的权限档不允许这么做（只有「完全控制」档可以）。请在桌面端的远端控制设置里\
调整权限档，或者直接在桌面端操作。";

/// 装了哪些插件、开着没有、这条对话接入了没有、各自有哪些 Worker。
///
/// 只读，所以不看权限档：远端会话本来就读得到工作区，插件清单不比那更敏感。
pub(super) async fn catalog(ctx: &Context<'_>) -> String {
    let state = ctx.state;
    let resident = state.user_config.read().await.resident_plugin_ids.clone();
    let used = ctx
        .threads
        .thread_plugins(ctx.thread_id)
        .await
        .unwrap_or_default();
    let records = match state.plugin_manager.registry().list() {
        Ok(records) => records,
        Err(error) => {
            tracing::warn!(error = %error, "channel cli could not read the plugin registry");
            return "没能读到插件清单。".to_owned();
        }
    };
    let installed = listed(records);
    if installed.is_empty() {
        return "这台机器上还没有安装任何插件。".to_owned();
    }
    let mut lines = vec!["本机插件（命令里可以用序号代替 id）：".to_owned()];
    for (index, record) in installed.iter().take(PLUGIN_LIST_LIMIT).enumerate() {
        let state_text = if record.status != STATUS_ENABLED {
            "未启用"
        } else if resident.contains(&record.plugin_id) {
            "已启用，常驻"
        } else if used.contains(&record.plugin_id) {
            "已启用，本对话已接入"
        } else {
            "已启用"
        };
        let workers: Vec<&str> = record
            .manifest
            .workers
            .iter()
            .map(|worker| worker.id.as_str())
            .collect();
        let mut line = format!("{}. `{}`（{state_text}）", index + 1, record.plugin_id);
        if !workers.is_empty() {
            line.push_str(&format!(
                "，workers：{}",
                workers
                    .iter()
                    .map(|id| format!("`{id}`"))
                    .collect::<Vec<_>>()
                    .join("、")
            ));
        }
        lines.push(line);
    }
    if installed.len() > PLUGIN_LIST_LIMIT {
        lines.push(format!(
            "（还有 {} 个未列出）",
            installed.len() - PLUGIN_LIST_LIMIT
        ));
    }
    lines.push("发 `!p <序号>` 启用它并让这条对话的 agent 用上它。".to_owned());
    lines.join("\n")
}

/// `!plugins` 列出的插件，顺序就是序号的顺序。`uninstalled` 是卸载墓碑，不是还装着的插件。
pub(super) fn listed(records: Vec<PluginRecord>) -> Vec<PluginRecord> {
    records
        .into_iter()
        .filter(|record| record.status != "uninstalled")
        .collect()
}

/// 命令里的插件参数：纯数字按 `!plugins` 的序号解，其余原样当 id。
///
/// 序号对着完整清单数（注册表按 id 排序，两次问到的顺序一致），所以列不下的那些也选得到。
pub(super) fn pick_plugin<'a>(arg: &'a str, listed_ids: &'a [String]) -> Result<&'a str, String> {
    if !arg.chars().all(|char| char.is_ascii_digit()) {
        return Ok(arg);
    }
    arg.parse::<usize>()
        .ok()
        .filter(|position| *position >= 1)
        .and_then(|position| listed_ids.get(position - 1))
        .map(String::as_str)
        .ok_or_else(|| {
            format!(
                "清单上只有 {} 个插件，没有第 {arg} 个。发 `!plugins` 看清单。",
                listed_ids.len()
            )
        })
}

/// 把序号或 id 落到一个插件 id 上；失败时返回给对面的那句话。
fn resolve_plugin(state: &AppState, arg: &str) -> Result<String, String> {
    if !arg.chars().all(|char| char.is_ascii_digit()) {
        return Ok(arg.to_owned());
    }
    let records = state.plugin_manager.registry().list().map_err(|error| {
        tracing::warn!(error = %error, "channel cli could not read the plugin registry");
        "没能读到插件清单。".to_owned()
    })?;
    let ids: Vec<String> = listed(records)
        .into_iter()
        .map(|record| record.plugin_id)
        .collect();
    pick_plugin(arg, &ids).map(str::to_owned)
}

const PLUGIN_USAGE: &str =
    "用法：`!plugin on <序号>` 启用插件；`!plugin use <序号>` 让这条对话接入它；\
`!plugin drop <序号>` 取消接入。序号来自 `!plugins`，也可以直接写插件 id。";

/// `!plugin on|use|drop <序号或 id>`。
pub(super) async fn plugin(ctx: &Context<'_>, args: &str) -> String {
    let (action, target) = match args.split_once(char::is_whitespace) {
        Some((action, rest)) if !rest.trim().is_empty() => (action, rest.trim()),
        _ => return PLUGIN_USAGE.to_owned(),
    };
    if !matches!(action, "on" | "use" | "drop") {
        return PLUGIN_USAGE.to_owned();
    }
    if !has_full_permission(ctx.state, ctx.config, ctx.thread_id).await {
        return NEEDS_FULL.to_owned();
    }
    let plugin_id = match resolve_plugin(ctx.state, target) {
        Ok(plugin_id) => plugin_id,
        Err(reply) => return reply,
    };
    match action {
        "on" => enable_plugin(ctx.state, ctx.thread_id, &plugin_id).await,
        "use" => use_plugin(ctx, &plugin_id).await,
        _ => drop_plugin(ctx, &plugin_id).await,
    }
}

/// `!p <序号或 id>`：一步做完 `on` 与 `use`。已经启用的跳过启用，启用失败就不再接入。
pub(super) async fn quick(ctx: &Context<'_>, target: &str) -> String {
    if !has_full_permission(ctx.state, ctx.config, ctx.thread_id).await {
        return NEEDS_FULL.to_owned();
    }
    let plugin_id = match resolve_plugin(ctx.state, target) {
        Ok(plugin_id) => plugin_id,
        Err(reply) => return reply,
    };
    let enabled = match ctx.state.plugin_manager.registry().get(&plugin_id) {
        Ok(Some(record)) => record.status == STATUS_ENABLED,
        Ok(None) => return format!("没装 `{plugin_id}` 这个插件。发 `!plugins` 看清单。"),
        Err(error) => {
            tracing::warn!(error = %error, "channel cli could not read the plugin registry");
            return "没能读到插件清单。".to_owned();
        }
    };
    if enabled {
        return use_plugin(ctx, &plugin_id).await;
    }
    if let Err(reply) = try_enable(ctx.state, ctx.thread_id, &plugin_id).await {
        return reply;
    }
    format!(
        "已启用 `{plugin_id}`。\n{}",
        use_plugin(ctx, &plugin_id).await
    )
}

async fn enable_plugin(state: &AppState, thread_id: &str, plugin_id: &str) -> String {
    match try_enable(state, thread_id, plugin_id).await {
        Ok(()) => format!(
            "已启用 `{plugin_id}`。要让这条对话的 agent 用上它，再发 `!plugin use {plugin_id}`\
（在桌面端设为常驻的插件不用再发）。"
        ),
        Err(reply) => reply,
    }
}

async fn try_enable(state: &AppState, thread_id: &str, plugin_id: &str) -> Result<(), String> {
    let sidecar_generation = *state.sidecar_generation.read().await;
    if let Err(error) = enable(
        EnableDeps {
            plugin_manager: &state.plugin_manager,
            worker_broker: &state.worker_broker,
            user_root: &state.user_root(),
            sidecar_generation,
        },
        plugin_id,
    )
    .await
    {
        tracing::warn!(plugin_id, code = %error.code, "channel cli could not enable a plugin");
        return Err(match error.code.as_str() {
            "PLUGIN_NOT_FOUND" => format!("没装 `{plugin_id}` 这个插件。发 `!plugins` 看清单。"),
            "PLUGIN_DEPENDENCY_BLOCKED" => {
                format!("`{plugin_id}` 的依赖没就绪，需要在桌面端处理。")
            }
            _ => format!("没能启用 `{plugin_id}`（进程或 Worker 启动失败），插件保持原状。"),
        });
    }
    // 启用有副作用，留痕：这条记录的价值在于事后能回答"谁让它开起来的"。
    tracing::info!(plugin_id, thread_id, "channel cli enabled a plugin");
    Ok(())
}

async fn use_plugin(ctx: &Context<'_>, plugin_id: &str) -> String {
    let record = match ctx.state.plugin_manager.registry().get(plugin_id) {
        Ok(record) => record,
        Err(error) => {
            tracing::warn!(error = %error, "channel cli could not read the plugin registry");
            return "没能读到插件清单。".to_owned();
        }
    };
    let Some(record) = record else {
        return format!("没装 `{plugin_id}` 这个插件。发 `!plugins` 看清单。");
    };
    if record.status != STATUS_ENABLED {
        return format!("`{plugin_id}` 还没启用。先发 `!plugin on {plugin_id}`。");
    }
    if !is_activatable(ctx.state, &record) {
        return format!(
            "`{plugin_id}` 没有可供 agent 使用的 Worker 与 Skill（或它的 Skill 在桌面端被关掉了），\
接入了也用不上。"
        );
    }
    let mut used = match ctx.threads.thread_plugins(ctx.thread_id).await {
        Ok(used) => used,
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not read thread plugins");
            return "没能读到这条对话的插件设置。".to_owned();
        }
    };
    if used.iter().any(|id| id == plugin_id) {
        return format!("这条对话已经接入了 `{plugin_id}`。");
    }
    used.push(plugin_id.to_owned());
    match ctx.threads.set_thread_plugins(ctx.thread_id, &used).await {
        Ok(()) => {
            tracing::info!(
                plugin_id,
                thread_id = ctx.thread_id,
                "channel cli activated a plugin"
            );
            format!("这条对话接入了 `{plugin_id}`，从你的下一条消息起 agent 可以调用它。")
        }
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not save thread plugins");
            "没能记住这个设置，这条对话的插件保持不变。".to_owned()
        }
    }
}

async fn drop_plugin(ctx: &Context<'_>, plugin_id: &str) -> String {
    let used = match ctx.threads.thread_plugins(ctx.thread_id).await {
        Ok(used) => used,
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not read thread plugins");
            return "没能读到这条对话的插件设置。".to_owned();
        }
    };
    let resident = ctx
        .state
        .user_config
        .read()
        .await
        .resident_plugin_ids
        .iter()
        .any(|id| id == plugin_id);
    if !used.iter().any(|id| id == plugin_id) {
        return if resident {
            format!(
                "`{plugin_id}` 在桌面端设成了常驻，每条对话都会接入；要取消请在桌面端改回按需。"
            )
        } else {
            format!("这条对话本来就没接入 `{plugin_id}`。")
        };
    }
    let remaining: Vec<String> = used.into_iter().filter(|id| id != plugin_id).collect();
    if let Err(error) = ctx
        .threads
        .set_thread_plugins(ctx.thread_id, &remaining)
        .await
    {
        tracing::warn!(code = %error.code, "channel cli could not save thread plugins");
        return "没能记住这个设置，这条对话的插件保持不变。".to_owned();
    }
    if resident {
        format!("已取消这条对话对 `{plugin_id}` 的接入，但它在桌面端是常驻，仍会每轮接入。")
    } else {
        format!("这条对话不再接入 `{plugin_id}`。")
    }
}

/// 这一轮远程对话签发哪些插件：只在 full 档，签发常驻插件与这条对话 `!plugin use` 过的。
pub(super) async fn turn_bindings(
    state: &AppState,
    threads: &ChannelThreads<'_>,
    thread_id: &str,
    permission: RemotePermission,
) -> Vec<PluginBindingRequest> {
    if permission != RemotePermission::Full {
        return Vec::new();
    }
    let resident = state.user_config.read().await.resident_plugin_ids.clone();
    let used = threads
        .thread_plugins(thread_id)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(code = %error.code, "channel turn could not read thread plugins");
            Vec::new()
        });
    let named = with_resident(&resident, &used);
    if named.is_empty() {
        return Vec::new();
    }
    activation_bindings(state, Selection::Only(&named), &Default::default()).unwrap_or_else(
        |error| {
            tracing::warn!(error = %error, "channel turn could not issue plugin bindings");
            Vec::new()
        },
    )
}

pub(super) async fn has_full_permission(
    state: &AppState,
    config: &ChannelConfig,
    thread_id: &str,
) -> bool {
    permission_for_thread(&state.channel, config, thread_id).await == Some(RemotePermission::Full)
}

#[cfg(test)]
#[path = "cli_plugin/tests.rs"]
mod tests;
