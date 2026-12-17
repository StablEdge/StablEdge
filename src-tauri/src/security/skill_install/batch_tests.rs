use super::*;

fn request(ids: &[&str], bundle: Option<&str>) -> SkillInstallCommitManyRequest {
    SkillInstallCommitManyRequest {
        preview_token: "token".to_string(),
        candidate_ids: ids.iter().map(|id| id.to_string()).collect(),
        bundle: bundle.map(|name| SkillBundleRequest {
            name: name.to_string(),
        }),
        approval_id: None,
        thread_id: None,
        turn_id: None,
    }
}

fn invalid(result: Result<Option<String>, SkillInstallError>) -> bool {
    matches!(result, Err(SkillInstallError::BatchInvalid))
}

#[test]
fn validate_rejects_empty_duplicate_and_blank_ids() {
    assert!(invalid(validate_batch_request(&request(&[], None))));
    assert!(invalid(validate_batch_request(&request(&["a", "a"], None))));
    assert!(invalid(validate_batch_request(&request(&["a", " "], None))));
}

#[test]
fn validate_rejects_too_many_candidates() {
    let ids: Vec<String> = (0..=MAX_BATCH_CANDIDATES)
        .map(|i| format!("c{i}"))
        .collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    assert!(invalid(validate_batch_request(&request(&refs, None))));
}

#[test]
fn validate_checks_bundle_name_and_trims_it() {
    assert!(invalid(validate_batch_request(&request(
        &["a"],
        Some("  ")
    ))));
    let long = "x".repeat(MAX_BUNDLE_NAME_CHARS + 1);
    assert!(invalid(validate_batch_request(&request(
        &["a"],
        Some(&long)
    ))));
    assert_eq!(
        validate_batch_request(&request(&["a", "b"], Some("  pack  "))).unwrap(),
        Some("pack".to_string())
    );
    assert_eq!(
        validate_batch_request(&request(&["a"], None)).unwrap(),
        None
    );
}

#[test]
fn bundle_kind_maps_remote_cli_and_directory() {
    let cli_root = PathBuf::from("/home/u/.agents/skills");
    let roots = vec![cli_root.clone()];
    assert_eq!(bundle_kind("github_repo", None, &roots), BUNDLE_KIND_REPO);
    assert_eq!(bundle_kind("https_archive", None, &roots), BUNDLE_KIND_REPO);
    assert_eq!(
        bundle_kind("local_directory", Some(&cli_root.join("pack")), &roots),
        BUNDLE_KIND_CLI
    );
    assert_eq!(
        bundle_kind("local_directory", Some(Path::new("/tmp/pack")), &roots),
        BUNDLE_KIND_DIRECTORY
    );
    assert_eq!(bundle_kind("zip", None, &roots), BUNDLE_KIND_DIRECTORY);
}

#[test]
fn switch_and_rollback_restore_previous_destination() {
    let root = tempfile::tempdir().unwrap();
    let original = root.path().join("preview").join("demo");
    let destination = root.path().join("user").join("demo");
    std::fs::create_dir_all(&original).unwrap();
    std::fs::write(original.join("SKILL.md"), "new").unwrap();
    std::fs::create_dir_all(&destination).unwrap();
    std::fs::write(destination.join("SKILL.md"), "old").unwrap();
    let item = Switched {
        destination: destination.clone(),
        backup: root.path().join("backup-0"),
        original: original.clone(),
        existed: true,
    };
    switch_into_place(&item, &root.path().join("new-0")).unwrap();
    assert_eq!(
        std::fs::read_to_string(destination.join("SKILL.md")).unwrap(),
        "new"
    );

    assert!(rollback_all(&[item]));
    assert_eq!(
        std::fs::read_to_string(destination.join("SKILL.md")).unwrap(),
        "old"
    );
    assert_eq!(
        std::fs::read_to_string(original.join("SKILL.md")).unwrap(),
        "new"
    );
}
