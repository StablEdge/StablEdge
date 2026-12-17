use serde_json::json;

use super::*;

#[test]
fn capability_literals_match_the_client() {
    // tui `protocol/host_info.rs` 的常量逐字照抄；两边各有一条单测钉住。
    let mut expected = vec!["focus.terminal"];
    if cfg!(feature = "focus-screen") {
        expected.extend(["focus.screen", "focus.window"]);
    }
    // 对话管理的能力串钉在 `threads_manage` 自己的单测里，这里只核对位置。
    expected.extend(crate::tui_bridge::threads_manage::capabilities());
    expected.extend([
        "plugin.oauth",
        "mcp.oauth",
        "forge.oauth",
        "cli.login",
        "oauth.manual_paste",
    ]);
    // 通知中心个人版没有（`host_caps::notifications`）。
    if !cfg!(feature = "me") {
        expected.push("notifications.center");
    }
    if crate::host::role::is_terminal_host() {
        expected.push("notify.terminal");
    }
    expected.extend([
        // 确认卡宿主执行（t1f）：客户端那边的常量由 TUI 会话补。
        "question.confirm",
        "question.confirm.task_dispatch",
        "question.confirm.task_action",
        "question.confirm.share",
        // 手机设置三项（`protocol_mobile.rs`）；客户端还没用到的能力位照样列，老客户端忽略。
        "mobile.relay",
        "mobile.safety_key",
        "mobile.device_safety",
        "diag.last_exit",
        "diag.log_bundle",
        "settings.safety",
    ]);
    expected.extend(crate::tui_bridge::account_dispatch::capabilities());
    // 管理面的能力串由 `manage` 汇总、钉在 `manage` 自己的单测里，这里只核对接的位置。
    expected.extend(crate::tui_bridge::manage::capabilities());
    if crate::host::role::is_terminal_host() {
        expected.push("host.shutdown");
    }
    // Office 文档与媒体（支2b）：tui `protocol/host_info.rs` 逐字照抄。
    expected.extend(["office.read", "office.restore", "media.manage"]);
    expected.extend(["git.write", "git.merge", "git.worktree"]);
    expected.extend(["subagent.branches", "subagent.report_save"]);
    // 任务人工审核（`protocol_task_review.rs`）：客户端那边的常量由 TUI 会话补。
    expected.extend(["task.review.list", "task.review.decide"]);
    // 任务、问题表与派发白名单（支 7b）：两种宿主都列。
    expected.extend(["issues.manage", "questions.manage", "dispatch.allowlist"]);
    expected.extend([
        "threads.search",
        "threads.archive",
        "workspaces.manage",
        "workspaces.relocate",
        "remote.hosts",
    ]);
    // 办公室与团队（支3）；StablEdge Me 没有。
    if !cfg!(feature = "me") {
        expected.extend(["mode.team", "team.manage"]);
    }
    // 任务中心（`protocol_task.rs`）：两种宿主都列；客户端常量在 tui `protocol/host_info.rs`。
    expected.push("task.run.headless");
    // 终端任务档的草稿方法（`protocol_task_draft.rs`）。
    expected.extend(["task.draft.list", "task.draft.get", "task.draft.save"]);
    // 账号服务（支5a）的能力串钉在 `services_dispatch` 自己的单测里，这里只核对接的位置（经登记点）。
    expected.extend(crate::tui_bridge::account_gate::services_capabilities());
    // 本地模型核心 `/models`（`protocol_me.rs`）：只有 StablEdge Me 列。
    if cfg!(feature = "me") {
        expected.push("me.models");
    }
    // 数据找回两种宿主都列，重置当前账号只有纯终端宿主列（支5b）。
    expected.push("data.recovery");
    if crate::host::role::is_terminal_host() {
        expected.push("account.reset_data");
    }
    // 与图形版共用的界面偏好（`protocol_ui_prefs.rs`）：两种宿主都列；客户端常量在 tui `protocol/ui_prefs.rs`。
    expected.push("settings.ui_prefs");
    // 终端改设置（`protocol_settings_write.rs`）：总开关加已实现的 section。
    expected.extend([
        "settings.write",
        "settings.write.runtime",
        "settings.write.prompt_supplement",
        "settings.write.safety",
        "settings.write.web_research",
        "settings.write.subagent_ws",
        "settings.write.models",
    ]);
    // 记忆、本对话记忆、项目规则、沙箱联网（`protocol_memory.rs`）。
    expected.extend([
        "memory.manage",
        "project_rules.write",
        "sandbox_network.write",
    ]);
    // 存储与更新说明（支9b）：tui `protocol/host_info.rs` 逐字照抄。
    expected.extend([
        "storage.usage",
        "storage.locations",
        "storage.cleanup",
        "changelog",
    ]);
    // 纯终端代码托管（支10b）：tui `protocol/forge.rs` 逐字照抄。
    expected.extend(["forge.accounts", "forge.platform", "forge.onboard"]);
    // 终端里能改的设置（支10b N18 / N22）：tui `protocol/shell_autostart.rs` 逐字照抄。
    expected.push("settings.default_shell");
    if crate::host::role::is_terminal_host() {
        expected.push("settings.autostart");
    }
    // 终端类登录前台代跑与重查（C10）。
    expected.push("cli.login.run_here");
    // 保管箱与 Agent 浏览器设置（C9）。
    expected.extend(["browser.vault", "agent_browser.settings"]);
    // 侧栏分组的能力串钉在 `folders` 自己的单测里，这里只核对位置（排在最后）。
    expected.extend(crate::tui_bridge::folders::capabilities());
    // GUI 壳协议 v1（桥 1.8.0）：只有自制壳看，终端客户端没有对应常量。
    expected.push("app_shell.v1");
    // 命令行接入（Q-316 / Q-318，桥 1.9.0）：tui `protocol/host_info.rs` 逐字照抄。
    expected.extend(["turn.outcome", "turn.unattended"]);
    // 关键词命中提醒（Q-314，桥 1.9.0）：客户端常量由 TUI 会话补；个人版没有内容审计。
    if !cfg!(feature = "me") {
        expected.push("notifications.content_audit");
    }
    assert_eq!(host_capabilities(), expected);
    let host = hello_host();
    assert_eq!(host["capabilities"], json!(expected));
    assert!(host["environment"]["ssh"].is_boolean());
    assert!(host["environment"]["gui_session"].is_boolean());
    assert!(host["ui_prefs"]["expand_process_folds"].is_boolean());
}
