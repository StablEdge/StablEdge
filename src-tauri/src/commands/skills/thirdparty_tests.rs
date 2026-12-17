use super::*;
use crate::commands::skills::thirdparty_extract::{
    extract_skill_from_zip, parse_skill_content, sanitize_dir_name,
};

#[test]
fn parse_repo_accepts_shorthand_and_url() {
    assert_eq!(
        parse_repo("vercel-labs/agent-skills").unwrap(),
        ("vercel-labs".to_string(), "agent-skills".to_string())
    );
    assert_eq!(
        parse_repo("https://github.com/vercel-labs/agent-skills").unwrap(),
        ("vercel-labs".to_string(), "agent-skills".to_string())
    );
}

#[test]
fn parse_repo_rejects_malformed() {
    assert!(parse_repo("noslash").is_err());
    assert!(parse_repo("").is_err());
    assert!(parse_repo("owner/").is_err());
}

#[test]
fn parse_skill_content_reads_top_level_fields() {
    let meta = parse_skill_content(
        "---\nname: my-skill\ndescription: \"Does a thing\"\nversion: 1.2.0\nmetadata:\n  name: nested\n---\n# Body\n",
    );
    assert_eq!(meta.name, "my-skill");
    assert_eq!(meta.description, "Does a thing");
    assert_eq!(meta.version, "1.2.0");
}

#[test]
fn extract_skill_from_zip_matches_frontmatter_or_dir() {
    let mut buf = Vec::new();
    {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
        let opts: zip::write::FileOptions<()> = zip::write::FileOptions::default();
        zip.start_file("repo-abc123/skills/foo/SKILL.md", opts)
            .unwrap();
        zip.write_all(b"---\nname: foo-skill\ndescription: Foo\n---\nbody")
            .unwrap();
        zip.start_file("repo-abc123/skills/foo/reference.md", opts)
            .unwrap();
        zip.write_all(b"ref").unwrap();
        zip.finish().unwrap();
    }

    let dir = tempfile::tempdir().unwrap();
    let limits = StagingLimits::THIRDPARTY_REPO;
    let extracted = extract_skill_from_zip(&buf, "foo-skill", dir.path(), limits).unwrap();
    assert_eq!(extracted.meta.name, "foo-skill");
    assert!(extracted.dir.join("SKILL.md").exists());
    assert!(extracted.dir.join("reference.md").exists());
}

#[test]
fn recommended_items_are_well_formed() {
    let items = recommended_items();
    assert!(!items.is_empty());
    for item in &items {
        assert!(!item.id.is_empty());
        assert!(
            item.source.contains('/'),
            "source 应为 owner/repo: {}",
            item.source
        );
        assert!(item.installs > 0);
        assert!(item.url.starts_with("https://skills.sh/"));
    }
}

#[test]
fn sanitize_dir_name_maps_and_trims() {
    assert_eq!(
        sanitize_dir_name("Web Design Guidelines"),
        "Web-Design-Guidelines"
    );
    assert_eq!(sanitize_dir_name("  ../evil  "), "evil");
    assert_eq!(sanitize_dir_name("..."), "");
}

fn row(source: &str, source_path: &str, is_builtin: bool) -> SkillRow {
    SkillRow {
        name: "demo".to_string(),
        source: source.to_string(),
        source_path: source_path.to_string(),
        is_builtin,
        ..Default::default()
    }
}

#[test]
fn plan_uninstall_rejects_non_thirdparty_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_string_lossy().to_string();
    assert!(plan_uninstall(Some(&row("local", &path, false))).is_err());
    assert!(plan_uninstall(Some(&row("marketplace", &path, false))).is_err());
    assert!(plan_uninstall(Some(&row(THIRDPARTY_SOURCE, &path, true))).is_err());
}

#[test]
fn plan_uninstall_routes_thirdparty_rows() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_string_lossy().to_string();
    let missing = dir.path().join("gone").to_string_lossy().to_string();
    assert_eq!(plan_uninstall(None).unwrap(), UninstallPlan::NotFound);
    assert_eq!(
        plan_uninstall(Some(&row(THIRDPARTY_SOURCE, &path, false))).unwrap(),
        UninstallPlan::Unified
    );
    assert_eq!(
        plan_uninstall(Some(&row(THIRDPARTY_SOURCE, &missing, false))).unwrap(),
        UninstallPlan::RegistryOnly
    );
    assert_eq!(
        plan_uninstall(Some(&row(THIRDPARTY_SOURCE, "", false))).unwrap(),
        UninstallPlan::RegistryOnly
    );
}
