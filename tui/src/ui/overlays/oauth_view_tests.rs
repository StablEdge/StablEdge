//! 授权浮层：地址按格切开、链接位置和屏幕上的字对得上、secret 不露明文、窗口很矮也不出界。

use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::layout::Size;
use ratatui::Terminal;

use super::oauth_qr::oauth_wants_qr;
use super::oauth_view::{chunks, oauth_panel};
use crate::oauth::{Credential, Domain, Flow, OAuthPanel, RunNote, RunStep, Stage};
use crate::protocol::oauth_login::{CallbackKind, Exec};
use crate::term::hyperlink::Link;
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

fn long_url() -> String {
    format!("https://auth.example/authorize?state={}", "s".repeat(150))
}

fn flow_panel() -> OAuthPanel {
    let mut panel = OAuthPanel::new(Domain::Plugin, "mail", "Mail", Stage::Starting);
    panel.start(Flow {
        domain: Domain::Plugin,
        flow_id: "f1".to_owned(),
        url: long_url(),
        user_code: None,
        expires_at: 0,
        browser_opened: false,
        manual_paste: true,
        qr_modules: None,
    });
    panel
}

fn render(panel: &OAuthPanel, w: u16, h: u16) -> (Buffer, Vec<Link>) {
    let mut term = Terminal::new(TestBackend::new(w, h)).expect("测试终端");
    let mut links = Vec::new();
    term.draw(|frame| {
        let area = frame.area();
        links = oauth_panel(frame, &THEME, panel, area);
    })
    .expect("画得出来");
    (term.backend().buffer().clone(), links)
}

fn row_text(buf: &Buffer, link: &Link) -> String {
    let width = u16::try_from(link.text.chars().count()).expect("短");
    (link.x..link.x + width)
        .map(|x| buf[(x, link.y)].symbol().to_owned())
        .collect()
}

fn screen(buf: &Buffer) -> String {
    let area = buf.area;
    (area.y..area.bottom())
        .flat_map(|y| (area.x..area.right()).map(move |x| (x, y)))
        .map(|p| buf[p].symbol().to_owned())
        .collect()
}

#[test]
fn chunks_cut_by_display_width() {
    assert_eq!(chunks("abcdef", 4), vec!["abcd", "ef"]);
    assert!(chunks("", 4).is_empty());
    assert_eq!(chunks("中文ab", 3), vec!["中", "文a", "b"]);
    assert_eq!(chunks("a\u{1b}b\nc", 10), vec!["abc"]);
    assert_eq!(chunks("ab", 0), vec!["a", "b"]);
}

#[test]
fn links_sit_on_the_url_rows() {
    let panel = flow_panel();
    let (buf, links) = render(&panel, 80, 30);
    assert!(links.len() > 1, "长地址折成几行");
    assert_eq!(
        links.iter().map(|l| l.text.as_str()).collect::<String>(),
        long_url()
    );
    for link in &links {
        assert_eq!(link.url, long_url());
        assert_eq!(row_text(&buf, link), link.text);
    }
    // 一行接一行，同一列起。
    assert!(links
        .windows(2)
        .all(|p| p[1].y == p[0].y + 1 && p[1].x == p[0].x));
}

#[test]
fn short_window_drops_links_below_the_panel() {
    let panel = flow_panel();
    for h in [3, 6] {
        let (buf, links) = render(&panel, 40, h);
        assert!(links.iter().all(|l| l.y < buf.area.bottom()));
    }
    let (_, links) = render(&panel, 4, 2);
    assert!(links.is_empty());
}

fn device_panel(qr: Option<usize>) -> OAuthPanel {
    let mut panel = OAuthPanel::new(Domain::Forge, "git.example", "git.example", Stage::Starting);
    panel.start(Flow {
        domain: Domain::Forge,
        flow_id: "d1".to_owned(),
        url: "https://git.example/login/device".to_owned(),
        user_code: Some("WDJB-MJHT".to_owned()),
        expires_at: 0,
        browser_opened: false,
        manual_paste: false,
        qr_modules: qr.map(|n| vec![vec![true; n]; n]),
    });
    panel
}

#[test]
fn device_code_shows_the_code_and_a_qr_when_it_fits() {
    let (buf, links) = render(&device_panel(Some(25)), 100, 30);
    let text = screen(&buf);
    assert!(text.contains("WDJB-MJHT"));
    assert!(text.contains('▄'));
    // 文字挤到二维码右边，链接位置跟着挪。
    assert!(links.iter().all(|l| l.x > 25));
    assert!(links.iter().all(|l| row_text(&buf, l) == l.text));
    // 窗口窄：不画码，地址和码照样有。
    let (buf, links) = render(&device_panel(Some(25)), 60, 30);
    assert!(!screen(&buf).contains('▄'));
    assert!(screen(&buf).contains("WDJB-MJHT") && !links.is_empty());
}

#[test]
fn qr_is_requested_only_for_big_windows() {
    assert!(oauth_wants_qr(&THEME, Size::new(120, 40)));
    assert!(!oauth_wants_qr(&THEME, Size::new(80, 24)));
    // basic 符号集（新式控制台）也画半块，照样要码。
    let basic = Theme {
        glyph_set: GlyphSet::Basic,
        ..THEME
    };
    assert!(oauth_wants_qr(&basic, Size::new(120, 40)));
    // 老控制台配中文代码页、还没实测出 ▄ 一列宽时用色块，同样大的窗口放不下。
    let legacy_cjk = Theme {
        profile: RenderProfile {
            legacy: true,
            wide_ambiguous: true,
            ..THEME.profile
        },
        ..basic
    };
    assert!(!oauth_wants_qr(&legacy_cjk, Size::new(120, 40)));
}

#[test]
fn run_yourself_shows_the_command() {
    let stage = Stage::RunYourself {
        command_line: "tool auth login --web".to_owned(),
    };
    let panel = OAuthPanel::new(Domain::Cli, "tool", "Tool", stage);
    let (buf, links) = render(&panel, 80, 20);
    assert!(screen(&buf).contains("tool auth login --web"));
    assert!(links.is_empty());
}

#[test]
fn custom_scheme_gets_its_own_paste_hint() {
    // 两种语言的这条提示都写了 `stabledge://`；普通的粘贴提示没有。窗口放宽，免得折行切开它。
    let mut panel = flow_panel();
    let (buf, _) = render(&panel, 240, 30);
    assert!(!screen(&buf).contains("stabledge://"));
    panel.callback = CallbackKind::CustomScheme;
    let (buf, _) = render(&panel, 240, 30);
    assert!(screen(&buf).contains("stabledge://"));
}

fn run_panel(setup: bool, note: RunNote) -> OAuthPanel {
    let exec = Exec {
        program: "/usr/bin/tool".to_owned(),
        ..Exec::default()
    };
    let mut step = RunStep::new("tool auth login --web".to_owned(), Some(exec), setup);
    step.note = note;
    OAuthPanel::new(Domain::Cli, "tool", "Tool", Stage::Run(Box::new(step)))
}

#[test]
fn run_here_shows_the_command_and_the_last_result() {
    let (buf, links) = render(&run_panel(false, RunNote::Ready), 100, 20);
    let text = screen(&buf);
    assert!(text.contains("tool auth login --web"));
    assert!(text.contains("Tool"));
    assert!(links.is_empty());
    let (buf, _) = render(
        &run_panel(true, RunNote::Failed("boom-42".to_owned())),
        100,
        20,
    );
    let text = screen(&buf);
    assert!(text.contains("boom-42"));
    assert!(text.contains("tool auth login --web"));
}

#[test]
fn secret_is_masked() {
    let stage = Stage::Secret {
        credential: Credential {
            id: "a".to_owned(),
            kind: String::new(),
            status: "not_authorized".to_owned(),
            needs_client_secret: true,
        },
        input: "hunter2".to_owned(),
    };
    let panel = OAuthPanel::new(Domain::Plugin, "mail", "Mail", stage);
    let (buf, links) = render(&panel, 80, 20);
    let text = screen(&buf);
    assert!(!text.contains("hunter2"));
    assert!(text.contains("*******"));
    assert!(links.is_empty());
}
