/**
 * 前端本地存储键（localStorage / sessionStorage）的常量字典。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.5：业务源码禁止直接写 storage key 字面量；`localStorage.getItem` / `setItem` /
 *   `removeItem` 的首参必须来自本文件。
 * - §3.3 凭据与密钥：长期凭据（token / refresh token / SavedAuth）已由 P2-4
 *   迁入 OS keyring；legacy 凭据 key 仅允许迁移 / 清理函数引用，新增同类凭据
 *   字段一律拒绝。
 *
 * 命名规则：
 * - 所有本应用的键统一以 `se_` 前缀（"StablEdge"）区分。
 * - 键名稳定；含 schema 语义的升级必须带 `_vN` 后缀（如 `se_active_server_v2`），
 *   并提供从旧 key 迁移到新 key 的一次性转换。
 */
export const STORAGE_KEY = {
  // ---- 凭据类（P2-4 已迁出 localStorage → OS keyring） ----
  //
  // 以下三条 key 已由 P2-4 迁入 OS keyring（`auth_save_session` 命令族）。
  // 正常路径不再读写；仅在 `authPersistence.ts` 的一次性迁移函数
  // `migrateLegacyToKeyring` / `clearLegacyLocalStorage` 中作为 legacy 源使用。
  // 保留登记供 P8-5 结构门禁反向扫描。

  /**
   * 登录 access token（legacy）。
   *
   * @deprecated P2-4 已迁到 OS keyring（`auth_save_session`）。
   *             仅在 legacy 迁移/清理函数中引用。
   */
  SE_AUTH_TOKEN: "se_auth_token",

  /**
   * `SavedAuth` 整体 JSON（legacy）。
   *
   * @deprecated P2-4 已迁到 OS keyring（`auth_save_session`）。
   *             仅在 legacy 迁移/清理函数中引用。
   */
  SE_AUTH: "se_auth",

  /**
   * refresh_token（legacy）。
   *
   * @deprecated P2-4 已迁到 OS keyring（`auth_save_session`）。
   *             仅在 legacy 迁移/清理函数中引用。
   */
  SE_REFRESH_TOKEN: "se_refresh_token",

  /** 登录历史用户名列表（最多 10 条）；写入者：`authPersistence`。属 UX 偏好，不含凭据。 */
  SE_LOGIN_HISTORY: "se_login_history",

  /**
   * 登录会话失效哨兵（不含凭据）。
   *
   * 用途：登出 / 过期 / 设备冲突时先写入该标记，再清 keyring。若 OS keyring
   * 清理失败或应用立即退出，下次启动看到该标记也不会恢复旧 keyring session。
   */
  SE_AUTH_SESSION_INVALIDATED: "se_auth_session_invalidated",

  // ---- 服务选择 / 连接偏好 ----

  /** 当前选中的 server 元数据（baseUrl / name / ...）；写入者：`serverRegistry`。 */
  SE_ACTIVE_SERVER_V2: "se_active_server_v2",

  /**
   * 当前使用的 baseUrl 回退缓存；写入者：`apiClient`。
   * 与 `SE_ACTIVE_SERVER_V2` 关系：前者存"被选中的 server 全量元数据"，
   * 本键仅缓存 `baseUrl`，用于启动期 `apiClient.initialize` 之前也能命中上次地址。
   */
  SE_ACTIVE_URL: "se_active_url",

  // ---- 企业上下文偏好 ----

  /**
   * 上次选中的企业（`{ userUuid, companyUserUuid }`）；写入者：`enterpriseSession`。
   *
   * **不是凭据**：company_user_uuid 只是成员标识，单独持有它换不到任何 token
   * （换 enterprise token 必须拿有效的 user-first access token 调 `switch_company`）。
   * 存它是为了刷新会话后能自动切回同一家企业，避免多企业账号每次刷新都掉回默认企业。
   * 带 `userUuid` 是为了同机多账号时不互相串（换人登录即失配，回落默认选择）。
   */
  SE_SELECTED_COMPANY_V1: "se_selected_company_v1",

  /**
   * 旧企业 Skill 链路的 `protected_skill_refs` 选择清单（legacy，未按 `se_` 规范命名）。
   *
   * @deprecated marker 协议重做后不再有"选用于对话"概念；仅在
   *             `features/enterprise-skills/enterpriseSkillSync.ts` 的一次性清理中引用。
   */
  LEGACY_COMPANY_SKILL_PROTECTED_REFS: "stabledge.companySkills.protectedRefs.v1",

  // ---- 一次性引导 ----

  /**
   * 团队页首次进入的开场已看过（"1"）；写入者：`features/agent-team/teamIntroLayout`，
   * 经 `scopedLocalStorage` 按账号隔离。早期版本写在未加作用域的同名键上，已不再读取。
   */
  SE_TEAM_INTRO_SEEN_V1: "se_team_intro_seen_v1",
  /**
   * 远端控制 / 能力 / 自动化节点 / 待办任务四个一级页首次进入的开场已看过（"1"）；
   * 写入者：`features/page-intro/pageIntroSeen`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_REMOTE_INTRO_SEEN_V1: "se_remote_intro_seen_v1",
  SE_ABILITY_INTRO_SEEN_V1: "se_ability_intro_seen_v1",
  SE_AUTOMATION_INTRO_SEEN_V1: "se_automation_intro_seen_v1",
  SE_ISSUES_INTRO_SEEN_V1: "se_issues_intro_seen_v1",
  /**
   * macOS「把通知设为提醒样式」引导已被点掉（"1"），之后不再提示；设备级，不按账号隔离。
   * 写入者：`features/desktop-notification/macAlertGuide`。
   */
  SE_MAC_ALERT_GUIDE_DISMISSED_V1: "se_mac_alert_guide_dismissed_v1",
  /**
   * macOS 全量授权向导：用户点过「授权文件夹访问」（值 `"1"`）。之后打开向导时据此复查
   * 文件夹状态——已作答的不会再弹系统框；没点过时不主动探测，避免一打开向导就弹框。
   * 写入者：`features/mac-permissions`。
   */
  SE_MAC_PERMISSIONS_FILES_REQUESTED_V1: "se_mac_permissions_files_requested_v1",
  /** 同上，iCloud 云盘（值 `"1"`）。写入者：`features/mac-permissions`。 */
  SE_MAC_PERMISSIONS_ICLOUD_REQUESTED_V1: "se_mac_permissions_icloud_requested_v1",
  /**
   * 知识库页「旧整机共享知识库已停用」一次性说明已被关闭（"1"）；0.4.5 起知识库按账号存放。
   * 写入者：`components/KnowledgeBase/LegacySharedKbNotice`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_KB_LEGACY_NOTICE_DISMISSED_V1: "se_kb_legacy_notice_dismissed_v1",
  /**
   * 个人充值时勾选同意过的《充值说明》版本（UB 配置 `terms_version`，按字符串存）；版本没变就不用再勾。
   * 写入者：`features/billing/personal-recharge/agreedTermsVersion`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_RECHARGE_AGREED_VERSION_V1: "se_recharge_agreed_version_v1",
  /**
   * 消息中心充值账单的已读水位（到账时间 epoch 毫秒，十进制字符串）；点开一条推到它的到账时间，只会前进。
   * 写入者：`features/billing/personal-recharge/rechargeBillStore`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_RECHARGE_BILL_READ_V1: "se_recharge_bill_read_v1",

  // ---- 界面偏好 ----

  /** 产物抽屉已固定（"1"）：点外部 / Esc 不收起，启动时自动展开；写入者：`artifactOutputStore`。 */
  SE_ARTIFACT_DRAWER_PINNED_V1: "se_artifact_drawer_pinned_v1",
  /** 新产物提醒方式（JSON `{peek, badge}`，所有对话共用一套）；写入者：`artifactOutputPrefs`。 */
  SE_ARTIFACT_REMINDERS_V1: "se_artifact_reminders_v1",
  /**
   * 「自动更新」开关（"1" 开 / "0" 关，没写过按开）；设备级，不按账号隔离：登录前的检查也要认，
   * 各窗口共用同一个值。写入者：`features/updates/autoUpdatePreference`。
   */
  SE_AUTO_UPDATE_V1: "se_auto_update_v1",
  /**
   * 表格工具栏调色板「最近使用」的颜色（JSON 字符串数组，"RRGGBB"，最多 8 个）；设备级，只存颜色值。
   * 写入者：`features/office-xlsx/tools/XlsxColorButton`。
   */
  SE_XLSX_RECENT_COLORS_V1: "se_xlsx_recent_colors_v1",
  /**
   * 设备级登录页主题的首帧小变量（JSON：启动画面底色、登录页 token，≤ 16 KB）；只是缓存，真值在
   * `<config_dir>/login-theme`。不按账号隔离。写入者：`features/theme/login/loginThemeCache`。
   */
  SE_LOGIN_THEME_CACHE_V1: "se_login_theme_cache_v1",
  /** 登录页主题的启动崩溃计数（JSON `{armedAt, count}`）；设备级。写入者：`features/theme/login/loginThemeCache`。 */
  SE_LOGIN_THEME_CRASH_GUARD_V1: "se_login_theme_crash_guard_v1",

  // ---- 用户内容（按账号作用域存取） ----

  /**
   * 套用账号主题后的启动崩溃计数（JSON `{armedAt, count}`）；写入者：
   * `features/theme/runtime/themeExtras`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_UI_THEME_CRASH_GUARD_V1: "se_ui_theme_crash_guard_v1",

  /**
   * 各对话输入框未发送的草稿（JSON `{[threadKey]: {text, updatedAt}}`），防止意外退出丢失；
   * 写入者：`features/chat/draft/composerDraftStorage`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_COMPOSER_DRAFTS_V1: "se_composer_drafts_v1",

  /**
   * 输入框一次被拿掉一大段之前的原文（JSON `{[threadKey]: [{text, hints?, savedAt}]}`，每对话 5 版，
   * Q-286-11）；写入者：`features/chat/draft/draftHistoryStorage`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_COMPOSER_DRAFT_HISTORY_V1: "se_composer_draft_history_v1",

  /**
   * 云端文本知识库文档的个人高亮备注（JSON `{[objectUuid]: {block, updatedAt}}`，`block` 为
   * 标注模块的备注块文本）。只存本机、不写进云端正文，避免进入索引和他人视图；
   * 写入者：`features/knowledge-base/text-kb/kbAnnotationStorage`，经 `scopedLocalStorage` 按账号隔离。
   */
  SE_KB_DOC_ANNOTATIONS_V1: "se_kb_doc_annotations_v1",

  /**
   * Excel 编辑器各文件的缩放比例（JSON `{[文件路径]: {zoom, usedAt}}`，最多 200 条，按最近使用淘汰）。
   * 只存本机、不写进文件（批 4 定版 Q2）；写入者：`features/office-xlsx/polish/zoomMemory`，
   * 经 `scopedLocalStorage` 按账号隔离。
   */
  SE_XLSX_ZOOM_V1: "se_xlsx_zoom_v1",

  /** 主窗口重启前打开的对话标签与分栏快照；只存对话 id，不存消息正文。 */
  SE_CONVERSATION_OPEN_TABS_V1: "se_conversation_open_tabs_v1",

  /**
   * 截图标注里涂抹马赛克上次选的笔触档（`small` / `medium` / `large`）。本机偏好，不分账号；
   * 读写者：`features/screenshot-overlay/brushPreference`。
   */
  SE_SCREENSHOT_MOSAIC_BRUSH_V1: "se_screenshot_mosaic_brush_v1",

  /** 开发环境聊天滚动追踪开关；生产构建不读取。 */
  DEV_CHAT_TRACE: "sd.chatTrace",

  /**
   * 流式轮次审计开关（`STREAM_TURN_AUDIT`）：值为 `"1"` 时开启，默认关闭；dev 与打包版都读。
   * 只存开关，不存任何数据；读取者：`stores/streamHandlers/streamTurnAudit`。
   */
  DEV_STREAM_TURN_AUDIT: "sd.streamTurnAudit",

  /**
   * Excel Canvas 开关：`"1"` 所有 xlsx 走 Canvas 可编辑编辑器，`"0"` 只有大表走只读 Canvas；没有这个键按
   * `XLSX_CANVAS_DEFAULT_ON`。dev 与打包版都读。只存开关，不存数据；0.4.7 删旧编辑器时收掉（见 docs/0.4.7目标.md）。
   * 读写者：`features/office-xlsx/xlsxCanvasDevSwitch`。
   */
  XLSX_CANVAS: "sd.xlsxCanvas",
} as const;

/**
 * Zustand `persist` 中间件落 storage 的 `name` 真源。
 *
 * P7-1：把 `persist({ name: "..." })` 的字面量统一登记到本表，与
 * `STORAGE_KEY` 同语义边界——key 命名空间由本文件单点维护，未来 P7
 * 软规则扫描 `persist({ name: ... })` 时只接受本表常量。
 *
 * 命名规则：
 * - 前缀沿用 `STORAGE_KEY` 的 `se_` 习惯；为兼容历史持久化数据，本表
 *   仅登记现状字面量，**不**触发 schema 迁移。
 * - schema 升级一律带 `_vN` 后缀，并提供一次性迁移函数。
 */
export const PERSIST_KEY = {
  /** `useThemeStore` 的 zustand persist name；持久化主题 / 字号 / 字体。 */
  THEME_STORAGE: "theme-storage",
  /** `useModelStore` 的 zustand persist name；持久化当前选中的模型 key。 */
  MODELS_STORAGE: "stabedge-models",
  /** Task Builder 独立模型、思考与 shell 审批偏好。 */
  TASK_BUILDER_PREFERENCES_V1: "se_task_builder_preferences_v1",
  /** 无界面插件的常驻 / 按需模式与各对话的激活集合。 */
  PLUGIN_ACTIVATION_V1: "se_plugin_activation_v1",
  /** 旧版各对话的安全确认覆盖（已废弃）：启动时一次性导入宿主后删除，之后不再写（手机安全档契约 §9.4）。 */
  THREAD_SAFETY_V1: "se_thread_safety_v1",
  /** 可预览文件（Markdown / CSV / HTML）被切到「源码」的路径；编辑器与临时预览窗共用。 */
  FILE_PREVIEW_MODE_V1: "se_file_preview_mode_v1",
  /** 专注对话的设定：各对话锁定的画面与手写 system prompt。 */
  FOCUS_CONFIG_V1: "se_focus_config_v1",
  /** 当前账号导入的界面字体家族：是否启用和家族名。字体文件在该账号的 `<user_root>/fonts`。 */
  CUSTOM_FONT_V1: "se_custom_font_v1",
  /** 从对话标签栏收起（折叠）的对话 id，按收起先后；重启后仍在收纳里。 */
  CONVERSATION_TAB_FOLD_V1: "se_conversation_tab_fold_v1",
  /** 各对话尚未发送的排队消息与发送参数；重启恢复后暂停，等待用户手动发送。 */
  QUEUED_MESSAGES_V1: "se_queued_messages_v1",
  /** Markdown 标注发给 Agent 的设置：主动发送 / 引用到输入框、全量 / 挑选、是否只发待回复。 */
  MD_ANNOTATION_SEND_V1: "se_md_annotation_send_v1",
  /**
   * 旧版（0.4.7 前）侧栏分组定义与会话归属。0.4.7 起分组存 user.db（宿主 `folders_core`），
   * 这个键只读、不删：`folderImport` 导入一次后留作回退。不再有写入者。
   */
  SIDEBAR_FOLDERS_V1: "se_sidebar_folders_v1",
  /** 旧分组已导入 user.db 的标记（值为导入时间戳）；有它就不再导入。写入者：`folderImport`。 */
  SIDEBAR_FOLDERS_V1_MIGRATED: "se_sidebar_folders_v1_migrated",
  /** 左栏主从对话的展开状态：{[主对话 id]: {group?, master?}}。写入者：`sidebarMasterExpandStore`。 */
  SIDEBAR_MASTER_EXPAND_V1: "se.sidebarMasterExpand.v1",
  /** 左栏从原对话下释放出来的 fork：{released: {[fork id]: 原对话 id}}。写入者：`forkReleaseStore`。 */
  SIDEBAR_FORK_RELEASED_V1: "se.sidebarForkReleased.v1",
  /** 左栏联调组「小眼睛」睁开（显示成员项目）的组：{shown: 组 uuid[]}；不在列表里即闭眼。写入者：`compositeMembersShownStore`。 */
  SIDEBAR_COMPOSITE_MEMBERS_V1: "se.sidebarCompositeMembers.v1",
  /** 待办任务统一列表里收起的组：{collapsed: 组 key[]}。写入者：`collapsedGroupsStore`。 */
  ISSUE_LIST_COLLAPSED_V1: "se.issueListCollapsed.v1",
  /** 待办任务页的显示方式：{layout: "board" | "list" | null}，null 表示还没选过。写入者：`issuesLayoutStore`。 */
  ISSUES_LAYOUT_V1: "SE_ISSUES_LAYOUT_V1",
  /**
   * 定时工作流「看过」（消息中心工作流条目用）：{seenAt: {[任务 id]: 毫秒}, ackedRuns: {[任务 id]: runId[]}}。
   * 写入者：`workflowScheduleSeenStore`。
   */
  WORKFLOW_SCHEDULE_SEEN_V1: "se.workflowScheduleSeen.v1",
  /** 插件经 `agent.lite.send` 新建的对话：{threads: {[thread id]: {pluginId, createdAt}}}。写入者：`ownedThreadsStore`。 */
  PLUGIN_AGENT_LITE_THREADS_V1: "se.pluginAgentLiteThreads.v1",
  /** 记住的模型显示名（下架后按同名找替代用）：{names: {[model_key]: 显示名}}。写入者：`modelNameMemoryStore`。 */
  MODEL_NAME_MEMORY_V1: "se.modelNameMemory.v1",
  /** Me 左栏用量卡是否展开：{open}，默认收起。写入者：`meUsageCardOpenStore`。 */
  ME_USAGE_CARD_OPEN_V1: "se.meUsageCardOpen.v1",
  /** 对话模型下架提示（关闭或重新选模型前一直在）：{byThread: {[thread id | 草稿键]: {from, to}}}。写入者：`threadDelistedNotice`。 */
  THREAD_DELISTED_NOTICE_V1: "se.threadDelistedNotice.v1",
  /**
   * 当前主题的首帧变量（JSON `{themeId, revision, tokens, typeOffset}`，只存变量键值、不存图片，≤ 16 KB）。
   * 只当缓存，真值在 `<user_root>/themes`；经 `scopedLocalStorage` 按账号隔离，回官方主题时删。
   * 不是 zustand persist，登记在这里是照方案 4.1 的写法。写入者：`features/theme/runtime/themeFirstFrameCache`。
   */
  UI_THEME_CACHE_V1: "se_ui_theme_cache_v1",
} as const;

export const DYNAMIC_STORAGE_KEY = {
  COMPOSITE_FILE_SECTION_HEIGHT: {
    prefix: "stabledge.composite-file-sections.v2",
    parameter: "workspace_uuid",
    scopeBinding: "tenant-user",
  },
} as const;

export function compositeFileSectionHeightStorageKey(workspaceUuid: string): string {
  const normalized = workspaceUuid.trim();
  if (!normalized || normalized.includes(".")) {
    throw new Error("workspaceUuid must be a non-empty opaque identifier");
  }
  return `${DYNAMIC_STORAGE_KEY.COMPOSITE_FILE_SECTION_HEIGHT.prefix}.${normalized}`;
}
