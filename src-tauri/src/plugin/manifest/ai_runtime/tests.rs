use super::*;

fn sample() -> PluginAiRuntime {
    serde_json::from_value(serde_json::json!({
        "source": {
            "repository": "https://github.com/example-org/example-runtime.git",
            "revision": "0123456789abcdef0123456789abcdef01234567"
        },
        "python": {
            "version": "3.11",
            "extras": ["webui"],
            "packages": ["imageio-ffmpeg==0.6.0"],
            "torch_backend": { "gpu": "auto", "cpu": "cpu" }
        },
        "companion": {
            "resource_id": "companion-server",
            "entry": "runtime_api.py",
            "working_directory": "src",
            "python_paths": ["src"],
            "gpu_args": ["--fp16"]
        },
        "model": {
            "repository": "ExampleTeam/ExampleModel",
            "revision": "89abcdef0123456789abcdef0123456789abcdef",
            "approx_gib": 5.9,
            "legacy_dir": "checkpoints",
            "modelscope": { "repository": "ExampleTeam/ExampleModel", "revision": "master" },
            "files": ["config.yaml", "qwen0.6bemo4-merge/config.json"]
        },
        "hardware": { "min_vram_gib": 6, "install_gib": { "gpu": 8, "cpu": 2 } },
        "headroom_gib": 32,
        "endpoints": {
            "health": "/v1/health",
            "requests": {
                "synthesize": {
                    "path": "/v1/synthesize",
                    "timeout_secs": 900,
                    "confirmations": ["rights_confirmed"],
                    "fields": [{ "name": "text", "required": true }],
                    "constants": { "rights_confirmed": "true" },
                    "blobs": [{ "name": "speaker_audio", "required": true, "file_name": "speaker.wav" }],
                    "response": {
                        "kind": "blob",
                        "file_name": "output.wav",
                        "headers": ["x-runtime-duration-seconds"]
                    }
                }
            }
        }
    }))
    .expect("sample declaration parses")
}

#[test]
fn sample_declaration_is_accepted() {
    sample().validate().expect("sample is valid");
}

/// 白名单外的主机、明文 http、带凭据的地址都不能进——这是"沙箱外执行的代码
/// 从哪来"的唯一闸门。
#[test]
fn source_url_rejects_hosts_outside_the_allowlist() {
    for repository in [
        "https://evil.example.com/x/y.git",
        "http://github.com/a/b.git",
        "https://user:pass@github.com/a/b.git",
        "https://github.com/a/../../b.git",
        "https://github.com/a/b",
        "file:///tmp/a.git",
    ] {
        let mut declaration = sample();
        declaration.source.repository = repository.to_owned();
        assert!(declaration.validate().is_err(), "{repository} 不应通过校验");
    }
}

/// 分支名会让"装了什么代码"随上游漂移，签名对此毫无约束力。
#[test]
fn revision_must_be_a_full_commit_sha() {
    let mut declaration = sample();
    declaration.source.revision = "main".to_owned();
    assert!(declaration.validate().is_err());
}

#[test]
fn request_rejects_duplicate_part_names() {
    let mut declaration = sample();
    let request = declaration
        .endpoints
        .requests
        .get_mut("synthesize")
        .expect("request exists");
    request.fields.push(AiRuntimeField {
        name: "speaker_audio".to_owned(),
        required: false,
        default: None,
    });
    assert!(declaration.validate().is_err());
}

/// 换行会把 multipart 段值变成额外的头，属于注入。
#[test]
fn constant_values_reject_control_characters() {
    let mut declaration = sample();
    declaration
        .endpoints
        .requests
        .get_mut("synthesize")
        .expect("request exists")
        .constants
        .insert("x".to_owned(), "a\r\nContent-Type: evil".to_owned());
    assert!(declaration.validate().is_err());
}

#[test]
fn token_environment_aliases_are_strict_and_unique() {
    for aliases in [
        vec!["STABLEDGE_RUNTIME_TOKEN", "LEGACY_TOKEN"],
        vec!["legacy_token"],
        vec!["LEGACY_TOKEN", "LEGACY_TOKEN"],
    ] {
        let mut declaration = sample();
        declaration.companion.token_env_aliases = aliases.into_iter().map(str::to_owned).collect();
        assert!(declaration.validate().is_err());
    }

    let mut declaration = sample();
    declaration.companion.token_env_aliases = vec!["LEGACY_RUNTIME_TOKEN".to_owned()];
    declaration.validate().expect("legacy alias is valid");
}

#[test]
fn companion_paths_are_relative_and_unique() {
    for path in ["../src", "/src", "src\\nested", ".hidden"] {
        let mut declaration = sample();
        declaration.companion.working_directory = path.to_owned();
        assert!(declaration.validate().is_err(), "{path} 不应通过校验");
    }
    let mut declaration = sample();
    declaration.companion.python_paths = vec!["src".to_owned(), "src".to_owned()];
    assert!(declaration.validate().is_err());
}

/// 文本响应不落盘，配文件名说明这份声明有两种读法；blob 反过来必须有。
#[test]
fn response_file_name_must_match_the_kind() {
    for (kind, file_name) in [
        ("json", Some("out.json")),
        ("text", Some("out.txt")),
        ("blob", None),
        ("stream", None),
    ] {
        let mut declaration = sample();
        let response = &mut declaration
            .endpoints
            .requests
            .get_mut("synthesize")
            .expect("request exists")
            .response;
        response.kind = kind.to_owned();
        response.file_name = file_name.map(str::to_owned);
        assert!(declaration.validate().is_err(), "{kind} 不应通过校验");
    }
    for kind in ["json", "text"] {
        let mut declaration = sample();
        let response = &mut declaration
            .endpoints
            .requests
            .get_mut("synthesize")
            .expect("request exists")
            .response;
        response.kind = kind.to_owned();
        response.file_name = None;
        declaration.validate().expect("文本响应无需文件名");
    }
}

/// requirements 项目：路径规则与 companion 路径一致，且与 extras 互斥——
/// extras 是 pyproject 的概念，两者同时出现只能是配置错误。
#[test]
fn requirements_path_is_validated_and_excludes_extras() {
    let mut declaration = sample();
    declaration.python.extras = Vec::new();
    declaration.python.requirements = Some("requirements.txt".to_owned());
    declaration.validate().expect("requirements 项目应通过校验");

    for path in ["", "../requirements.txt", "/abs/requirements.txt"] {
        let mut declaration = sample();
        declaration.python.extras = Vec::new();
        declaration.python.requirements = Some(path.to_owned());
        assert!(declaration.validate().is_err(), "{path:?} 不应通过校验");
    }

    let mut declaration = sample();
    declaration.python.requirements = Some("requirements.txt".to_owned());
    assert!(
        declaration.validate().is_err(),
        "requirements 与 extras 并存不应通过校验"
    );
}

#[test]
fn model_files_reject_traversal_and_absolute_paths() {
    for file in ["../secrets", "/etc/passwd", "a/b/c/d.pt", "x\\y.pt"] {
        let mut declaration = sample();
        declaration.model.as_mut().expect("model").files = vec![file.to_owned()];
        assert!(declaration.validate().is_err(), "{file} 不应通过校验");
    }
}
