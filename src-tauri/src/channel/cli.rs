//! 聊天框里的 `!` 命令：宿主直接执行，不起 agent 轮次。
//!
//! # 为什么不交给模型
//!
//! "另起一条对话"、"换个模型"这类事，答案完全由宿主的库决定，模型在中间只是个转述
//! 者：它得先推理出该调哪个工具、等工具回来、再把回执翻译成一句话。一次完整的推理换
//! 一行确定的结果，慢且贵，而且每轮工具面里都要常驻这些工具——工具表进 system prompt，
//! 于是远端与桌面端连提示词前缀都不一样，缓存各算一套。
//!
//! 命令走这条路后，`!new` 是一次 SQL 写入加一条回执，不产生任何 token。
//!
//! # 只认整条消息恰好是一条命令
//!
//! 判据是形状而非语义：`!`（或全角 `！`）后是一个认识的命令名，参数也恰好是这条命令要的
//! 形状（`!new` 不带参数、`!use` 只带一个序号……），整条消息才算命令。名字不认识、多带了话、
//! 少了参数，都原样交给 agent——渠道对面是人在打字，`!h 这个报错怎么看` 或 `!important
//! 明天开会` 被吞掉换来一句命令回执，比漏认一条命令严重得多。
//!
//! 短语（`!h`、`!n`、`!m`、`!p`）与完整写法各自独立成立，不能混写：`!p use 2` 不是任何一条命令。
//!
//! 形状对上之后的错误（序号越界、没有权限、JSON 写坏了）才回提示：这时用户显然在用命令。
use super::config::ChannelConfig;
use super::peer_route::PeerRoute;
use super::{cli_call, cli_plugin, outbound_text};
use crate::commands::agent::models::enabled_model_keys;
use crate::commands::storage::channel_threads::ChannelThreads;
use crate::state::AppState;

/// 命令前缀。中文输入法下打出来的是全角叹号，两个都认。
const PREFIXES: [char; 2] = ['!', '！'];

/// 回执里最多列几个模型。清单带序号供 `!model <序号>` 引用，所以和 `!history` 同理：一屏能
/// 看完才有得选。列不下的仍可以直接给 key。
const MODEL_LIST_LIMIT: usize = 20;

/// `!history` 最多列几条。IM 里一屏能看完才有得选，再多就该在桌面端翻了。
const HISTORY_LIMIT: usize = 10;

/// 一条入站文本的处置。
enum Outcome {
    /// 不是命令：照原样跑一轮 agent。
    Passthrough,
    /// 宿主已经处理完，把这段文本发回去，不跑 agent。
    Handled(String),
}

/// 执行一条命令需要的宿主上下文。
pub(super) struct Context<'a> {
    /// 这条渠道会话当前所在的对话。
    pub thread_id: &'a str,
    /// 这个会话名下所有对话共享的 id 前缀（见 `runner::thread_prefix`）。
    pub prefix: &'a str,
    pub threads: ChannelThreads<'a>,
    pub state: &'a AppState,
    /// 插件命令要按对话反查账号的权限档（见 [`cli_plugin`]）。
    pub config: &'a ChannelConfig,
    /// 这条消息所属连接设的模型；对话没 `!model` 过时用它。
    pub account_model: Option<&'a str>,
}

/// 这条消息是命令吗？是就执行完并回一条消息，返回 `true` 表示不必再跑 agent。
///
/// 回执自己带幂等键前缀 `cmd:`：同一条入站消息的命令回执与 agent 回复是两条投递，共用一个
/// 键会让后者被账本当成重复丢掉。
pub(super) async fn handle(
    text: &str,
    ctx: &Context<'_>,
    route: &PeerRoute,
    event_id: &str,
) -> bool {
    let Outcome::Handled(reply) = dispatch(text, ctx).await else {
        return false;
    };
    outbound_text::deliver(
        &ctx.state.channel,
        ctx.config,
        route,
        &format!("cmd:{event_id}"),
        &reply,
        outbound_text::Speaker::System,
    )
    .await;
    true
}

/// 认得出来就执行，认不出来就交回给 agent。
async fn dispatch(text: &str, ctx: &Context<'_>) -> Outcome {
    let Some(command) = parse(text) else {
        return Outcome::Passthrough;
    };
    let reply = match command {
        Command::Help => help_text(),
        Command::New => new_conversation(ctx).await,
        Command::Model(args) => model(ctx, args).await,
        Command::History => history(ctx).await,
        Command::Use(args) => use_thread(ctx, args).await,
        Command::Plugins => cli_plugin::catalog(ctx).await,
        Command::Plugin(args) => cli_plugin::plugin(ctx, args).await,
        Command::QuickPlugin(target) => cli_plugin::quick(ctx, target).await,
        Command::Call(args) => cli_call::call(ctx.state, ctx.config, ctx.thread_id, args).await,
    };
    Outcome::Handled(reply)
}

/// 一条形状对上了的命令，携带的参数已经 trim 过。
#[derive(Debug, PartialEq, Eq)]
enum Command<'a> {
    Help,
    New,
    History,
    Use(&'a str),
    /// 空参数是查看，一个参数是切换。
    Model(&'a str),
    Plugins,
    /// `on|use|drop <插件>`。
    Plugin(&'a str),
    /// `!p <插件>`：启用（若还没启用）并接入这条对话。
    QuickPlugin(&'a str),
    Call(&'a str),
}

/// 整条消息恰好是一条命令时返回它，否则 `None`（交给 agent）。
///
/// 命令名统一小写：IM 输入法常把行首字母自动大写，`!New` 打不出来会显得像坏了。
fn parse(text: &str) -> Option<Command<'_>> {
    let text = text.trim();
    let rest = PREFIXES
        .iter()
        .find_map(|prefix| text.strip_prefix(*prefix))?;
    let (name, args) = match rest.find(char::is_whitespace) {
        Some(index) => (&rest[..index], rest[index..].trim()),
        None => (rest, ""),
    };
    let command = match name.to_ascii_lowercase().as_str() {
        "help" | "h" if args.is_empty() => Command::Help,
        "new" | "n" if args.is_empty() => Command::New,
        "history" if args.is_empty() => Command::History,
        "use" if is_number(args) => Command::Use(args),
        "model" | "m" if args.is_empty() || is_one_word(args) => Command::Model(args),
        "plugins" if args.is_empty() => Command::Plugins,
        "p" if args.is_empty() => Command::Plugins,
        "p" if is_one_word(args) => Command::QuickPlugin(args),
        "plugin" if is_plugin_action(args) => Command::Plugin(args),
        "call" if cli_call::parse_call(args).is_some() => Command::Call(args),
        _ => return None,
    };
    Some(command)
}

/// 一个模型 key、插件 id 或序号。这些都是 ASCII，所以 `!m 哪个快` 是在说话而不是在点名。
fn is_one_word(args: &str) -> bool {
    !args.is_empty() && args.chars().all(|char| char.is_ascii_graphic())
}

fn is_number(args: &str) -> bool {
    !args.is_empty() && args.chars().all(|char| char.is_ascii_digit())
}

/// `on|use|drop` 后面恰好跟一个插件。
fn is_plugin_action(args: &str) -> bool {
    args.split_once(char::is_whitespace)
        .is_some_and(|(action, target)| {
            matches!(action, "on" | "use" | "drop") && is_one_word(target.trim())
        })
}

fn help_text() -> String {
    [
        "可用命令（`!` 也可以打成全角 `！`）：",
        "`!new`（`!n`）另起一条新对话（不带此前上下文）",
        "`!history` 最近的对话；`!use <序号>` 切回其中一条",
        "`!model`（`!m`）可用模型；`!model <序号>`（`!m <序号>`）换成它",
        "`!plugins`（`!p`）本机插件",
        "`!p <序号>` 启用这个插件并让这条对话的 agent 用上它",
        "`!plugin on <序号>` 只启用；`!plugin use <序号>` 只接入；`!plugin drop <序号>` 取消接入",
        "`!call <插件序号> <worker> <方法> [JSON]` 调一次插件能力",
        "（插件序号来自 `!plugins`，也可以直接写插件 id）",
        "`!help`（`!h`）这份清单",
        "",
        "命令要单独成一条消息；带了别的话或写法对不上的，都会当普通消息交给 agent。",
    ]
    .join("\n")
}

/// 只建行、不搬上下文：本轮之后的下一条消息才落到新对话上。
async fn new_conversation(ctx: &Context<'_>) -> String {
    match ctx.threads.start_new_thread(ctx.thread_id).await {
        Ok(_) => "已新建对话，从你的下一条消息开始（不带此前上下文）。".to_owned(),
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not start a new thread");
            "没能新建对话，当前对话保持不变。".to_owned()
        }
    }
}

/// 这个会话最近的几条对话，带序号供 `!use` 引用。
async fn history(ctx: &Context<'_>) -> String {
    let threads = match ctx.threads.session_threads(ctx.prefix).await {
        Ok(threads) => threads,
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not list conversations");
            return "没能取到对话列表。".to_owned();
        }
    };
    if threads.is_empty() {
        return "这里还没有任何对话。".to_owned();
    }
    let mut lines = vec![format!("最近的对话（发 `!use <序号>` 切过去）：")];
    for (index, item) in threads.iter().take(HISTORY_LIMIT).enumerate() {
        let title = if item.title.trim().is_empty() {
            "（新对话）"
        } else {
            item.title.trim()
        };
        // 第一条就是当前活跃的那条（`session_threads` 已按活跃降序）。标出来是因为
        // `!use` 的序号只有对着这份清单才有意义。
        let marker = if index == 0 { "  ← 当前" } else { "" };
        lines.push(format!(
            "{}. {title} · {}{marker}",
            index + 1,
            local_time(item.activated_at)
        ));
    }
    if threads.len() > HISTORY_LIMIT {
        lines.push(format!(
            "（还有 {} 条更早的）",
            threads.len() - HISTORY_LIMIT
        ));
    }
    lines.join("\n")
}

/// `!use` 的参数 → 1 起的序号。
///
/// 只认纯数字：序号是对着 `!history` 那份清单数的，`!use 上一条` 这类自然语言在这里没有
/// 确定答案，回一句用法比猜一条对话切过去安全。
fn wanted_index(args: &str) -> Option<usize> {
    args.trim()
        .parse::<usize>()
        .ok()
        .filter(|index| *index >= 1)
}

/// 切回 `!history` 里的第 n 条。
async fn use_thread(ctx: &Context<'_>, args: &str) -> String {
    let Some(wanted) = wanted_index(args) else {
        return "用法：`!use <序号>`，序号来自 `!history`。".to_owned();
    };
    let threads = match ctx.threads.session_threads(ctx.prefix).await {
        Ok(threads) => threads,
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not list conversations");
            return "没能取到对话列表。".to_owned();
        }
    };
    let Some(target) = threads.get(wanted - 1) else {
        return format!("只有 {} 条对话，没有第 {wanted} 条。", threads.len());
    };
    if let Err(error) = ctx.threads.activate_thread(&target.id).await {
        tracing::warn!(code = %error.code, "channel cli could not activate a conversation");
        return "没能切换对话，仍在原来那条里。".to_owned();
    }
    let title = if target.title.trim().is_empty() {
        "（新对话）"
    } else {
        target.title.trim()
    };
    format!("已切到「{title}」，接下来的消息都在这条对话里。")
}

/// 毫秒时间戳 → 给人看的本地时间。对面是人，不该看 UTC 或原始时间戳。
fn local_time(timestamp_ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(timestamp_ms)
        .map(|time| {
            time.with_timezone(&chrono::Local)
                .format("%m-%d %H:%M")
                .to_string()
        })
        .unwrap_or_default()
}

/// 这一轮用的模型：对话自己 `!model` 过的优先（从下一轮起生效），没有就用连接上设的。
pub(super) async fn turn_model(ctx: &Context<'_>) -> Option<String> {
    let chosen = ctx.threads.thread_model_key(ctx.thread_id).await;
    chosen
        .unwrap_or(None)
        .or_else(|| ctx.account_model.map(str::to_owned))
}

/// 不带参数是查看，带参数是切换。
async fn model(ctx: &Context<'_>, args: &str) -> String {
    let requested = args.trim();
    let available = enabled_model_keys(ctx.state).await;
    let current = ctx
        .threads
        .thread_model_key(ctx.thread_id)
        .await
        .unwrap_or(None);
    if requested.is_empty() {
        let head = match (&current, ctx.account_model) {
            (Some(key), _) => format!("这条对话用的是 `{key}`。"),
            (None, Some(key)) => format!("这条对话没单独指定模型，用的是这个连接设的 `{key}`。"),
            (None, None) => {
                "这条对话还没指定模型；发送普通消息前必须先用 `!model` 选择（也可以在桌面端远程控制页给这个连接设置模型）。".to_owned()
            }
        };
        return format!("{head}\n{}", listing(&available, current.as_deref()));
    }
    let chosen = match choose(requested, &available) {
        Choice::Key(key) => key,
        Choice::NoSuchPosition => {
            return format!(
                "清单上只有 {} 个模型，没有第 {requested} 个。\n{}",
                available.len(),
                listing(&available, current.as_deref())
            )
        }
        Choice::NoSuchKey => {
            return format!(
                "没有 `{requested}` 这个模型。\n{}",
                listing(&available, current.as_deref())
            )
        }
        Choice::CatalogUnavailable => {
            return "模型授权目录当前不可用，暂不能切换模型，请稍后重试。".to_owned()
        }
        Choice::ModelRequired => {
            return "`auto` 不是可用模型；请用 `!model <序号>` 或提供真实模型 key。".to_owned()
        }
    };
    match ctx
        .threads
        .set_thread_model_key(ctx.thread_id, chosen)
        .await
    {
        Ok(()) => format!("这条对话记住了 `{chosen}`，从你的下一条消息起生效。"),
        Err(error) => {
            tracing::warn!(code = %error.code, "channel cli could not set the thread model");
            "没能记住这个模型，当前对话仍用原来的。".to_owned()
        }
    }
}

/// `!model <参数>` 的解析结果。
enum Choice<'a> {
    /// 落到了一个明确的 model key。
    Key(&'a str),
    /// 给的是序号，但清单上没有这一位。
    NoSuchPosition,
    /// 给的是 key，但清单上没有它。
    NoSuchKey,
    /// 授权目录不可用，无法确认任何序号或 key 当前是否获准。
    CatalogUnavailable,
    /// `auto` 不是模型 key，不能作为显式选择保存。
    ModelRequired,
}

/// 纯数字按序号解，其余按 key 解。
///
/// 序号对着 `!model` 那份清单数，因此它的正确性依赖清单顺序稳定——真源
/// `/api/v1/settings/model-keys` 返回的是排过序的，同一份清单两次问到的顺序一致。
///
/// key 也必须出现在当前授权目录中；目录不可用时 fail-closed，不允许猜测或离线写入。
fn choose<'a>(requested: &'a str, available: &'a [String]) -> Choice<'a> {
    if requested.eq_ignore_ascii_case("auto") {
        return Choice::ModelRequired;
    }
    if available.is_empty() {
        return Choice::CatalogUnavailable;
    }
    if requested.chars().all(|char| char.is_ascii_digit()) {
        return requested
            .parse::<usize>()
            .ok()
            .filter(|position| *position >= 1)
            .and_then(|position| available.get(position - 1))
            .map_or(Choice::NoSuchPosition, |key| Choice::Key(key));
    }
    if available.iter().any(|key| key == requested) {
        return Choice::Key(requested);
    }
    Choice::NoSuchKey
}

fn listing(available: &[String], current: Option<&str>) -> String {
    if available.is_empty() {
        return "模型授权目录当前不可用，暂不能切换模型，请稍后重试。".to_owned();
    }
    let mut lines = vec!["可用模型（发 `!model <序号>` 换成它）：".to_owned()];
    for (index, key) in available.iter().take(MODEL_LIST_LIMIT).enumerate() {
        let marker = if current == Some(key.as_str()) {
            "  ← 当前"
        } else {
            ""
        };
        lines.push(format!("{}. `{key}`{marker}", index + 1));
    }
    if available.len() > MODEL_LIST_LIMIT {
        lines.push(format!(
            "（还有 {} 个没列出，那些要直接给 key）",
            available.len() - MODEL_LIST_LIMIT
        ));
    }
    lines.join("\n")
}

#[cfg(test)]
#[path = "cli/tests.rs"]
mod tests;
