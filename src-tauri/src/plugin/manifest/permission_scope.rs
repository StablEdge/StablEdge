use super::{ManifestError, PluginContributions, PluginPermissionScope, PluginRequestedPermission};

const ALLOWED_NET_METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
const PERMISSION_NET_FETCH: &str = "net.fetch";
const PERMISSION_NET_LOCAL: &str = "net.local";
const PERMISSION_EVENTS_CONNECT: &str = "events.connect";
/// `net.local` 只放宽这些联网权限的目标地址。
const NET_LOCAL_PAIRED_PERMISSIONS: &[&str] = &[PERMISSION_NET_FETCH, PERMISSION_EVENTS_CONNECT];

pub(super) fn validate_permission_scope(
    request: &PluginRequestedPermission,
) -> Result<(), ManifestError> {
    let empty = PluginPermissionScope::default();
    let scope = request.scope.as_ref().unwrap_or(&empty);
    let valid = match request.permission.as_str() {
        "net.fetch" => {
            // 运行时不再按域名白名单拦截：本机/局域网服务地址由用户在插件里填写，
            // 清单无法预先枚举。domains/methods 仍可声明，仅作文档与安装展示。
            scope.paths.is_empty()
                && scope.domains.iter().all(|domain| valid_domain(domain))
                && scope
                    .methods
                    .iter()
                    .all(|method| ALLOWED_NET_METHODS.contains(&method.as_str()))
        }
        "fs.source.read" => {
            !scope.paths.is_empty()
                && scope.domains.is_empty()
                && scope.methods.is_empty()
                && !scope.allow_insecure_http.unwrap_or(false)
                && scope
                    .paths
                    .iter()
                    .all(|path| !path.is_empty() && path.len() <= 4096)
        }
        "ui.open_external" => {
            scope.domains.is_empty() && scope.methods.is_empty() && scope.paths.is_empty()
        }
        _ => {
            scope.domains.is_empty()
                && scope.methods.is_empty()
                && scope.paths.is_empty()
                && !scope.allow_insecure_http.unwrap_or(false)
        }
    };
    valid
        .then_some(())
        .ok_or(ManifestError::InvalidField("requested_permissions"))
}

fn valid_domain(value: &str) -> bool {
    if value == "*" {
        return true;
    }
    let candidate = value.strip_prefix("*.").unwrap_or(value);
    if candidate.is_empty() || candidate.contains(['/', '?', '#', '@']) {
        return false;
    }
    url::Url::parse(&format!("http://{candidate}")).is_ok_and(|url| {
        url.host().is_some()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
    })
}

/// `net.local` 只放宽 `net.fetch` / `events.connect` 的目标地址，单独申请没有意义：
/// 必须与同一 worker（含 `host`）的其中至少一项成对声明。
pub(super) fn validate_net_local_pairing(
    permissions: &[PluginRequestedPermission],
) -> Result<(), ManifestError> {
    let paired = permissions
        .iter()
        .filter(|request| request.permission == PERMISSION_NET_LOCAL)
        .all(|local| {
            permissions.iter().any(|request| {
                NET_LOCAL_PAIRED_PERMISSIONS.contains(&request.permission.as_str())
                    && request.worker == local.worker
            })
        });
    paired
        .then_some(())
        .ok_or(ManifestError::InvalidField("requested_permissions"))
}

pub(super) fn validate_surface_connects(
    contributions: &PluginContributions,
    permissions: &[PluginRequestedPermission],
) -> Result<(), ManifestError> {
    let declared: Vec<&str> = contributions
        .workspaces
        .iter()
        .flat_map(|workspace| workspace.connect.iter().map(String::as_str))
        .chain(
            contributions
                .topbar_items
                .iter()
                .flat_map(|item| item.connect.iter().map(String::as_str)),
        )
        .collect();
    if declared.is_empty() {
        return Ok(());
    }
    if permissions
        .iter()
        .find(|request| request.worker == "host" && request.permission == "net.fetch")
        .is_none()
    {
        return Err(ManifestError::InvalidField("contributions"));
    }
    let valid = declared.iter().all(|origin| {
        let Ok(url) = url::Url::parse(origin) else {
            return false;
        };
        matches!(url.scheme(), "http" | "https")
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
    });
    valid
        .then_some(())
        .ok_or(ManifestError::InvalidField("contributions"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domains_accept_loopback_ports_and_reject_urls() {
        for value in [
            "*",
            "localhost",
            "localhost:17641",
            "127.0.0.1:17641",
            "[::1]:17641",
        ] {
            assert!(valid_domain(value), "{value}");
        }
        for value in ["http://localhost:17641", "localhost/path", "user@localhost"] {
            assert!(!valid_domain(value), "{value}");
        }
    }

    /// `https://api.github.com` 的 `connect` 声明配 `api.github.com:443` 的
    /// `net.fetch` scope 必须通过清单校验。
    #[test]
    fn surface_connects_accept_default_port_declarations() {
        use crate::plugin::manifest::{PluginWorkspaceManifest, PluginWorkspacePlacement};
        let contributions = PluginContributions {
            workspaces: vec![PluginWorkspaceManifest {
                id: "main".to_owned(),
                title: "Main".to_owned(),
                entrypoint: "payload/ui/index.html".to_owned(),
                bridge_version: "2.0".to_owned(),
                allowed_placements: vec![PluginWorkspacePlacement::EditorPane],
                default_placement: PluginWorkspacePlacement::EditorPane,
                worker: None,
                drops: None,
                capture_providers: None,
                connect: vec!["https://api.github.com".to_owned()],
            }],
            ..Default::default()
        };
        let permissions = vec![PluginRequestedPermission {
            permission: "net.fetch".to_owned(),
            worker: "host".to_owned(),
            optional: false,
            scope: Some(PluginPermissionScope {
                domains: vec!["api.github.com:443".to_owned()],
                methods: vec!["GET".to_owned()],
                ..Default::default()
            }),
        }];
        assert!(validate_surface_connects(&contributions, &permissions).is_ok());
    }

    fn request(permission: &str, worker: &str) -> PluginRequestedPermission {
        PluginRequestedPermission {
            permission: permission.to_owned(),
            worker: worker.to_owned(),
            optional: true,
            scope: None,
        }
    }

    #[test]
    fn net_local_requires_net_fetch_on_the_same_worker() {
        assert!(validate_net_local_pairing(&[
            request(PERMISSION_NET_FETCH, "host"),
            request(PERMISSION_NET_LOCAL, "host"),
        ])
        .is_ok());
        assert!(validate_net_local_pairing(&[request(PERMISSION_NET_LOCAL, "host")]).is_err());
        assert!(validate_net_local_pairing(&[
            request(PERMISSION_EVENTS_CONNECT, "main"),
            request(PERMISSION_NET_LOCAL, "main"),
        ])
        .is_ok());
        assert!(validate_net_local_pairing(&[
            request(PERMISSION_EVENTS_CONNECT, "main"),
            request(PERMISSION_NET_LOCAL, "other"),
        ])
        .is_err());
        assert!(validate_net_local_pairing(&[
            request("storage.kv", "main"),
            request(PERMISSION_NET_LOCAL, "main"),
        ])
        .is_err());
        assert!(validate_net_local_pairing(&[
            request(PERMISSION_NET_FETCH, "host"),
            request(PERMISSION_NET_LOCAL, "main"),
        ])
        .is_err());
        let scoped = PluginRequestedPermission {
            scope: Some(PluginPermissionScope {
                domains: vec!["localhost".to_owned()],
                ..Default::default()
            }),
            ..request(PERMISSION_NET_LOCAL, "host")
        };
        assert!(validate_permission_scope(&scoped).is_err());
    }

    #[test]
    fn net_fetch_scope_may_omit_domains_and_allow_http() {
        let request = PluginRequestedPermission {
            permission: "net.fetch".to_owned(),
            worker: "host".to_owned(),
            optional: false,
            scope: Some(PluginPermissionScope {
                allow_insecure_http: Some(true),
                methods: vec!["GET".to_owned(), "POST".to_owned()],
                ..Default::default()
            }),
        };
        assert!(validate_permission_scope(&request).is_ok());
        assert!(validate_permission_scope(&PluginRequestedPermission {
            permission: "net.fetch".to_owned(),
            worker: "host".to_owned(),
            optional: false,
            scope: None,
        })
        .is_ok());
    }
}
