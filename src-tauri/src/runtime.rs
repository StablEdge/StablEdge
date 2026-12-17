//! 后台任务调度入口（P8-新 / 对应 P1-2 v4 不变量）。
//!
//! ## 背景
//!
//! Tauri `setup` 同步回调由主线程直接执行，该线程**不保证**处于 Tokio
//! reactor 上下文。一旦在其中直接调用 `tokio::spawn(...)`，Windows 上会
//! 立刻 panic：`there is no reactor running, must be called from the
//! context of a Tokio 1.x runtime`——即 2026-04-20 P1-2 v4 启动回归事故
//! 的精确复现点。
//!
//! ## 不变量
//!
//! 从 `setup` 回调及其直接派生的"非命令上下文"派生的后台任务，**必须**
//! 经由本模块的 `spawn_background` 入口；**不得**直接写 `tokio::spawn`。
//! 生产侧的封装只是一层薄代理：内部走 `tauri::async_runtime::spawn`，
//! 它路由到 Tauri 自己托管的静态 Tokio runtime，不依赖调用线程的 local
//! runtime，所以从普通线程调用也不 panic。
//!
//! 把"spawn 入口"抽出单一函数，换来两个好处：
//!
//! 1. **动态回归保护**（入口实现）：`app_lifecycle::setup` 的 `spawn_smoke` 单测直接从
//!    普通线程调用本函数并断言不 panic。任何人把本函数的实现改回
//!    `tokio::spawn(...)` 会在 `cargo test` 阶段立即失败，而不是等到
//!    `tauri dev` 冷启动才炸。这条测试不需要 `tauri::test`，因此能绕开
//!    Tauri 在 Windows 上 `mock_builder()` / `mock_app()` 的
//!    `STATUS_ENTRYPOINT_NOT_FOUND` 上游问题，实际可执行。
//! 2. **静态调用点门禁**（本模块 `structure` 子测试）：`include_str!`
//!    读 `state/mod.rs`、`lib.rs` 与 `app_lifecycle/*` 的**生产区域**源码，先经 `//` 行注释
//!    与 `"..."` 字符串字面量清洗（保留换行字节；处理 `\<LF>` / `\<CRLF>`
//!    续行），再按 `#[cfg(test)]` 属性切断测试尾部，最后用"4 条 regex 加
//!    1 条大括号平衡解析"扫描违规。regex 1 抓 `tokio::spawn(` /
//!    `tokio::task::spawn(` 直接调用（允许任意空白含换行）；regex 2 抓
//!    `use tokio::...spawn` 符号引入；regex 3 抓 `use tokio as X` crate
//!    rename；regex 4 抓 `use tokio::task;` / `use tokio::task as X;`
//!    task 模块引入；第 5 层对每处 `use tokio::{...};` 做**大括号平衡
//!    解析**，在**任意嵌套深度**判定其中有无独立 `task` / `task as X`
//!    / `self as X`、或 `task::{..., self[, as X], ...}` 这类嵌套引入
//!    task 模块本身的顶层项。一旦命中任一类，`cargo test` 立即 fail
//!    并打印精确行号。真正的 `check:structure` 脚本（归 P8-5）落地后，
//!    把这套规则平迁过去即可，当前实现只是确保 v4 回归**立刻**被锁死、
//!    不依赖未落地切片。
//!
//! ## 命令上下文
//!
//! `#[tauri::command] async fn` 内部已经在 Tauri runtime 上下文里，裸 `tokio::spawn` 合法；
//! 本入口只约束 **setup 阶段同步路径** 派生的后台任务（典型例：`state::AppState::initialize`
//! 里的 venv ensure / security server / sidecar 主后台任务）。

// 方案 C：门面（含 `spawn_background`）在 runtime/facade.rs，`gui` 关闭时（stabledge-host）换成宿主自持
// Tokio runtime 的 runtime/facade_host.rs；只有 runtime 模块直接引用 `tauri::async_runtime`。
#[cfg_attr(not(feature = "gui"), path = "runtime/facade_host.rs")]
mod facade;
pub use facade::{block_on, spawn_background, spawn_blocking, JoinHandle};

#[cfg(test)]
mod structure {
    //! 静态调用点门禁：setup 派生路径禁止 `tokio` 任务 spawn。
    //!
    //! 本轮为"临时实现、立刻生效"；P8-5 `check:structure` 脚本落地后，
    //! 把这里的扫描规则迁移到脚本即可，届时本模块整块删除。
    //!
    //! ## 禁止列表（仅生产区域）
    //!
    //! - **直接调用**：`tokio::spawn(...)`、`tokio::task::spawn(...)`。
    //!   匹配允许 `::` 与 `(` 之间出现**任意空白含换行**，覆盖
    //!   `tokio :: spawn (` / `tokio::spawn\n(` 这类合法变体。
    //! - **符号引入**：`use tokio::spawn;` / `use tokio::{..., spawn, ...};`
    //!   / `use tokio::task::spawn;` / `use tokio::spawn as xxx;`。
    //!   函数别名化会绕过"直接调用"扫描，必须在"引入阶段"卡住。
    //!   `\bspawn\b` 词边界保证 `spawn_blocking` 等非 task-spawn 符号
    //!   不误报。
    //! - **模块引入 / 别名**：任何把 `tokio` crate 本身或 `tokio::task`
    //!   模块名引入当前作用域的 `use` 都要在"引入阶段"拦住——它们都会
    //!   让后续调用被写成**不含 `tokio`** 的路径（如 `rt::spawn(...)`
    //!   / `task::spawn(...)` / `tk::spawn(...)`），绕过"直接调用"扫描。
    //!   覆盖变体：
    //!   - `use tokio as X;`（整个 crate rename，regex 3）
    //!   - `use tokio::task;` / `use tokio::task as X;`（task 模块引入，regex 4）
    //!   - `use tokio::{..., task, ...};` / `use tokio::{..., task as X, ...};`
    //!     / `use tokio::{..., self as X, ...};`——**不限于单层**，**任意嵌套**
    //!     位置的顶层项都会被识别（brace 平衡解析，见 `brace_item_is_violation`）。
    //!     典型含嵌套写法：
    //!     - `use tokio::{sync::{Mutex}, task};`
    //!     - `use tokio::{sync::{Mutex}, task as tk};`
    //!     - `use tokio::{sync::{Mutex}, self as rt};`
    //!   - `use tokio::{task::{self, ...}};` / `use tokio::{task::{self as X, ...}};`
    //!     ——嵌套组里用 `self` 把 `task` 自身引入本地（等价于 `use tokio::task;`），
    //!     由 `item_is_bare_self_or_self_alias` 在 `task::{...}` 项内识别。
    //!
    //!   其它不属 task-spawn 家族的别名**确定不误报**：`tokio::sync as s;`
    //!   / `tokio::runtime as rt;` / `tokio_util as tu;` / `tokio::task::Builder;`
    //!   / `tokio::task::spawn_blocking;` / `tokio::{task::Builder}` /
    //!   `tokio::{task::spawn_blocking}` / `tokio::{self}`（裸 self，等价
    //!   `use tokio;`）等。
    //!
    //!   已知**不覆盖**的写法（极罕见、生产项目不会出现，仅登记）：
    //!   - 绝对路径 `use ::tokio::...;`
    //!   - Rust 2015 风格 `extern crate tokio as rt;`
    //!
    //!   若未来实际引入上述写法，扩 regex 3/4 的前缀匹配（或在 P8-5
    //!   `check:structure` 脚本里用 syn AST 解析）即可。
    //!
    //! ## 清洗层
    //!
    //! 扫描前先用 `strip_line_comments_and_strings` 把 `//` 行注释与
    //! `"..."` 字符串字面量擦成同长度空白（保留换行），避免：
    //!
    //! 1. doc 注释 / `//!` 引用 `tokio::spawn` / `#[cfg(test)]` 被误报；
    //! 2. 错误消息字符串 / 日志模板里包含 `tokio::spawn(` 被误报；
    //! 3. `#[cfg(test)]` 出现在字符串里被当作生产/测试边界。
    //!
    //! 清洗器**处理**了 Rust 字符串的 `\<LF>` / `\<CRLF>` 续行语法——
    //! 把 `\` 消成空格、换行字节保留——以保证清洗结果的换行计数和
    //! 原文件完全一致，`production_region` 的截断点和 `line_no` 的行号
    //! 不会漂移。`scanner_self_checks` 里的 "must_flag_at_line" 一组
    //! 以"真违规的精确行号"作为正面断言覆盖此不变量。
    //!
    //! 清洗器**不处理**块注释 `/* */`、raw string `r#"..."#`、char literal
    //! 里含 `"` 的奇异写法（如 `'"'`）。`scanner_prereq_inputs_sane` 自检
    //! 在**原文件**（非清洗后）上查这些 sentinel——之所以不能先清洗再
    //! 查，正是因为清洗器会把字符串 / 注释里的 sentinel 吞掉，让预检
    //! 形同虚设（v2 初稿的实际漏洞）。一旦未来受扫文件引入这些结构，
    //! 哪怕只是注释 / 字符串里的合法用法，预检也会 fail，强制维护者
    //! 手动确认"加 allowlist"还是"升级清洗器"，不允许静默滑过。
    //!
    //! ## 截断层
    //!
    //! `production_region` 在**已清洗**文本上按 trim 后以
    //! `#[cfg(test)]` / `#[cfg(all(test,` / `#[cfg(all(test ,` 起首的
    //! 代码行定位第一次测试模块边界，返回边界之前的片段。字符串 / 注释
    //! 在清洗层已被擦除，不会误切；行号与原文件一致（换行被保留）。

    use regex::Regex;

    /// 把 `//...\n` 行注释（含 `///` / `//!`）与 `"..."` 字符串字面量
    /// 内容逐字节替换成 ASCII 空格；换行保留。返回与 `src` **等长等行**
    /// 的 UTF-8 字符串。
    ///
    /// 替换是 byte-wise：原字符串里的多字节 UTF-8 字符（典型中文
    /// doc comment）会被替换成多个 ASCII 空格，仍是合法 UTF-8。
    fn strip_line_comments_and_strings(src: &str) -> String {
        let bytes = src.as_bytes();
        let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            let c = bytes[i];
            // `// ... \n` 行注释（含 `///` / `//!`）
            if c == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    out.push(b' ');
                    i += 1;
                }
                continue;
            }
            // `"..."` 字符串字面量；支持 `\<newline>` / `\<CRLF>` 续行
            // （Rust 合法语法：字符串里 `\` 后紧跟换行表示行续接）——
            // 必须把**换行字节保留**到输出里，否则整个清洗结果的换行计数
            // 与原文件不一致，下游的 `production_region` 切断点和行号都会漂移。
            if c == b'"' {
                out.push(b' ');
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' && i + 1 < bytes.len() {
                        // `\` + LF：消 `\`，保留 `\n`
                        if bytes[i + 1] == b'\n' {
                            out.push(b' ');
                            out.push(b'\n');
                            i += 2;
                        // `\` + CRLF：消 `\`，保留 `\r\n`
                        } else if bytes[i + 1] == b'\r'
                            && i + 2 < bytes.len()
                            && bytes[i + 2] == b'\n'
                        {
                            out.push(b' ');
                            out.push(b'\r');
                            out.push(b'\n');
                            i += 3;
                        } else {
                            out.push(b' ');
                            out.push(b' ');
                            i += 2;
                        }
                    } else if bytes[i] == b'"' {
                        out.push(b' ');
                        i += 1;
                        break;
                    } else if bytes[i] == b'\n' {
                        out.push(b'\n');
                        i += 1;
                    } else {
                        out.push(b' ');
                        i += 1;
                    }
                }
                continue;
            }
            out.push(c);
            i += 1;
        }
        String::from_utf8(out).expect("byte-wise replacement preserves UTF-8 validity")
    }

    /// 在**已清洗**文本上按"代码行首属性"切断：
    /// 返回首个 trim 后以 test-cfg 属性起首的代码行之前的片段。
    /// 若全文未出现该属性，返回整段。
    fn production_region(cleaned: &str) -> &str {
        let mut offset = 0usize;
        for line in cleaned.split_inclusive('\n') {
            let t = line.trim_start();
            if t.starts_with("#[cfg(test)]")
                || t.starts_with("#[cfg(all(test,")
                || t.starts_with("#[cfg(all(test ,")
            {
                return &cleaned[..offset];
            }
            offset += line.len();
        }
        cleaned
    }

    /// 返回生产区域里所有违规（行号从 1 起、对应**原文件**行内容 trim）。
    fn scan_violations(src: &str) -> Vec<(usize, String)> {
        let cleaned_full = strip_line_comments_and_strings(src);
        let region = production_region(&cleaned_full);

        // 1) 直接调用：`tokio::spawn(` 或 `tokio::task::spawn(`，允许空白/换行。
        let re_call = Regex::new(r"\btokio\s*::\s*(?:task\s*::\s*)?spawn\s*\(").unwrap();
        // 2) 符号引入 `spawn`：`use tokio::[..]spawn[..]`，lazy 吃到 `;` 前中间段，
        //    涵盖 `use tokio::spawn;` / `use tokio::{spawn};` / `use tokio::task::spawn;`
        //    / `use tokio::spawn as bg;`。`\bspawn\b` 词边界保证 `spawn_blocking` /
        //    `spawn_background` 等同族非 task-spawn 符号不误报。
        let re_use_spawn = Regex::new(r"\buse\s+tokio\s*::\s*(?:[^;]*?\b)?spawn\b").unwrap();
        // 3) crate rename：`use tokio as X;` —— 把整个 `tokio` crate 本体
        //    rename，之后可写 `X::spawn(...)` 绕过 re_call。`\btokio\s+as` 里
        //    `\s+` 要求 `tokio` 后紧跟空白，自然排除 `tokio_util as tu;`（`_`
        //    是 word char，词边界与 `\s+` 同时不满足）。
        let re_use_crate_alias = Regex::new(r"\buse\s+tokio\s+as\s+\w+").unwrap();
        // 4) task 模块引入（非 brace）：`use tokio::task;` / `use tokio::task as X;`
        //    —— 引入本地名 `task`（或别名），之后可写 `task::spawn(...)` / `X::spawn(...)`
        //    绕过 re_call。`\s*;` 要求以分号结尾，精确排除 `use tokio::task::Builder;`
        //    / `use tokio::task::spawn_blocking;` 等"深入 task 子项"的合法导入。
        let re_use_task_bare =
            Regex::new(r"\buse\s+tokio\s*::\s*task(?:\s+as\s+\w+)?\s*;").unwrap();
        // 5) brace 变体：`use tokio::{ ... }` 用**大括号平衡解析**，而不是
        //    单条 regex。原因：Rust `use` 组允许任意嵌套（`use tokio::{sync::
        //    {Mutex}, task};`），单条 regex 里的 `[^;}]*` 在遇到**内层** `}`
        //    就提前停，会把 `sync::{Mutex}` 之后的 `task` 整段丢掉，构成真实
        //    可用的绕过路径。
        //
        //    解析步骤：
        //    1) regex `re_use_brace_head` 定位每一处 `use tokio::{`；
        //    2) 从 `{` 后按 `{`/`}` 计 depth，直到 depth 归零（顶层 `}`），截
        //       取中间的 brace body；
        //    3) body 按 depth == 0 的逗号切分为**顶层项**列表；
        //    4) 对每项调用 `brace_item_rename_kind` 判断：
        //       - `task` / `task as X`                → 违规（引入 task 模块）；
        //       - `self as X`                        → 违规（brace 内 rename tokio 本身）；
        //       - `task::{...}` 子组里含裸 `self` /
        //          `self as X`                       → 违规（嵌套形式引入 task 模块）；
        //       - `task::<其它>` / `<其它>` / `self`
        //          / `self as`（缺别名）             → 合法，不拦。
        //    5) 命中任一项即以 `use tokio::{` 起始偏移登记一次违规。
        let re_use_brace_head = Regex::new(r"\buse\s+tokio\s*::\s*\{").unwrap();

        let original_lines: Vec<&str> = src.lines().collect();
        let mut hits: Vec<(usize, String)> = Vec::new();
        for m in re_call
            .find_iter(region)
            .chain(re_use_spawn.find_iter(region))
            .chain(re_use_crate_alias.find_iter(region))
            .chain(re_use_task_bare.find_iter(region))
        {
            let line_no = region[..m.start()].bytes().filter(|b| *b == b'\n').count() + 1;
            let content = original_lines
                .get(line_no - 1)
                .map(|l| l.trim().to_string())
                .unwrap_or_default();
            hits.push((line_no, content));
        }
        for m in re_use_brace_head.find_iter(region) {
            if let Some(body) = brace_body_after(region, m.end()) {
                if top_level_items(body)
                    .iter()
                    .any(|it| brace_item_is_violation(it))
                {
                    let line_no = region[..m.start()].bytes().filter(|b| *b == b'\n').count() + 1;
                    let content = original_lines
                        .get(line_no - 1)
                        .map(|l| l.trim().to_string())
                        .unwrap_or_default();
                    hits.push((line_no, content));
                }
            }
        }
        hits.sort();
        hits.dedup();
        hits
    }

    /// 从 brace `{` 之后的字节位置 `start_after_open` 开始扫描，按 `{`/`}`
    /// 平衡计 depth，返回顶层 `}` 之前的 body 片段。`;` 在顶层视为非法
    /// `use` 语句终止，兜底返回 `None`；遇到末尾仍未闭合也返回 `None`。
    ///
    /// 注：上层已对输入做过 `strip_line_comments_and_strings` 清洗，且
    /// `scanner_prereq_inputs_sane` 预先拦住 raw string / block comment
    /// / `'"'`，因此本函数无须在字节级再判字符串/注释语境。
    fn brace_body_after(text: &str, start_after_open: usize) -> Option<&str> {
        let bytes = text.as_bytes();
        let mut depth: usize = 1;
        let mut i = start_after_open;
        while i < bytes.len() {
            match bytes[i] {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(&text[start_after_open..i]);
                    }
                }
                b';' if depth == 1 => return None,
                _ => {}
            }
            i += 1;
        }
        None
    }

    /// 把 brace body 按 depth == 0 的逗号切成顶层项列表（保留嵌套组整体）。
    fn top_level_items(body: &str) -> Vec<&str> {
        let bytes = body.as_bytes();
        let mut depth: usize = 0;
        let mut start = 0usize;
        let mut out: Vec<&str> = Vec::new();
        for (i, &b) in bytes.iter().enumerate() {
            match b {
                b'{' => depth += 1,
                b'}' => depth = depth.saturating_sub(1),
                b',' if depth == 0 => {
                    out.push(&body[start..i]);
                    start = i + 1;
                }
                _ => {}
            }
        }
        if start <= body.len() {
            out.push(&body[start..]);
        }
        out
    }

    /// 一个顶层项是否构成"把 tokio / tokio::task 引入本地作用域"的违规。
    ///
    /// 违规形态：
    /// - 裸 `task` 或 `task as X`（引入 `task` 模块，可能带别名）；
    /// - `self as X`（brace 内 rename `tokio` 本身）；
    /// - `task::{...}` 嵌套组里含 `self` 或 `self as X`（嵌套形式的"引入
    ///   `task` 模块"，`self` 在 `task::{...}` 里指 `task` 本身）。
    ///
    /// 合法形态（不拦）：
    /// - `task::<其它>` 如 `task::Builder` / `task::spawn_blocking`
    ///   / `task::{Builder, JoinHandle}`（引入的是 task 子项，不是 task 本身）；
    /// - 任意非 `task` / `self as X` 起首的项；
    /// - `self`（裸 self，不 rename，等价 `use tokio;`）、`self as`（缺别名）。
    fn brace_item_is_violation(item: &str) -> bool {
        let t = item.trim();

        // ===== self as X（顶层）=====
        if let Some(rest) = strip_ident_prefix(t, "self") {
            // 裸 `self` / 语法不全 `self as`（缺别名）→ 合法；`self as X` → 违规
            return matches!(parse_as_alias(rest), Some(true));
        }

        // ===== task / task as X / task::{...} =====
        if let Some(rest) = strip_ident_prefix(t, "task") {
            let r = rest.trim_start();
            if r.is_empty() {
                return true;
            }
            // task::...
            if let Some(after_colons) = r.strip_prefix("::") {
                // 仅在嵌套组内含裸 `self` / `self as X` 时违规
                let after_colons = after_colons.trim_start();
                if let Some(inner) = after_colons.strip_prefix('{') {
                    if let Some(close_at) = find_matching_close(inner) {
                        let inner_body = &inner[..close_at];
                        return top_level_items(inner_body)
                            .iter()
                            .any(|it| item_is_bare_self_or_self_alias(it));
                    }
                }
                return false;
            }
            // task as X
            if let Some(after_as) = parse_as_alias(r) {
                return after_as;
            }
            return false;
        }

        false
    }

    /// `self` 裸项（含 `self as X`）—— 用于判定 `task::{self}` 这类嵌套组。
    /// 这里**裸 `self`** 也构成违规（它在 `task::{...}` 里就表示"把 `task` 本身
    /// 引入本地作用域"）；`self as X` 同理。
    fn item_is_bare_self_or_self_alias(item: &str) -> bool {
        let t = item.trim();
        let Some(rest) = strip_ident_prefix(t, "self") else {
            return false;
        };
        let rest = rest.trim_start();
        if rest.is_empty() {
            return true;
        }
        matches!(parse_as_alias(rest), Some(true))
    }

    /// 在 `{...}` 的**内部** body（不含首个 `{`）上找到匹配它的顶层 `}` 的
    /// 位置（返回 `}` 在 body 里的索引）。若未闭合返回 `None`。
    fn find_matching_close(inner: &str) -> Option<usize> {
        let bytes = inner.as_bytes();
        let mut depth: usize = 1;
        for (i, &b) in bytes.iter().enumerate() {
            match b {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(i);
                    }
                }
                _ => {}
            }
        }
        None
    }

    /// 若 `s` 以 `ident` 起首且紧跟的字符是**非 word 字符**（含 EOF），返回
    /// 去掉 `ident` 前缀后的剩余 `&str`；否则 `None`。用作"标识符 + 词边界"
    /// 两步匹配。
    fn strip_ident_prefix<'a>(s: &'a str, ident: &str) -> Option<&'a str> {
        let rest = s.strip_prefix(ident)?;
        match rest.chars().next() {
            None => Some(rest),
            Some(c) if c.is_ascii_alphanumeric() || c == '_' => None,
            Some(_) => Some(rest),
        }
    }

    /// 解析 `as <ident>`：如果 `s` trim 之后是 `as <ident>` 形式，返回
    /// `Some(true)`；如果 `s` 为空或不以 `as` 起首，返回 `None`；如果以
    /// `as` 起首但**缺** ident（如 `as ` / `as,`），返回 `Some(false)`。
    fn parse_as_alias(s: &str) -> Option<bool> {
        let t = s.trim_start();
        let rest = strip_ident_prefix(t, "as")?;
        let after = rest.trim_start();
        match after.chars().next() {
            Some(c) if c.is_ascii_alphabetic() || c == '_' => Some(true),
            _ => Some(false),
        }
    }

    fn format_violations(label: &str, violations: &[(usize, String)]) -> String {
        let body = violations
            .iter()
            .map(|(n, l)| format!("  {label}:{n}: {l}"))
            .collect::<Vec<_>>()
            .join("\n");
        format!(
            "setup 派生路径禁止 `tokio::spawn` / `tokio::task::spawn` / `use tokio::...spawn` / `use tokio as X` / `use tokio::task[;|::... as X]` / `use tokio::{{..., task, self as X, ...}}`,\n必须走 `crate::runtime::spawn_background`。\n违规行:\n{body}"
        )
    }

    #[test]
    fn state_setup_path_forbids_tokio_task_spawn() {
        let src = include_str!("state/mod.rs");
        let violations = scan_violations(src);
        assert!(
            violations.is_empty(),
            "{}",
            format_violations("src-tauri/src/state/mod.rs", &violations),
        );
    }

    #[test]
    fn lib_setup_callback_forbids_tokio_task_spawn() {
        for (path, src) in [
            ("src-tauri/src/lib.rs", include_str!("lib.rs")),
            (
                "src-tauri/src/app_lifecycle/mod.rs",
                include_str!("app_lifecycle/mod.rs"),
            ),
            (
                "src-tauri/src/app_lifecycle/setup.rs",
                include_str!("app_lifecycle/setup.rs"),
            ),
            (
                "src-tauri/src/app_lifecycle/run_events.rs",
                include_str!("app_lifecycle/run_events.rs"),
            ),
        ] {
            let violations = scan_violations(src);
            assert!(
                violations.is_empty(),
                "{}",
                format_violations(path, &violations),
            );
        }
    }

    /// 扫描器输入层预检：受扫文件**不含**清洗器盲区结构。
    ///
    /// **关键点**：sentinel 必须在**原文件** `src` 上查，**不能**先走
    /// `strip_line_comments_and_strings`。原因：清洗器自身会把 `"..."` 内
    /// 的 `"` 和 `// ... \n` 内的 sentinel **吞掉**，若先清洗再查，sentinel
    /// 在进入断言前就消失了——预检形同虚设（这就是 v2 初稿的漏洞）。
    ///
    /// 后果：若原文件引入 `/*` / `r#"` / `r"` / `'"'`，哪怕是在**注释或
    /// 字符串内部**的合法用法也会在这里 fail。这是刻意的保守设计：
    /// 宁可多提醒一次、让维护者手动确认"是注释 allowlist 还是升级清洗
    /// 器"，也不能让盲区静默滑过。
    /// Raw string / byte-raw string sentinel regex。
    ///
    /// - `b?` 前缀：同时覆盖 `r"..."` / `r#"..."#` 与 `br"..."` /
    ///   `br#"..."#`（byte raw string）两族。普通 `b"..."` byte string
    ///   不是清洗器盲区——`b` 是 code 字符、`"..."` 走普通字符串分支
    ///   正确擦除，因此不需要进 sentinel。
    /// - 前置字符集 `[^A-Za-z0-9_"']`：必须位于文件首或非 word 字符且
    ///   **非 `"` / `'`** 之后。多加 `"` 是为了不把**普通字符串内部
    ///   出现的 `br"` 结尾**（如 `"br"` / `"rebr"`）误判为 raw string；
    ///   多加 `'` 是对 char literal 的对称保护。`"conversations_dir"` /
    ///   `"server"` 这类普通字符串在 v3 已由 word-boundary 过滤掉。
    fn raw_string_sentinel() -> Regex {
        Regex::new(r#"(^|[^A-Za-z0-9_"'])b?r#*""#).unwrap()
    }

    #[test]
    fn scanner_prereq_inputs_sane() {
        let re_raw_string = raw_string_sentinel();
        // 块注释 sentinel 用朴素字面量——两个文件当前都不含 `/*`，
        // 一旦将来出现（即使在字符串内）都强制维护者手动确认。
        for (name, src) in [
            ("state/mod.rs", include_str!("state/mod.rs")),
            ("lib.rs", include_str!("lib.rs")),
            ("app_lifecycle/mod.rs", include_str!("app_lifecycle/mod.rs")),
            (
                "app_lifecycle/setup.rs",
                include_str!("app_lifecycle/setup.rs"),
            ),
            (
                "app_lifecycle/run_events.rs",
                include_str!("app_lifecycle/run_events.rs"),
            ),
        ] {
            assert!(
                !src.contains("/*") && !src.contains("*/"),
                "{name} contains `/*`/`*/`; upgrade strip_line_comments_and_strings to handle block comments (or confirm & allowlist)"
            );
            assert!(
                !re_raw_string.is_match(src),
                "{name} contains a raw string literal (matched by `(^|[^A-Za-z0-9_\"'])b?r#*\"`); upgrade strip_line_comments_and_strings to handle raw strings (or confirm & allowlist)"
            );
            assert!(
                !src.contains("'\"'"),
                "{name} contains `'\"'` char literal; upgrade strip_line_comments_and_strings to handle it (or confirm & allowlist)"
            );
        }
    }

    /// 预检自身的正反自检：raw-string / byte-raw-string sentinel regex
    /// 必须做到"真 raw string 一个不漏，普通字符串后缀 / 字符串内 `br"`
    /// 一个不误"。这层是"门禁的门禁"，自己必须稳。
    #[test]
    fn scanner_prereq_self_checks() {
        let re_raw_string = raw_string_sentinel();

        // 必须识别为 raw string / byte-raw string
        for s in [
            // 普通 raw string 三档 hash
            "let s = r\"abc\";",
            "let s = r#\"a\"b\"#;",
            "let s = r##\"a\"#b\"##;",
            "fn f() -> &'static str { r\"x\" }",
            // byte-raw string 三档 hash
            "let s = br\"abc\";",
            "let s = br#\"a\"b\"#;",
            "let s = br##\"a\"#b\"##;",
        ] {
            assert!(
                re_raw_string.is_match(s),
                "raw-string regex must match `{s}`"
            );
        }

        // 不应误判为 raw string：普通字符串以 r/_dir/server/after 等结尾、
        // 或普通字符串内部碰巧有 `br"` 结尾。
        for s in [
            "let x = \"conversations_dir\";",
            "let x = \"skills_dir\";",
            "let x = \"server\";",
            "let x = \"after\";",
            // 普通字符串内含 `br"`（`"` 之后的 `br"` 不是 raw 起点）
            "let x = \"br\";",
            "let x = \"rebr\";",
            "let x = \"foobar\";",
            // 普通 byte string 也不应被 raw-string regex 命中
            "let x = b\"abc\";",
        ] {
            assert!(
                !re_raw_string.is_match(s),
                "raw-string regex must NOT match `{s}`"
            );
        }
    }

    /// 扫描器正反自检 —— 分两组，每组列出必须 / 禁止命中的具体源串。
    /// 覆盖评审提出的所有变体：换行、空格、`tokio::task::spawn`、
    /// `use` 别名化；以及注释 / 字符串里出现同名片段不误报、注释 /
    /// 字符串里出现 `#[cfg(test)]` 不误切。
    #[test]
    fn scanner_self_checks() {
        let must_flag = [
            // 1) 直接调用本体
            ("tokio::spawn", "fn f() { tokio::spawn(async {}); }"),
            // 2) `::` 与 `(` 间空白
            (
                "tokio :: spawn (",
                "fn f() { tokio :: spawn ( async {} ); }",
            ),
            // 3) 跨行 `tokio::spawn\n(`
            (
                "tokio::spawn\\n(",
                "fn f() {\n    tokio::spawn\n    (async {});\n}",
            ),
            // 4) `tokio::task::spawn(`
            (
                "tokio::task::spawn(",
                "fn f() { tokio::task::spawn(async {}); }",
            ),
            // 5) `use tokio::spawn;`
            (
                "use tokio::spawn;",
                "use tokio::spawn;\nfn f() { spawn(async {}); }",
            ),
            // 6) `use tokio::{spawn};`
            (
                "use tokio::{spawn};",
                "use tokio::{spawn};\nfn f() { spawn(async {}); }",
            ),
            // 7) `use tokio::task::spawn;`
            ("use tokio::task::spawn;", "use tokio::task::spawn;"),
            // 8) `use tokio::spawn as bg;`（函数别名化）
            (
                "use tokio::spawn as bg",
                "use tokio::spawn as bg;\nfn f() { bg(async {}); }",
            ),
            // 9) `use tokio as rt;`（模块别名化整个 crate）
            (
                "use tokio as rt",
                "use tokio as rt;\nfn f() { rt::spawn(async {}); }",
            ),
            // 10) `use tokio :: task as tk ;`（模块别名化 task 子模块，带空格变体）
            (
                "use tokio::task as tk",
                "use tokio :: task as tk ;\nfn f() { tk::spawn(async {}); }",
            ),
            // 11) `use tokio::task;`（裸引入 task 模块，之后可写 `task::spawn(...)`）
            (
                "use tokio::task;",
                "use tokio::task;\nfn f() { task::spawn(async {}); }",
            ),
            // 12) `use tokio::{task};`（brace 内裸引入 task）
            (
                "use tokio::{task};",
                "use tokio::{task};\nfn f() { task::spawn(async {}); }",
            ),
            // 13) `use tokio::{task as tk};`（brace 内 rename task）
            (
                "use tokio::{task as tk}",
                "use tokio::{task as tk};\nfn f() { tk::spawn(async {}); }",
            ),
            // 14) `use tokio::{sync, task};`（brace 内混合，task 在尾部紧跟 `}`）
            (
                "use tokio::{sync, task}",
                "use tokio::{sync, task};\nfn f() { task::spawn(async {}); }",
            ),
            // 15) `use tokio::{task, sync::Mutex};`（brace 内混合，task 在首位紧跟 `,`）
            (
                "use tokio::{task, sync::Mutex}",
                "use tokio::{task, sync::Mutex};\nfn f() { task::spawn(async {}); }",
            ),
            // 16) `use tokio::{self as rt};`（brace 内把 tokio 自身 rename）
            (
                "use tokio::{self as rt}",
                "use tokio::{self as rt};\nfn f() { rt::spawn(async {}); }",
            ),
            // 17) `use tokio::{self as rt, sync::Mutex};`（brace 内 self as X 与无关子模块混合）
            (
                "use tokio::{self as rt, sync::Mutex}",
                "use tokio::{self as rt, sync::Mutex};\nfn f() { rt::spawn(async {}); }",
            ),
            // 18) **嵌套 brace + task**：`use tokio::{sync::{Mutex}, task};`
            //     v5 单条 regex 的 `[^;}]*` 会在内层 `}` 之前停住，漏报；
            //     v6 大括号平衡解析必须识别为违规。
            (
                "use tokio::{sync::{Mutex}, task}",
                "use tokio::{sync::{Mutex}, task};\nfn f() { task::spawn(async {}); }",
            ),
            // 19) 嵌套 brace + task as X
            (
                "use tokio::{sync::{Mutex}, task as tk}",
                "use tokio::{sync::{Mutex}, task as tk};\nfn f() { tk::spawn(async {}); }",
            ),
            // 20) 嵌套 brace + self as X
            (
                "use tokio::{sync::{Mutex}, self as rt}",
                "use tokio::{sync::{Mutex}, self as rt};\nfn f() { rt::spawn(async {}); }",
            ),
            // 21) `use tokio::{task::{self}};` —— 嵌套组里的 `self` 把 `task` 本身引入本地，
            //     构成 `task::spawn(...)` 绕过，必须拦。
            (
                "use tokio::{task::{self}}",
                "use tokio::{task::{self}};\nfn f() { task::spawn(async {}); }",
            ),
            // 22) `use tokio::{task::{self as tk}};` —— 嵌套组里的 `self as X` 把 `task` 重命名
            (
                "use tokio::{task::{self as tk}}",
                "use tokio::{task::{self as tk}};\nfn f() { tk::spawn(async {}); }",
            ),
        ];
        for (tag, src) in must_flag {
            let hits = scan_violations(src);
            assert!(
                !hits.is_empty(),
                "scanner must flag variant `{tag}` but did not;\nsrc: {src}"
            );
        }

        let must_not_flag = [
            // A) 注释里提到
            (
                "line comment mentions tokio::spawn",
                "// tokio::spawn(x)\nfn f() {}",
            ),
            ("doc comment mentions", "/// tokio::spawn(x)\nfn f() {}"),
            ("module doc mentions", "//! tokio::spawn(x)\nfn f() {}"),
            // B) 字符串里提到
            (
                "string literal mentions",
                "fn f() { let _ = \"tokio::spawn(x)\"; }",
            ),
            (
                "string literal contains #[cfg(test)]",
                "fn f() { let _ = \"#[cfg(test)]\"; }\ntokio::spawn(x); // line 2 real violation",
            ),
            // C) 合法的近似符号
            (
                "spawn_blocking",
                "fn f() { tokio::task::spawn_blocking(|| {}); }",
            ),
            (
                "spawn_background",
                "fn f() { crate::runtime::spawn_background(async {}); }",
            ),
            (
                "spawn_mock_sidecar",
                "fn f() { spawn_mock_sidecar().await; }",
            ),
            // D) 测试模块尾部（截断必须生效）
            (
                "#[cfg(test)] tail is cut",
                "fn real() { crate::runtime::spawn_background(x); }\n\
                 #[cfg(test)]\nmod t { fn z() { tokio::spawn(x); } }",
            ),
            (
                "#[cfg(all(test, not(windows)))] tail is cut",
                "fn real() {}\n#[cfg(all(test, not(target_os = \"windows\")))]\n\
                 mod t { fn z() { tokio::spawn(x); } }",
            ),
            // E) 无关引入
            ("use tokio::sync", "use tokio::sync::RwLock;"),
            (
                "use tokio::runtime::spawn_blocking",
                "use tokio::runtime::spawn_blocking;\nfn f() { spawn_blocking(|| {}); }",
            ),
            // F) 模块别名：只拦 `tokio` / `tokio::task` 本身的 rename，
            //    不应误伤 tokio 子模块或同名前缀 crate 的别名
            (
                "use tokio::sync as s",
                "use tokio::sync as s;\nfn f() { s::Mutex::new(()); }",
            ),
            (
                "use tokio::runtime as rt",
                "use tokio::runtime as rt;\nfn f() { rt::Builder::new_current_thread(); }",
            ),
            (
                "use tokio_util as tu",
                "use tokio_util as tu;\nfn f() { tu::io::ReaderStream::new(()); }",
            ),
            // G) 深入 tokio::task 子项（不是引入 `task` 本身到本地作用域，不拦）
            ("use tokio::task::Builder", "use tokio::task::Builder;"),
            (
                "use tokio::task::spawn_blocking",
                "use tokio::task::spawn_blocking;\nfn f() { spawn_blocking(|| {}); }",
            ),
            // H) brace 内深入 task 子项（`task` 紧跟 `::`，不是 `,` 或 `}`，不命中）
            (
                "use tokio::{task::Builder}",
                "use tokio::{task::Builder};\nfn f() { let _ = Builder::new(); }",
            ),
            (
                "use tokio::{task::spawn_blocking}",
                "use tokio::{task::spawn_blocking};\nfn f() { spawn_blocking(|| {}); }",
            ),
            // I) brace 内 `self` 但不 rename（等价 `use tokio;`，后续 `tokio::spawn(...)` 仍被 re_call 抓；
            //    不需要在引入阶段拦）
            (
                "use tokio::{self}",
                "use tokio::{self};\nfn f() { crate::runtime::spawn_background(async {}); }",
            ),
            // J) brace 内全是无关子模块（sync / time / runtime），不应命中
            (
                "use tokio::{sync::Mutex, time::Duration}",
                "use tokio::{sync::Mutex, time::Duration};",
            ),
            // K) 嵌套 brace 但无 task / self as X（引入 sync 模块本身，不是 task-spawn 家族）
            (
                "use tokio::{sync::{self}, time::Duration}",
                "use tokio::{sync::{self}, time::Duration};",
            ),
            (
                "use tokio::{sync::{self as s}, time::Duration}",
                "use tokio::{sync::{self as s}, time::Duration};",
            ),
            // L) 纯嵌套无关子模块
            (
                "use tokio::{sync::{Mutex, RwLock}, time::{Duration}}",
                "use tokio::{sync::{Mutex, RwLock}, time::{Duration}};",
            ),
            // M) 相似但不匹配的标识符（前缀不构成 word boundary）
            (
                "use tokio::{task_extras, taskfoo}",
                "use tokio::{task_extras, taskfoo};",
            ),
        ];
        for (tag, src) in must_not_flag {
            // C 组的 "string literal contains #[cfg(test)]" 源串里**确实**
            // 在行 2 有一处真违规，不在截断场景里；对这种掺了真违规的样例
            // 单独断言"行 2 命中、且没有提前截断"。其余样例断言完全无命中。
            if tag == "string literal contains #[cfg(test)]" {
                let hits = scan_violations(src);
                assert_eq!(
                    hits.len(),
                    1,
                    "`{tag}`: string-wrapped marker must not truncate region; expected 1 real hit, got {hits:?}"
                );
                assert_eq!(
                    hits[0].0, 2,
                    "`{tag}`: hit should be at line 2, got {hits:?}"
                );
            } else {
                let hits = scan_violations(src);
                assert!(
                    hits.is_empty(),
                    "scanner should not flag `{tag}` but got {hits:?};\nsrc: {src}"
                );
            }
        }

        // 字符串续行 + 行号回报：Rust 允许 `"...\<LF>..."` / `"...\<CRLF>..."`
        // 让字符串跨物理行。清洗层必须**保留换行字节**，否则下游的
        // `production_region` 切断点和 `line_no` 计算都会漂移。这一组
        // 用"真违规行号"断言清洗器的换行对齐不变量。
        let must_flag_at_line = [
            // 1) 字符串 `\<LF>` 续行，真违规紧跟在其后
            (
                "string literal with `\\<LF>` line continuation",
                "fn f() {\n    let _ = \"ab\\\n cd\";\n    tokio::spawn(x);\n}",
                4usize,
            ),
            // 2) 字符串 `\<CRLF>` 续行，真违规紧跟在其后
            (
                "string literal with `\\<CRLF>` line continuation",
                "fn f() {\n    let _ = \"ab\\\r\n cd\";\n    tokio::spawn(x);\n}",
                4usize,
            ),
            // 3) 连续多次续行，真违规位置远一些
            (
                "multiple `\\<LF>` continuations",
                "let _ = \"a\\\nb\\\nc\";\nfn g() {}\ntokio::spawn(x);\n",
                5usize,
            ),
        ];
        for (tag, src, expected_line) in must_flag_at_line {
            let hits = scan_violations(src);
            assert_eq!(
                hits.len(),
                1,
                "`{tag}`: expected exactly one hit, got {hits:?};\nsrc: {src:?}"
            );
            assert_eq!(
                hits[0].0, expected_line,
                "`{tag}`: expected line {expected_line}, got {hits:?};\nsrc: {src:?}"
            );
        }

        // 字符串续行 + 截断：`#[cfg(test)]` 属性在字符串续行之后若行号
        // 对齐错误，截断会切错位置——这里验证截断点与预期一致：行 4
        // 之后的 `tokio::spawn` 被 cfg(test) 截掉、**不应**出现在命中里。
        let continuation_then_cut =
            "let _ = \"a\\\nb\";\nfn real() {}\n#[cfg(test)]\nmod t { tokio::spawn(x); }\n";
        let hits = scan_violations(continuation_then_cut);
        assert!(
            hits.is_empty(),
            "line-continuation before #[cfg(test)] must not misalign region cut; got {hits:?}"
        );
    }
}
