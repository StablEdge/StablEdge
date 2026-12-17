//! `/models` 的单测：假宿主按「方法 + 路径」回预先写好的应答，并记下调用顺序。

use std::collections::HashMap;

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::core::{self, Host};
use super::discovery::{self, Draft};
use super::wire::methods;
use super::*;
use crate::i18n::{t, tf};
use crate::msg::RemoteError;
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

/// 假宿主：`me.config.request` 按 `"<HTTP 方法> <路径>"` 查表，其余按桥方法名查；没写的回宿主错误。
#[derive(Default)]
struct Fake {
    routes: HashMap<String, Value>,
    calls: Vec<(String, Value)>,
}

impl Fake {
    fn on(mut self, key: &str, reply: Value) -> Self {
        self.routes.insert(key.to_owned(), reply);
        self
    }

    /// 配置接口的 2xx 应答。
    fn ok(self, route: &str, body: Value) -> Self {
        self.on(route, json!({ "status": 200, "body": body }))
    }

    fn trail(&self) -> Vec<&str> {
        self.calls.iter().map(|(key, _)| key.as_str()).collect()
    }

    fn params(&self, key: &str) -> Vec<&Value> {
        self.calls
            .iter()
            .filter(|(k, _)| k == key)
            .map(|(_, p)| p)
            .collect()
    }
}

impl Host for Fake {
    fn call(&mut self, method: &str, params: Value) -> Result<Value, RemoteError> {
        let key = if method == methods::CONFIG_REQUEST {
            let verb = params["method"].as_str().unwrap_or_default();
            format!("{verb} {}", params["path"].as_str().unwrap_or_default())
        } else {
            method.to_owned()
        };
        self.calls.push((key.clone(), params));
        self.routes.get(&key).cloned().ok_or_else(|| RemoteError {
            code: "UNSCRIPTED".to_owned(),
            message: key,
            ..RemoteError::default()
        })
    }
}

fn press(models: &mut MeModels, host: &mut Fake, keys: &[KeyCode]) {
    for key in keys {
        models.key(*key, host);
    }
}

fn typed(text: &str) -> Vec<KeyCode> {
    text.chars().map(KeyCode::Char).collect()
}

#[test]
fn path_segments_are_encoded_like_encode_uri_component() {
    assert_eq!(core::seg("keychain:p/1"), "keychain%3Ap%2F1");
    assert_eq!(core::seg("a-b_c.d~e"), "a-b_c.d~e");
    assert_eq!(
        core::key_path("p", "keychain:p/1"),
        "/v1/config/providers/p/keys/keychain%3Ap%2F1"
    );
}

#[test]
fn key_refs_and_the_next_slot() {
    assert_eq!(core::parse_key_ref("keychain:p/2"), Some(("p", "2")));
    assert_eq!(core::parse_key_ref("env:OPENAI_API_KEY"), None);
    let keys = [
        json!({"key_ref": "keychain:p/1"}),
        json!({"key_ref": "keychain:p/3"}),
        json!({"key_ref": "env:X"}),
        json!({"key_ref": "keychain:q/9"}),
    ];
    assert_eq!(core::next_slot("p", &keys), "4");
    assert_eq!(core::next_slot("p", &[]), "1");
}

#[test]
fn non_2xx_becomes_a_failure_with_the_core_code() {
    let mut host = Fake::default()
        .on(
            "GET /v1/config/providers",
            json!({"status": 409, "body": {"error_code": "MODEL_CONFIG_REVISION_CONFLICT", "message": "x"}}),
        )
        .on(
            "GET /v1/config/models",
            json!({"status": 500, "body": {"error_code": "BOOM"}}),
        );
    let failure = core::get(&mut host, "/v1/config/providers").unwrap_err();
    assert_eq!(failure.status, 409);
    assert_eq!(failure.text(), t("settings:meCore.error.revisionConflict"));
    let failure = core::get(&mut host, "/v1/config/models").unwrap_err();
    assert_eq!(
        failure.text(),
        tf("settings:meCore.error.other", &[("code", "BOOM")])
    );
    // 宿主自己拒绝：状态 0，带宿主的码。
    let failure = core::get(&mut host, "/v1/config/provider-types").unwrap_err();
    assert_eq!((failure.status, failure.code.as_str()), (0, "UNSCRIPTED"));
}

#[test]
fn writes_fetch_the_current_revision_first() {
    let mut host = Fake::default()
        .ok("GET /v1/config/providers/p", json!({"revision": "r7"}))
        .ok("PATCH /v1/config/providers/p", json!({}))
        .ok("GET /v1/config/models/m", json!({"revision": "r2"}))
        .ok("DELETE /v1/config/models/m", json!({}));
    core::patch(
        &mut host,
        "/v1/config/providers/p",
        json!({"enabled": false}),
    )
    .unwrap();
    let body = host.params("PATCH /v1/config/providers/p")[0]["body"].clone();
    assert_eq!(body, json!({"enabled": false, "revision": "r7"}));
    core::delete(&mut host, "/v1/config/models/m").unwrap();
    let query = host.params("DELETE /v1/config/models/m")[0]["query"].clone();
    assert_eq!(query, json!({"revision": "r2"}));
}

#[test]
fn removing_a_provider_deletes_models_then_provider_then_only_its_own_keys() {
    let mut host = Fake::default()
        .ok("GET /v1/config/models", json!({"items": [{"model_id": "m1"}]}))
        .ok("GET /v1/config/models/m1", json!({"revision": "a"}))
        .ok("DELETE /v1/config/models/m1", json!({}))
        .ok(
            "GET /v1/config/providers/p/keys",
            json!({"items": [{"key_ref": "keychain:p/1"}, {"key_ref": "env:X"}, {"key_ref": "keychain:other/2"}]}),
        )
        .ok("GET /v1/config/providers/p", json!({"revision": "b"}))
        .ok("DELETE /v1/config/providers/p", json!({}))
        .on(methods::KEY_DELETE, json!({}));
    providers::remove_provider(&mut host, "p").unwrap();
    assert_eq!(
        host.trail(),
        [
            "GET /v1/config/models",
            "GET /v1/config/models/m1",
            "DELETE /v1/config/models/m1",
            "GET /v1/config/providers/p/keys",
            "GET /v1/config/providers/p",
            "DELETE /v1/config/providers/p",
            methods::KEY_DELETE,
        ]
    );
    assert_eq!(
        host.params("GET /v1/config/models")[0]["query"]["provider"],
        "p"
    );
    assert_eq!(
        host.params(methods::KEY_DELETE)[0],
        &json!({"provider": "p", "slot": "1"})
    );
}

#[test]
fn old_cores_get_only_the_three_basic_capability_fields() {
    let old = json!({"id": "m", "context_window": 128000,
        "capabilities": {"vision": true, "thinking": false, "tools": true}});
    assert_eq!(
        discovery::bulk_input(&old),
        json!({"provider_model_name": "m", "context_window": 128000, "is_multimodal": true, "has_thinking": false})
    );
    let rich = json!({"id": "m", "context_window": null, "max_output_tokens": 8192,
        "default_thinking": null, "capabilities": {"tools": true}});
    assert_eq!(
        discovery::bulk_input(&rich),
        json!({"provider_model_name": "m", "max_output_tokens": 8192, "supports_tools": true})
    );
}

#[test]
fn bulk_create_falls_back_to_one_by_one_on_old_cores() {
    let mut host = Fake::default()
        .ok("GET /v1/config/providers/p", json!({"revision": "r"}))
        .on(
            "POST /v1/config/providers/p/models:bulk",
            json!({"status": 404, "body": {}}),
        )
        .ok("POST /v1/config/models", json!({}));
    let models = vec![json!({"provider_model_name": "qwen/qwen3:8b"})];
    discovery::bulk_create(&mut host, "p", models).unwrap();
    let bulk = host.params("POST /v1/config/providers/p/models:bulk")[0]["body"].clone();
    assert_eq!(bulk["expected_revision"], "r");
    assert_eq!(
        host.params("POST /v1/config/models")[0]["body"],
        json!({"model_id": "qwen-qwen3:8b", "provider_id": "p", "config": {"provider_model_name": "qwen/qwen3:8b"}})
    );
}

fn draft(base_url: &str, key_written: bool) -> Draft {
    Draft {
        provider_id: "ollama".to_owned(),
        preset: json!({"id": "ollama", "group": "local"}),
        connection: json!({"id": "default", "base_url": "http://127.0.0.1:11434/v1"}),
        base_url: base_url.to_owned(),
        key_written,
    }
}

#[test]
fn draft_discovery_sends_only_what_differs_from_the_preset() {
    let mut host = Fake::default().ok(
        "POST /v1/config/model-discovery",
        json!({"ok": true, "models": []}),
    );
    discovery::discover_draft(&mut host, &draft("http://127.0.0.1:11434/v1", false)).unwrap();
    discovery::discover_draft(&mut host, &draft("http://10.0.0.2:11434/v1", true)).unwrap();
    let sent = host.params("POST /v1/config/model-discovery");
    assert_eq!(
        sent[0]["body"],
        json!({"preset_id": "ollama", "connection_id": "default"})
    );
    assert_eq!(
        sent[1]["body"],
        json!({"preset_id": "ollama", "connection_id": "default",
            "base_url": "http://10.0.0.2:11434/v1", "key_ref": "keychain:ollama/1"})
    );
}

#[test]
fn untrusted_origin_comes_from_the_core() {
    let blocked: Result<Value, core::Failure> =
        Ok(json!({"ok": false, "error": {"code": "ORIGIN_NOT_TRUSTED",
        "detail": {"origin": "https://api.example.com"}}}));
    assert_eq!(
        discovery::untrusted_origin(&blocked).as_deref(),
        Some("https://api.example.com")
    );
    let auth: Result<Value, core::Failure> =
        Ok(json!({"ok": false, "error": {"code": "PROVIDER_AUTH_FAILED"}}));
    assert_eq!(discovery::untrusted_origin(&auth), None);
}

#[test]
fn default_selection_follows_the_graphical_version() {
    let models = json!({"ok": true, "models": [
        {"id": "a", "kind": "chat"},
        {"id": "b", "kind": "embedding"},
        {"id": "c", "kind": "chat", "configured_as": "c"},
        {"id": "d", "kind": "chat", "hint_source": "preset"},
    ]});
    let marks = |draft: Draft| -> Vec<String> {
        let page = select::SelectPage::for_draft(draft, Ok(models.clone()));
        let view = page.view(THEME.glyphs());
        view.rows
            .iter()
            .map(|row| row.left[..3].to_owned())
            .collect()
    };
    // 本机服务：对话模型全勾；已添加的、非对话的不勾。
    assert_eq!(marks(draft("", false)), ["[x]", "[ ]", "[ ]", "[x]"]);
    // 云服务：只勾核心按预设补过字段的。
    let mut cloud = draft("", false);
    cloud.preset = json!({"id": "x", "group": "cloud"});
    assert_eq!(marks(cloud), ["[ ]", "[ ]", "[ ]", "[x]"]);
}

fn first_run_host(state: &str, providers: Value) -> Fake {
    let preset = json!({"id": "ollama", "group": "local", "order": 1, "label": "Ollama",
        "key": {"required": false},
        "connections": [{"id": "default", "type": "openai", "base_url": "http://127.0.0.1:11434/v1"}]});
    Fake::default()
        .on(methods::STATUS, json!({"state": state}))
        .ok("GET /v1/config/providers", json!({"items": providers}))
        .ok(
            "GET /v1/config/provider-presets",
            json!({"items": [preset]}),
        )
        .ok("GET /v1/config/provider-types", json!({"items": []}))
        .ok("GET /v1/config/local-services", json!({"items": []}))
}

#[test]
fn first_run_opens_add_provider_only_when_ready_and_empty() {
    let mut host = first_run_host("ready", json!([]));
    let mut models = MeModels::new(true);
    models.load(&mut host);
    assert!(models.decided() && models.wizard_shown());

    let mut host = first_run_host("starting", json!([]));
    let mut models = MeModels::new(true);
    models.load(&mut host);
    assert!(!models.decided() && !models.wizard_shown());
    assert!(!host.trail().contains(&"GET /v1/config/providers"));

    let mut host = first_run_host("ready", json!([{"id": "p", "status": "ok"}]));
    let mut models = MeModels::new(true);
    models.load(&mut host);
    assert!(models.decided() && !models.wizard_shown());
}

#[test]
fn refusing_to_trust_the_origin_removes_the_draft_key() {
    let blocked = json!({"ok": false, "error": {"code": "ORIGIN_NOT_TRUSTED",
        "detail": {"origin": "https://api.example.com"}}});
    let mut host = first_run_host("ready", json!([]))
        .on(methods::KEY_SET, json!({}))
        .on(methods::KEY_DELETE, json!({}))
        .on(methods::ORIGINS_TRUST, json!({}))
        .ok("POST /v1/config/model-discovery", blocked);
    let mut models = MeModels::new(true);
    models.load(&mut host);
    // 选第一家 → 地址用默认 → 填 Key → 拉列表 → 问信任。
    press(&mut models, &mut host, &[KeyCode::Enter, KeyCode::Enter]);
    press(&mut models, &mut host, &typed("sk"));
    press(&mut models, &mut host, &[KeyCode::Enter]);
    assert_eq!(
        host.params(methods::KEY_SET)[0],
        &json!({"provider": "ollama", "slot": "1", "secret": "sk"})
    );
    // 同意：按核心给的地址信任，再拉一次。
    press(&mut models, &mut host, &[KeyCode::Char('y')]);
    assert_eq!(
        host.params(methods::ORIGINS_TRUST)[0],
        &json!({"key_ref": "keychain:ollama/1", "origins": ["https://api.example.com"]})
    );
    assert_eq!(host.params("POST /v1/config/model-discovery").len(), 2);
    // 再问时拒绝：草稿 Key 删掉。
    press(&mut models, &mut host, &[KeyCode::Char('n')]);
    assert_eq!(host.trail().last(), Some(&methods::KEY_DELETE));
}

#[test]
fn token_inputs_accept_k_and_m_within_the_core_ranges() {
    let context = (1024, 10_000_000);
    assert_eq!(model::parse_tokens("128K", context), Some(128_000));
    assert_eq!(model::parse_tokens("1m", context), Some(1_000_000));
    assert_eq!(model::parse_tokens("1,048,576", context), Some(1_048_576));
    assert_eq!(model::parse_tokens("512", context), None);
    assert_eq!(model::parse_tokens("abc", context), None);
    assert_eq!(model::parse_tokens("0.5k", (1, 1_000_000)), Some(500));
}

#[test]
fn manual_values_are_recorded_in_user_overrides() {
    let priced = json!({"config": {"user_overrides": ["pricing"]}});
    assert_eq!(
        model::int_patch(&priced, "context_window", Some(1000)),
        json!({"config": {"context_window": 1000, "user_overrides": ["pricing", "context_window"]}})
    );
    let manual = json!({"config": {"user_overrides": ["max_output_tokens"]}});
    assert_eq!(
        model::int_patch(&manual, "max_output_tokens", None),
        json!({"config": {"max_output_tokens": null, "user_overrides": null}})
    );
}

#[test]
fn core_status_banner() {
    assert_eq!(
        core::core_banner(&json!({"state": "ready", "version": "1"})),
        None
    );
    assert_eq!(
        core::core_banner(
            &json!({"state": "failed", "code": "ME_CORE_DB_TOO_NEW", "message": "x"})
        ),
        Some(t("settings:meCore.status.dbTooNew"))
    );
    assert_eq!(
        core::core_banner(&json!({"state": "restarting", "attempt": 2})),
        Some(tf("settings:meCore.status.restarting", &[("attempt", "2")]))
    );
}

#[test]
fn provider_names_keep_what_the_user_typed() {
    let preset = json!({"id": "deepseek", "label": "DeepSeek", "display_names": {"zh-CN": "深度求索", "en-US": "DeepSeek"}});
    let typed = json!({"id": "deepseek", "name": "My key"});
    assert_eq!(core::provider_name(&typed, Some(&preset), None), "My key");
    let auto = json!({"id": "deepseek", "name": "deepseek"});
    let shown = core::provider_name(&auto, Some(&preset), None);
    assert!(
        ["深度求索", "DeepSeek"].contains(&shown.as_str()),
        "{shown}"
    );
    let custom = json!({"id": "gw", "type": "openai", "name": ""});
    assert_eq!(
        core::provider_name(&custom, None, Some("OpenAI compatible")),
        "OpenAI compatible"
    );
    assert_eq!(core::provider_name(&custom, None, None), "gw");
}

#[test]
fn the_key_method_is_scrubbed_like_every_secret_method() {
    assert!(crate::protocol::secret_methods::is_sensitive(
        methods::KEY_SET
    ));
}

/// 线上名和宿主那一份对得上：桥方法、推送、能力（`protocol_me.rs`），配置路径在白名单里（`config_proxy.rs`）。
#[test]
fn wire_names_match_the_host() {
    let host = |rel: &str| {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(rel);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    };
    let bridge = host("../src-tauri/src/tui_bridge/protocol_me.rs");
    for name in [
        methods::STATUS,
        methods::RESTART,
        methods::CONFIG_REQUEST,
        methods::KEY_SET,
        methods::KEY_DELETE,
        methods::ORIGINS_TRUST,
        wire::events::CORE_STATUS,
        wire::CAPABILITY,
    ] {
        assert!(bridge.contains(&format!("\"{name}\"")), "{name}");
    }
    let proxy = host("../src-tauri/src/me_core/config_proxy.rs");
    let routes = [
        wire::routes::PROVIDERS.to_owned(),
        wire::routes::MODELS.to_owned(),
        wire::routes::PROVIDER_TYPES.to_owned(),
        wire::routes::PRESETS.to_owned(),
        wire::routes::DISCOVERY.to_owned(),
        wire::routes::LOCAL_SERVICES.to_owned(),
        format!("{}/{{}}/{}", wire::routes::PROVIDERS, wire::routes::BULK),
        format!("{}/{{}}/{}", wire::routes::PROVIDERS, wire::routes::TEST),
        format!("{}/{{}}/{}", wire::routes::MODELS, wire::routes::TEST),
    ];
    for route in routes {
        assert!(proxy.contains(&format!("\"{route}\"")), "{route}");
    }
}
