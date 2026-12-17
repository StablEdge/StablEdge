use std::sync::Arc;

use super::*;

/// 用例共用的运行时声明。刻意不引用 IndexTTS 的真实取值：宿主侧的行为不该依赖
/// 某个具体插件，用例也一样。
pub(super) fn sample_spec() -> AiRuntimeSpec {
    AiRuntimeSpec::for_tests("com.example.runtime", sample_declaration())
}

pub(super) fn sample_declaration() -> crate::plugin::manifest::ai_runtime::PluginAiRuntime {
    serde_json::from_value(serde_json::json!({
        "source": {
            "repository": "https://github.com/example-org/example-runtime.git",
            "revision": "0123456789abcdef0123456789abcdef01234567"
        },
        "python": {
            "version": "3.11",
            "extras": ["webui"],
            "torch_backend": { "gpu": "auto", "cpu": "cpu" }
        },
        "companion": {
            "resource_id": "companion-server",
            "entry": "server.py",
            "working_directory": "src",
            "python_paths": ["src"],
            "gpu_args": ["--fp16"]
        },
        "model": {
            "repository": "ExampleTeam/ExampleModel",
            "revision": "89abcdef0123456789abcdef0123456789abcdef",
            "approx_gib": 5.9,
            "legacy_dir": "checkpoints",
            "files": ["config.yaml", "nested-dir/model.safetensors"]
        },
        "hardware": { "min_vram_gib": 6, "install_gib": { "gpu": 8, "cpu": 2 } },
        "headroom_gib": 32,
        "endpoints": {
            "health": "/v1/health",
            "requests": {
                "synthesize": {
                    "path": "/v1/synthesize",
                    "timeout_secs": 900,
                    "fields": [{ "name": "text", "required": true }],
                    "blobs": [{ "name": "speaker_audio", "required": true, "file_name": "speaker.wav" }],
                    "response": { "kind": "blob", "file_name": "out.wav" }
                }
            }
        }
    }))
    .expect("sample declaration parses")
}

#[tokio::test]
async fn fresh_runtime_reports_not_installed() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service =
        AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
    let status = service.status(64 * 1024 * 1024 * 1024).await;
    assert_eq!(status.state, "not_installed");
    assert!(!status.installed);
    assert!(!status.running);
}

#[test]
fn installed_requires_matching_marker_and_complete_runtime_layout() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service =
        AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
    let current = service.current();
    std::fs::create_dir_all(&current).unwrap();
    std::fs::write(current.join(".installed"), "wrong-revision").unwrap();
    assert!(!service.installed());

    let required = [
        project_python_exe(&current.join("src")),
        bootstrap_uv_exe(&current),
        current
            .join("companion")
            .join(service.spec().companion_entry()),
    ];
    for path in required {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"present").unwrap();
    }
    let python_home = current.join("python-home");
    std::fs::create_dir_all(&python_home).unwrap();
    std::fs::write(
        current.join("src").join(".venv").join("pyvenv.cfg"),
        format!("home = {}\n", python_home.display()),
    )
    .unwrap();
    assert!(!service.installed(), "错误 revision 不能冒充完整安装");

    std::fs::write(current.join(".installed"), service.spec().revision()).unwrap();
    assert!(service.installed());
    std::fs::remove_file(project_python_exe(&current.join("src"))).unwrap();
    assert!(!service.installed(), "关键文件丢失后必须降级为未安装");
}

#[cfg(windows)]
#[test]
fn service_repairs_legacy_python_layout_and_staging_path() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let runtime_root = runtimes_root(root.path()).join("com.example.runtime");
    let current = runtime_root.join("current");
    let version = "cpython-3.11.13-windows-x86_64-none";
    let legacy_home = current.join("python").join(version);
    std::fs::create_dir_all(&legacy_home).unwrap();
    let config = current.join("src").join(".venv").join("pyvenv.cfg");
    std::fs::create_dir_all(config.parent().unwrap()).unwrap();
    let stale_home = runtime_root
        .join(".stg-deadbeef")
        .join("python")
        .join(version);
    std::fs::write(&config, format!("home = {}\n", stale_home.display())).unwrap();

    let _service =
        AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());

    let stable_home = runtime_root.join("python").join(version);
    assert!(stable_home.is_dir());
    assert!(!current.join("python").exists());
    assert_eq!(
        std::fs::read_to_string(config).unwrap(),
        format!("home = {}\n", stable_home.display())
    );
}

#[tokio::test]
async fn install_rejects_budget_too_small_before_writing() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service = Arc::new(AiRuntimeService::new_for_tests(
        root.path().to_owned(),
        resources.path().to_owned(),
    ));
    let error = service
        .install(Vec::new(), 512 * 1024 * 1024)
        .await
        .unwrap_err();
    assert!(error.starts_with("AI_RUNTIME_BUDGET_TOO_SMALL"));
    assert!(!service.root().exists());
}

/// 运行时目录按 plugin_id 分栏：两个 AI 插件共存时不能互相踩到对方的字节。
#[test]
fn runtime_root_is_scoped_per_plugin() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service =
        AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
    assert!(service.root().ends_with("com.example.runtime"));
    assert_eq!(
        service.root().parent(),
        Some(runtimes_root(root.path()).as_path())
    );
}

#[test]
fn companion_refresh_replaces_only_the_script() {
    let root = tempfile::tempdir().unwrap();
    let script = root.path().join("companion").join("server.py");
    std::fs::create_dir_all(script.parent().unwrap()).unwrap();
    std::fs::write(&script, b"old").unwrap();
    std::fs::write(root.path().join("keep.txt"), b"runtime data").unwrap();

    refresh_companion(&script, b"new signed companion").unwrap();

    assert_eq!(std::fs::read(&script).unwrap(), b"new signed companion");
    assert_eq!(
        std::fs::read(root.path().join("keep.txt")).unwrap(),
        b"runtime data"
    );
    assert_eq!(
        std::fs::read_dir(script.parent().unwrap()).unwrap().count(),
        1,
        "临时文件与备份必须清理"
    );
}

/// 状态快照里的模型信息来自声明，宿主不内置任何仓库名。
#[tokio::test]
async fn status_reports_the_declared_model() {
    let root = tempfile::tempdir().unwrap();
    let resources = tempfile::tempdir().unwrap();
    let service =
        AiRuntimeService::new_for_tests(root.path().to_owned(), resources.path().to_owned());
    let status = service.status(64 << 30).await;
    assert_eq!(status.plugin_id, "com.example.runtime");
    assert_eq!(status.model_repo, "ExampleTeam/ExampleModel");
    assert_eq!(status.model_missing.len(), 2);
}
