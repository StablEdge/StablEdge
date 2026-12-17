//! Host-owned NodeSpec registry.

pub mod generated_contract;
pub mod migrate;

use generated_contract::{NodeSpec, PROTOCOL_VERSION, SCHEMA_VERSION};
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::OnceLock;

const REGISTRY_JSON: &str = include_str!("../../../protocol/node-v1/registry.json");
static REGISTRY: OnceLock<Result<Vec<NodeSpec>, String>> = OnceLock::new();

#[derive(Deserialize)]
struct RegistryDocument {
    protocol_version: String,
    nodes: Vec<NodeSpec>,
}

pub fn registry() -> Result<&'static [NodeSpec], String> {
    REGISTRY
        .get_or_init(load_registry)
        .as_ref()
        .map(Vec::as_slice)
        .map_err(Clone::clone)
}

fn load_registry() -> Result<Vec<NodeSpec>, String> {
    let document: RegistryDocument =
        serde_json::from_str(REGISTRY_JSON).map_err(|error| error.to_string())?;
    if document.protocol_version != PROTOCOL_VERSION {
        return Err("node registry protocol version mismatch".to_string());
    }
    let mut identities = HashSet::new();
    for spec in &document.nodes {
        spec.validate()
            .map_err(|field| format!("invalid NodeSpec {} field: {field}", spec.r#type))?;
        if spec.schema_version != SCHEMA_VERSION {
            return Err(format!("unsupported NodeSpec version for {}", spec.r#type));
        }
        if spec.r#type.starts_with("plugin:") {
            return Err("plugins cannot contribute NodeSpec entries".to_string());
        }
        if !spec
            .containers
            .iter()
            .all(|container| matches!(container.as_str(), "flow" | "task"))
        {
            return Err(format!("invalid container for {}", spec.r#type));
        }
        if !identities.insert((&spec.r#type, spec.schema_version)) {
            return Err(format!("duplicate NodeSpec {}", spec.r#type));
        }
    }
    Ok(document.nodes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_is_unique_and_contains_shared_nodes() {
        let specs = registry().expect("registry");
        assert!(specs
            .iter()
            .any(|spec| spec.r#type == "http_request" && spec.containers.len() == 2));
        assert!(specs.iter().all(|spec| !spec.r#type.starts_with("plugin:")));
    }
}
