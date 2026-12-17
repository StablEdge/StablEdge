//! Q315 路由枚举：Gateway 上每一条路由都必须登记在 [`EXEC_CAP_ROUTES`]（执行类，handler 里接了
//! `issues::exec_cap`）或 [`EXEMPT`]（非执行类，写明原因）之一。路由清单从 `build_router` 与它
//! merge 的子路由（含 `routes::local_ability_routers` 聚合的 mcp / mcp_install / cli）源码里解析，
//! 不写固定列表：新增执行类路由漏接封顶、或新增路由没登记，测试都会挂。登记表在
//! `exec_cap_route_tables/`。

use std::collections::BTreeSet;

#[path = "exec_cap_route_tables/mod.rs"]
mod tables;
use tables::{
    BROWSER_EXEC_GATE, BROWSER_WRITE_GATE, CAP, CLI, EXEC_CAP_ROUTES, EXEC_GATE, EXEMPT,
    LOCAL_ABILITY, MCP_INSTALL_FORBIDDEN, MCP_INSTALL_SOURCES, MERGED, ROUTES_MOD, SERVER,
    SHELL_PROFILE, SKILL, WEB, WORKER, WORKSPACE_INVOKE,
};

const ROUTE_CALL: &str = ".route(";
const MERGE_CALL: &str = ".merge(";
const ROUTER_FN: &str = "::router";
const ROUTES_PREFIX: &str = "routes::";
const LOCAL_ABILITY_FN: &str = "local_ability_routers";
const CONTEXT_CHARS: usize = 80;
const MCP_INSTALL_DIR: &str = "mcp/install/";
const MCP_INSTALL_MOD: &str = "mcp/install/mod.rs";

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == ':'
}

/// `at` 所在行在它之前有没有 `//`：注释 / 文档注释里提到的 `.route(...)` 不是路由。
fn in_line_comment(source: &str, at: usize) -> bool {
    let line_start = source[..at].rfind('\n').map_or(0, |i| i + 1);
    source[line_start..at].contains("//")
}

fn unrecognized(source: &str, at: usize) -> ! {
    let context: String = source[at..].chars().take(CONTEXT_CHARS).collect();
    panic!(
        "认不出的 `.route(` 第一个参数（只认字符串字面量或 [alnum _ :] 常量路径，后接 `,`）：{context:?}"
    );
}

/// 源码片段里每个 `.route(` 的第一个参数：字面量取引号内文本，常量取标识符路径。注释里的跳过；
/// 其余认不出的形式（`&x`、`format!(..)`、`X.as_str()`、空参数等）直接 panic，不产生空 key。
fn route_args(source: &str) -> Vec<String> {
    let mut found = Vec::new();
    for (at, _) in source.match_indices(ROUTE_CALL) {
        if in_line_comment(source, at) {
            continue;
        }
        let rest = source[at + ROUTE_CALL.len()..].trim_start();
        let (arg, tail) = if let Some(lit) = rest.strip_prefix('"') {
            let close = lit.find('"').unwrap_or_else(|| unrecognized(source, at));
            (lit[..close].to_owned(), &lit[close + 1..])
        } else {
            let len: usize = rest
                .chars()
                .take_while(|c| is_ident_char(*c))
                .map(char::len_utf8)
                .sum();
            (rest[..len].to_owned(), &rest[len..])
        };
        if arg.is_empty() || !tail.trim_start().starts_with(',') {
            unrecognized(source, at);
        }
        found.push(arg);
    }
    found
}

/// 调用表达式 `<path>(` 的路径：`<模块>::router` 记模块路径，其余（路由族聚合函数）记函数路径。
/// 认不出的形式（非 `[alnum _ :]` 路径、不是调用）直接 panic。
fn call_path(rest: &str) -> String {
    let len: usize = rest
        .chars()
        .take_while(|c| is_ident_char(*c))
        .map(char::len_utf8)
        .sum();
    let path = &rest[..len];
    assert!(
        !path.is_empty() && rest[len..].starts_with('('),
        "认不出的 merge 参数（只认 `<path>::router()` 或 `<聚合函数>()`）：{:?}",
        rest.chars().take(CONTEXT_CHARS).collect::<String>()
    );
    path.strip_suffix(ROUTER_FN).unwrap_or(path).to_owned()
}

/// 每个 `.merge(` 的参数路径（见 [`call_path`]）。注释里的跳过。
fn merges(source: &str) -> Vec<String> {
    source
        .match_indices(MERGE_CALL)
        .filter(|(at, _)| !in_line_comment(source, *at))
        .map(|(at, _)| call_path(source[at + MERGE_CALL.len()..].trim_start()))
        .collect()
}

/// 聚合函数体里的子路由：开头的 `<模块>::router()` 与之后每个 `.merge(..)`，记成 `routes::<模块>`。
fn aggregated_modules(source: &str, function: &str) -> Vec<String> {
    let fn_body = body(source, function);
    let open = fn_body.find('{').expect("aggregate fn body") + 1;
    let mut found = vec![call_path(fn_body[open..].trim_start())];
    found.extend(merges(fn_body));
    found
        .into_iter()
        .map(|m| format!("{ROUTES_PREFIX}{m}"))
        .collect()
}

fn gateway() -> &'static str {
    let start = SERVER.find("fn build_router(").expect("build_router");
    // build_router 是 mod.rs 里最后一个函数，其后紧跟测试模块声明。
    let end = SERVER[start..]
        .find("#[cfg(test)]")
        .expect("test module declarations after build_router")
        + start;
    &SERVER[start..end]
}

/// 全部路由的登记键：主 Router 的字面量 / 常量原文；子路由常量记 `<模块>::<常量>`、字面量记
/// `<模块>:<路径>`。
fn all_routes() -> BTreeSet<String> {
    let mut keys: BTreeSet<String> = route_args(gateway()).into_iter().collect();
    for (_, subrouters) in MERGED {
        for (module, source) in *subrouters {
            for arg in route_args(source) {
                let key = if arg.starts_with('/') {
                    format!("{module}:{arg}")
                } else {
                    format!("{module}::{arg}")
                };
                keys.insert(key);
            }
        }
    }
    keys
}

/// `fn <name>(` 起到下一个顶格 `}` 的函数体。
fn body<'a>(source: &'a str, name: &str) -> &'a str {
    let needle = format!("fn {name}(");
    let start = source
        .find(&needle)
        .unwrap_or_else(|| panic!("handler `{name}` not found"));
    let end = source[start..]
        .find("\n}\n")
        .map_or(source.len(), |e| e + start);
    &source[start..end]
}

/// 去掉每行 `//` 起的注释（含文档注释），只留代码。
fn code_only(source: &str) -> String {
    source
        .lines()
        .map(|line| line.find("//").map_or(line, |at| &line[..at]))
        .collect::<Vec<_>>()
        .join("\n")
}

/// `mod.rs` 里声明的子模块名（`mod x;` / `pub mod x;` / `pub(crate) mod x;`）。
fn declared_submodules(source: &str) -> Vec<String> {
    code_only(source)
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let rest = line.split_once("mod ")?.1;
            let head = line.split_once("mod ")?.0.trim();
            let head_ok = head.is_empty() || head.starts_with("pub");
            let name = rest.strip_suffix(';')?.trim();
            (head_ok && !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_'))
                .then(|| name.to_owned())
        })
        .collect()
}

#[test]
fn route_args_skips_comments_and_reads_both_forms() {
    let source = "// 必须放在所有 `.route(...)` 之后\n\
                  /// 追加 `.route(...)`\n\
                  .route(\"/a\", post(a))\n\
                  .route(\n    crate::x::ROUTE_B,\n    post(b),\n)";
    assert_eq!(
        route_args(source),
        vec!["/a".to_owned(), "crate::x::ROUTE_B".to_owned()]
    );
}

#[test]
#[should_panic(expected = "认不出的")]
fn route_args_panics_on_unrecognized_form() {
    route_args(".route(&ROUTE, post(a))");
}

#[test]
#[should_panic(expected = "认不出的")]
fn route_args_panics_on_method_call_form() {
    route_args(".route(Route::A.as_str(), post(a))");
}

#[test]
fn gateway_routes_have_no_empty_key() {
    assert!(all_routes()
        .iter()
        .all(|r| !r.is_empty() && !r.ends_with(':')));
}

#[test]
fn merged_subrouters_are_all_known() {
    let found: BTreeSet<String> = merges(gateway()).into_iter().collect();
    let known: BTreeSet<String> = MERGED.iter().map(|(m, _)| (*m).to_owned()).collect();
    assert_eq!(
        found, known,
        "build_router 的 merge 有变化：在 MERGED 里登记子路由源码"
    );
}

#[test]
fn merges_reads_router_and_aggregate_forms() {
    let source = ".merge(a::router().merge(b::c::router()))\n.merge(routes::agg())";
    assert_eq!(merges(source), vec!["a", "b::c", "routes::agg"]);
}

#[test]
#[should_panic(expected = "认不出的")]
fn merges_panics_on_non_call_form() {
    merges(".merge(router_value)");
}

/// `local_ability_routers` 函数体里合进来的模块，正好是 [`LOCAL_ABILITY`] 登记的这几个（顺序也一致）。
#[test]
fn local_ability_routers_match_the_table() {
    let found = aggregated_modules(ROUTES_MOD, LOCAL_ABILITY_FN);
    let known: Vec<String> = LOCAL_ABILITY.iter().map(|(m, _)| (*m).to_owned()).collect();
    assert_eq!(
        found, known,
        "local_ability_routers 的 merge 有变化：在 LOCAL_ABILITY 里登记子路由源码"
    );
    let key = format!("{ROUTES_PREFIX}{LOCAL_ABILITY_FN}");
    let entry = MERGED
        .iter()
        .find(|(m, _)| *m == key)
        .expect("MERGED 登记聚合函数");
    assert_eq!(entry.1, LOCAL_ABILITY, "聚合函数必须挂 LOCAL_ABILITY 全表");
}

/// 非聚合的 merge 只挂它自己一份源码；每份子路由源码都定义 `router()` 且扫得到路由。
#[test]
fn every_subrouter_source_is_scanned() {
    for (key, subrouters) in MERGED {
        assert!(!subrouters.is_empty(), "`{key}` 没挂源码");
        if !tables::AGGREGATES.contains(key) {
            let modules: Vec<&str> = subrouters.iter().map(|(m, _)| *m).collect();
            assert_eq!(modules, vec![*key], "`{key}` 只能挂它自己的源码");
        }
        for (module, source) in *subrouters {
            assert!(
                source.contains("fn router("),
                "`{module}` 的源码里没有 router()"
            );
            assert!(
                !route_args(source).is_empty(),
                "`{module}` 的源码里扫不到路由"
            );
        }
    }
}

#[test]
fn every_route_is_either_capped_or_exempt() {
    let routes = all_routes();
    let capped: BTreeSet<String> = EXEC_CAP_ROUTES.iter().map(|r| r.0.to_owned()).collect();
    let exempt: BTreeSet<String> = EXEMPT.iter().map(|r| r.0.to_owned()).collect();
    assert!(capped.is_disjoint(&exempt), "同一条路由不能既执行类又豁免");
    for route in &routes {
        assert!(
            capped.contains(route) || exempt.contains(route),
            "路由 `{route}` 没登记：执行类接 issues::exec_cap 后加进 EXEC_CAP_ROUTES，否则写明原因加进 EXEMPT"
        );
    }
    for stale in capped.union(&exempt) {
        assert!(
            routes.contains(stale),
            "登记表里的 `{stale}` 已不在路由表中"
        );
    }
}

/// cli install commit 执行安装器：必须是执行类，不能豁免（Q359）。
#[test]
fn cli_install_commit_is_capped_not_exempt() {
    const KEY: &str = "routes::cli::ROUTE_INSTALL_COMMIT";
    assert!(EXEC_CAP_ROUTES.iter().any(|r| r.0 == KEY));
    assert!(!EXEMPT.iter().any(|r| r.0 == KEY));
    assert!(body(CLI, "install_commit").contains("ExecCategory::CliInstall"));
}

#[test]
fn every_exec_route_handler_calls_the_cap_guard() {
    for (route, source, handler, marker) in EXEC_CAP_ROUTES {
        assert!(
            body(source, handler).contains(marker),
            "`{route}` 的 handler `{handler}` 没接执行封顶（缺 `{marker}`）"
        );
    }
    assert!(body(SHELL_PROFILE, "guard_shell").contains(CAP)); // 间接标记背后确实是封顶守门
    assert!(body(WORKSPACE_INVOKE, "invoke_action").contains(CAP));
    assert!(body(BROWSER_WRITE_GATE, "guard").contains("exec_gate::guard"));
    assert!(body(BROWSER_EXEC_GATE, "guard").contains(CAP));
    assert!(body(WEB, "exec_gate").contains(CAP));
    assert!(body(SKILL, "exec_gate").contains("guard("));
    assert!(body(WORKER, "issue_gate").contains(CAP));
    assert!(EXEC_GATE.contains("ExecCategory::parse"));
}

/// mcp install commit 豁免的前提：模块与路由源码里没有启用 / 信任写入，也不起进程。
#[test]
fn mcp_install_never_enables_trusts_or_launches() {
    for (path, source) in MCP_INSTALL_SOURCES {
        let code = code_only(source);
        for needle in MCP_INSTALL_FORBIDDEN {
            assert!(!code.contains(needle), "`{path}` 出现了 `{needle}`");
        }
    }
    // 落库后停用、未信任的行为由 mcp/install/tests.rs 的
    // `committed_server_is_disabled_and_untrusted` 覆盖（走真实 preview + commit 读回 user.db）。
}

/// 防漏：`mcp/install/mod.rs` 声明的每个子模块都列进了 [`MCP_INSTALL_SOURCES`]。
#[test]
fn mcp_install_sources_cover_every_submodule() {
    let (_, mod_source) = MCP_INSTALL_SOURCES
        .iter()
        .find(|(path, _)| *path == MCP_INSTALL_MOD)
        .expect("mcp/install/mod.rs 在表里");
    let declared = declared_submodules(mod_source);
    assert!(!declared.is_empty(), "mod.rs 里扫不到子模块声明");
    for name in declared {
        let path = format!("{MCP_INSTALL_DIR}{name}.rs");
        assert!(
            MCP_INSTALL_SOURCES.iter().any(|(p, _)| *p == path),
            "`{path}` 没列进 MCP_INSTALL_SOURCES"
        );
    }
}

#[test]
fn declared_submodules_reads_visibility_forms() {
    let source =
        "pub mod a;\n#[cfg(test)]\nmod b_tests;\npub(crate) mod c;\n// mod d;\nuse x::mod_y;";
    assert_eq!(declared_submodules(source), vec!["a", "b_tests", "c"]);
}
