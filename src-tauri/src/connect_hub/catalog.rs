//! 平台目录：中心里列哪些平台、各属哪一组、每项能力有没有适配器。
//!
//! 这是一张静态表。某个平台补上适配器后，把对应能力从 `planned` 挪到 `supported` 即可，
//! 界面上的「暂不支持」随之消失。没有适配器的平台（Linear）也列在这里，整张卡标「暂不支持」。
//! 微信、Webhook 两个渠道按用户 11-13 的决定不在中心里显示，所以不在表里。

use super::types::{
    ConnectCapabilityKind as Cap, ConnectCapabilitySupport, ConnectCategory, ConnectPlatformId,
};
use crate::forge::constants::{GITEE_PUBLIC_HOST, GITHUB_PUBLIC_HOST};
use crate::forge::types::ForgePlatform;
use crate::issues::platform::adapters::native_constants::{
    PLATFORM_FEISHU_PROJECT, PLATFORM_GITHUB,
};

/// gitlab.com；代码托管模块按主机拼 API 地址，没有单独的常量。
pub const GITLAB_PUBLIC_HOST: &str = "gitlab.com";

/// 目录里的一个平台。
pub struct CatalogEntry {
    pub platform: ConnectPlatformId,
    pub category: ConnectCategory,
    /// 支持连接自建服务器。
    pub self_hosted: bool,
    /// 已有适配器的能力。
    pub supported: &'static [Cap],
    /// 列出来但还没有适配器的能力（界面标「暂不支持」）。
    pub planned: &'static [Cap],
    /// 任务侧对应的平台规格表行（`issues::platform`）：任务侧投影与版本开关按它查。
    /// 没有任务侧内容的平台为 `None`。
    pub task_source: Option<&'static str>,
}

impl CatalogEntry {
    pub fn supports(&self, kind: Cap) -> bool {
        self.supported.contains(&kind)
    }

    /// 这个平台列出的全部能力：先已支持的，再暂不支持的。
    pub fn kinds(&self) -> impl Iterator<Item = Cap> + '_ {
        self.supported.iter().chain(self.planned).copied()
    }

    pub fn support(&self) -> Vec<ConnectCapabilitySupport> {
        self.kinds()
            .map(|kind| ConnectCapabilitySupport {
                kind,
                supported: self.supports(kind),
            })
            .collect()
    }
}

const fn im(platform: ConnectPlatformId, supported: &'static [Cap]) -> CatalogEntry {
    CatalogEntry {
        platform,
        category: ConnectCategory::Im,
        self_hosted: false,
        supported,
        planned: &[],
        task_source: None,
    }
}

const MESSAGING: &[Cap] = &[Cap::Messaging];

/// 全部平台，按总览页的展示顺序。
pub const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        platform: ConnectPlatformId::Github,
        category: ConnectCategory::Forge,
        self_hosted: true,
        supported: &[Cap::Repository, Cap::Ci, Cap::IssueSync, Cap::IssueIntake],
        planned: &[],
        task_source: Some(PLATFORM_GITHUB),
    },
    CatalogEntry {
        platform: ConnectPlatformId::Gitlab,
        category: ConnectCategory::Forge,
        self_hosted: true,
        supported: &[Cap::Repository, Cap::Ci],
        planned: &[Cap::IssueSync, Cap::IssueIntake],
        task_source: Some("gitlab_issue"),
    },
    CatalogEntry {
        platform: ConnectPlatformId::Gitee,
        category: ConnectCategory::Forge,
        self_hosted: true,
        supported: &[Cap::Repository],
        planned: &[Cap::Ci, Cap::IssueSync, Cap::IssueIntake],
        task_source: None,
    },
    CatalogEntry {
        platform: ConnectPlatformId::FeishuProject,
        category: ConnectCategory::Tracker,
        self_hosted: false,
        supported: &[Cap::IssueSync],
        planned: &[],
        task_source: Some(PLATFORM_FEISHU_PROJECT),
    },
    CatalogEntry {
        platform: ConnectPlatformId::Linear,
        category: ConnectCategory::Tracker,
        self_hosted: false,
        supported: &[],
        planned: &[Cap::IssueSync, Cap::IssueIntake],
        task_source: Some("linear_issue"),
    },
    // 飞书的消息机器人同时是「派任务进来」的飞书接收方。
    CatalogEntry {
        task_source: Some("feishu"),
        ..im(ConnectPlatformId::Lark, &[Cap::Messaging, Cap::IssueIntake])
    },
    im(ConnectPlatformId::Dingtalk, MESSAGING),
    im(ConnectPlatformId::Wecom, MESSAGING),
    im(ConnectPlatformId::Slack, MESSAGING),
    im(ConnectPlatformId::Discord, MESSAGING),
    im(ConnectPlatformId::Telegram, MESSAGING),
    im(ConnectPlatformId::Qq, MESSAGING),
];

/// 代码托管平台在中心里的标识。
pub fn forge_platform_id(platform: ForgePlatform) -> ConnectPlatformId {
    match platform {
        ForgePlatform::Github => ConnectPlatformId::Github,
        ForgePlatform::Gitlab => ConnectPlatformId::Gitlab,
        ForgePlatform::Gitee => ConnectPlatformId::Gitee,
    }
}

/// 代码托管平台的官方主机。
pub fn official_host(platform: ForgePlatform) -> &'static str {
    match platform {
        ForgePlatform::Github => GITHUB_PUBLIC_HOST,
        ForgePlatform::Gitlab => GITLAB_PUBLIC_HOST,
        ForgePlatform::Gitee => GITEE_PUBLIC_HOST,
    }
}

/// `host` 是不是该平台的官方主机（忽略大小写和首尾空白）。
pub fn is_official_host(platform: ForgePlatform, host: &str) -> bool {
    host.trim().eq_ignore_ascii_case(official_host(platform))
}
