//! Skill 合集（批量安装 / 整组启停 / 整组卸载）的行为常量（契约 §3）。

/// 行为 #5：新装合集的成员全部启用。
pub const NEW_BUNDLE_MEMBERS_ENABLED: bool = true;
/// 合集名去首尾空白后的最大字符数。
pub const MAX_BUNDLE_NAME_CHARS: usize = 80;
/// 单次批量提交的候选上限（与安装来源的文件数上限相互独立）。
pub const MAX_BATCH_CANDIDATES: usize = 200;

/// `skills_registry_changed.reason`：批量安装 / 合集启停 / 合集卸载。
pub const REASON_INSTALL_BATCH: &str = "install_batch";
pub const REASON_BUNDLE_ENABLED: &str = "bundle_enabled";
pub const REASON_BUNDLE_UNINSTALL: &str = "bundle_uninstall";
/// 手动维护合集（新建 / 并入 / 改名 / 移出 / 解散）：只改分组，Skill 本身不动。
pub const REASON_BUNDLE_UPDATED: &str = "bundle_updated";

/// 手动合集（`kind=manual`）的 `source_type`；没有安装来源，`source_ref` 为空。
pub const MANUAL_BUNDLE_SOURCE_TYPE: &str = "manual";

/// 整组卸载时只移出合集、绝不删除的 `skill_registry.source`。任何来源都能归进手动合集
/// （只做归类，用户 11-18），但这些来源的去留归各自通道：内置、插件携带（跟随插件生命周期）、
/// 企业下行安装（本机没有目录），以及市场 / 第三方（单个卸载走各自通道、有通道侧状态）。
pub const BUNDLE_UNINSTALL_KEEP_SOURCES: &[&str] = &[
    "builtin",
    "plugin",
    "enterprise_managed",
    "marketplace",
    "thirdparty",
];

/// 整组启停跳过的来源：企业下行安装的启用状态由企业安装记录决定（单卡上也没有开关）。
pub const BUNDLE_TOGGLE_SKIPPED_SOURCES: &[&str] = &["enterprise_managed"];

/// 安装后写回的来源（与单个 commit 一致，契约 §1「成员的 source 仍写 upload」）。
pub const INSTALLED_SOURCE: &str = "upload";

/// 远程来源（仓库 / 归档）建合集时的 `kind`；本地目录在已知 CLI 目录下为 cli，其余为 directory。
pub const REMOTE_SOURCE_TYPES: &[&str] = &["github_repo", "https_archive"];
