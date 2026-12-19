/**
 * `SerializableError.code` 的前端常量字典。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：跨进程错误的 `code` 是稳定机读标识。
 * - §2.5：业务源码禁止直接写 `code` 字面量；比较和日志文案用本文件的常量键引用。
 *
 * 与宿主 `src-tauri/src/commands/**` 中各域 `mod codes` 的字符串值**必须一一对齐**。
 * 在 P1-5 类型真相源落地前，这是手工维护的两侧对照表；落地后由生成产物替换本文件。
 *
 * 保留前缀约定（见 `commands/error.rs`）：
 * - `INTERNAL_*` 开发期兜底
 * - `VALIDATION_*` 入参校验
 * - `UNAUTHORIZED` / `FORBIDDEN` 权限
 * - `UNAVAILABLE` 依赖不可用（通常 `retryable = true`）
 *
 * **P11 多租户保留前缀（本文件不引入常量，仅登记占位）**：
 * 详见 `docs/改造切片清单.md` §P11 与 `docs/跨仓协作/后端-ABAC-桌面端消费契约.md`。
 * 以下三前缀在 P1-1b 全部 13 步命名迁移中**不得**被任何域 `mod codes` 占用，
 * 亦**不得**作为 `ERROR_CODE.*` 常量在本文件出现——保留给 P11 启动时由后端
 * ABAC 契约下发的权限 / 限额 / 租户态错误码统一登记：
 * - `PERMISSION_*`（典型：`PERMISSION_DENIED`）：ABAC 权限判定拒绝。
 * - `QUOTA_*`（典型：`QUOTA_EXCEEDED`）：租户级 / 用户级资源限额耗尽。
 * - `TENANT_*`（典型：`TENANT_REVOKED`）：租户被吊销、需触发本机清理链路。
 *
 * 登记规则：本切片阶段"只登记不实现"——避免出现"存在可引用的 code 但无消
 * 费路径"的僵尸态。Rust 侧由 `src-tauri/src/commands/error.rs` 以注释形式同步
 * 保留（P11-1 落地时追加）；当前阶段 `rg -n "PERMISSION_|QUOTA_|TENANT_"
 * src/platform/errorCodes.ts` 的唯一合规命中就是本段 JSDoc。
 */
import { PLUGIN_ERROR } from "../generated/pluginProtocol";
import { ARCHIVE_ERROR } from "./archiveErrorCodes";
import { CICD_ERROR } from "./cicdErrorCodes";
import { CLOUD_DRIVE_ERROR } from "./cloudDriveErrorCodes";
import { DIAGNOSTICS_ERROR } from "./diagnosticsErrorCodes";
import { FORGE_ERROR } from "./forgeErrorCodes";
import { GIT_ERROR } from "./gitErrorCodes";
import { ISSUE_ERROR } from "./issueErrorCodes";
import { OFFICE_ERROR } from "./officeErrorCodes";
import { SCREENSHOT_ERROR } from "./screenshotErrorCodes";
import { STORAGE_ERROR } from "./storageErrorCodes";
import { VOICE_ERROR } from "./voiceErrorCodes";
import { WORKSPACE_RELOCATE_ERROR } from "./workspaceRelocateErrorCodes";

export const ERROR_CODE = {
  // ---- 通用兜底（与 `commands/error.rs` 的 From 实现对齐） ----
  INTERNAL_UNKNOWN: "INTERNAL_UNKNOWN",
  INTERNAL_LEGACY_STRING_ERROR: "INTERNAL_LEGACY_STRING_ERROR",
  INTERNAL_IO: "INTERNAL_IO",
  INTERNAL_SERDE_JSON: "INTERNAL_SERDE_JSON",
  VALIDATION_FAILED: "VALIDATION_FAILED",

  // ---- ui_pref 域（P1-1；P4-2 增加 schema migration 错误） ----
  UI_PREF_DB_OPEN_FAILED: "UI_PREF_DB_OPEN_FAILED",
  /**
   * @deprecated P4-2 起所有 SQL 结构错误统一归到 `UI_PREF_SCHEMA_MIGRATION_FAILED`；本字面量仅为 wire 兼容保留，宿主侧已不再发出。
   */
  UI_PREF_SCHEMA_INIT_FAILED: "UI_PREF_SCHEMA_INIT_FAILED",
  UI_PREF_SCHEMA_MIGRATION_FAILED: "UI_PREF_SCHEMA_MIGRATION_FAILED",
  UI_PREF_QUERY_FAILED: "UI_PREF_QUERY_FAILED",
  UI_PREF_WRITE_FAILED: "UI_PREF_WRITE_FAILED",
  /** 把自定义字体复制进账号数据目录，或从该目录读回时失败。 */
  UI_FONT_OP_FAILED: "UI_FONT_OP_FAILED",
  WEB_RESEARCH_PREFS_FAILED: "WEB_RESEARCH_PREFS_FAILED",

  // ---- autostart 域（开机启动），对齐 `src-tauri/src/autostart/codes.rs` ----
  AUTOSTART_READ_FAILED: "AUTOSTART_READ_FAILED",
  AUTOSTART_WRITE_FAILED: "AUTOSTART_WRITE_FAILED",
  /** 当前平台暂不支持（Windows / macOS 以外），前端在 `supported=false` 时已隐藏开关。 */
  AUTOSTART_UNSUPPORTED: "AUTOSTART_UNSUPPORTED",

  // ---- auth 域（P1-1b 第 1 步 + 评审修正） ----
  /** 登录会话 keyring 操作失败（`auth_save/load/clear_session`），底层通常是 OS keyring 不可用或权限问题。 */
  AUTH_SESSION_OP_FAILED: "AUTH_SESSION_OP_FAILED",
  /** 后端账号身份字段非法或无法写入 system.db。 */
  AUTH_IDENTITY_OP_FAILED: "AUTH_IDENTITY_OP_FAILED",
  /** Host 运行期账号作用域 teardown / rebind / sidecar 重启失败。 */
  AUTH_SCOPE_SWITCH_FAILED: "AUTH_SCOPE_SWITCH_FAILED",

  // ---- window 域（P1-1b 第 2 步） ----
  /**
   * 所有窗口操作（拖拽 / 最小化 / 最大化切换 / 关闭 / 改尺寸 / 置顶等）
   * 的统一失败 code。
   *
   * 当前所有 window 命令的底层失败都是 `tauri::Error`，前端调用点对这些
   * 失败均无差异化重试 / 文案诉求（大多 `.catch(() => {})`）；因此宿主
   * 侧采用单一 code，具体操作名写在 `message` 里便于日志定位。未来如有
   * 前端差异化决策需求再拆 sub-code。
   */
  WINDOW_OP_FAILED: "WINDOW_OP_FAILED",

  // ---- fs 域（P1-1b 第 5 步建立 + 第 7 步复用） ----
  /**
   * 所有 `fs_*` 命令（`write_text` / `read_text` /
   * `read_as_data_url` / `stat` / `read_image_thumbnail`）的统一失败 code。
   *
   * 覆盖：创建父目录、拷贝、UTF-8 读写、二进制读、base64 编码、元信息读取
   * 等 OS 文件系统层的失败。具体操作与步骤名写在 `message`（`"<op>.<step>:
   * <e>"`）里便于日志定位。
   *
   * `retryable` 默认 `false`：fs 失败通常由权限 / 磁盘空间 / 路径错误等决定，
   * 前端原地重试无法自动修复。未来若识别到明确的幂等可重试子类再拆 sub-code。
   */
  FS_OP_FAILED: "FS_OP_FAILED",
  /** 系统打开被拦截：目标是可执行文件 / 脚本 / 快捷方式（宿主 `security/exec_guard.rs`）。 */
  FS_OPEN_EXECUTABLE_BLOCKED: "FS_OPEN_EXECUTABLE_BLOCKED",
  /** 选定程序不可用（回退系统默认）/ 云盘下载失败 / 超 200 MiB / 已取消；见 error-codes.md §12。 */
  FS_OPEN_HANDLER_UNAVAILABLE: "FS_OPEN_HANDLER_UNAVAILABLE",
  CLOUD_OPEN_FAILED: "CLOUD_OPEN_FAILED",
  CLOUD_OPEN_TOO_LARGE: "CLOUD_OPEN_TOO_LARGE",
  CLOUD_OPEN_CANCELLED: "CLOUD_OPEN_CANCELLED",
  /** 云盘应用内预览：只支持 PDF / 视频 / 音频（宿主 `cloud_open::codes`，见 error-codes.md §12）。 */
  CLOUD_PREVIEW_UNSUPPORTED: "CLOUD_PREVIEW_UNSUPPORTED",
  ...CLOUD_DRIVE_ERROR,
  /**
   * `fs_read_text` / `fs_read_as_data_url` 整文件读取超过上限（16 MB / 200 MB）。
   * 宿主拒绝读入以免 IPC 带出 GB 级数据把 WebView2 撑到 OOM；前端显示占位，不重试。
   * `details.actualBytes` / `details.limitBytes` 带实际大小与上限，展示用
   * `shared/format/fsErrorMessage.ts`。只需要开头的调用点改用 `fs_read_text_head`。
   */
  FS_FILE_TOO_LARGE: "FS_FILE_TOO_LARGE",

  // ---- ssh / sftp 域（SSH 远程项目，宿主真相源 `src-tauri/src/remote/codes.rs`） ----
  /** 认证失败（密码 / 私钥 / passphrase 错误或服务器拒绝）。不可重试。 */
  SSH_AUTH_FAILED: "SSH_AUTH_FAILED",
  /** 主机指纹与已信任记录不符（可能中间人）。阻断；需用户在确认弹窗处理。 */
  SSH_HOST_KEY_MISMATCH: "SSH_HOST_KEY_MISMATCH",
  /** 首次连接、尚未信任该主机指纹。前端据此弹指纹确认对话框。 */
  SSH_HOST_KEY_UNKNOWN: "SSH_HOST_KEY_UNKNOWN",
  /** 连接 / 握手失败或超时。瞬时错误，`retryable: true`。 */
  SSH_CONNECT_FAILED: "SSH_CONNECT_FAILED",
  /** 已建立的连接在使用期间断开。`retryable: true`（宿主会触发重连）。 */
  SSH_DISCONNECTED: "SSH_DISCONNECTED",
  /** SSH 连接配置读写失败（user.db / keyring）。 */
  SSH_PROFILE_OP_FAILED: "SSH_PROFILE_OP_FAILED",
  /** 引用了不存在的 SSH 连接配置 id。 */
  SSH_PROFILE_NOT_FOUND: "SSH_PROFILE_NOT_FOUND",
  /** SFTP 文件操作失败（stat / list / read / write / rename / delete / copy）。 */
  SFTP_OP_FAILED: "SFTP_OP_FAILED",
  /** 目标路径不在激活远程工作区白名单内。 */
  SFTP_PATH_DENIED: "SFTP_PATH_DENIED",
  /** 该操作仅本地项目可用（如"在资源管理器中显示"）。 */
  SSH_LOCAL_ONLY_OPERATION: "SSH_LOCAL_ONLY_OPERATION",

  // ---- chat_attachment 域（P1-1b 第 7 步） ----
  /**
   * 所有 `chat_attachment_*` 命令（`copy_local` / `save_paste` / `list` /
   * `stats`）的统一 operational 失败 code。
   *
   * 覆盖：创建 `{thread_id}/in/` 目录、拷贝源文件、写入粘贴图片字节、序列化
   * /写入 `in/manifest.json` 等步骤。具体操作与步骤名写在 `message`
   * （`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * 入参校验类失败（源文件不存在 / base64 解码失败）**不**走本 code，而复用
   * 全局 `VALIDATION_FAILED`——与 screenshot 的 monitor index 越界取同策略。
   *
   * `retryable` 默认 `false`：附件持久化失败通常由磁盘空间 / 路径权限决定，
   * 前端原地重试无法自动修复。
   */
  CHAT_ATTACHMENT_OP_FAILED: "CHAT_ATTACHMENT_OP_FAILED",

  // ---- agent_output 域（P1-1b 第 7 步） ----
  /**
   * 所有 `agent_output_*` 命令（`record` / `list` / `open` / `save_as` /
   * `cleanup`）的统一 operational 失败 code。
   *
   * 覆盖：读写 `out/manifest.json`、`open::that` 系统调用、另存为拷贝等步骤。
   * 具体操作与步骤名写在 `message`（`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * 入参校验类失败（指定打开 / 另存的 output 文件不存在）**不**走本 code，
   * 而复用全局 `VALIDATION_FAILED`。
   *
   * `retryable` 默认 `false`：open / copy 失败通常由文件被占用 / 权限 / 路径
   * 错误决定，前端原地重试无法自动修复。
   */
  AGENT_OUTPUT_OP_FAILED: "AGENT_OUTPUT_OP_FAILED",

  // ---- skill_db 域（P1-1b 第 8 步） ----
  /**
   * 所有 `skill_db_*` 命令（`list` / `upsert` / `toggle` / `delete` /
   * `record_usage` / `set_custom_name` / `check_updates`）的统一
   * operational 失败 code。
   *
   * 覆盖：打开 `user.db`、`skill_registry` 表 SQL 执行失败、遗留
   * `skills.json` 一次性导入路径，以及 `skill_db_toggle` /
   * `skill_db_set_custom_name` 的"技能不存在"语义。具体操作名写在
   * `message`（`"<op>: <e>"`）里便于日志定位。
   *
   * **"技能不存在"**（当前仅 `skill_db_toggle` 触发）也走本 code，`message`
   * 形如 `"skill_db_toggle: Skill '<name>' not found"`——与 `agent_output_cleanup`
   * 把"已删"/"删除失败"合并到同一 code 同纪律。未来若 UI 要针对"技能被另
   * 一窗口删除"做无提示刷新 / "技能名被手动改文件系统"做显式引导时，再拆
   * `SKILL_DB_NOT_FOUND` sub-code，不破坏向前兼容。
   *
   * `retryable` 默认 `false`：DB 打开 / SQL 执行失败都属于宿主侧 IO 或
   * 磁盘状态，前端原地自动重试无法修复。
   */
  SKILL_DB_OP_FAILED: "SKILL_DB_OP_FAILED",

  // ---- skill_sync 域（P1-1b 第 9 步） ----
  /**
   * `skill_sync_*` 命令（`skill_sync_now` / `skill_sync_from_sidecar`）
   * 的统一 operational 失败 code。
   *
   * 覆盖：JSON 解析坏、本地 `skills/user` 目录创建失败、跨模块 helper
   * `pull_sidecar_skills_to_db` 的上抛错误等。具体步骤名写在 `message`
   * （`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * **离线不走本 code**：`skill_sync_now` 在 `backend_credentials` 缺失
   * / 网络层失败 / HTTP 非 2xx 时**返回 `Ok({ offline: true })`**——这是
   * 产品层的正常路径（前端显示离线横幅），不是 operational error；前端
   * 无需也**不应**对 `SKILL_SYNC_OP_FAILED` 做"离线"文案。
   *
   * **sidecar 未就绪**：`skill_sync_from_sidecar` 在 sidecar 代际
   * 尚未登记时返回 `retryable = true` 的同 code——短命的生命周期抖动，
   * 前端可做短重试。其它 sync op 失败 `retryable` 默认 `false`。
   */
  SKILL_SYNC_OP_FAILED: "SKILL_SYNC_OP_FAILED",

  // ---- skill_marketplace 域（P1-1b 第 9 步） ----
  /**
   * `skill_marketplace_*` 命令（`browse` / `install` / `uninstall`）
   * 的统一 operational 失败 code。
   *
   * 覆盖：`backend_credentials` 缺失（未登录）、HTTP 请求失败、后端非 2xx
   * 响应、install 下载包解压失败、uninstall 本地 `skill_registry` 表清理失败。
   * 具体步骤名写在 `message`（`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * **幂等不走本 code**：`skill_marketplace_uninstall` 在远端返回 404 时
   * 吸收为"已卸载"，继续本地清理**不**抛错——避免用户在"远端已删 / 本地
   * 有幽灵条目"死角无法自愈。
   *
   * `retryable` 默认 `false`：marketplace 交易类动作的失败通常与权限 /
   * 配额 / 后端状态相关，前端原地自动重试无法修复；未来若识别到明确的幂等
   * 可重试子类（如纯网络超时）再拆 sub-code。
   */
  SKILL_MARKETPLACE_OP_FAILED: "SKILL_MARKETPLACE_OP_FAILED",

  // ---- skill_thirdparty 域（第三方开源仓库一键安装 / 卸载） ----
  /**
   * `skill_thirdparty_install` / `skill_thirdparty_uninstall` 统一 operational
   * 失败 code：仓库坐标解析失败 / GitHub 拉取失败（网络 / HTTP 非 2xx）/ zip
   * 解压 / 子目录未命中 / SKILL.md 缺失 / 落盘 / 注册表回写失败。与
   * Rust 侧 `commands::skills::types::codes::THIRDPARTY_OP_FAILED` 一一对齐。
   */
  SKILL_THIRDPARTY_OP_FAILED: "SKILL_THIRDPARTY_OP_FAILED",
  /**
   * `skill_install_uninstall`：该 Skill 已发布到部门 / 企业，宿主拒绝在没有
   * `enterprise_action = keep | delete` 的情况下卸载——本机原件消失不能隐式变成
   * UB 侧删除全员正在用的企业 Skill。前端据此弹二选一后重发。与 Rust
   * `commands::skills::types::codes::UNINSTALL_REQUIRES_ENTERPRISE_ACTION` 对齐。
   */
  SKILL_UNINSTALL_REQUIRES_ENTERPRISE_ACTION: "SKILL_UNINSTALL_REQUIRES_ENTERPRISE_ACTION",
  /** `skill_install_uninstall` 读取登记表 / 执行企业侧处置时的 operational 失败。 */
  SKILL_UNINSTALL_ENTERPRISE_FAILED: "SKILL_UNINSTALL_ENTERPRISE_FAILED",
  /** Skill 合集（`skill_install_commit_many` / `skill_bundle_*`，docs/error-codes.md §30）。 */
  SKILL_INSTALL_BATCH_INVALID: "SKILL_INSTALL_BATCH_INVALID",
  SKILL_INSTALL_BATCH_ROLLED_BACK: "SKILL_INSTALL_BATCH_ROLLED_BACK",
  SKILL_BUNDLE_NOT_FOUND: "SKILL_BUNDLE_NOT_FOUND",
  SKILL_BUNDLE_ENTERPRISE_PUBLISHED: "SKILL_BUNDLE_ENTERPRISE_PUBLISHED",
  /**
   * 不是命令错误，是 `skill_registry.sync_error` 的原因码（`<code>: <message>` 的前缀）：
   * 插件携带的 Skill 因所属插件未启用被 sidecar 跳过（SKILL.md 本身没问题）。与 sidecar
   * `app/skills/loader.py` 的 `SKILL_DIAG_PLUGIN_DISABLED` 一致，见 docs/error-codes.md §30.2。
   */
  SKILL_PLUGIN_DISABLED: "SKILL_PLUGIN_DISABLED",
  /** 手动合集（Q403，`skill_bundle_create` / `_add_members` / `_rename` / `_remove_members` / `_dissolve`）。 */
  SKILL_BUNDLE_REQUEST_INVALID: "SKILL_BUNDLE_REQUEST_INVALID",
  SKILL_BUNDLE_NOT_MANUAL: "SKILL_BUNDLE_NOT_MANUAL",
  SKILL_BUNDLE_MEMBER_INELIGIBLE: "SKILL_BUNDLE_MEMBER_INELIGIBLE",

  // ---- storage 域（P1-1b 第 10 步） ----
  /**
   * 所有 `storage_*` 命令（`user_config_get` / `user_config_save` /
   * `directory_size` / `overview` / `migrate`）的统一 operational 失败 code。
   *
   * 覆盖：`UserConfig` 序列化 / 落盘、`ensure_directories`、`walk_dir_size`
   * IO、知识库 `copy_dir_recursive` 与迁移后 `config.save`。具体步骤名写
   * 在 `message`（`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * **"旧目录收尾失败"不走本 code**：`storage_migrate` 的旧目录改名 / 删除失败是
   * **部分成功**（数据 + 配置已落新目录，只是旧目录留在原处），命令仍返回 `Ok`，
   * `MigrateResult.old_dir_left` 给出留下的目录 + 宿主 `warn`，前端按字段提示。
   * 迁移的可预期失败走下面的 `STORAGE_MIGRATE_*` 细分码；本 code 只兜底 I/O 失败。
   *
   * `retryable` 默认 `false`：config 落盘 / 大目录 copy 的失败通常由磁盘
   * 空间 / 权限决定，前端原地自动重试无法修复。
   */
  STORAGE_OP_FAILED: "STORAGE_OP_FAILED",
  ...STORAGE_ERROR, // 存储迁移细分码与版本说明（支9b），见 `storageErrorCodes.ts`，§91.2。

  // ---- storage_reset 域（S6 registry-driven Reset） ----
  /**
   * `storage_reset_current_user_data` 命令的 operational 失败 code。
   *
   * 覆盖：keyring 清理失败、`remove_dir_all(<user_root>)` 失败、
   * `spawn_blocking` join 失败等。具体步骤名写在 `message` 里；若磁盘
   * 清理失败但 keyring 已清，message 会带 `keyring_already_cleared=true`
   * 方便前端在 Err 路径上切换到未登录态。
   *
   * `retryable` 默认 `false`：磁盘 / keyring 失败原地重试无法修复，
   * 由用户根据 `message` 判断后再次显式触发命令。
   */
  STORAGE_RESET_OP_FAILED: "STORAGE_RESET_OP_FAILED",
  /**
   * confirm phrase 不匹配时的 wire 级拒绝码。**未触磁盘 / keyring**——
   * 这是 dead-man-switch：保证任何把命令直接接到普通按钮 onClick 的实
   * 现都会被立刻挡住，逼调用方显式构造意图。前端一律不展示给终端用户，
   * 视为开发期错误。
   */
  STORAGE_RESET_CONFIRM_REJECTED: "STORAGE_RESET_CONFIRM_REJECTED",
  /** 预览后数据域或 CredentialRegistry 已变化，必须重新预览。 */
  STORAGE_RESET_PLAN_STALE: "STORAGE_RESET_PLAN_STALE",
  /** 账号运行时已停机，凭据与磁盘未动；只能重启恢复。 */
  STORAGE_RESET_INTERRUPTED: "STORAGE_RESET_INTERRUPTED",
  /** 凭据可能已清理但 user_root 未删净；前端必须清登录标志并重启。 */
  STORAGE_RESET_PARTIAL: "STORAGE_RESET_PARTIAL",
  /** 读取或确认更新完整性基线失败（`launch-integrity-v1.json` 不可读 / 写入失败）。 */
  STORAGE_INTEGRITY_STATUS_FAILED: "STORAGE_INTEGRITY_STATUS_FAILED",

  // ---- data_recovery 域（0.4.0 P0-2 数据找回，`commands::data_recovery::codes`） ----
  // 各码的触发条件与 tier 统一登记在 docs/error-codes.md §6 Data recovery 表。
  DATA_RECOVERY_SCAN_FAILED: "DATA_RECOVERY_SCAN_FAILED",
  DATA_RECOVERY_SOURCE_REJECTED: "DATA_RECOVERY_SOURCE_REJECTED",
  DATA_RECOVERY_SOURCE_NOT_OWNED: "DATA_RECOVERY_SOURCE_NOT_OWNED",
  DATA_RECOVERY_SOURCE_DB_UNREADABLE: "DATA_RECOVERY_SOURCE_DB_UNREADABLE",
  DATA_RECOVERY_TARGET_DB_FAILED: "DATA_RECOVERY_TARGET_DB_FAILED",
  DATA_RECOVERY_SESSION_FAILED: "DATA_RECOVERY_SESSION_FAILED",
  DATA_RECOVERY_PLAN_STALE: "DATA_RECOVERY_PLAN_STALE",
  // ---- 启动期资源 / 路径迁移（P4-A / P4-5；setup 阶段，不上 IPC envelope） ----
  /**
   * **setup-only / 不会出现在 IPC envelope 的命令响应里**。
   *
   * `src-tauri/src/resource_check.rs` 在 `tauri::Builder::setup` 中检测
   * 不到 `agent-sidecar*` 二进制（且 dev fallback `python/app/main.py`
   * 也缺失）时使用此字面量；当前路径下错误 message 只通过 `setup` 失败
   * 拼进进程退出栈与 stderr，**不**走 `invoke_handler` 返回。
   *
   * 在前端集中登记是为了：
   * 1. 给 P5 结构化日志 / 启动失败页提供稳定字面量，把 setup 失败也能机读上报；
   * 2. 让"`rg "RESOURCE_" src/`" 的扫描结果与 Rust `resource_check::codes`
   *    严格 1:1 对齐，避免 wire 漂移。
   *
   * 详见 `docs/工程化落地标准.md §5.4`。
   */
  RESOURCE_SIDECAR_BINARY_MISSING: "RESOURCE_SIDECAR_BINARY_MISSING",
  /**
   * setup-only · warning 级：bundled CPython 缺失，agent shell runtime 的
   * `python` / `pip` 回退系统 PATH；P9 打包正式化时升格为致命。
   */
  RESOURCE_BUNDLED_PYTHON_MISSING: "RESOURCE_BUNDLED_PYTHON_MISSING",
  /**
   * setup-only · warning 级：bundled Node.js 缺失，agent shell runtime 的
   * `node` / `npm` / `npx` 回退系统 PATH；P9 打包正式化时升格为致命。
   */
  RESOURCE_BUNDLED_NODE_MISSING: "RESOURCE_BUNDLED_NODE_MISSING",
  /** setup-only · warning 级：便携 git 未打包，运行时回退系统 PATH 的 git。 */
  RESOURCE_PORTABLE_GIT_MISSING: "RESOURCE_PORTABLE_GIT_MISSING",
  /**
   * **setup-only / 不会出现在 IPC envelope 的命令响应里**。
   *
   * v0 扁平 `<config_dir>/<user_hash>/` → P4-A 多租户形状
   * `<config_dir>/tenants/<tenant_id>/users/<user_hash>/` 一次性迁移失败：
   * rename 错误、双写冲突、sentinel 已存在但旧路径又出现内容等。任一情况
   * 都让 `AppState::initialize` 返回 Err，应用启动直接中止——**不**做 copy
   * fallback，避免半迁移态。详见 `docs/工程化落地标准.md §5.1`。
   */
  SCOPE_PATH_MIGRATION_FAILED: "SCOPE_PATH_MIGRATION_FAILED",
  SCOPE_STALE: "SCOPE_STALE",
  SCOPE_WRITE_FROZEN: "SCOPE_WRITE_FROZEN",
  MAINTENANCE_ACTIVE: "MAINTENANCE_ACTIVE",
  ...DIAGNOSTICS_ERROR, // diagnostics 域（启动失败探测 / 打包日志 / 失败页自救），见 `diagnosticsErrorCodes.ts`。

  // ---- thread 域（P1-1b 第 10 步） ----
  /**
   * 所有 `thread_*` 命令（`list` / `create` / `update` / `delete` /
   * `messages_load` / `messages_save` / `messages_backup`）的统一
   * operational 失败 code。
   *
   * 覆盖：`conversations/` 目录创建、`index.json` / `meta.json` /
   * `segments.json` / `segments.json.bak` 读写、JSON 序列化 / 解析等步骤。
   * 具体操作与步骤名写在 `message`（`"<op>.<step>: <e>"`）里便于日志定位。
   *
   * **物理删除失败不走本 code**：`thread_delete` 在 `write_index` 成功后
   * 如果 `remove_dir_all` 失败，**不**上抛 Err——前端是乐观删除（UI 已
   * 移除），上抛会让用户陷入"索引已没这条、重试永远失败"的幽灵循环；
   * 宿主仅 `warn` 日志，残留目录由后续 GC 切片扫。
   *
   * **`write_index` 更新失败（`thread_messages_save`）不走本 code**：
   * 消息已落 `segments.json`（truth source），index 里的 `msg_count` /
   * `updated_at` 陈旧不构成强不一致——`rebuild_index` 下次扫能自愈，因
   * 此仅 `warn` 日志不上抛。只有"消息本身写入失败"才走本 code。
   *
   * `retryable` 默认 `false`：thread 容器 IO 失败通常由磁盘空间 / 权限
   * 决定，前端原地自动重试无法修复。
   */
  THREAD_OP_FAILED: "THREAD_OP_FAILED",
  CHAT_OUTBOX_TOO_LARGE: "CHAT_OUTBOX_TOO_LARGE", // 「未发出」条目超 256 KiB 不落库（Q-286-3）

  // ---- task_storage 域（P3-任务中心 P1） ----
  /**
   * 所有 `task_*` / `task_run_*` 命令的统一 operational 失败 code。
   *
   * 覆盖：`tasks/index.json` / `definition.json` / `runs_index.json` /
   * `{run_id}.json` 的序列化、解析、落盘与裁剪，以及"任务不存在"这类
   * 存在性校验。具体步骤名写在 `message`（`"<op>.<step>: <e>"`）里便于
   * 日志定位。物理目录删除失败 / 旧运行记录裁剪失败不走本 code（仅记
   * 宿主 warn，索引是真相源）。
   */
  TASK_STORAGE_OP_FAILED: "TASK_STORAGE_OP_FAILED",
  /**
   * `task_save` 图校验失败：结构性问题（缺 start/end、含环、悬空边、
   * 节点 id 重复）或定时任务违反无人值守约束（含 human_review、agent
   * 节点缺权限档 / 工具白名单、script 节点缺 scopeDir）。
   * 校验规则真源：`docs/task/自动化任务中心设计.md` §4.6（Rust 侧
   * `task_storage::validate` 单一实现点）。
   */
  TASK_GRAPH_INVALID: "TASK_GRAPH_INVALID",
  /**
   * `task_node_exec_script` 执行失败：任务 / 节点不存在、脚本源缺失、
   * scopeDir 非法、spawn / wait 失败或执行超时。具体步骤名在 `message`
   * （`"task_node_exec_script.<step>: <e>"`）。执行核心与 agent shell
   * 共用 `security::exec::run_oneshot`（设计 §8，SEC1 单一网关）。
   */
  TASK_EXEC_FAILED: "TASK_EXEC_FAILED",

  // ---- agent 域（P1-1b 第 13 步） ----
  /**
   * 所有 `agent_*` 命令（`send_message` / `abort_stream` /
   * `submit_tool_approval` / `submit_question_answer` / `threads_list` /
   * `thread_delete` / `model_assignments_get` / `model_assignments_update`）
   * 的统一 operational 失败 code。
   *
   * 覆盖：sidecar HTTP 请求失败、响应非 2xx、JSON 解析失败、凭据推送重试
   * 耗尽、流式 SSE 转发过程中的解析错误等。具体操作与步骤名写在 `message`
   * （`"<op>: <e>"` 或 `"<op>.<step>: <e>"`）里便于日志定位。
   *
   * **retryable 按分支判定**：`"Sidecar 尚未就绪"` 为 `true`（冷启动抖动，
   * 可短重试）；其他为 `false`——`agent_send_message` 是非幂等写入（LLM 计费）。
   */
  AGENT_OP_FAILED: "AGENT_OP_FAILED",
  /**
   * `agent_send_message` 注册流槽时该 thread 已有活动流（`RegisterStreamResult::ThreadBusy`，
   * 按 thread 互斥）。宿主先判活：终结帧后超过宽限、或长时间无帧的僵尸槽回收后重新注册一次
   * （Q-286-3），只有旧流确实还活着才返回本码。`retryable = false`。程序化发送方（来信 /
   * 子代理结论 / 预发送队列）带 `onRejected` 时软拒绝并各自退避重投；输入框直接发送撤回
   * 用户段、原文进「未发出」条。发送前以 `agent_active_streams` 判忙只能缩小窗口（§3.1）。
   */
  AGENT_THREAD_STREAM_ACTIVE: "AGENT_THREAD_STREAM_ACTIVE",

  // ---- sidecar 域（P1-1b 第 13 步） ----
  /**
   * 所有 `sidecar_*` 命令的统一 operational 失败 code。与 `agent_*` 域命名
   * 空间独立——`sidecar_*` 表达 sidecar 生命周期邻近面（代际查询、宿主代发
   * 请求），与 agent 会话交互失败根因解耦。
   *
   * 未就绪（`"Sidecar 尚未就绪"`）或代发途中换代（`PIPE_PEER_GONE`）时 `retryable = true`，
   * 前端可短重试；打到宿主专用路由回不可重试的本 code（`sidecar_proxy.host_only_path`）。
   *
   * **与 `sidecar_lifecycle_state` 的关系**：那条命令不抛本 code，
   * 它永远 `Ok`（读内存快照）；本 code 专服务于"sidecar 端点交互"类失败。
   */
  SIDECAR_OP_FAILED: "SIDECAR_OP_FAILED",

  // ---- git 域（git_status 徽标 + git_ops 写链 / 分支同步 / 多分支并行），见 `gitErrorCodes.ts` ----
  ...GIT_ERROR,
  // ---- forge 域（代码托管平台账号 / 创建仓库 / MR / CI），见 `forgeErrorCodes.ts` ----
  ...FORGE_ERROR,
  // ---- cicd 域（CI/CD）、office 域（Office 保存与版本），见 `cicdErrorCodes.ts` / `officeErrorCodes.ts` ----
  ...CICD_ERROR,
  // ---- issues 域（本机任务），见 `issueErrorCodes.ts` ----
  ...ISSUE_ERROR,
  ...OFFICE_ERROR,
  // edit 域（附件就地编辑授权 + 改动摘要）；对齐 `commands/edit_session.rs`。
  EDIT_GRANT_FAILED: "EDIT_GRANT_FAILED",
  EDIT_CHANGES_FAILED: "EDIT_CHANGES_FAILED",

  // browser_tab 域（内嵌浏览器标签）：`browser_tab_*` 命令统一失败 code，对齐 `browser_tab.rs::codes::OP_FAILED`；
  // URL scheme 白名单 + `Window::add_child` 与 WebView show/hide/navigate/close 等 `tauri::Error`，操作名写在 message 里；
  // retryable 默认 false，“WebView 不存在”宿主侧吸收为幂等成功不上抛。
  BROWSER_TAB_OP_FAILED: "BROWSER_TAB_OP_FAILED",

  // 第三方知识库插件域（真相源：plugin/protocol/v1/registry.json）。
  ...PLUGIN_ERROR,
  PLUGIN_REGISTRY_FAILED: "PLUGIN_REGISTRY_FAILED",
  PLUGIN_STORAGE_FAILED: "PLUGIN_STORAGE_FAILED",
  PLUGIN_SOURCE_INVALID: "PLUGIN_SOURCE_INVALID",
  PLUGIN_LOG_READ_FAILED: "PLUGIN_LOG_READ_FAILED",
  PLUGIN_TOPBAR_CONFLICT: "PLUGIN_TOPBAR_CONFLICT",
  PLUGIN_PACKAGE_FILES_MISSING: "PLUGIN_PACKAGE_FILES_MISSING",
  /** 包内含 trusted Worker，但安装请求没有带上用户的明确确认。 */
  PLUGIN_TRUSTED_WORKER_NOT_APPROVED: "PLUGIN_TRUSTED_WORKER_NOT_APPROVED",

  // team 域（Agent Team 角色库与团队定义）；对齐 `src-tauri/src/team/codes.rs`。
  TEAM_STORE_FAILED: "TEAM_STORE_FAILED",
  TEAM_INVALID_INPUT: "TEAM_INVALID_INPUT",
  TEAM_NAME_REQUIRED: "TEAM_NAME_REQUIRED",
  TEAM_TEXT_TOO_LONG: "TEAM_TEXT_TOO_LONG",
  TEAM_TOOL_NOT_ALLOWED: "TEAM_TOOL_NOT_ALLOWED",
  TEAM_ROLE_NOT_FOUND: "TEAM_ROLE_NOT_FOUND",
  TEAM_NOT_FOUND: "TEAM_NOT_FOUND",
  TEAM_TOO_LARGE: "TEAM_TOO_LARGE",
  TEAM_TOO_SMALL: "TEAM_TOO_SMALL",
  TEAM_LEAD_IN_MEMBERS: "TEAM_LEAD_IN_MEMBERS",
  TEAM_DUPLICATE_MEMBER: "TEAM_DUPLICATE_MEMBER",
  TEAM_BUDGET_OUT_OF_RANGE: "TEAM_BUDGET_OUT_OF_RANGE",
  TEAM_HAS_CONVERSATIONS: "TEAM_HAS_CONVERSATIONS",
  TEAM_CONVERSATION_NOT_FOUND: "TEAM_CONVERSATION_NOT_FOUND",
  TEAM_CONVERSATION_CONFLICT: "TEAM_CONVERSATION_CONFLICT",
  TEAM_MEMBER_NOT_FOUND: "TEAM_MEMBER_NOT_FOUND",
  TEAM_CONVERSATION_BUSY: "TEAM_CONVERSATION_BUSY",
  TEAM_WORKSPACE_NOT_FOUND: "TEAM_WORKSPACE_NOT_FOUND",
  // mobile_relay 域（手机随行中转）；对齐 `src-tauri/src/mobile/relay/codes.rs`。
  MOBILE_RELAY_URL_INVALID: "MOBILE_RELAY_URL_INVALID",
  MOBILE_RELAY_URL_FIXED: "MOBILE_RELAY_URL_FIXED",
  MOBILE_RELAY_URL_SAVE_FAILED: "MOBILE_RELAY_URL_SAVE_FAILED",
  MOBILE_RELAY_ENABLED_SAVE_FAILED: "MOBILE_RELAY_ENABLED_SAVE_FAILED",
  MOBILE_RELAY_REGISTER_FAILED: "MOBILE_RELAY_REGISTER_FAILED",
  MOBILE_RELAY_UNREACHABLE: "MOBILE_RELAY_UNREACHABLE",
  MOBILE_RELAY_REVOKED: "MOBILE_RELAY_REVOKED",
  MOBILE_RELAY_REPLACED: "MOBILE_RELAY_REPLACED",
  MOBILE_RELAY_BANNED: "MOBILE_RELAY_BANNED",
  MOBILE_RELAY_BAD_SIGNATURE: "MOBILE_RELAY_BAD_SIGNATURE",
  MOBILE_RELAY_REVOKE_FAILED: "MOBILE_RELAY_REVOKE_FAILED",
  MOBILE_RELAY_VAULT_UNAVAILABLE: "MOBILE_RELAY_VAULT_UNAVAILABLE",
  MOBILE_RELAY_PUSH_GONE: "MOBILE_RELAY_PUSH_GONE",
  MOBILE_RELAY_PUSH_FAILED: "MOBILE_RELAY_PUSH_FAILED",
  // media 域（媒体查看器另存 / 写 PNG）；对齐 `src-tauri/src/commands/media/codes.rs`。
  MEDIA_SAVE_SOURCE_DENIED: "MEDIA_SAVE_SOURCE_DENIED",
  MEDIA_SAVE_DEST_DENIED: "MEDIA_SAVE_DEST_DENIED",
  MEDIA_SAVE_SAME_PATH: "MEDIA_SAVE_SAME_PATH",
  MEDIA_WRITE_TOO_LARGE: "MEDIA_WRITE_TOO_LARGE",
  MEDIA_WRITE_INVALID_IMAGE: "MEDIA_WRITE_INVALID_IMAGE",
  MEDIA_WRITE_NO_TARGET: "MEDIA_WRITE_NO_TARGET",
  MEDIA_OP_FAILED: "MEDIA_OP_FAILED",

  // power_pack 域（0.4.5 功力包）；对齐 `src-tauri/src/commands/power_pack/codes.rs`，§50。
  POWER_PACK_NOT_FOUND: "POWER_PACK_NOT_FOUND",
  POWER_PACK_INVALID: "POWER_PACK_INVALID",
  POWER_PACK_NAME_TAKEN: "POWER_PACK_NAME_TAKEN",
  POWER_PACK_IMPORT_INVALID: "POWER_PACK_IMPORT_INVALID",
  POWER_PACK_STORE_FAILED: "POWER_PACK_STORE_FAILED",
  // qr_code 域（付款码画图）；对齐 `src-tauri/src/commands/qr_code/codes.rs`。
  QR_CONTENT_INVALID: "QR_CONTENT_INVALID",
  QR_RENDER_FAILED: "QR_RENDER_FAILED",
  ...VOICE_ERROR, // 语音输入域（听写 / 唤醒词与命令词 / 录入 / 全量录音），见 `voiceErrorCodes.ts`。
  ...SCREENSHOT_ERROR, // 输入框截图域（0.4.6），见 `screenshotErrorCodes.ts`，§96。
  ...ARCHIVE_ERROR, // 项目与对话归档域（0.4.7），见 `archiveErrorCodes.ts`，§62。
  ...WORKSPACE_RELOCATE_ERROR, // 项目重定位域（0.4.7），见 `workspaceRelocateErrorCodes.ts`，§64。
} as const;

export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];
