use super::*;
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Default)]
struct Fake {
    env: HashMap<&'static str, &'static str>,
    secrets: HashMap<&'static str, &'static str>,
    workspace: Option<PathBuf>,
    shared: bool,
}

impl VarSource for Fake {
    fn host_env(&self, name: &str) -> Option<String> {
        self.env.get(name).map(|v| (*v).to_owned())
    }
    fn secret(&self, name: &str) -> Option<String> {
        self.secrets.get(name).map(|v| (*v).to_owned())
    }
    fn user_home(&self) -> Option<String> {
        Some("/home/u".into())
    }
    fn workspace_folder(&self) -> Option<&Path> {
        self.workspace.as_deref()
    }
    fn project_shared(&self) -> bool {
        self.shared
    }
}

fn fake() -> Fake {
    Fake {
        env: [
            ("HOST", "example"),
            ("GITHUB_TOKEN", "ghp_x"),
            ("STABLEDGE_TOKEN", "app"),
        ]
        .into(),
        secrets: [("mcp/gh/TOKEN", "s3cret")].into(),
        workspace: Some(PathBuf::from("/repo/proj")),
        shared: false,
    }
}

#[test]
fn three_variable_syntaxes() {
    let source = fake();
    assert_eq!(expand("a-${HOST}", &source).unwrap().value, "a-example");
    assert_eq!(expand("${env:HOST}", &source).unwrap().value, "example");
    assert_eq!(expand("${MISSING:-dflt}", &source).unwrap().value, "dflt");
    assert_eq!(expand("${HOST:-dflt}", &source).unwrap().value, "example");
    assert_eq!(
        expand("$HOST literal", &source).unwrap().value,
        "$HOST literal"
    );
}

#[test]
fn builtin_variables() {
    let source = fake();
    assert_eq!(expand("${userHome}", &source).unwrap().value, "/home/u");
    assert_eq!(
        expand("${workspaceFolderBasename}", &source).unwrap().value,
        "proj"
    );
    assert_eq!(
        expand("${/}", &source).unwrap().value,
        std::path::MAIN_SEPARATOR.to_string()
    );
    let no_ws = Fake::default();
    assert_eq!(
        expand("${workspaceFolder}", &no_ws),
        Err(InterpolateError::Undefined("workspaceFolder".into()))
    );
}

#[test]
fn undefined_and_malformed() {
    let source = fake();
    assert_eq!(
        expand("${NOPE}", &source),
        Err(InterpolateError::Undefined("NOPE".into()))
    );
    assert_eq!(expand("${HOST", &source), Err(InterpolateError::Unclosed));
    assert!(matches!(
        expand("${input:token}", &source),
        Err(InterpolateError::Unsupported(_))
    ));
}

#[test]
fn secrets_are_collected_for_masking() {
    let source = fake();
    let out = expand("Bearer ${secret:mcp/gh/TOKEN}", &source).unwrap();
    assert_eq!(out.value, "Bearer s3cret");
    assert_eq!(out.secrets, vec![("mcp/gh/TOKEN".into(), "s3cret".into())]);
    assert_eq!(
        expand("${secret:OTHER}", &source),
        Err(InterpolateError::SecretMissing("OTHER".into()))
    );
}

#[test]
fn app_and_credential_variables_expand_empty() {
    let mut source = fake();
    let out = expand("${STABLEDGE_TOKEN}", &source).unwrap();
    assert_eq!(out.value, "");
    assert_eq!(out.warnings.len(), 1);
    assert_eq!(expand("${GITHUB_TOKEN}", &source).unwrap().value, "ghp_x");
    source.shared = true;
    let shared = expand("${GITHUB_TOKEN}", &source).unwrap();
    assert_eq!(shared.value, "");
    assert_eq!(shared.warnings.len(), 1);
}

#[test]
fn reference_detection() {
    assert!(is_reference("${GITHUB_TOKEN}"));
    assert!(is_reference(" ${secret:x} "));
    assert!(!is_reference("Bearer ${X}"));
    assert!(!is_reference("${A}${B}"));
    assert_eq!(
        secret_refs("x ${secret:a} ${B} ${secret:c}"),
        vec!["a", "c"]
    );
}
