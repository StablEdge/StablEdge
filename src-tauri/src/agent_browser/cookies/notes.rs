//! 登录态同步写进工具结果的提示：稳定 code + 中文句子。
//!
//! 这些提示只给模型看（`browser_open` 结果里的「注意：…」），宿主没有 i18n；前端将来
//! 要展示时按 code 映射文案。句子里只允许出现条数、域名和来源身份的显示名（默认身份写
//! 「默认」），**不得**出现 Cookie 值、路径或用户 profile 目录。
//!
//! 导入 0 条时也要给一行原因（[`not_imported`]）：登录模式为关、该站设为不共享、读到 0 条（附来源）、
//! 读取失败（[`NOTE_SOURCE_FAILED`]），末尾都带 [`LOCAL_STORAGE_TAIL`]。

/// 内置浏览器的旧版 Profile 迁移还没做决定，不读取任何 Cookie。
#[cfg(any(feature = "gui", test))]
pub const CODE_PROFILE_MIGRATION_PENDING: &str = "LOGIN_SOURCE_PROFILE_MIGRATION_PENDING";
#[cfg(any(feature = "gui", test))]
pub const NOTE_PROFILE_MIGRATION_PENDING: &str =
    "内置浏览器还没选择如何处理旧版浏览数据（保留 / 复制 / 清空），本次未带登录态；在内置浏览器里完成选择后重新打开页面即可";

/// 账号作用域切换中，拿不到内置浏览器的身份。
#[cfg(any(feature = "gui", test))]
pub const CODE_SCOPE_SWITCHING: &str = "LOGIN_SOURCE_SCOPE_SWITCHING";
#[cfg(any(feature = "gui", test))]
pub const NOTE_SCOPE_SWITCHING: &str = "账号切换中，本次未带内置浏览器的登录态";

/// 纯终端宿主没有内置浏览器：agent 的后台 Edge 用自己那一份登录态（`docs/error-codes.md` §72.2）。
#[cfg(not(feature = "gui"))]
pub const CODE_WEBVIEW_UNAVAILABLE: &str = "LOGIN_SOURCE_WEBVIEW_UNAVAILABLE";
#[cfg(not(feature = "gui"))]
pub const NOTE_WEBVIEW_UNAVAILABLE: &str =
    "纯终端宿主没有内置浏览器，本次未带入内置浏览器的登录态；后台 Edge 用单独一份登录态，需要时请在页面里重新登录";

/// 读取内置浏览器 Cookie 失败（WebView 未就绪、超时等）。
pub const CODE_SOURCE_FAILED: &str = "LOGIN_SOURCE_READ_FAILED";
pub const NOTE_SOURCE_FAILED: &str =
    "读取内置浏览器的登录态失败，本次未导入 Cookie、以未登录身份访问。使用 localStorage 保存登录状态的站点不会同步";

/// 这个系统上只能从还开着的内嵌网页标签读写登录态（Linux：WebKitGTK 读不了身份 Profile 目录），
/// 而现在一个都没有。不是错误，是 `browser` open / navigate 结果里「注意」的一句。
pub const CODE_TAB_REQUIRED: &str = "LOGIN_SOURCE_TAB_REQUIRED";
pub const NOTE_TAB_REQUIRED: &str =
    "应用里现在没有开着的网页标签，本次没有带上登录态（这个系统上只有网页标签开着时才能带）。页面不需要登录就不用管；需要登录时，请用户先在应用的网页标签里登录这个网站并留着那个标签，再重新打开页面";

/// 后端回落为内嵌 WebView2（没有系统 Edge）：回落标签只用默认身份的 Profile，用户最近用的
/// 是自建身份时它的登录态带不过去。
pub const CODE_IDENTITY_NOT_SHARED: &str = "LOGIN_SOURCE_IDENTITY_NOT_SHARED";
pub const NOTE_IDENTITY_NOT_SHARED: &str =
    "未找到系统 Edge，agent 浏览器改用内置浏览器的默认身份，只能带上默认身份的登录态；你最近使用的内置浏览器身份不是默认身份，本次没有带上它的登录态。需要时请在默认身份下登录，或安装 Microsoft Edge";

/// 用户为该站点选了系统 Edge 的登录态，但这次读不到（Edge 在运行、未安装或读取出错）。
pub const CODE_SYSTEM_EDGE_FAILED: &str = "LOGIN_SOURCE_SYSTEM_EDGE_FAILED";
pub const NOTE_SYSTEM_EDGE_FAILED: &str =
    "读取系统 Edge 的登录态失败（Edge 可能正在运行或未安装），本次以未登录身份访问；完全关闭 Edge 后重新打开页面即可";

/// 外部任务会话（Q315 推导出任何封顶，含已放开与查不清）不共享登录态：独立空白 profile，
/// 不读也不回写内置浏览器的 Cookie。只给模型看（`browser_open` 的「注意：」）。
pub const CODE_SKIPPED_EXTERNAL_TASK: &str = "LOGIN_SKIPPED_EXTERNAL_TASK";
pub const NOTE_SKIPPED_EXTERNAL_TASK: &str =
    "外部任务会话不共享你的登录态：本次用独立的空白浏览器身份打开，不带入也不回写内置浏览器的 Cookie";

/// 外部任务会话 + 没有系统 Edge（回落内嵌 WebView2，与用户共用默认身份）：拒绝打开。
/// 是工具错误，工具卡按 code 换成界面文案（前端 `tool.output.browserExternalNoIsolated`）。
pub const CODE_EXTERNAL_NO_ISOLATED_BROWSER: &str = "LOGIN_EXTERNAL_NO_ISOLATED_BROWSER";
pub const NOTE_EXTERNAL_NO_ISOLATED_BROWSER: &str =
    "外部任务会话不能使用你的登录态；这台电脑没有系统 Edge，无法给它开独立浏览器，所以本次不打开浏览器。安装 Microsoft Edge 后外部任务可用独立浏览器（不带登录）。请不要重试";

/// 会话来源变了（成为外部任务会话或不再是），原有 agent 浏览器用的是另一份 profile，
/// 已关闭；需要重新 `browser_open`。工具错误，前端 `tool.output.browserExternalSessionReset`。
pub const CODE_EXTERNAL_SESSION_RESET: &str = "LOGIN_EXTERNAL_SESSION_RESET";
pub const NOTE_EXTERNAL_SESSION_RESET: &str =
    "这个会话的任务来源有变化，原来的后台浏览器已关闭（外部任务会话不共享你的登录态）；请重新调用 browser_open 打开页面";

/// 注入摘要（条数 + 可注册域名，不含值）。
pub const CODE_INJECTED: &str = "LOGIN_COOKIES_INJECTED";

/// 导入 0 条的说明末尾：只同步 Cookie，不同步 localStorage / IndexedDB。
pub const LOCAL_STORAGE_TAIL: &str = "使用 localStorage 保存登录状态的站点不会同步";

/// 导入 0 条的原因：登录模式为关。
pub const REASON_MODE_OFF: &str = "登录态共享已关闭（登录模式为关）";

/// 摘要里最多列出的域名个数，超出部分只给个数。
pub const MAX_LISTED_DOMAINS: usize = 5;

/// 一次注入的结果（只有条数，不含任何 Cookie 内容）。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct InjectReport {
    pub applied: usize,
    /// 被浏览器拒收或判为非法而跳过的条数。
    pub failed: usize,
}

#[cfg(test)]
impl InjectReport {
    pub fn all_applied(applied: usize) -> Self {
        Self { applied, failed: 0 }
    }
}

/// 渲染成 `[CODE] 句子`，code 便于前端或 sidecar 将来按码映射。
pub fn tagged(code: &str, sentence: &str) -> String {
    format!("[{code}] {sentence}")
}

/// 注入摘要句：`applied` 条成功、`failed` 条被拒（含非法条目）、`v20_skipped` 条
/// 本机 Edge 的应用绑定加密解不开。三者全为 0 时调用方不出提示。
pub fn injected(applied: usize, domains: &[String], failed: usize, v20_skipped: usize) -> String {
    let mut sentence = format!("登录态：已导入 {applied} 条 Cookie");
    if !domains.is_empty() {
        let listed = domains
            .iter()
            .take(MAX_LISTED_DOMAINS)
            .cloned()
            .collect::<Vec<_>>()
            .join("、");
        let more = domains.len().saturating_sub(MAX_LISTED_DOMAINS);
        if more == 0 {
            sentence.push_str(&format!("（{listed}）"));
        } else {
            sentence.push_str(&format!("（{listed} 等 {} 个域名）", domains.len()));
        }
    }
    if failed > 0 {
        sentence.push_str(&format!("，{failed} 条无法设置已跳过"));
    }
    sentence.push_str(&edge_skipped(v20_skipped));
    tagged(CODE_INJECTED, &sentence)
}

/// 导入 0 条的说明：`[LOGIN_COOKIES_INJECTED] 登录态：已导入 0 条 Cookie（原因）。localStorage 提示`。
/// 沿用注入摘要的 code，不另设新码。
pub fn not_imported(reason: &str) -> String {
    let sentence = format!("登录态：已导入 0 条 Cookie（{reason}）。{LOCAL_STORAGE_TAIL}");
    tagged(CODE_INJECTED, &sentence)
}

/// 原因：该站点在询问模式下被设为不共享（用户选过「不使用」）。
pub fn reason_site_declined(site: &str) -> String {
    format!("{site} 已设为不共享登录态（询问模式下选过以未登录身份访问）")
}

/// 原因：来源里读到 0 条。`source` 只能是身份显示名或「系统 Edge」这类说法，不能是路径。
pub fn reason_none_read(source: &str) -> String {
    format!("从{source}读到 0 条该站点的 Cookie")
}

/// 原因：读到了但写不进 agent 浏览器。
pub fn reason_inject_failed(read: usize) -> String {
    format!("读到 {read} 条，导入 agent 浏览器失败")
}

/// 本机 Edge 应用绑定加密（`v20`）跳过条数的附注；0 条时为空。
pub fn edge_skipped(skipped: usize) -> String {
    if skipped == 0 {
        String::new()
    } else {
        format!("，另有 {skipped} 条受 Edge 应用绑定加密保护无法读取（仅旧版 Edge Cookie 可用）")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tagged_note_carries_code_and_sentence() {
        let note = tagged(
            CODE_PROFILE_MIGRATION_PENDING,
            NOTE_PROFILE_MIGRATION_PENDING,
        );
        assert!(note.starts_with("[LOGIN_SOURCE_PROFILE_MIGRATION_PENDING] "));
        assert!(note.contains("旧版浏览数据"));
    }

    #[test]
    fn injected_summary_lists_counts_and_truncates_domains() {
        let domains: Vec<String> = (0..7).map(|i| format!("d{i}.com")).collect();
        let note = injected(3, &domains, 2, 4);
        assert!(note.starts_with("[LOGIN_COOKIES_INJECTED] "));
        assert!(note.contains("3 条"));
        assert!(note.contains("d4.com 等 7 个域名"));
        assert!(!note.contains("d5.com"));
        assert!(note.contains("2 条无法设置"));
        assert!(note.contains("4 条受 Edge 应用绑定加密"));
        let plain = injected(1, &["a.com".into()], 0, 0);
        assert!(plain.ends_with("（a.com）"));
        assert_eq!(edge_skipped(0), "");
    }

    #[test]
    fn zero_import_reason_mode_off() {
        let note = not_imported(REASON_MODE_OFF);
        assert!(note.starts_with("[LOGIN_COOKIES_INJECTED] 登录态：已导入 0 条 Cookie（"));
        assert!(note.contains("登录模式为关"));
        assert!(note.ends_with(LOCAL_STORAGE_TAIL));
    }

    #[test]
    fn zero_import_reason_site_declined() {
        let note = not_imported(&reason_site_declined("a.example"));
        assert!(note.contains("a.example 已设为不共享登录态"));
        assert!(note.ends_with(LOCAL_STORAGE_TAIL));
    }

    #[test]
    fn zero_import_reason_none_read_names_source() {
        let note = not_imported(&reason_none_read("内置浏览器（身份：默认）"));
        assert!(note.contains("从内置浏览器（身份：默认）读到 0 条"));
        assert!(note.ends_with(LOCAL_STORAGE_TAIL));
    }

    #[test]
    fn zero_import_reason_read_failed() {
        let note = tagged(CODE_SOURCE_FAILED, NOTE_SOURCE_FAILED);
        assert!(note.starts_with("[LOGIN_SOURCE_READ_FAILED] "));
        assert!(note.contains("未导入 Cookie"));
        assert!(note.ends_with(LOCAL_STORAGE_TAIL));
        let failed = not_imported(&reason_inject_failed(2));
        assert!(failed.contains("读到 2 条，导入 agent 浏览器失败"));
    }
}
