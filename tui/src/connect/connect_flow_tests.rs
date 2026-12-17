//! 扫码轮询的状态推进（含未知状态名）、连接中心与新建账号向导的按键。

use crossterm::event::KeyCode;
use serde_json::json;

use super::{channels, chars, key};
use crate::connect::center::{Center, CenterAction, ChannelRow, Tab};
use crate::connect::channels::{parse_peers, Channels};
use crate::connect::scan::{PollStep, Scan};
use crate::connect::wizard::{Field, Stage, Wizard, WizardAction};
use crate::protocol::connect::PERMISSIONS;

pub(super) fn scan() -> Scan {
    Scan::new("p1".into(), "s1".into(), vec![vec![true]])
}

#[test]
fn poll_states_drive_the_scan() {
    let mut s = scan();
    s.poll = Some(1);
    assert_eq!(s.apply_poll("waiting"), PollStep::Again);
    assert_eq!(s.poll, None);
    assert_eq!(s.apply_poll("scanned"), PollStep::Again);
    assert_eq!(s.apply_poll("need_verify_code"), PollStep::Wait);
    assert_eq!(s.verify.as_deref(), Some(""));
    assert!(s.live());
    assert_eq!(s.apply_poll("confirmed"), PollStep::Finish);
    assert!(!s.live());
    assert_eq!(s.apply_poll("expired"), PollStep::Wait);
    assert!(s.expired());
}

/// 「未知事件名被忽略」在这一族的解释：本族没有推送事件，宿主新加的轮询状态名就是要忽略的未知名字——
/// 记下原样显示、停下等用户，不当成确认去建号。
#[test]
fn unknown_poll_state_is_ignored() {
    let mut s = scan();
    assert_eq!(s.apply_poll("brand_new_state"), PollStep::Wait);
    assert_eq!(s.state, "brand_new_state");
    assert!(s.verify.is_none() && !s.live() && !s.identity_changed);
}

fn center() -> Center {
    let mut c = Center::default();
    c.set_channels(channels());
    let peers = json!({"peers": [{"provider": "p1", "account_id": "a1", "peer_id": "u1"}]});
    c.set_peers(parse_peers(&peers));
    c.tab = Tab::Channels;
    c
}

#[test]
fn center_first_switch_to_channels_loads_once() {
    let mut c = Center::default();
    assert!(matches!(
        c.key(key(KeyCode::Tab)),
        CenterAction::LoadChannels
    ));
    assert!(matches!(c.key(key(KeyCode::Tab)), CenterAction::Stay));
    assert_eq!(c.tab, Tab::Overview);
    c.set_channels(channels());
    assert!(matches!(c.key(key(KeyCode::Right)), CenterAction::Stay));
    assert!(matches!(c.key(key(KeyCode::Esc)), CenterAction::Close));
}

#[test]
fn center_rows_and_actions() {
    let mut c = center();
    let rows = vec![
        ChannelRow::Connector,
        ChannelRow::Account(0),
        ChannelRow::Account(1),
        ChannelRow::Peer(0),
        ChannelRow::CreateNew,
    ];
    assert_eq!(c.rows(), rows);
    assert!(matches!(
        c.key(key(KeyCode::Enter)),
        CenterAction::ConnectorStop
    ));
    c.key(key(KeyCode::Down));
    assert!(matches!(
        c.key(key(KeyCode::Char('r'))),
        CenterAction::Rescan { .. }
    ));
    let toggled = c.key(key(KeyCode::Enter));
    assert!(matches!(
        toggled,
        CenterAction::SetEnabled { enabled: false, .. }
    ));
    c.key(key(KeyCode::Down));
    // 不能扫码的账号不能重新扫码。
    assert!(matches!(c.key(key(KeyCode::Char('r'))), CenterAction::Stay));
    c.key(key(KeyCode::Char('d')));
    assert_eq!(c.confirm_delete, Some(("p2".into(), "a2".into())));
    assert!(matches!(
        c.key(key(KeyCode::Char('y'))),
        CenterAction::Delete { .. }
    ));
    c.key(key(KeyCode::Down));
    assert!(matches!(
        c.key(key(KeyCode::Char('i'))),
        CenterAction::Ignore { .. }
    ));
    assert!(matches!(
        c.key(key(KeyCode::Enter)),
        CenterAction::Approve { .. }
    ));
    c.key(key(KeyCode::Down));
    assert!(matches!(
        c.key(key(KeyCode::Enter)),
        CenterAction::OpenWizard
    ));
}

#[test]
fn delete_confirm_is_dropped_when_the_account_disappears() {
    let mut c = center();
    c.confirm_delete = Some(("p2".into(), "a2".into()));
    c.cursor = 4;
    c.set_channels(Channels::parse(&json!({"accounts": []})));
    assert!(c.confirm_delete.is_none());
    assert_eq!(c.cursor, 2);
}

fn wizard() -> Wizard {
    Wizard::new(channels().providers, "model-x".into())
}

#[test]
fn secret_form_submits_create_and_empties_the_secret_buffer() {
    let mut w = wizard();
    w.key(key(KeyCode::Down));
    w.key(key(KeyCode::Enter));
    let Stage::Form(form) = &w.stage else {
        panic!("应进表单")
    };
    assert_eq!(form.field(), Field::AccountId);
    assert_eq!(form.model_key, "model-x");
    for k in chars("bot1") {
        w.key(k);
    }
    w.key(key(KeyCode::Tab));
    w.paste("dummy-secret\n");
    w.key(key(KeyCode::Tab));
    w.key(key(KeyCode::Tab));
    w.key(key(KeyCode::Right));
    w.key(key(KeyCode::Tab));
    match w.key(key(KeyCode::Enter)) {
        WizardAction::Create {
            provider,
            account_id,
            secret,
            model_key,
            permission,
        } => {
            assert_eq!((provider.as_str(), account_id.as_str()), ("p2", "bot1"));
            assert_eq!(secret.as_str(), "dummy-secret");
            assert_eq!(model_key, "model-x");
            assert_eq!(permission, PERMISSIONS[1]);
        }
        _ => panic!("应提交建号"),
    }
    let Stage::Form(form) = &w.stage else {
        panic!("仍在表单")
    };
    assert!(form.secret.is_empty());
}

#[test]
fn qr_form_starts_scan_and_esc_goes_back() {
    let mut w = wizard();
    w.key(key(KeyCode::Enter));
    let Stage::Form(form) = &w.stage else {
        panic!("应进表单")
    };
    assert_eq!(form.fields().len(), 3);
    w.key(key(KeyCode::Down));
    w.key(key(KeyCode::Down));
    let started = matches!(
        w.key(key(KeyCode::Enter)),
        WizardAction::StartQr {
            account_id: None,
            model_key: Some(_),
            ..
        }
    );
    assert!(started);
    w.key(key(KeyCode::Esc));
    assert!(matches!(w.stage, Stage::Provider { .. }));
    assert!(matches!(w.key(key(KeyCode::Esc)), WizardAction::Close));
}

#[test]
fn scan_keys_retry_only_when_stopped_and_take_verify_code() {
    let mut w = wizard();
    let mut s = scan();
    s.poll = Some(9);
    w.stage = Stage::Scan(s);
    assert!(matches!(w.key(key(KeyCode::Char('r'))), WizardAction::Stay));
    w.scan_mut().expect("扫码中").poll = None;
    let retried = w.key(key(KeyCode::Char('r')));
    assert!(matches!(retried, WizardAction::StartQr { .. }));
    w.scan_mut().expect("扫码中").verify = Some(String::new());
    w.paste("12 34");
    match w.key(key(KeyCode::Enter)) {
        WizardAction::VerifyCode(code) => assert_eq!(code, "12 34"),
        _ => panic!("应提交验证码"),
    }
    w.scan_mut().expect("扫码中").identity_changed = true;
    assert!(matches!(w.key(key(KeyCode::Char('r'))), WizardAction::Stay));
    assert!(matches!(
        w.key(key(KeyCode::Enter)),
        WizardAction::ConfirmIdentity
    ));
    assert!(matches!(w.key(key(KeyCode::Esc)), WizardAction::Close));
}
