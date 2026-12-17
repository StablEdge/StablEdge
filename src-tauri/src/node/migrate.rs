use serde_json::Value;

pub const TASK_DEFINITION_BACKUP: &str = "definition.pre-node-v1.backup.json";
const CURRENT_TASK_DEFINITION_VERSION: u32 = 1;

pub struct MigrationOutcome {
    pub value: Value,
    pub from_version: u32,
    pub to_version: u32,
    pub changed: bool,
}

pub fn migrate_task_definition(mut value: Value) -> Result<MigrationOutcome, String> {
    let from_version = value
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .and_then(|version| u32::try_from(version).ok())
        .unwrap_or(0);
    if from_version > CURRENT_TASK_DEFINITION_VERSION {
        return Err(format!(
            "task definition version {from_version} is newer than supported version {CURRENT_TASK_DEFINITION_VERSION}"
        ));
    }
    let mut version = from_version;
    while version < CURRENT_TASK_DEFINITION_VERSION {
        match version {
            0 => {
                let object = value
                    .as_object_mut()
                    .ok_or_else(|| "task definition must be an object".to_string())?;
                object.insert("schemaVersion".to_string(), Value::from(1));
                version = 1;
            }
            unsupported => {
                return Err(format!(
                    "missing task definition migration {unsupported} -> {}",
                    unsupported + 1
                ));
            }
        }
    }
    Ok(MigrationOutcome {
        value,
        from_version,
        to_version: version,
        changed: from_version != version,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_migration_is_explicit_and_preserves_unknown_graph_data() {
        let raw = serde_json::json!({
            "id": "task-1",
            "graph": {
                "nodes": [{"type": "future_node", "raw": {"keep": true}}],
                "edges": []
            }
        });
        let outcome = migrate_task_definition(raw).expect("migration");
        assert!(outcome.changed);
        assert_eq!(outcome.from_version, 0);
        assert_eq!(outcome.to_version, 1);
        assert_eq!(outcome.value["schemaVersion"], 1);
        assert_eq!(
            outcome.value["graph"]["nodes"][0]["raw"]["keep"],
            Value::Bool(true)
        );
    }

    #[test]
    fn migration_never_guesses_a_model_for_legacy_nodes() {
        let raw = serde_json::json!({
            "graph": {
                "nodes": [
                    {"type": "llm", "config": {"model": "auto"}},
                    {"type": "agent", "config": {}}
                ],
                "edges": []
            }
        });
        let outcome = migrate_task_definition(raw).expect("migration");
        assert_eq!(
            outcome.value["graph"]["nodes"][0]["config"]["model"],
            "auto"
        );
        assert!(outcome.value["graph"]["nodes"][1]["config"]
            .get("modelKey")
            .is_none());
    }
}
