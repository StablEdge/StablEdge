//! ACE 纯函数：拼出的字节与系统格式一致、幂等（已一致就不写）、只动指定 SID。

use super::*;

/// S-1-15-2-1 的二进制（修订号 1、1 个子授权、颁发机构 15、子授权 2……这里只需格式合法）。
const SID_A: [u8; 16] = [1, 2, 0, 0, 0, 0, 0, 15, 2, 0, 0, 0, 1, 0, 0, 0];
const SID_B: [u8; 16] = [1, 2, 0, 0, 0, 0, 0, 15, 2, 0, 0, 0, 2, 0, 0, 0];
/// NT AUTHORITY\SYSTEM（S-1-5-18）。
const SYSTEM: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0];
const MASK: u32 = 0x0012_019F;
const OTHER_MASK: u32 = 0x0012_0089;
const PASSAGE_ONLY: u32 = 0x0010_00A0;
/// 4 字节头 + 4 字节掩码。
const FIXED_ACE_LEN: usize = 8;

fn system_explicit() -> Vec<u8> {
    allow_ace(ROOT_FLAGS, MASK, &SYSTEM)
}

fn system_inherited() -> Vec<u8> {
    allow_ace(ROOT_FLAGS | INHERITED_FLAG, MASK, &SYSTEM)
}

#[test]
fn allow_ace_has_the_documented_layout() {
    let ace = allow_ace(ROOT_FLAGS, MASK, &SID_A);
    assert_eq!(ace.len(), FIXED_ACE_LEN + SID_A.len());
    assert_eq!(ace[0], ACCESS_ALLOWED_ACE_TYPE);
    assert_eq!(ace_flags(&ace), ROOT_FLAGS);
    assert_eq!(usize::from(u16::from_le_bytes([ace[2], ace[3]])), ace.len());
    assert_eq!(ace_mask(&ace), Some(MASK));
    assert_eq!(ace_sid(&ace), Some(SID_A.as_slice()));
    assert_eq!(descendant_flags(false), INHERITED_FLAG);
    assert_eq!(descendant_flags(true), ROOT_FLAGS | INHERITED_FLAG);
}

#[test]
fn root_grant_is_inserted_before_inherited_aces_and_is_idempotent() {
    let aces = vec![system_explicit(), system_inherited()];
    let granted = with_root_grant(&aces, &SID_A, MASK).unwrap();
    assert_eq!(
        granted,
        vec![
            system_explicit(),
            allow_ace(ROOT_FLAGS, MASK, &SID_A),
            system_inherited()
        ]
    );
    assert_eq!(with_root_grant(&granted, &SID_A, MASK), None);
    let changed = with_root_grant(&granted, &SID_A, OTHER_MASK).unwrap();
    assert_eq!(changed.len(), granted.len());
    assert_eq!(ace_mask(&changed[1]), Some(OTHER_MASK));
}

#[test]
fn inherited_grant_is_appended_once_and_replaces_stale_copies() {
    let aces = vec![system_inherited()];
    let file = with_inherited_grant(&aces, &SID_A, MASK, false).unwrap();
    assert_eq!(file.last(), Some(&allow_ace(INHERITED_FLAG, MASK, &SID_A)));
    assert_eq!(with_inherited_grant(&file, &SID_A, MASK, false), None);
    let dir = with_inherited_grant(&aces, &SID_A, MASK, true).unwrap();
    assert_eq!(ace_flags(dir.last().unwrap()), ROOT_FLAGS | INHERITED_FLAG);
    let stale = with_inherited_grant(&file, &SID_A, OTHER_MASK, false).unwrap();
    assert_eq!(stale.len(), file.len());
    assert_eq!(ace_mask(stale.last().unwrap()), Some(OTHER_MASK));
    // 别的 SID 的继承副本不动。
    let mixed = with_inherited_grant(&file, &SID_B, MASK, false).unwrap();
    assert_eq!(mixed.len(), file.len() + 1);
}

#[test]
fn revoke_removes_every_ace_of_the_sid_only() {
    let aces = vec![
        system_explicit(),
        allow_ace(ROOT_FLAGS, MASK, &SID_A),
        allow_ace(INHERITED_FLAG, MASK, &SID_A),
        allow_ace(INHERITED_FLAG, MASK, &SID_B),
    ];
    let revoked = without_sid(&aces, &SID_A).unwrap();
    assert_eq!(
        revoked,
        vec![system_explicit(), allow_ace(INHERITED_FLAG, MASK, &SID_B)]
    );
    assert_eq!(without_sid(&revoked, &SID_A), None);
}

#[test]
fn strip_only_drops_inherited_allows_of_the_listed_sids() {
    let explicit = allow_ace(0, MASK, &SID_A);
    let inherited = allow_ace(INHERITED_FLAG, MASK, &SID_A);
    let other = allow_ace(INHERITED_FLAG, MASK, &SID_B);
    let aces = vec![explicit.clone(), inherited, other.clone()];
    let stripped = without_inherited_allows(&aces, &[SID_A.to_vec()]).unwrap();
    assert_eq!(stripped, vec![explicit, other]);
    assert_eq!(without_inherited_allows(&stripped, &[SID_A.to_vec()]), None);
}

#[test]
fn exceeds_flags_only_listed_sids_beyond_the_allowed_mask() {
    let sids = [SID_A.to_vec()];
    assert!(exceeds(&allow_ace(0, MASK, &SID_A), &sids, PASSAGE_ONLY));
    assert!(!exceeds(
        &allow_ace(0, PASSAGE_ONLY, &SID_A),
        &sids,
        PASSAGE_ONLY
    ));
    assert!(!exceeds(&allow_ace(0, MASK, &SID_B), &sids, PASSAGE_ONLY));
    assert!(!exceeds(&system_explicit(), &sids, PASSAGE_ONLY));
}
