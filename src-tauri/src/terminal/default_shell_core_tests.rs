use super::*;

fn stored(kind: Option<&str>, power_shell: Option<&str>, cmd: Option<&str>) -> StoredPrefs {
    StoredPrefs {
        kind: kind.map(str::to_owned),
        power_shell: power_shell.map(str::to_owned),
        cmd: cmd.map(str::to_owned),
    }
}

fn change(kind: Option<&str>, power_shell: Option<&str>, cmd: Option<&str>) -> DefaultShellChange {
    DefaultShellChange {
        kind: kind.map(str::to_owned),
        power_shell: power_shell.map(str::to_owned),
        cmd: cmd.map(str::to_owned),
    }
}

#[test]
fn empty_prefs_show_gui_defaults() {
    let view = view(&StoredPrefs::default(), true);
    assert_eq!(view.kind, KIND_POWER_SHELL);
    assert_eq!(view.kinds, vec![KIND_POWER_SHELL, KIND_CMD]);
    assert_eq!(
        view.command_lines.power_shell,
        DEFAULT_POWERSHELL_COMMAND_LINE
    );
    assert_eq!(view.command_lines.cmd, DEFAULT_CMD_COMMAND_LINE);
    assert!(view.editable);
}

#[test]
fn legacy_defaults_and_empty_strings_show_new_defaults() {
    let view = view(
        &stored(
            Some("weird"),
            Some("powershell.exe -NoLogo -NoProfile -NoExit"),
            Some(""),
        ),
        true,
    );
    assert_eq!(view.kind, KIND_POWER_SHELL);
    assert_eq!(
        view.command_lines.power_shell,
        DEFAULT_POWERSHELL_COMMAND_LINE
    );
    assert_eq!(view.command_lines.cmd, DEFAULT_CMD_COMMAND_LINE);
    let view = super::view(&stored(None, None, Some("cmd.exe /Q /D /K")), true);
    assert_eq!(view.command_lines.cmd, DEFAULT_CMD_COMMAND_LINE);
}

#[test]
fn custom_values_are_kept() {
    let view = view(
        &stored(Some("cmd"), Some("pwsh -NoExit"), Some("cmd /K echo")),
        true,
    );
    assert_eq!(view.kind, KIND_CMD);
    assert_eq!(view.command_lines.power_shell, "pwsh -NoExit");
    assert_eq!(view.command_lines.cmd, "cmd /K echo");
}

#[test]
fn non_windows_is_bash_only_and_read_only() {
    let view = view(&stored(Some("cmd"), None, None), false);
    assert_eq!(view.kind, KIND_BASH);
    assert_eq!(view.kinds, vec![KIND_BASH]);
    assert!(!view.editable);
    assert_eq!(
        plan_writes(&change(Some("cmd"), None, None), false),
        Err(ChangeProblem::NotEditable)
    );
}

#[test]
fn kind_is_validated_and_canonicalized() {
    assert_eq!(
        plan_writes(&change(Some("powershell"), None, None), true),
        Ok(vec![(PREF_KEY_DEFAULT_SHELL, KIND_POWER_SHELL.to_owned())])
    );
    assert_eq!(
        plan_writes(&change(Some("cmd"), None, None), true),
        Ok(vec![(PREF_KEY_DEFAULT_SHELL, KIND_CMD.to_owned())])
    );
    for bad in ["bash", "zsh", ""] {
        assert_eq!(
            plan_writes(&change(Some(bad), Some("pwsh"), None), true),
            Err(ChangeProblem::BadKind),
            "{bad}"
        );
    }
}

#[test]
fn command_lines_are_trimmed_and_empty_resets() {
    let writes = plan_writes(&change(None, Some("  pwsh -NoExit  "), Some("   ")), true).unwrap();
    assert_eq!(
        writes,
        vec![
            (PREF_KEY_POWERSHELL_COMMAND_LINE, "pwsh -NoExit".to_owned()),
            (
                PREF_KEY_CMD_COMMAND_LINE,
                DEFAULT_CMD_COMMAND_LINE.to_owned()
            ),
        ]
    );
}

#[test]
fn nothing_to_change_is_rejected() {
    assert_eq!(
        plan_writes(&DefaultShellChange::default(), true),
        Err(ChangeProblem::Empty)
    );
}

#[test]
fn editable_follows_platform_default() {
    assert_eq!(
        editable(),
        TerminalShellKind::default_for_platform() != TerminalShellKind::Bash
    );
}

#[test]
fn apply_writes_the_same_keys_resolve_shell_reads() {
    let dir = tempfile::tempdir().unwrap();
    let writes = plan_writes(&change(Some("cmd"), None, Some("cmd.exe /K echo hi")), true).unwrap();
    apply(dir.path(), &writes, SettingsInitiator::Terminal).unwrap();
    let stored = read_stored(dir.path());
    assert_eq!(stored.kind.as_deref(), Some(KIND_CMD));
    assert_eq!(stored.cmd.as_deref(), Some("cmd.exe /K echo hi"));
    assert_eq!(stored.power_shell, None);
}

#[test]
fn changed_payload_has_key_and_value() {
    let payload =
        crate::commands::ui_preferences::ui_pref_changed_payload(PREF_KEY_DEFAULT_SHELL, KIND_CMD);
    assert_eq!(payload["key"], PREF_KEY_DEFAULT_SHELL);
    assert_eq!(payload["value"], KIND_CMD);
}

#[test]
fn changed_fields_name_what_was_written() {
    assert_eq!(
        changed_fields(&[PREF_KEY_DEFAULT_SHELL]),
        [CHANGED_FIELD_KIND]
    );
    assert_eq!(
        changed_fields(&[PREF_KEY_CMD_COMMAND_LINE, PREF_KEY_POWERSHELL_COMMAND_LINE]),
        [CHANGED_FIELD_COMMAND_LINES]
    );
    assert_eq!(
        changed_fields(&[PREF_KEY_POWERSHELL_COMMAND_LINE, PREF_KEY_DEFAULT_SHELL]),
        [CHANGED_FIELD_KIND, CHANGED_FIELD_COMMAND_LINES]
    );
    assert!(changed_fields(&["chat.expandProcessFolds"]).is_empty());
    assert!(changed_fields(&[]).is_empty());
}
