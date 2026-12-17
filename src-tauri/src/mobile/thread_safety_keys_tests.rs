//! 写公钥前复核设备账本：`thread_safety_keys` 两种宿主共用，这条用例两宿主都测
//! （从 `thread_safety_tests` 原样移来，测试向量与密钥工具沿用父模块的）。
use super::{phone_key, public_b64, V_DEV, V_FP, V_KEY};
use crate::mobile::devices::{CompanionFile, MobileDevice};
use crate::mobile::devices_safety::{SafetyKey, SafetyLedger, KEY_SOURCE_CONFIRM};
use crate::mobile::thread_safety::code;
use crate::mobile::thread_safety_audit::DEVICE_REVOKED;
use crate::mobile::thread_safety_keys::save_key_into;

fn ledger(allowed: bool) -> CompanionFile {
    let mut file = CompanionFile::default();
    file.add(MobileDevice {
        device_id: V_DEV.into(),
        name: "iPhone".into(),
        model: "iPhone17,1".into(),
        os: "iOS".into(),
        paired_at: 0,
        last_seen_at: 0,
    })
    .unwrap();
    file.set_safety_allowed(V_DEV, allowed).unwrap();
    file
}

#[test]
fn key_write_rechecks_ledger() {
    let mut file = ledger(true);
    save_key_into(&mut file, V_DEV, V_KEY, V_FP, 7).unwrap();
    assert_eq!(
        file.safety.safety_keys[V_DEV],
        SafetyKey {
            public_key: V_KEY.into(),
            fingerprint: V_FP.into(),
            registered_at: 7,
            source: KEY_SOURCE_CONFIRM.into()
        }
    );
    // 已登记：不覆盖
    let other = public_b64(&phone_key());
    assert_eq!(
        save_key_into(&mut file, V_DEV, &other, "x", 8),
        Err(code::KEY_REJECTED)
    );
    assert_eq!(file.safety.safety_keys[V_DEV].public_key, V_KEY);
    // 弹框期间关了开关
    let mut off = ledger(false);
    assert_eq!(
        save_key_into(&mut off, V_DEV, V_KEY, V_FP, 7),
        Err(code::KEY_REJECTED)
    );
    // 弹框期间删了设备
    let mut gone = ledger(true);
    gone.remove(V_DEV).unwrap();
    assert_eq!(
        save_key_into(&mut gone, V_DEV, V_KEY, V_FP, 7),
        Err(DEVICE_REVOKED)
    );
    assert_eq!(gone.safety, SafetyLedger::default());
}
