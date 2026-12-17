//! Agent 浏览器 CDP 后端的错误码与报错文案：系统 Edge 启动失败（`docs/error-codes.md` §55）、
//! press_key 不认识的键名（§57）。
//!
//! 宿主没有 i18n：文案是中文句子，原样进工具结果，模型和工具卡都直接用。带码的报错写成
//! `[CODE] 句子`（`cookies::notes::tagged`），前端将来可按码换界面文案。

/// Edge 有一个待完成的更新（安装目录里还摆着 `new_msedge.exe`、EdgeUpdate 记着 `opv` 等），
/// 旧壳 `msedge.exe` 启动后**可能**把自己交给别的进程并以 0 退出，我们拿不到调试管道。
/// 本机实测（11-24）挂起时也能正常启动，所以这只是「这一次」失败的最可能解释：
/// 直接起新版本目录 exe 也失败才报这个码，重试可能成功，仍失败再请用户退出 Edge 或重启。
pub const EDGE_UPDATE_PENDING: &str = "EDGE_UPDATE_PENDING";

/// 文案模板里的占位符（用 `str::replace` 填，模板因此可以是具名常量）。
pub const PLACEHOLDER_OPV: &str = "{opv}";
pub const PLACEHOLDER_PV: &str = "{pv}";
pub const PLACEHOLDER_EXE: &str = "{exe}";
pub const PLACEHOLDER_DETAIL: &str = "{detail}";

/// `EDGE_UPDATE_PENDING` 的主句；`{versions}` 由下面三种版本片段之一替换。
pub const UPDATE_PENDING_TEMPLATE: &str = "Microsoft Edge 有一个未完成的更新{versions}，导致无法启动。如果重试仍然失败，请完全退出 Edge（包括任务栏托盘里的后台进程）或重启电脑后再试。";
pub const PLACEHOLDER_VERSIONS: &str = "{versions}";
/// 版本片段：新旧版本都知道 / 只知道新版 / 都不知道。
pub const UPDATE_VERSIONS_BOTH: &str = "（当前 {opv} → 新版 {pv}）";
pub const UPDATE_VERSIONS_NEW_ONLY: &str = "（新版 {pv}）";
pub const UPDATE_VERSIONS_UNKNOWN: &str = "";
/// 直接启动新版本目录里的 `msedge.exe` 也失败时追加的说明。
pub const UPDATE_FALLBACK_FAILED: &str = "（已尝试直接启动新版本 {exe}，仍然失败：{detail}）";
/// 没有可用的新版本目录 exe、没法兜底时追加的说明。
pub const UPDATE_NO_VERSIONED_EXE: &str = "（新版本目录里没有可用的 msedge.exe，无法绕过）";

/// 换干净 profile 后仍失败的汇总报错；`{profile}` / `{retry}` 是两个目录，`{first}` /
/// `{second}` 是两次的原因。
pub const LAUNCH_FAILED_TEMPLATE: &str =
    "Edge 启动失败。原 profile（{profile}）：{first}；换用干净 profile（{retry}）后仍失败：{second}";
/// 汇总报错与下一步建议之间的句末标点；原因本身已经以它结尾时不再重复。
pub const SENTENCE_END: char = '。';
pub const PLACEHOLDER_PROFILE: &str = "{profile}";
pub const PLACEHOLDER_RETRY: &str = "{retry}";
pub const PLACEHOLDER_FIRST: &str = "{first}";
pub const PLACEHOLDER_SECOND: &str = "{second}";
/// 所有「起不来」报错末尾的下一步建议：不能只告诉用户「断开了管道」。
pub const LAUNCH_NEXT_STEP: &str =
    "请完全退出 Edge（包括任务栏托盘里的后台进程）后重试；如果仍然失败，可以重启电脑。";

/// 管道断开时的说明；`{code}` 是退出码，`{why}` 是 [`explain`] 给的释义片段。
pub const PIPE_CLOSED_TEMPLATE: &str = "Edge 启动后断开了调试管道（退出码 {code}{why}）。";
pub const PLACEHOLDER_CODE: &str = "{code}";
pub const PLACEHOLDER_WHY: &str = "{why}";
/// 退出码拿不到时的写法。
pub const EXIT_CODE_UNKNOWN: &str = "未知";
/// 释义片段的前缀分隔符。
pub const WHY_SEPARATOR: &str = "，";
/// stderr 尾部前缀。
pub const STDERR_PREFIX: &str = "Edge 输出：";

/// Chromium 正常退出码。`IsNormalResultCode` 会把「移交给同 profile 的实例」(PROCESS_NOTIFIED)、
/// 「更新挂起后重启成新版」(UPGRADE_RELAUNCHED)、「降权重启」(AUTO_DE_ELEVATED) 都归一成它。
pub const EXIT_NORMAL: i32 = 0;
/// `RESULT_CODE_NORMAL_EXIT_PROCESS_NOTIFIED`：较旧的 Edge 不做归一，原样报这个码。
pub const EXIT_PROCESS_NOTIFIED: i32 = 21;
/// 「这个进程把启动请求交给了别的进程」类退出码：遇到它们才值得怀疑更新挂起。
pub const HANDOFF_EXIT_CODES: &[i32] = &[EXIT_NORMAL, EXIT_PROCESS_NOTIFIED];

pub const EXPLAIN_NORMAL: &str = "进程正常退出：它把启动请求交给了别的进程——占着同一 profile 的另一个 Edge 实例、Edge 待完成更新后重启出的新版进程，或降权重启后的进程";
pub const EXPLAIN_PROCESS_NOTIFIED: &str =
    "启动请求被交给了占着同一 profile 的另一个 Edge 实例（较旧的 Edge 报这个码，新版会归一成 0）";

/// press_key 的键名不在按键表里（见 `edge/keys.rs`），也不是单个可输入字符。不发任何按键事件。
/// agent 标签报 `[CODE] 句子`，用户标签报 `CODE: 句子`（与各自其它错误同格式）。
pub const BROWSER_KEY_UNSUPPORTED: &str = "BROWSER_KEY_UNSUPPORTED";
/// `BROWSER_KEY_UNSUPPORTED` 的句子；`{key}` 是带引号、转义过的原始键名。
pub const KEY_UNSUPPORTED_TEMPLATE: &str = "press_key 不支持按键 {key}。支持：Enter、Tab、Escape、Backspace、Delete、ArrowLeft、ArrowUp、ArrowRight、ArrowDown、Home、End、PageUp、PageDown、Space，以及单个字符（字母、数字、标点、空格、中文等）。不支持组合键（如 Control+A）；要输入一段文字请用 type。";
pub const PLACEHOLDER_KEY: &str = "{key}";

/// 已知的 Chromium 退出码释义，用来把「exit code: N」翻译成人能看懂的原因。
pub fn explain(code: i32) -> Option<&'static str> {
    match code {
        EXIT_NORMAL => Some(EXPLAIN_NORMAL),
        EXIT_PROCESS_NOTIFIED => Some(EXPLAIN_PROCESS_NOTIFIED),
        _ => None,
    }
}
