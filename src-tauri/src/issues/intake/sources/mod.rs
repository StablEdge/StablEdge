//! 来源客户端：GitHub（issue / 评论 / PR 读取与发评论）。飞书派任务走远端控制渠道
//! （`super::channel_hook` / `super::channel_reply`），不在这里。
//! 只负责把来源数据翻成 [`super::types::ExternalTrigger`] 与发回复，准入判断不在这里。
//!
//! 出站：只走 https（`http://` 仅测试注入的本地 mock 放行），令牌只在请求头里，错误与日志不带令牌。

pub mod constants;
pub mod github;
pub mod github_parse;

/// 各来源的 API 基址；生产取常量，测试注入本地 mock。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoints {
    pub github: String,
    /// 只给测试的本地 mock 用：放行 `http://`。
    pub allow_insecure_http: bool,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            github: constants::GITHUB_API_BASE.to_owned(),
            allow_insecure_http: false,
        }
    }
}

/// 一次拉取的结果：触发 + 本次看到的最大外部时间（毫秒，用来推进游标）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Pulled {
    pub triggers: Vec<super::types::ExternalTrigger>,
    pub high_water_ms: Option<i64>,
}

impl Pulled {
    pub fn see(&mut self, at: i64) {
        self.high_water_ms = Some(self.high_water_ms.map_or(at, |hw| hw.max(at)));
    }
}

/// RFC 3339 时间 → 毫秒；解析不了返回 `None`。
pub fn parse_time_ms(raw: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|t| t.timestamp_millis())
}

/// 毫秒 → RFC 3339（UTC，秒精度），给 GitHub `since` 用。
pub fn format_time_ms(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}
