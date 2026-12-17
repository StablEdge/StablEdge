//! Office 文档（支2b，终端命令 `/doc`）的线上常量：方法名、能力串。由 `office.rs` 用 `#[path]` 挂成
//! 子模块 `names`，不经 `protocol.rs` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明。
//!
//! 不另起错误码：服务层的错误原样透传（`OFFICE_VERSION_FAILED`、`OFFICE_IO_FAILED`、`OFFICE_PATH_DENIED`、
//! `SSH_LOCAL_ONLY_OPERATION`、`FS_OPEN_EXECUTABLE_BLOCKED` 等）；恢复版本的二次确认复用能力管理面的
//! `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`protocol_manage.rs`）。

/// 方法名。
pub(super) mod methods {
    /// 版本列表（能力 `office.read`）：`{path, thread_id?}`。给了 `thread_id` 只列这个作用域（人工保存是
    /// `office-manual`），不给就列同一文件在所有作用域下的版本（同编辑器版本面板），按时间倒序。回 `{items}`，
    /// 每项同图形版 `OfficeVersionRecord`。路径读校验与编辑器打开文件同口径，越界回 `OFFICE_VERSION_FAILED`。
    pub const OFFICE_VERSIONS_LIST: &str = "office.versions.list";
    /// 恢复版本（能力 `office.restore`，写）：`{path, thread_id, version_id, confirm?}`。没带 `confirm: true`
    /// 什么都不做，回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`；带了才过账号写保护和写校验（同编辑器人工保存），
    /// 用版本覆盖原文件，回 `OfficeVersionRestoreResponse`（恢复前的内容另记一份版本，可以再恢复回去）。
    pub const OFFICE_VERSIONS_RESTORE: &str = "office.versions.restore";
    /// 检查文档（能力 `office.read`）：`{path, thread_id?}`，按扩展名分 `.docx` / `.xlsx` / `.pptx`，别的扩展名回
    /// `TUI_BRIDGE_BAD_REQUEST`。只回摘要：`{kind, path, …}`，文字处理是 `paragraphs`（段落数）、`tables`、`images`、
    /// `comments`、`preview`（前几段文字）；表格是 `sheets: [{name, rows, cols}]`；演示是 `slides`（页数）和
    /// `preview: [{index, texts}]`。
    pub const OFFICE_INSPECT: &str = "office.inspect";
    /// 读表格区域（能力 `office.read`）：`{path, range, sheet?, thread_id?}`，`range` 是 A1 写法。回值同 Agent 工具
    /// `read_range`：`{sheetId, sheetName, sheets, range, requested, truncated, rows}`。
    pub const OFFICE_XLSX_READ_RANGE: &str = "office.xlsx.read_range";
    /// 表格只读查询（能力 `office.read`）：`{path, query}`，`query` 同编辑器的会话查询（`kind` 为 `find` /
    /// `readRange` / `stats` / `sheets` 等，字段 camelCase）。宿主开一个临时会话、查一次、关掉（查询失败也关），
    /// 回 `{result, sheets}`；`query` 形状不对回 `TUI_BRIDGE_BAD_REQUEST`。
    pub const OFFICE_XLSX_QUERY: &str = "office.xlsx.query";
    /// 用本机的办公软件打开（能力 `office.read`）：`{path}`。同编辑器「用外部程序打开」：文件要存在、不是可执行文件，
    /// 找到办公套件就用它，找不到交给系统默认程序。回 `{opened: true, app: {id, label}}`；远程项目里的文件回
    /// `SSH_LOCAL_ONLY_OPERATION`。
    pub const OFFICE_OPEN_EXTERNAL: &str = "office.open_external";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/doc`，`office.restore` 另管 `/doc restore`。
/// 字面值与 tui `protocol/host_info.rs` 逐字一致。
pub(super) const CAPABILITIES: [&str; 2] = ["office.read", "office.restore"];
