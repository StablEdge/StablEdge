//! IPC 命令注册表：`tauri::generate_handler!` 的唯一调用点。
//!
//! 命令清单按领域分文件（`app.rs` / `agent.rs` / …），每个文件只定义一个
//! `<领域>_commands!` 宏，宏体是该领域的命令全限定路径列表。下面的 [`handler`]
//! 把这些宏串成一条链：每个领域宏把自己的列表追加到累加器 `[...]`，再调用
//! 链上的下一个宏，最后由 `finish_handler!` 把累加出的完整列表交给**一次**
//! `tauri::generate_handler!`。命令名单只写一份，不存在第二张路由表。展开结果与把全部路径直接写进同一个
//! `generate_handler![...]` 逐 token 相同：只有一个分发闭包、一张 match 表。
//! TypeScript 绑定（`codegen.rs`）也从这条链取名单（[`specta_commands`]），不另抄一份。
//!
//! 新增命令：加到对应领域文件的列表里（文件内按小节注释归位）。新增领域：
//! 新建 `<领域>.rs` 定义 `<领域>_commands!`，在下方 `#[macro_use] mod` 登记，
//! 并把 `<领域>_commands!` 插进 [`handler`] 的链里（`finish_handler!` 之前）。
//! `check:structure` 的 command-policy-* 规则按这条链读取全部注册文件。
//!
//! 分形态注册（StablEdge Me D12）：只属于团队版的命令在领域列表里逐条写
//! `#[cfg(not(feature = "me"))]`，`generate_handler!` 原生认这个属性，me 档里这些命令不注册；
//! 对应的命令模块在 `commands/mod.rs` 用同一个 cfg 挂载。名单仍然只有一份。

use tauri::ipc::Invoke;
use tauri::Wry;

// 领域宏必须先于下方使用点声明（`macro_rules!` 按文本顺序可见）。
#[macro_use]
mod app;
#[macro_use]
mod agent;
#[macro_use]
mod storage;
#[macro_use]
mod team_sync;
#[macro_use]
mod workspace;
#[macro_use]
mod focus;
#[macro_use]
mod issue;
#[macro_use]
mod team;
#[macro_use]
mod skills;
#[macro_use]
mod files;
#[macro_use]
mod task;
#[macro_use]
mod browser;
#[macro_use]
mod git;
#[macro_use]
mod mcp;
#[macro_use]
mod cli;
#[macro_use]
mod plugins;
#[macro_use]
mod channel;
#[macro_use]
mod mobile;
#[macro_use]
mod collab;
#[macro_use]
mod voice;
#[macro_use]
mod screenshot;
#[macro_use]
mod me_core;

/// 链尾：把累加出的完整命令列表交给唯一一次 `generate_handler!`。
macro_rules! finish_handler {
    ([$($acc:tt)*]) => {
        ::tauri::generate_handler![$($acc)*]
    };
}

/// 另一条链尾：同一份累加列表交给 `collect_commands!`，供 `codegen.rs` 导出 TypeScript 绑定。
/// tauri-specta 只在 `codegen` feature 下编进来，正式包不带。
///
/// `collect_commands!` 不认条目上的属性，这里一次性去掉（非递归，不吃 recursion_limit）。
/// 绑定只在团队版生成（下方 `compile_error!` 禁止 codegen + me），此时 `not(feature = "me")` 恒为真，
/// 去掉属性与保留命令等价。
#[cfg(feature = "codegen")]
macro_rules! finish_specta {
    ([$($(#[$attr:meta])* $($seg:ident)::+),* $(,)?]) => {
        ::tauri_specta::collect_commands![$($($seg)::+),*]
    };
}

#[cfg(all(feature = "codegen", feature = "me"))]
compile_error!("TypeScript 绑定只从团队版生成：codegen 与 me 不能同时打开");

/// 只做类型标注：让 `generate_handler!` 生成的闭包按 `Fn(Invoke<Wry>) -> bool` 推断参数类型。
fn bind<F>(handler: F) -> F
where
    F: Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
{
    handler
}

/// 全部 IPC 命令的分发闭包；`lib.rs` 的唯一 `.invoke_handler(...)` 使用它。
pub(crate) fn handler() -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    bind(app_commands!(
        []
        agent_commands!,
        storage_commands!,
        team_sync_commands!,
        storage_tail_commands!,
        workspace_commands!,
        focus_commands!,
        issue_commands!,
        team_commands!,
        skills_commands!,
        files_commands!,
        task_commands!,
        browser_commands!,
        git_commands!,
        mcp_commands!,
        cli_commands!,
        plugins_commands!,
        channel_commands!,
        mobile_commands!,
        collab_commands!,
        voice_commands!,
        screenshot_commands!,
        me_core_commands!,
        finish_handler!
    ))
}

/// 全部命令的 specta 描述（`codegen.rs` 导出绑定用）。领域宏链与 [`handler`] **逐项相同**，
/// 只是链尾换成 `finish_specta!`；新增领域时两处一起加（漏加会让 `REGISTERED_COMMAND_COUNT` 核数失败）。
#[cfg(feature = "codegen")]
pub(crate) fn specta_commands() -> tauri_specta::Commands<Wry> {
    app_commands!(
        []
        agent_commands!,
        storage_commands!,
        team_sync_commands!,
        storage_tail_commands!,
        workspace_commands!,
        focus_commands!,
        issue_commands!,
        team_commands!,
        skills_commands!,
        files_commands!,
        task_commands!,
        browser_commands!,
        git_commands!,
        mcp_commands!,
        cli_commands!,
        plugins_commands!,
        channel_commands!,
        mobile_commands!,
        collab_commands!,
        voice_commands!,
        screenshot_commands!,
        me_core_commands!,
        finish_specta!
    )
}
