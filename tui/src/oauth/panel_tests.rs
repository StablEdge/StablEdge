use super::*;

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn ctrl(c: char) -> KeyEvent {
    KeyEvent::new(KeyCode::Char(c), KeyModifiers::CONTROL)
}

fn credential(id: &str, needs_client_secret: bool) -> Credential {
    Credential {
        id: id.to_owned(),
        kind: "oauth2".to_owned(),
        status: "not_authorized".to_owned(),
        needs_client_secret,
    }
}

fn flow(manual_paste: bool, expires_at: i64) -> Flow {
    Flow {
        domain: Domain::Plugin,
        flow_id: "f1".to_owned(),
        url: "https://auth.example/authorize".to_owned(),
        user_code: None,
        expires_at,
        browser_opened: false,
        manual_paste,
        qr_modules: None,
    }
}

fn flow_panel(manual_paste: bool) -> OAuthPanel {
    let mut panel = OAuthPanel::new(Domain::Plugin, "mail", "Mail", Stage::Starting);
    panel.start(flow(manual_paste, 0));
    panel
}

fn input(panel: &OAuthPanel) -> &str {
    match &panel.stage {
        Stage::Flow { input, .. } | Stage::Secret { input, .. } => input,
        _ => "",
    }
}

#[test]
fn chooser_moves_and_picks() {
    let stage = Stage::Choose {
        credentials: vec![credential("a", false), credential("b", true)],
        cursor: 0,
    };
    let mut panel = OAuthPanel::new(Domain::Plugin, "mail", "Mail", stage);
    assert!(matches!(panel.key(key(KeyCode::Up)), PanelAction::Stay));
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Begin(c) if c.id == "a"));
    panel.key(key(KeyCode::Down));
    panel.key(key(KeyCode::Down));
    // 第二个要 client secret：先换成填写这一步。
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Stay));
    assert!(matches!(&panel.stage, Stage::Secret { credential, .. } if credential.id == "b"));
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Close));
}

#[test]
fn secret_is_typed_then_sent_once_filled() {
    let mut panel = OAuthPanel::new(
        Domain::Plugin,
        "mail",
        "Mail",
        Stage::Secret {
            credential: credential("a", true),
            input: String::new(),
        },
    );
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Stay));
    panel.paste("s3\ncr\u{1b}et");
    assert_eq!(input(&panel), "s3cret");
    panel.key(key(KeyCode::Backspace));
    panel.key(key(KeyCode::Char('T')));
    assert!(matches!(
        panel.key(key(KeyCode::Enter)),
        PanelAction::SetSecret(c, s) if c.id == "a" && s.as_str() == "s3creT"
    ));
    // 交出去的是挪走的缓冲，浮层里不留一份。
    assert_eq!(input(&panel), "");
    panel.paste("again");
    panel.key(ctrl('u'));
    assert_eq!(input(&panel), "");
}

#[test]
fn esc_wipes_the_secret() {
    let mut panel = OAuthPanel::new(
        Domain::Plugin,
        "mail",
        "Mail",
        Stage::Secret {
            credential: credential("a", true),
            input: String::new(),
        },
    );
    panel.paste("hunter2");
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Close));
    assert_eq!(input(&panel), "");
}

#[test]
fn pasted_callback_is_trimmed_and_submitted_once() {
    let mut panel = flow_panel(true);
    panel.paste("  http://127.0.0.1:49152/callback?code=c&state=s \r\n");
    assert_eq!(
        input(&panel),
        "http://127.0.0.1:49152/callback?code=c&state=s"
    );
    assert!(matches!(
        panel.key(key(KeyCode::Enter)),
        PanelAction::Submit(url) if url.ends_with("state=s")
    ));
    panel.submitted();
    // 已经交了：再按回车不重发，改了地址才能再交。
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Stay));
    panel.error = Some("bad".to_owned());
    panel.key(key(KeyCode::Char('x')));
    assert!(panel.error.is_none());
    assert!(matches!(
        panel.key(key(KeyCode::Enter)),
        PanelAction::Submit(_)
    ));
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Cancel));
}

#[test]
fn without_manual_paste_only_esc_does_anything() {
    let mut panel = flow_panel(false);
    panel.paste("http://127.0.0.1/cb");
    panel.key(key(KeyCode::Char('a')));
    assert_eq!(input(&panel), "");
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Stay));
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Cancel));
}

#[test]
fn starting_swallows_keys() {
    let mut panel = OAuthPanel::new(Domain::Mcp, "jira", "Jira", Stage::Starting);
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Stay));
    assert!(panel.flow().is_none());
}

#[test]
fn nameless_forge_takes_the_host_of_the_url() {
    assert_eq!(
        host_of("https://git.example/login/device?x=1"),
        "git.example"
    );
    assert_eq!(host_of("git.example"), "git.example");
    let mut panel = OAuthPanel::new(Domain::Forge, "", "", Stage::Starting);
    let mut device = flow(false, 0);
    device.domain = Domain::Forge;
    device.url = "https://git.example/login/device".to_owned();
    panel.start(device);
    assert_eq!(panel.name, "git.example");
    // 有名字就不动。
    panel.start(flow(false, 0));
    assert_eq!(panel.name, "git.example");
}

#[test]
fn run_yourself_only_closes() {
    let stage = Stage::RunYourself {
        command_line: "gh auth login".to_owned(),
    };
    let mut panel = OAuthPanel::new(Domain::Cli, "gh", "GitHub CLI", stage);
    panel.paste("x");
    assert!(matches!(
        panel.key(key(KeyCode::Char('y'))),
        PanelAction::Stay
    ));
    assert!(!panel.ticking(0) && panel.flow().is_none());
    assert!(matches!(panel.key(key(KeyCode::Enter)), PanelAction::Close));
    assert!(matches!(panel.key(key(KeyCode::Esc)), PanelAction::Close));
}

#[test]
fn ticks_until_the_flow_expires() {
    let mut panel = flow_panel(true);
    assert!(!panel.ticking(1_000));
    panel.start(flow(true, 10_000));
    assert!(panel.ticking(1_000));
    assert!(!panel.ticking(10_000));
}
