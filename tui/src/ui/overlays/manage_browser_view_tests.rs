//! 「浏览器」页签的画法：账号行带已验证 / 未验证，表单里的密码只画圆点、明文不上屏。

use ratatui::text::Line;

use super::super::manage_views::view_lines;
use crate::i18n::t;
use crate::manage::browser::FIELD_PASSWORD;
use crate::manage::browser::{BrowserView, CredentialForm, Section, Sub};
use crate::manage::{ManagePanel, Tab, View};
use crate::protocol::browser::{AgentSettings, Credential};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};
const WIDTH: usize = 100;
const SECRET: &str = "hunter2-plain";

fn text(lines: &[Line<'static>]) -> String {
    lines
        .iter()
        .map(|line| {
            line.spans
                .iter()
                .map(|s| s.content.as_ref())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn panel(view: BrowserView) -> ManagePanel {
    let mut panel = ManagePanel::new(Tab::Browser, Vec::new(), false);
    panel.view = View::Browser(Box::new(view));
    panel
}

#[test]
fn list_shows_accounts_and_settings() {
    let view = BrowserView {
        vault: Section::Ready(vec![Credential {
            id: "c1".to_owned(),
            domain: "a.example".to_owned(),
            username: "alice".to_owned(),
            verified: true,
        }]),
        settings: Section::Ready(AgentSettings {
            login_mode: "ask".to_owned(),
            remembered_sites: 3,
            backend: "edge_cdp".to_owned(),
            active_sessions: 2,
        }),
        ..BrowserView::default()
    };
    let (lines, _) = view_lines(&THEME, &panel(view), WIDTH).expect("子视图");
    let shown = text(&lines);
    assert!(shown.contains("a.example"));
    assert!(shown.contains("alice"));
    assert!(shown.contains(&t("tui:manage.browser.verified")));
    assert!(shown.contains(&t("tui:manage.browser.loginMode.ask")));
    assert!(shown.contains(&t("tui:manage.browser.backendName.edge_cdp")));
    assert!(shown.contains(&t("tui:manage.tab.browser")));
}

#[test]
fn form_masks_the_password() {
    let mut form = CredentialForm::new();
    form.domain = "a.example".to_owned();
    form.username = "alice".to_owned();
    form.field = FIELD_PASSWORD;
    form.password.push_str(SECRET);
    let view = BrowserView {
        vault: Section::Ready(Vec::new()),
        sub: Sub::Form(Box::new(form)),
        ..BrowserView::default()
    };
    let (lines, focus) = view_lines(&THEME, &panel(view), WIDTH).expect("子视图");
    let shown = text(&lines);
    assert!(!shown.contains(SECRET));
    let dots = THEME.glyphs().dot.repeat(SECRET.chars().count());
    assert!(text(&lines[focus..=focus]).contains(&dots));
}
