//! `/settings` 的静态清单：按图形版设置的分组排（`src/features/settings/navigation.ts`），再加左栏与账号菜单里的
//! 几项，说明每一项在终端里怎么办（能用 `/settings <组>` 改的标 [`How::Edit`]）。名字与「去哪改」都存语言键。
//!
//! 覆盖《纯终端版 × 图形版入口对照》的新 C 类 N1–N21，以及裁减审计表里已有的 C 类行。
//! 标 [`How::Agent`] 的项（技能安装）**没有实测**，文案只说「可以试着」。
//! 待办、派发白名单、消息中心里的问题表在终端里有命令（支 7b），记忆与项目规则有 `/memory`、`/rules`（支8b），
//! 其余仍在图形版。

use crate::settings_edit::Section;

/// 可写组的通用说法（带 `commands`）。
const EDIT: &str = "tui:settings.how.edit";

/// 在终端里怎么办。
pub(super) enum How {
    /// 在图形版里改。
    Gui,
    /// 终端里没有入口；可以试着在对话里让 Agent 代办（未实测），或在图形版里改。
    Agent,
    /// 终端里只有这几条命令能做一部分，其余在图形版里改。
    Partly(&'static [&'static str]),
    /// 专门的一句（语言键）。
    Note(&'static str),
    /// 终端里用 `/settings <section>`（再加 `also` 里的命令）改，说法是 `note`（带 `commands`）；
    /// 宿主没开放这一组（老宿主）时按 `otherwise` 说。
    Edit {
        section: Section,
        also: &'static [&'static str],
        note: &'static str,
        otherwise: &'static How,
    },
}

pub(super) struct Entry {
    /// 名字的语言键。
    pub name: &'static str,
    pub how: How,
}

pub(super) struct Group {
    /// 分组标题的语言键。
    pub title: &'static str,
    pub entries: &'static [Entry],
}

#[rustfmt::skip]
pub(super) const GROUPS: &[Group] = &[
    Group { title: "tui:settings.group.general", entries: &[
        Entry { name: "tui:settings.item.language", how: How::Note("tui:settings.how.language") },
    ] },
    Group { title: "tui:settings.group.projects", entries: &[
        Entry { name: "tui:settings.item.threadManage", how: How::Gui },                     // N2
        Entry { name: "tui:settings.item.projectManage", how: How::Partly(&["/project", "/workspaces", "/open"]) }, // N3
        Entry { name: "tui:settings.item.archived", how: How::Partly(&["/archived", "/archive"]) }, // N4
        Entry { name: "tui:settings.item.search", how: How::Partly(&["/search"]) },          // N5
        Entry { name: "tui:settings.item.remoteProjects", how: How::Partly(&["/ssh", "/project remote"]) }, // C9
    ] },
    Group { title: "tui:settings.group.agent", entries: &[
        Entry { name: "tui:settings.item.roleModels", how: How::Edit {                       // N7
            section: Section::Models, also: &["/model"], note: EDIT, otherwise: &How::Partly(&["/model"]) } },
        Entry { name: "tui:settings.item.safety", how: How::Edit {                           // N8
            section: Section::Safety, also: &[], note: "tui:settings.how.safety",
            otherwise: &How::Note("tui:settings.how.safetyReadOnly") } },
        Entry { name: "tui:settings.item.dispatchAllowlist", how: How::Partly(&["/allowlist"]) }, // C9
        Entry { name: "tui:settings.item.webResearch", how: How::Edit {                      // N9
            section: Section::WebResearch, also: &[], note: EDIT, otherwise: &How::Gui } },
        Entry { name: "tui:settings.item.runtime", how: How::Edit {                          // N10
            section: Section::Runtime, also: &["/mode complex"], note: EDIT,
            otherwise: &How::Partly(&["/mode complex"]) } },
        Entry { name: "tui:settings.item.subagentWorkspace", how: How::Edit {                // N11
            section: Section::SubagentWs, also: &[], note: EDIT, otherwise: &How::Gui } },
    ] },
    Group { title: "tui:settings.group.memory", entries: &[
        Entry { name: "tui:settings.item.memory", how: How::Partly(&["/memory"]) },          // C9
        Entry { name: "tui:settings.item.projectRules", how: How::Partly(&["/rules"]) },     // C9
        Entry { name: "tui:settings.item.promptSupplement", how: How::Edit {                 // N12
            section: Section::PromptSupplement, also: &[], note: EDIT, otherwise: &How::Gui } },
    ] },
    Group { title: "tui:settings.group.browser", entries: &[
        Entry { name: "tui:settings.item.browserIdentity", how: How::Gui },                  // C1、S3
    ] },
    Group { title: "tui:settings.group.connect", entries: &[
        Entry { name: "tui:settings.item.connectHub", how: How::Gui },                       // C9
        Entry { name: "tui:settings.item.forgeAccounts", how: How::Partly(&["/forge", "/forge-login", "/forge-token"]) }, // S7、支10b
        Entry { name: "tui:settings.item.secretEnv", how: How::Gui },                        // C9、S3
        Entry { name: "tui:settings.item.remoteControl", how: How::Partly(&["/connect channels", "/im"]) }, // R8、C9
    ] },
    Group { title: "tui:settings.group.data", entries: &[
        Entry { name: "tui:settings.item.storageUsage", how: How::Partly(&["/storage usage"]) }, // N13
        Entry { name: "tui:settings.item.locations", how: How::Partly(&["/storage locations", "/storage migrate"]) }, // N14
        Entry { name: "tui:settings.item.cleanup", how: How::Partly(&["/storage cleanup", "/storage retention", "/storage budget"]) }, // N15
        Entry { name: "tui:settings.item.dataRecovery", how: How::Gui },                     // N16
        Entry { name: "tui:settings.item.resetData", how: How::Gui },                        // N17
    ] },
    Group { title: "tui:settings.group.system", entries: &[
        Entry { name: "tui:settings.item.defaultTerminal", how: How::Note("tui:settings.how.defaultShell") }, // N18、支10b
        Entry { name: "tui:settings.item.plugins", how: How::Gui },                          // S6、R4
        Entry { name: "tui:settings.item.autostart", how: How::Note("tui:settings.how.autostart") }, // N22，按 Q-270（用户已定）
    ] },
    Group { title: "tui:settings.group.advanced", entries: &[
        Entry { name: "tui:settings.item.diagnostics", how: How::Note("tui:settings.how.diag") }, // N19
        Entry { name: "tui:settings.item.sandboxNetwork", how: How::Partly(&["/sandbox-net"]) }, // C9
        Entry { name: "tui:settings.item.pluginDev", how: How::Note("tui:settings.how.pluginDev") }, // N20、支10b
    ] },
    Group { title: "tui:settings.group.about", entries: &[
        Entry { name: "tui:settings.item.releaseNotes", how: How::Partly(&["/changelog"]) }, // N21
    ] },
    Group { title: "tui:settings.group.elsewhere", entries: &[
        Entry { name: "tui:settings.item.knowledgeBase", how: How::Partly(&["/kb"]) },      // N1
        Entry { name: "tui:settings.item.capabilities", how: How::Gui },                     // S6
        Entry { name: "tui:settings.item.skillInstall", how: How::Agent },                   // S6
        Entry { name: "tui:settings.item.automation", how: How::Partly(&["/tasks"]) },       // C3、D7
        Entry { name: "tui:settings.item.issues", how: How::Partly(&["/issues"]) },          // C9
        Entry { name: "tui:settings.item.taskMode", how: How::Partly(&["/mode task"]) },     // S1
        Entry { name: "tui:settings.item.office", how: How::Partly(&["/office", "/team"]) },  // S1-O、C9-team
        Entry { name: "tui:settings.item.messageCenter", how: How::Partly(&["/questions"]) }, // C5、C9、R6
        Entry { name: "tui:settings.item.quota", how: How::Note("tui:settings.how.quota") }, // N6
        Entry { name: "tui:settings.item.joinCompany", how: How::Note("tui:settings.how.joinCompany") }, // S5
        Entry { name: "tui:settings.item.changePassword", how: How::Gui },                   // S4
    ] },
];
