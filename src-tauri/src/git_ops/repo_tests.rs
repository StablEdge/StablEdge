use super::*;

#[test]
fn default_excludes_are_appended_to_existing_exclude_file() {
    let dir = tempfile::tempdir().unwrap();
    let info = dir.path().join(c::GIT_DIR_NAME).join("info");
    std::fs::create_dir_all(&info).unwrap();
    std::fs::write(info.join("exclude"), "# keep me").unwrap();

    write_default_excludes(dir.path()).unwrap();

    let text = std::fs::read_to_string(info.join("exclude")).unwrap();
    assert!(text.starts_with("# keep me\n"));
    assert!(text.lines().any(|line| line == "node_modules/"));
}

#[test]
fn detects_an_enclosing_repository() {
    let dir = tempfile::tempdir().unwrap();
    let child = dir.path().join("sub");
    std::fs::create_dir(&child).unwrap();
    std::fs::create_dir(dir.path().join(c::GIT_DIR_NAME)).unwrap();
    assert!(inside_other_repo(&child));
}

#[tokio::test]
async fn does_not_wrap_a_folder_that_holds_its_own_repositories() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("backend").join(c::GIT_DIR_NAME)).unwrap();

    let response = ensure_repo_at(dir.path(), None, &[])
        .await
        .expect("left untouched");

    assert!(!response.initialized);
    assert!(!dir.path().join(c::GIT_DIR_NAME).exists());
}

// ---- 身份：用临时文件顺替全局配置，不碰开发机上的 ~/.gitconfig ----

fn git_available() -> bool {
    let mut cmd = std::process::Command::new(crate::git_bin::git_bin());
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

struct IsolatedConfig {
    _dir: tempfile::TempDir,
    global: PathBuf,
}

impl IsolatedConfig {
    fn new(initial: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let global = dir.path().join("gitconfig");
        std::fs::write(&global, initial).unwrap();
        Self { _dir: dir, global }
    }

    fn envs(&self) -> Vec<(&'static str, String)> {
        vec![
            (
                "GIT_CONFIG_GLOBAL",
                self.global.to_string_lossy().to_string(),
            ),
            ("GIT_CONFIG_NOSYSTEM", "1".to_string()),
        ]
    }

    fn global_text(&self) -> String {
        std::fs::read_to_string(&self.global).unwrap()
    }
}

async fn init_with(
    root: &Path,
    identity: Option<&GitIdentityInput>,
    config: &IsolatedConfig,
) -> Result<EnsureRepoResponse, GitStatusError> {
    let owned = config.envs();
    let envs: Vec<(&str, &str)> = owned.iter().map(|(k, v)| (*k, v.as_str())).collect();
    ensure_repo_at(root, identity, &envs).await
}

fn input(name: &str, email: &str, scope: GitIdentityScope) -> GitIdentityInput {
    GitIdentityInput {
        name: name.to_string(),
        email: email.to_string(),
        scope,
    }
}

fn local_config(root: &Path) -> String {
    std::fs::read_to_string(root.join(c::GIT_DIR_NAME).join("config")).unwrap()
}

#[tokio::test]
async fn missing_identity_is_reported_before_creating_git_dir() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let config = IsolatedConfig::new("");

    let error = init_with(dir.path(), None, &config)
        .await
        .expect_err("no identity anywhere");

    assert_eq!(error.code, codes::IDENTITY_MISSING);
    assert!(!dir.path().join(c::GIT_DIR_NAME).exists());
}

#[tokio::test]
async fn uses_existing_global_identity_without_writing_a_placeholder() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let config = IsolatedConfig::new("[user]\n\tname = Alice\n\temail = alice@example.invalid\n");

    let response = init_with(dir.path(), None, &config).await.expect("init ok");

    assert!(response.initialized);
    let local = local_config(dir.path());
    assert!(!local.contains("StablEdge"));
    assert!(!local.contains("[user]"));
}

#[tokio::test]
async fn local_identity_is_written_only_to_the_new_repo() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let config = IsolatedConfig::new("");
    let identity = input(" Bob ", "bob@example.invalid", GitIdentityScope::Local);

    let response = init_with(dir.path(), Some(&identity), &config)
        .await
        .expect("init ok");

    assert!(response.initialized);
    assert!(local_config(dir.path()).contains("name = Bob"));
    assert!(config.global_text().is_empty());
}

#[tokio::test]
async fn global_identity_is_written_to_global_config() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let config = IsolatedConfig::new("");
    let identity = input("Carol", "carol@example.invalid", GitIdentityScope::Global);

    init_with(dir.path(), Some(&identity), &config)
        .await
        .expect("init ok");

    assert!(config.global_text().contains("name = Carol"));
    assert!(!local_config(dir.path()).contains("[user]"));
}

#[tokio::test]
async fn invalid_identity_is_rejected_without_side_effects() {
    if !git_available() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let config = IsolatedConfig::new("");
    for identity in [
        input(
            "Eve\n[core]",
            "eve@example.invalid",
            GitIdentityScope::Global,
        ),
        input("  ", "eve@example.invalid", GitIdentityScope::Local),
        input("Eve", "not-an-email", GitIdentityScope::Local),
    ] {
        let error = init_with(dir.path(), Some(&identity), &config)
            .await
            .expect_err("invalid identity");
        assert_eq!(error.code, codes::IDENTITY_MISSING);
    }
    assert!(!dir.path().join(c::GIT_DIR_NAME).exists());
    assert!(config.global_text().is_empty());
}
