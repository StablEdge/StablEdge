use std::fs;
use std::path::PathBuf;

use specta_typescript::{BigIntExportBehavior, Typescript};
use tauri_specta::Builder;

mod ext_sources;
mod postprocess;

/// 已注册到生成链的 command 总数。后处理用此验证所有 command 都被成功提取。
/// 命令清单不在这里写：取自 `command_registry` 的同一条领域宏链（[`crate::command_registry::specta_commands`]），
/// 与运行时 `generate_handler!` 只有一份名单；本常量是独立的手工核数，新增或删除命令时照改。
///
/// 分布（Phase 4 结束态 + P2-4）：
/// - auth         : 9 条（Phase 1: 4 + P2-4 session: 3 + 账号隔离: 2）
/// - ui_pref      : 3 条（Phase 2a）
/// - window       : 8 条（Phase 2a）
/// - storage      : 5 条（Phase 2a）
/// - thread       : 7 条（Phase 2b）
/// - api_key      : 3 条（Phase 4）
/// - screenshot   : 1 条（Phase 4）
/// - media        : 1 条（Phase 4）
/// - fs           : 15 条（Phase 4；4 from media_download + 10 from file_manager + 1 fs_read_head）
/// - office       : 11 条（office_pptx 3 + office_docx 3 + external 2 + office_version 3）
/// - chat_attachment : 4 条（Phase 4）
/// - agent_output : 7 条（Phase 4 + 最终产物全局分页）
/// - skill_db     : 7 条（Phase 4；+1 skill_db_set_custom_name 结构化元数据）
/// - skill_sync   : 2 条（Phase 4）
/// - skill_marketplace : 3 条（Phase 4 uninstall + browse / install）
/// - skill_thirdparty : 6 条（skills.sh 通道状态 / 安装 / 卸载 / 搜索 + 单 skill 安装 / 卸载）
/// - sidecar      : 6 条（Phase 4；lifecycle_state + restart_if_unknown + port_get + credentials_set + json_request + kb_upload；`credentials_set` 已在"旧凭据推送"一行扣除）
/// - agent        : 11 条（abort_stream / cancel_subagent / active_streams / thread_delete /
///   submit_task_graph_operation_result + send_message / submit_tool_approval /
///   submit_question_answer / model_assignments_get / update / threads_list；
///   sidecar passthrough 返回体导出为 `JsonValue`）
/// - diagnostics  : 5 条（P5；startup_failure_get + storage_upgrade_get + last_exit_get + log_bundle_export；渲染卡死根治 + renderer_heartbeat）
/// - git          : 2 条（文件树 diff 徽标 git_status + 行号槽基线 git_file_baseline）
/// - git_ops      : 3 条（建库 git_ensure_repo + 提交 git_commit_paths + 按 hunk 确认 git_commit_file_content）
/// - git_write    : 5 条（状态栏分支与同步：git_branches + git_switch_branch + git_stash_restore + git_fetch + git_pull）
/// - git_parallel : 6 条（多分支并行：git_workspace_activity + git_worktree_open_branch / list / close / bind_thread / unbind_thread）
/// - git_publish  : 10 条（提交与推送：git_commit / cancel / push / push_all / identity_get / identity_set / push_url_add / push_url_remove / remote_add / commit_message_suggest）
/// - git_merge    : 5 条（合并与冲突：git_merge / merge_abort / mark_resolved / stash_drop / assist_context）
/// - edit         : 2 条（附件就地编辑授权 edit_grant_path + .cache 还原 edit_restore）
/// - browser_tab  : 12 条（编辑工作区内嵌浏览器标签：create + set_bounds + set_zoom + set_visible + navigate + go_back + go_forward + set_theme + close + reconcile + open_external + fetch_favicon）
/// - changelog    : 1 条（公告铃铛：app_changelog 读取 version_content/*.md）
/// - tap_data     : 6 条（主页 tap.db + browser_history.db + browser_stats.db）
/// - browser_history_menu : 1 条（内嵌浏览器原生历史弹出菜单）
/// - terminal     : 7 条（工作区常驻 terminal session：list + create + read + read_chunk + resize + write + kill）
/// - app_info     : +1 条（`app_get_system_locale`：OS 系统语言原生查询）
/// - autostart    : 2 条（开机启动读 / 写：`app_autostart_get` / `app_autostart_set`）
/// - window       : +2 条（`window_get_system_theme`：OS 系统主题原生查询；`window_set_backdrop`：应用原生背板并返回系统前提 / HRESULT 诊断）
/// - browser_data_clear : 1 条（清除内嵌浏览器缓存 / Cookie，历史记录清除走 tap_data）
/// - browser_identity : 4 条（多身份 Cookie 隔离：list + create + rename + delete）
/// - browser_profile : 2 条（旧共享 Profile 状态 + 显式迁移选择）
/// - browser_credential : 5 条（密码保管箱：list + upsert + delete + find_for_domain + autofill）
/// - window       : +3 条（`window_ensure_tray` 常驻托盘创建/重建；`window_hide_to_tray` 关闭时最小化到托盘；`app_exit` 直接退出应用）
/// - tray_exit    : 1 条（`window_tray_exit_respond`：托盘「退出」前前端回话未保存检查结果）
/// - ssh          : 6 条（SSH 远程项目：profile list/save/delete + test_connection + trust_host + list_remote_dir）
/// - workspace    : +2 条（`workspace_register_remote` 远程项目注册；`workspace_delete` 真实删除项目 + 绑定会话）
/// - task_storage : 7 条（P3-任务中心 P1：task list/get/save/delete + task_run list/get/save）
/// - task 域 P2   : +3 条（task_script save/get + task_node_exec_script）
/// - flow HTTP    : +1 条（任务图 HTTP 节点受控出站）
/// - workspace_search : 4 条（工作区搜索/替换：workspace_search_start/cancel + workspace_replace_preview/apply；共享同一 ripgrep 领域引擎）
/// - web_research : 2 条（联网检索偏好：prefs_get / prefs_set）
/// - plugin       : +2 条（`plugin_icon_data_url` 受控读取包内 256×256 PNG；`plugin_i18n_messages` 下发插件私有 UI 词条给 iframe）
/// - plugin blob  : +6 条（workspace 私有图片存储：begin/chunk/commit/abort 分片上传 + delete/list；字节落 `plugindata`，元数据进 `plugin_blob`）
/// - plugin 存储  : +1 条（`plugin_storage_overview` 汇总 `plugindata` 占用）
/// - AI runtime   : +1 条（Host 托管模型安装、启停与合成代理）
/// - plugin 拖放  : +1 条（`plugin_workspace_drop_ingest` 宿主读盘摆渡进插件 blob）
/// - plugin files : +2 条（`plugin_workspace_export_blob` / `plugin_workspace_open_file` 用户对话框导出/打开；路径不进插件）
/// - 联调组      : +5 条（`workspace_create_composite` / `workspace_composite_list_members` /
///   `workspace_composite_replace_members` / `workspace_detect_nested_git` /
///   `workspace_convert_to_composite`：成员可增删改，本地多仓可原地转为联调组）
/// - Connector B5 : +5 条（配置、启动、状态、停止）
/// - plugin studio : -3 条（`plugin_studio_file_list/read/write` 已删：插件源码的
///   创建与修改归 Agent 的文件工具 + `plugin_pack`，宿主不再维护第二套窄文件 API）
/// - Connector C1 : +2 条（`channel_secret_set` / `channel_secret_present`：provider
///   长期凭据只进 OS keyring，前端只能写入与查"是否已录入"，永远读不回明文）
/// - Connector 配对 : +3 条（`channel_pending_peers` / `channel_peer_approve` /
///   `channel_peer_ignore`：会话名单为空等于谁都不放行，但用户看不到自己的 chat id，
///   所以先记下"名单外的人来敲门"，再由用户显式一键放行）
/// - 任务远端投递 : +1 条（`channel_send_text`：任务图把文本发到已放行会话）
/// - 手机随行 : +14 条（`mobile_push_key_status` / `mobile_push_key_import` /
///   `mobile_push_key_remove` / `mobile_push_test` / `mobile_notify`：桌面直连 APNs 推送；`mobile_status` / `mobile_pairing_start` / `mobile_pairing_cancel` /
///   `mobile_pair_decide` / `mobile_device_rename` / `mobile_device_revoke` / `mobile_set_enabled` /
///   `mobile_push` / `mobile_ack`：局域网 WSS 配对与转发，见 docs/手机随行配对方案.md）
/// - 微信 ClawBot : +5 条（`channel_wechat_qr_start/poll/cancel` + `channel_wechat_account_create`
///   + `channel_wechat_account_reauthorize`：凭据由扫码换来而不是用户手抄，bot token 全程不出
///     宿主进程；重扫在原账号上换凭据，不新建卡片）
/// - 账号热切换 : +2 条（应用/清除 active identity，均执行 Host 串行切换事务）
/// - terminal 历史 : +3 条（`terminal_history_record/list/clear`）
/// - agent_output : +1 条（`agent_output_resolve`）
/// - 企业 Skill   : 旧 14 条 `skill_company_*`/`skill_enterprise_inventory_sync` 已删（marker
///   架构重做，见 docs/ability/Skill/企业Skill正文识别执行与Hook边界.md §11）；新 6 条
///   `skill_enterprise_catalog/sync/install/uninstall/set_update_policy/installed`；
///   阶段 D +3 条 `skill_enterprise_inventory_sync/registrations/publish`（本机非内置 Skill
///   清单登记与发布，见 enterprise_skills::inventory）
/// - 宿主权威凭据 : +7 条（`credential_session_install/revoke/get/refresh`、`credential_company_switch`、`credential_token_ensure`：token 轮转收归宿主，
///   见 `commands::credentials`；`credential_device_trust_op`：Q-104 受信设备凭证只经宿主，见 `credentials::device_trust`）
/// - 旧凭据推送 : -1 条（`sidecar_credentials_set` 已删：Sidecar 不再持有 token，
///   改为每次访问 DAB 前申请租约，见 `commands::agent::credentials` 模块注释）
/// - agent 浏览器 : +3 条（`agent_browser_settings_get/set`：登录态模式自动 / 询问 / 关 +
///   后端状态只读；`agent_browser_login_choices_clear`：清空询问模式下按站点记住的选择；
///   agent 走同一份配置，Gateway `login_sharing` 路由 + 安全确认卡）
/// - 系统通知    : +1 条（`desktop_notify`：Windows 直走 WinRT toast，点击卡片把主窗口
///   拉回前台；plugin-notification 桌面端没有点击回调）
/// - 窗口形态    : +4 条（`window_set_form/set_island_layout/set_island_backdrop/get_form`：
///   主窗口在工作区与桌面岛（置顶小球 / 胶囊）之间变形，锚点、尺寸与毛玻璃由宿主统一管）
/// - 企业 Skill 删除链路 : +2 条（`skill_enterprise_delete/detach`：归属者在卸载弹窗 /
///   发布面板明确选择"同时删除企业 Skill（cascade）"或"仅解除本机关联"；对账不再自动软删）
/// - 多窗口      : +5 条（0.4.7 对话归窗口，`commands::window_threads`；替掉项目互斥的旧 3 条）
/// - 对话改动汇总 : +5 条（`edit_changes_list` / `edit_change_diff` / `edit_changes_keep` /
///   `edit_changes_undo`：网关写前基线驱动的"N 个文件 · 撤销 / 保留"；
///   `edit_change_set_baseline`：编辑器逐块保留）
/// - 应用批次    : +2 条（`edit_batches_list` / `edit_batch_undo`：子代理集成分支应用到工作区后按批次撤销）
/// - 子代理分支  : +7 条（`subagent_branch_list/diff/merge/delete`、`subagent_integration_apply`：分支卡片与集成卡片；
///   `subagent_sandbox_usage/clear`：设置页沙箱占用与清空缓存）
/// - 密钥环境变量 : +4 条（`secret_env_list/set/delete/reveal`：值存钥匙串只注入 agent 命令；录入与删除只在前端，agent 申请须经用户在卡片确认；reveal 只供设置页查看单个值；命名分组 +3 条见末尾 Q-84）
/// - 记忆管理    : +4 条（`memory_list/create/update/delete`：设置页直接增删改查，
///   审计来源记为设置页，更新 / 删除带期望修订号防止覆盖 agent 的并发修改）
/// - 项目规则    : +3 条（`project_rules_list/read/write`：设置页直接编辑 AGENTS.md /
///   AGENTS.override.md，保存带读取时的内容哈希；agent 仍须走规则提案）
/// - 无前端消费的 IPC 收回 : -32 条（auth_login/change_password、api_key_*、
///   screenshot_capture、media_download_url、fs_copy_local、office 保存/创建/检查/版本记录、
///   chat_attachment_list/stats、skill_db_upsert/delete/check_updates、data_recovery_merge/
///   session_get、storage_scope_audit_dry_run、git_commit_*、edit_restore/history_*、
///   agent_threads_list/thread_delete、plugin_logs_tail、plugin_workspace_get_context、
///   plugin_pack_from_source、plugin_worker_issue_network_token；截图与 Office 仍经网关路由提供给 agent）
/// - 插件执行策略 : +1 条（`plugin_worker_policy_list`：插件详情展示 trusted / 本电脑模式
///   的当前授权，供用户撤销或重新授予）
/// - 常驻插件 : +2 条（`plugin_resident_list` / `plugin_resident_set`：常驻名单存宿主，远程对话没有前端可问）
/// - 专注模式 : +5 条（`focus_list_targets` / `focus_preview` / `focus_snapshot` /
///   `focus_watch_start` / `focus_watch_stop`：锁定应用窗口或显示器，宿主按画面变化发事件，
///   变化后取截图存成对话附件）
/// - 专注设定 : +6 条（`focus_config_list` / `focus_config_put` / `focus_config_move` /
///   `focus_version_record` / `focus_version_list` / `focus_version_delete`：画面设定、
///   工作要求草稿与版本存在独立的 `focus.db`）
/// - 专注盯终端 : +5 条（`focus_terminal_watch_start` / `focus_terminal_excerpt` /
///   `focus_terminal_grant` / `focus_terminal_revoke` / `focus_terminal_revoke_shell`：按报错
///   关键词与退出码盯应用内终端，专注期间把用户终端临时交给该对话的 agent 写入）
/// - 专注远程投送 : +4 条（`focus_remote_bind` / `focus_remote_unbind` / `focus_remote_send` /
///   `focus_remote_recent_senders`：把已放行的渠道会话临时绑到专注对话，只认指定发送人）
/// - 专注选择小窗 : +3 条（`focus_pick_bootstrap` / `focus_pick_submit` / `focus_pick_cancel`：终端版
///   弹临时小窗选屏幕与窗口，只给 `focus-picker-*` 小窗自己调）
/// - 专注盯日志文件 : +2 条（`focus_file_watch_start` / `focus_file_peek`：本机或 SSH 远端文件
///   按行找报错，命中时带前后文）
/// - Agent Team : +8 条（`team_policy_get` / `team_role_list` / `team_role_save` /
///   `team_role_delete` / `team_list` / `team_save` / `team_delete` /
///   `team_preset_seed_claim`：角色库与团队定义存在独立的 `team.db`，人数与档位规则只在
///   宿主判定；新库第一次加载时认领一次预设团队）
/// - 团队对话 : +3 条（`team_conversation_list` / `team_conversation_bind` /
///   `team_conversation_unbind`：办公室对话归属哪个团队，记在 `team.db` v2）
/// - 办公室项目 : +2 条（`team_conversation_set_workspace` / `team_workspace_change_list`：
///   办公室开聊后也能换项目，切换记录在 `team.db` v6）
/// - 角色记忆 : +2 条（`team_role_memory_list` / `team_role_memory_delete`：角色编辑器
///   「记忆」页签只看与删，写入只走网关 `/secure/team/role-memory`）
/// - 办公室看板 : +2 条（`team_task_list` / `team_lead_message`：任务卡片只读，推进只走网关
///   `/secure/team/task`；负责人这一轮还在跑时把用户的话转进他的收件箱）
/// - 角色经验与资料 : +5 条（`team_role_experience_list` / `team_role_experience_delete` /
///   `team_role_knowledge_list` / `team_role_knowledge_import` / `team_role_knowledge_delete`：
///   经验只看与删，写入只走网关 `/secure/team/role-experience`；资料文件夹在这里上传与删除）
/// - 剪贴板文件 : +2 条（`fs_clipboard_file_paths`：资源管理器复制的文件 / 文件夹；`chat_attachment_paste_virtual_files`：微信 / Outlook 的虚拟文件）
/// - 会话分叉 : +1 条（`thread_fork`：把对话截至某个已完成回合复制成新对话）
/// - 子执行线转正式对话 : +1 条（`thread_promote_subagent`：把跑完的子代理线程复制成可见对话）
/// - 对话工作树 : +2 条（`thread_worktree_list` / `thread_worktree_finish`：会话 Fork 进
///   独立工作树后列出与结束，结束时改动提交到分支）
/// - 后台子代理 : +3 条（`agent_workers_poll` / `agent_workers_claim` / `agent_workers_settle`：
///   派出那一轮结束后拉取子代理事件、认领做完的结论用于自动唤醒新一轮、唤醒落库后确认或释放认领）
/// - 子代理用户对话 : +2 条（`agent_workers_steer` / `agent_workers_message`：标签页里插话与续聊）
/// - 文件关联 : +1 条（`app_take_open_requests`：双击 `.seplugin` / `.sdt` 拉起 / 激活应用后按类取打开请求）
/// - Agent 终端收尾 : +1 条（`terminal_close_agent_thread`：关闭对话标签时结束该对话的 Agent 终端）
/// - Git 状态栏 : +5 条（`git_branches` / `git_switch_branch` / `git_stash_restore` / `git_fetch` / `git_pull`）
/// - 多分支并行 : +6 条（`git_workspace_activity` / `git_worktree_open_branch` / `git_worktree_list` /
///   `git_worktree_close` / `git_worktree_bind_thread` / `git_worktree_unbind_thread`）
/// - Git 提交推送 : +10 条（`git_commit_message_suggest` / `git_commit` / `git_cancel` / `git_push` / `git_push_all` / `git_identity_get` /
///   `git_identity_set` / `git_push_url_add` / `git_push_url_remove` / `git_remote_add`）
/// - Git 合并冲突 : +5 条（`git_merge` / `git_merge_abort` / `git_mark_resolved` / `git_stash_drop` / `git_assist_context`）
/// - 代码托管平台 : +10 条（`forge_accounts_list` / `forge_account_add` / `forge_account_remove` /
///   `forge_oauth_start` / `forge_oauth_poll` / `forge_namespaces` / `forge_repo_create` /
///   `forge_merge_request_find` / `forge_merge_request_create` / `forge_ci_status`）
/// - CI/CD : +13 条（`cicd_project` / `cicd_project_set` / `cicd_workflows` / `cicd_workflow_pin` /
///   `cicd_commit_runs` / `cicd_recent_runs` / `cicd_run_detail` / `cicd_log_excerpt` /
///   `cicd_preflight` / `cicd_dispatch` / `cicd_run_op` / `cicd_track_push` / `cicd_artifact_download`）
/// - 开机启动 : +2 条（`app_autostart_get` / `app_autostart_set`）
/// - 子代理 5e : +3 条（`subagent_sandbox_policy_get` / `subagent_sandbox_policy_set` /
///   `subagent_report_save_to_project`）
/// - 取消后台压缩 : +1 条（`agent_workers_cancel_compaction`：提示条上取消在途或待送达的压缩）
/// - CI/CD 对话 : +3 条（`cicd_conversation_list` / `cicd_conversation_bind` / `cicd_repo_candidates`：项目内可绑定的仓库，含独立子仓库）
/// - 代码托管令牌授权 : +1 条（`secret_env_token_grant`：用户确认后允许本对话注入 GH_TOKEN / GITLAB_TOKEN）
/// - 跨对话通信 : +3 条（`peer_inbox_claim` / `peer_inbox_settle` / `peer_inbox_pending`：
///   负责窗口认领其他对话 Agent 发来的消息并投递、结算租约、启动补投）
/// - 无主影子仓库 : +2 条（`subagent_shadow_orphans_scan/clean`：设置 › 存储里统计与手动清理）
/// - 默认打开方式 : +5 条（`fs_list_open_handlers` / `fs_open_with_handler` / `fs_open_with_dialog`：
///   选择其他应用；`cloud_open_cached` / `cloud_open_cancel`：云盘下载后打开；`cloud_drive_download`：云盘下载 / 另存为 +1）
/// - 手机连接 Beta 总闸 : +1 条（`mobile_beta_set`：0.4.4 入口默认关闭，设置页显式打开）
/// - 主从对话 : +6 条（`thread_link_set` / `_remove` / `_remove_all` / `_promote` / `_reorder` / `_list`）
/// - 系统通知撤回 : +1 条（`desktop_notify_retract`：卡片在应用内处理后按 tag / group 撤回常驻的 toast）
/// - 主对话插话 : +1 条（`agent_thread_steer`：排队消息 ↑ 不打断当前生成）
/// - 本地 MCP : +23 条（`mcp_*`：`commands::mcp` 12 条服务器管理 + `commands::mcp_tools` 11 条
///   工具 / 规则 / 密钥 / 日志 / 诊断）
/// - 手机中转地址 : +2 条（`mobile_relay_url_get` / `mobile_relay_url_set`：只收 https，
///   换地址时先作废旧 rv 再重新注册）
/// - 手机中转状态 : +1 条（`mobile_relay_state_get`：`mobile_relay_state` 事件的冷启动补读）
/// - 手机中转开关 : +1 条（`mobile_relay_set_enabled`：面板状态行 Switch，关闭只断开不作废 rv）
/// - MCP 凭据两栏保存 : +1 条（`mcp_save_credentials`：多行增删改凭据，带类型 / 来源元数据）
/// - 媒体查看 : +2 条（`media_save_copy` / `media_write_image`：查看器与右键菜单的另存、写 PNG）
/// - 插件独立窗口 : +10 条（`plugin_window_open/close/focus/set_title/set_layout/bootstrap/list/
///   set_position/displays`，以及主窗口专用的 `plugin_window_yield_topmost`）
/// - 跨对话待审改动 : +1 条（`edit_changes_find_by_path`：编辑器打开的文件不在当前对话改动里时，
///   在本项目其它对话 / 子代理作用域里按路径找待审改动）
/// - 对话错误条落库 : +3 条（`thread_error_notice_report` / `thread_error_notice_clear`：
///   红色错误条的结构化报告存进 user.db，供 `conversation(action="status")` 原样返回；
///   `thread_turn_interrupt_settle_stale`：打开对话时把应用退出留下的 running 行记为 app_exit）
/// - 任务 issue（41-1 / 41-2）: +15 条（`issue_*`：策略 / 列表 / 收件箱 / 详情 / 新建派发 / 补充回答 /
///   验收 / 越档审批 / 停止 / 结束 / 恢复 / 投递重试 / 投递认领 / 结算 / 补投）
/// - 统一同步 : +8 条（`sync_activate/deactivate/reconnect/note_revisions/pull_now/status`：宿主按域调度；
///   `notifications_list/mark`：企业通知快照与已读 / 忽略）
/// - Office 保存与版本（45-1）: +3 条（`office_save_pptx` / `office_save_docx`：编辑器人工保存；
///   `office_version_list_all`：编辑器版本列表按文件跨对话聚合）
/// - 问题表 : +7 条（`thread_question_add` / `_list` / `_answer` / `_void` / `_claim` / `_settle` / `_pending_all`）
/// - 对话安全档 : +9 条（`mobile_device_safety_set` / `_key_clear` / `mobile_safety_key_decide`、`thread_safety_*` 5 条、`plugin_thread_activation_sync`）
/// - 插件窗口间通信 W4 : +1 条（`plugin_surface_post_message`：同插件 surface 互发消息，`emit_to` 定向投递）
/// - 插件编辑器 : +1 条（`plugin_editor_open`：宿主读盘写入文档 blob，签发 editor surface 会话）
/// - 插件编辑器写回 : +1 条（`plugin_editor_save`：校验授权 / fs_guard / 指纹后原子写绑定文件）
/// - 前台通知判定 : +1 条（`desktop_notify_report_view`：前端上报窗口当前展示的对话）
/// - 任务双向同步（41-4）: +9 条（`issue_sync_*`：平台状态 / 写凭据 / 断开 / 校验 / 可选目标 /
///   保存绑定 / 出站重试 / 冲突列表 / 冲突已知悉）
/// - 外部任务准入（41-3）: +11 条（`issue_intake_*`：待接入列表 / 接入 / 拒绝 / 回复重试 / 回执 /
///   设置读写 / 立即拉取 / 飞书凭据保存与删除 / 连接校验）；飞书凭据两条已删，现 9 条
/// - 飞书项目绑定免手填 : +1 条（`issue_sync_work_item_types`：列空间下的工作项类型）
/// - SSH 远端密钥（二十三）: +4 条（`secret_env_remote_hosts_list/grant/set_allowed/revoke`：主机授权与白名单）
/// - 云盘 A / 上传 : +2 条（`cloud_drive_download`：云盘下载 / 另存为，见上方「默认打开方式」行；`cloud_drive_upload`）
///
/// 合计：514（上一基线）+ 2（通知撤回、主对话插话）+ 23（MCP）+ 4（手机中转）+ 6（主从对话）+ 1（MCP 凭据两栏保存）+ 2（媒体查看）+ 10（插件独立窗口）+ 1（跨对话待审改动）+ 3（对话错误条落库）+ 15（任务 issue）+ 7（统一同步）+ 3（Office 保存与版本）+ 6（问题表）+ 9（对话安全档）+ 1（插件窗口间通信 W4）+ 2（插件编辑器打开 / 写回）+ 1（前台通知判定）+ 9（任务双向同步 41-4）+ 11（外部任务准入 41-3）+ 1（HTML 预览注释截图 `html_annotation_capture`）= 631
/// + 4（二十三 SSH 远端密钥）= 635；+ 1（云盘 A `cloud_drive_download`）= 636；+ 1 飞书（飞书项目工作项类型 `issue_sync_work_item_types`）= 637；+ 1（云盘上传 `cloud_drive_upload`）= 638；+ 1（文件监听 `fs_watch_track_roots`）= 639；+ 1 统一同步（断网重连补对账 `sync_reconnect`）= 640；+ 1（插件窗口就绪后显示 `plugin_window_reveal`）= 641
/// + 8（@同事转发 `colleague_share_*`：create / list / get / reply / mark / agent_request_status / summary / intake_submit）= 649；+ 1（通知全部已读 `notifications_read_all`）= 650；+ 1（待接入重新研判 `issue_intake_judge_retry`，消息互通 F5）= 651；+ 1（按账号收消息状态 `channel_account_inbound_status`，Q148）= 652；+ 1（最近研判 `issue_intake_last_report`，UI-C 接入 v3 第 8 步）= 653；+ 2（Q140 插件窗口按白名单订阅宿主事件 `plugin_window_listen` / `_unlisten`）= 655
///   − 2（41-3 删除自建飞书链路：`issue_intake_feishu_credential_save/delete`，Q118 A 线）+ 1（issue_progress，Q175 ③b）= 654
///   + 1（跨对话待答汇总 `thread_question_pending_all`，Q175 ②）= 655；+ 6（回写来源 `issue_writeback_*`：get / attention / open / send / skip / retry，Q175-D4）= 661；+ 3（Q175 D6 同事接手：`issue_reassign` / `issue_colleague_task_action` / `issue_colleague_task_sync`）= 664
/// + 2（审批就地处理 `approval_get` / `approval_decide`，F10）= 666；+ 4（Skill 合集 `skill_install_commit_many` / `skill_bundle_list` / `_set_enabled` / `_uninstall`）= 670；+ 3（待办删除 / 恢复 / 私密 `issue_delete` / `issue_restore` / `issue_set_private`，Q261 / Q242）= 673；+ 2（Q307 每个任务自选同步平台 `issue_sync_route_get` / `issue_sync_route_set`）= 675
/// + 2（Q322 本人开始做 `issue_self_start` / `issue_self_stop`）= 677；+ 2（Q312 对话内「继续」卡片 `plugin_control_status` / `plugin_control_resume`）= 679；+ 1（微信重新扫码原位替换凭据 `channel_wechat_account_reauthorize`）= 680；+ 3（Q315 外部任务执行封顶 `issue_exec_cap_get` / `issue_exec_cap_release`，代码节点经宿主执行 `code_node_run`）= 683。
/// + 1（Q332 外部任务提醒名单 `issue_intake_notify_watch_set`）= 684；+ 1（Q333 从 GitHub CLI 导入账号 `forge_gh_import`）= 685；+ 1（Q335 取消 GitHub 设备码登录 `forge_oauth_cancel`）= 686；+ 1（指示条停止 Agent 操作用户浏览器标签 `browser_tab_agent_stop`）= 687；+ 8（本地 CLI `cli_list` / `_list_available` / `_scan` / `_add` / `_update` / `_set_enabled` / `_remove` / `_redetect`，W4a）= 695；+ 5（Q403 手动合集 `skill_bundle_create` / `_add_members` / `_rename` / `_remove_members` / `_dissolve`）= 700；+ 1（0010 微信 / Outlook 虚拟文件粘贴 `chat_attachment_paste_virtual_files`）= 701；+ 1（问题表卡上作答回写 `thread_question_card_settled`）= 702；+ 1（批量作答 `thread_question_answer_batch`）= 703。
/// + 8（对话定时 `thread_schedule_list` / `_cancel` / `_set_paused` / `_pending` / `_claim` / `_settle` / `_runs_list` / `_mark_read`，0.4.5 C0）= 711；+ 2（诊断 `diagnostics_last_exit_get` / `diagnostics_log_bundle_export`）= 713；+ 1（Q-60 全局服务逐调用方授权 `plugin_worker_grant_service_policy`）= 714；+ 1（Q-91 改密后重新检查 `credential_session_refresh`）= 715；+ 1（Q-104 受信设备凭证 `credential_device_trust_op`）= 716；+ 3（Q-84 密钥变量命名分组 `secret_env_group_rename` / `_move` / `_dissolve`）= 719；+ 1（Q-60 已授权列表 `plugin_worker_service_policy_list`）= 720；+ 2（Q459 窗口中继 `plugin_window_relay_invoke` / `_main`）= 722；+ 1（Q-146 连接与账号中心总览 `connect_hub_overview`）= 723；+ 1（Q-150 从 GitLab CLI 导入账号 `forge_glab_import`）= 724；+ 1（外部任务收回执行放开 `issue_exec_cap_revoke`）= 725；+ 1（清除外部任务执行权限手动值 `issue_exec_cap_clear`）= 726；+ 1（#10b 界面握手补发 Worker 状态 `plugin_worker_lifecycle_replay`）= 727；+ 1（Q-169 Worker 权限授权列表 `plugin_worker_permission_list`）= 728；+ 3（派发白名单 `dispatch_allowlist_list` / `_set` / `_remove`）= 731；+ 3（更新安装包后台下载 `updates_background_download` / `updates_staged_get` / `updates_staged_install`）= 734；+ 1（应用内更新 U2 退出时静默安装的登记 `update_exit_install_set`）= 735；+ 1（Q314 对话内「接入本对话」卡片 `plugin_thread_activate`）= 736；+ 1（托盘「退出」前前端回话 `window_tray_exit_respond`）= 737。
/// + 1（个人充值付款码 `qr_code_render_svg`：宿主把付款链接画成二维码 SVG）= 738；+ 1（MCP 安装卡批量写工具级始终允许 `mcp_allow_tools`）= 739；+ 3（0.4.5 输入框听写 `voice_input_start` / `_stop` / `_cancel`）= 742；+ 1（听写可用性 `voice_asr_capability`）= 743；+ 1（连续听写打字续时 `voice_input_activity`）= 744；+ 1（插件窗口登录闸门 `plugin_window_auth_gate`：未登录不显示插件窗口）= 745；+ 2（新对话示例卡 `plugin_starter_cards_list` / `plugin_starter_card_invoke`）= 747；+ 8（0.4.5 功力包 `power_pack_list` / `_save` / `_set_pinned` / `_delete` / `_duplicate` / `_export_build` / `_import_preview` / `_import_commit`）= 755；+ 2（HTML 脚本预览会话 `html_preview_session_open` / `_close`）= 757；+ 1（受保护 docx 的副本 `office_docx_unprotected_copy`）= 758；+ 3（手机填密钥卡 `mobile_secret_arm` / `_claim` / `_settle`，§6.22）= 761；+ 3（手机确认同事卡 `mobile_colleague_arm` / `_claim` / `_settle`，同事三线接口 §6）= 764；+ 5（Excel Canvas 会话 `office_xlsx_open` / `_layout` / `_read_blocks` / `_query` / `_close`，附录 A.1）= 769；+ 1（`office_xlsx_edit`，批 2）= 770；+ 3（0.4.5 对话访问范围 `thread_access_scope_set` / `_snapshot` / `_inherit`）= 773；+ 1（待办历史 F3 派出记录 `issue_dispatch_records`）= 774；+ 1（待办历史 F5 发起人显示名 `issue_actor_names`）= 775；+ 1（渲染卡死根治前端心跳 `diagnostics_renderer_heartbeat`）= 776；+ 1（对话定时删除 `thread_schedule_delete`，连同运行记录）= 777；+ 2（对话包裹 `plugin_chat_chip_resolve` / `plugin_chat_chip_list`）= 779。
/// + 2（0.4.6 插件包裹跨窗口拖拽 `plugin_chip_drag_poll` / `plugin_chip_drag_signal`）= 781；+ 3（终端版专注选择小窗 `focus_pick_bootstrap` / `_submit` / `_cancel`）= 784；+ 1（GUI 打开终端版 `tui_launch`）= 785；+ 3（0.4.7 归档 `workspace_set_archived` / `thread_set_archived` / `thread_purge`）= 788；+ 1（0.4.7 项目重定位 `workspace_relocate_preview`）= 789；+ 5 − 3（0.4.7 对话归窗口：新增 `window_threads` 5 条，下线 `window_open_workspace` / `window_workspace_claims` / `window_handoff_thread`）= 791；+ 5（0.4.7 P2 推荐目录 `cli_catalog_list` / `_plan` / `_install` / `_status` / `_login`）= 796；+ 3（0.4.7 P2b 远程 MCP OAuth `mcp_oauth_login` / `_logout` / `_status`）= 799；+ 2（0.4.7 P6/P11 外部审批 `issue_ext_decide`、审计待传 `issue_ext_audit_pending_count`）= 801；+ 6（0.4.7 P8 宿主 `issue_ext_sources_status` / `issue_ext_source_set_enabled` / `issue_ext_source_refresh` / `issue_intake_voided_list` / `issue_ext_item_get` / `cli_catalog_login_cancel`）= 807。
/// + 17（0.4.6 用户主题 `ui_theme_inspect` / `_import` / `_import_cancel` / `_list` / `_load` / `_asset_read` / `_apply` / `_revert` / `_reset` / `_export` / `_delete` / `_window_icon_apply`，登录页主题 `ui_login_theme_get` / `_asset_read` / `_set` / `_reset` / `_state`）= 824；+ 2（0.4.6 示例卡查看浮层 `plugin_starter_view_open` / `_close`）= 826；+ 11（0.4.6 输入框截图 `screenshot_settings_get` / `_settings_set` / `_hotkey_suspend` / `_start` / `_result_take` / `_overlay_bootstrap` / `_frame` / `_ready` / `_claim` / `_commit` / `_cancel`，清单在 `ext_sources`）= 837；+ 2（启动失败页自救 `diagnostics_data_dir_open` / `diagnostics_ui_prefs_reset`，不依赖 AppState，清单在 `ext_sources`）= 839；+ 4（Q-286-3 对话未发出消息 `chat_outbox_put` / `_list` / `_mark_failed` / `_delete`，清单在 `ext_sources`）= 843；合入 rel/046-c 纯终端版：+ 1（支5c 登录页「输入邀请码」入口 `credential_invite_op`，Q-266 甲）；+ 2（方案 C 支8 兜底模型链 `agent_fallback_models_get` / `_set`，登记在 `codegen/ext_sources.rs`）；+ 7（0.4.7 侧栏分组 `folders_list` / `_create` / `_update` / `_delete` / `_reorder` / `_move_thread` / `_import`，清单在 `codegen/ext_sources.rs`）；+ 1（齐5 图形版宿主投影 `mobile_bridge_input`，在 `ext_sources.rs`）= 854；+ 1（Q-286-6 删除确认框的子代理对话计数 `thread_subagent_child_count`，清单在 `ext_sources`）= 855；− 1（Q-296 图形版不再带终端版，下线 `tui_launch`）= 854；+ 1（0.4.6 系统通知 R10 `desktop_notify_open_os_settings`，清单在 `ext_sources`）= 855；+ 1（R9 企业通知上限 `notify_policy_get`，清单在 `ext_sources`）= 856；+ 4（Q-314 关键词命中提醒 `notifications_context` / `notifications_act` / `content_audit_notice_get` / `_ack`，清单在 `ext_sources`）= 860；+ 5（Me 本地模型核心 `me_core_status` / `_restart` / `_key_set` / `_key_delete` / `_config_request`，D3b，两个形态都注册）= 865；+ 3（Me 组件化后宿主管 Key 来源信任 `me_key_origins_list` / `_trust` / `_untrust`，两个形态都注册）= 868；− 1（0.4.7 管道 4c 删 `sidecar_port_get`，sidecar 不再监听端口）= 867。
/// + 3（长对话分块读取与定位 `thread_messages_load_chunk`、`thread_find_page`、`thread_anchor_window`，登记在 `command_registry/storage.rs`）= 870。
/// + 6（mac 分支专属，保护清单 §36：`desktop_notification_authorization` / `_request_authorization` /
///   `_open_settings`、`system_privacy_status` / `_request` / `_open_settings`）= 876。
/// + 4（mac 分支专属，保护清单 §47：`lid_awake_status` / `_set` / `_open_login_items` / `_uninstall`）= 880。
/// + 1（mac 分支专属，保护清单 §61：右键「复制图片」经宿主写剪贴板 `clipboard_write_image`）= 881。
/// + 3（me-mac：Me 的绑定名单与 handler 同一条链、不再有只进 handler 的弱类型命令，
///   `window_macos_ensure_tray` / `window_macos_tray_lid` / `window_macos_set_appearance` 补 `#[specta::specta]`）= 884。
const REGISTERED_COMMAND_COUNT: usize = 884;

pub fn export_command_bindings() -> Result<(), Box<dyn std::error::Error>> {
    let output_path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/generated/commands.ts");

    output_path.parent().map(fs::create_dir_all).transpose()?;

    let builder = Builder::<tauri::Wry>::new()
        .commands(crate::command_registry::specta_commands())
        .typ::<crate::commands::error::SerializableError>()
        .typ::<crate::commands::voice_input::VoiceInputEvent>()
        .typ::<crate::commands::storage::UserConfigResponse>()
        .typ::<crate::commands::storage::SaveConfigRequest>()
        .typ::<crate::commands::storage::DirectorySizeInfo>()
        .typ::<crate::commands::storage::StorageOverview>()
        .typ::<crate::commands::storage::MigrateResult>()
        .typ::<crate::commands::storage::ThreadInfo>()
        .typ::<crate::commands::storage::thread_search::ThreadSearchHit>()
        .typ::<crate::commands::data_recovery::RecoveryMergeReport>()
        .typ::<crate::commands::data_recovery::RecoveryMergeCounter>()
        // Phase 4 新增类型
        .typ::<crate::commands::file_manager::AttachmentRecord>()
        .typ::<crate::commands::file_manager::TempFileRow>()
        .typ::<crate::commands::file_manager::AgentOutputRow>()
        .typ::<crate::commands::file_manager::CleanupResult>()
        .typ::<crate::commands::file_manager::FileMeta>()
        .typ::<crate::commands::file_manager::ThumbnailResult>()
        .typ::<crate::commands::file_manager::DirEntry>()
        .typ::<crate::office_worker::pptx::OfficeSavePptxRequest>()
        .typ::<crate::office_worker::pptx::OfficeCreatePptxRequest>()
        .typ::<crate::office_worker::pptx::OfficeInspectPptxRequest>()
        .typ::<crate::office_worker::pptx::OfficePptxWriteResponse>()
        .typ::<crate::office_worker::types::OfficeChangeSet>()
        .typ::<crate::office_worker::types::OfficeOp>()
        .typ::<crate::office_worker::types::PptxInspectResult>()
        .typ::<crate::office_worker::types::PptxInspectSlide>()
        .typ::<crate::office_worker::pptx_types::PptxInspectShape>()
        .typ::<crate::office_worker::xlsx_object_anchor_types::XlsxObjectAnchor>()
        .typ::<crate::commands::skills::SkillRow>()
        .typ::<crate::commands::skills::SyncResult>()
        .typ::<crate::enterprise_skills::types::PublicMeta>()
        .typ::<crate::enterprise_skills::types::Installation>()
        .typ::<crate::enterprise_skills::types::CatalogEntry>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillLocalEntry>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillSyncResult>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillInstallRequest>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillSetPolicyRequest>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillInventoryResult>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillRegistration>()
        .typ::<crate::enterprise_skills::types::EnterpriseSkillPublishRequest>()
        .typ::<crate::commands::skills::thirdparty::ThirdpartyProviderStatus>()
        .typ::<crate::commands::skills::thirdparty::ThirdpartySearchResult>()
        .typ::<crate::commands::skills::thirdparty::ThirdpartySkillItem>()
        .typ::<crate::state::SidecarLifecycle>()
        .typ::<crate::commands::app_info::AppVersionInfo>()
        .typ::<crate::autostart::AutostartStatus>()
        .typ::<crate::update_staging::StagedUpdate>()
        .typ::<crate::commands::changelog::ChangelogEntry>()
        .typ::<crate::commands::browser_tab::BrowserTabBounds>()
        .typ::<crate::commands::browser_data_clear::BrowserDataClearKinds>()
        .typ::<crate::commands::agent_browser_settings::AgentBrowserSettings>()
        .typ::<crate::agent_browser::backend::BackendKind>()
        .typ::<crate::commands::browser_identity::BrowserIdentity>()
        .typ::<crate::commands::browser_profile::BrowserLegacyProfileState>()
        .typ::<crate::commands::browser_profile::BrowserLegacyProfileChoice>()
        .typ::<crate::commands::browser_credential::BrowserCredentialSummary>()
        .typ::<crate::terminal::TerminalSessionInfo>()
        .typ::<crate::terminal::TerminalReadResult>()
        .typ::<crate::terminal::TerminalStatus>()
        .typ::<crate::terminal::TerminalOwner>()
        .typ::<crate::terminal::TerminalKind>()
        .typ::<crate::terminal::TerminalShellKind>()
        .typ::<crate::git_status::GitStatusResponse>()
        .typ::<crate::git_status::GitChangeKind>()
        .typ::<crate::git_status::GitBaselineResponse>()
        .typ::<crate::observability::DiagnosticTier>()
        .typ::<crate::observability::StartupFailure>()
        // Phase 4 batch B：稳定事件 payload
        .typ::<crate::ipc::payloads::SidecarReadyPayload>()
        .typ::<crate::ipc::payloads::ThreadIdlePayload>()
        .typ::<crate::ipc::payloads::BrowserTabAgentActingStartedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabAgentActingStepPayload>()
        .typ::<crate::ipc::payloads::BrowserTabAgentActingEndedPayload>()
        .typ::<crate::ipc::payloads::GitRepoChangedPayload>()
        .typ::<crate::fs_watch::types::FsWatchChangedPayload>()
        .typ::<crate::cicd::types::CicdRunUpdate>()
        .typ::<crate::cicd::types::CicdDownloadProgress>()
        .typ::<crate::git_worktree::sandbox::SandboxBranchesChangedPayload>()
        .typ::<crate::peer::PeerInboxChangedPayload>()
        .typ::<crate::issues::model::IssueChangedPayload>()
        .typ::<crate::issues::model::IssueDeliveryChangedPayload>()
        .typ::<crate::issues::sync::types::IssueSyncChangedPayload>()
        .typ::<crate::issues::intake::types::IssueIntakeChangedPayload>()
        .typ::<crate::recall::thread_memory::ThreadMemoryChangedPayload>()
        .typ::<crate::thread_link::types::ThreadLinkChangedPayload>()
        .typ::<crate::thread_link::types::ThreadLinkGroup>()
        .typ::<crate::thread_link::types::ThreadLinkSlave>()
        .typ::<crate::commands::thread_error_notice::ThreadErrorNoticeChangedPayload>()
        .typ::<crate::thread_question::types::ThreadQuestion>()
        .typ::<crate::thread_question::types::ThreadQuestionList>()
        .typ::<crate::thread_question::types::ThreadQuestionPendingItem>()
        .typ::<crate::thread_question::types::ThreadQuestionPendingAll>()
        .typ::<crate::thread_question::types::ThreadQuestionClaim>()
        .typ::<crate::thread_question::types::ThreadQuestionChangedPayload>()
        .typ::<crate::thread_question::types::ThreadQuestionInboxChangedPayload>()
        .typ::<crate::thread_question::types::QuestionAnswerRef>()
        .typ::<crate::mcp::types::McpServerStatusPayload>()
        .typ::<crate::mcp::types::McpCatalogChangedPayload>()
        .typ::<crate::mcp::types::McpPolicyChangedPayload>()
        .typ::<crate::plugin::window::PluginWindowChangedPayload>()
        .typ::<crate::plugin::window::PluginSurfaceMessagePayload>()
        .typ::<crate::plugin::window::PluginWindowRelayRequestPayload>()
        .typ::<crate::plugin::window::PluginWindowRelayEventPayload>()
        .typ::<crate::plugin::window::chip_drag::PluginChipDragWindowSignalPayload>()
        .typ::<crate::plugin::window::web::PluginWindowWebNavigatedPayload>()
        .typ::<crate::peer::types::ConversationCreatedPayload>()
        .typ::<crate::ipc::payloads::SidecarFailedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabNavigatedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabOpenRequestedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabDownloadedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabTitleChangedPayload>()
        .typ::<crate::ipc::payloads::BrowserToolOpenRequestedPayload>()
        .typ::<crate::ipc::payloads::BrowserToolCloseRequestedPayload>()
        .typ::<crate::ipc::payloads::BrowserTabLoginFormDetectedPayload>()
        .typ::<crate::ipc::payloads::TaskDuePayload>()
        .typ::<crate::ipc::payloads::TaskRunChangedPayload>()
        .typ::<crate::focus::watch::FocusChangePayload>()
        .typ::<crate::focus::watch::FocusWatchStoppedPayload>()
        .typ::<crate::focus::terminal_watch::FocusTerminalTriggerPayload>()
        .typ::<crate::channel::focus_relay::FocusRemoteInboundPayload>()
        .typ::<crate::mobile::events::MobilePairRequestPayload>()
        .typ::<crate::mobile::events::MobilePairResolvedPayload>()
        .typ::<crate::mobile::events::MobileInboundPayload>()
        .typ::<crate::mobile::events::MobileSecretResolvedPayload>()
        .typ::<crate::mobile::events::MobileColleagueConfirmedPayload>()
        .typ::<crate::mobile::events::MobileRelayStatePayload>()
        .typ::<crate::mobile::events::MobileSafetyKeyRequestPayload>()
        .typ::<crate::mobile::events::MobileSafetyKeyResolvedPayload>()
        .typ::<crate::thread_safety::ThreadSafetyChangedPayload>()
        .typ::<crate::thread_safety::Snapshot>()
        .typ::<crate::thread_safety::StateView>()
        .typ::<crate::thread_access_scope::ThreadAccessScopeChangedPayload>()
        .typ::<crate::focus::file_watch::FocusFileEventPayload>()
        // SSH 远程项目（P1/P2）
        .typ::<crate::remote::profile::SshProfileInfo>()
        .typ::<crate::remote::profile::SshProfileSaveRequest>()
        .typ::<crate::commands::remote::SshTestConnectionResult>()
        .typ::<crate::commands::remote::RemoteDirEntryInfo>()
        .typ::<crate::remote::connection::SshConnectionStatePayload>()
        // workspace_search（工作区搜索 / 替换：结构化命中 + 两阶段替换）
        .typ::<crate::workspace_search::types::WorkspaceSearchMatch>()
        .typ::<crate::workspace_search::types::WorkspaceSearchFileGroup>()
        .typ::<crate::workspace_search::types::WorkspaceSearchResult>()
        .typ::<crate::workspace_search::types::WorkspaceReplacePreviewFile>()
        .typ::<crate::workspace_search::types::WorkspaceReplacePreviewResult>()
        .typ::<crate::workspace_search::types::WorkspaceReplaceApplyFileResult>()
        .typ::<crate::workspace_search::types::WorkspaceReplaceApplyResult>()
        // @同事转发（collab）
        .typ::<crate::collab::share::types::ShareCreateRequest>()
        .typ::<crate::collab::share::types::ShareReplyRequest>()
        .typ::<crate::collab::share::types::ShareListRequest>()
        .typ::<crate::collab::share::agent_request::ShareAgentRequestStatusRequest>()
        .typ::<crate::collab::share::types::ShareSummaryRequest>()
        .typ::<crate::collab::share::types::ShareIntakeRequest>()
        .typ::<crate::collab::share::views::ShareDetail>()
        .typ::<crate::collab::share::views::SharePage>()
        .typ::<crate::issues::intake::types::TriggerRef>()
        // 用户主题事件 payload 与文件关联打开请求（0.4.6）
        .typ::<crate::theme::report::ThemeChangedPayload>()
        .typ::<crate::theme::report::ThemeImportProgress>()
        .typ::<crate::commands::file_open::OpenRequest>();
    let builder = crate::task_sched::thread::register_specta_types(builder);
    let builder = crate::credentials::register_specta_types(builder);
    let builder = crate::team_sync::register_specta_types(builder);
    let builder = crate::commands::archive::register_specta_types(builder);
    let builder = ext_sources::register_specta_types(builder); // 本地 CLI 与外部来源（0.4.7）

    // specta 对 `u64` / `i64` 默认 `BigIntExportBehavior::Fail`（避免跨语言精度丢失），但 Tauri IPC
    // 实际走 JSON，`total_bytes` / `file_count` / `conversations_count` / `msg_count` 等字段前端一律
    // 消费为 `number`。为保持 wire shape 与 Phase 2a 前一致、**不**引入 `bigint`，显式声明 `Number`
    // 策略；若未来某字段单值可能 > 2^53，再独立切片评估。
    let ts = Typescript::default().bigint(BigIntExportBehavior::Number);
    builder.export(ts, &output_path)?;
    postprocess::postprocess(&output_path)?;

    Ok(())
}
