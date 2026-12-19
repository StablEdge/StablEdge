use super::*;

/// 和打包脚本共用的用例文件。
const CASES: &str = include_str!("../tests/version-cases.txt");
/// 用例文件每行的栏数。
const CASE_COLUMNS: usize = 3;
/// 用例文件至少有这么多条，防止文件被清空后测试照样通过。
const MIN_CASES: usize = 60;

fn expected_verdict(label: &str) -> Verdict {
    match label {
        "ok" => Verdict::Newer,
        "not_newer" => Verdict::NotNewer,
        "bad_package" => Verdict::BadCandidate,
        "bad_installed" => Verdict::BadInstalled,
        other => panic!("用例文件里有不认识的期望结果：{other:?}"),
    }
}

#[test]
fn shared_case_file_matches_every_line() {
    let mut checked = 0usize;
    for (index, line) in CASES.split('\n').enumerate() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let number = index + 1;
        let fields: Vec<&str> = line.split('\t').collect();
        assert_eq!(
            fields.len(),
            CASE_COLUMNS,
            "第 {number} 行不是三栏：{line:?}"
        );
        let (installed, candidate, label) = (fields[0], fields[1], fields[2]);
        assert_eq!(
            judge_deb(installed, candidate),
            expected_verdict(label),
            "第 {number} 行：已装 {installed:?}，要装 {candidate:?}"
        );
        checked += 1;
    }
    assert!(checked >= MIN_CASES, "用例文件只读到 {checked} 条");
}

#[test]
fn case_file_has_no_carriage_return() {
    // 行尾必须是 LF：带 CR 的话第三栏对不上，两边的单测会一起红，这里先给出明白的原因。
    assert!(!CASES.contains('\r'));
}

#[test]
fn any_whitespace_or_control_character_is_rejected() {
    // 这几种写不进按行按制表符分栏的用例文件。
    for candidate in [
        "0.4.5-2\n",
        "\n0.4.5-2",
        "0.4.5\n-2",
        "0.4.5-2\r\n",
        "0.4.5-2\t",
        "\t0.4.5-2",
        "0.4.5-2\0",
        "0.4.5-2\u{a0}",
        "0.4.5-2\u{200b}",
    ] {
        assert_eq!(
            judge_deb("0.4.5-1", candidate),
            Verdict::BadCandidate,
            "要装 {candidate:?}"
        );
    }
    for installed in ["0.4.5-1\n", " 0.4.5-1", "0.4.5\n", "0.4.5-1\0"] {
        assert_eq!(
            judge_deb(installed, "0.4.6-1"),
            Verdict::BadInstalled,
            "已装 {installed:?}"
        );
    }
}

#[test]
fn comparison_is_numeric_and_ordered_by_segments_then_revision() {
    let parse = |text: &str| parse_deb(text, RevisionRule::Required).expect("用例本身应当合格式");
    let ascending = [
        "0.0.0-1", "0.0.0-2", "0.0.1-1", "0.0.9-1", "0.0.10-1", "0.1.0-1", "0.9.0-9", "0.10.0-1",
        "1.0.0-1", "9.0.0-1", "10.0.0-1",
    ];
    for pair in ascending.windows(2) {
        let (low, high) = (pair[0], pair[1]);
        assert!(parse(low) < parse(high), "{low} 应当低于 {high}");
        assert_eq!(judge_deb(low, high), Verdict::Newer);
        assert_eq!(judge_deb(high, low), Verdict::NotNewer);
        assert_eq!(judge_deb(low, low), Verdict::NotNewer);
    }
}

#[test]
fn installed_without_revision_counts_as_revision_zero() {
    assert_eq!(
        parse_deb("0.4.5", RevisionRule::OptionalAsZero),
        parse_rpm("0.4.5", "1").map(|version| PkgVersion {
            revision: REVISION_ABSENT,
            ..version
        })
    );
    assert_eq!(parse_deb("0.4.5", RevisionRule::Required), None);
    // 修订 0 只能来自「没写」，不能明写。
    assert_eq!(parse_deb("0.4.5-0", RevisionRule::OptionalAsZero), None);
}

#[test]
fn revision_limits() {
    assert!(parse_deb("0.4.5-1", RevisionRule::Required).is_some());
    assert!(parse_deb("0.4.5-2147483647", RevisionRule::Required).is_some());
    assert!(parse_deb("0.4.5-2147483648", RevisionRule::Required).is_none());
    assert!(parse_deb("0.4.5-4294967296", RevisionRule::Required).is_none());
    assert!(parse_deb("999999999.0.0-1", RevisionRule::Required).is_some());
    assert!(parse_deb("1000000000.0.0-1", RevisionRule::Required).is_none());
}

#[test]
fn rpm_uses_version_and_release_fields() {
    assert_eq!(judge_rpm("0.4.5", "1", "0.4.5", "2"), Verdict::Newer);
    assert_eq!(judge_rpm("0.4.5", "2", "0.4.5", "2"), Verdict::NotNewer);
    assert_eq!(judge_rpm("0.4.5", "2", "0.4.5", "1"), Verdict::NotNewer);
    assert_eq!(judge_rpm("0.4.5", "9", "0.4.5", "10"), Verdict::Newer);
    assert_eq!(judge_rpm("0.4.9", "3", "0.4.10", "1"), Verdict::Newer);
    // dnf 不拦降级，这一条是 Fedora 上唯一的闸。
    assert_eq!(judge_rpm("0.4.6", "1", "0.4.5", "9"), Verdict::NotNewer);
}

#[test]
fn rpm_rejects_anything_but_plain_fields() {
    for (version, release) in [
        ("0.4.5", ""),
        ("0.4.5", "0"),
        ("0.4.5", "01"),
        ("0.4.5", "2.fc44"),
        ("0.4.5", "2 "),
        ("0.4.5", "(none)"),
        ("0.4.5-1", "2"),
        ("0.4.5~rc1", "2"),
        ("0.4", "2"),
        ("", "2"),
        ("0.4.5\n", "2"),
    ] {
        assert_eq!(
            judge_rpm("0.4.5", "1", version, release),
            Verdict::BadCandidate,
            "要装 {version:?} / {release:?}"
        );
        assert_eq!(
            judge_rpm(version, release, "0.4.6", "1"),
            Verdict::BadInstalled,
            "已装 {version:?} / {release:?}"
        );
    }
}

#[test]
fn deb_and_rpm_agree_on_the_same_version() {
    assert_eq!(
        parse_deb("0.4.5-2", RevisionRule::Required),
        parse_rpm("0.4.5", "2")
    );
}

#[test]
fn both_sides_bad_reports_installed_first() {
    assert_eq!(judge_deb("garbage", "also-garbage"), Verdict::BadInstalled);
    assert_eq!(judge(None, None), Verdict::BadInstalled);
}
