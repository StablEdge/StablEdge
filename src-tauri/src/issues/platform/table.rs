//! 平台规格表（0.4.7 §4.2）。接入新平台只在这里加一行（+ 适配器 + i18n + 图标），业务代码不动。
//!
//! 前三行（`github`、`feishu`、`feishu_project`）是已有的内置来源，数值与改造前的散落常量逐项
//! 对齐（准入表 `intake::constants`、同步表 `sync::constants`），内置行为不变。其余行是 0.4.7
//! 新接的外部平台：只有表数据，适配器在 P2～P12 落地之前一律不可用（失败即关闭）。

use super::adapters::native_constants as sc;
use super::spec::*;
use crate::issues::intake::constants::FEISHU_TEAM_ONLY;
use crate::issues::tier::Tier;

/// 内置来源与外部来源共用的界面 i18n 前缀：键为 `<前缀>.<id>`。
pub const SOURCE_I18N_PREFIX: &str = "issues.intake.source";
/// 筛选条里没有专门分组的平台归到这一组（前端同名键兜底）。
pub const EXTERNAL_TAG_GROUP: &str = "external";

/// 外部平台的声明文件目录（P4 的 CLI / MCP 适配器按 `<目录>/<id>.json` 读）。
/// 格式见 `specs/README.md`，内容经 `specs::SPEC_SOURCES` 编译进宿主（0.4.7 P4）。表测试校验各行的
/// `spec_file` 都在这个目录下。
#[cfg_attr(not(test), allow(dead_code))]
pub(super) const SPEC_DIR: &str = "issues/platform/specs";

const NO_OPTIONS: &[&str] = &[];

const TASK_WRITEBACK: WritebackCaps = WritebackCaps {
    comment: true,
    complete: true,
    reopen: true,
    transition: false,
    decide: false,
};
const TRACKER_WRITEBACK: WritebackCaps = WritebackCaps {
    comment: true,
    complete: true,
    reopen: true,
    transition: true,
    decide: false,
};
const APPROVAL_WRITEBACK: WritebackCaps = WritebackCaps {
    comment: true,
    complete: false,
    reopen: false,
    transition: false,
    decide: true,
};
/// 只回写评论：完成、重开、流转、审批决定一律不支持（内置来源与「待我审查」这类来源共用）。
pub const COMMENT_ONLY_WRITEBACK: WritebackCaps = WritebackCaps {
    comment: true,
    ..WritebackCaps::NONE
};

/// 新接外部平台的准入默认值：不要求 @（指派即定向），档位封顶本机修改。
const EXTERNAL_INTAKE: IntakeRule = IntakeRule {
    requires_directed: false,
    default_tier: Tier::LocalEdit,
    actor_readable: false,
    default_allow: true,
};

const fn ui(tag_group: &'static str, tone: &'static str, icon_ref: &'static str) -> UiSpec {
    UiSpec {
        tag_group,
        tone,
        icon_ref,
        i18n_prefix: SOURCE_I18N_PREFIX,
    }
}

/// 只选绑定目标、没有额外选项的平台（多数平台）。
const fn plain_binding(target_kind: TargetKind) -> BindingSpec {
    BindingSpec {
        target_kind,
        binding_options: NO_OPTIONS,
        token_option: None,
    }
}

pub static PLATFORM_SPECS: &[PlatformSpec] = &[
    // ---- 内置来源 ----
    PlatformSpec {
        id: sc::PLATFORM_GITHUB,
        category: PlatformCategory::Forge,
        object_kind: ObjectKind::Issue,
        credential: Credential::ForgeAccount {
            vault_fields: sc::GITHUB_CREDENTIAL_FIELDS,
        },
        edition: EditionGate::All, // 接单只用代码托管账号，Me 档也可用（只是没有镜像同步）
        binding: plain_binding(TargetKind::Repo),
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: COMMENT_ONLY_WRITEBACK,
        },
        intake: IntakeRule {
            requires_directed: true,
            default_tier: Tier::Commit,
            actor_readable: true,
            default_allow: false,
        },
        sync: Some(SyncSpec {
            poll_interval_ms: sc::POLL_INTERVAL_MS,
            cursor: Cursor::Time,
            conflict: Conflict::LocalWins,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Native {
            mirror: Some(NativeMirror {
                api_base: sc::GITHUB_API_BASE,
                #[cfg(not(feature = "me"))]
                build: super::adapters::native::github_mirror,
            }),
        },
        ui: ui("github", "neutral", "brand:github"),
        origin: Origin {
            origin_platform: "github",
            origin_kind: "issue",
            link_kind: Some(LinkKind {
                marker: "/pull/",
                kind: "pr",
            }),
        },
    },
    PlatformSpec {
        id: "feishu",
        category: PlatformCategory::Im,
        object_kind: ObjectKind::Task,
        credential: Credential::ChannelAccount,
        edition: EditionGate::team_only_if(FEISHU_TEAM_ONLY),
        binding: plain_binding(TargetKind::Chat),
        caps: Caps {
            mirror: false,
            pull_intake: false,
            channel_intake: true,
            writeback: COMMENT_ONLY_WRITEBACK,
        },
        intake: IntakeRule {
            requires_directed: true,
            default_tier: Tier::LocalEdit,
            actor_readable: false,
            default_allow: false,
        },
        sync: None,
        link: LinkScheme::Internal,
        adapter: Adapter::Native { mirror: None },
        ui: ui("feishu", "info", "channel:lark"),
        origin: Origin {
            origin_platform: "feishu",
            origin_kind: "im",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: sc::PLATFORM_FEISHU_PROJECT,
        category: PlatformCategory::Tracker,
        object_kind: ObjectKind::Task,
        credential: Credential::Vault {
            fields: sc::FEISHU_PROJECT_CREDENTIAL_FIELDS,
            plain_fields: &[sc::FIELD_PLUGIN_ID, sc::FIELD_USER_KEY],
        },
        edition: EditionGate::TeamOnly,
        binding: BindingSpec {
            target_kind: TargetKind::Project,
            binding_options: &[sc::OPTION_WORK_ITEM_TYPE],
            token_option: Some(TokenOptionSpec {
                key: sc::OPTION_PLUGIN_TOKEN_TYPE,
                dev_value: sc::OPTION_TOKEN_VIRTUAL,
            }),
        },
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: COMMENT_ONLY_WRITEBACK,
        },
        // 没有 @ 的概念（「指派给我」只决定强度）；进不进待接入靠白名单（默认空 = 不进）。
        intake: IntakeRule {
            requires_directed: false,
            default_tier: Tier::LocalEdit,
            actor_readable: false,
            default_allow: false,
        },
        sync: Some(SyncSpec {
            poll_interval_ms: sc::POLL_INTERVAL_MS,
            cursor: Cursor::Time,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Native {
            mirror: Some(NativeMirror {
                api_base: sc::FEISHU_PROJECT_API_BASE,
                #[cfg(not(feature = "me"))]
                build: super::adapters::native::feishu_project_mirror,
            }),
        },
        ui: ui("feishu", "info", "channel:lark"),
        origin: Origin {
            origin_platform: "feishu",
            origin_kind: "project",
            link_kind: None,
        },
    },
    // ---- 0.4.7 新接的外部平台（P2～P12 落地适配器前不可用） ----
    PlatformSpec {
        id: "feishu_task",
        category: PlatformCategory::Tracker,
        object_kind: ObjectKind::Task,
        credential: Credential::CliManaged {
            catalog_id: "lark-cli",
        },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Me),
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: TASK_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 300_000,
            cursor: Cursor::Snapshot,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/feishu_task.json",
        },
        ui: ui("feishu", "info", "channel:lark"),
        origin: Origin {
            origin_platform: "feishu",
            origin_kind: "task",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: "feishu_approval",
        category: PlatformCategory::Approval,
        object_kind: ObjectKind::Approval,
        credential: Credential::CliManaged {
            catalog_id: "lark-cli",
        },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Me),
        // 审批不镜像（本机任务不建成审批单），只拉进来、回写同意 / 拒绝。待确认。
        caps: Caps {
            mirror: false,
            pull_intake: true,
            channel_intake: false,
            writeback: APPROVAL_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 180_000,
            cursor: Cursor::Snapshot,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/feishu_approval.json",
        },
        ui: ui("feishu", "info", "channel:lark"),
        origin: Origin {
            origin_platform: "feishu",
            origin_kind: "approval",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: "dingtalk_todo",
        category: PlatformCategory::Tracker,
        object_kind: ObjectKind::Task,
        credential: Credential::CliManaged { catalog_id: "dws" },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Me),
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: TASK_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 300_000,
            cursor: Cursor::Snapshot,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/dingtalk_todo.json",
        },
        ui: ui(EXTERNAL_TAG_GROUP, "neutral", "channel:dingtalk"),
        origin: Origin {
            origin_platform: "dingtalk",
            origin_kind: "task",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: "dingtalk_approval",
        category: PlatformCategory::Approval,
        object_kind: ObjectKind::Approval,
        credential: Credential::CliManaged { catalog_id: "dws" },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Me),
        caps: Caps {
            mirror: false,
            pull_intake: true,
            channel_intake: false,
            writeback: APPROVAL_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 180_000,
            cursor: Cursor::Snapshot,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/dingtalk_approval.json",
        },
        ui: ui(EXTERNAL_TAG_GROUP, "neutral", "channel:dingtalk"),
        origin: Origin {
            origin_platform: "dingtalk",
            origin_kind: "approval",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: "linear_issue",
        category: PlatformCategory::Tracker,
        object_kind: ObjectKind::Issue,
        credential: Credential::McpOAuth {
            catalog_id: "linear-mcp",
        },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Team),
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: TRACKER_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 600_000,
            cursor: Cursor::Time,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Mcp {
            spec_file: "issues/platform/specs/linear_issue.json",
        },
        ui: ui(EXTERNAL_TAG_GROUP, "neutral", "brand:linear"),
        origin: Origin {
            origin_platform: "linear",
            origin_kind: "issue",
            link_kind: None,
        },
    },
    PlatformSpec {
        id: "gitlab_issue",
        category: PlatformCategory::Forge,
        object_kind: ObjectKind::Issue,
        credential: Credential::CliManaged { catalog_id: "glab" },
        edition: EditionGate::All,
        // 规格拉的是「指派给我」的全局列表（不按项目绑定），绑定对象是「我」。
        binding: plain_binding(TargetKind::Me),
        caps: Caps {
            mirror: true,
            pull_intake: true,
            channel_intake: false,
            writeback: TRACKER_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 300_000,
            cursor: Cursor::Time,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/gitlab_issue.json",
        },
        ui: ui(EXTERNAL_TAG_GROUP, "neutral", "brand:gitlab"),
        origin: Origin {
            origin_platform: "gitlab",
            origin_kind: "issue",
            link_kind: None,
        },
    },
    // 待我审查的合并请求：只拉进来、只回写评论；批准 / 合并 / 关闭不从这里做（不镜像）。
    // 我已批准的单子由规格的 `pull_overlay`（已批准集合）标成已完成。
    PlatformSpec {
        id: "gitlab_mr",
        category: PlatformCategory::Forge,
        object_kind: ObjectKind::ChangeRequest,
        credential: Credential::CliManaged { catalog_id: "glab" },
        edition: EditionGate::All,
        binding: plain_binding(TargetKind::Me),
        caps: Caps {
            mirror: false,
            pull_intake: true,
            channel_intake: false,
            writeback: COMMENT_ONLY_WRITEBACK,
        },
        intake: EXTERNAL_INTAKE,
        sync: Some(SyncSpec {
            poll_interval_ms: 300_000,
            cursor: Cursor::Time,
            conflict: Conflict::HoldUntilPull,
        }),
        link: LinkScheme::Web,
        adapter: Adapter::Cli {
            spec_file: "issues/platform/specs/gitlab_mr.json",
        },
        ui: ui(EXTERNAL_TAG_GROUP, "neutral", "brand:gitlab"),
        origin: Origin {
            origin_platform: "gitlab",
            origin_kind: "merge_request",
            link_kind: None,
        },
    },
];
