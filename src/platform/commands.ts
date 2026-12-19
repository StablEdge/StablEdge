/**
 * Tauri command 名的前端常量字典。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：Tauri command 命名规范 `<domain>_<action>`，宿主一次定义，前端引用。
 * - §2.5：业务源码禁止直接写 command 名字面量；`invokeCommand` 的首参必须来自本文件。
 *
 * 新增命令时的规则：
 * - 键名 `UPPER_SNAKE_CASE`，与值对齐，便于 `rg` 双向定位。
 * - 值与宿主 `#[tauri::command]` 函数名严格一致。
 * - 迁移期保留的 `#[deprecated]` shim 命令也在此登记，并加 `@deprecated` JSDoc；
 *   清理时删除 key 即可，调用方 TS 报错指向最后引用点。
 */
export const CMD = {
  // ---- app_info 域 ----
  /** dev-only：把前端诊断日志桥接到宿主 tracing，便于在 tauri dev 终端观察。 */
  APP_DEV_LOG: "app_dev_log",
  /** 前端 logger.warn / error 批量落盘到 host.log（行首 `[frontend]`）。 */
  APP_FRONTEND_LOG: "app_frontend_log",

  // ---- ui_pref（P1-1 示范域） ----
  UI_PREF_GET: "ui_pref_get",
  UI_PREF_SET: "ui_pref_set",
  UI_PREF_LIST: "ui_pref_list",
  UI_FONT_IMPORT: "ui_font_import",
  UI_FONT_LOAD: "ui_font_load",
  // ---- ui_theme（0.4.6 用户主题 `.sdt`；登录页主题是设备级，登录前可读） ----
  UI_THEME_INSPECT: "ui_theme_inspect",
  UI_THEME_IMPORT: "ui_theme_import",
  UI_THEME_IMPORT_CANCEL: "ui_theme_import_cancel",
  UI_THEME_LIST: "ui_theme_list",
  UI_THEME_LOAD: "ui_theme_load",
  UI_THEME_ASSET_READ: "ui_theme_asset_read",
  UI_THEME_APPLY: "ui_theme_apply",
  UI_THEME_REVERT: "ui_theme_revert",
  UI_THEME_RESET: "ui_theme_reset",
  UI_THEME_EXPORT: "ui_theme_export",
  UI_THEME_DELETE: "ui_theme_delete",
  UI_THEME_WINDOW_ICON_APPLY: "ui_theme_window_icon_apply",
  UI_LOGIN_THEME_GET: "ui_login_theme_get",
  UI_LOGIN_THEME_ASSET_READ: "ui_login_theme_asset_read",
  UI_LOGIN_THEME_SET: "ui_login_theme_set",
  UI_LOGIN_THEME_RESET: "ui_login_theme_reset",
  UI_LOGIN_THEME_STATE: "ui_login_theme_state",
  /** 联网调研总开关（Host prefs，默认开）。 */
  WEB_RESEARCH_PREFS_GET: "web_research_prefs_get",
  WEB_RESEARCH_PREFS_SET: "web_research_prefs_set",
  /** Windows Skill 沙盒联网 Helper 状态。 */
  SANDBOX_NETWORK_STATUS: "sandbox_network_status",
  /** 安装、修复或移除 Windows Skill 沙盒联网 Helper。 */
  SANDBOX_NETWORK_CONFIGURE: "sandbox_network_configure",

  // ---- tap_data 域：编辑主页配置 + 浏览历史 / 统计 DB ----
  TAP_CONFIG_GET: "tap_config_get",
  TAP_CONFIG_SAVE: "tap_config_save",
  BROWSER_HISTORY_LIST: "browser_history_list",
  BROWSER_HISTORY_RECORD: "browser_history_record",
  BROWSER_HISTORY_CLEAR: "browser_history_clear",
  BROWSER_VISIT_STATS_LIST: "browser_visit_stats_list",
  /** 清除内嵌浏览器缓存 / Cookie（历史记录清除走 `BROWSER_HISTORY_CLEAR`）。 */
  BROWSER_DATA_CLEAR: "browser_data_clear",

  // ---- agent_browser_settings 域：agent 独立浏览器（登录态共享开关 + 引擎状态） ----
  AGENT_BROWSER_SETTINGS_GET: "agent_browser_settings_get",
  AGENT_BROWSER_SETTINGS_SET: "agent_browser_settings_set",
  AGENT_BROWSER_LOGIN_CHOICES_CLEAR: "agent_browser_login_choices_clear",

  // ---- browser_identity 域：多身份 Cookie 隔离 ----
  BROWSER_IDENTITY_LIST: "browser_identity_list",
  BROWSER_IDENTITY_CREATE: "browser_identity_create",
  BROWSER_IDENTITY_RENAME: "browser_identity_rename",
  BROWSER_IDENTITY_DELETE: "browser_identity_delete",
  BROWSER_LEGACY_PROFILE_STATUS: "browser_legacy_profile_status",
  BROWSER_LEGACY_PROFILE_CHOOSE: "browser_legacy_profile_choose",

  // ---- browser_credential 域：密码保管箱 ----
  BROWSER_CREDENTIAL_LIST: "browser_credential_list",
  BROWSER_CREDENTIAL_UPSERT: "browser_credential_upsert",
  BROWSER_CREDENTIAL_DELETE: "browser_credential_delete",
  BROWSER_CREDENTIAL_FIND_FOR_DOMAIN: "browser_credential_find_for_domain",
  BROWSER_CREDENTIAL_AUTOFILL: "browser_credential_autofill",

  // ---- auth 域（P1-1b 第 1 步） ----
  /** 读取本机 `device_id`。 */
  AUTH_GET_DEVICE_ID: "auth_get_device_id",
  AUTH_GET_ACTIVE_IDENTITY: "auth_get_active_identity",
  AUTH_GET_SCOPE_TOKEN: "auth_get_scope_token",
  /** 读取宿主内置 Security Gateway 本地监听端口。 */
  AUTH_GET_GATEWAY_PORT: "auth_get_gateway_port",

  // ---- auth session 域（P2-4 凭据迁出 localStorage） ----
  /** 将登录会话写入 OS keyring（整份 JSON 单键存储）。 */
  AUTH_SAVE_SESSION: "auth_save_session",
  /** 从 OS keyring 读取登录会话。 */
  AUTH_LOAD_SESSION: "auth_load_session",
  /** 清除 OS keyring 中该用户名下所有 session slot。 */
  AUTH_CLEAR_SESSION: "auth_clear_session",
  /** 持久化后端账号身份，返回是否需要重启切换数据目录。 */
  AUTH_SET_ACTIVE_IDENTITY: "auth_set_active_identity",
  /** 在当前 Host 进程中应用已持久化账号身份。 */
  AUTH_APPLY_ACTIVE_IDENTITY: "auth_apply_active_identity",
  /** 清除账号身份并切回设备默认作用域。 */
  AUTH_CLEAR_ACTIVE_IDENTITY: "auth_clear_active_identity",

  // ---- credential 域（宿主权威凭据 broker） ----
  // 交互式登录仍在前端，但登录一旦成功就把整份会话移交宿主：refresh token 只在宿主进程、token 轮转只发生在那里，
  // 前端与 Sidecar 只能"申请一份当前有效的凭据"（多副本对齐窗口正是流式偶发 401 的来源）。
  /** 经宿主转发 login / change_password / logout，宿主代带受信设备凭证（Q-104），响应已剔除凭证。 */
  CREDENTIAL_DEVICE_TRUST_OP: "credential_device_trust_op",
  CREDENTIAL_INVITE_OP: "credential_invite_op", // 登录页没有企业时用邀请码查邀请 / 加入（支5c），宿主核心与终端版共用
  /** 把登录得到的完整会话移交宿主，宿主从此独占 refresh / switch_company。 */
  CREDENTIAL_SESSION_INSTALL: "credential_session_install",
  /** 撤销当前会话并取消其名下所有在跑的 Agent 流。 */
  CREDENTIAL_SESSION_REVOKE: "credential_session_revoke",
  /** 在宿主侧切换企业上下文（前端没有 refresh token，无法自己完成）。 */
  CREDENTIAL_COMPANY_SWITCH: "credential_company_switch",
  /** 读取当前凭据会话的展示状态。 */
  CREDENTIAL_SESSION_GET: "credential_session_get",
  /** 强制 refresh 一次并按响应重判 mustChangePassword（Q-91 改密后重新检查）；契约在 credentialCommands.ts。 */
  CREDENTIAL_SESSION_REFRESH: "credential_session_refresh",
  /** 取一份满足最小 TTL 的凭据，供前端自己的 REST 调用使用。 */
  CREDENTIAL_TOKEN_ENSURE: "credential_token_ensure",
  /** 受控重启应用，使新账号的数据作用域生效。 */
  APP_RELAUNCH: "app_relaunch",

  // ---- window 域（P1-1b 第 2 步） ----
  /** 进入原生窗口拖拽（用于自定义标题栏）。 */
  WINDOW_START_DRAGGING: "window_start_dragging",
  /** 最小化当前窗口。 */
  WINDOW_MINIMIZE: "window_minimize",
  /** 切换最大化；返回切换**后**的最大化状态。 */
  WINDOW_TOGGLE_MAXIMIZE: "window_toggle_maximize",
  /** 查询当前窗口是否已最大化。 */
  WINDOW_IS_MAXIMIZED: "window_is_maximized",
  /** 关闭当前窗口。 */
  WINDOW_CLOSE: "window_close",
  /** 创建（或按需重建）常驻托盘图标：启动 / 语言切换时调用，保证右下角始终可右键退出。 */
  WINDOW_ENSURE_TRAY: "window_ensure_tray",
  /** 把主窗口隐藏到系统托盘（关闭行为 = 最小化到托盘）。菜单文案由前端按当前语言传入。 */
  WINDOW_HIDE_TO_TRAY: "window_hide_to_tray",
  /**
   * macOS 专用：确保系统菜单栏常驻 SE 托盘图标存在（幂等）。左键切换主窗口
   * 显隐，右键菜单 显示/退出。菜单文案由前端按当前语言传入。非 macOS 为 no-op。
   * 弱类型命令（不进 specta 强类型链），经 `invokeCommand<void>` 调用。
   */
  WINDOW_MACOS_ENSURE_TRAY: "window_macos_ensure_tray",
  /**
   * macOS 专用：菜单栏托盘里的「合盖继续工作」勾选项 + 状态行（保护清单 §47）。
   * `label` 空 = 不显示。弱类型命令，经 `invokeCommand<void>` 调用。
   */
  WINDOW_MACOS_TRAY_LID: "window_macos_tray_lid",
  /** 退出整个应用（关闭行为 = 直接退出）。 */
  APP_EXIT: "app_exit",
  /** 回话托盘「退出」请求（`tray_exit_requested`）：waiting / exit / cancel。 */
  WINDOW_TRAY_EXIT_RESPOND: "window_tray_exit_respond",
  /** 锁定当前窗口为固定尺寸且禁止用户 resize（登录页场景）。 */
  WINDOW_LOCK_SIZE: "window_lock_size",
  /** 解除 `WINDOW_LOCK_SIZE` 的锁定并恢复 resizable。 */
  WINDOW_UNLOCK_SIZE: "window_unlock_size",
  /**
   * 按 App 主题刷新主窗口系统级毛玻璃背景（Win11 Mica / Win10 Acrylic / macOS Vibrancy）。
   * 返回原生效果、系统前提和失败原因，见 docs/窗口磨砂背景方案.md。
   */
  WINDOW_SET_BACKDROP: "window_set_backdrop",
  /**
   * 查询当前窗口的 OS 原生主题（`"light"` / `"dark"`），替代不可靠的 `matchMedia`。
   * 持续感知系统主题切换见 `EVENT.HOST.SYSTEM_THEME_CHANGED`。
   */
  WINDOW_GET_SYSTEM_THEME: "window_get_system_theme",
  /**
   * macOS 专用：下发 App 主题设置（system / light / dark）与「窗口背景」档位
   * （clear / soft / solid），宿主据此设 `NSWindow.appearance` 并决定是否套 vibrancy。
   * 非 macOS 为 no-op。弱类型命令（不进 specta 强类型链），经 `invokeCommand<void>` 调用。
   */
  WINDOW_MACOS_SET_APPEARANCE: "window_macos_set_appearance",
  THREAD_OPEN_IN_NEW_WINDOW: "thread_open_in_new_window",
  THREAD_FOCUS_OWNER_WINDOW: "thread_focus_owner_window",
  WINDOW_THREADS_SYNC: "window_threads_sync",
  WINDOW_THREAD_OWNERS: "window_thread_owners",
  WINDOW_BOOT_THREAD: "window_boot_thread",

  // ---- window_form 域（岛化：主窗口在工作区 / 桌面岛之间变形） ----
  /** 切换形态：`island` 缩成置顶小球并记住工作区几何，`workspace` 原样还原。返回快照。 */
  WINDOW_SET_FORM: "window_set_form",
  /** 岛形态下 orb ↔ capsule；以小球右下角为锚点向左上生长并夹紧到显示器工作区。 */
  WINDOW_SET_ISLAND_LAYOUT: "window_set_island_layout",
  WINDOW_SET_ISLAND_BACKDROP: "window_set_island_backdrop",
  /** 读取形态快照（拖拽结束后拿最新锚点持久化）。 */
  WINDOW_GET_FORM: "window_get_form",

  // ---- fs 域（P1-1b 第 5 步建立 + 第 7 步追加 `fs_stat` / `fs_read_image_thumbnail`） ----
  /** 以 UTF-8 覆盖写方式把文本写入指定路径。 */
  FS_WRITE_TEXT: "fs_write_text",
  /** 读取 UTF-8 文本文件内容。 */
  FS_READ_TEXT: "fs_read_text",
  /** 只读文本文件开头至多 `maxBytes` 字节（宿主钳到 4 MB），返回是否截断与总大小。 */
  FS_READ_TEXT_HEAD: "fs_read_text_head",
  /** 读取本地文件并返回 `data:<mime>;base64,<data>` 形式的 Data URL。 */
  FS_READ_AS_DATA_URL: "fs_read_as_data_url",

  // ---- office 域：本地 Office 二进制处理 ----
  /** 创建合法空白 PPTX 文件。 */
  OFFICE_CREATE_PPTX: "office_create_pptx",
  /** 读取 DOCX 版式模型，供编辑区渲染与 Agent/调试使用。 */
  OFFICE_DOCX_INSPECT: "office_docx_inspect",
  OFFICE_DOCX_UNPROTECTED_COPY: "office_docx_unprotected_copy",
  /** 保存 XLSX：ChangeSet 经 Host 管理的 office-worker 写回二进制。 */
  OFFICE_SAVE_XLSX: "office_save_xlsx",
  /** 人工保存 PPTX：编辑器 ChangeSet 写回原文件，不进待审改动，在 office-manual 作用域记版本。 */
  OFFICE_SAVE_PPTX: "office_save_pptx",
  /** 人工保存 DOCX：同 OFFICE_SAVE_PPTX。 */
  OFFICE_SAVE_DOCX: "office_save_docx",
  /** 读取 XLSX 基础工作簿模型，供编辑区渲染。 */
  OFFICE_XLSX_INSPECT: "office_xlsx_inspect",
  /**
   * Excel Canvas 会话（附录 A.1）：OPEN 打开或原地换底稿；LAYOUT 行高列宽、合并、冻结、筛选等布局；
   * READ_BLOCKS 按块取格（≤8 块）；QUERY 只读查询；EDIT 编辑 op 写草稿并重算；CLOSE 关闭（会话没了也算成功）。
   */
  OFFICE_XLSX_OPEN: "office_xlsx_open",
  OFFICE_XLSX_LAYOUT: "office_xlsx_layout",
  OFFICE_XLSX_READ_BLOCKS: "office_xlsx_read_blocks",
  OFFICE_XLSX_QUERY: "office_xlsx_query",
  OFFICE_XLSX_EDIT: "office_xlsx_edit",
  OFFICE_XLSX_CLOSE: "office_xlsx_close",
  /** 探测本机首选 Office 外部应用（WPS > Microsoft Office > LibreOffice）。 */
  OFFICE_PREFERRED_EXTERNAL_APP: "office_preferred_external_app",
  /** 使用首选 Office 外部应用打开文件，找不到时回落系统默认应用。 */
  OFFICE_OPEN_EXTERNAL: "office_open_external",

  /** 读取文件的 `size` / `is_file` 元信息。 */
  FS_STAT: "fs_stat",
  /** 列出目录直接子项（目录优先、名称升序），供文件树逐层懒加载。 */
  FS_LIST_DIR: "fs_list_dir",
  /** 用新的根列表替换本窗口的项目文件监听（空数组 = 停止），变化经 `fs_watch_changed` 推送。 */
  FS_WATCH_TRACK_ROOTS: "fs_watch_track_roots",
  /** 用系统默认程序打开文件 / 目录。 */
  FS_OPEN_PATH: "fs_open_path",
  /** 用系统默认浏览器打开本地文件。 */
  FS_OPEN_IN_BROWSER: "fs_open_in_browser",
  /** 在系统文件管理器中定位并选中条目。 */
  FS_REVEAL_IN_EXPLORER: "fs_reveal_in_explorer",
  /** 探测本机已安装的外部编辑器（VS Code / Cursor / PyCharm 等）。 */
  FS_LIST_EXTERNAL_EDITORS: "fs_list_external_editors",
  /** 系统默认浏览器（含图标 data URL），供「在哪里打开」显示真实图标。 */
  FS_DEFAULT_BROWSER: "fs_default_browser",
  /** 读文件 / 文件夹在 shell 里的图标（PNG data URL）。 */
  FS_PATH_ICON: "fs_path_icon",
  /** 系统自带程序（资源管理器 / 终端）的图标。 */
  FS_SYSTEM_APP_ICON: "fs_system_app_icon",
  /** 用指定外部编辑器打开文件并定位到行。 */
  FS_OPEN_IN_EXTERNAL_EDITOR: "fs_open_in_external_editor",
  /** 列出能打开该类文件的程序（token 由宿主签发）。 */
  FS_LIST_OPEN_HANDLERS: "fs_list_open_handlers",
  /** 用候选程序 token 打开文件。 */
  FS_OPEN_WITH_HANDLER: "fs_open_with_handler",
  /** 弹系统「打开方式」选择框，返回是否已打开。 */
  FS_OPEN_WITH_DIALOG: "fs_open_with_dialog",
  /** 下载（或复用）云盘对象到本机缓存并按动作打开。 */
  CLOUD_OPEN_CACHED: "cloud_open_cached",
  /** 取消云盘下载。 */
  CLOUD_OPEN_CANCEL: "cloud_open_cancel",
  /** 下载云盘文件到用户选的位置（下载 / 另存为），契约见 `cloudDriveCommands.ts`。 */
  CLOUD_DRIVE_DOWNLOAD: "cloud_drive_download",
  /** 本机文件上传到云盘目录，或替换云盘文件内容（宿主读文件、8 MiB 分片，上限 5 GiB）。 */
  CLOUD_DRIVE_UPLOAD: "cloud_drive_upload",
  /** 新建空文件（已存在报错）。 */
  FS_CREATE_FILE: "fs_create_file",
  /** 新建目录（已存在报错）。 */
  FS_CREATE_DIR: "fs_create_dir",
  /** 重命名 / 移动（目标已存在报错）。 */
  FS_RENAME: "fs_rename",
  /** 删除文件或目录（目录递归）。 */
  FS_DELETE: "fs_delete",
  /** 复制文件 / 目录到目标目录，冲突自动去重，返回最终路径。 */
  FS_COPY_PATH: "fs_copy_path",
  /** 联调成员间流式复制文件/目录，并通过宿主事件报告字节进度。 */
  FS_TRANSFER_PATHS: "fs_transfer_paths",
  /** 把 SSH 远程工作区里的条目下载到本机；目标目录由宿主弹选择框，取消返回 null。 */
  FS_DOWNLOAD_REMOTE: "fs_download_remote",
  /** 把文件 / 目录写入系统剪贴板的文件列表格式，供外部应用粘贴。 */
  FS_COPY_TO_CLIPBOARD: "fs_copy_to_clipboard",
  FS_CLIPBOARD_FILE_PATHS: "fs_clipboard_file_paths",
  /** 读图片缩略图 base64 Data URL；非图片 / 读失败 / >10 MB 返回空串（best-effort），不抛错。 */
  FS_READ_IMAGE_THUMBNAIL: "fs_read_image_thumbnail",

  // ---- chat_attachment 域（P1-1b 第 7 步：对话输入附件能力，落地 `{thread_id}/in/`） ----
  // 命令命名按"域是能力而非文件"原则：`chat_attachment_*` 表达"对话**输入**
  // 附件"能力（与 `agent_output_*` 的"agent **产出**文件"形成对偶），与源
  // 码文件名 `file_manager.rs` 解耦——物理文件拆分归 P7。
  /** 把本地文件拷贝到会话附件目录 `{thread_id}/in/` 并追加到 manifest。 */
  CHAT_ATTACHMENT_COPY_LOCAL: "chat_attachment_copy_local",
  /** 保存粘贴的图片（base64 编码）到会话附件目录并追加到 manifest。 */
  CHAT_ATTACHMENT_SAVE_PASTE: "chat_attachment_save_paste",
  /** 微信 / Outlook 等复制的虚拟文件（剪贴板里没有 CF_HDROP 路径）由宿主读出存进 `{thread_id}/in/`；
   * 读不出时前端提示改用拖入（0010）。结果形状待 codegen，过渡封装见 `virtualFilePaste.ts`。 */
  CHAT_ATTACHMENT_PASTE_VIRTUAL_FILES: "chat_attachment_paste_virtual_files",

  // ---- agent_output 域（P1-1b 第 7 步：agent 产出文件能力，落地 `{thread_id}/out/`） ----
  /** 列出指定 thread 的所有 agent 产出文件（按 `created_at` 正序）。 */
  AGENT_OUTPUT_LIST: "agent_output_list",
  /** 全用户最终产物按时间游标倒序分页。 */
  AGENT_OUTPUT_LIST_RECENT: "agent_output_list_recent",
  /** 把产物历史路径解析成编辑工作区可用的绝对路径。 */
  AGENT_OUTPUT_RESOLVE: "agent_output_resolve",
  /** 用系统默认应用打开指定 agent 产出文件。 */
  AGENT_OUTPUT_OPEN: "agent_output_open",
  /** 打开指定 agent 产出文件所在文件夹。 */
  AGENT_OUTPUT_REVEAL: "agent_output_reveal",
  /** 把 agent 产出文件另存到用户选择的本地路径。 */
  AGENT_OUTPUT_SAVE_AS: "agent_output_save_as",
  /** 按 `output_retention_days` 清理历史 `out/` 日期子目录。 */
  AGENT_OUTPUT_DELETE: "agent_output_delete",
  AGENT_OUTPUT_CLEANUP: "agent_output_cleanup",

  // ---- media 域（媒体查看器：另存副本、写 PNG；契约见 `mediaCommands.ts`） ----
  /** 把本地媒体文件复制到用户选的路径（不覆盖源文件）。 */
  MEDIA_SAVE_COPY: "media_save_copy",
  /** 把 PNG 写到用户选的路径或对话附件目录。 */
  MEDIA_WRITE_IMAGE: "media_write_image",

  // ---- skill_db 域（P1-1b 第 8 步：skill 本地注册表能力） ----
  // 域名按"能力而非文件"取：`skill_db_*` 表达"skill 本地注册表读写"，JSON +
  // 文件锁只是实现细节；与下一步 `skills_sync.rs` 的 `skill_sync_*`（网络同步
  // / sidecar 联动）清晰正交。错误 code 采用域级单 `SKILL_DB_OP_FAILED`（见 `errorCodes.ts`）。
  /** 列出本地 skill 注册表全部条目（按"内置优先 + 名字字典序"排序）。 */
  SKILL_DB_LIST: "skill_db_list",
  /** 打开 / 关闭指定 skill 的 `enabled` 标记。 */
  SKILL_DB_TOGGLE: "skill_db_toggle",
  /** 累加使用计数并刷新 `last_used_at`（对话结束后前端按本轮技能名调用）。 */
  SKILL_DB_RECORD_USAGE: "skill_db_record_usage",
  /** 一次短事务累加多个 skill 的使用计数（本轮 `skills_used` 整批写入）。 */
  SKILL_DB_RECORD_USAGE_BATCH: "skill_db_record_usage_batch",
  /** 设置 skill 的用户自定义显示名（`custom_name`），空串等价清除。 */
  SKILL_DB_SET_CUSTOM_NAME: "skill_db_set_custom_name",

  // ---- skill_sync 域（P1-1b 第 9 步：skill 同步能力） ----
  // `skills_sync.rs` 按"域是能力而非文件"原则切分为两个正交 IPC 域：
  // `skill_sync_*` 负责**与后端 manifest / sidecar 的状态对齐**；
  // `skill_marketplace_*` 负责**市场单体交易**。两者共用同一 Rust 文件，
  // 但错误码、契约、命名完全独立——错误 code 分别为 `SKILL_SYNC_OP_FAILED`
  // / `SKILL_MARKETPLACE_OP_FAILED`（见 `errorCodes.ts`）。

  /**
   * 跑一轮完整的 skill 注册表同步：拉后端 `installed` manifest → 下载缺失
   * 包 → 合并到本地 `skill_registry` 表（`user.db`）→ 清理"已从远端下线"
   * 的 marketplace 孤儿条目。
   *
   * **离线兜底语义**：`backend_credentials` 缺失 / HTTP 失败 / 非 2xx 时
   * 返回 `Ok({ offline: true, ... })`——这是产品层的**正常路径**（前端
   * 显示离线横幅），不是错误。`SKILL_SYNC_OP_FAILED` 仅保留给"已过网络
   * 层但链路中段失败"的场景（JSON 解析坏 / 本地目录创建失败等）。
   */
  SKILL_SYNC_NOW: "skill_sync_now",
  /**
   * 从本机 sidecar 的 `/api/v1/skills/` 端点把 skill 列表合并到本地
   * `skill_registry` 表（`user.db`）；返回本轮实际 upsert 成功的条数。
   *
   * 与 `skill_sync_now` 的区别：本命令是**单向 local ← sidecar** 补齐，
   * 不触碰远端 marketplace、不清理孤儿条目；用于"本地安装技能后 / agent
   * stream 完成后"快速把新 skill 同步进注册表。
   */
  SKILL_SYNC_FROM_SIDECAR: "skill_sync_from_sidecar",
  // ---- skill_enterprise 域（UB api/11 目录-安装-同步；sealed 条目 metadata-only） ----
  /** 全量拉取 UB 企业目录并落本地表，返回带安装状态的条目。 */
  SKILL_ENTERPRISE_CATALOG: "skill_enterprise_catalog",
  /** 增量同步（changed/removed/对账）并推 managed 集合到 sidecar。 */
  SKILL_ENTERPRISE_SYNC: "skill_enterprise_sync",
  /** 本设备已安装且未 removed 的企业条目。 */
  SKILL_ENTERPRISE_INSTALLED: "skill_enterprise_installed",
  /** 安装企业 Skill（sealed 为 metadata-only；readable 本轮不落包）。 */
  SKILL_ENTERPRISE_INSTALL: "skill_enterprise_install",
  /** 卸载企业 Skill 安装记录。 */
  SKILL_ENTERPRISE_UNINSTALL: "skill_enterprise_uninstall",
  /** 修改安装的更新策略（auto/manual/pinned）。 */
  SKILL_ENTERPRISE_SET_UPDATE_POLICY: "skill_enterprise_set_update_policy",
  /** 阶段 D：立刻跑一轮本机非内置 Skill 清单对账（登记 / 版本追加 / 启用状态 / 删除）。 */
  SKILL_ENTERPRISE_INVENTORY_SYNC: "skill_enterprise_inventory_sync",
  /** 阶段 D：只读本机登记表（不访问 UB），本地 Skill 列表据此渲染"已发布"标记。 */
  SKILL_ENTERPRISE_REGISTRATIONS: "skill_enterprise_registrations",
  /** 阶段 D：发布 / 收回本机 Skill（UB `PATCH /skills/{id}` 改 publish_level）。 */
  SKILL_ENTERPRISE_PUBLISH: "skill_enterprise_publish",
  /** 用户确认后删除企业 Skill（UB `cascade=true`，所有成员一并卸载）并删本地登记行。 */
  SKILL_ENTERPRISE_DELETE: "skill_enterprise_delete",
  /** 仅解除本机关联：删本地登记行，UB 记录保留。 */
  SKILL_ENTERPRISE_DETACH: "skill_enterprise_detach",

  // ---- skill_install 域（统一 preview / commit 两阶段安装事务） ----
  SKILL_INSTALL_CONTEXT: "skill_install_context",
  SKILL_INSTALL_PREVIEW: "skill_install_preview",
  SKILL_INSTALL_COMMIT: "skill_install_commit",
  SKILL_INSTALL_UNINSTALL: "skill_install_uninstall",
  SKILL_INSTALL_RESCAN: "skill_install_rescan",
  SKILL_INSTALL_COMMIT_MANY: "skill_install_commit_many",
  SKILL_BUNDLE_LIST: "skill_bundle_list",
  SKILL_BUNDLE_SET_ENABLED: "skill_bundle_set_enabled",
  SKILL_BUNDLE_UNINSTALL: "skill_bundle_uninstall",
  SKILL_BUNDLE_CREATE: "skill_bundle_create",
  SKILL_BUNDLE_ADD_MEMBERS: "skill_bundle_add_members",
  SKILL_BUNDLE_RENAME: "skill_bundle_rename",
  SKILL_BUNDLE_REMOVE_MEMBERS: "skill_bundle_remove_members",
  SKILL_BUNDLE_DISSOLVE: "skill_bundle_dissolve",

  // ---- power_pack 域（0.4.5 功力包：点名清单增删改查与导入导出，user.db v68） ----
  POWER_PACK_LIST: "power_pack_list",
  POWER_PACK_SAVE: "power_pack_save",
  POWER_PACK_SET_PINNED: "power_pack_set_pinned",
  POWER_PACK_DELETE: "power_pack_delete",
  POWER_PACK_DUPLICATE: "power_pack_duplicate",
  POWER_PACK_EXPORT_BUILD: "power_pack_export_build",
  POWER_PACK_IMPORT_PREVIEW: "power_pack_import_preview",
  POWER_PACK_IMPORT_COMMIT: "power_pack_import_commit",

  // ---- skill_marketplace 域（P1-1b 第 9 步：skill 市场交易能力） ----
  /** 分页浏览远端 skill marketplace，可选关键字 / 分类过滤。 */
  SKILL_MARKETPLACE_BROWSE: "skill_marketplace_browse",
  /**
   * 从远端 marketplace 安装指定 uid 的 skill：POST `/install` → 下载 zip
   * → 解压到 `skills/user/<slug>/` → upsert 本地注册表。返回后端原始响应
   * （含 `synced_hash` 等）透传；当前前端未消费任何字段，保留为未来"安装
   * 后立即渲染版本信息"预留空间。
   */
  SKILL_MARKETPLACE_INSTALL: "skill_marketplace_install",
  /**
   * 从远端 marketplace 卸载指定 uid 的 skill：DELETE `/install/:uid` →
   * 本地 `skill_registry` 表去除条目 → 物理删除 `skills/user/<slug>/` 目录。
   *
   * **幂等语义**：远端 404 被吸收为"已卸载"继续本地清理；其它 4xx / 5xx
   * 短路为 `Err(SKILL_MARKETPLACE_OP_FAILED)`。本地注册表回写失败**必须
   * 上抛**，否则会出现"UI 删了下次 load 又回来"的幽灵条目。
   */
  SKILL_MARKETPLACE_UNINSTALL: "skill_marketplace_uninstall",

  // ---- skill_thirdparty 域（skills.sh 第三方库通道） ----
  /** 查询 skills.sh 第三方库通道是否已由用户手动安装 / 启用。 */
  SKILL_THIRDPARTY_PROVIDER_STATUS: "skill_thirdparty_provider_status",
  /** 安装 / 启用 skills.sh 通道；不预装任何 skill，仅解锁搜索与单项安装。 */
  SKILL_THIRDPARTY_PROVIDER_INSTALL: "skill_thirdparty_provider_install",
  /** 卸载 skills.sh 通道，并清理通过该通道安装的第三方 skills。 */
  SKILL_THIRDPARTY_PROVIDER_UNINSTALL: "skill_thirdparty_provider_uninstall",
  /** 调用 skills.sh 目录 API 搜索第三方 skill；要求通道已安装。 */
  SKILL_THIRDPARTY_SEARCH: "skill_thirdparty_search",
  /**
   * 从 skills.sh 搜索结果安装一个 skill：输入 `source`（owner/repo）+
   * `skillName`（搜索结果 id/name），下载仓库并抽取匹配的 SKILL.md 到
   * `skills/user/<name>/`，写入 `skill_registry`（`source = "thirdparty"`）。
   */
  SKILL_THIRDPARTY_INSTALL: "skill_thirdparty_install",
  /** 卸载一个第三方 skill：仅接受 `source = "thirdparty"` 的行，委托统一卸载服务（目录边界校验 + 隔离区回滚 + 注册表事件）；目录已不存在时只清注册表。 */
  SKILL_THIRDPARTY_UNINSTALL: "skill_thirdparty_uninstall",

  // ---- storage 域（P1-1b 第 10 步：user_root 级配置与存储概览） ----
  //
  // `storage.rs` 按"域是能力而非文件"原则切分为两个正交 IPC 域：
  // `storage_*` 负责 `user_root` 层的用户配置 + 存储占用概览；`thread_*`
  // 负责 `conversations/<thread_id>/` 容器生命周期。两域共用同一 Rust 文
  // 件，但错误 code 分离（`STORAGE_OP_FAILED` / `THREAD_OP_FAILED`，见
  // `errorCodes.ts`），契约独立演进。
  /** 读取当前 `UserConfig` 快照。 */
  STORAGE_USER_CONFIG_GET: "storage_user_config_get",
  /** 写入 `UserConfig`；成功后宿主异步推送 scope 到 sidecar（不影响返回）。 */
  STORAGE_USER_CONFIG_SAVE: "storage_user_config_save",
  /** 递归统计任意 path 的 size / 文件数；路径不存在时返回 `{0, 0}`（产品语义：未产生数据 = 0，不报错）。 */
  STORAGE_DIRECTORY_SIZE: "storage_directory_size",
  /** `user_root` 整体 size + `conversations/` 条目数概览。 */
  STORAGE_OVERVIEW: "storage_overview",
  /**
   * 知识库 / 插件数据目录迁移（主体 `admin_core::migrate`，终端 `storage.locations.migrate` 共用）：
   * 目标必须为空或不存在；有对话在跑时拒绝；复制核对 → 写配置 → 旧目录收尾（知识库改名成
   * `<旧目录>.stabledge-bak-<时间>` 备份，插件数据删掉）。
   *
   * - 写配置之前任何一步失败 → `Err(STORAGE_MIGRATE_* / STORAGE_OP_FAILED)`，本次复制的内容撤掉，配置与旧目录不动。
   * - 旧目录收尾失败 → 仍 `Ok`，`old_dir_left` 给出留在原处的旧目录；结果不带文案，前端按字段拼提示。
   */
  STORAGE_MIGRATE: "storage_migrate",
  /** 阿尔法：丢弃旧 JSON 布局并重建 SQLite（`user.db` / `system.db`）。 */
  STORAGE_LAUNCH_INTEGRITY_STATUS: "storage_launch_integrity_status",
  STORAGE_LAUNCH_INTEGRITY_ACKNOWLEDGE: "storage_launch_integrity_acknowledge",

  // ---- workspace 域（真实工作区 / Projects home） ----
  WORKSPACE_GET_STATE: "workspace_get_state",
  WORKSPACE_SET_GLOBAL: "workspace_set_global",
  WORKSPACE_OPEN: "workspace_open",
  WORKSPACE_SET_ACTIVE: "workspace_set_active",
  WORKSPACE_SET_HOME: "workspace_set_home",
  WORKSPACE_REGISTER_EXISTING: "workspace_register_existing",
  WORKSPACE_INTEGRITY_REPORT: "workspace_integrity_report",
  WORKSPACE_RECONCILE_PREVIEW: "workspace_reconcile_preview",
  WORKSPACE_RECONCILE_CONFIRM: "workspace_reconcile_confirm",
  /** 重定位找不到目录的项目（0.4.7）；契约见 `workspaceRelocateCommands.ts`，确认走 RECONCILE_CONFIRM。 */
  WORKSPACE_RELOCATE_PREVIEW: "workspace_relocate_preview",
  /** 注册 SSH 远程项目（远端 `.sd` 标记经 SFTP 写入）并设为激活工作区。 */
  WORKSPACE_REGISTER_REMOTE: "workspace_register_remote",
  /** 创建多项目联调组（kind=composite）并设为激活工作区。 */
  WORKSPACE_CREATE_COMPOSITE: "workspace_create_composite",
  /** 按 position 列出联调组平级成员及职责描述。 */
  WORKSPACE_COMPOSITE_LIST_MEMBERS: "workspace_composite_list_members",
  /** 整体替换联调组成员（增删改与重排走同一条）。 */
  WORKSPACE_COMPOSITE_REPLACE_MEMBERS: "workspace_composite_replace_members",
  /** 检测 local 工作区根与直接子目录中的独立 Git 仓库。 */
  WORKSPACE_DETECT_NESTED_GIT: "workspace_detect_nested_git",
  /** 把 local 工作区原地转换为联调组（uuid 与对话绑定不变）。 */
  WORKSPACE_CONVERT_TO_COMPOSITE: "workspace_convert_to_composite",
  WORKSPACE_RENAME: "workspace_rename",
  WORKSPACE_SET_PINNED: "workspace_set_pinned",
  /** 侧栏拖动排序：按传入的完整 uuid 顺序写顺序值，不改置顶状态。 */
  WORKSPACE_SET_ORDER: "workspace_set_order",
  WORKSPACE_DELETE: "workspace_delete",
  // 项目与对话归档（0.4.7）、删除确认框的子代理对话计数（Q-286-6）：契约见 `archiveCommands.ts`。
  WORKSPACE_SET_ARCHIVED: "workspace_set_archived",
  THREAD_SET_ARCHIVED: "thread_set_archived",
  THREAD_PURGE: "thread_purge",
  THREAD_SUBAGENT_CHILD_COUNT: "thread_subagent_child_count",
  // ---- ssh 域（SSH 远程项目：连接配置 + TOFU 指纹 + 远端目录浏览） ----
  /** 列出当前用户全部 SSH 连接配置（不含凭据；`has_secret` 仅指示已配置）。 */
  SSH_PROFILE_LIST: "ssh_profile_list",
  /** 新建 / 更新 SSH 连接配置；`secret`（密码 / passphrase）只进 OS keyring。 */
  SSH_PROFILE_SAVE: "ssh_profile_save",
  /** 删除 SSH 连接配置及其 keyring 凭据。 */
  SSH_PROFILE_DELETE: "ssh_profile_delete",
  /**
   * 单次建连测试。返回 `status: "ok" | "unknown_host" | "host_key_mismatch"`；
   * 后两者携带 `fingerprint` / `key_type` 供指纹确认弹窗；认证失败等其它
   * 失败走 `SSH_AUTH_FAILED` 等错误码（见 `errorCodes.ts`）。
   */
  SSH_TEST_CONNECTION: "ssh_test_connection",
  /** 使用未保存表单参数建连测试；成功前不写入 profile 或 keyring。 */
  SSH_TEST_CONNECTION_DRAFT: "ssh_test_connection_draft",
  /** 用户确认主机指纹后写入信任记录（TOFU；指纹变更确认走同一命令覆盖）。 */
  SSH_TRUST_HOST: "ssh_trust_host",
  /** 浏览远端目录（新建远程项目时选择项目根路径）。 */
  SSH_LIST_REMOTE_DIR: "ssh_list_remote_dir",

  // ---- terminal 域（工作区常驻 terminal session：agent + 用户两类） ----
  /** 列出全部 terminal session（含 agent 创建与用户创建的）。 */
  TERMINAL_LIST: "terminal_list",
  /** 用户手动新建一个常驻 terminal session。 */
  TERMINAL_CREATE: "terminal_create",
  /** 读取某个 session 的状态与最近输出（面板轮询用）。 */
  TERMINAL_READ: "terminal_read",
  /** 读取从 cursor 起的原始字节增量（base64），供 xterm.js 渲染。 */
  TERMINAL_READ_CHUNK: "terminal_read_chunk",
  /** 读取 agent oneshot 命令执行期间的实时输出（按工具调用 id）。 */
  TERMINAL_LIVE_OUTPUT_READ: "terminal_live_output_read",
  /** 同步前端终端尺寸（行/列）到内核 PTY。 */
  TERMINAL_RESIZE: "terminal_resize",
  /** 向 session 写入原始输入。 */
  TERMINAL_WRITE: "terminal_write",
  /** 关闭 session 进程（日志保留）。 */
  TERMINAL_KILL: "terminal_kill",
  /** 结束并移除绑定到某条对话的 Agent 常驻终端（关闭对话标签时）。 */
  TERMINAL_CLOSE_AGENT_THREAD: "terminal_close_agent_thread",
  /** 记录 Shell Integration 确认完成的一条命令。 */
  TERMINAL_HISTORY_RECORD: "terminal_history_record",
  /** 查询当前用户的终端命令历史。 */
  TERMINAL_HISTORY_LIST: "terminal_history_list",
  /** 清空全部或指定 Shell 的命令历史。 */
  TERMINAL_HISTORY_CLEAR: "terminal_history_clear",

  // ---- voice_input 域（输入框听写：宿主录音，转写经 DAB，结果只填进输入框） ----
  /** 开麦录一段；转写服务不可用时直接报错，不开麦。 */
  VOICE_INPUT_START: "voice_input_start",
  /** 结束录音并提交转写。 */
  VOICE_INPUT_STOP: "voice_input_stop",
  /** 取消录音或放弃等待转写结果。 */
  VOICE_INPUT_CANCEL: "voice_input_cancel",
  VOICE_INPUT_ACTIVITY: "voice_input_activity",
  /** 听写是否可用及不可用原因（不报错）。 */
  VOICE_ASR_CAPABILITY: "voice_asr_capability",
  ME_CORE_STATUS: "me_core_status",
  ME_CORE_RESTART: "me_core_restart",
  ME_CORE_KEY_SET: "me_core_key_set",
  ME_CORE_KEY_DELETE: "me_core_key_delete",
  ME_CORE_CONFIG_REQUEST: "me_core_config_request",
  ME_KEY_ORIGINS_LIST: "me_key_origins_list",
  ME_KEY_ORIGINS_TRUST: "me_key_origins_trust",
  ME_KEY_ORIGINS_UNTRUST: "me_key_origins_untrust",

  // ---- desktop_notification 域（系统通知；Windows 走 WinRT toast，点击卡片聚焦主窗口） ----
  DESKTOP_NOTIFY: "desktop_notify",
  /** 查询系统通知授权状态，不触发授权请求。 */
  DESKTOP_NOTIFICATION_AUTHORIZATION: "desktop_notification_authorization",
  /** 主动请求系统通知授权（macOS 的系统授权框一辈子只弹一次）。 */
  DESKTOP_NOTIFICATION_REQUEST_AUTHORIZATION: "desktop_notification_request_authorization",
  /** 打开系统通知设置面板（深链 scheme 过不了 shell 插件对 JS 侧的 URL 校验）。 */
  DESKTOP_NOTIFICATION_OPEN_SETTINGS: "desktop_notification_open_settings",

  // ---- system_privacy 域（本电脑模式在 macOS 上需要的辅助功能 / 屏幕录制授权） ----
  /** 查询辅助功能 / 屏幕录制授权，不弹系统框。 */
  SYSTEM_PRIVACY_STATUS: "system_privacy_status",
  /** 请求某项授权（辅助功能每次都弹；屏幕录制只首次弹）。 */
  SYSTEM_PRIVACY_REQUEST: "system_privacy_request",
  /** 打开系统设置对应的隐私面板。 */
  SYSTEM_PRIVACY_OPEN_SETTINGS: "system_privacy_open_settings",
  // ---- lid_awake 域（macOS 合盖继续工作，保护清单 §47） ----
  /** 当前状态（内存快照）；非 macOS 恒为 unsupported。 */
  LID_AWAKE_STATUS: "lid_awake_status",
  /** 改设置（只改传入的字段）；打开时顺带登记后台助手。 */
  LID_AWAKE_SET: "lid_awake_set",
  /** 打开「系统设置 › 通用 › 登录项」。 */
  LID_AWAKE_OPEN_LOGIN_ITEMS: "lid_awake_open_login_items",
  /** 关掉功能并注销后台助手。 */
  LID_AWAKE_UNINSTALL: "lid_awake_uninstall",
  // ---- clipboard_image 域（macOS 复制图片，保护清单 §61） ----
  /** 把 PNG（base64 正文）经 NSPasteboard 写进系统剪贴板；非 macOS 返回错误。 */
  CLIPBOARD_WRITE_IMAGE: "clipboard_write_image",
  DESKTOP_NOTIFY_RETRACT: "desktop_notify_retract", // 应用内处理后按 tag / group 撤回（Windows；mac 分支按 UN identifier）
  DESKTOP_NOTIFY_OPEN_OS_SETTINGS: "desktop_notify_open_os_settings", // Windows 与 macOS（mac 分支）有，其它回 false
  DESKTOP_NOTIFY_REPORT_VIEW: "desktop_notify_report_view", // 上报本窗口正展示的对话（判断是否正盯着）
  NOTIFY_POLICY_GET: "notify_policy_get", // 企业通知内容上限（R9），null = 没有上限

  // ---- focus 域（专注模式：锁定应用窗口 / 显示器，宿主按画面变化发 focus_change） ----
  FOCUS_LIST_TARGETS: "focus_list_targets",
  FOCUS_PREVIEW: "focus_preview",
  FOCUS_SNAPSHOT: "focus_snapshot",
  FOCUS_WATCH_START: "focus_watch_start",
  FOCUS_WATCH_STOP: "focus_watch_stop",
  FOCUS_CONFIG_LIST: "focus_config_list",
  FOCUS_CONFIG_PUT: "focus_config_put",
  FOCUS_CONFIG_MOVE: "focus_config_move",
  FOCUS_VERSION_RECORD: "focus_version_record",
  FOCUS_VERSION_LIST: "focus_version_list",
  FOCUS_VERSION_DELETE: "focus_version_delete",
  FOCUS_TERMINAL_WATCH_START: "focus_terminal_watch_start",
  FOCUS_TERMINAL_EXCERPT: "focus_terminal_excerpt",
  FOCUS_TERMINAL_GRANT: "focus_terminal_grant",
  FOCUS_TERMINAL_REVOKE: "focus_terminal_revoke",
  FOCUS_TERMINAL_REVOKE_SHELL: "focus_terminal_revoke_shell",
  FOCUS_REMOTE_BIND: "focus_remote_bind",
  FOCUS_REMOTE_UNBIND: "focus_remote_unbind",
  FOCUS_REMOTE_SEND: "focus_remote_send",
  FOCUS_REMOTE_RECENT_SENDERS: "focus_remote_recent_senders",
  FOCUS_FILE_WATCH_START: "focus_file_watch_start",
  FOCUS_FILE_PEEK: "focus_file_peek",
  // 终端版专注的选择小窗（`focus-picker-*`）自己调：取初始选择、交回选择、取消
  FOCUS_PICK_BOOTSTRAP: "focus_pick_bootstrap",
  FOCUS_PICK_SUBMIT: "focus_pick_submit",
  FOCUS_PICK_CANCEL: "focus_pick_cancel",
  SCREENSHOT_SETTINGS_GET: "screenshot_settings_get",
  SCREENSHOT_SETTINGS_SET: "screenshot_settings_set",
  SCREENSHOT_HOTKEY_SUSPEND: "screenshot_hotkey_suspend",
  SCREENSHOT_START: "screenshot_start",
  SCREENSHOT_RESULT_TAKE: "screenshot_result_take",
  SCREENSHOT_OVERLAY_BOOTSTRAP: "screenshot_overlay_bootstrap",
  SCREENSHOT_OVERLAY_FRAME: "screenshot_overlay_frame",
  SCREENSHOT_OVERLAY_READY: "screenshot_overlay_ready",
  SCREENSHOT_OVERLAY_CLAIM: "screenshot_overlay_claim",
  SCREENSHOT_OVERLAY_COMMIT: "screenshot_overlay_commit",
  SCREENSHOT_OVERLAY_CANCEL: "screenshot_overlay_cancel",

  // ---- team 域（Agent Team 角色库与团队定义，宿主独立 team.db） ----
  TEAM_POLICY_GET: "team_policy_get",
  TEAM_ROLE_LIST: "team_role_list",
  TEAM_ROLE_SAVE: "team_role_save",
  TEAM_ROLE_DELETE: "team_role_delete",
  TEAM_LIST: "team_list",
  TEAM_SAVE: "team_save",
  TEAM_DELETE: "team_delete",
  TEAM_PRESET_SEED_CLAIM: "team_preset_seed_claim",
  TEAM_CONVERSATION_LIST: "team_conversation_list",
  TEAM_CONVERSATION_BIND: "team_conversation_bind",
  TEAM_CONVERSATION_UNBIND: "team_conversation_unbind",
  TEAM_CONVERSATION_SET_WORKSPACE: "team_conversation_set_workspace",
  TEAM_WORKSPACE_CHANGE_LIST: "team_workspace_change_list",
  TEAM_ROLE_MEMORY_LIST: "team_role_memory_list",
  TEAM_ROLE_MEMORY_DELETE: "team_role_memory_delete",
  TEAM_TASK_LIST: "team_task_list",
  TEAM_LEAD_MESSAGE: "team_lead_message",
  TEAM_ROLE_EXPERIENCE_LIST: "team_role_experience_list",
  TEAM_ROLE_EXPERIENCE_DELETE: "team_role_experience_delete",
  TEAM_ROLE_KNOWLEDGE_LIST: "team_role_knowledge_list",
  TEAM_ROLE_KNOWLEDGE_IMPORT: "team_role_knowledge_import",
  TEAM_ROLE_KNOWLEDGE_DELETE: "team_role_knowledge_delete",

  // ---- storage_reset 域（S6 registry-driven current-account Reset） ----
  /** 执行前必须先获取预览，并提交同一作用域 token、plan hash 与确认短语。 */
  STORAGE_RESET_PREVIEW: "storage_reset_preview",
  STORAGE_RESET_CURRENT_USER_DATA: "storage_reset_current_user_data",

  // ---- data_recovery 域（0.4.0 P0-2：跨 identity scope 目录合并对话 / Skill / 任务） ----
  DATA_RECOVERY_SCAN: "data_recovery_scan",
  DATA_RECOVERY_SESSION_INSPECT: "data_recovery_session_inspect",
  DATA_RECOVERY_SESSION_APPROVE: "data_recovery_session_approve",
  DATA_RECOVERY_SESSION_APPLY: "data_recovery_session_apply",

  // ---- diagnostics 域（P5 可观测性：启动失败探测 / 退出原因 / 打包日志；均不依赖 AppState） ----
  /** startup failure 探测：`App.tsx` 首次 render 前必须先 await，命中 fatal 切失败页并跳过 sidecar lifecycle 订阅。 */
  DIAGNOSTICS_STARTUP_FAILURE_GET: "diagnostics_startup_failure_get",
  /** 启动期数据升级进度；不依赖 AppState，升级完成后返回 null。 */
  DIAGNOSTICS_STORAGE_UPGRADE_GET: "diagnostics_storage_upgrade_get",
  /** 上次会话怎么结束（启动时已判定）；设置 › 诊断「上次异常退出」。 */
  DIAGNOSTICS_LAST_EXIT_GET: "diagnostics_last_exit_get",
  /** 宿主弹保存对话框写本地日志 zip（脱敏、限量、不联网）；取消返回 null。 */
  DIAGNOSTICS_LOG_BUNDLE_EXPORT: "diagnostics_log_bundle_export",
  DIAGNOSTICS_RENDERER_HEARTBEAT: "diagnostics_renderer_heartbeat", // 工作区窗口前端心跳，宿主据此判定渲染卡死
  /** 启动失败页「打开数据目录」：宿主自己算 `<config_dir>`，不收路径，只打开不写入。 */
  DIAGNOSTICS_DATA_DIR_OPEN: "diagnostics_data_dir_open",
  /** 启动失败页「只重置界面偏好」：仅 UI_PREF_SCHEMA_MIGRATION_FAILED 时把 ui_prefs.db 改名备份，返回备份路径。 */
  DIAGNOSTICS_UI_PREFS_RESET: "diagnostics_ui_prefs_reset",
  PLUGIN_HOST_SERVICE_INVOKE: "plugin_host_service_invoke",

  // ---- app_info 域（设置→关于：版本信息） ----
  /** 返回当前版本 / 构建时间（Unix 秒）/ 平台，供设置→关于页展示。 */
  APP_VERSION_INFO: "app_version_info",
  /** 由宿主从可信 OSS 下载更新亮点图片并转换为 CSP 允许的 data URL。 */
  UPDATE_RELEASE_IMAGE_DATA_URL: "update_release_image_data_url",
  UPDATES_BACKGROUND_DOWNLOAD: "updates_background_download", // 这三条只许主窗口调，见 updateStaging.ts
  UPDATES_STAGED_GET: "updates_staged_get",
  UPDATES_STAGED_INSTALL: "updates_staged_install",
  UPDATE_EXIT_INSTALL_SET: "update_exit_install_set", // 登记这一版允许在用户退出时静默安装，不带版本号是解除；只许主窗口调

  // ---- changelog 域（公告铃铛：逐版本更新公告） ----
  /** 读取打包随附的 `version_content/*.md` 更新公告；目录缺失返回空列表。 */
  APP_CHANGELOG: "app_changelog",
  /**
   * 查询 OS 当前显示语言（BCP-47 标签）。用于"界面语言 = 跟随系统"的**真实**系统查询，替代不可靠的 `navigator.language`。
   * 取不到时返回空串，前端回落 `navigator.language` 映射（见 `src/i18n/detectLocale.ts`）。
   */
  APP_GET_SYSTEM_LOCALE: "app_get_system_locale",
  /** 把一段文本（个人充值的付款链接）画成可内联的二维码 SVG；前端不引入二维码库。 */
  QR_CODE_RENDER_SVG: "qr_code_render_svg",
  /** 取走双击 `.seplugin` 带来的插件包路径（取一次清一次），交给能力页安装审阅。 */
  APP_TAKE_OPEN_REQUESTS: "app_take_open_requests",
  /** 开机启动状态（设置→系统；Windows 读 HKCU Run，macOS 返回 supported=false）。 */
  APP_AUTOSTART_GET: "app_autostart_get",
  APP_AUTOSTART_SET: "app_autostart_set",

  // ---- git 域（文件树 diff 徽标 + 行号槽 diff 基线） ----
  /** 加载指定工作区根的 git 改动状态；非仓库 / git 不存在为正常态（is_repo=false）。 */
  GIT_STATUS: "git_status",
  /** 加载指定文件在 HEAD 的基线内容，供编辑器行号槽 diff 对照；未跟踪为正常态（found=false）。 */
  GIT_FILE_BASELINE: "git_file_baseline",
  /** 确保目录是 git 仓库（非仓库则 init + 首提建立 HEAD）；已是仓库则幂等。 */
  GIT_ENSURE_REPO: "git_ensure_repo",
  // ---- git 写操作 / 合并 / forge 域 / 连接与账号中心总览（各命令语义与契约见 `gitForgeCommands.ts`） ----
  GIT_BRANCHES: "git_branches",
  GIT_SWITCH_BRANCH: "git_switch_branch",
  GIT_STASH_RESTORE: "git_stash_restore",
  GIT_FETCH: "git_fetch",
  GIT_PULL: "git_pull",
  GIT_WORKSPACE_ACTIVITY: "git_workspace_activity",
  GIT_WORKTREE_OPEN_BRANCH: "git_worktree_open_branch",
  GIT_WORKTREE_LIST: "git_worktree_list",
  GIT_WORKTREE_CLOSE: "git_worktree_close",
  GIT_WORKTREE_BIND_THREAD: "git_worktree_bind_thread",
  GIT_WORKTREE_UNBIND_THREAD: "git_worktree_unbind_thread",
  GIT_COMMIT: "git_commit",
  GIT_CANCEL: "git_cancel",
  GIT_PUSH: "git_push",
  GIT_PUSH_ALL: "git_push_all",
  GIT_IDENTITY_GET: "git_identity_get",
  GIT_IDENTITY_SET: "git_identity_set",
  GIT_PUSH_URL_ADD: "git_push_url_add",
  GIT_PUSH_URL_REMOVE: "git_push_url_remove",
  GIT_REMOTE_ADD: "git_remote_add",
  GIT_COMMIT_MESSAGE_SUGGEST: "git_commit_message_suggest",
  GIT_MERGE: "git_merge",
  GIT_MERGE_ABORT: "git_merge_abort",
  GIT_MARK_RESOLVED: "git_mark_resolved",
  GIT_STASH_DROP: "git_stash_drop",
  GIT_ASSIST_CONTEXT: "git_assist_context",
  FORGE_ACCOUNTS_LIST: "forge_accounts_list",
  FORGE_ACCOUNT_ADD: "forge_account_add",
  FORGE_ACCOUNT_REMOVE: "forge_account_remove",
  FORGE_OAUTH_START: "forge_oauth_start",
  FORGE_OAUTH_POLL: "forge_oauth_poll",
  FORGE_OAUTH_CANCEL: "forge_oauth_cancel",
  FORGE_GH_IMPORT: "forge_gh_import",
  FORGE_GLAB_IMPORT: "forge_glab_import",
  FORGE_NAMESPACES: "forge_namespaces",
  FORGE_REPO_CREATE: "forge_repo_create",
  FORGE_MERGE_REQUEST_FIND: "forge_merge_request_find",
  FORGE_MERGE_REQUEST_CREATE: "forge_merge_request_create",
  FORGE_CI_STATUS: "forge_ci_status",
  CONNECT_HUB_OVERVIEW: "connect_hub_overview",

  // ---- cicd 域（CI/CD：项目对齐 / 任务 / 运行 / 产物），契约见 `cicdCommands.ts` ----
  CICD_PROJECT: "cicd_project",
  CICD_PROJECT_SET: "cicd_project_set",
  CICD_WORKFLOWS: "cicd_workflows",
  CICD_WORKFLOW_PIN: "cicd_workflow_pin",
  CICD_COMMIT_RUNS: "cicd_commit_runs",
  CICD_RECENT_RUNS: "cicd_recent_runs",
  CICD_RUN_DETAIL: "cicd_run_detail",
  CICD_LOG_EXCERPT: "cicd_log_excerpt",
  CICD_PREFLIGHT: "cicd_preflight",
  CICD_DISPATCH: "cicd_dispatch",
  CICD_RUN_OP: "cicd_run_op",
  CICD_TRACK_PUSH: "cicd_track_push",
  CICD_ARTIFACT_DOWNLOAD: "cicd_artifact_download",
  /** CI/CD 对话：全部绑定 / 把新对话绑定到本地 Git 仓库 / 项目内可绑定的仓库。 */
  CICD_CONVERSATION_LIST: "cicd_conversation_list",
  CICD_CONVERSATION_BIND: "cicd_conversation_bind",
  CICD_REPO_CANDIDATES: "cicd_repo_candidates",
  // ---- issues 域（本机任务：派发 / 投递 / 验收 / 授权），契约见 `issueCommands.ts` ----
  ISSUE_POLICY_GET: "issue_policy_get",
  ISSUE_LIST: "issue_list",
  ISSUE_INBOX: "issue_inbox",
  ISSUE_GET: "issue_get",
  // 执行进度摘要，codegen 前的过渡封装见 `issueProgressCommands.ts`
  ISSUE_PROGRESS: "issue_progress",
  ISSUE_CREATE: "issue_create",
  ISSUE_REPLY: "issue_reply",
  ISSUE_REVIEW: "issue_review",
  ISSUE_ESCALATION_DECIDE: "issue_escalation_decide",
  ISSUE_STOP: "issue_stop",
  ISSUE_CLOSE: "issue_close",
  ISSUE_RESUME: "issue_resume",
  ISSUE_DELIVERY_RETRY: "issue_delivery_retry",
  // Q322 本人「开始做 / 停下」：只改开始时间，派生状态由宿主推导
  ISSUE_SELF_START: "issue_self_start",
  ISSUE_SELF_STOP: "issue_self_stop",
  // 待办上云 Q261 本机删除 / 恢复，手写契约见 `issueCommands.ts`
  ISSUE_DELETE: "issue_delete",
  ISSUE_RESTORE: "issue_restore",
  ISSUE_SET_PRIVATE: "issue_set_private",
  ISSUE_REASSIGN: "issue_reassign",
  ISSUE_COLLEAGUE_TASK_ACTION: "issue_colleague_task_action",
  ISSUE_COLLEAGUE_TASK_SYNC: "issue_colleague_task_sync",
  ISSUE_DISPATCH_RECORDS: "issue_dispatch_records",
  ISSUE_ACTOR_NAMES: "issue_actor_names",
  ISSUE_DELIVERY_CLAIM: "issue_delivery_claim",
  ISSUE_DELIVERY_SETTLE: "issue_delivery_settle",
  ISSUE_DELIVERY_PENDING: "issue_delivery_pending",
  // 外部任务准入（待接入），契约见 `issueIntakeCommands.ts`；LAST_REPORT 过渡封装见 `issueIntakeReportCommands.ts`
  ISSUE_INTAKE_LIST: "issue_intake_list",
  ISSUE_INTAKE_LAST_REPORT: "issue_intake_last_report",
  ISSUE_INTAKE_ACCEPT: "issue_intake_accept",
  ISSUE_INTAKE_REJECT: "issue_intake_reject",
  ISSUE_INTAKE_REPLY_RETRY: "issue_intake_reply_retry",
  ISSUE_INTAKE_JUDGE_RETRY: "issue_intake_judge_retry",
  ISSUE_INTAKE_NOTIFY_WATCH_SET: "issue_intake_notify_watch_set",
  ISSUE_INTAKE_RECEIPTS: "issue_intake_receipts",
  ISSUE_INTAKE_SETTINGS_GET: "issue_intake_settings_get",
  ISSUE_INTAKE_SETTINGS_SAVE: "issue_intake_settings_save",
  ISSUE_INTAKE_POLL_NOW: "issue_intake_poll_now",
  ISSUE_INTAKE_CHECK: "issue_intake_check",
  // 回写来源（Q175-D4），契约见 `issueWritebackCommands.ts`
  ISSUE_WRITEBACK_GET: "issue_writeback_get",
  ISSUE_WRITEBACK_ATTENTION: "issue_writeback_attention",
  ISSUE_WRITEBACK_OPEN: "issue_writeback_open",
  ISSUE_WRITEBACK_SEND: "issue_writeback_send",
  ISSUE_WRITEBACK_SKIP: "issue_writeback_skip",
  ISSUE_WRITEBACK_RETRY: "issue_writeback_retry",
  // 外部平台来源（0.4.7 P6 / P8 H1–H5），调用封装见 `issueExt.ts`（codegen 前用 invokeCommand）
  ISSUE_EXT_DECIDE: "issue_ext_decide",
  ISSUE_EXT_AUDIT_PENDING_COUNT: "issue_ext_audit_pending_count",
  ISSUE_EXT_SOURCES_STATUS: "issue_ext_sources_status",
  ISSUE_EXT_SOURCE_SET_ENABLED: "issue_ext_source_set_enabled",
  ISSUE_EXT_SOURCE_REFRESH: "issue_ext_source_refresh",
  ISSUE_EXT_ITEM_GET: "issue_ext_item_get",
  ISSUE_INTAKE_VOIDED_LIST: "issue_intake_voided_list",

  // ---- 任务双向同步（41-4：GitHub Issues / 飞书项目），契约见 `issueSyncCommands.ts` ----
  ISSUE_SYNC_PLATFORMS: "issue_sync_platforms",
  ISSUE_SYNC_CREDENTIALS_SAVE: "issue_sync_credentials_save",
  ISSUE_SYNC_DISCONNECT: "issue_sync_disconnect",
  ISSUE_SYNC_VERIFY: "issue_sync_verify",
  ISSUE_SYNC_TARGETS: "issue_sync_targets",
  ISSUE_SYNC_WORK_ITEM_TYPES: "issue_sync_work_item_types",
  ISSUE_SYNC_BINDING_SAVE: "issue_sync_binding_save",
  ISSUE_SYNC_RETRY: "issue_sync_retry",
  ISSUE_SYNC_CONFLICTS: "issue_sync_conflicts",
  ISSUE_SYNC_CONFLICT_DISMISS: "issue_sync_conflict_dismiss",
  // 每个任务自己选同步到哪（Q307）
  ISSUE_SYNC_ROUTE_GET: "issue_sync_route_get",
  ISSUE_SYNC_ROUTE_SET: "issue_sync_route_set",
  // 外部任务执行封顶（Q315）：详情状态、「放开」与「收回」，契约见 `issueSyncCommands.ts`
  ISSUE_EXEC_CAP_GET: "issue_exec_cap_get",
  ISSUE_EXEC_CAP_RELEASE: "issue_exec_cap_release",
  ISSUE_EXEC_CAP_REVOKE: "issue_exec_cap_revoke",
  ISSUE_EXEC_CAP_CLEAR: "issue_exec_cap_clear",

  // ---- edit 域（附件就地编辑会话授权 + .cache 改前副本还原） ----
  /** 授予会话对附件所在目录的访问，使工作区外的源文件可被就地读写。 */
  EDIT_GRANT_PATH: "edit_grant_path",
  /** 本对话自上次保留以来改动过的文件（网关写前基线驱动）。 */
  EDIT_CHANGES_LIST: "edit_changes_list",
  /** 单个改动文件的基线与当前文本。 */
  EDIT_CHANGE_DIFF: "edit_change_diff",
  /** 保留本对话改动（清基线）。 */
  EDIT_CHANGES_KEEP: "edit_changes_keep",
  /** 部分保留：把某文件的对话基线换成给定内容（编辑器逐块保留）。 */
  EDIT_CHANGE_SET_BASELINE: "edit_change_set_baseline",
  /** 撤销本对话改动（还原基线 / 删除新建）。 */
  EDIT_CHANGES_UNDO: "edit_changes_undo",
  /** 跨对话按路径找待审改动（本项目其它对话 / 子代理作用域，按最近写入排序）。 */
  EDIT_CHANGES_FIND_BY_PATH: "edit_changes_find_by_path",
  /** 本对话可按批次撤销的写入批次。契约见 `subagentBranchCommands.ts`（下同）。 */
  EDIT_BATCHES_LIST: "edit_batches_list",
  /** 按批次撤销一次应用写入。 */
  EDIT_BATCH_UNDO: "edit_batch_undo",

  // ---- 子代理分支 / 集成分支 / 沙箱池（5b） ----
  SUBAGENT_BRANCH_LIST: "subagent_branch_list",
  SUBAGENT_BRANCH_DIFF: "subagent_branch_diff",
  SUBAGENT_BRANCH_MERGE: "subagent_branch_merge",
  SUBAGENT_BRANCH_DELETE: "subagent_branch_delete",
  SUBAGENT_INTEGRATION_APPLY: "subagent_integration_apply",
  SUBAGENT_SANDBOX_USAGE: "subagent_sandbox_usage",
  SUBAGENT_SANDBOX_CLEAR: "subagent_sandbox_clear",
  SUBAGENT_SANDBOX_POLICY_GET: "subagent_sandbox_policy_get",
  SUBAGENT_SANDBOX_POLICY_SET: "subagent_sandbox_policy_set",
  SUBAGENT_SHADOW_ORPHANS_SCAN: "subagent_shadow_orphans_scan",
  SUBAGENT_SHADOW_ORPHANS_CLEAN: "subagent_shadow_orphans_clean",
  /** 报告卡片「存入项目」：复制到项目根 `docs/subagent-reports/<标题>.md`，记入改动缓存。 */
  SUBAGENT_REPORT_SAVE_TO_PROJECT: "subagent_report_save_to_project",

  // ---- secret_env 域（密钥环境变量：值存钥匙串，只注入 agent 命令；设置页可逐个查看） ----
  /** 全部密钥变量（名字 / 用途 / 分组 / 是否可用 / 来源），不含值；含 GH_TOKEN / GITLAB_TOKEN 预置条目。 */
  SECRET_ENV_LIST: "secret_env_list",
  /** 录入或覆盖 1~6 个变量，可带组名入组（Q-84）；代码托管令牌即校验并连接账号。 */
  SECRET_ENV_SET: "secret_env_set",
  /** 删除变量；代码托管令牌即断开账号。 */
  SECRET_ENV_DELETE: "secret_env_delete",
  /** 设置页查看单个变量的当前值（代码托管令牌不可查看）。 */
  SECRET_ENV_REVEAL: "secret_env_reveal",
  /** 用户确认后允许本对话的终端命令注入 GH_TOKEN / GITLAB_TOKEN。 */
  SECRET_ENV_TOKEN_GRANT: "secret_env_token_grant",
  /** 已授权接收密钥的 SSH 主机（含白名单）。 */
  SECRET_ENV_REMOTE_HOSTS_LIST: "secret_env_remote_hosts_list",
  /** 用户确认后授权把这些变量送往该 SSH 主机（并入白名单）。 */
  SECRET_ENV_REMOTE_GRANT: "secret_env_remote_grant",
  /** 设置页整体替换某台主机的白名单。 */
  SECRET_ENV_REMOTE_SET_ALLOWED: "secret_env_remote_set_allowed",
  /** 撤销主机授权（连同白名单）。 */
  SECRET_ENV_REMOTE_REVOKE: "secret_env_remote_revoke",
  // 命名组（Q-84）：只改组表不碰值，都返回最新列表（条目的 group / groupId 即分组）；
  // 契约连同 SECRET_ENV_SET 的 group 参数在 secretEnvCommands.ts。
  /** 组改名（组名在作用域内大小写不敏感唯一，重名返回 SECRET_ENV_GROUP_NAME_TAKEN）。 */
  SECRET_ENV_GROUP_RENAME: "secret_env_group_rename",
  /** 把变量移入组（不存在就新建；放不下整批不动，SECRET_ENV_GROUP_FULL），传 null 移到未分组。 */
  SECRET_ENV_GROUP_MOVE: "secret_env_group_move",
  /** 解散组：成员回到未分组，变量值与用途都保留。 */
  SECRET_ENV_GROUP_DISSOLVE: "secret_env_group_dissolve",

  // ---- memory_admin 域（设置页直接管理长期记忆；更新 / 删除带期望修订号） ----
  /** 分页列出记忆，附修订号与全部标签。 */
  MEMORY_LIST: "memory_list",
  /** 新增记忆（账号级或某个项目）。 */
  MEMORY_CREATE: "memory_create",
  /** 修改正文与标签。 */
  MEMORY_UPDATE: "memory_update",
  /** 删除记忆。 */
  MEMORY_DELETE: "memory_delete",

  // ---- thread_memory 域（对话里的「本对话记忆」面板；修改 / 删除带期望修订号） ----
  /** 列出一个对话的全部会话级记忆。 */
  THREAD_MEMORY_LIST: "thread_memory_list",
  /** 修改一条的正文。 */
  THREAD_MEMORY_UPDATE: "thread_memory_update",
  /** 删除一条。 */
  THREAD_MEMORY_DELETE: "thread_memory_delete",

  // ---- thread_error_notice 域（红色错误条的结构化报告落库，供 conversation status 原样返回） ----
  /** 写入（覆盖）对话当前的错误条。 */
  THREAD_ERROR_NOTICE_REPORT: "thread_error_notice_report",
  /** 错误条关闭 / 被覆盖时清掉。 */
  THREAD_ERROR_NOTICE_CLEAR: "thread_error_notice_clear",
  /** 打开对话时把应用退出留下的 running 中断记录记为 app_exit（只返回一次）。 */
  THREAD_TURN_INTERRUPT_SETTLE_STALE: "thread_turn_interrupt_settle_stale",

  // ---- chat_outbox 域（送达确认前失败的「未发出」消息，存宿主 user.db；契约见 threadRecordCommands.ts） ----
  CHAT_OUTBOX_PUT: "chat_outbox_put",
  CHAT_OUTBOX_LIST: "chat_outbox_list",
  CHAT_OUTBOX_MARK_FAILED: "chat_outbox_mark_failed",
  CHAT_OUTBOX_DELETE: "chat_outbox_delete",

  // ---- mcp 域（本地 MCP 设置页，23 条命令；写操作带账号作用域令牌） ----
  /** 列出全部 MCP 服务器摘要与运行状态。 */
  MCP_LIST_SERVERS: "mcp_list_servers",
  /** 读取单个服务器详情（密钥只回状态，不回明文）。 */
  MCP_GET_SERVER: "mcp_get_server",
  /** 新增或修改服务器配置。 */
  MCP_UPSERT_SERVER: "mcp_upsert_server",
  /** 删除服务器及其规则、快照与密钥。 */
  MCP_DELETE_SERVER: "mcp_delete_server",
  /** 启用 / 停用服务器。 */
  MCP_SET_ENABLED: "mcp_set_enabled",
  /** 预览导入的配置（不落库）。 */
  MCP_PREVIEW_IMPORT: "mcp_preview_import",
  /** 确认导入。 */
  MCP_COMMIT_IMPORT: "mcp_commit_import",
  /** 按期望指纹信任服务器的启动配置。 */
  MCP_TRUST_SERVER: "mcp_trust_server",
  /** 撤销信任。 */
  MCP_REVOKE_TRUST: "mcp_revoke_trust",
  /** 测试连接并返回工具数。 */
  MCP_TEST_CONNECTION: "mcp_test_connection",
  /** 重启服务器进程。 */
  MCP_RESTART: "mcp_restart",
  /** 停止服务器进程。 */
  MCP_STOP: "mcp_stop",
  /** 列出服务器的工具（可强制刷新）。 */
  MCP_LIST_TOOLS: "mcp_list_tools",
  /** 启用 / 停用单个工具。 */
  MCP_SET_TOOL_ENABLED: "mcp_set_tool_enabled",
  /** 接受工具定义变更。 */
  MCP_ACCEPT_TOOL_CHANGES: "mcp_accept_tool_changes",
  /** 批量给选中工具写工具级「始终允许」规则。 */
  MCP_ALLOW_TOOLS: "mcp_allow_tools",
  /** 列出已保存的审批规则。 */
  MCP_LIST_RULES: "mcp_list_rules",
  /** 删除一条审批规则。 */
  MCP_DELETE_RULE: "mcp_delete_rule",
  /** 重置服务器的全部审批选择。 */
  MCP_RESET_CHOICES: "mcp_reset_choices",
  /** 写入一个密钥（进 OS 钥匙串）。 */
  MCP_SET_SECRET: "mcp_set_secret",
  /** 删除一个密钥。 */
  MCP_DELETE_SECRET: "mcp_delete_secret",
  /** 两栏凭据保存（名称 + 类型 + 可选新值，值只进钥匙串）。 */
  MCP_SAVE_CREDENTIALS: "mcp_save_credentials",
  /** 查询密钥是否已配置。 */
  MCP_SECRET_STATUS: "mcp_secret_status",
  /** 远程服务器 OAuth 登录 / 重新连接（系统浏览器授权，令牌只进钥匙串）。 */
  MCP_OAUTH_LOGIN: "mcp_oauth_login",
  /** 远程服务器 OAuth 登出（吊销并删除令牌与客户端注册）。 */
  MCP_OAUTH_LOGOUT: "mcp_oauth_logout",
  /** 远程服务器 OAuth 登录状态（不含令牌）。 */
  MCP_OAUTH_STATUS: "mcp_oauth_status",
  /** 读取服务器 stderr 日志（已打码）。 */
  MCP_GET_LOGS: "mcp_get_logs",
  /** 导出诊断包（已打码）。 */
  MCP_EXPORT_DIAGNOSTICS: "mcp_export_diagnostics",

  // ---- cli 域（能力页 › CLI；契约见 cliCommands.ts，写操作带账号作用域令牌） ----
  CLI_LIST: "cli_list",
  CLI_LIST_AVAILABLE: "cli_list_available",
  CLI_SCAN: "cli_scan",
  CLI_ADD: "cli_add",
  CLI_UPDATE: "cli_update",
  CLI_SET_ENABLED: "cli_set_enabled",
  CLI_REMOVE: "cli_remove",
  CLI_REDETECT: "cli_redetect",
  /** 推荐目录（0.4.7 P2）：条目 + 本机登记情况。 */
  CLI_CATALOG_LIST: "cli_catalog_list",
  /** 一键安装前展示的计划（只算不执行）。 */
  CLI_CATALOG_PLAN: "cli_catalog_plan",
  /** 一键安装锁定版本并登记为启用。 */
  CLI_CATALOG_INSTALL: "cli_catalog_install",
  /** 查一次登录状态。 */
  CLI_CATALOG_STATUS: "cli_catalog_status",
  /** 开始登录（设备码返回授权链接 / 可见终端打开登录窗口）；取消见下一条（P8 H6）。 */
  CLI_CATALOG_LOGIN: "cli_catalog_login",
  CLI_CATALOG_LOGIN_CANCEL: "cli_catalog_login_cancel",
  // ---- project_rules 域（设置页直接编辑 AGENTS.md / AGENTS.override.md） ----
  /** 项目内全部规则文件，附生效标记与内容哈希。 */
  PROJECT_RULES_LIST: "project_rules_list",
  /** 读取一个规则文件。 */
  PROJECT_RULES_READ: "project_rules_read",
  /** 保存规则文件（带读取时的内容哈希；新建传 null）。 */
  PROJECT_RULES_WRITE: "project_rules_write",

  // ---- office_version 域（Office 二进制文档版本记录 / 列表 / 恢复） ----
  /** 列出指定 Office 文件的版本历史。 */
  OFFICE_VERSION_LIST: "office_version_list",
  /** 按文件聚合列出所有对话（含人工保存、恢复前快照）的版本，按时间倒序。 */
  OFFICE_VERSION_LIST_ALL: "office_version_list_all",
  /** 从指定 Office 版本恢复当前文件。 */
  OFFICE_VERSION_RESTORE: "office_version_restore",

  // ---- browser_tab 域（编辑工作区内嵌浏览器标签生命周期） ----
  //
  // 内嵌 WebView（Tauri 2 unstable 多 WebView）作为主窗口子视图，承载编辑区里
  // 的浏览器标签。生命周期（创建 / 重定位 / 显隐 / 导航 / 销毁）全部经本域命令
  // 收口，外部页面只加载远端 / opaque URL（http/https/data/about），不继承主
  // webview 的 Tauri IPC。错误码收敛为域级单 `BROWSER_TAB_OP_FAILED`（见
  // `errorCodes.ts`）。
  /** 创建（或复用）内嵌浏览器标签 WebView 并定位到 bounds 后显示。 */
  BROWSER_TAB_CREATE: "browser_tab_create",
  /** 重定位 / 调整内嵌浏览器标签 WebView 的逻辑像素区域（WebView 不存在时幂等成功）。 */
  BROWSER_TAB_SET_BOUNDS: "browser_tab_set_bounds",
  /** 设置内嵌浏览器标签 WebView 的页面缩放因子（窄分栏 fit-to-width 自适配）。 */
  BROWSER_TAB_SET_ZOOM: "browser_tab_set_zoom",
  /** 显示 / 隐藏内嵌浏览器标签 WebView（标签切换保活：隐藏不销毁实例）。 */
  BROWSER_TAB_SET_VISIBLE: "browser_tab_set_visible",
  /** 捕获内嵌浏览器页面快照，供主 WebView 浮层显示期间无缝占位。 */
  BROWSER_TAB_CAPTURE_PREVIEW: "browser_tab_capture_preview",
  /** 把内嵌浏览器标签 WebView 导航到新 URL（地址栏跳转 / 刷新）。 */
  BROWSER_TAB_NAVIGATE: "browser_tab_navigate",
  /** 让内嵌浏览器标签执行原生 history.back()。 */
  BROWSER_TAB_GO_BACK: "browser_tab_go_back",
  /** 让内嵌浏览器标签执行原生 history.forward()。 */
  BROWSER_TAB_GO_FORWARD: "browser_tab_go_forward",
  /** 把应用明暗主题同步给内嵌浏览器标签子 WebView（color-scheme / matchMedia shim）。 */
  BROWSER_TAB_SET_THEME: "browser_tab_set_theme",
  /** 销毁内嵌浏览器标签 WebView（关闭标签 / LRU 回收降级）。 */
  BROWSER_TAB_CLOSE: "browser_tab_close",
  /** 关闭前端标签状态里已不存在的浏览器 WebView，清理幽灵子视图。 */
  BROWSER_TAB_RECONCILE: "browser_tab_reconcile",
  /** 在系统默认浏览器中打开 URL（仅 http/https）。 */
  BROWSER_TAB_OPEN_EXTERNAL: "browser_tab_open_external",
  /** 抓取站点 favicon 转 data: URL（标签图标；失败返回 null，前端回退地球图标）。 */
  BROWSER_TAB_FETCH_FAVICON: "browser_tab_fetch_favicon",
  /** 指示条「停止」：叫停 Agent 在该用户标签上的写操作，返回是否确有进行中的操作被停下。 */
  BROWSER_TAB_AGENT_STOP: "browser_tab_agent_stop",
  /**
   * 弹出内嵌浏览器全局历史的**原生菜单**（浮在原生子 WebView 之上，无需隐藏页面）。
   * 入参为前端历史项 JSON 数组；选中 / 清空通过 `EVENT.HOST.BROWSER_HISTORY_*` 回流。
   */
  BROWSER_HISTORY_MENU: "browser_history_menu",

  // ---- thread 域（P1-1b 第 10 步：conversations/<thread_id>/ 容器生命周期） ----
  //
  // `thread_messages_*` 是二级前缀（消息作为 thread 的子资源），不另起独
  // 立域——消费面都在 `chatStore.ts` / `chatPersistence.ts`，合并前缀让
  // 调用点体感一致。错误 code `THREAD_OP_FAILED`（见 `errorCodes.ts`）。
  /** 列出所有 thread，按 `(pinned, updated_at DESC)` 排序。 */
  THREAD_LIST: "thread_list",
  /** 创建 thread 容器（`in/` / `out/` / `meta.json` / `segments.json`）并登记到 index；同 id 幂等。 */
  THREAD_CREATE: "thread_create",
  /** 更新 thread 的 `title` / `is_pinned` / `summary`；`meta.json` 写入失败降级为宿主 warn（`index.json` 是 truth source）。 */
  THREAD_UPDATE: "thread_update",
  /** 空对话改绑项目（`null` = 全局）；已有消息的对话宿主拒绝（项目已锁定）。 */
  THREAD_SET_WORKSPACE: "thread_set_workspace",
  /** 把对话截至某个已完成 assistant 回合复制成新对话（segment + 输入附件），返回新条目。 */
  THREAD_FORK: "thread_fork",
  /** 把已结束的子代理执行线复制成可见对话（带记忆的含主对话截至派发那一轮），返回新条目。 */
  THREAD_PROMOTE_SUBAGENT: "thread_promote_subagent",
  /** 在独立工作树里继续的对话（会话 Fork 时选了工作树）。 */
  THREAD_WORKTREE_LIST: "thread_worktree_list",
  /** 结束对话的工作树：改动提交到分支、移除目录，返回分支与改动概要。 */
  THREAD_WORKTREE_FINISH: "thread_worktree_finish",
  /** 删除 thread（`index.json` 去条目 + 物理 `remove_dir_all`）。
   * 语义纪律（评审裂缝修复）：`write_index` 成功后物理删除失败**不**上
   * 抛——前端是乐观删除，UI 里 thread 已消失，上抛会让用户陷入"索引
   * 已没这条、重试永远失败"的幽灵循环。残留目录由后续 GC 切片扫。
   */
  THREAD_DELETE: "thread_delete",
  THREAD_FIND_PAGE: "thread_find_page",
  THREAD_ANCHOR_WINDOW: "thread_anchor_window",
  THREAD_MESSAGES_LOAD_CHUNK: "thread_messages_load_chunk",
  THREAD_MESSAGES_LOAD: "thread_messages_load",
  /** 按 `seqNo` cursor 返回 thread 尾部消息页；仅用于 UI 渲染投影。 */
  THREAD_MESSAGES_LOAD_PAGE: "thread_messages_load_page",
  /** 读取 thread 的全部用户消息轻量索引；不返回 assistant/tool 正文。 */
  THREAD_USER_MESSAGES_LIST: "thread_user_messages_list",
  /**
   * 写入 thread 的 `segments.json` 并顺带更新 `index.json` 的
   * `msg_count` / `updated_at`。
   *
   * 语义纪律（评审裂缝修复）：**先写 segments 再写 index**——消息是
   * truth source，segments 写入失败时 index 未动（真实）；`write_index`
   * 失败降级为宿主 warn（msg_count 陈旧非强不一致，`rebuild_index`
   * 下次扫自愈）。
   */
  THREAD_MESSAGES_SAVE: "thread_messages_save",
  /** 写入消息备份到 `{thread_dir}/segments.json.bak`（供"重新生成"前留底稿用）。 */
  THREAD_MESSAGES_PATCH: "thread_messages_patch",
  THREAD_MESSAGES_BACKUP: "thread_messages_backup",
  /** 搜索 thread 标题/摘要/可见对话内容（排除 system/tool 段）。 */
  THREAD_SEARCH: "thread_search",

  // ---- workspace_search 域：分域文件工作区搜索 / 替换 ----
  WORKSPACE_SEARCH_START: "workspace_search_start",
  WORKSPACE_REPLACE_PREVIEW: "workspace_replace_preview",
  WORKSPACE_REPLACE_APPLY: "workspace_replace_apply",

  // ---- task_storage 域（P3-任务中心 P1） ----
  //
  // 自动化任务中心：任务定义（内嵌节点图）+ 运行记录（任务级 + 节点级）
  // 的 JSON 文件持久化（`{user_root}/tasks/`）。错误码两套：
  // `TASK_STORAGE_OP_FAILED`（operational 失败）与 `TASK_GRAPH_INVALID`
  // （保存定时任务时图不满足无人值守约束）。设计真源
  // `docs/task/自动化任务中心设计.md` §5 / §6.1。
  /** 列出任务索引（摘要行）。 */
  TASK_LIST: "task_list",
  /** 读取任务定义 `definition.json`（typed 图，未知节点类型即报错）。 */
  TASK_GET: "task_get",
  /** 保存任务定义（结构校验 + 定时任务无人值守校验）并更新索引。 */
  TASK_SAVE: "task_save",
  /** 删除任务；索引删除成功后物理目录删除失败仅记 warn。 */
  TASK_DELETE: "task_delete",
  /** 列出任务运行索引（摘要行，MAX_RUNS 截尾）。 */
  TASK_RUN_LIST: "task_run_list",
  /** 读取单次运行记录（含节点级记录）。 */
  TASK_RUN_GET: "task_run_get",
  /** 写入运行记录并更新运行索引（超限按倒序裁剪）。 */
  TASK_RUN_SAVE: "task_run_save",
  /** 写（覆盖）script 节点源文件，返回规范文件名（config.scriptFile 的唯一来源）。 */
  TASK_SCRIPT_SAVE: "task_script_save",
  /** 读 script 节点源文件（不存在返回空串，编辑器新建场景）。 */
  TASK_SCRIPT_GET: "task_script_get",
  /** 执行任务图 script 节点（security::exec 单一网关，出参节点级结果）。 */
  TASK_NODE_EXEC_SCRIPT: "task_node_exec_script",
  /** 工作流代码节点（Python）经宿主执行（Q315，打包形态同样可用）。 */
  CODE_NODE_RUN: "code_node_run",
  /** 任务图 HTTP 节点受控出站请求。 */
  FLOW_HTTP_REQUEST: "flow_http_request",

  // ---- sidecar 域（P1-2 + P1-1b 第 13 步） ----
  //
  // `sidecar_*` 域语义：sidecar 生命周期邻近面（生命周期快照 / 端口 / 凭据）。
  // 与 `agent_*` 域（会话交互）正交，错误码独立（`SIDECAR_OP_FAILED`）。
  // `sidecar_ready` / `sidecar_failed` 事件仍归 P1-2 登记（事件侧），命令
  // 侧按 Step 13 口径统一 `sidecar_*` 前缀。
  /**
   * 读取 sidecar 当前生命周期快照，返回 `SidecarLifecycleSnapshot`。
   *
   * 用途：Tauri 事件（`sidecar_ready` / `sidecar_failed`）是瞬时的，前端
   * 冷启动时 `listen` 注册晚于宿主 `emit` 就会永远错过；本命令提供一次性
   * "状态补读"让前端在 listen 注册完成后立刻拿到最新快照。
   *
   * 详见 `docs/events.md` §2.3 / §2.4。
   */
  SIDECAR_LIFECYCLE_STATE: "sidecar_lifecycle_state",
  /**
   * 停止旧 sidecar（若存在）并重新执行启动 + post-init 流程。
   *
   * 返回最新 lifecycle 快照；重试失败以 `status: "failed"` 表达，
   * 便于前端保留失败 UI 与 code/message。
   */
  SIDECAR_RESTART: "sidecar_restart",
  /** 仅当 Host lifecycle 仍为 unknown 时重启 sidecar：供自动超时兜底，避免首次启动刚 ready 时被误杀。 */
  SIDECAR_RESTART_IF_UNKNOWN: "sidecar_restart_if_unknown",
  /** Host 代发 sidecar JSON/无 body 请求；Rust 侧 `.no_proxy()`，避免 WebView 本地回环被全局 VPN 劫持。 */
  SIDECAR_JSON_REQUEST: "sidecar_json_request",
  /** Host 代发 KB multipart 上传；专门替代前端 `FormData` 直连 sidecar。 */
  SIDECAR_KB_UPLOAD: "sidecar_kb_upload",

  // ---- agent 域（P1-1b 第 13 步） ----
  //
  // `agent_*` 域语义：agent 会话 / 工具 / 模型分配的跨进程交互；本地 thread
  // 持久化走 Step 10 `thread_*`（`conversations/` 本地容器）。
  //
  // 统一错误码 `AGENT_OP_FAILED`；`retryable` 按分支判定（见 `errorCodes.ts::AGENT_OP_FAILED`）。
  //
  // `agent_send_message` 的入参是**嵌套结构体** `request: SendMessageRequest`：
  // 原宿主 11 参数命中 `clippy::too_many_arguments`，Step 13 打包为结构体；
  // 字段保留 snake_case，见下文「agent.rs 两域形状」。
  /**
   * 推送一条消息到 sidecar 并把 SSE 事件透传为宿主 `agent_stream` 事件。
   *
   * 宿主入口做**单飞保护**（评审高优修复）：同一时刻已有一条 agent 流在
   * 进行时，后续 invoke 短路返回 `AGENT_OP_FAILED` / `retryable = false`
   * （`message` 含 `"已有一条 agent 流在进行中"`）。UI 层的 `isStreaming`
   * debounce 命中该分支属异常。
   *
   * 事件契约不变：`agent_stream` 事件名 / payload / emit 时机与 Step 13 前完全一致（见 `docs/events.md` §2.1）。
   */
  AGENT_SEND_MESSAGE: "agent_send_message",
  /** 取消 agent 流：传 `streamId` 精确取消其一，缺省取消全部在途流。幂等。 */
  AGENT_ABORT_STREAM: "agent_abort_stream",
  /** 单独中止某个正在运行的子任务（主对话继续）。 */
  AGENT_CANCEL_SUBAGENT: "agent_cancel_subagent",
  AGENT_WORKERS_POLL: "agent_workers_poll",
  AGENT_WORKERS_CLAIM: "agent_workers_claim",
  /** 唤醒消息落库后确认后台结论认领，或发送失败时释放认领。 */
  AGENT_WORKERS_SETTLE: "agent_workers_settle",
  /** 认领对话待投递的跨对话消息；不归本窗口投递或没有消息时为 null。 */
  PEER_INBOX_CLAIM: "peer_inbox_claim",
  /** 结算跨对话消息认领：用户段落盘后确认送达，发送失败时释放。 */
  PEER_INBOX_SETTLE: "peer_inbox_settle",
  /** 本窗口应补投的对话 id。 */
  PEER_INBOX_PENDING: "peer_inbox_pending",
  /** 提示条上取消在途或待送达的后台压缩。 */
  AGENT_WORKERS_CANCEL_COMPACTION: "agent_workers_cancel_compaction",
  /** 子代理标签页里给运行中的子代理插话 / 在已交付的实例上续一轮。 */
  AGENT_WORKERS_STEER: "agent_workers_steer",
  AGENT_WORKERS_MESSAGE: "agent_workers_message",
  /** 主对话运行中插话（排队消息 ↑）；`probe` 只查已注入记录不投递。 */
  AGENT_THREAD_STEER: "agent_thread_steer",
  /** 查询 Host 权威持有的全部在途 agent 流。 */
  AGENT_ACTIVE_STREAMS: "agent_active_streams",
  /** 提交工具审批结果到 sidecar。 */
  AGENT_SUBMIT_TOOL_APPROVAL: "agent_submit_tool_approval",
  /** 提交问题应答到 sidecar。 */
  AGENT_SUBMIT_QUESTION_ANSWER: "agent_submit_question_answer",
  /** 提交 Task Builder 画布操作或测试运行结果到 sidecar。 */
  AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT: "agent_submit_task_graph_operation_result",
  /** 读取 sidecar 当前的 agent 模型分配表。 */
  AGENT_MODEL_ASSIGNMENTS_GET: "agent_model_assignments_get",
  /** 写入 sidecar 的 agent 模型分配表。 */
  AGENT_MODEL_ASSIGNMENTS_UPDATE: "agent_model_assignments_update",
  /** 读宿主存的兜底模型链（宿主为准）；还没存过为 `null`，待从前端持久化迁移一次。 */
  AGENT_FALLBACK_MODELS_GET: "agent_fallback_models_get",
  /** 整表替换宿主的兜底模型链（宿主推给 sidecar），回写入后的链。 */
  AGENT_FALLBACK_MODELS_SET: "agent_fallback_models_set",
  // ---- 第三方知识库插件域 ----
  PLUGIN_LIST: "plugin_list",
  PLUGIN_TOPBAR_SNAPSHOT: "plugin_topbar_snapshot",
  PLUGIN_TOPBAR_SURFACE_OPEN: "plugin_topbar_surface_open",
  // 新对话示例卡：契约见 `pluginStarterCommands.ts`。
  PLUGIN_STARTER_CARDS_LIST: "plugin_starter_cards_list",
  PLUGIN_STARTER_CARD_INVOKE: "plugin_starter_card_invoke",
  PLUGIN_STARTER_VIEW_OPEN: "plugin_starter_view_open",
  PLUGIN_STARTER_VIEW_CLOSE: "plugin_starter_view_close",
  // 插件对话包裹：契约见 `pluginChatChipCommands.ts`。
  PLUGIN_CHAT_CHIP_RESOLVE: "plugin_chat_chip_resolve",
  PLUGIN_CHAT_CHIP_LIST: "plugin_chat_chip_list",
  // 插件独立窗口：契约见 `pluginWindowCommands.ts`。
  PLUGIN_WINDOW_OPEN: "plugin_window_open",
  PLUGIN_WINDOW_CLOSE: "plugin_window_close",
  PLUGIN_WINDOW_FOCUS: "plugin_window_focus",
  PLUGIN_WINDOW_SET_TITLE: "plugin_window_set_title",
  PLUGIN_WINDOW_SET_LAYOUT: "plugin_window_set_layout",
  PLUGIN_WINDOW_BOOTSTRAP: "plugin_window_bootstrap",
  PLUGIN_WINDOW_REVEAL: "plugin_window_reveal",
  PLUGIN_WINDOW_LIST: "plugin_window_list",
  PLUGIN_WINDOW_SET_POSITION: "plugin_window_set_position",
  PLUGIN_WINDOW_DISPLAYS: "plugin_window_displays",
  PLUGIN_WINDOW_YIELD_TOPMOST: "plugin_window_yield_topmost",
  PLUGIN_WINDOW_AUTH_GATE: "plugin_window_auth_gate",
  PLUGIN_SURFACE_POST_MESSAGE: "plugin_surface_post_message",
  PLUGIN_WINDOW_LISTEN: "plugin_window_listen",
  PLUGIN_WINDOW_UNLISTEN: "plugin_window_unlisten",
  PLUGIN_WINDOW_RELAY_INVOKE: "plugin_window_relay_invoke",
  PLUGIN_WINDOW_RELAY_MAIN: "plugin_window_relay_main",
  PLUGIN_CHIP_DRAG_POLL: "plugin_chip_drag_poll",
  PLUGIN_CHIP_DRAG_SIGNAL: "plugin_chip_drag_signal",
  PLUGIN_EDITOR_OPEN: "plugin_editor_open",
  PLUGIN_EDITOR_SAVE: "plugin_editor_save",
  PLUGIN_ICON_DATA_URL: "plugin_icon_data_url",
  PLUGIN_I18N_MESSAGES: "plugin_i18n_messages",
  PLUGIN_INSTALL_PREVIEW: "plugin_install_preview",
  PLUGIN_INSTALL: "plugin_install",
  PLUGIN_CREDENTIALS_LIST: "plugin_credentials_list",
  PLUGIN_CREDENTIAL_SET: "plugin_credential_set",
  PLUGIN_CREDENTIAL_DELETE: "plugin_credential_delete",
  PLUGIN_OAUTH_CLIENT_SECRET_SET: "plugin_oauth_client_secret_set",
  PLUGIN_OAUTH_CLIENT_SECRET_DELETE: "plugin_oauth_client_secret_delete",
  PLUGIN_OAUTH_BEGIN: "plugin_oauth_begin",
  PLUGIN_OAUTH_DISCONNECT: "plugin_oauth_disconnect",
  PLUGIN_SCHEDULE_LIST: "plugin_schedule_list",
  PLUGIN_SCHEDULE_SET_ENABLED: "plugin_schedule_set_enabled",
  PLUGIN_SCHEDULE_SET_PAUSED: "plugin_schedule_set_paused",
  PLUGIN_SCHEDULE_RETRY: "plugin_schedule_retry",
  PLUGIN_ENABLE: "plugin_enable",
  PLUGIN_DISABLE: "plugin_disable",
  PLUGIN_UNINSTALL: "plugin_uninstall",
  PLUGIN_STORAGE_OVERVIEW: "plugin_storage_overview",
  PLUGIN_AI_RUNTIME_INVOKE: "plugin_ai_runtime_invoke",
  PLUGIN_WORKSPACE_OPEN: "plugin_workspace_open",
  PLUGIN_WORKSPACE_CLOSE: "plugin_workspace_close",
  PLUGIN_WORKSPACE_PUBLISH_CONTEXT: "plugin_workspace_publish_context",
  PLUGIN_WORKSPACE_KV_GET: "plugin_workspace_kv_get",
  PLUGIN_WORKSPACE_KV_SET: "plugin_workspace_kv_set",
  PLUGIN_WORKSPACE_KV_DELETE: "plugin_workspace_kv_delete",
  PLUGIN_WORKSPACE_STORAGE_USAGE: "plugin_workspace_storage_usage",
  PLUGIN_WORKSPACE_BLOB_BEGIN: "plugin_workspace_blob_begin",
  PLUGIN_WORKSPACE_BLOB_CHUNK: "plugin_workspace_blob_chunk",
  PLUGIN_WORKSPACE_BLOB_COMMIT: "plugin_workspace_blob_commit",
  PLUGIN_WORKSPACE_BLOB_ABORT: "plugin_workspace_blob_abort",
  PLUGIN_WORKSPACE_BLOB_DELETE: "plugin_workspace_blob_delete",
  PLUGIN_WORKSPACE_BLOB_LIST: "plugin_workspace_blob_list",
  PLUGIN_WORKSPACE_BLOB_RESOLVE: "plugin_workspace_blob_resolve",
  PLUGIN_WORKSPACE_OPEN_EXTERNAL: "plugin_workspace_open_external",
  PLUGIN_WORKSPACE_CAPTURE_ATTACHMENT: "plugin_workspace_capture_attachment",
  PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT: "plugin_workspace_agent_trigger_audit",
  PLUGIN_WORKSPACE_DROP_INGEST: "plugin_workspace_drop_ingest",
  PLUGIN_WORKSPACE_EXPORT_BLOB: "plugin_workspace_export_blob",
  PLUGIN_WORKSPACE_OPEN_FILE: "plugin_workspace_open_file",
  PLUGIN_HOST_PERMISSION_LIST: "plugin_host_permission_list",
  PLUGIN_HOST_PERMISSION_SET: "plugin_host_permission_set",
  PLUGIN_WORKSPACE_PERMISSION_LIST: "plugin_workspace_permission_list",
  PLUGIN_WORKSPACE_PERMISSION_SET: "plugin_workspace_permission_set",
  PLUGIN_STUDIO_GRANT_OPEN: "plugin_studio_grant_open",
  PLUGIN_STUDIO_GRANT_STATUS: "plugin_studio_grant_status",
  PLUGIN_STUDIO_GRANT_REVOKE: "plugin_studio_grant_revoke",
  PLUGIN_STUDIO_VALIDATE: "plugin_studio_validate",
  PLUGIN_STUDIO_PACK: "plugin_studio_pack",
  PLUGIN_STUDIO_PREVIEW_START: "plugin_studio_preview_start",
  PLUGIN_STUDIO_PREVIEW_STATUS: "plugin_studio_preview_status",
  PLUGIN_STUDIO_PREVIEW_STOP: "plugin_studio_preview_stop",
  PLUGIN_STUDIO_DEV_INSTALL: "plugin_studio_dev_install",
  CHANNEL_CONFIG_GET: "channel_config_get",
  CHANNEL_CONFIG_SET: "channel_config_set",
  CHANNEL_ACCOUNT_CREATE: "channel_account_create",
  CHANNEL_ACCOUNT_DELETE: "channel_account_delete",
  CHANNEL_SECRET_SET: "channel_secret_set",
  CHANNEL_SECRET_PRESENT: "channel_secret_present",
  CHANNEL_PENDING_PEERS: "channel_pending_peers",
  CHANNEL_PEER_APPROVE: "channel_peer_approve",
  CHANNEL_PEER_IGNORE: "channel_peer_ignore",
  CHANNEL_SEND_TEXT: "channel_send_text",
  CHANNEL_CONNECTOR_START: "channel_connector_start",
  CHANNEL_CONNECTOR_STATUS: "channel_connector_status",
  /** 哪些账号没有收消息连接（目前只有飞书按账号上报，Q148）。 */
  CHANNEL_ACCOUNT_INBOUND_STATUS: "channel_account_inbound_status",
  CHANNEL_CONNECTOR_STOP: "channel_connector_stop",
  /** 微信走扫码授权，账号 id 与凭据都由服务端在确认时下发，不填 AppKey/AppSecret。 */
  CHANNEL_WECHAT_QR_START: "channel_wechat_qr_start",
  CHANNEL_WECHAT_QR_POLL: "channel_wechat_qr_poll",
  CHANNEL_WECHAT_QR_CANCEL: "channel_wechat_qr_cancel",
  CHANNEL_WECHAT_ACCOUNT_CREATE: "channel_wechat_account_create",
  CHANNEL_WECHAT_ACCOUNT_REAUTHORIZE: "channel_wechat_account_reauthorize",
  // ---- 手机随行（docs/手机随行配对方案.md） ----
  MOBILE_STATUS: "mobile_status",
  MOBILE_PAIRING_START: "mobile_pairing_start",
  MOBILE_PAIRING_CANCEL: "mobile_pairing_cancel",
  MOBILE_PAIR_DECIDE: "mobile_pair_decide",
  MOBILE_DEVICE_RENAME: "mobile_device_rename",
  MOBILE_DEVICE_REVOKE: "mobile_device_revoke",
  MOBILE_DEVICE_SAFETY_SET: "mobile_device_safety_set",
  MOBILE_DEVICE_SAFETY_KEY_CLEAR: "mobile_device_safety_key_clear",
  MOBILE_SAFETY_KEY_DECIDE: "mobile_safety_key_decide",
  THREAD_SAFETY_SET: "thread_safety_set",
  THREAD_SAFETY_SNAPSHOT: "thread_safety_snapshot",
  THREAD_SAFETY_INHERIT: "thread_safety_inherit",
  THREAD_SAFETY_GLOBAL_SET: "thread_safety_global_set",
  THREAD_SAFETY_IMPORT: "thread_safety_import",
  THREAD_ACCESS_SCOPE_SET: "thread_access_scope_set",
  THREAD_ACCESS_SCOPE_SNAPSHOT: "thread_access_scope_snapshot",
  THREAD_ACCESS_SCOPE_INHERIT: "thread_access_scope_inherit",
  PLUGIN_THREAD_ACTIVATION_SYNC: "plugin_thread_activation_sync",
  MOBILE_SET_ENABLED: "mobile_set_enabled",
  MOBILE_PUSH: "mobile_push", // 手机桥三条命令（推帧 / 回执 / 宿主投影），契约见 mobileBridgeCommands.ts
  MOBILE_ACK: "mobile_ack",
  MOBILE_BRIDGE_INPUT: "mobile_bridge_input",
  MOBILE_PUSH_KEY_STATUS: "mobile_push_key_status",
  MOBILE_PUSH_KEY_IMPORT: "mobile_push_key_import",
  MOBILE_PUSH_KEY_REMOVE: "mobile_push_key_remove",
  MOBILE_PUSH_TEST: "mobile_push_test",
  MOBILE_NOTIFY: "mobile_notify",
  MOBILE_RELAY_URL_GET: "mobile_relay_url_get",
  MOBILE_RELAY_URL_SET: "mobile_relay_url_set",
  MOBILE_RELAY_STATE_GET: "mobile_relay_state_get", // `mobile_relay_state` 冷启动补读（events.md §5.3）
  MOBILE_RELAY_SET_ENABLED: "mobile_relay_set_enabled", // 中转单独开关；关只断控制连接、不作废 rv
  MOBILE_BETA_SET: "mobile_beta_set", // 设置页「手机连接（Beta）」总闸（0.4.4 默认关）
  MOBILE_SECRET_ARM: "mobile_secret_arm", // 手机填密钥卡（§6.22），契约见 mobileSecretCommands.ts
  MOBILE_SECRET_CLAIM: "mobile_secret_claim",
  MOBILE_SECRET_SETTLE: "mobile_secret_settle",
  MOBILE_COLLEAGUE_ARM: "mobile_colleague_arm", // 手机确认同事卡（同事接口 §6），契约同上
  MOBILE_COLLEAGUE_CLAIM: "mobile_colleague_claim",
  MOBILE_COLLEAGUE_SETTLE: "mobile_colleague_settle",
  GLOBAL_WORKER_INSTALL_PREVIEW: "global_worker_install_preview",
  GLOBAL_WORKER_INSTALL: "global_worker_install",
  GLOBAL_WORKER_LIST: "global_worker_list",
  GLOBAL_WORKER_SET_ENABLED: "global_worker_set_enabled",
  GLOBAL_WORKER_UNINSTALL: "global_worker_uninstall",
  PLUGIN_WORKER_INVOKE: "plugin_worker_invoke",
  // 对话内插件暂停卡片「继续」（Q312），契约见 `pluginControlCommands.ts`
  PLUGIN_CONTROL_STATUS: "plugin_control_status",
  PLUGIN_CONTROL_RESUME: "plugin_control_resume",
  PLUGIN_WORKER_AUDIT_LIST: "plugin_worker_audit_list",
  PLUGIN_WORKER_RUNTIME_LIST: "plugin_worker_runtime_list",
  PLUGIN_WORKER_LIFECYCLE_REPLAY: "plugin_worker_lifecycle_replay",
  PLUGIN_WORKER_STATUS: "plugin_worker_status",
  PLUGIN_WORKER_CANCEL: "plugin_worker_cancel",
  PLUGIN_WORKER_ISSUE_FILE_TOKEN: "plugin_worker_issue_file_token",
  PLUGIN_WORKER_GRANT_POLICY: "plugin_worker_grant_policy",
  PLUGIN_WORKER_POLICY_LIST: "plugin_worker_policy_list",
  PLUGIN_WORKER_GRANT_PERMISSION: "plugin_worker_grant_permission",
  PLUGIN_WORKER_PERMISSION_LIST: "plugin_worker_permission_list",
  PLUGIN_WORKER_GRANT_SERVICE_POLICY: "plugin_worker_grant_service_policy",
  PLUGIN_WORKER_SERVICE_POLICY_LIST: "plugin_worker_service_policy_list",
  PLUGIN_RESIDENT_LIST: "plugin_resident_list",
  PLUGIN_RESIDENT_SET: "plugin_resident_set",
  PLUGIN_THREAD_ACTIVATE: "plugin_thread_activate",
  THREAD_LINK_SET: "thread_link_set",
  THREAD_LINK_REMOVE: "thread_link_remove",
  THREAD_LINK_REMOVE_ALL: "thread_link_remove_all",
  THREAD_LINK_PROMOTE: "thread_link_promote",
  THREAD_LINK_REORDER: "thread_link_reorder",
  THREAD_LINK_LIST: "thread_link_list",

  // ---- sync / notifications 域（宿主统一同步调度，契约见 `syncCommands.ts`） ----
  SYNC_ACTIVATE: "sync_activate",
  SYNC_DEACTIVATE: "sync_deactivate",
  SYNC_RECONNECT: "sync_reconnect",
  SYNC_NOTE_REVISIONS: "sync_note_revisions",
  SYNC_PULL_NOW: "sync_pull_now",
  SYNC_STATUS: "sync_status",
  NOTIFICATIONS_LIST: "notifications_list",
  NOTIFICATIONS_MARK: "notifications_mark",
  NOTIFICATIONS_READ_ALL: "notifications_read_all",
  DISPATCH_ALLOWLIST_LIST: "dispatch_allowlist_list",
  DISPATCH_ALLOWLIST_SET: "dispatch_allowlist_set",
  DISPATCH_ALLOWLIST_REMOVE: "dispatch_allowlist_remove",
  APPROVAL_GET: "approval_get",
  APPROVAL_DECIDE: "approval_decide",
  THREAD_QUESTION_ADD: "thread_question_add",
  THREAD_QUESTION_LIST: "thread_question_list",
  THREAD_QUESTION_PENDING_ALL: "thread_question_pending_all",
  THREAD_QUESTION_ANSWER: "thread_question_answer",
  THREAD_QUESTION_ANSWER_BATCH: "thread_question_answer_batch",
  THREAD_QUESTION_VOID: "thread_question_void",
  THREAD_QUESTION_CLAIM: "thread_question_claim",
  THREAD_QUESTION_SETTLE: "thread_question_settle",
  THREAD_QUESTION_CARD_SETTLED: "thread_question_card_settled",
  // ---- thread_schedule 域（对话定时：列表 / 取消 / 删除 / 暂停恢复 / 到点认领 / 运行记录） ----
  THREAD_SCHEDULE_LIST: "thread_schedule_list",
  THREAD_SCHEDULE_CANCEL: "thread_schedule_cancel",
  THREAD_SCHEDULE_DELETE: "thread_schedule_delete",
  THREAD_SCHEDULE_SET_PAUSED: "thread_schedule_set_paused",
  THREAD_SCHEDULE_PENDING: "thread_schedule_pending",
  THREAD_SCHEDULE_CLAIM: "thread_schedule_claim",
  THREAD_SCHEDULE_SETTLE: "thread_schedule_settle",
  THREAD_SCHEDULE_RUNS_LIST: "thread_schedule_runs_list",
  THREAD_SCHEDULE_MARK_READ: "thread_schedule_mark_read",
  /** HTML 预览注释：截取被注释元素存成对话附件（契约见 `htmlAnnotationCommands.ts`）。 */
  HTML_ANNOTATION_CAPTURE: "html_annotation_capture",
  /** HTML 脚本预览会话（独立回环端口，契约见 `htmlPreviewCommands.ts`）。 */
  HTML_PREVIEW_SESSION_OPEN: "html_preview_session_open",
  HTML_PREVIEW_SESSION_CLOSE: "html_preview_session_close",

  // ---- collab 域（@同事转发，契约见 `collabCommands.ts`） ----
  COLLEAGUE_SHARE_CREATE: "colleague_share_create",
  COLLEAGUE_SHARE_LIST: "colleague_share_list",
  COLLEAGUE_SHARE_GET: "colleague_share_get",
  COLLEAGUE_SHARE_REPLY: "colleague_share_reply",
  COLLEAGUE_SHARE_MARK: "colleague_share_mark",
  COLLEAGUE_SHARE_AGENT_REQUEST_STATUS: "colleague_share_agent_request_status",
  COLLEAGUE_SHARE_SUMMARY: "colleague_share_summary",
  /** 只允许 UI 调用：宿主读 UB 快照自己构造触发。 */
  COLLEAGUE_SHARE_INTAKE_SUBMIT: "colleague_share_intake_submit",
} as const;

/* ------------------------------------------------------------------ *
 * 命令契约登记：args / result 的手写映射
 *
 * **为什么存在**：`invokeCommand<T>(cmd, args)` 的 `T` 与 `args` 对 `cmd` 是
 * **无约束**的，调用方可以随便填泛型和字段，TypeScript 无法拦截"命令名 vs 返回
 * 类型"的漂移。`CommandContracts` 是 P1-5 类型真相源（codegen）落地前的**手写
 * 契约占位**：让仅登记过的命令走强类型通道（`invokeCmd`，见 `src/platform/invoke.ts`）。
 *
 * **生命周期**：本接口是**过渡产物**，P1-5 完成后由生成器输出的 `.d.ts` 替换，无沉没成本。
 *
 * **登记准入**：
 * - 只登记**已按 §2.3 规范迁移**的域。
 * - `_LEGACY` / `_DEPRECATED` 命令**禁止**登记——它们就是要被 TS 用旧路径报错推动迁移的。
 * - 新域在 P1-1b 对应步骤 PR 里**同 PR 内**追加登记。
 *
 * **不登记不是错误**：未登记命令仍走 `invokeCommand<T>`，强类型只是额外安全网，硬约束归 P1-5。
 *
 * @see docs/改造切片清单.md §P1-5
 * @see docs/执行记录.md "P1-1b 第 1/2 步评审修正 v3"
 * ------------------------------------------------------------------ */

import type {
  AccountScopeToken as GeneratedAccountScopeToken,
  CommandSignatures as GeneratedCommands,
} from "../generated/commands";
// 返回体提取工具类型（设计说明见该文件注释）。
import type { GeneratedCommandResult, GeneratedCommandSuccess } from "./commandResultTypes";
import type { CicdCommandContracts } from "./cicdCommands";
import type { CloudDriveCommandContracts } from "./cloudDriveCommands";
import type { GitForgeCommandContracts } from "./gitForgeCommands";
import type { IssueCommandContracts } from "./issueCommands";
import type { IssueSyncCommandContracts } from "./issueSyncCommands";
import type { IssueIntakeCommandContracts } from "./issueIntakeCommands";
import type { McpCommandContracts } from "./mcpCommands";
import type { CliCommandContracts } from "./cliCommands";
import type { PluginControlCommandContracts } from "./pluginControlCommands";
import type { PluginActivationCommandContracts } from "./pluginActivationCommands";
import type { PluginServicePolicyCommandContracts } from "./pluginServicePolicyCommands";
import type { PluginStarterCommandContracts } from "./pluginStarterCommands";
import type { PluginChatChipCommandContracts } from "./pluginChatChipCommands";
import type { ArchiveCommandContracts } from "./archiveCommands";
import type { WorkspaceRelocateCommandContracts } from "./workspaceRelocateCommands";
import type { PluginWindowCommandContracts } from "./pluginWindowCommands";
import type { PluginChipDragCommandContracts } from "./pluginChipDragCommands";
import type { SubagentBranchCommandContracts } from "./subagentBranchCommands";
import type { ThreadLinkCommandContracts } from "./threadLinkCommands";
import type { UiFontCommandContracts } from "./uiFontCommands";
import type { UiThemeCommandContracts } from "./uiThemeCommands";
import type { ThreadRecordCommandContracts } from "./threadRecordCommands";
import type { ScreenshotCommandContracts } from "./screenshotCommands";
import type { AgentModelCommandContracts } from "./agentModelCommands";
import type { ThreadScheduleCommandContracts } from "./threadScheduleCommands";
import type { SecretEnvCommandContracts } from "./secretEnvCommands";
import type { MediaCommandContracts } from "./mediaCommands";
import type { QrCodeCommandContracts } from "./qrCodeCommands";
import type { VoiceInputCommandContracts } from "./voiceInputCommands";
import type { DesktopNotifyCommandContracts } from "./desktopNotifyCommands";
import type { MacosCommandContracts } from "./macosCommands";
import type { WindowThreadCommandContracts } from "./windowThreadCommands";
import type { SyncCommandContracts } from "./syncCommands";
import type { FsWatchCommandContracts } from "./fsWatchCommands";
import type { ThreadQuestionCommandContracts } from "./threadQuestionCommands";
import type { ThreadSafetyCommandContracts } from "./threadSafetyCommands";
import type { HtmlAnnotationCommandContracts } from "./htmlAnnotationCommands";
import type { HtmlPreviewCommandContracts } from "./htmlPreviewCommands";
import type { OfficeCommandContracts } from "./officeCommands";
import type { CollabCommandContracts } from "./collabCommands";
import type { CredentialCommandContracts } from "./credentialCommands";
import type { MobileSecretCommandContracts } from "./mobileSecretCommands";
import type { AuthCommandContracts } from "./authCommands";
import type { MeCoreCommandContracts } from "./meCoreCommands";
import type { MobileBridgeCommandContracts } from "./mobileBridgeCommands";
// tap_data 域（主页配置 + 浏览历史 / 统计 DB）与 browser_identity / browser_credential 的契约。
import type { BrowserDataCommandContracts } from "./browserDataCommands";
// storage_reset 域（S6）与启动完整性检查的契约。
import type { StorageResetCommandContracts } from "./storageResetCommands";
import type { DataRecoveryCommandContracts } from "./dataRecoveryCommands";

// ui_pref 域（Phase 2a）
type UiPrefGetCommand = GeneratedCommands["uiPrefGet"];
type UiPrefSetCommand = GeneratedCommands["uiPrefSet"];
type UiPrefListCommand = GeneratedCommands["uiPrefList"];

// window 域（Phase 2a）
type WindowStartDraggingCommand = GeneratedCommands["windowStartDragging"];
type WindowMinimizeCommand = GeneratedCommands["windowMinimize"];
type WindowToggleMaximizeCommand = GeneratedCommands["windowToggleMaximize"];
type WindowIsMaximizedCommand = GeneratedCommands["windowIsMaximized"];
type WindowCloseCommand = GeneratedCommands["windowClose"];
type WindowEnsureTrayCommand = GeneratedCommands["windowEnsureTray"];
type WindowHideToTrayCommand = GeneratedCommands["windowHideToTray"];
type AppExitCommand = GeneratedCommands["appExit"];
type WindowTrayExitRespondCommand = GeneratedCommands["windowTrayExitRespond"];
type WindowLockSizeCommand = GeneratedCommands["windowLockSize"];
type WindowUnlockSizeCommand = GeneratedCommands["windowUnlockSize"];
type WindowGetSystemThemeCommand = GeneratedCommands["windowGetSystemTheme"];
type WindowSetBackdropCommand = GeneratedCommands["windowSetBackdrop"];
type WindowSetFormCommand = GeneratedCommands["windowSetForm"];
type WindowSetIslandLayoutCommand = GeneratedCommands["windowSetIslandLayout"];
type WindowSetIslandBackdropCommand = GeneratedCommands["windowSetIslandBackdrop"];
type WindowGetFormCommand = GeneratedCommands["windowGetForm"];

// storage 域（Phase 2a）
type StorageUserConfigGetCommand = GeneratedCommands["storageUserConfigGet"];
type StorageUserConfigSaveCommand = GeneratedCommands["storageUserConfigSave"];
type StorageDirectorySizeCommand = GeneratedCommands["storageDirectorySize"];
type StorageOverviewCommand = GeneratedCommands["storageOverview"];
type StorageMigrateCommand = GeneratedCommands["storageMigrate"];
// data_recovery 域（0.4.0 P0-2）

// workspace 域
type WorkspaceGetStateCommand = GeneratedCommands["workspaceGetState"];
type WorkspaceSetGlobalCommand = GeneratedCommands["workspaceSetGlobal"];
type WorkspaceOpenCommand = GeneratedCommands["workspaceOpen"];
type WorkspaceSetActiveCommand = GeneratedCommands["workspaceSetActive"];
type WorkspaceSetHomeCommand = GeneratedCommands["workspaceSetHome"];
type WorkspaceRegisterExistingCommand = GeneratedCommands["workspaceRegisterExisting"];
type WorkspaceIntegrityReportCommand = GeneratedCommands["workspaceIntegrityReport"];
type WorkspaceReconcilePreviewCommand = GeneratedCommands["workspaceReconcilePreview"];
type WorkspaceReconcileConfirmCommand = GeneratedCommands["workspaceReconcileConfirm"];
type WorkspaceRegisterRemoteCommand = GeneratedCommands["workspaceRegisterRemote"];
type WorkspaceCreateCompositeCommand = GeneratedCommands["workspaceCreateComposite"];
type WorkspaceCompositeListMembersCommand = GeneratedCommands["workspaceCompositeListMembers"];
type WorkspaceCompositeReplaceMembersCommand =
  GeneratedCommands["workspaceCompositeReplaceMembers"];
type WorkspaceDetectNestedGitCommand = GeneratedCommands["workspaceDetectNestedGit"];
type WorkspaceConvertToCompositeCommand = GeneratedCommands["workspaceConvertToComposite"];
type WorkspaceRenameCommand = GeneratedCommands["workspaceRename"];
type WorkspaceSetPinnedCommand = GeneratedCommands["workspaceSetPinned"];
type WorkspaceSetOrderCommand = GeneratedCommands["workspaceSetOrder"];
type WorkspaceDeleteCommand = GeneratedCommands["workspaceDelete"];

// ssh 域（SSH 远程项目）
type SshProfileListCommand = GeneratedCommands["sshProfileList"];
type SshProfileSaveCommand = GeneratedCommands["sshProfileSave"];
type SshProfileDeleteCommand = GeneratedCommands["sshProfileDelete"];
type SshTestConnectionCommand = GeneratedCommands["sshTestConnection"];
type SshTestConnectionDraftCommand = GeneratedCommands["sshTestConnectionDraft"];
type SshTrustHostCommand = GeneratedCommands["sshTrustHost"];
type SshListRemoteDirCommand = GeneratedCommands["sshListRemoteDir"];

// terminal 域（工作区常驻 terminal session）
type TerminalListCommand = GeneratedCommands["terminalList"];
type TerminalCreateCommand = GeneratedCommands["terminalCreate"];
type TerminalReadCommand = GeneratedCommands["terminalRead"];
type TerminalReadChunkCommand = GeneratedCommands["terminalReadChunk"];
type TerminalLiveOutputReadCommand = GeneratedCommands["terminalLiveOutputRead"];
type TerminalResizeCommand = GeneratedCommands["terminalResize"];
type TerminalWriteCommand = GeneratedCommands["terminalWrite"];
type TerminalKillCommand = GeneratedCommands["terminalKill"];
type TerminalCloseAgentThreadCommand = GeneratedCommands["terminalCloseAgentThread"];
type TerminalHistoryRecordCommand = GeneratedCommands["terminalHistoryRecord"];
type TerminalHistoryListCommand = GeneratedCommands["terminalHistoryList"];
type TerminalHistoryClearCommand = GeneratedCommands["terminalHistoryClear"];

// focus 域
type FocusListTargetsCommand = GeneratedCommands["focusListTargets"];
type FocusPreviewCommand = GeneratedCommands["focusPreview"];
type FocusSnapshotCommand = GeneratedCommands["focusSnapshot"];
type FocusWatchStartCommand = GeneratedCommands["focusWatchStart"];
type FocusWatchStopCommand = GeneratedCommands["focusWatchStop"];
type FocusConfigListCommand = GeneratedCommands["focusConfigList"];
type FocusConfigPutCommand = GeneratedCommands["focusConfigPut"];
type FocusConfigMoveCommand = GeneratedCommands["focusConfigMove"];
type FocusVersionRecordCommand = GeneratedCommands["focusVersionRecord"];
type FocusVersionListCommand = GeneratedCommands["focusVersionList"];
type FocusVersionDeleteCommand = GeneratedCommands["focusVersionDelete"];
type FocusTerminalWatchStartCommand = GeneratedCommands["focusTerminalWatchStart"];
type FocusTerminalExcerptCommand = GeneratedCommands["focusTerminalExcerpt"];
type FocusTerminalGrantCommand = GeneratedCommands["focusTerminalGrant"];
type FocusTerminalRevokeCommand = GeneratedCommands["focusTerminalRevoke"];
type FocusTerminalRevokeShellCommand = GeneratedCommands["focusTerminalRevokeShell"];
type FocusRemoteBindCommand = GeneratedCommands["focusRemoteBind"];
type FocusRemoteUnbindCommand = GeneratedCommands["focusRemoteUnbind"];
type FocusRemoteSendCommand = GeneratedCommands["focusRemoteSend"];
type FocusRemoteRecentSendersCommand = GeneratedCommands["focusRemoteRecentSenders"];
type FocusFileWatchStartCommand = GeneratedCommands["focusFileWatchStart"];
type FocusFilePeekCommand = GeneratedCommands["focusFilePeek"];
type FocusPickBootstrapCommand = GeneratedCommands["focusPickBootstrap"];
type FocusPickSubmitCommand = GeneratedCommands["focusPickSubmit"];
type FocusPickCancelCommand = GeneratedCommands["focusPickCancel"];
type TeamPolicyGetCommand = GeneratedCommands["teamPolicyGet"];
type TeamRoleListCommand = GeneratedCommands["teamRoleList"];
type TeamRoleSaveCommand = GeneratedCommands["teamRoleSave"];
type TeamRoleDeleteCommand = GeneratedCommands["teamRoleDelete"];
type TeamListCommand = GeneratedCommands["teamList"];
type TeamSaveCommand = GeneratedCommands["teamSave"];
type TeamDeleteCommand = GeneratedCommands["teamDelete"];
type TeamPresetSeedClaimCommand = GeneratedCommands["teamPresetSeedClaim"];
type TeamConversationListCommand = GeneratedCommands["teamConversationList"];
type TeamConversationBindCommand = GeneratedCommands["teamConversationBind"];
type TeamConversationUnbindCommand = GeneratedCommands["teamConversationUnbind"];
type TeamConversationSetWorkspaceCommand = GeneratedCommands["teamConversationSetWorkspace"];
type TeamWorkspaceChangeListCommand = GeneratedCommands["teamWorkspaceChangeList"];
type TeamRoleMemoryListCommand = GeneratedCommands["teamRoleMemoryList"];
type TeamRoleMemoryDeleteCommand = GeneratedCommands["teamRoleMemoryDelete"];
type TeamTaskListCommand = GeneratedCommands["teamTaskList"];
type TeamLeadMessageCommand = GeneratedCommands["teamLeadMessage"];
type TeamRoleExperienceListCommand = GeneratedCommands["teamRoleExperienceList"];
type TeamRoleExperienceDeleteCommand = GeneratedCommands["teamRoleExperienceDelete"];
type TeamRoleKnowledgeListCommand = GeneratedCommands["teamRoleKnowledgeList"];
type TeamRoleKnowledgeImportCommand = GeneratedCommands["teamRoleKnowledgeImport"];
type TeamRoleKnowledgeDeleteCommand = GeneratedCommands["teamRoleKnowledgeDelete"];

// thread 域（Phase 2b）
type ThreadListCommand = GeneratedCommands["threadList"];
type ThreadCreateCommand = GeneratedCommands["threadCreate"];
type ThreadUpdateCommand = GeneratedCommands["threadUpdate"];
type ThreadSetWorkspaceCommand = GeneratedCommands["threadSetWorkspace"];
type ThreadForkCommand = GeneratedCommands["threadFork"];
type ThreadPromoteSubagentCommand = GeneratedCommands["threadPromoteSubagent"];
type ThreadWorktreeListCommand = GeneratedCommands["threadWorktreeList"];
type ThreadWorktreeFinishCommand = GeneratedCommands["threadWorktreeFinish"];
type ThreadDeleteCommand = GeneratedCommands["threadDelete"];
type ThreadMessagesLoadCommand = GeneratedCommands["threadMessagesLoad"];
type ThreadMessagesLoadPageCommand = GeneratedCommands["threadMessagesLoadPage"];
type ThreadUserMessagesListCommand = GeneratedCommands["threadUserMessagesList"];
type ThreadMessagesSaveCommand = GeneratedCommands["threadMessagesSave"];
type ThreadMessagesPatchCommand = GeneratedCommands["threadMessagesPatch"];
type ThreadMessagesBackupCommand = GeneratedCommands["threadMessagesBackup"];
type ThreadSearchCommand = GeneratedCommands["threadSearch"];

// fs / office（Phase 4）
type FsWriteTextCommand = GeneratedCommands["fsWriteText"];
type FsReadTextCommand = GeneratedCommands["fsReadText"];
type FsReadTextHeadCommand = GeneratedCommands["fsReadTextHead"];
type FsReadAsDataUrlCommand = GeneratedCommands["fsReadAsDataUrl"];
type FsStatCommand = GeneratedCommands["fsStat"];
type FsReadImageThumbnailCommand = GeneratedCommands["fsReadImageThumbnail"];
type EditGrantPathCommand = GeneratedCommands["editGrantPath"];
type EditChangesListCommand = GeneratedCommands["editChangesList"];
type EditChangeDiffCommand = GeneratedCommands["editChangeDiff"];
type EditChangesKeepCommand = GeneratedCommands["editChangesKeep"];
type EditChangeSetBaselineCommand = GeneratedCommands["editChangeSetBaseline"];
type EditChangesUndoCommand = GeneratedCommands["editChangesUndo"];
type EditChangesFindByPathCommand = GeneratedCommands["editChangesFindByPath"];
type SecretEnvListCommand = GeneratedCommands["secretEnvList"];
type SecretEnvDeleteCommand = GeneratedCommands["secretEnvDelete"];
type SecretEnvRevealCommand = GeneratedCommands["secretEnvReveal"];
type SecretEnvTokenGrantCommand = GeneratedCommands["secretEnvTokenGrant"];
type SecretEnvRemoteHostsListCommand = GeneratedCommands["secretEnvRemoteHostsList"];
type SecretEnvRemoteGrantCommand = GeneratedCommands["secretEnvRemoteGrant"];
type SecretEnvRemoteSetAllowedCommand = GeneratedCommands["secretEnvRemoteSetAllowed"];
type SecretEnvRemoteRevokeCommand = GeneratedCommands["secretEnvRemoteRevoke"];
type MemoryListCommand = GeneratedCommands["memoryList"];
type MemoryCreateCommand = GeneratedCommands["memoryCreate"];
type MemoryUpdateCommand = GeneratedCommands["memoryUpdate"];
type MemoryDeleteCommand = GeneratedCommands["memoryDelete"];
type ThreadMemoryListCommand = GeneratedCommands["threadMemoryList"];
type ThreadMemoryUpdateCommand = GeneratedCommands["threadMemoryUpdate"];
type ThreadMemoryDeleteCommand = GeneratedCommands["threadMemoryDelete"];
type ProjectRulesListCommand = GeneratedCommands["projectRulesList"];
type ProjectRulesReadCommand = GeneratedCommands["projectRulesRead"];
type ProjectRulesWriteCommand = GeneratedCommands["projectRulesWrite"];

// browser_tab 域（编辑工作区内嵌浏览器标签）
type BrowserTabCreateCommand = GeneratedCommands["browserTabCreate"];
type BrowserTabSetBoundsCommand = GeneratedCommands["browserTabSetBounds"];
type BrowserTabSetZoomCommand = GeneratedCommands["browserTabSetZoom"];
type BrowserTabSetVisibleCommand = GeneratedCommands["browserTabSetVisible"];
type BrowserTabCapturePreviewCommand = GeneratedCommands["browserTabCapturePreview"];
type BrowserTabNavigateCommand = GeneratedCommands["browserTabNavigate"];
type BrowserTabGoBackCommand = GeneratedCommands["browserTabGoBack"];
type BrowserTabGoForwardCommand = GeneratedCommands["browserTabGoForward"];
type BrowserTabSetThemeCommand = GeneratedCommands["browserTabSetTheme"];
type BrowserTabCloseCommand = GeneratedCommands["browserTabClose"];
type BrowserTabReconcileCommand = GeneratedCommands["browserTabReconcile"];
type BrowserTabOpenExternalCommand = GeneratedCommands["browserTabOpenExternal"];
type BrowserTabFetchFaviconCommand = GeneratedCommands["browserTabFetchFavicon"];
type BrowserTabAgentStopCommand = GeneratedCommands["browserTabAgentStop"];
type BrowserHistoryMenuCommand = GeneratedCommands["browserHistoryMenu"];
type PluginHostServiceInvokeCommand = GeneratedCommands["pluginHostServiceInvoke"];
type PluginTopbarSnapshotCommand = GeneratedCommands["pluginTopbarSnapshot"];
type PluginTopbarSurfaceOpenCommand = GeneratedCommands["pluginTopbarSurfaceOpen"];
type PluginEditorOpenCommand = GeneratedCommands["pluginEditorOpen"];
type PluginEditorSaveCommand = GeneratedCommands["pluginEditorSave"];
type PluginIconDataUrlCommand = GeneratedCommands["pluginIconDataUrl"];
type PluginI18nMessagesCommand = GeneratedCommands["pluginI18nMessages"];
type PluginInstallPreviewCommand = GeneratedCommands["pluginInstallPreview"];
type PluginInstallCommand = GeneratedCommands["pluginInstall"];
type PluginCredentialsListCommand = GeneratedCommands["pluginCredentialsList"];
type PluginCredentialSetCommand = GeneratedCommands["pluginCredentialSet"];
type PluginCredentialDeleteCommand = GeneratedCommands["pluginCredentialDelete"];
type PluginOauthClientSecretSetCommand = GeneratedCommands["pluginOauthClientSecretSet"];
type PluginOauthClientSecretDeleteCommand = GeneratedCommands["pluginOauthClientSecretDelete"];
type PluginOauthBeginCommand = GeneratedCommands["pluginOauthBegin"];
type PluginOauthDisconnectCommand = GeneratedCommands["pluginOauthDisconnect"];
type PluginScheduleListCommand = GeneratedCommands["pluginScheduleList"];
type PluginScheduleSetEnabledCommand = GeneratedCommands["pluginScheduleSetEnabled"];
type PluginScheduleSetPausedCommand = GeneratedCommands["pluginScheduleSetPaused"];
type PluginScheduleRetryCommand = GeneratedCommands["pluginScheduleRetry"];
type PluginEnableCommand = GeneratedCommands["pluginEnable"];
type PluginDisableCommand = GeneratedCommands["pluginDisable"];
type PluginUninstallCommand = GeneratedCommands["pluginUninstall"];
type PluginStorageOverviewCommand = GeneratedCommands["pluginStorageOverview"];
type PluginAiRuntimeInvokeCommand = GeneratedCommands["pluginAiRuntimeInvoke"];
type PluginWorkspaceOpenCommand = GeneratedCommands["pluginWorkspaceOpen"];
type PluginWorkspaceCloseCommand = GeneratedCommands["pluginWorkspaceClose"];
type PluginWorkspacePublishContextCommand = GeneratedCommands["pluginWorkspacePublishContext"];
type PluginWorkspaceKvGetCommand = GeneratedCommands["pluginWorkspaceKvGet"];
type PluginWorkspaceKvSetCommand = GeneratedCommands["pluginWorkspaceKvSet"];
type PluginWorkspaceKvDeleteCommand = GeneratedCommands["pluginWorkspaceKvDelete"];
type PluginWorkspaceStorageUsageCommand = GeneratedCommands["pluginWorkspaceStorageUsage"];
type PluginWorkspaceBlobBeginCommand = GeneratedCommands["pluginWorkspaceBlobBegin"];
type PluginWorkspaceBlobChunkCommand = GeneratedCommands["pluginWorkspaceBlobChunk"];
type PluginWorkspaceBlobCommitCommand = GeneratedCommands["pluginWorkspaceBlobCommit"];
type PluginWorkspaceBlobAbortCommand = GeneratedCommands["pluginWorkspaceBlobAbort"];
type PluginWorkspaceBlobDeleteCommand = GeneratedCommands["pluginWorkspaceBlobDelete"];
type PluginWorkspaceBlobListCommand = GeneratedCommands["pluginWorkspaceBlobList"];
type PluginWorkspaceBlobResolveCommand = GeneratedCommands["pluginWorkspaceBlobResolve"];
type PluginWorkspaceOpenExternalCommand = GeneratedCommands["pluginWorkspaceOpenExternal"];
type PluginWorkspaceCaptureAttachmentCommand =
  GeneratedCommands["pluginWorkspaceCaptureAttachment"];
type PluginWorkspaceAgentTriggerAuditCommand =
  GeneratedCommands["pluginWorkspaceAgentTriggerAudit"];

/** 在 command codegen 更新前与 Rust `PluginInstallGrantSelection` 保持一致。 */
export interface PluginInstallGrantSelection {
  permission: string;
  worker?: string;
}

/** 与宿主一致，直接复用生成类型（含 `declined`）。 */
export type PluginWorkspacePermissionState =
  import("../generated/commands").PluginWorkspacePermissionState;
type FsListDirCommand = GeneratedCommands["fsListDir"];
type FsOpenPathCommand = GeneratedCommands["fsOpenPath"];
type FsOpenInBrowserCommand = GeneratedCommands["fsOpenInBrowser"];
type FsRevealInExplorerCommand = GeneratedCommands["fsRevealInExplorer"];
type FsListExternalEditorsCommand = GeneratedCommands["fsListExternalEditors"];
type FsDefaultBrowserCommand = GeneratedCommands["fsDefaultBrowser"];
type FsPathIconCommand = GeneratedCommands["fsPathIcon"];
type FsSystemAppIconCommand = GeneratedCommands["fsSystemAppIcon"];
type FsOpenInExternalEditorCommand = GeneratedCommands["fsOpenInExternalEditor"];
type FsListOpenHandlersCommand = GeneratedCommands["fsListOpenHandlers"];
type FsOpenWithHandlerCommand = GeneratedCommands["fsOpenWithHandler"];
type FsOpenWithDialogCommand = GeneratedCommands["fsOpenWithDialog"];
type CloudOpenCachedCommand = GeneratedCommands["cloudOpenCached"];
type CloudOpenCancelCommand = GeneratedCommands["cloudOpenCancel"];
type FsCreateFileCommand = GeneratedCommands["fsCreateFile"];
type FsCreateDirCommand = GeneratedCommands["fsCreateDir"];
type FsRenameCommand = GeneratedCommands["fsRename"];
type FsDeleteCommand = GeneratedCommands["fsDelete"];
type FsCopyPathCommand = GeneratedCommands["fsCopyPath"];
type FsTransferPathsCommand = GeneratedCommands["fsTransferPaths"];
type FsDownloadRemoteCommand = GeneratedCommands["fsDownloadRemote"];
type FsCopyToClipboardCommand = GeneratedCommands["fsCopyToClipboard"];
type FsClipboardFilePathsCommand = GeneratedCommands["fsClipboardFilePaths"];

// chat_attachment（Phase 4）
type ChatAttachmentCopyLocalCommand = GeneratedCommands["chatAttachmentCopyLocal"];
type ChatAttachmentSavePasteCommand = GeneratedCommands["chatAttachmentSavePaste"];

// agent_output（Phase 4）
type AgentOutputListCommand = GeneratedCommands["agentOutputList"];
type AgentOutputListRecentCommand = GeneratedCommands["agentOutputListRecent"];
type AgentOutputResolveCommand = GeneratedCommands["agentOutputResolve"];
type AgentOutputOpenCommand = GeneratedCommands["agentOutputOpen"];
type AgentOutputRevealCommand = GeneratedCommands["agentOutputReveal"];
type AgentOutputSaveAsCommand = GeneratedCommands["agentOutputSaveAs"];
type AgentOutputDeleteCommand = GeneratedCommands["agentOutputDelete"];
type AgentOutputCleanupCommand = GeneratedCommands["agentOutputCleanup"];

// skill_db（Phase 4）
type SkillDbListCommand = GeneratedCommands["skillDbList"];
type SkillDbToggleCommand = GeneratedCommands["skillDbToggle"];
type SkillDbRecordUsageCommand = GeneratedCommands["skillDbRecordUsage"];
type SkillDbRecordUsageBatchCommand = GeneratedCommands["skillDbRecordUsageBatch"];
type SkillDbSetCustomNameCommand = GeneratedCommands["skillDbSetCustomName"];

// skill_sync（Phase 4）
type SkillSyncNowCommand = GeneratedCommands["skillSyncNow"];
type SkillSyncFromSidecarCommand = GeneratedCommands["skillSyncFromSidecar"];
type SkillEnterpriseCatalogCommand = GeneratedCommands["skillEnterpriseCatalog"];
type SkillEnterpriseSyncCommand = GeneratedCommands["skillEnterpriseSync"];
type SkillEnterpriseInstalledCommand = GeneratedCommands["skillEnterpriseInstalled"];
type SkillEnterpriseInstallCommand = GeneratedCommands["skillEnterpriseInstall"];
type SkillEnterpriseUninstallCommand = GeneratedCommands["skillEnterpriseUninstall"];
type SkillEnterpriseSetUpdatePolicyCommand = GeneratedCommands["skillEnterpriseSetUpdatePolicy"];
type SkillEnterpriseInventorySyncCommand = GeneratedCommands["skillEnterpriseInventorySync"];
type SkillEnterpriseRegistrationsCommand = GeneratedCommands["skillEnterpriseRegistrations"];
type SkillEnterprisePublishCommand = GeneratedCommands["skillEnterprisePublish"];
type SkillEnterpriseDeleteCommand = GeneratedCommands["skillEnterpriseDelete"];
type SkillEnterpriseDetachCommand = GeneratedCommands["skillEnterpriseDetach"];
type SkillMarketplaceUninstallCommand = GeneratedCommands["skillMarketplaceUninstall"];

// skill_thirdparty（skills.sh 通道 + 通道内 skill 安装 / 卸载）
type SkillThirdpartyProviderStatusCommand = GeneratedCommands["skillThirdpartyProviderStatus"];
type SkillThirdpartyProviderInstallCommand = GeneratedCommands["skillThirdpartyProviderInstall"];
type SkillThirdpartyProviderUninstallCommand =
  GeneratedCommands["skillThirdpartyProviderUninstall"];
type SkillThirdpartySearchCommand = GeneratedCommands["skillThirdpartySearch"];
type SkillThirdpartyInstallCommand = GeneratedCommands["skillThirdpartyInstall"];
type SkillThirdpartyUninstallCommand = GeneratedCommands["skillThirdpartyUninstall"];

// task_storage（P3-任务中心 P1）：全部从生成签名推导，不手抄 wire shape。
type TaskListCommand = GeneratedCommands["taskList"];
type TaskGetCommand = GeneratedCommands["taskGet"];
type TaskSaveCommand = GeneratedCommands["taskSave"];
type TaskDeleteCommand = GeneratedCommands["taskDelete"];
type TaskRunListCommand = GeneratedCommands["taskRunList"];
type TaskRunGetCommand = GeneratedCommands["taskRunGet"];
type TaskRunSaveCommand = GeneratedCommands["taskRunSave"];
type TaskScriptSaveCommand = GeneratedCommands["taskScriptSave"];
type TaskScriptGetCommand = GeneratedCommands["taskScriptGet"];
type TaskNodeExecScriptCommand = GeneratedCommands["taskNodeExecScript"];
type PluginStudioGrantOpenCommand = GeneratedCommands["pluginStudioGrantOpen"];
type PluginStudioGrantStatusCommand = GeneratedCommands["pluginStudioGrantStatus"];
type PluginStudioGrantRevokeCommand = GeneratedCommands["pluginStudioGrantRevoke"];
type PluginStudioValidateCommand = GeneratedCommands["pluginStudioValidate"];
type PluginStudioPackCommand = GeneratedCommands["pluginStudioPack"];
type PluginStudioPreviewStartCommand = GeneratedCommands["pluginStudioPreviewStart"];
type PluginStudioPreviewStatusCommand = GeneratedCommands["pluginStudioPreviewStatus"];
type PluginStudioPreviewStopCommand = GeneratedCommands["pluginStudioPreviewStop"];
type PluginStudioDevInstallCommand = GeneratedCommands["pluginStudioDevInstall"];
type ChannelConfigGetCommand = GeneratedCommands["channelConfigGet"];
type ChannelConfigSetCommand = GeneratedCommands["channelConfigSet"];
type ChannelAccountCreateCommand = GeneratedCommands["channelAccountCreate"];
type ChannelAccountDeleteCommand = GeneratedCommands["channelAccountDelete"];
type ChannelSecretSetCommand = GeneratedCommands["channelSecretSet"];
type ChannelSecretPresentCommand = GeneratedCommands["channelSecretPresent"];
type ChannelPendingPeersCommand = GeneratedCommands["channelPendingPeers"];
type ChannelPeerApproveCommand = GeneratedCommands["channelPeerApprove"];
type ChannelPeerIgnoreCommand = GeneratedCommands["channelPeerIgnore"];
type ChannelSendTextCommand = GeneratedCommands["channelSendText"];
type ChannelConnectorStartCommand = GeneratedCommands["channelConnectorStart"];
type ChannelConnectorStatusCommand = GeneratedCommands["channelConnectorStatus"];
type ChannelAccountInboundStatusCommand = GeneratedCommands["channelAccountInboundStatus"];
type ChannelConnectorStopCommand = GeneratedCommands["channelConnectorStop"];
type ChannelWechatQrStartCommand = GeneratedCommands["channelWechatQrStart"];
type ChannelWechatQrPollCommand = GeneratedCommands["channelWechatQrPoll"];
type ChannelWechatQrCancelCommand = GeneratedCommands["channelWechatQrCancel"];
type ChannelWechatAccountCreateCommand = GeneratedCommands["channelWechatAccountCreate"];
type ChannelWechatAccountReauthorizeCommand = GeneratedCommands["channelWechatAccountReauthorize"];
type MobileStatusCommand = GeneratedCommands["mobileStatus"];
type MobilePairingStartCommand = GeneratedCommands["mobilePairingStart"];
type MobilePairingCancelCommand = GeneratedCommands["mobilePairingCancel"];
type MobilePairDecideCommand = GeneratedCommands["mobilePairDecide"];
type MobileDeviceRenameCommand = GeneratedCommands["mobileDeviceRename"];
type MobileDeviceRevokeCommand = GeneratedCommands["mobileDeviceRevoke"];
type MobileSetEnabledCommand = GeneratedCommands["mobileSetEnabled"];
type MobilePushKeyStatusCommand = GeneratedCommands["mobilePushKeyStatus"];
type MobilePushKeyImportCommand = GeneratedCommands["mobilePushKeyImport"];
type MobilePushKeyRemoveCommand = GeneratedCommands["mobilePushKeyRemove"];
type MobilePushTestCommand = GeneratedCommands["mobilePushTest"];
type MobileNotifyCommand = GeneratedCommands["mobileNotify"];
type MobileRelayUrlGetCommand = GeneratedCommands["mobileRelayUrlGet"];
type MobileRelayUrlSetCommand = GeneratedCommands["mobileRelayUrlSet"];
type MobileRelayStateGetCommand = GeneratedCommands["mobileRelayStateGet"];
type MobileRelaySetEnabledCommand = GeneratedCommands["mobileRelaySetEnabled"];
type MobileBetaSetCommand = GeneratedCommands["mobileBetaSet"];

// sidecar（Phase 4）
type SidecarLifecycleStateCommand = GeneratedCommands["sidecarLifecycleState"];
type SidecarRestartCommand = GeneratedCommands["sidecarRestart"];
type SidecarRestartIfUnknownCommand = GeneratedCommands["sidecarRestartIfUnknown"];

// agent clean subset（Phase 4）
type AgentAbortStreamCommand = GeneratedCommands["agentAbortStream"];
type AgentCancelSubagentCommand = GeneratedCommands["agentCancelSubagent"];
type AgentWorkersPollCommand = GeneratedCommands["agentWorkersPoll"];
type AgentWorkersClaimCommand = GeneratedCommands["agentWorkersClaim"];
type AgentWorkersSettleCommand = GeneratedCommands["agentWorkersSettle"];
type PeerInboxClaimCommand = GeneratedCommands["peerInboxClaim"];
type PeerInboxSettleCommand = GeneratedCommands["peerInboxSettle"];
type PeerInboxPendingCommand = GeneratedCommands["peerInboxPending"];
type AgentWorkersCancelCompactionCommand = GeneratedCommands["agentWorkersCancelCompaction"];
type AgentWorkersSteerCommand = GeneratedCommands["agentWorkersSteer"];
type AgentWorkersMessageCommand = GeneratedCommands["agentWorkersMessage"];
type AgentThreadSteerCommand = GeneratedCommands["agentThreadSteer"];
type AgentActiveStreamsCommand = GeneratedCommands["agentActiveStreams"];
type AgentSendMessageCommand = GeneratedCommands["agentSendMessage"];
type AgentSubmitToolApprovalCommand = GeneratedCommands["agentSubmitToolApproval"];
type AgentSubmitQuestionAnswerCommand = GeneratedCommands["agentSubmitQuestionAnswer"];

// skill marketplace：browse 入参 / 返回体与 install 的 passthrough 返回体
type SkillMarketplaceBrowseCommand = GeneratedCommands["skillMarketplaceBrowse"];
type SkillMarketplaceInstallCommand = GeneratedCommands["skillMarketplaceInstall"];

// ──────────────── storage.rs `storage_*` 域形状（P1-5 Phase 2a 移入 codegen） ────────────────
//
// P1-1b 第 10 步原先在此手写 `StorageUserConfigResponse` /
// `StorageSaveConfigRequest` / `StorageDirectorySizeInfo` /
// `StorageOverviewResult` / `StorageMigrateResult` 五个 wire shape。
// Phase 2a 起全部改从 `src/generated/commands.ts` 推导：
// - 返回体：`GeneratedCommandResult<StorageXxxCommand>`；
// - 入参：`Parameters<StorageXxxCommand>[N]` / 结构体整体 inline。
//
// `thread_*` 7 条命令 + `ThreadInfo` wire shape 已在 Phase 2b 迁入
// `CommandSignatures` / `src/generated/commands.ts::ThreadInfo` 真相源，原先
// 手写的 `ThreadInfoRow` interface 已删除；消费点通过 `CommandContracts[CMD.THREAD_*]`
// 的 `result` 字段或直接 `import type { ThreadInfo }` 访问 wire shape。

// ──────────────── agent.rs 两域形状（P1-1b 第 13 步） ────────────────
//
// 与 Step 7~12 同策略：保留 Rust 侧 wire shape，不在本步改 camelCase。
// `agent_send_message` 的入参是**嵌套结构体** `request: SendMessageRequest`：
// 顶层参数名 `request` 走 Tauri 默认 snake_case → camelCase 转换（已是
// camelCase 不变），**但结构体内部字段**由 `serde::Deserialize` 直接
// 反序列化、**保留 snake_case**（与 `storage_user_config_save::request` 同规则）。
//
// `agent_stream` / `agent_model_assignments_*` / `agent_submit_*` 等命令
// 返回 / 接收的是 sidecar HTTP 端点的 passthrough JSON，本步保留 `unknown` 粒度 wire shape；严格 schema 归 P1-5（与
// sidecar 真相源联动）。

/**
 * `agent_send_message` 的嵌套入参（对应 Rust `SendMessageRequest`）。
 *
 * 字段一律 snake_case wire shape。`history` / `image_attachments` /
 * `mention_users` / `explicit_skills` 等 list 字段 `undefined` 时宿主会
 * `unwrap_or_default()` 填空列表。`plan_context` 只在 chat_mode = "plan" /
 * "plan-follow-up" 时有语义。`chat_mode` 取 "chat"（只读）/ "agent"（缺省）/ "plan"，未知值 sidecar 回落 "agent"。
 */
export interface TaskBuilderNodeSchemaWire {
  type: string;
  label: string;
  inputs: Array<{
    id: string;
    dataType: string;
    required: boolean;
    cardinality: "single" | "list";
  }>;
  outputs: Array<{
    id: string;
    dataType: string;
    required: boolean;
    cardinality: "single" | "list";
  }>;
  configSchema: Record<string, unknown>;
  configFields: Record<
    string,
    {
      kind: string;
      wireKey: string;
      persist: boolean;
      builderWritable: boolean;
      default: unknown;
      enum?: readonly string[];
    }
  >;
  builderWritableKeys: string[];
  invariants: {
    anchor?: boolean;
    unique?: boolean;
    dynamicOutputsFrom?: string;
  };
}

export interface TaskBuilderContextWire {
  task_id?: string;
  node_schemas: TaskBuilderNodeSchemaWire[];
  graph: Record<string, unknown>;
  /** 对话页任务档：开放 task_list / task_new / task_open。 */
  multi_task?: boolean;
  drafts?: Array<{ task_id: string; name: string; saved: boolean }>;
  /** 画布下拉框里可选的模型 / 远端投递目标 / 工具白名单。 */
  resources?: Record<string, unknown>;
}

/**
 * `agent_send_message` 的 `request`：字段集合以生成的 `SendMessageRequest` 为准
 * （snake_case，宿主原样透传 sidecar）。下列字段在 Rust 侧是 `serde_json::Value`，
 * 前端的接口类型不满足 `JsonValue` 的索引签名，故按前端形状覆写。
 */
type AgentSendMessageJsonFields =
  | "history"
  | "image_attachments"
  | "plan_context"
  | "code_references"
  | "office_references"
  | "task_builder_context"
  | "task_builder_shell_policy";
type AgentSendMessageBase = Parameters<AgentSendMessageCommand>[0];
type AgentSendMessageRequest = Omit<AgentSendMessageBase, AgentSendMessageJsonFields> & {
  history?: unknown[];
  image_attachments?: unknown[];
  plan_context?: unknown;
  code_references?: unknown[];
  office_references?: unknown[];
  task_builder_context?: TaskBuilderContextWire;
  /** Builder shell 审批策略。 */
  task_builder_shell_policy?: "auto" | "once" | "always";
};

/**
 * 命令契约登记。
 *
 * 形状约定：
 * - **无参命令**：只写 `result` 字段，**不**写 `args`。
 * - **有参命令**：写 `args: {...}`，字段名遵循 Tauri 默认的 Rust snake_case → JS camelCase 转换。
 *
 * `invokeCmd` 用 `ContractArgs<K> extends undefined` 区分两种形态，见 `invoke.ts`。
 */
export interface CommandContracts
  extends
    GitForgeCommandContracts,
    CicdCommandContracts,
    IssueCommandContracts,
    IssueSyncCommandContracts,
    IssueIntakeCommandContracts,
    CloudDriveCommandContracts,
    SubagentBranchCommandContracts,
    McpCommandContracts,
    ThreadLinkCommandContracts,
    UiFontCommandContracts,
    UiThemeCommandContracts,
    ThreadRecordCommandContracts,
    ScreenshotCommandContracts,
    AgentModelCommandContracts,
    ThreadScheduleCommandContracts,
    SecretEnvCommandContracts,
    MediaCommandContracts,
    QrCodeCommandContracts,
    VoiceInputCommandContracts,
    DesktopNotifyCommandContracts,
    MacosCommandContracts,
    WindowThreadCommandContracts,
    PluginWindowCommandContracts,
    PluginChipDragCommandContracts,
    PluginControlCommandContracts,
    PluginActivationCommandContracts,
    PluginServicePolicyCommandContracts,
    PluginStarterCommandContracts,
    PluginChatChipCommandContracts,
    ArchiveCommandContracts,
    WorkspaceRelocateCommandContracts,
    SyncCommandContracts,
    FsWatchCommandContracts,
    ThreadQuestionCommandContracts,
    ThreadSafetyCommandContracts,
    HtmlAnnotationCommandContracts,
    HtmlPreviewCommandContracts,
    OfficeCommandContracts,
    CliCommandContracts,
    CollabCommandContracts,
    CredentialCommandContracts,
    MobileSecretCommandContracts,
    AuthCommandContracts,
    MeCoreCommandContracts,
    MobileBridgeCommandContracts,
    BrowserDataCommandContracts,
    StorageResetCommandContracts,
    DataRecoveryCommandContracts {
  [CMD.UPDATE_RELEASE_IMAGE_DATA_URL]: {
    args: { url: string };
    result: import("../generated/commands").ReleaseImageData;
  };

  // ---- ui_pref（P1-5 Phase 2a：入参 / 返回均由 `CommandSignatures` 推导） ----
  //
  // `uiPrefGet` 的 `Option<String>` → wire shape `string | null`；`uiPrefList`
  // 的 `Vec<(String, String)>` → `[string, string][]`。`uiPrefSet` 无返回值走
  // `GeneratedCommandResult`（将 `null` 压回 `void`，保持既有调用点语义）。
  [CMD.UI_PREF_GET]: {
    args: { key: Parameters<UiPrefGetCommand>[0] };
    result: GeneratedCommandResult<UiPrefGetCommand>;
  };
  [CMD.UI_PREF_SET]: {
    args: {
      key: Parameters<UiPrefSetCommand>[0];
      value: Parameters<UiPrefSetCommand>[1];
      scopeToken: Parameters<UiPrefSetCommand>[2];
    };
    result: GeneratedCommandResult<UiPrefSetCommand>;
  };
  [CMD.UI_PREF_LIST]: { result: GeneratedCommandResult<UiPrefListCommand> };

  // ---- window（P1-5 Phase 2a：入参 / 返回均由 `CommandSignatures` 推导） ----
  //
  // `CommandResult<()>` 的命令统一走 `GeneratedCommandResult<_>`：生成物中 wire
  // shape 是 `Result<null, _>.data = null`，该辅助类型压回 `void` 与旧契约等
  // 价，消费点 `await invokeCmd(...)` / `.catch(() => {})` 语义不变。
  //
  // `windowUnlockSize` 的 `min_w` / `min_h` 经 Tauri 默认 snake_case →
  // camelCase 转换 + specta 透传，生成参数名为 `minW` / `minH`，前端契约字段
  // 名直接取自 Rust 声明顺序（`Parameters<_>[2]` / `[3]`）。
  [CMD.WINDOW_START_DRAGGING]: { result: GeneratedCommandResult<WindowStartDraggingCommand> };
  [CMD.WINDOW_MINIMIZE]: { result: GeneratedCommandResult<WindowMinimizeCommand> };
  [CMD.WINDOW_TOGGLE_MAXIMIZE]: { result: GeneratedCommandResult<WindowToggleMaximizeCommand> };
  [CMD.WINDOW_IS_MAXIMIZED]: { result: GeneratedCommandResult<WindowIsMaximizedCommand> };
  [CMD.WINDOW_CLOSE]: { result: GeneratedCommandResult<WindowCloseCommand> };
  [CMD.WINDOW_ENSURE_TRAY]: {
    args: {
      showLabel: Parameters<WindowEnsureTrayCommand>[0];
      hideLabel: Parameters<WindowEnsureTrayCommand>[1];
      exitLabel: Parameters<WindowEnsureTrayCommand>[2];
    };
    result: GeneratedCommandResult<WindowEnsureTrayCommand>;
  };
  [CMD.WINDOW_HIDE_TO_TRAY]: {
    args: {
      showLabel: Parameters<WindowHideToTrayCommand>[0];
      hideLabel: Parameters<WindowHideToTrayCommand>[1];
      exitLabel: Parameters<WindowHideToTrayCommand>[2];
    };
    result: GeneratedCommandResult<WindowHideToTrayCommand>;
  };
  [CMD.APP_EXIT]: { result: GeneratedCommandResult<AppExitCommand> };
  [CMD.WINDOW_TRAY_EXIT_RESPOND]: {
    args: {
      requestId: Parameters<WindowTrayExitRespondCommand>[0];
      response: Parameters<WindowTrayExitRespondCommand>[1];
    };
    result: GeneratedCommandResult<WindowTrayExitRespondCommand>;
  };
  [CMD.WINDOW_LOCK_SIZE]: {
    args: {
      width: Parameters<WindowLockSizeCommand>[0];
      height: Parameters<WindowLockSizeCommand>[1];
    };
    result: GeneratedCommandResult<WindowLockSizeCommand>;
  };
  [CMD.WINDOW_UNLOCK_SIZE]: {
    args: {
      width: Parameters<WindowUnlockSizeCommand>[0];
      height: Parameters<WindowUnlockSizeCommand>[1];
      minW: Parameters<WindowUnlockSizeCommand>[2];
      minH: Parameters<WindowUnlockSizeCommand>[3];
    };
    result: GeneratedCommandResult<WindowUnlockSizeCommand>;
  };
  [CMD.WINDOW_GET_SYSTEM_THEME]: { result: GeneratedCommandResult<WindowGetSystemThemeCommand> };
  [CMD.WINDOW_SET_BACKDROP]: {
    args: {
      dark: Parameters<WindowSetBackdropCommand>[0];
      style?: Parameters<WindowSetBackdropCommand>[1];
    };
    result: GeneratedCommandResult<WindowSetBackdropCommand>;
  };
  [CMD.WINDOW_SET_FORM]: {
    args: { request: Parameters<WindowSetFormCommand>[0] };
    result: GeneratedCommandResult<WindowSetFormCommand>;
  };
  [CMD.WINDOW_SET_ISLAND_LAYOUT]: {
    args: { layout: Parameters<WindowSetIslandLayoutCommand>[0] };
    result: GeneratedCommandResult<WindowSetIslandLayoutCommand>;
  };
  [CMD.WINDOW_SET_ISLAND_BACKDROP]: {
    args: { enabled: Parameters<WindowSetIslandBackdropCommand>[0] };
    result: GeneratedCommandResult<WindowSetIslandBackdropCommand>;
  };
  [CMD.WINDOW_GET_FORM]: { result: GeneratedCommandResult<WindowGetFormCommand> };

  // ---- fs ----
  //
  // Rust 侧物理文件仍是 `media_download.rs`，只承载通用本地文件读写。
  [CMD.FS_WRITE_TEXT]: {
    args: { path: Parameters<FsWriteTextCommand>[0]; content: Parameters<FsWriteTextCommand>[1] };
    result: GeneratedCommandResult<FsWriteTextCommand>;
  };
  [CMD.FS_READ_TEXT]: {
    args: { path: Parameters<FsReadTextCommand>[0] };
    result: GeneratedCommandResult<FsReadTextCommand>;
  };
  [CMD.FS_READ_TEXT_HEAD]: {
    args: {
      path: Parameters<FsReadTextHeadCommand>[0];
      maxBytes: Parameters<FsReadTextHeadCommand>[1];
    };
    result: GeneratedCommandResult<FsReadTextHeadCommand>;
  };
  [CMD.FS_READ_AS_DATA_URL]: {
    args: { path: Parameters<FsReadAsDataUrlCommand>[0] };
    result: GeneratedCommandResult<FsReadAsDataUrlCommand>;
  };
  // office_create_pptx / docx_inspect / save_* / open_external / xlsx 会话 / office_version_* 等契约见 `officeCommands.ts`（经 `extends` 合并）。
  [CMD.FS_STAT]: {
    args: { path: Parameters<FsStatCommand>[0] };
    result: GeneratedCommandResult<FsStatCommand>;
  };
  [CMD.FS_LIST_DIR]: {
    args: { path: Parameters<FsListDirCommand>[0] };
    result: GeneratedCommandResult<FsListDirCommand>;
  };
  [CMD.FS_OPEN_PATH]: {
    args: { path: Parameters<FsOpenPathCommand>[0] };
    result: GeneratedCommandResult<FsOpenPathCommand>;
  };
  [CMD.FS_OPEN_IN_BROWSER]: {
    args: { path: Parameters<FsOpenInBrowserCommand>[0] };
    result: GeneratedCommandResult<FsOpenInBrowserCommand>;
  };
  [CMD.FS_REVEAL_IN_EXPLORER]: {
    args: { path: Parameters<FsRevealInExplorerCommand>[0] };
    result: GeneratedCommandResult<FsRevealInExplorerCommand>;
  };
  [CMD.FS_LIST_EXTERNAL_EDITORS]: {
    result: GeneratedCommandResult<FsListExternalEditorsCommand>;
  };
  [CMD.FS_DEFAULT_BROWSER]: { result: GeneratedCommandResult<FsDefaultBrowserCommand> };
  [CMD.FS_PATH_ICON]: {
    args: { path: Parameters<FsPathIconCommand>[0] };
    result: GeneratedCommandResult<FsPathIconCommand>;
  };
  [CMD.FS_SYSTEM_APP_ICON]: {
    args: { kind: Parameters<FsSystemAppIconCommand>[0] };
    result: GeneratedCommandResult<FsSystemAppIconCommand>;
  };
  [CMD.FS_OPEN_IN_EXTERNAL_EDITOR]: {
    args: {
      editorId: Parameters<FsOpenInExternalEditorCommand>[0];
      path: Parameters<FsOpenInExternalEditorCommand>[1];
      line: Parameters<FsOpenInExternalEditorCommand>[2];
    };
    result: GeneratedCommandResult<FsOpenInExternalEditorCommand>;
  };
  [CMD.FS_LIST_OPEN_HANDLERS]: {
    args: { path: Parameters<FsListOpenHandlersCommand>[0] };
    result: GeneratedCommandResult<FsListOpenHandlersCommand>;
  };
  [CMD.FS_OPEN_WITH_HANDLER]: {
    args: {
      path: Parameters<FsOpenWithHandlerCommand>[0];
      token: Parameters<FsOpenWithHandlerCommand>[1];
    };
    result: GeneratedCommandResult<FsOpenWithHandlerCommand>;
  };
  [CMD.FS_OPEN_WITH_DIALOG]: {
    args: { path: Parameters<FsOpenWithDialogCommand>[0] };
    result: GeneratedCommandResult<FsOpenWithDialogCommand>;
  };
  [CMD.CLOUD_OPEN_CACHED]: {
    args: {
      objectUuid: Parameters<CloudOpenCachedCommand>[0];
      requestId: Parameters<CloudOpenCachedCommand>[1];
      action: Parameters<CloudOpenCachedCommand>[2];
    };
    result: GeneratedCommandResult<CloudOpenCachedCommand>;
  };
  [CMD.CLOUD_OPEN_CANCEL]: {
    args: { requestId: Parameters<CloudOpenCancelCommand>[0] };
    result: GeneratedCommandResult<CloudOpenCancelCommand>;
  };
  [CMD.FS_CREATE_FILE]: {
    args: { path: Parameters<FsCreateFileCommand>[0] };
    result: GeneratedCommandResult<FsCreateFileCommand>;
  };
  [CMD.FS_CREATE_DIR]: {
    args: { path: Parameters<FsCreateDirCommand>[0] };
    result: GeneratedCommandResult<FsCreateDirCommand>;
  };
  [CMD.FS_RENAME]: {
    args: { from: Parameters<FsRenameCommand>[0]; to: Parameters<FsRenameCommand>[1] };
    result: GeneratedCommandResult<FsRenameCommand>;
  };
  [CMD.FS_DELETE]: {
    args: { path: Parameters<FsDeleteCommand>[0] };
    result: GeneratedCommandResult<FsDeleteCommand>;
  };
  [CMD.FS_COPY_PATH]: {
    args: { src: Parameters<FsCopyPathCommand>[0]; destDir: Parameters<FsCopyPathCommand>[1] };
    result: GeneratedCommandResult<FsCopyPathCommand>;
  };
  [CMD.FS_TRANSFER_PATHS]: {
    args: {
      transferId: Parameters<FsTransferPathsCommand>[0];
      sources: Parameters<FsTransferPathsCommand>[1];
      destDir: Parameters<FsTransferPathsCommand>[2];
    };
    result: GeneratedCommandResult<FsTransferPathsCommand>;
  };
  [CMD.FS_DOWNLOAD_REMOTE]: {
    args: {
      transferId: Parameters<FsDownloadRemoteCommand>[0];
      sources: Parameters<FsDownloadRemoteCommand>[1];
    };
    result: GeneratedCommandResult<FsDownloadRemoteCommand>;
  };
  [CMD.FS_COPY_TO_CLIPBOARD]: {
    args: { path: Parameters<FsCopyToClipboardCommand>[0] };
    result: GeneratedCommandResult<FsCopyToClipboardCommand>;
  };
  [CMD.FS_CLIPBOARD_FILE_PATHS]: {
    args: undefined;
    result: GeneratedCommandResult<FsClipboardFilePathsCommand>;
  };
  [CMD.FS_READ_IMAGE_THUMBNAIL]: {
    args: { path: Parameters<FsReadImageThumbnailCommand>[0] };
    result: GeneratedCommandResult<FsReadImageThumbnailCommand>;
  };

  // ---- chat_attachment ----（消费方：`copyLocalAttachment.ts` / `usePastedAttachments.ts`）
  [CMD.CHAT_ATTACHMENT_COPY_LOCAL]: {
    args: {
      originalPath: Parameters<ChatAttachmentCopyLocalCommand>[0];
      originalName: Parameters<ChatAttachmentCopyLocalCommand>[1];
      threadId: Parameters<ChatAttachmentCopyLocalCommand>[2];
      scopeToken: Parameters<ChatAttachmentCopyLocalCommand>[3];
    };
    result: GeneratedCommandResult<ChatAttachmentCopyLocalCommand>;
  };
  [CMD.CHAT_ATTACHMENT_SAVE_PASTE]: {
    args: {
      base64Data: Parameters<ChatAttachmentSavePasteCommand>[0];
      fileName: Parameters<ChatAttachmentSavePasteCommand>[1];
      threadId: Parameters<ChatAttachmentSavePasteCommand>[2];
      scopeToken: Parameters<ChatAttachmentSavePasteCommand>[3];
    };
    result: GeneratedCommandResult<ChatAttachmentSavePasteCommand>;
  };

  // ---- agent_output ----
  //
  // 消费方位于 `agentStreamHandler.ts`（`record`）/ `chatStore.ts`（`list`
  // 的**仅此 1/10 处**被本步切到 `invokeCmd`）/ `OutputFileCard.tsx`（`open`
  // / `save_as`）/ `configStore.ts`（`cleanup` 的**仅此 1/4 处**被本步切到
  // `invokeCmd`）。`configStore.ts` / `chatStore.ts` 的其余跨域未迁命令留
  // `@tauri-apps/api/core::invoke` 直引，等第 10（`storage.rs`）/ 第 13
  // （`agent.rs`）步自然收敛（不提前开他域 `_LEGACY`，避免跨域过渡块膨胀）。
  [CMD.AGENT_OUTPUT_LIST]: {
    args: { threadId: Parameters<AgentOutputListCommand>[0] };
    result: GeneratedCommandResult<AgentOutputListCommand>;
  };
  [CMD.AGENT_OUTPUT_LIST_RECENT]: {
    args: {
      cursor: Parameters<AgentOutputListRecentCommand>[0];
      limit: Parameters<AgentOutputListRecentCommand>[1];
      threadId: Parameters<AgentOutputListRecentCommand>[2];
      groupBoundaries: Parameters<AgentOutputListRecentCommand>[3];
    };
    result: GeneratedCommandResult<AgentOutputListRecentCommand>;
  };
  [CMD.AGENT_OUTPUT_RESOLVE]: {
    args: {
      storedPath: Parameters<AgentOutputResolveCommand>[0];
      threadId: Parameters<AgentOutputResolveCommand>[1];
    };
    result: GeneratedCommandResult<AgentOutputResolveCommand>;
  };
  [CMD.AGENT_OUTPUT_OPEN]: {
    args: {
      storedPath: Parameters<AgentOutputOpenCommand>[0];
      threadId: Parameters<AgentOutputOpenCommand>[1];
    };
    result: GeneratedCommandResult<AgentOutputOpenCommand>;
  };
  [CMD.AGENT_OUTPUT_REVEAL]: {
    args: {
      storedPath: Parameters<AgentOutputRevealCommand>[0];
      threadId: Parameters<AgentOutputRevealCommand>[1];
    };
    result: GeneratedCommandResult<AgentOutputRevealCommand>;
  };
  [CMD.AGENT_OUTPUT_SAVE_AS]: {
    args: {
      storedPath: Parameters<AgentOutputSaveAsCommand>[0];
      destPath: Parameters<AgentOutputSaveAsCommand>[1];
      threadId: Parameters<AgentOutputSaveAsCommand>[2];
      scopeToken: Parameters<AgentOutputSaveAsCommand>[3];
    };
    result: GeneratedCommandResult<AgentOutputSaveAsCommand>;
  };
  [CMD.AGENT_OUTPUT_DELETE]: {
    args: {
      id: Parameters<AgentOutputDeleteCommand>[0];
      scopeToken: Parameters<AgentOutputDeleteCommand>[1];
    };
    result: GeneratedCommandResult<AgentOutputDeleteCommand>;
  };
  [CMD.AGENT_OUTPUT_CLEANUP]: {
    args: { scopeToken: Parameters<AgentOutputCleanupCommand>[0] };
    result: GeneratedCommandResult<AgentOutputCleanupCommand>;
  };

  // ---- skill_db ----
  //
  // 消费方位于 `SkillStore.tsx`（`list` / `toggle`）与 `chatHelpers.ts`（`list`）。
  //
  // 入参字段名走 Tauri 默认 Rust snake_case → JS camelCase 转换（例如 Rust
  // `enabled: bool` 对应 TS `enabled: boolean`，与 `chat_attachment_*` 域
  // `threadId` / `originalPath` 保持同规则）。
  [CMD.SKILL_DB_LIST]: { result: Required<GeneratedCommandSuccess<SkillDbListCommand>[number]>[] };
  [CMD.SKILL_DB_TOGGLE]: {
    args: {
      name: Parameters<SkillDbToggleCommand>[0];
      enabled: Parameters<SkillDbToggleCommand>[1];
    };
    result: GeneratedCommandResult<SkillDbToggleCommand>;
  };
  [CMD.SKILL_DB_RECORD_USAGE]: {
    args: { name: Parameters<SkillDbRecordUsageCommand>[0] };
    result: GeneratedCommandResult<SkillDbRecordUsageCommand>;
  };
  [CMD.SKILL_DB_RECORD_USAGE_BATCH]: {
    args: { names: Parameters<SkillDbRecordUsageBatchCommand>[0] };
    result: GeneratedCommandResult<SkillDbRecordUsageBatchCommand>;
  };
  [CMD.SKILL_DB_SET_CUSTOM_NAME]: {
    args: {
      name: Parameters<SkillDbSetCustomNameCommand>[0];
      customName: Parameters<SkillDbSetCustomNameCommand>[1];
      scopeToken: Parameters<SkillDbSetCustomNameCommand>[2];
    };
    result: GeneratedCommandResult<SkillDbSetCustomNameCommand>;
  };

  // ---- skill_sync（P1-1b 第 9 步） ----
  [CMD.SKILL_SYNC_NOW]: { result: GeneratedCommandResult<SkillSyncNowCommand> };
  [CMD.SKILL_SYNC_FROM_SIDECAR]: { result: GeneratedCommandResult<SkillSyncFromSidecarCommand> };

  // ---- skill_enterprise（UB api/11） ----
  [CMD.SKILL_ENTERPRISE_CATALOG]: { result: GeneratedCommandResult<SkillEnterpriseCatalogCommand> };
  [CMD.SKILL_ENTERPRISE_SYNC]: { result: GeneratedCommandResult<SkillEnterpriseSyncCommand> };
  [CMD.SKILL_ENTERPRISE_INSTALLED]: {
    result: GeneratedCommandResult<SkillEnterpriseInstalledCommand>;
  };
  [CMD.SKILL_ENTERPRISE_INSTALL]: {
    args: {
      request: Parameters<SkillEnterpriseInstallCommand>[0];
      scopeToken: Parameters<SkillEnterpriseInstallCommand>[1];
    };
    result: GeneratedCommandResult<SkillEnterpriseInstallCommand>;
  };
  [CMD.SKILL_ENTERPRISE_UNINSTALL]: {
    args: {
      installationUuid: Parameters<SkillEnterpriseUninstallCommand>[0];
      scopeToken: Parameters<SkillEnterpriseUninstallCommand>[1];
    };
    result: GeneratedCommandResult<SkillEnterpriseUninstallCommand>;
  };
  [CMD.SKILL_ENTERPRISE_SET_UPDATE_POLICY]: {
    args: {
      request: Parameters<SkillEnterpriseSetUpdatePolicyCommand>[0];
      scopeToken: Parameters<SkillEnterpriseSetUpdatePolicyCommand>[1];
    };
    result: GeneratedCommandResult<SkillEnterpriseSetUpdatePolicyCommand>;
  };
  [CMD.SKILL_ENTERPRISE_INVENTORY_SYNC]: {
    result: GeneratedCommandResult<SkillEnterpriseInventorySyncCommand>;
  };
  [CMD.SKILL_ENTERPRISE_REGISTRATIONS]: {
    result: GeneratedCommandResult<SkillEnterpriseRegistrationsCommand>;
  };
  [CMD.SKILL_ENTERPRISE_PUBLISH]: {
    args: { request: Parameters<SkillEnterprisePublishCommand>[0] };
    result: GeneratedCommandResult<SkillEnterprisePublishCommand>;
  };
  [CMD.SKILL_ENTERPRISE_DELETE]: {
    args: {
      clientSkillUuid: Parameters<SkillEnterpriseDeleteCommand>[0];
      scopeToken: Parameters<SkillEnterpriseDeleteCommand>[1];
    };
    result: GeneratedCommandResult<SkillEnterpriseDeleteCommand>;
  };
  [CMD.SKILL_ENTERPRISE_DETACH]: {
    args: { clientSkillUuid: Parameters<SkillEnterpriseDetachCommand>[0] };
    result: GeneratedCommandResult<SkillEnterpriseDetachCommand>;
  };

  // ---- skill_marketplace（P1-1b 第 9 步） ----
  [CMD.SKILL_MARKETPLACE_BROWSE]: {
    args: { params: Parameters<SkillMarketplaceBrowseCommand>[0] };
    result: GeneratedCommandResult<SkillMarketplaceBrowseCommand>;
  };
  // install 返回后端原始响应 passthrough（`JsonValue`）；当前前端不消费字段。
  [CMD.SKILL_MARKETPLACE_INSTALL]: {
    args: {
      skillUid: Parameters<SkillMarketplaceInstallCommand>[0];
      scopeToken: Parameters<SkillMarketplaceInstallCommand>[1];
    };
    result: GeneratedCommandResult<SkillMarketplaceInstallCommand>;
  };
  [CMD.SKILL_MARKETPLACE_UNINSTALL]: {
    args: {
      skillUid: Parameters<SkillMarketplaceUninstallCommand>[0];
      scopeToken: Parameters<SkillMarketplaceUninstallCommand>[1];
    };
    result: GeneratedCommandResult<SkillMarketplaceUninstallCommand>;
  };

  // ---- skill_thirdparty（skills.sh 第三方库通道） ----
  [CMD.SKILL_THIRDPARTY_PROVIDER_STATUS]: {
    result: GeneratedCommandResult<SkillThirdpartyProviderStatusCommand>;
  };
  [CMD.SKILL_THIRDPARTY_PROVIDER_INSTALL]: {
    args: { scopeToken: Parameters<SkillThirdpartyProviderInstallCommand>[0] };
    result: GeneratedCommandResult<SkillThirdpartyProviderInstallCommand>;
  };
  [CMD.SKILL_THIRDPARTY_PROVIDER_UNINSTALL]: {
    args: { scopeToken: Parameters<SkillThirdpartyProviderUninstallCommand>[0] };
    result: GeneratedCommandResult<SkillThirdpartyProviderUninstallCommand>;
  };
  [CMD.SKILL_THIRDPARTY_SEARCH]: {
    args: {
      query: Parameters<SkillThirdpartySearchCommand>[0];
      limit: Parameters<SkillThirdpartySearchCommand>[1];
    };
    result: GeneratedCommandResult<SkillThirdpartySearchCommand>;
  };
  [CMD.SKILL_THIRDPARTY_INSTALL]: {
    args: {
      source: Parameters<SkillThirdpartyInstallCommand>[0];
      skillName: Parameters<SkillThirdpartyInstallCommand>[1];
      scopeToken: Parameters<SkillThirdpartyInstallCommand>[2];
    };
    result: GeneratedCommandResult<SkillThirdpartyInstallCommand>;
  };
  [CMD.SKILL_THIRDPARTY_UNINSTALL]: {
    args: {
      name: Parameters<SkillThirdpartyUninstallCommand>[0];
      scopeToken: Parameters<SkillThirdpartyUninstallCommand>[1];
    };
    result: GeneratedCommandResult<SkillThirdpartyUninstallCommand>;
  };

  // ---- storage（P1-5 Phase 2a：`storage_*` 5 条迁到 `CommandSignatures` 推导） ----
  //
  // 消费方（P1-1b 第 10 步登记时沉淀）：`configStore.ts` 4 处 `invokeCmd`，
  // `storage_directory_size` 前端暂无消费点但保持契约登记（已迁移侧同 PR 登记口径）。
  //
  // wire shape 对齐（生成物 vs 迁前手写）：
  // - `storage_user_config_get` / `_save` 返回 `UserConfigResponse` —
  //   `knowledge_base_path` / `access_scope` / `setup_completed` /
  //   `output_retention_days` 四字段 snake_case 一致。
  // - `storage_user_config_save` 入参为嵌套结构体 `request: SaveConfigRequest`；
  //   specta 识别 `#[serde(default = ...)]` + `#[specta(optional)]` 后
  //   `output_retention_days` 保留 `?` 可选语义，与原手写 `?: number` 等价，
  //   前端"不传该字段 → 宿主 `default_retention()` = 30"的 wire 行为不变。
  // - `storage_directory_size` / `storage_overview` 的 `u64` 字段 specta
  //   走 `BigIntExportBehavior::Number` 导出为 `number`（见 `codegen.rs`
  //   注释），消费点 `total_bytes` / `file_count` / `conversations_count`
  //   仍然是 `number`。
  // - `storage_migrate` 参数 `storage_type` / `new_path` 经 Tauri 默认
  //   snake_case → camelCase 转换为 `storageType` / `newPath`，与迁前手
  //   写字段名一致。
  //
  [CMD.STORAGE_USER_CONFIG_GET]: {
    result: GeneratedCommandResult<StorageUserConfigGetCommand>;
  };
  [CMD.STORAGE_USER_CONFIG_SAVE]: {
    args: {
      request: Parameters<StorageUserConfigSaveCommand>[0];
      scopeToken: Parameters<StorageUserConfigSaveCommand>[1];
    };
    result: GeneratedCommandResult<StorageUserConfigSaveCommand>;
  };
  [CMD.STORAGE_DIRECTORY_SIZE]: {
    args: { path: Parameters<StorageDirectorySizeCommand>[0] };
    result: GeneratedCommandResult<StorageDirectorySizeCommand>;
  };
  [CMD.STORAGE_OVERVIEW]: { result: GeneratedCommandResult<StorageOverviewCommand> };
  [CMD.STORAGE_MIGRATE]: {
    args: {
      storageType: Parameters<StorageMigrateCommand>[0];
      newPath: Parameters<StorageMigrateCommand>[1];
      scopeToken: Parameters<StorageMigrateCommand>[2];
    };
    result: GeneratedCommandResult<StorageMigrateCommand>;
  };

  // data_recovery（0.4.0 P0-2 数据找回）契约在 `dataRecoveryCommands.ts`。
  [CMD.WORKSPACE_GET_STATE]: { result: GeneratedCommandResult<WorkspaceGetStateCommand> };
  [CMD.WORKSPACE_SET_GLOBAL]: {
    args: { scopeToken: Parameters<WorkspaceSetGlobalCommand>[0] };
    result: GeneratedCommandResult<WorkspaceSetGlobalCommand>;
  };
  [CMD.WORKSPACE_OPEN]: {
    args: {
      path: Parameters<WorkspaceOpenCommand>[0];
      name: Parameters<WorkspaceOpenCommand>[1];
      scopeToken: Parameters<WorkspaceOpenCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceOpenCommand>;
  };
  [CMD.WORKSPACE_SET_ACTIVE]: {
    args: {
      uuid: Parameters<WorkspaceSetActiveCommand>[0];
      scopeToken: Parameters<WorkspaceSetActiveCommand>[1];
    };
    result: GeneratedCommandResult<WorkspaceSetActiveCommand>;
  };
  [CMD.WORKSPACE_SET_HOME]: {
    args: {
      path: Parameters<WorkspaceSetHomeCommand>[0];
      scopeToken: Parameters<WorkspaceSetHomeCommand>[1];
    };
    result: GeneratedCommandResult<WorkspaceSetHomeCommand>;
  };
  [CMD.WORKSPACE_REGISTER_EXISTING]: {
    args: {
      path: Parameters<WorkspaceRegisterExistingCommand>[0];
      name: Parameters<WorkspaceRegisterExistingCommand>[1];
      scopeToken: Parameters<WorkspaceRegisterExistingCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceRegisterExistingCommand>;
  };
  [CMD.WORKSPACE_INTEGRITY_REPORT]: {
    result: GeneratedCommandResult<WorkspaceIntegrityReportCommand>;
  };
  [CMD.WORKSPACE_RECONCILE_PREVIEW]: {
    args: {
      path: Parameters<WorkspaceReconcilePreviewCommand>[0];
      name: Parameters<WorkspaceReconcilePreviewCommand>[1];
      scopeToken: Parameters<WorkspaceReconcilePreviewCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceReconcilePreviewCommand>;
  };
  [CMD.WORKSPACE_RECONCILE_CONFIRM]: {
    args: {
      request: Parameters<WorkspaceReconcileConfirmCommand>[0];
      scopeToken: Parameters<WorkspaceReconcileConfirmCommand>[1];
    };
    result: GeneratedCommandResult<WorkspaceReconcileConfirmCommand>;
  };
  [CMD.WORKSPACE_REGISTER_REMOTE]: {
    args: {
      profileId: Parameters<WorkspaceRegisterRemoteCommand>[0];
      remotePath: Parameters<WorkspaceRegisterRemoteCommand>[1];
      name: Parameters<WorkspaceRegisterRemoteCommand>[2];
      scopeToken: Parameters<WorkspaceRegisterRemoteCommand>[3];
    };
    result: GeneratedCommandResult<WorkspaceRegisterRemoteCommand>;
  };
  [CMD.WORKSPACE_CREATE_COMPOSITE]: {
    args: {
      name: Parameters<WorkspaceCreateCompositeCommand>[0];
      members: Parameters<WorkspaceCreateCompositeCommand>[1];
      scopeToken: Parameters<WorkspaceCreateCompositeCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceCreateCompositeCommand>;
  };
  [CMD.WORKSPACE_COMPOSITE_LIST_MEMBERS]: {
    args: { uuid: Parameters<WorkspaceCompositeListMembersCommand>[0] };
    result: GeneratedCommandResult<WorkspaceCompositeListMembersCommand>;
  };
  [CMD.WORKSPACE_COMPOSITE_REPLACE_MEMBERS]: {
    args: {
      uuid: Parameters<WorkspaceCompositeReplaceMembersCommand>[0];
      members: Parameters<WorkspaceCompositeReplaceMembersCommand>[1];
      scopeToken: Parameters<WorkspaceCompositeReplaceMembersCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceCompositeReplaceMembersCommand>;
  };
  [CMD.WORKSPACE_DETECT_NESTED_GIT]: {
    args: { uuid: Parameters<WorkspaceDetectNestedGitCommand>[0] };
    result: GeneratedCommandResult<WorkspaceDetectNestedGitCommand>;
  };
  [CMD.WORKSPACE_CONVERT_TO_COMPOSITE]: {
    args: {
      uuid: Parameters<WorkspaceConvertToCompositeCommand>[0];
      members: Parameters<WorkspaceConvertToCompositeCommand>[1];
      scopeToken: Parameters<WorkspaceConvertToCompositeCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceConvertToCompositeCommand>;
  };
  [CMD.WORKSPACE_RENAME]: {
    args: {
      uuid: Parameters<WorkspaceRenameCommand>[0];
      name: Parameters<WorkspaceRenameCommand>[1];
      scopeToken: Parameters<WorkspaceRenameCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceRenameCommand>;
  };

  // ---- ssh（SSH 远程项目：连接配置 + TOFU + 远端目录浏览） ----
  //
  // 消费方：设置页「SSH 连接管理」（profile CRUD + 测试连接 + 信任指纹）与
  // NewProjectModal 远程 tab（列 profile + 远端目录浏览 + 注册远程项目）。
  // `ssh_profile_save` 的 `request` 为嵌套结构体（内部字段 snake_case wire
  // shape，与 `storage_user_config_save::request` 同规则）。
  [CMD.SSH_PROFILE_LIST]: { result: GeneratedCommandResult<SshProfileListCommand> };
  [CMD.SSH_PROFILE_SAVE]: {
    args: {
      request: Parameters<SshProfileSaveCommand>[0];
      scopeToken: Parameters<SshProfileSaveCommand>[1];
    };
    result: GeneratedCommandResult<SshProfileSaveCommand>;
  };
  [CMD.SSH_PROFILE_DELETE]: {
    args: {
      id: Parameters<SshProfileDeleteCommand>[0];
      scopeToken: Parameters<SshProfileDeleteCommand>[1];
    };
    result: GeneratedCommandResult<SshProfileDeleteCommand>;
  };
  [CMD.SSH_TEST_CONNECTION]: {
    args: { profileId: Parameters<SshTestConnectionCommand>[0] };
    result: GeneratedCommandResult<SshTestConnectionCommand>;
  };
  [CMD.SSH_TEST_CONNECTION_DRAFT]: {
    args: { request: Parameters<SshTestConnectionDraftCommand>[0] };
    result: GeneratedCommandResult<SshTestConnectionDraftCommand>;
  };
  [CMD.SSH_TRUST_HOST]: {
    args: {
      host: Parameters<SshTrustHostCommand>[0];
      port: Parameters<SshTrustHostCommand>[1];
      fingerprint: Parameters<SshTrustHostCommand>[2];
      keyType: Parameters<SshTrustHostCommand>[3];
    };
    result: GeneratedCommandResult<SshTrustHostCommand>;
  };
  [CMD.SSH_LIST_REMOTE_DIR]: {
    args: {
      profileId: Parameters<SshListRemoteDirCommand>[0];
      path: Parameters<SshListRemoteDirCommand>[1];
    };
    result: GeneratedCommandResult<SshListRemoteDirCommand>;
  };
  [CMD.WORKSPACE_SET_PINNED]: {
    args: {
      uuid: Parameters<WorkspaceSetPinnedCommand>[0];
      pinned: Parameters<WorkspaceSetPinnedCommand>[1];
      scopeToken: Parameters<WorkspaceSetPinnedCommand>[2];
    };
    result: GeneratedCommandResult<WorkspaceSetPinnedCommand>;
  };
  [CMD.WORKSPACE_SET_ORDER]: {
    args: {
      uuids: Parameters<WorkspaceSetOrderCommand>[0];
      scopeToken: Parameters<WorkspaceSetOrderCommand>[1];
    };
    result: GeneratedCommandResult<WorkspaceSetOrderCommand>;
  };
  [CMD.WORKSPACE_DELETE]: {
    args: {
      uuid: Parameters<WorkspaceDeleteCommand>[0];
      scopeToken: Parameters<WorkspaceDeleteCommand>[1];
    };
    result: GeneratedCommandResult<WorkspaceDeleteCommand>;
  };

  // ---- terminal（工作区常驻 terminal session） ----
  //
  // 消费方：`terminalStore.ts`（轮询 list/read）+ `TerminalTabBody.tsx`
  // （编辑区 terminal tab 的新建 / 写入 / 关闭）。`terminalCreate` 的 `command` /
  // `shell` / `shellCommandLine` / `memberWorkspaceUuid` / `rows` / `cols` Rust 侧为 `Option<...>`；
  // 联调成员只传已登记 uuid，cwd 与 SSH 路由仍由 Host 校验和解析。
  [CMD.TERMINAL_LIST]: { result: GeneratedCommandResult<TerminalListCommand> };
  [CMD.TERMINAL_CREATE]: {
    args: {
      command?: Parameters<TerminalCreateCommand>[0];
      shell?: Parameters<TerminalCreateCommand>[1];
      shellCommandLine?: Parameters<TerminalCreateCommand>[2];
      memberWorkspaceUuid?: Parameters<TerminalCreateCommand>[3];
      rows?: Parameters<TerminalCreateCommand>[4];
      cols?: Parameters<TerminalCreateCommand>[5];
    };
    result: GeneratedCommandResult<TerminalCreateCommand>;
  };
  [CMD.TERMINAL_READ]: {
    args: { shellId: Parameters<TerminalReadCommand>[0] };
    result: GeneratedCommandResult<TerminalReadCommand>;
  };
  [CMD.TERMINAL_READ_CHUNK]: {
    args: {
      shellId: Parameters<TerminalReadChunkCommand>[0];
      fromCursor: Parameters<TerminalReadChunkCommand>[1];
      waitMs: Parameters<TerminalReadChunkCommand>[2];
    };
    result: GeneratedCommandResult<TerminalReadChunkCommand>;
  };
  [CMD.TERMINAL_LIVE_OUTPUT_READ]: {
    args: {
      liveId: Parameters<TerminalLiveOutputReadCommand>[0];
      fromCursor: Parameters<TerminalLiveOutputReadCommand>[1];
      waitMs: Parameters<TerminalLiveOutputReadCommand>[2];
    };
    result: GeneratedCommandResult<TerminalLiveOutputReadCommand>;
  };
  [CMD.TERMINAL_RESIZE]: {
    args: {
      shellId: Parameters<TerminalResizeCommand>[0];
      rows: Parameters<TerminalResizeCommand>[1];
      cols: Parameters<TerminalResizeCommand>[2];
    };
    result: GeneratedCommandResult<TerminalResizeCommand>;
  };
  [CMD.TERMINAL_WRITE]: {
    args: {
      shellId: Parameters<TerminalWriteCommand>[0];
      input: Parameters<TerminalWriteCommand>[1];
    };
    result: GeneratedCommandResult<TerminalWriteCommand>;
  };
  [CMD.TERMINAL_KILL]: {
    args: { shellId: Parameters<TerminalKillCommand>[0] };
    result: GeneratedCommandResult<TerminalKillCommand>;
  };
  [CMD.TERMINAL_CLOSE_AGENT_THREAD]: {
    args: { threadId: Parameters<TerminalCloseAgentThreadCommand>[0] };
    result: GeneratedCommandResult<TerminalCloseAgentThreadCommand>;
  };
  [CMD.TERMINAL_HISTORY_RECORD]: {
    args: {
      shellId: Parameters<TerminalHistoryRecordCommand>[0];
      command: Parameters<TerminalHistoryRecordCommand>[1];
      cwd: Parameters<TerminalHistoryRecordCommand>[2];
      exitCode: Parameters<TerminalHistoryRecordCommand>[3];
    };
    result: GeneratedCommandResult<TerminalHistoryRecordCommand>;
  };
  [CMD.TERMINAL_HISTORY_LIST]: {
    args: {
      shellId: Parameters<TerminalHistoryListCommand>[0];
      query: Parameters<TerminalHistoryListCommand>[1];
      limit: Parameters<TerminalHistoryListCommand>[2];
    };
    result: GeneratedCommandResult<TerminalHistoryListCommand>;
  };
  [CMD.TERMINAL_HISTORY_CLEAR]: {
    args: {
      shellId: Parameters<TerminalHistoryClearCommand>[0];
      scopeToken: Parameters<TerminalHistoryClearCommand>[1];
    };
    result: GeneratedCommandResult<TerminalHistoryClearCommand>;
  };

  // voice_input / desktop_notification 域契约见 voiceInputCommands.ts、desktopNotifyCommands.ts；
  // mac 分支专属命令（通知授权、system_privacy、lid_awake、clipboard_image）见 macosCommands.ts。

  // ---- focus ----
  [CMD.FOCUS_LIST_TARGETS]: {
    args: undefined;
    result: GeneratedCommandResult<FocusListTargetsCommand>;
  };
  [CMD.FOCUS_PREVIEW]: {
    args: {
      target: Parameters<FocusPreviewCommand>[0];
      maxWidth: Parameters<FocusPreviewCommand>[1];
    };
    result: GeneratedCommandResult<FocusPreviewCommand>;
  };
  [CMD.FOCUS_SNAPSHOT]: {
    args: {
      target: Parameters<FocusSnapshotCommand>[0];
      threadId: Parameters<FocusSnapshotCommand>[1];
      scopeToken: Parameters<FocusSnapshotCommand>[2];
      regions?: Parameters<FocusSnapshotCommand>[3];
    };
    result: GeneratedCommandResult<FocusSnapshotCommand>;
  };
  [CMD.FOCUS_WATCH_START]: {
    args: {
      target: Parameters<FocusWatchStartCommand>[0];
      solidWallpaper: Parameters<FocusWatchStartCommand>[1];
      regions?: Parameters<FocusWatchStartCommand>[2];
    };
    result: GeneratedCommandResult<FocusWatchStartCommand>;
  };
  [CMD.FOCUS_WATCH_STOP]: {
    args: { watchId: Parameters<FocusWatchStopCommand>[0] };
    result: GeneratedCommandResult<FocusWatchStopCommand>;
  };
  [CMD.FOCUS_CONFIG_LIST]: {
    args: undefined;
    result: GeneratedCommandResult<FocusConfigListCommand>;
  };
  [CMD.FOCUS_CONFIG_PUT]: {
    args: {
      threadKey: Parameters<FocusConfigPutCommand>[0];
      configJson: Parameters<FocusConfigPutCommand>[1];
      draftPrompt: Parameters<FocusConfigPutCommand>[2];
      scopeToken: Parameters<FocusConfigPutCommand>[3];
    };
    result: GeneratedCommandResult<FocusConfigPutCommand>;
  };
  [CMD.FOCUS_CONFIG_MOVE]: {
    args: {
      fromThreadKey: Parameters<FocusConfigMoveCommand>[0];
      toThreadKey: Parameters<FocusConfigMoveCommand>[1];
      scopeToken: Parameters<FocusConfigMoveCommand>[2];
    };
    result: GeneratedCommandResult<FocusConfigMoveCommand>;
  };
  [CMD.FOCUS_VERSION_RECORD]: {
    args: {
      threadKey: Parameters<FocusVersionRecordCommand>[0];
      prompt: Parameters<FocusVersionRecordCommand>[1];
      configJson: Parameters<FocusVersionRecordCommand>[2];
      scopeToken: Parameters<FocusVersionRecordCommand>[3];
    };
    result: GeneratedCommandResult<FocusVersionRecordCommand>;
  };
  [CMD.FOCUS_VERSION_LIST]: {
    args: undefined;
    result: GeneratedCommandResult<FocusVersionListCommand>;
  };
  [CMD.FOCUS_VERSION_DELETE]: {
    args: {
      id: Parameters<FocusVersionDeleteCommand>[0];
      scopeToken: Parameters<FocusVersionDeleteCommand>[1];
    };
    result: GeneratedCommandResult<FocusVersionDeleteCommand>;
  };
  [CMD.FOCUS_TERMINAL_WATCH_START]: {
    args: {
      shellId: Parameters<FocusTerminalWatchStartCommand>[0];
      rules: Parameters<FocusTerminalWatchStartCommand>[1];
    };
    result: GeneratedCommandResult<FocusTerminalWatchStartCommand>;
  };
  [CMD.FOCUS_TERMINAL_EXCERPT]: {
    args: {
      shellId: Parameters<FocusTerminalExcerptCommand>[0];
      maxLines: Parameters<FocusTerminalExcerptCommand>[1];
    };
    result: GeneratedCommandResult<FocusTerminalExcerptCommand>;
  };
  [CMD.FOCUS_TERMINAL_GRANT]: {
    args: {
      threadId: Parameters<FocusTerminalGrantCommand>[0];
      shellIds: Parameters<FocusTerminalGrantCommand>[1];
    };
    result: GeneratedCommandResult<FocusTerminalGrantCommand>;
  };
  [CMD.FOCUS_TERMINAL_REVOKE]: {
    args: { threadId: Parameters<FocusTerminalRevokeCommand>[0] };
    result: GeneratedCommandResult<FocusTerminalRevokeCommand>;
  };
  [CMD.FOCUS_TERMINAL_REVOKE_SHELL]: {
    args: { shellId: Parameters<FocusTerminalRevokeShellCommand>[0] };
    result: GeneratedCommandResult<FocusTerminalRevokeShellCommand>;
  };
  [CMD.FOCUS_REMOTE_BIND]: {
    args: {
      threadKey: Parameters<FocusRemoteBindCommand>[0];
      provider: Parameters<FocusRemoteBindCommand>[1];
      accountId: Parameters<FocusRemoteBindCommand>[2];
      peerId: Parameters<FocusRemoteBindCommand>[3];
      senders: Parameters<FocusRemoteBindCommand>[4];
    };
    result: GeneratedCommandResult<FocusRemoteBindCommand>;
  };
  [CMD.FOCUS_REMOTE_UNBIND]: {
    args: { threadKey: Parameters<FocusRemoteUnbindCommand>[0] };
    result: GeneratedCommandResult<FocusRemoteUnbindCommand>;
  };
  [CMD.FOCUS_REMOTE_SEND]: {
    args: {
      threadKey: Parameters<FocusRemoteSendCommand>[0];
      text: Parameters<FocusRemoteSendCommand>[1];
    };
    result: GeneratedCommandResult<FocusRemoteSendCommand>;
  };
  [CMD.FOCUS_REMOTE_RECENT_SENDERS]: {
    args: {
      provider: Parameters<FocusRemoteRecentSendersCommand>[0];
      accountId: Parameters<FocusRemoteRecentSendersCommand>[1];
      peerId: Parameters<FocusRemoteRecentSendersCommand>[2];
    };
    result: GeneratedCommandResult<FocusRemoteRecentSendersCommand>;
  };
  [CMD.FOCUS_FILE_WATCH_START]: {
    args: {
      source: Parameters<FocusFileWatchStartCommand>[0];
      rules: Parameters<FocusFileWatchStartCommand>[1];
    };
    result: GeneratedCommandResult<FocusFileWatchStartCommand>;
  };
  [CMD.FOCUS_FILE_PEEK]: {
    args: {
      source: Parameters<FocusFilePeekCommand>[0];
      maxLines: Parameters<FocusFilePeekCommand>[1];
    };
    result: GeneratedCommandResult<FocusFilePeekCommand>;
  };
  [CMD.FOCUS_PICK_BOOTSTRAP]: {
    args: {
      pickId: Parameters<FocusPickBootstrapCommand>[0];
      title: Parameters<FocusPickBootstrapCommand>[1];
    };
    result: GeneratedCommandResult<FocusPickBootstrapCommand>;
  };
  [CMD.FOCUS_PICK_SUBMIT]: {
    args: {
      pickId: Parameters<FocusPickSubmitCommand>[0];
      targets: Parameters<FocusPickSubmitCommand>[1];
      regions: Parameters<FocusPickSubmitCommand>[2];
    };
    result: GeneratedCommandResult<FocusPickSubmitCommand>;
  };
  [CMD.FOCUS_PICK_CANCEL]: {
    args: { pickId: Parameters<FocusPickCancelCommand>[0] };
    result: GeneratedCommandResult<FocusPickCancelCommand>;
  };
  [CMD.TEAM_POLICY_GET]: {
    args: undefined;
    result: GeneratedCommandResult<TeamPolicyGetCommand>;
  };
  [CMD.TEAM_ROLE_LIST]: {
    args: undefined;
    result: GeneratedCommandResult<TeamRoleListCommand>;
  };
  [CMD.TEAM_ROLE_SAVE]: {
    args: {
      role: Parameters<TeamRoleSaveCommand>[0];
      scopeToken: Parameters<TeamRoleSaveCommand>[1];
    };
    result: GeneratedCommandResult<TeamRoleSaveCommand>;
  };
  [CMD.TEAM_ROLE_DELETE]: {
    args: {
      id: Parameters<TeamRoleDeleteCommand>[0];
      scopeToken: Parameters<TeamRoleDeleteCommand>[1];
    };
    result: GeneratedCommandResult<TeamRoleDeleteCommand>;
  };
  [CMD.TEAM_LIST]: {
    args: undefined;
    result: GeneratedCommandResult<TeamListCommand>;
  };
  [CMD.TEAM_SAVE]: {
    args: {
      team: Parameters<TeamSaveCommand>[0];
      scopeToken: Parameters<TeamSaveCommand>[1];
    };
    result: GeneratedCommandResult<TeamSaveCommand>;
  };
  [CMD.TEAM_DELETE]: {
    args: {
      id: Parameters<TeamDeleteCommand>[0];
      scopeToken: Parameters<TeamDeleteCommand>[1];
    };
    result: GeneratedCommandResult<TeamDeleteCommand>;
  };
  [CMD.TEAM_PRESET_SEED_CLAIM]: {
    args: {
      scopeToken: Parameters<TeamPresetSeedClaimCommand>[0];
    };
    result: GeneratedCommandResult<TeamPresetSeedClaimCommand>;
  };
  [CMD.TEAM_CONVERSATION_LIST]: {
    args: undefined;
    result: GeneratedCommandResult<TeamConversationListCommand>;
  };
  [CMD.TEAM_CONVERSATION_BIND]: {
    args: {
      threadId: Parameters<TeamConversationBindCommand>[0];
      teamId: Parameters<TeamConversationBindCommand>[1];
      scopeToken: Parameters<TeamConversationBindCommand>[2];
    };
    result: GeneratedCommandResult<TeamConversationBindCommand>;
  };
  [CMD.TEAM_CONVERSATION_UNBIND]: {
    args: {
      threadId: Parameters<TeamConversationUnbindCommand>[0];
      scopeToken: Parameters<TeamConversationUnbindCommand>[1];
    };
    result: GeneratedCommandResult<TeamConversationUnbindCommand>;
  };
  [CMD.TEAM_CONVERSATION_SET_WORKSPACE]: {
    args: {
      threadId: Parameters<TeamConversationSetWorkspaceCommand>[0];
      workspaceUuid: Parameters<TeamConversationSetWorkspaceCommand>[1];
      scopeToken: Parameters<TeamConversationSetWorkspaceCommand>[2];
    };
    result: GeneratedCommandResult<TeamConversationSetWorkspaceCommand>;
  };
  [CMD.TEAM_WORKSPACE_CHANGE_LIST]: {
    args: {
      threadId: Parameters<TeamWorkspaceChangeListCommand>[0];
    };
    result: GeneratedCommandResult<TeamWorkspaceChangeListCommand>;
  };
  [CMD.TEAM_ROLE_MEMORY_LIST]: {
    args: {
      roleId: Parameters<TeamRoleMemoryListCommand>[0];
    };
    result: GeneratedCommandResult<TeamRoleMemoryListCommand>;
  };
  [CMD.TEAM_ROLE_MEMORY_DELETE]: {
    args: {
      roleId: Parameters<TeamRoleMemoryDeleteCommand>[0];
      memoryId: Parameters<TeamRoleMemoryDeleteCommand>[1];
      scopeToken: Parameters<TeamRoleMemoryDeleteCommand>[2];
    };
    result: GeneratedCommandResult<TeamRoleMemoryDeleteCommand>;
  };
  [CMD.TEAM_TASK_LIST]: {
    args: {
      threadId: Parameters<TeamTaskListCommand>[0];
    };
    result: GeneratedCommandResult<TeamTaskListCommand>;
  };
  [CMD.TEAM_LEAD_MESSAGE]: {
    args: {
      threadId: Parameters<TeamLeadMessageCommand>[0];
      text: Parameters<TeamLeadMessageCommand>[1];
    };
    result: GeneratedCommandResult<TeamLeadMessageCommand>;
  };
  [CMD.TEAM_ROLE_EXPERIENCE_LIST]: {
    args: {
      roleId: Parameters<TeamRoleExperienceListCommand>[0];
    };
    result: GeneratedCommandResult<TeamRoleExperienceListCommand>;
  };
  [CMD.TEAM_ROLE_EXPERIENCE_DELETE]: {
    args: {
      roleId: Parameters<TeamRoleExperienceDeleteCommand>[0];
      experienceId: Parameters<TeamRoleExperienceDeleteCommand>[1];
      scopeToken: Parameters<TeamRoleExperienceDeleteCommand>[2];
    };
    result: GeneratedCommandResult<TeamRoleExperienceDeleteCommand>;
  };
  [CMD.TEAM_ROLE_KNOWLEDGE_LIST]: {
    args: {
      roleId: Parameters<TeamRoleKnowledgeListCommand>[0];
    };
    result: GeneratedCommandResult<TeamRoleKnowledgeListCommand>;
  };
  [CMD.TEAM_ROLE_KNOWLEDGE_IMPORT]: {
    args: {
      roleId: Parameters<TeamRoleKnowledgeImportCommand>[0];
      paths: Parameters<TeamRoleKnowledgeImportCommand>[1];
      scopeToken: Parameters<TeamRoleKnowledgeImportCommand>[2];
    };
    result: GeneratedCommandResult<TeamRoleKnowledgeImportCommand>;
  };
  [CMD.TEAM_ROLE_KNOWLEDGE_DELETE]: {
    args: {
      roleId: Parameters<TeamRoleKnowledgeDeleteCommand>[0];
      name: Parameters<TeamRoleKnowledgeDeleteCommand>[1];
      scopeToken: Parameters<TeamRoleKnowledgeDeleteCommand>[2];
    };
    result: GeneratedCommandResult<TeamRoleKnowledgeDeleteCommand>;
  };

  // ---- thread（P1-5 Phase 2b：入参 / 返回均由 `CommandSignatures` 推导） ----
  //
  // 消费方位于 `chatStore.ts`（thread/storage 调用切 `invokeCmd` 已在 P1-1b
  // Step 10 完成）与 `chatPersistence.ts`（`thread_messages_save` 2 处同步
  // 去毒）。本步仅**把契约换成生成推导**，不动调用面字面量。
  //
  // - `threadUpdate` 接收单一 `request` 信封；其中除 id 外均是 Rust
  //   `Option<T>`。specta 导出为 `T | null`，这里保留 key 缺省 = None 的
  //   Tauri/serde 语义，同时确保调用面不会遗漏 request 信封。
  // - `threadMessagesLoad` / `threadMessagesSave` / `threadMessagesBackup`
  //   的消息载荷刻意保留 `string`（见 `commands/storage.rs` 模块顶部纪律）：
  //   消息体作为 segments.json 的原始文本透传，不把 `serde_json::Value` 抬
  //   成 IPC 契约，以守住 `工程化落地标准.md §2.3` "IPC 不用 Value 黑盒"
  //   的硬约束。
  [CMD.THREAD_LIST]: { result: GeneratedCommandResult<ThreadListCommand> };
  [CMD.THREAD_CREATE]: {
    args: {
      id: Parameters<ThreadCreateCommand>[0];
      title: Parameters<ThreadCreateCommand>[1];
      workspaceUuid: Parameters<ThreadCreateCommand>[2];
      // 可选扩参（隐藏子线程 / 子代理的父对话）：Rust 侧 Option，不传 = None，既有调用点向后兼容。
      hidden?: Parameters<ThreadCreateCommand>[3];
      parentThreadId?: Parameters<ThreadCreateCommand>[4];
      scopeToken: Parameters<ThreadCreateCommand>[5];
    };
    result: GeneratedCommandResult<ThreadCreateCommand>;
  };
  [CMD.THREAD_UPDATE]: {
    args: {
      request: Pick<Parameters<ThreadUpdateCommand>[0], "id"> &
        Partial<Omit<Parameters<ThreadUpdateCommand>[0], "id">>;
      scopeToken: Parameters<ThreadUpdateCommand>[1];
    };
    result: GeneratedCommandResult<ThreadUpdateCommand>;
  };
  [CMD.THREAD_SET_WORKSPACE]: {
    args: {
      id: Parameters<ThreadSetWorkspaceCommand>[0];
      workspaceUuid: Parameters<ThreadSetWorkspaceCommand>[1];
      scopeToken: Parameters<ThreadSetWorkspaceCommand>[2];
    };
    result: GeneratedCommandResult<ThreadSetWorkspaceCommand>;
  };
  [CMD.THREAD_FORK]: {
    args: {
      request: Parameters<ThreadForkCommand>[0];
      scopeToken: Parameters<ThreadForkCommand>[1];
    };
    result: GeneratedCommandResult<ThreadForkCommand>;
  };
  [CMD.THREAD_PROMOTE_SUBAGENT]: {
    args: {
      request: Parameters<ThreadPromoteSubagentCommand>[0];
      scopeToken: Parameters<ThreadPromoteSubagentCommand>[1];
    };
    result: GeneratedCommandResult<ThreadPromoteSubagentCommand>;
  };
  [CMD.THREAD_WORKTREE_LIST]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<ThreadWorktreeListCommand>;
  };
  [CMD.THREAD_WORKTREE_FINISH]: {
    args: {
      threadId: Parameters<ThreadWorktreeFinishCommand>[0];
      message: Parameters<ThreadWorktreeFinishCommand>[1];
      scopeToken: Parameters<ThreadWorktreeFinishCommand>[2];
    };
    result: GeneratedCommandResult<ThreadWorktreeFinishCommand>;
  };
  [CMD.THREAD_DELETE]: {
    args: {
      id: Parameters<ThreadDeleteCommand>[0];
      scopeToken: Parameters<ThreadDeleteCommand>[1];
      cascadeSubagents?: Parameters<ThreadDeleteCommand>[2];
    };
    result: GeneratedCommandResult<ThreadDeleteCommand>;
  };
  [CMD.THREAD_MESSAGES_LOAD]: {
    args: { threadId: Parameters<ThreadMessagesLoadCommand>[0] };
    result: GeneratedCommandResult<ThreadMessagesLoadCommand>;
  };
  [CMD.THREAD_MESSAGES_LOAD_PAGE]: {
    args: { request: Parameters<ThreadMessagesLoadPageCommand>[0] };
    result: GeneratedCommandResult<ThreadMessagesLoadPageCommand>;
  };
  [CMD.THREAD_USER_MESSAGES_LIST]: {
    args: { threadId: Parameters<ThreadUserMessagesListCommand>[0] };
    result: GeneratedCommandResult<ThreadUserMessagesListCommand>;
  };
  [CMD.THREAD_MESSAGES_SAVE]: {
    args: {
      threadId: Parameters<ThreadMessagesSaveCommand>[0];
      data: Parameters<ThreadMessagesSaveCommand>[1];
      expectedRevision: Parameters<ThreadMessagesSaveCommand>[2];
      scopeToken: Parameters<ThreadMessagesSaveCommand>[3];
    };
    result: GeneratedCommandResult<ThreadMessagesSaveCommand>;
  };
  [CMD.THREAD_MESSAGES_PATCH]: {
    args: {
      threadId: Parameters<ThreadMessagesPatchCommand>[0];
      upsertsJson: Parameters<ThreadMessagesPatchCommand>[1];
      removedIds: Parameters<ThreadMessagesPatchCommand>[2];
      expectedRevision: Parameters<ThreadMessagesPatchCommand>[3];
      scopeToken: Parameters<ThreadMessagesPatchCommand>[4];
    };
    result: GeneratedCommandResult<ThreadMessagesPatchCommand>;
  };
  [CMD.THREAD_MESSAGES_BACKUP]: {
    args: {
      threadId: Parameters<ThreadMessagesBackupCommand>[0];
      data: Parameters<ThreadMessagesBackupCommand>[1];
      scopeToken: Parameters<ThreadMessagesBackupCommand>[2];
    };
    result: GeneratedCommandResult<ThreadMessagesBackupCommand>;
  };
  [CMD.THREAD_SEARCH]: {
    args: { query: Parameters<ThreadSearchCommand>[0] };
    result: GeneratedCommandResult<ThreadSearchCommand>;
  };

  [CMD.WORKSPACE_SEARCH_START]: {
    args: {
      request: {
        searchId: string;
        mode: string;
        query: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        regex?: boolean;
        include?: string[];
        exclude?: string[];
        context?: number;
        limit?: number;
        workspaceUuid?: string | null;
      };
    };
    result: {
      searchId: string;
      status: string;
      degraded: boolean;
      files: Array<{
        path: string;
        matches: Array<{
          path: string;
          line: number;
          column: number;
          endColumn: number;
          preview: string;
          matchText: string;
        }>;
      }>;
      matchCount: number;
    };
  };
  [CMD.WORKSPACE_REPLACE_PREVIEW]: {
    args: {
      request: {
        searchId: string;
        query: string;
        replacement: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        regex?: boolean;
        include?: string[];
        exclude?: string[];
        workspaceUuid?: string | null;
        selectedPaths?: string[] | null;
      };
    };
    result: {
      token: string;
      expiresAtMs: number;
      files: Array<{
        path: string;
        matchCount: number;
        contentHash: string;
        mtimeMs: number;
        previewDiffLines: string[];
      }>;
    };
  };
  [CMD.WORKSPACE_REPLACE_APPLY]: {
    args: {
      request: { token: string; selectedPaths: string[] };
    };
    result: {
      results: Array<{ path: string; status: string; message: string | null }>;
      okCount: number;
      conflictCount: number;
      errorCount: number;
    };
  };

  // ---- task_storage（P3-任务中心 P1） ----
  //
  // wire shape 全部由 `src/generated/commands.ts` 推导（T4 不手抄、不
  // any）；`TaskDefinition` / `TaskRunRecord` 等类型消费方直接
  // `import type` 生成物。
  [CMD.TASK_LIST]: { result: GeneratedCommandResult<TaskListCommand> };
  [CMD.TASK_GET]: {
    args: { taskId: Parameters<TaskGetCommand>[0] };
    result: GeneratedCommandResult<TaskGetCommand>;
  };
  [CMD.TASK_SAVE]: {
    args: {
      definition: Parameters<TaskSaveCommand>[0];
      scopeToken: Parameters<TaskSaveCommand>[1];
    };
    result: GeneratedCommandResult<TaskSaveCommand>;
  };
  [CMD.TASK_DELETE]: {
    args: {
      taskId: Parameters<TaskDeleteCommand>[0];
      scopeToken: Parameters<TaskDeleteCommand>[1];
    };
    result: GeneratedCommandResult<TaskDeleteCommand>;
  };
  [CMD.TASK_RUN_LIST]: {
    args: { taskId: Parameters<TaskRunListCommand>[0] };
    result: GeneratedCommandResult<TaskRunListCommand>;
  };
  [CMD.TASK_RUN_GET]: {
    args: {
      taskId: Parameters<TaskRunGetCommand>[0];
      runId: Parameters<TaskRunGetCommand>[1];
    };
    result: GeneratedCommandResult<TaskRunGetCommand>;
  };
  [CMD.TASK_RUN_SAVE]: {
    args: {
      record: Parameters<TaskRunSaveCommand>[0];
      scopeToken: Parameters<TaskRunSaveCommand>[1];
    };
    result: GeneratedCommandResult<TaskRunSaveCommand>;
  };
  [CMD.TASK_SCRIPT_SAVE]: {
    args: {
      taskId: Parameters<TaskScriptSaveCommand>[0];
      nodeId: Parameters<TaskScriptSaveCommand>[1];
      runtime: Parameters<TaskScriptSaveCommand>[2];
      content: Parameters<TaskScriptSaveCommand>[3];
      scopeToken: Parameters<TaskScriptSaveCommand>[4];
    };
    result: GeneratedCommandResult<TaskScriptSaveCommand>;
  };
  [CMD.TASK_SCRIPT_GET]: {
    args: {
      taskId: Parameters<TaskScriptGetCommand>[0];
      fileName: Parameters<TaskScriptGetCommand>[1];
    };
    result: GeneratedCommandResult<TaskScriptGetCommand>;
  };
  [CMD.TASK_NODE_EXEC_SCRIPT]: {
    args: {
      taskId: Parameters<TaskNodeExecScriptCommand>[0];
      runId: Parameters<TaskNodeExecScriptCommand>[1];
      nodeId: Parameters<TaskNodeExecScriptCommand>[2];
    };
    result: GeneratedCommandResult<TaskNodeExecScriptCommand>;
  };
  [CMD.CODE_NODE_RUN]: {
    args: {
      language: Parameters<GeneratedCommands["codeNodeRun"]>[0];
      code: Parameters<GeneratedCommands["codeNodeRun"]>[1];
      input: Parameters<GeneratedCommands["codeNodeRun"]>[2];
    };
    result: GeneratedCommandResult<GeneratedCommands["codeNodeRun"]>;
  };
  // ---- sidecar（P1-2 + P1-1b 第 13 步） ----
  //
  // sidecar 走私有管道、不再监听端口；前端只经 `SIDECAR_JSON_REQUEST` / `SIDECAR_KB_UPLOAD`
  // 由宿主代发，原 `sidecar_port_get` 已在管道第四笔 4c 删除。
  //
  // 本域**没有**凭据推送命令：Sidecar 的凭据一律由它自己向宿主申请租约
  // （`credential_lease_issue`），前端不再经手 token。
  [CMD.SIDECAR_LIFECYCLE_STATE]: { result: GeneratedCommandSuccess<SidecarLifecycleStateCommand> };
  [CMD.SIDECAR_RESTART]: { result: GeneratedCommandSuccess<SidecarRestartCommand> };
  [CMD.SIDECAR_RESTART_IF_UNKNOWN]: {
    result: GeneratedCommandSuccess<SidecarRestartIfUnknownCommand>;
  };

  // ---- agent（P1-1b 第 13 步） ----
  //
  // 消费方矩阵（本步同 PR 去毒）：
  // - `agent_send_message`：`chatStore.ts::sendMessage`；
  // - `agent_abort_stream`：`chatStore.ts::stopStreaming`；
  // - `agent_submit_tool_approval` / `agent_submit_question_answer`：`chatStore.ts` 两处；
  // - `agent_model_assignments_get` / `agent_model_assignments_update`：`modelStore.ts` 两处。
  //
  // 入参字段走 Tauri 默认 Rust snake_case → JS camelCase 转换；嵌套结构
  // 体 `request` 内部字段保留 snake_case（见 `AgentSendMessageRequest` 注释）。
  [CMD.AGENT_SEND_MESSAGE]: {
    args: { request: AgentSendMessageRequest };
    result: GeneratedCommandResult<AgentSendMessageCommand>;
  };
  // 多流并行：可按 `streamId` 精确取消其一；缺省（不传 / undefined）则后端
  // 取消全部在途流。入参走 Tauri 默认 snake_case ↔ camelCase 转换。
  // `reason` 写进被停那一轮的中断记录，缺省为用户停止。
  [CMD.AGENT_ABORT_STREAM]: {
    args: {
      streamId?: Parameters<AgentAbortStreamCommand>[0];
      reason?: Parameters<AgentAbortStreamCommand>[1];
    };
    result: GeneratedCommandResult<AgentAbortStreamCommand>;
  };
  [CMD.AGENT_CANCEL_SUBAGENT]: {
    args: {
      threadId: Parameters<AgentCancelSubagentCommand>[0];
      workerId: Parameters<AgentCancelSubagentCommand>[1];
    };
    result: GeneratedCommandResult<AgentCancelSubagentCommand>;
  };
  [CMD.AGENT_WORKERS_POLL]: {
    args: {
      threadId: Parameters<AgentWorkersPollCommand>[0];
      cursor: Parameters<AgentWorkersPollCommand>[1];
      waitMs: Parameters<AgentWorkersPollCommand>[2];
    };
    result: GeneratedCommandResult<AgentWorkersPollCommand>;
  };
  [CMD.AGENT_WORKERS_CLAIM]: {
    args: {
      threadId: Parameters<AgentWorkersClaimCommand>[0];
      /** 缺省只认领会唤醒新一轮的结论；`WORKER_KIND.COMPACTION` 只认领轮后完成的压缩结果。 */
      kind?: Parameters<AgentWorkersClaimCommand>[1];
    };
    result: GeneratedCommandResult<AgentWorkersClaimCommand>;
  };
  [CMD.AGENT_WORKERS_SETTLE]: {
    args: {
      threadId: Parameters<AgentWorkersSettleCommand>[0];
      claimId: Parameters<AgentWorkersSettleCommand>[1];
      delivered: Parameters<AgentWorkersSettleCommand>[2];
      /** 作废：结果不再送达（前端校验不过的压缩结果），而不是释放重送。 */
      discard?: Parameters<AgentWorkersSettleCommand>[3];
    };
    result: GeneratedCommandResult<AgentWorkersSettleCommand>;
  };
  [CMD.PEER_INBOX_CLAIM]: {
    args: { threadId: Parameters<PeerInboxClaimCommand>[0] };
    result: GeneratedCommandResult<PeerInboxClaimCommand>;
  };
  [CMD.PEER_INBOX_SETTLE]: {
    args: {
      threadId: Parameters<PeerInboxSettleCommand>[0];
      claimId: Parameters<PeerInboxSettleCommand>[1];
      delivered: Parameters<PeerInboxSettleCommand>[2];
    };
    result: GeneratedCommandResult<PeerInboxSettleCommand>;
  };
  [CMD.PEER_INBOX_PENDING]: { result: GeneratedCommandResult<PeerInboxPendingCommand> };
  [CMD.AGENT_WORKERS_CANCEL_COMPACTION]: {
    args: {
      threadId: Parameters<AgentWorkersCancelCompactionCommand>[0];
      compactionId: Parameters<AgentWorkersCancelCompactionCommand>[1];
    };
    result: GeneratedCommandResult<AgentWorkersCancelCompactionCommand>;
  };
  [CMD.AGENT_WORKERS_STEER]: {
    args: {
      threadId: Parameters<AgentWorkersSteerCommand>[0];
      workerId: Parameters<AgentWorkersSteerCommand>[1];
      message: Parameters<AgentWorkersSteerCommand>[2];
    };
    result: GeneratedCommandResult<AgentWorkersSteerCommand>;
  };
  [CMD.AGENT_WORKERS_MESSAGE]: {
    args: {
      threadId: Parameters<AgentWorkersMessageCommand>[0];
      workerId: Parameters<AgentWorkersMessageCommand>[1];
      message: Parameters<AgentWorkersMessageCommand>[2];
    };
    result: GeneratedCommandResult<AgentWorkersMessageCommand>;
  };
  [CMD.AGENT_THREAD_STEER]: {
    args: {
      threadId: Parameters<AgentThreadSteerCommand>[0];
      steerId: Parameters<AgentThreadSteerCommand>[1];
      text: Parameters<AgentThreadSteerCommand>[2];
      probe?: Parameters<AgentThreadSteerCommand>[3];
    };
    result: GeneratedCommandResult<AgentThreadSteerCommand>;
  };
  [CMD.AGENT_ACTIVE_STREAMS]: {
    result: GeneratedCommandResult<AgentActiveStreamsCommand>;
  };
  [CMD.AGENT_SUBMIT_TOOL_APPROVAL]: {
    args: {
      approvalId: Parameters<AgentSubmitToolApprovalCommand>[0];
      approved: Parameters<AgentSubmitToolApprovalCommand>[1];
      toolName?: Parameters<AgentSubmitToolApprovalCommand>[2];
      sessionWide?: Parameters<AgentSubmitToolApprovalCommand>[3];
      /** 仅在 `sessionWide` 为真时有意义；缺省按 `category`。sidecar 拒绝未知值。 */
      sessionScope?: "category" | "turn";
      /** 用户在确认卡上改过的参数（如新建对话的 `model`）；没改就不传。sidecar 按白名单过滤并重新校验。 */
      edits?: Record<string, string>;
    };
    result: GeneratedCommandResult<AgentSubmitToolApprovalCommand>;
  };
  [CMD.AGENT_SUBMIT_QUESTION_ANSWER]: {
    args: {
      questionId: Parameters<AgentSubmitQuestionAnswerCommand>[0];
      answer: Parameters<AgentSubmitQuestionAnswerCommand>[1];
    };
    result: GeneratedCommandResult<AgentSubmitQuestionAnswerCommand>;
  };
  [CMD.AGENT_SUBMIT_TASK_GRAPH_OPERATION_RESULT]: {
    args: {
      operationId: string;
      success: boolean;
      resultJson?: string;
      error?: string;
    };
    result: { success: boolean };
  };
  // Agent 模型指派与兜底模型链契约见 `agentModelCommands.ts`（经 `extends` 合并）。
  // git 域与 forge 域契约见 `gitForgeCommands.ts`（经 `extends` 合并）。
  [CMD.EDIT_GRANT_PATH]: {
    args: { path: Parameters<EditGrantPathCommand>[0] };
    result: GeneratedCommandResult<EditGrantPathCommand>;
  };
  [CMD.EDIT_CHANGES_LIST]: {
    args: { threadId: Parameters<EditChangesListCommand>[0] };
    result: GeneratedCommandResult<EditChangesListCommand>;
  };
  [CMD.EDIT_CHANGE_DIFF]: {
    args: {
      threadId: Parameters<EditChangeDiffCommand>[0];
      path: Parameters<EditChangeDiffCommand>[1];
    };
    result: GeneratedCommandResult<EditChangeDiffCommand>;
  };
  [CMD.EDIT_CHANGES_KEEP]: {
    args: {
      threadId: Parameters<EditChangesKeepCommand>[0];
      paths: Parameters<EditChangesKeepCommand>[1];
      scopeToken: Parameters<EditChangesKeepCommand>[2];
    };
    result: GeneratedCommandResult<EditChangesKeepCommand>;
  };
  [CMD.EDIT_CHANGE_SET_BASELINE]: {
    args: {
      threadId: Parameters<EditChangeSetBaselineCommand>[0];
      path: Parameters<EditChangeSetBaselineCommand>[1];
      content: Parameters<EditChangeSetBaselineCommand>[2];
      scopeToken: Parameters<EditChangeSetBaselineCommand>[3];
    };
    result: GeneratedCommandResult<EditChangeSetBaselineCommand>;
  };
  [CMD.EDIT_CHANGES_UNDO]: {
    args: {
      threadId: Parameters<EditChangesUndoCommand>[0];
      paths: Parameters<EditChangesUndoCommand>[1];
      scopeToken: Parameters<EditChangesUndoCommand>[2];
    };
    result: GeneratedCommandResult<EditChangesUndoCommand>;
  };
  [CMD.EDIT_CHANGES_FIND_BY_PATH]: {
    args: {
      workspaceUuid: Parameters<EditChangesFindByPathCommand>[0];
      path: Parameters<EditChangesFindByPathCommand>[1];
    };
    result: GeneratedCommandResult<EditChangesFindByPathCommand>;
  };
  [CMD.SECRET_ENV_LIST]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<SecretEnvListCommand>;
  };
  [CMD.SECRET_ENV_DELETE]: {
    args: {
      names: Parameters<SecretEnvDeleteCommand>[0];
      threadId: Parameters<SecretEnvDeleteCommand>[1];
      scopeToken: Parameters<SecretEnvDeleteCommand>[2];
    };
    result: GeneratedCommandResult<SecretEnvDeleteCommand>;
  };
  [CMD.SECRET_ENV_TOKEN_GRANT]: {
    args: {
      threadId: Parameters<SecretEnvTokenGrantCommand>[0];
      scopeToken: Parameters<SecretEnvTokenGrantCommand>[1];
    };
    result: GeneratedCommandResult<SecretEnvTokenGrantCommand>;
  };
  [CMD.SECRET_ENV_REMOTE_HOSTS_LIST]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<SecretEnvRemoteHostsListCommand>;
  };
  [CMD.SECRET_ENV_REMOTE_GRANT]: {
    args: {
      profileId: Parameters<SecretEnvRemoteGrantCommand>[0];
      names: Parameters<SecretEnvRemoteGrantCommand>[1];
      scopeToken: Parameters<SecretEnvRemoteGrantCommand>[2];
    };
    result: GeneratedCommandResult<SecretEnvRemoteGrantCommand>;
  };
  [CMD.SECRET_ENV_REMOTE_SET_ALLOWED]: {
    args: {
      profileId: Parameters<SecretEnvRemoteSetAllowedCommand>[0];
      names: Parameters<SecretEnvRemoteSetAllowedCommand>[1];
      scopeToken: Parameters<SecretEnvRemoteSetAllowedCommand>[2];
    };
    result: GeneratedCommandResult<SecretEnvRemoteSetAllowedCommand>;
  };
  [CMD.SECRET_ENV_REMOTE_REVOKE]: {
    args: {
      profileId: Parameters<SecretEnvRemoteRevokeCommand>[0];
      scopeToken: Parameters<SecretEnvRemoteRevokeCommand>[1];
    };
    result: GeneratedCommandResult<SecretEnvRemoteRevokeCommand>;
  };
  [CMD.SECRET_ENV_REVEAL]: {
    args: {
      name: Parameters<SecretEnvRevealCommand>[0];
      scopeToken: Parameters<SecretEnvRevealCommand>[1];
    };
    result: GeneratedCommandResult<SecretEnvRevealCommand>;
  };
  [CMD.MEMORY_LIST]: {
    args: {
      filter: Parameters<MemoryListCommand>[0];
    };
    result: GeneratedCommandResult<MemoryListCommand>;
  };
  [CMD.MEMORY_CREATE]: {
    args: {
      scope: Parameters<MemoryCreateCommand>[0];
      workspaceUuid: Parameters<MemoryCreateCommand>[1];
      kind: Parameters<MemoryCreateCommand>[2];
      title: Parameters<MemoryCreateCommand>[3];
      text: Parameters<MemoryCreateCommand>[4];
      tags: Parameters<MemoryCreateCommand>[5];
      scopeToken: Parameters<MemoryCreateCommand>[6];
    };
    result: GeneratedCommandResult<MemoryCreateCommand>;
  };
  [CMD.MEMORY_UPDATE]: {
    args: {
      id: Parameters<MemoryUpdateCommand>[0];
      workspaceUuid: Parameters<MemoryUpdateCommand>[1];
      expectedRevision: Parameters<MemoryUpdateCommand>[2];
      kind: Parameters<MemoryUpdateCommand>[3];
      title: Parameters<MemoryUpdateCommand>[4];
      text: Parameters<MemoryUpdateCommand>[5];
      tags: Parameters<MemoryUpdateCommand>[6];
      scopeToken: Parameters<MemoryUpdateCommand>[7];
    };
    result: GeneratedCommandResult<MemoryUpdateCommand>;
  };
  [CMD.MEMORY_DELETE]: {
    args: {
      id: Parameters<MemoryDeleteCommand>[0];
      workspaceUuid: Parameters<MemoryDeleteCommand>[1];
      expectedRevision: Parameters<MemoryDeleteCommand>[2];
      scopeToken: Parameters<MemoryDeleteCommand>[3];
    };
    result: GeneratedCommandResult<MemoryDeleteCommand>;
  };
  [CMD.THREAD_MEMORY_LIST]: {
    args: {
      threadId: Parameters<ThreadMemoryListCommand>[0];
    };
    result: GeneratedCommandResult<ThreadMemoryListCommand>;
  };
  [CMD.THREAD_MEMORY_UPDATE]: {
    args: {
      threadId: Parameters<ThreadMemoryUpdateCommand>[0];
      id: Parameters<ThreadMemoryUpdateCommand>[1];
      expectedRevision: Parameters<ThreadMemoryUpdateCommand>[2];
      text: Parameters<ThreadMemoryUpdateCommand>[3];
      scopeToken: Parameters<ThreadMemoryUpdateCommand>[4];
    };
    result: GeneratedCommandResult<ThreadMemoryUpdateCommand>;
  };
  [CMD.THREAD_MEMORY_DELETE]: {
    args: {
      threadId: Parameters<ThreadMemoryDeleteCommand>[0];
      id: Parameters<ThreadMemoryDeleteCommand>[1];
      expectedRevision: Parameters<ThreadMemoryDeleteCommand>[2];
      scopeToken: Parameters<ThreadMemoryDeleteCommand>[3];
    };
    result: GeneratedCommandResult<ThreadMemoryDeleteCommand>;
  };
  [CMD.PROJECT_RULES_LIST]: {
    args: {
      workspaceUuid: Parameters<ProjectRulesListCommand>[0];
    };
    result: GeneratedCommandResult<ProjectRulesListCommand>;
  };
  [CMD.PROJECT_RULES_READ]: {
    args: {
      workspaceUuid: Parameters<ProjectRulesReadCommand>[0];
      memberId: Parameters<ProjectRulesReadCommand>[1];
      relativePath: Parameters<ProjectRulesReadCommand>[2];
    };
    result: GeneratedCommandResult<ProjectRulesReadCommand>;
  };
  [CMD.PROJECT_RULES_WRITE]: {
    args: {
      workspaceUuid: Parameters<ProjectRulesWriteCommand>[0];
      memberId: Parameters<ProjectRulesWriteCommand>[1];
      relativePath: Parameters<ProjectRulesWriteCommand>[2];
      content: Parameters<ProjectRulesWriteCommand>[3];
      expectedHash: Parameters<ProjectRulesWriteCommand>[4];
      scopeToken: Parameters<ProjectRulesWriteCommand>[5];
    };
    result: GeneratedCommandResult<ProjectRulesWriteCommand>;
  };

  // ---- browser_tab（编辑工作区内嵌浏览器标签） ----
  //
  // 消费方：`browserTabManager.ts`（运行期保活 / bounds 跟踪 / 显隐 / 导航 /
  // 关闭）。`bounds` 为嵌套结构体 `BrowserTabBounds`（生成物 camelCase 同形：
  // `{ x; y; width; height }`），其余参数走 Tauri 默认 snake_case → camelCase
  // 转换（`tab_id` → `tabId`）。
  [CMD.BROWSER_TAB_CREATE]: {
    args: {
      tabId: Parameters<BrowserTabCreateCommand>[0];
      url: Parameters<BrowserTabCreateCommand>[1];
      bounds: Parameters<BrowserTabCreateCommand>[2];
      dark: Parameters<BrowserTabCreateCommand>[3];
      identityId: Parameters<BrowserTabCreateCommand>[4];
    };
    result: GeneratedCommandResult<BrowserTabCreateCommand>;
  };
  [CMD.BROWSER_TAB_SET_BOUNDS]: {
    args: {
      tabId: Parameters<BrowserTabSetBoundsCommand>[0];
      bounds: Parameters<BrowserTabSetBoundsCommand>[1];
    };
    result: GeneratedCommandResult<BrowserTabSetBoundsCommand>;
  };
  [CMD.BROWSER_TAB_SET_ZOOM]: {
    args: {
      tabId: Parameters<BrowserTabSetZoomCommand>[0];
      factor: Parameters<BrowserTabSetZoomCommand>[1];
    };
    result: GeneratedCommandResult<BrowserTabSetZoomCommand>;
  };
  [CMD.BROWSER_TAB_SET_VISIBLE]: {
    args: {
      tabId: Parameters<BrowserTabSetVisibleCommand>[0];
      visible: Parameters<BrowserTabSetVisibleCommand>[1];
    };
    result: GeneratedCommandResult<BrowserTabSetVisibleCommand>;
  };
  [CMD.BROWSER_TAB_CAPTURE_PREVIEW]: {
    args: { tabId: Parameters<BrowserTabCapturePreviewCommand>[0] };
    result: GeneratedCommandResult<BrowserTabCapturePreviewCommand>;
  };
  [CMD.BROWSER_TAB_NAVIGATE]: {
    args: {
      tabId: Parameters<BrowserTabNavigateCommand>[0];
      url: Parameters<BrowserTabNavigateCommand>[1];
    };
    result: GeneratedCommandResult<BrowserTabNavigateCommand>;
  };
  [CMD.BROWSER_TAB_GO_BACK]: {
    args: { tabId: Parameters<BrowserTabGoBackCommand>[0] };
    result: GeneratedCommandResult<BrowserTabGoBackCommand>;
  };
  [CMD.BROWSER_TAB_GO_FORWARD]: {
    args: { tabId: Parameters<BrowserTabGoForwardCommand>[0] };
    result: GeneratedCommandResult<BrowserTabGoForwardCommand>;
  };
  [CMD.BROWSER_TAB_SET_THEME]: {
    args: {
      tabId: Parameters<BrowserTabSetThemeCommand>[0];
      dark: Parameters<BrowserTabSetThemeCommand>[1];
    };
    result: GeneratedCommandResult<BrowserTabSetThemeCommand>;
  };
  [CMD.BROWSER_TAB_CLOSE]: {
    args: { tabId: Parameters<BrowserTabCloseCommand>[0] };
    result: GeneratedCommandResult<BrowserTabCloseCommand>;
  };
  [CMD.BROWSER_TAB_RECONCILE]: {
    args: { activeTabIds: Parameters<BrowserTabReconcileCommand>[0] };
    result: GeneratedCommandResult<BrowserTabReconcileCommand>;
  };
  [CMD.BROWSER_TAB_OPEN_EXTERNAL]: {
    args: { url: Parameters<BrowserTabOpenExternalCommand>[0] };
    result: GeneratedCommandResult<BrowserTabOpenExternalCommand>;
  };
  [CMD.BROWSER_TAB_FETCH_FAVICON]: {
    args: { url: Parameters<BrowserTabFetchFaviconCommand>[0] };
    result: GeneratedCommandResult<BrowserTabFetchFaviconCommand>;
  };
  [CMD.BROWSER_TAB_AGENT_STOP]: {
    args: { tabId: Parameters<BrowserTabAgentStopCommand>[0] };
    result: GeneratedCommandResult<BrowserTabAgentStopCommand>;
  };
  [CMD.BROWSER_HISTORY_MENU]: {
    args: { itemsJson: Parameters<BrowserHistoryMenuCommand>[0] };
    result: GeneratedCommandResult<BrowserHistoryMenuCommand>;
  };
  [CMD.PLUGIN_HOST_SERVICE_INVOKE]: {
    args: { request: Parameters<PluginHostServiceInvokeCommand>[0] };
    result: GeneratedCommandResult<PluginHostServiceInvokeCommand>;
  };
  [CMD.PLUGIN_LIST]: {
    args: undefined;
    result: import("../generated/commands").PluginRecord[];
  };
  [CMD.PLUGIN_TOPBAR_SNAPSHOT]: {
    args: {
      pluginId: Parameters<PluginTopbarSnapshotCommand>[0];
      itemId: Parameters<PluginTopbarSnapshotCommand>[1];
    };
    result: GeneratedCommandResult<PluginTopbarSnapshotCommand>;
  };
  [CMD.PLUGIN_TOPBAR_SURFACE_OPEN]: {
    args: { request: Parameters<PluginTopbarSurfaceOpenCommand>[0] };
    result: GeneratedCommandResult<PluginTopbarSurfaceOpenCommand>;
  };
  [CMD.PLUGIN_EDITOR_OPEN]: {
    args: { request: Parameters<PluginEditorOpenCommand>[0] };
    result: GeneratedCommandResult<PluginEditorOpenCommand>;
  };
  [CMD.PLUGIN_EDITOR_SAVE]: {
    args: {
      request: Parameters<PluginEditorSaveCommand>[0];
      scopeToken: GeneratedAccountScopeToken;
    };
    result: GeneratedCommandResult<PluginEditorSaveCommand>;
  };
  [CMD.PLUGIN_ICON_DATA_URL]: {
    args: { pluginId: Parameters<PluginIconDataUrlCommand>[0] };
    result: GeneratedCommandResult<PluginIconDataUrlCommand>;
  };
  [CMD.PLUGIN_I18N_MESSAGES]: {
    args: {
      pluginId: Parameters<PluginI18nMessagesCommand>[0];
      locale: Parameters<PluginI18nMessagesCommand>[1];
    };
    result: GeneratedCommandResult<PluginI18nMessagesCommand>;
  };
  [CMD.PLUGIN_ICON_DATA_URL]: {
    args: { pluginId: Parameters<PluginIconDataUrlCommand>[0] };
    result: GeneratedCommandResult<PluginIconDataUrlCommand>;
  };
  [CMD.PLUGIN_I18N_MESSAGES]: {
    args: {
      pluginId: Parameters<PluginI18nMessagesCommand>[0];
      locale: Parameters<PluginI18nMessagesCommand>[1];
    };
    result: GeneratedCommandResult<PluginI18nMessagesCommand>;
  };
  [CMD.PLUGIN_INSTALL_PREVIEW]: {
    args: { packagePath: Parameters<PluginInstallPreviewCommand>[0] };
    result: GeneratedCommandResult<PluginInstallPreviewCommand>;
  };
  [CMD.PLUGIN_INSTALL]: {
    args: {
      packagePath: Parameters<PluginInstallCommand>[0];
      developerMode: Parameters<PluginInstallCommand>[1];
      grantedOptionalPermissions: PluginInstallGrantSelection[] | null;
      approveTrustedWorkers?: Parameters<PluginInstallCommand>[3];
      scopeToken: Parameters<PluginInstallCommand>[4];
    };
    result: GeneratedCommandResult<PluginInstallCommand>;
  };
  [CMD.PLUGIN_HOST_PERMISSION_LIST]: {
    args: { pluginId: string };
    result: import("../generated/commands").PluginHostPermissionGrant[];
  };
  [CMD.PLUGIN_HOST_PERMISSION_SET]: {
    args: {
      pluginId: string;
      permission: string;
      granted: boolean;
      scopeToken: GeneratedAccountScopeToken;
    };
    result: import("../generated/commands").PluginHostPermissionGrant[];
  };
  [CMD.PLUGIN_WORKSPACE_PERMISSION_LIST]: {
    args: { pluginId: string; workspaceId: string };
    result: import("../generated/commands").PluginWorkspacePermissionGrant[];
  };
  [CMD.PLUGIN_WORKSPACE_PERMISSION_SET]: {
    args: {
      pluginId: string;
      workspaceId: string;
      permission: string;
      granted: boolean;
      scopeToken: GeneratedAccountScopeToken;
    };
    result: import("../generated/commands").PluginWorkspacePermissionGrant[];
  };
  [CMD.PLUGIN_CREDENTIALS_LIST]: {
    args: { pluginId: Parameters<PluginCredentialsListCommand>[0] };
    result: GeneratedCommandResult<PluginCredentialsListCommand>;
  };
  [CMD.PLUGIN_CREDENTIAL_SET]: {
    args: {
      pluginId: Parameters<PluginCredentialSetCommand>[0];
      credentialId: Parameters<PluginCredentialSetCommand>[1];
      secret: Parameters<PluginCredentialSetCommand>[2];
      scopeToken: Parameters<PluginCredentialSetCommand>[3];
    };
    result: GeneratedCommandResult<PluginCredentialSetCommand>;
  };
  [CMD.PLUGIN_CREDENTIAL_DELETE]: {
    args: {
      pluginId: Parameters<PluginCredentialDeleteCommand>[0];
      credentialId: Parameters<PluginCredentialDeleteCommand>[1];
      scopeToken: Parameters<PluginCredentialDeleteCommand>[2];
    };
    result: GeneratedCommandResult<PluginCredentialDeleteCommand>;
  };
  [CMD.PLUGIN_OAUTH_CLIENT_SECRET_SET]: {
    args: {
      pluginId: Parameters<PluginOauthClientSecretSetCommand>[0];
      credentialId: Parameters<PluginOauthClientSecretSetCommand>[1];
      secret: Parameters<PluginOauthClientSecretSetCommand>[2];
      scopeToken: Parameters<PluginOauthClientSecretSetCommand>[3];
    };
    result: GeneratedCommandResult<PluginOauthClientSecretSetCommand>;
  };
  [CMD.PLUGIN_OAUTH_CLIENT_SECRET_DELETE]: {
    args: {
      pluginId: Parameters<PluginOauthClientSecretDeleteCommand>[0];
      credentialId: Parameters<PluginOauthClientSecretDeleteCommand>[1];
      scopeToken: Parameters<PluginOauthClientSecretDeleteCommand>[2];
    };
    result: GeneratedCommandResult<PluginOauthClientSecretDeleteCommand>;
  };
  [CMD.PLUGIN_OAUTH_BEGIN]: {
    args: {
      pluginId: Parameters<PluginOauthBeginCommand>[0];
      credentialId: Parameters<PluginOauthBeginCommand>[1];
    };
    result: GeneratedCommandResult<PluginOauthBeginCommand>;
  };
  [CMD.PLUGIN_OAUTH_DISCONNECT]: {
    args: {
      pluginId: Parameters<PluginOauthDisconnectCommand>[0];
      credentialId: Parameters<PluginOauthDisconnectCommand>[1];
      scopeToken: Parameters<PluginOauthDisconnectCommand>[2];
    };
    result: GeneratedCommandResult<PluginOauthDisconnectCommand>;
  };
  [CMD.PLUGIN_SCHEDULE_LIST]: {
    args: { pluginId: Parameters<PluginScheduleListCommand>[0] };
    result: GeneratedCommandResult<PluginScheduleListCommand>;
  };
  [CMD.PLUGIN_SCHEDULE_SET_ENABLED]: {
    args: {
      pluginId: Parameters<PluginScheduleSetEnabledCommand>[0];
      triggerId: Parameters<PluginScheduleSetEnabledCommand>[1];
      enabled: Parameters<PluginScheduleSetEnabledCommand>[2];
      scopeToken: Parameters<PluginScheduleSetEnabledCommand>[3];
    };
    result: GeneratedCommandResult<PluginScheduleSetEnabledCommand>;
  };
  [CMD.PLUGIN_SCHEDULE_SET_PAUSED]: {
    args: {
      pluginId: Parameters<PluginScheduleSetPausedCommand>[0];
      triggerId: Parameters<PluginScheduleSetPausedCommand>[1];
      paused: Parameters<PluginScheduleSetPausedCommand>[2];
      scopeToken: Parameters<PluginScheduleSetPausedCommand>[3];
    };
    result: GeneratedCommandResult<PluginScheduleSetPausedCommand>;
  };
  [CMD.PLUGIN_SCHEDULE_RETRY]: {
    args: {
      pluginId: Parameters<PluginScheduleRetryCommand>[0];
      triggerId: Parameters<PluginScheduleRetryCommand>[1];
    };
    result: GeneratedCommandResult<PluginScheduleRetryCommand>;
  };
  [CMD.PLUGIN_ENABLE]: {
    args: {
      pluginId: Parameters<PluginEnableCommand>[0];
      replaceConflicts: Parameters<PluginEnableCommand>[1];
      scopeToken: Parameters<PluginEnableCommand>[2];
    };
    result: GeneratedCommandResult<PluginEnableCommand>;
  };
  [CMD.PLUGIN_DISABLE]: {
    args: {
      pluginId: Parameters<PluginDisableCommand>[0];
      scopeToken: Parameters<PluginDisableCommand>[1];
    };
    result: GeneratedCommandResult<PluginDisableCommand>;
  };
  [CMD.PLUGIN_UNINSTALL]: {
    args: {
      pluginId: Parameters<PluginUninstallCommand>[0];
      purgeData: Parameters<PluginUninstallCommand>[1];
      scopeToken: Parameters<PluginUninstallCommand>[2];
    };
    result: GeneratedCommandResult<PluginUninstallCommand>;
  };
  [CMD.PLUGIN_STORAGE_OVERVIEW]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<PluginStorageOverviewCommand>;
  };
  [CMD.PLUGIN_AI_RUNTIME_INVOKE]: {
    args: {
      request: Parameters<PluginAiRuntimeInvokeCommand>[0];
      scopeToken: Parameters<PluginAiRuntimeInvokeCommand>[1];
    };
    result: GeneratedCommandResult<PluginAiRuntimeInvokeCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_OPEN]: {
    args: { request: Parameters<PluginWorkspaceOpenCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceOpenCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_CLOSE]: {
    args: { instanceId: Parameters<PluginWorkspaceCloseCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceCloseCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_PUBLISH_CONTEXT]: {
    args: { request: Parameters<PluginWorkspacePublishContextCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspacePublishContextCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_KV_GET]: {
    args: { request: Parameters<PluginWorkspaceKvGetCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceKvGetCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_KV_SET]: {
    args: {
      request: Parameters<PluginWorkspaceKvSetCommand>[0];
      scopeToken: Parameters<PluginWorkspaceKvSetCommand>[1];
    };
    result: GeneratedCommandResult<PluginWorkspaceKvSetCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_KV_DELETE]: {
    args: {
      request: Parameters<PluginWorkspaceKvDeleteCommand>[0];
      scopeToken: Parameters<PluginWorkspaceKvDeleteCommand>[1];
    };
    result: GeneratedCommandResult<PluginWorkspaceKvDeleteCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_STORAGE_USAGE]: {
    args: { request: Parameters<PluginWorkspaceStorageUsageCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceStorageUsageCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_BEGIN]: {
    args: { request: Parameters<PluginWorkspaceBlobBeginCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceBlobBeginCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_CHUNK]: {
    args: { request: Parameters<PluginWorkspaceBlobChunkCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceBlobChunkCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_COMMIT]: {
    args: {
      request: Parameters<PluginWorkspaceBlobCommitCommand>[0];
      scopeToken: Parameters<PluginWorkspaceBlobCommitCommand>[1];
    };
    result: GeneratedCommandResult<PluginWorkspaceBlobCommitCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_ABORT]: {
    args: { request: Parameters<PluginWorkspaceBlobAbortCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceBlobAbortCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_DELETE]: {
    args: {
      request: Parameters<PluginWorkspaceBlobDeleteCommand>[0];
      scopeToken: Parameters<PluginWorkspaceBlobDeleteCommand>[1];
    };
    result: GeneratedCommandResult<PluginWorkspaceBlobDeleteCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_LIST]: {
    args: { request: Parameters<PluginWorkspaceBlobListCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceBlobListCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_BLOB_RESOLVE]: {
    args: { request: Parameters<PluginWorkspaceBlobResolveCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceBlobResolveCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_OPEN_EXTERNAL]: {
    args: { request: Parameters<PluginWorkspaceOpenExternalCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceOpenExternalCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_CAPTURE_ATTACHMENT]: {
    args: { request: Parameters<PluginWorkspaceCaptureAttachmentCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceCaptureAttachmentCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_AGENT_TRIGGER_AUDIT]: {
    args: { request: Parameters<PluginWorkspaceAgentTriggerAuditCommand>[0] };
    result: GeneratedCommandResult<PluginWorkspaceAgentTriggerAuditCommand>;
  };
  [CMD.PLUGIN_WORKSPACE_DROP_INGEST]: {
    args: { instanceId: string; paths: string[] };
    result: import("../generated/commands").PluginWorkspaceBlobRef[];
  };
  [CMD.PLUGIN_WORKSPACE_EXPORT_BLOB]: {
    args: { instanceId: string; blobId: string; destination: string };
    result: number;
  };
  [CMD.PLUGIN_WORKSPACE_OPEN_FILE]: {
    args: {
      instanceId: string;
      path: string;
      extensions: string[];
      maxBytes: number;
    };
    result: import("../generated/commands").PluginWorkspaceBlobRef;
  };
  [CMD.PLUGIN_STUDIO_GRANT_OPEN]: {
    args: { projectRoot: Parameters<PluginStudioGrantOpenCommand>[0] };
    result: GeneratedCommandResult<PluginStudioGrantOpenCommand>;
  };
  [CMD.PLUGIN_STUDIO_GRANT_STATUS]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<PluginStudioGrantStatusCommand>;
  };
  [CMD.PLUGIN_STUDIO_GRANT_REVOKE]: {
    args: { scopeToken: Parameters<PluginStudioGrantRevokeCommand>[0] };
    result: GeneratedCommandResult<PluginStudioGrantRevokeCommand>;
  };
  [CMD.PLUGIN_STUDIO_VALIDATE]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<PluginStudioValidateCommand>;
  };
  [CMD.PLUGIN_STUDIO_PACK]: {
    args: { outputPath: Parameters<PluginStudioPackCommand>[0] };
    result: GeneratedCommandResult<PluginStudioPackCommand>;
  };
  [CMD.PLUGIN_STUDIO_PREVIEW_START]: {
    args: { localModeWorkers?: Parameters<PluginStudioPreviewStartCommand>[0] };
    result: GeneratedCommandResult<PluginStudioPreviewStartCommand>;
  };
  [CMD.PLUGIN_STUDIO_PREVIEW_STATUS]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<PluginStudioPreviewStatusCommand>;
  };
  [CMD.PLUGIN_STUDIO_PREVIEW_STOP]: {
    args: Record<string, never>;
    result: GeneratedCommandResult<PluginStudioPreviewStopCommand>;
  };
  [CMD.PLUGIN_STUDIO_DEV_INSTALL]: {
    args: { scopeToken: Parameters<PluginStudioDevInstallCommand>[0] };
    result: GeneratedCommandResult<PluginStudioDevInstallCommand>;
  };
  [CMD.CHANNEL_CONFIG_GET]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelConfigGetCommand>;
  };
  [CMD.CHANNEL_CONFIG_SET]: {
    args: {
      config: Parameters<ChannelConfigSetCommand>[0];
      scopeToken: Parameters<ChannelConfigSetCommand>[1];
    };
    result: GeneratedCommandResult<ChannelConfigSetCommand>;
  };
  [CMD.CHANNEL_ACCOUNT_CREATE]: {
    args: {
      account: Parameters<ChannelAccountCreateCommand>[0];
      secret: Parameters<ChannelAccountCreateCommand>[1];
      scopeToken: Parameters<ChannelAccountCreateCommand>[2];
    };
    result: GeneratedCommandResult<ChannelAccountCreateCommand>;
  };
  [CMD.CHANNEL_ACCOUNT_DELETE]: {
    args: {
      provider: Parameters<ChannelAccountDeleteCommand>[0];
      accountId: Parameters<ChannelAccountDeleteCommand>[1];
      scopeToken: Parameters<ChannelAccountDeleteCommand>[2];
    };
    result: GeneratedCommandResult<ChannelAccountDeleteCommand>;
  };
  [CMD.CHANNEL_SECRET_SET]: {
    args: {
      accountId: Parameters<ChannelSecretSetCommand>[0];
      secret: Parameters<ChannelSecretSetCommand>[1];
      scopeToken: Parameters<ChannelSecretSetCommand>[2];
    };
    result: GeneratedCommandResult<ChannelSecretSetCommand>;
  };
  [CMD.CHANNEL_SECRET_PRESENT]: {
    args: { accountId: Parameters<ChannelSecretPresentCommand>[0] };
    result: GeneratedCommandResult<ChannelSecretPresentCommand>;
  };
  [CMD.CHANNEL_PENDING_PEERS]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelPendingPeersCommand>;
  };
  [CMD.CHANNEL_PEER_APPROVE]: {
    args: {
      accountId: Parameters<ChannelPeerApproveCommand>[0];
      peerId: Parameters<ChannelPeerApproveCommand>[1];
      scopeToken: Parameters<ChannelPeerApproveCommand>[2];
    };
    result: GeneratedCommandResult<ChannelPeerApproveCommand>;
  };
  [CMD.CHANNEL_PEER_IGNORE]: {
    args: {
      accountId: Parameters<ChannelPeerIgnoreCommand>[0];
      peerId: Parameters<ChannelPeerIgnoreCommand>[1];
    };
    result: GeneratedCommandResult<ChannelPeerIgnoreCommand>;
  };
  [CMD.CHANNEL_SEND_TEXT]: {
    args: {
      provider: Parameters<ChannelSendTextCommand>[0];
      accountId: Parameters<ChannelSendTextCommand>[1];
      peerId: Parameters<ChannelSendTextCommand>[2];
      text: Parameters<ChannelSendTextCommand>[3];
    };
    result: GeneratedCommandResult<ChannelSendTextCommand>;
  };
  [CMD.CHANNEL_CONNECTOR_START]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelConnectorStartCommand>;
  };
  [CMD.CHANNEL_CONNECTOR_STATUS]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelConnectorStatusCommand>;
  };
  [CMD.CHANNEL_ACCOUNT_INBOUND_STATUS]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelAccountInboundStatusCommand>;
  };
  [CMD.CHANNEL_CONNECTOR_STOP]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelConnectorStopCommand>;
  };
  [CMD.CHANNEL_WECHAT_QR_START]: {
    args: undefined;
    result: GeneratedCommandResult<ChannelWechatQrStartCommand>;
  };
  [CMD.CHANNEL_WECHAT_QR_POLL]: {
    args: {
      sessionId: Parameters<ChannelWechatQrPollCommand>[0];
      verifyCode: Parameters<ChannelWechatQrPollCommand>[1];
    };
    result: GeneratedCommandResult<ChannelWechatQrPollCommand>;
  };
  [CMD.CHANNEL_WECHAT_QR_CANCEL]: {
    args: { sessionId: Parameters<ChannelWechatQrCancelCommand>[0] };
    result: GeneratedCommandResult<ChannelWechatQrCancelCommand>;
  };
  [CMD.CHANNEL_WECHAT_ACCOUNT_CREATE]: {
    args: {
      permission: Parameters<ChannelWechatAccountCreateCommand>[0];
      modelKey: Parameters<ChannelWechatAccountCreateCommand>[1];
      scopeToken: Parameters<ChannelWechatAccountCreateCommand>[2];
    };
    result: GeneratedCommandResult<ChannelWechatAccountCreateCommand>;
  };
  [CMD.CHANNEL_WECHAT_ACCOUNT_REAUTHORIZE]: {
    args: {
      accountId: Parameters<ChannelWechatAccountReauthorizeCommand>[0];
      modelKey: Parameters<ChannelWechatAccountReauthorizeCommand>[1];
      confirmIdentityChange: Parameters<ChannelWechatAccountReauthorizeCommand>[2];
      scopeToken: Parameters<ChannelWechatAccountReauthorizeCommand>[3];
    };
    result: GeneratedCommandResult<ChannelWechatAccountReauthorizeCommand>;
  };
  [CMD.MOBILE_STATUS]: { result: GeneratedCommandResult<MobileStatusCommand> };
  [CMD.MOBILE_PAIRING_START]: { result: GeneratedCommandResult<MobilePairingStartCommand> };
  [CMD.MOBILE_PAIRING_CANCEL]: { result: GeneratedCommandResult<MobilePairingCancelCommand> };
  [CMD.MOBILE_PAIR_DECIDE]: {
    args: {
      requestId: Parameters<MobilePairDecideCommand>[0];
      allow: Parameters<MobilePairDecideCommand>[1];
    };
    result: GeneratedCommandResult<MobilePairDecideCommand>;
  };
  [CMD.MOBILE_DEVICE_RENAME]: {
    args: {
      deviceId: Parameters<MobileDeviceRenameCommand>[0];
      name: Parameters<MobileDeviceRenameCommand>[1];
      scopeToken: Parameters<MobileDeviceRenameCommand>[2];
    };
    result: GeneratedCommandResult<MobileDeviceRenameCommand>;
  };
  [CMD.MOBILE_DEVICE_REVOKE]: {
    args: {
      deviceId: Parameters<MobileDeviceRevokeCommand>[0];
      scopeToken: Parameters<MobileDeviceRevokeCommand>[1];
    };
    result: GeneratedCommandResult<MobileDeviceRevokeCommand>;
  };
  [CMD.MOBILE_SET_ENABLED]: {
    args: {
      enabled: Parameters<MobileSetEnabledCommand>[0];
      scopeToken: Parameters<MobileSetEnabledCommand>[1];
    };
    result: GeneratedCommandResult<MobileSetEnabledCommand>;
  };
  [CMD.MOBILE_PUSH_KEY_STATUS]: {
    args: undefined;
    result: GeneratedCommandResult<MobilePushKeyStatusCommand>;
  };
  [CMD.MOBILE_PUSH_KEY_IMPORT]: {
    args: {
      path: Parameters<MobilePushKeyImportCommand>[0];
      keyId: Parameters<MobilePushKeyImportCommand>[1];
      teamId: Parameters<MobilePushKeyImportCommand>[2];
      scopeToken: Parameters<MobilePushKeyImportCommand>[3];
    };
    result: GeneratedCommandResult<MobilePushKeyImportCommand>;
  };
  [CMD.MOBILE_PUSH_KEY_REMOVE]: {
    args: { scopeToken: Parameters<MobilePushKeyRemoveCommand>[0] };
    result: GeneratedCommandResult<MobilePushKeyRemoveCommand>;
  };
  [CMD.MOBILE_PUSH_TEST]: {
    args: {
      title: Parameters<MobilePushTestCommand>[0];
      body: Parameters<MobilePushTestCommand>[1];
    };
    result: GeneratedCommandResult<MobilePushTestCommand>;
  };
  [CMD.MOBILE_NOTIFY]: {
    args: {
      conversationId: Parameters<MobileNotifyCommand>[0];
      title: Parameters<MobileNotifyCommand>[1];
      body: Parameters<MobileNotifyCommand>[2];
      kind: Parameters<MobileNotifyCommand>[3];
      needId: Parameters<MobileNotifyCommand>[4];
    };
    result: GeneratedCommandResult<MobileNotifyCommand>;
  };
  [CMD.MOBILE_RELAY_URL_GET]: {
    args: undefined;
    result: GeneratedCommandResult<MobileRelayUrlGetCommand>;
  };
  [CMD.MOBILE_RELAY_URL_SET]: {
    args: {
      url: Parameters<MobileRelayUrlSetCommand>[0];
      scopeToken: Parameters<MobileRelayUrlSetCommand>[1];
    };
    result: GeneratedCommandResult<MobileRelayUrlSetCommand>;
  };
  [CMD.MOBILE_RELAY_STATE_GET]: {
    args: undefined;
    result: GeneratedCommandResult<MobileRelayStateGetCommand>;
  };
  [CMD.MOBILE_RELAY_SET_ENABLED]: {
    args: {
      enabled: Parameters<MobileRelaySetEnabledCommand>[0];
      scopeToken: Parameters<MobileRelaySetEnabledCommand>[1];
    };
    result: GeneratedCommandResult<MobileRelaySetEnabledCommand>;
  };
  [CMD.MOBILE_BETA_SET]: {
    args: {
      enabled: Parameters<MobileBetaSetCommand>[0];
      scopeToken: Parameters<MobileBetaSetCommand>[1];
    };
    result: GeneratedCommandResult<MobileBetaSetCommand>;
  };
  [CMD.GLOBAL_WORKER_INSTALL_PREVIEW]: {
    args: { packagePath: string };
    result: import("./pluginWorkerTypes").GlobalWorkerManifest;
  };
  [CMD.GLOBAL_WORKER_INSTALL]: {
    args: {
      packagePath: string;
      publisherPublicKeyBase64: string | null;
      developerMode: boolean;
      scopeToken: GeneratedAccountScopeToken;
    };
    result: import("./pluginWorkerTypes").GlobalWorkerManifest;
  };
  [CMD.GLOBAL_WORKER_LIST]: {
    args: undefined;
    result: import("./pluginWorkerTypes").GlobalWorkerServiceRecord[];
  };
  [CMD.GLOBAL_WORKER_SET_ENABLED]: {
    args: {
      serviceId: string;
      version: string;
      enabled: boolean;
      scopeToken: GeneratedAccountScopeToken;
    };
    result: void;
  };
  [CMD.GLOBAL_WORKER_UNINSTALL]: {
    args: { serviceId: string; version: string; scopeToken: GeneratedAccountScopeToken };
    result: void;
  };
  [CMD.PLUGIN_WORKER_INVOKE]: {
    args: { request: import("./pluginWorkerTypes").WorkerInvokeRequest };
    result: import("./pluginWorkerTypes").WorkerInvokeResult;
  };
  [CMD.PLUGIN_WORKER_AUDIT_LIST]: {
    args: { pluginId: string | null; limit: number | null };
    result: import("./pluginWorkerTypes").WorkerAuditRecord[];
  };
  [CMD.PLUGIN_WORKER_RUNTIME_LIST]: {
    args: undefined;
    result: import("./pluginWorkerTypes").WorkerRuntimeRecord[];
  };
  [CMD.PLUGIN_WORKER_LIFECYCLE_REPLAY]: {
    args: { instanceId: string };
    result: import("../generated/commands").PluginWorkerLifecycleState[];
  };
  [CMD.PLUGIN_WORKER_STATUS]: {
    args: { requestId: string };
    result: import("./pluginWorkerTypes").WorkerAuditRecord | null;
  };
  [CMD.PLUGIN_WORKER_CANCEL]: {
    args: { requestId: string };
    result: boolean;
  };
  [CMD.PLUGIN_WORKER_ISSUE_FILE_TOKEN]: {
    args: {
      caller: import("./pluginWorkerTypes").WorkerCaller;
      rootPath: string;
      epoch: number;
      ttlSeconds: number | null;
      byteBudget: number | null;
    };
    result: string;
  };
  // Worker 执行策略与权限的授予 / 列表契约在 `pluginServicePolicyCommands.ts`。
}

/** 从契约取出 args 类型；无 args 命令返回 `undefined`。 */
export type ContractArgs<K extends keyof CommandContracts> = CommandContracts[K] extends {
  args: infer A;
}
  ? A
  : undefined;

/** 从契约取出 result 类型。 */
export type ContractResult<K extends keyof CommandContracts> = CommandContracts[K]["result"];
