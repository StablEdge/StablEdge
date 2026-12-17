//! 与图形版前端引擎共用的一致性夹具（`src/features/task/__fixtures__/engineCases.json`，前端侧是
//! `engineCases.consistency.test.ts`）：整次状态、节点执行顺序与状态、节点输出预览两边都按它断言。

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::active::CancelToken;
use super::run::{execute, RunOpts};
use crate::commands::task_storage::types::{TaskDefinition, TaskTrigger};

const CASES: &str = include_str!("../../../src/features/task/__fixtures__/engineCases.json");

#[derive(Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    start_inputs: Map<String, Value>,
    graph: Value,
    expect: Expect,
}

#[derive(Deserialize)]
struct Expect {
    status: String,
    nodes: Vec<(String, String)>,
    outputs: Map<String, Value>,
}

fn wire_name(value: impl Serialize) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_default()
}

fn definition_of(case: &Case) -> TaskDefinition {
    serde_json::from_value(json!({
        "schemaVersion": 1,
        "id": "engine-case",
        "name": case.name,
        "enabled": false,
        "schedule": null,
        "workspace": null,
        "graph": case.graph,
        "createdAt": "",
        "updatedAt": "",
    }))
    .unwrap_or_else(|e| panic!("{}: {e}", case.name))
}

#[tokio::test]
async fn host_engine_matches_the_shared_fixture() {
    let fixture: Fixture = serde_json::from_str(CASES).expect("fixture parses");
    assert!(!fixture.cases.is_empty());
    for case in fixture.cases {
        let def = definition_of(&case);
        let opts = RunOpts {
            trigger: TaskTrigger::Manual,
            run_id: None,
            start_inputs: case.start_inputs.clone(),
            on_node: None,
        };
        let cancel = Arc::new(CancelToken::default());
        let record = execute(&def, "run-case", "", opts, cancel).await;
        let name = &case.name;
        assert_eq!(wire_name(record.status), case.expect.status, "{name}");
        let nodes: Vec<(String, String)> = record
            .node_runs
            .iter()
            .map(|run| (run.node_id.clone(), wire_name(run.status)))
            .collect();
        assert_eq!(nodes, case.expect.nodes, "{name}");
        for (node_id, expected) in &case.expect.outputs {
            let preview = record
                .node_runs
                .iter()
                .find(|run| &run.node_id == node_id)
                .and_then(|run| run.outputs_preview.as_deref())
                .unwrap_or_else(|| panic!("{name}: {node_id} has no outputs"));
            let actual: Value = serde_json::from_str(preview)
                .unwrap_or_else(|e| panic!("{name}: {node_id} preview: {e}"));
            assert_eq!(&actual, expected, "{name}: {node_id}");
        }
    }
}
