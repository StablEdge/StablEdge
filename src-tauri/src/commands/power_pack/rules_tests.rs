//! 功力包纯规则：包头清洗、成员去重与上限、种类白名单、导入改名。

use super::*;

fn member(kind: &str, target: &str) -> PowerPackMember {
    PowerPackMember {
        kind: kind.to_string(),
        target: target.to_string(),
        title: String::new(),
        install_hint: None,
    }
}

#[test]
fn header_trims_and_rejects_empty_or_long_names() {
    let header = normalize_header("  写周报 ", Some(" "), " 说明 ").unwrap();
    assert_eq!(header.name, "写周报");
    assert_eq!(header.icon, None);
    assert_eq!(header.description, "说明");
    assert!(normalize_header("   ", None, "").is_err());
    let long = "字".repeat(NAME_MAX_CHARS + 1);
    assert!(normalize_header(&long, None, "").is_err());
    assert!(normalize_header("a\u{0007}b", None, "").is_err());
}

#[test]
fn members_dedupe_and_default_title_to_target() {
    let members = normalize_members(vec![
        member(" skill ", " docx "),
        member("skill", "docx"),
        member("cli", "gh"),
    ])
    .unwrap();
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].kind, "skill");
    assert_eq!(members[0].title, "docx");
}

#[test]
fn members_reject_unknown_kind_empty_target_and_overflow() {
    assert!(normalize_members(vec![member("prompt", "x")]).is_err());
    assert!(normalize_members(vec![member("skill", "  ")]).is_err());
    let many = (0..=MEMBER_LIMIT)
        .map(|index| member("skill", &format!("s{index}")))
        .collect();
    assert!(normalize_members(many).is_err());
    let exact = (0..MEMBER_LIMIT)
        .map(|index| member("skill", &format!("s{index}")))
        .collect();
    assert_eq!(normalize_members(exact).unwrap().len(), MEMBER_LIMIT);
}

#[test]
fn import_candidates_add_suffix_within_the_name_limit() {
    assert_eq!(import_name_candidate("周报", 1), "周报");
    assert_eq!(import_name_candidate("周报", 2), "周报 (2)");
    let long = "字".repeat(NAME_MAX_CHARS);
    let candidate = import_name_candidate(&long, 12);
    assert_eq!(candidate.chars().count(), NAME_MAX_CHARS);
    assert!(candidate.ends_with(" (12)"));
}
