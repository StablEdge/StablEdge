use super::*;
use tempfile::tempdir;

fn local_member(id: &str, name: &str, root: PathBuf) -> ProjectMemberRoot {
    ProjectMemberRoot::Local {
        member_id: id.to_string(),
        member_name: name.to_string(),
        root,
    }
}

fn remote_member(id: &str, name: &str, root: &str) -> ProjectMemberRoot {
    ProjectMemberRoot::Remote {
        member_id: id.to_string(),
        member_name: name.to_string(),
        profile_id: format!("profile-{id}"),
        root: root.to_string(),
    }
}

#[test]
fn unbound_threads_use_an_empty_tool_rules_baseline_only() {
    assert!(uses_unbound_tool_baseline(&ThreadScope::Global, true));
    assert!(uses_unbound_tool_baseline(&ThreadScope::Unknown, true));
    assert!(!uses_unbound_tool_baseline(&ThreadScope::Global, false));
    assert!(!uses_unbound_tool_baseline(
        &ThreadScope::Local {
            root: PathBuf::from("/workspace"),
        },
        true,
    ));
}

#[test]
fn member_alias_resolves_to_stable_member_and_relative_target() {
    let members = vec![
        local_member("workspace-api", "api", PathBuf::from("/api")),
        remote_member("workspace-web", "web", "/srv/web"),
    ];

    let (member, target, segments) =
        resolve_tool_target(&members, None, "web:/src/main.ts", false).unwrap();

    assert_eq!(member.member_id(), "workspace-web");
    assert_eq!(target, "src/main.ts");
    assert_eq!(segments, vec!["src", "main.ts"]);
}

#[test]
fn composite_proposal_requires_and_binds_an_explicit_member() {
    let members = vec![
        local_member("workspace-api", "api", PathBuf::from("/api")),
        remote_member("workspace-web", "web", "/srv/web"),
    ];
    let error = select_proposal_project_member(members.clone(), None).unwrap_err();
    assert!(error.to_string().contains(ERROR_MEMBER_INVALID));

    let selected =
        select_proposal_project_member(members, Some("workspace-web")).expect("member binding");
    assert_eq!(selected.member_id(), "workspace-web");
}

#[test]
fn remote_filesystem_root_keeps_relative_target_semantics() {
    assert_eq!(
        remote_relative_path("/", "/src/main.ts").as_deref(),
        Some("src/main.ts")
    );
    assert_eq!(remote_relative_path("/", "/").as_deref(), Some(""));
}

#[test]
fn absolute_local_path_selects_containing_member() {
    let first = tempdir().unwrap();
    let second = tempdir().unwrap();
    let members = vec![
        local_member("workspace-a", "a", first.path().to_path_buf()),
        local_member("workspace-b", "b", second.path().to_path_buf()),
    ];
    let target = second.path().join("src").join("lib.rs");

    let (member, relative, _) =
        resolve_tool_target(&members, None, &target.to_string_lossy(), false).unwrap();

    assert_eq!(member.member_id(), "workspace-b");
    assert_eq!(relative, "src/lib.rs");
}

/// `\\?\D:\...` 不能被当成别名 `//?/D` 切开报 MEMBER_UNKNOWN（0.4.7 日志 B4b）。
#[cfg(target_os = "windows")]
#[test]
fn verbatim_prefixed_paths_resolve_like_plain_absolute_paths() {
    let root = tempdir().unwrap();
    let member = local_member("workspace-a", "a", root.path().to_path_buf());
    let inside = format!(r"\\?\{}", root.path().join("src").join("lib.rs").display());
    let (resolved, relative, _) =
        resolve_tool_target(std::slice::from_ref(&member), None, &inside, false).unwrap();
    assert_eq!(resolved.member_id(), "workspace-a");
    assert_eq!(relative, "src/lib.rs");

    let outside = tempdir().unwrap();
    let attachment = format!(r"\\?\{}", outside.path().join("a.pdf").display());
    let (resolved, target, _) =
        resolve_tool_target(std::slice::from_ref(&member), None, &attachment, true).unwrap();
    assert_eq!(resolved.member_id(), "workspace-a");
    assert!(target.is_empty());
}

#[test]
fn absolute_remote_path_uses_longest_member_root() {
    let members = vec![
        remote_member("workspace-root", "root", "/srv"),
        remote_member("workspace-api", "api", "/srv/api"),
    ];

    let (member, relative, _) =
        resolve_tool_target(&members, None, "/srv/api/src/main.py", false).unwrap();

    assert_eq!(member.member_id(), "workspace-api");
    assert_eq!(relative, "src/main.py");
}

#[test]
fn absolute_path_outside_members_and_conflicting_alias_fail_closed() {
    let member = local_member("workspace-a", "a", PathBuf::from("/workspace/a"));
    assert!(matches!(
        resolve_tool_target(
            std::slice::from_ref(&member),
            None,
            "/outside/file.rs",
            false,
        ),
        Err(SecurityError::Validation(message))
            if message.starts_with(contracts::ERROR_TARGET_INVALID)
    ));
    assert!(matches!(
        resolve_tool_target(
            &[
                member,
                local_member("workspace-b", "b", PathBuf::from("/workspace/b")),
            ],
            Some("workspace-a"),
            "b:/file.rs",
            false,
        ),
        Err(SecurityError::Validation(message))
            if message.starts_with(ERROR_MEMBER_UNKNOWN)
    ));
}

#[test]
fn external_attachment_can_explicitly_fall_back_to_member_root_rules() {
    let member = local_member("workspace-a", "a", PathBuf::from("/workspace/a"));

    let (resolved, target, segments) = resolve_tool_target(
        std::slice::from_ref(&member),
        None,
        "/outside/attachment.pdf",
        true,
    )
    .unwrap();

    assert_eq!(resolved.member_id(), "workspace-a");
    assert!(target.is_empty());
    assert!(segments.is_empty());
}
