//! 反爬拦截页识别与升级策略。
//!
//! headless 指纹（UA 的 `Headless` 已抹掉，但 `navigator.webdriver`、缺少 GPU 等仍可被
//! Cloudflare / Akamai 类方案识别）会把页面卡在「Just a moment…」拦截页。策略：
//!
//! 1. 每次导航后探测标题 + 正文前若干字符，命中拦截特征即计一次；
//! 2. 同一主机连续命中 [`ESCALATE_AFTER`] 次 → 该主机「黏住」为需要真实窗口，
//!    进程以 [`EdgeMode::WindowedOffscreen`] 重启（真实 GPU / 窗口，摆在屏幕外并从任务栏
//!    隐藏），重新导航；
//! 3. 黏住的主机在整个应用生命周期内直接以真实窗口模式打开，不再走 headless 试探。
//!
//! 只做检测与升级，不做任何验证码破解；升级后仍被拦截的，原样把页面文本交给 agent。

use super::process::EdgeMode;
use std::collections::{HashMap, HashSet};

/// 同一主机连续命中多少次后升级为真实窗口。
pub const ESCALATE_AFTER: u32 = 2;
/// 正文探测取前多少字符。
pub const PROBE_TEXT_CHARS: usize = 1500;

/// 拦截页标题特征（小写比较）。
const TITLE_MARKERS: &[&str] = &[
    "just a moment",
    "attention required",
    "access denied",
    "verify you are human",
    "are you a robot",
    "security check",
    "checking your browser",
    "pardon our interruption",
    "captcha",
    "请稍候",
    "请稍等",
    "安全验证",
    "人机验证",
    "访问验证",
    "验证您是真人",
    "拒绝访问",
];

/// 正文特征（小写比较）。要求比标题更具体，避免误伤普通页面里的「验证」字样。
const BODY_MARKERS: &[&str] = &[
    "checking if the site connection is secure",
    "verify you are human by completing the action below",
    "enable javascript and cookies to continue",
    "performance & security by cloudflare",
    "cf-chl",
    "challenge-platform",
    "ray id:",
    "reference #18.",
    "the owner of this website has banned",
    "请完成以下验证以继续访问",
    "正在检查您的浏览器",
    "请开启 javascript 并刷新",
    "滑动验证",
    "拖动滑块",
];

/// 常见「二级公共后缀」：出现在这些后缀下时可注册域名取末三段（`shop.example.co.uk`
/// → `example.co.uk`）。不引入 PSL 依赖，只覆盖高频项。
const SECOND_LEVEL_SUFFIXES: &[&str] = &[
    "co.uk", "org.uk", "ac.uk", "gov.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
    "com.hk", "com.tw", "co.jp", "ne.jp", "or.jp", "co.kr", "com.au", "net.au", "org.au", "com.br",
    "com.sg", "com.my", "co.in", "co.za", "com.mx", "com.ar", "com.tr", "co.nz",
];

/// 把主机名归一到「可注册域名」近似：IP / 单段主机原样返回；`co.uk` 类后缀取末三段，
/// 其余取末两段。反爬命中计数与黏住均以此为键，使 `www.` / `m.` / `login.` 子域共享判定。
pub fn registrable_domain(host: &str) -> String {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.parse::<std::net::IpAddr>().is_ok() {
        return host;
    }
    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    if labels.len() <= 2 {
        return labels.join(".");
    }
    let last_two = labels[labels.len() - 2..].join(".");
    let take = if SECOND_LEVEL_SUFFIXES.contains(&last_two.as_str()) {
        3
    } else {
        2
    };
    labels[labels.len() - take.min(labels.len())..].join(".")
}

/// 探测脚本：返回 `{ title, text }`。
pub fn challenge_probe_script() -> String {
    format!(
        r#"(() => ({{
  title: String(document.title || ""),
  text: String((document.body && document.body.innerText) || "").slice(0, {PROBE_TEXT_CHARS})
}}))()"#
    )
}

/// 根据标题 + 正文判定是否为反爬拦截页。
pub fn is_challenge_page(title: &str, body_text: &str) -> bool {
    let title = title.to_lowercase();
    if TITLE_MARKERS.iter().any(|m| title.contains(m)) {
        return true;
    }
    let body = body_text.to_lowercase();
    BODY_MARKERS.iter().any(|m| body.contains(m))
}

/// 反爬升级簿记（后端级，跨 thread 共享「黏住」结果）。所有 `host` 参数在内部先经
/// [`registrable_domain`] 归一。
#[derive(Debug, Default)]
pub struct AntibotTracker {
    /// (thread, 可注册域名) → 连续命中次数。
    hits: HashMap<(String, String), u32>,
    /// 已判定需要真实窗口的可注册域名。
    sticky_hosts: HashSet<String>,
}

/// 一次探测后的决策。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// 未命中拦截页。
    Clear,
    /// 命中但未到阈值（或已经是真实窗口模式）：继续，返回累计次数。
    Blocked { hits: u32 },
    /// 命中且需升级：以真实窗口模式重启。
    Escalate { hits: u32 },
}

impl AntibotTracker {
    /// 记录一次探测结果并给出决策。
    pub fn observe(
        &mut self,
        thread_id: &str,
        host: &str,
        current_mode: EdgeMode,
        challenged: bool,
    ) -> Verdict {
        let domain = registrable_domain(host);
        let key = (thread_id.to_string(), domain.clone());
        if !challenged {
            self.hits.remove(&key);
            return Verdict::Clear;
        }
        let hits = self.hits.entry(key).or_insert(0);
        *hits += 1;
        let hits = *hits;
        if current_mode == EdgeMode::WindowedOffscreen {
            return Verdict::Blocked { hits };
        }
        // 藏不住窗口的平台（macOS）不升级：升级等于弹窗抢焦点，见
        // [`super::process::OFFSCREEN_WINDOW_SUPPORTED`]。
        if !super::process::OFFSCREEN_WINDOW_SUPPORTED {
            return Verdict::Blocked { hits };
        }
        if hits >= ESCALATE_AFTER || self.sticky_hosts.contains(&domain) {
            self.sticky_hosts.insert(domain);
            Verdict::Escalate { hits }
        } else {
            Verdict::Blocked { hits }
        }
    }

    /// 主机（所属可注册域名）是否已黏住为真实窗口模式。
    pub fn is_sticky(&self, host: &str) -> bool {
        self.sticky_hosts.contains(&registrable_domain(host))
    }

    /// 新会话应采用的模式：目标主机黏住则直接真实窗口。
    ///
    /// 藏不住窗口的平台上恒为 headless（`observe` 也不会把主机黏住）。
    pub fn preferred_mode(&self, host: Option<&str>) -> EdgeMode {
        match host {
            Some(h) if super::process::OFFSCREEN_WINDOW_SUPPORTED && self.is_sticky(h) => {
                EdgeMode::WindowedOffscreen
            }
            _ => EdgeMode::Headless,
        }
    }

    /// 清掉某 thread 的计数（会话关闭时）。
    pub fn forget_thread(&mut self, thread_id: &str) {
        self.hits.retain(|(t, _), _| t != thread_id);
    }
}

/// 命中拦截页但还没升级时给 agent 的提示（按当前进程模式区分下一步）。
pub fn blocked_notice(host: &str, hits: u32, mode: EdgeMode) -> String {
    match mode {
        EdgeMode::Headless => format!(
            "{host} 返回了反爬验证页（第 {hits} 次）。可等待几秒后用 text 重读；\
             若再次命中，Host 会自动切换为真实窗口模式重试。"
        ),
        EdgeMode::WindowedOffscreen => format!(
            "{host} 在真实窗口模式下仍返回反爬验证页（第 {hits} 次）。该站点可能需要人工完成验证，\
             请改用 fetch_page / 其它来源，或向用户说明。"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_common_challenge_pages() {
        assert!(is_challenge_page("Just a moment...", ""));
        assert!(is_challenge_page("请稍候…", ""));
        assert!(is_challenge_page(
            "Example",
            "Performance & security by Cloudflare Ray ID: abc"
        ));
        assert!(is_challenge_page("", "正在检查您的浏览器，请稍后"));
        assert!(!is_challenge_page(
            "Example Domain",
            "This domain is for use in examples."
        ));
        // 普通页面里出现「验证」不算。
        assert!(!is_challenge_page(
            "账户设置",
            "请验证邮箱后继续使用全部功能"
        ));
    }

    // 升级要靠「窗口能藏起来」，只在支持的平台上成立；macOS 的行为由
    // `never_escalates_when_windows_cannot_be_hidden` 覆盖。
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn escalates_after_threshold_and_sticks_host() {
        let mut t = AntibotTracker::default();
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::Headless, true),
            Verdict::Blocked { hits: 1 }
        );
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::Headless, true),
            Verdict::Escalate { hits: 2 }
        );
        assert!(t.is_sticky("a.com"));
        assert_eq!(t.preferred_mode(Some("a.com")), EdgeMode::WindowedOffscreen);
        assert_eq!(t.preferred_mode(Some("b.com")), EdgeMode::Headless);
        // 其它 thread 打同一主机：黏住后首次命中即升级。
        assert_eq!(
            t.observe("t2", "a.com", EdgeMode::Headless, true),
            Verdict::Escalate { hits: 1 }
        );
    }

    #[test]
    fn clear_resets_streak_and_windowed_never_escalates() {
        let mut t = AntibotTracker::default();
        t.observe("t1", "a.com", EdgeMode::Headless, true);
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::Headless, false),
            Verdict::Clear
        );
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::Headless, true),
            Verdict::Blocked { hits: 1 }
        );
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::WindowedOffscreen, true),
            Verdict::Blocked { hits: 2 }
        );
        t.forget_thread("t1");
        assert_eq!(
            t.observe("t1", "a.com", EdgeMode::Headless, true),
            Verdict::Blocked { hits: 1 }
        );
    }

    #[test]
    fn registrable_domain_approximation() {
        assert_eq!(registrable_domain("www.example.com"), "example.com");
        assert_eq!(registrable_domain("a.b.c.example.com"), "example.com");
        assert_eq!(registrable_domain("example.com"), "example.com");
        assert_eq!(registrable_domain("localhost"), "localhost");
        assert_eq!(registrable_domain("shop.example.co.uk"), "example.co.uk");
        assert_eq!(registrable_domain("m.taobao.com.cn"), "taobao.com.cn");
        assert_eq!(registrable_domain("127.0.0.1"), "127.0.0.1");
        assert_eq!(registrable_domain("Example.COM."), "example.com");
    }

    /// macOS：连续命中也只计数，绝不升级成真实窗口——否则会当着用户弹一扇浏览器窗口。
    #[cfg(target_os = "macos")]
    #[test]
    fn never_escalates_when_windows_cannot_be_hidden() {
        const { assert!(!super::super::process::OFFSCREEN_WINDOW_SUPPORTED) };
        let mut t = AntibotTracker::default();
        for hits in 1..=(ESCALATE_AFTER + 2) {
            assert_eq!(
                t.observe("t1", "a.com", EdgeMode::Headless, true),
                Verdict::Blocked { hits }
            );
        }
        assert!(!t.is_sticky("a.com"));
        assert_eq!(t.preferred_mode(Some("a.com")), EdgeMode::Headless);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn sticky_is_shared_across_subdomains() {
        let mut t = AntibotTracker::default();
        t.observe("t1", "www.shop.example", EdgeMode::Headless, true);
        assert_eq!(
            t.observe("t1", "login.shop.example", EdgeMode::Headless, true),
            Verdict::Escalate { hits: 2 }
        );
        assert!(t.is_sticky("m.shop.example"));
        assert_eq!(
            t.preferred_mode(Some("api.shop.example")),
            EdgeMode::WindowedOffscreen
        );
    }

    #[test]
    fn probe_script_is_bounded() {
        let s = challenge_probe_script();
        assert!(s.contains("document.title"));
        assert!(s.contains(&PROBE_TEXT_CHARS.to_string()));
    }
}
