use super::types::*;
use super::validate::*;

fn start(id: &str) -> TaskNode {
    TaskNode::Start {
        id: id.into(),
        config: StartNodeConfig::default(),
    }
}

fn end(id: &str) -> TaskNode {
    TaskNode::End {
        id: id.into(),
        config: EmptyConfig {},
    }
}

fn notify(id: &str) -> TaskNode {
    TaskNode::Notify {
        id: id.into(),
        config: NotifyNodeConfig {
            title: "t".into(),
            body: String::new(),
        },
    }
}

fn edge(from: &str, to: &str) -> TaskEdge {
    TaskEdge {
        from: from.into(),
        from_port: "out".into(),
        to: to.into(),
        to_port: "in".into(),
    }
}

#[test]
fn structure_requires_start_end_and_rejects_cycle() {
    let ok = TaskGraph {
        nodes: vec![start("s"), notify("n"), end("e")],
        edges: vec![edge("s", "n"), edge("n", "e")],
        ..Default::default()
    };
    assert!(validate_graph_structure(&ok).is_ok());

    let no_start = TaskGraph {
        nodes: vec![notify("n"), end("e")],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_graph_structure(&no_start).is_err());

    let cyclic = TaskGraph {
        nodes: vec![start("s"), notify("a"), notify("b"), end("e")],
        edges: vec![
            edge("s", "a"),
            edge("a", "b"),
            edge("b", "a"),
            edge("a", "e"),
        ],
        ..Default::default()
    };
    assert!(validate_graph_structure(&cyclic)
        .unwrap_err()
        .contains("环"));

    let dangling = TaskGraph {
        nodes: vec![start("s"), end("e")],
        edges: vec![edge("s", "ghost")],
        ..Default::default()
    };
    assert!(validate_graph_structure(&dangling).is_err());
}

#[test]
fn unattended_rejects_human_review_and_incomplete_agent_script() {
    let with_review = TaskGraph {
        nodes: vec![
            start("s"),
            TaskNode::HumanReview {
                id: "h".into(),
                config: HumanReviewNodeConfig {
                    instruction: String::new(),
                },
            },
            end("e"),
        ],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_unattended(&with_review).is_err());

    let bare_agent = TaskGraph {
        nodes: vec![
            start("s"),
            TaskNode::Agent {
                id: "a".into(),
                config: AgentNodeConfig {
                    prompt: "p".into(),
                    model_key: None,
                    allowed_tools: vec![],
                    unattended_profile: None,
                    timeout_secs: None,
                    reasoning_effort: None,
                    thinking: None,
                },
            },
            end("e"),
        ],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_unattended(&bare_agent).is_err());

    let bare_script = TaskGraph {
        nodes: vec![
            start("s"),
            TaskNode::Script {
                id: "sc".into(),
                config: ScriptNodeConfig {
                    runtime: ScriptRuntime::Python,
                    script_file: "sc.py".into(),
                    args: vec![],
                    env: Default::default(),
                    scope_dir: None,
                    timeout_secs: None,
                },
            },
            end("e"),
        ],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_unattended(&bare_script).is_err());
}

#[test]
fn unattended_rejects_missing_and_auto_models() {
    let llm = |model: &str| TaskNode::Llm {
        id: "llm".into(),
        config: LlmNodeConfig {
            model: model.into(),
            prompt: "p".into(),
            system_prompt: String::new(),
            output_format: None,
            temperature: None,
            reasoning_effort: None,
            thinking: None,
        },
    };
    for model in ["", "  ", "auto", " AUTO "] {
        let graph = TaskGraph {
            nodes: vec![start("s"), llm(model), end("e")],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_unattended(&graph)
            .unwrap_err()
            .contains("显式选择真实模型"));
    }

    for model_key in [None, Some(""), Some("auto")] {
        let graph = TaskGraph {
            nodes: vec![
                start("s"),
                TaskNode::Agent {
                    id: "agent".into(),
                    config: AgentNodeConfig {
                        prompt: "p".into(),
                        model_key: model_key.map(str::to_owned),
                        allowed_tools: vec!["file_read".into()],
                        unattended_profile: Some("read-only".into()),
                        timeout_secs: None,
                        reasoning_effort: None,
                        thinking: None,
                    },
                },
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_unattended(&graph)
            .unwrap_err()
            .contains("显式选择真实模型"));
    }
}

#[test]
fn media_nodes_require_existing_output_directory_and_camel_case_wire() {
    let dir = tempfile::tempdir().expect("tempdir");
    let image = TaskNode::ImageGen {
        id: "image".into(),
        config: ImageGenNodeConfig {
            output_dir: dir.path().to_string_lossy().into_owned(),
            prompt: Some("draw".into()),
            model_key: Some("image-model".into()),
            timeout_secs: Some(30),
        },
    };
    let wire = serde_json::to_value(&image).expect("serialize image node");
    assert_eq!(wire["type"], "image_gen");
    assert_eq!(
        wire["config"]["outputDir"],
        dir.path().to_string_lossy().as_ref()
    );
    assert_eq!(wire["config"]["modelKey"], "image-model");
    assert_eq!(wire["config"]["timeoutSecs"], 30);
    assert!(wire["config"].get("output_dir").is_none());

    let valid = TaskGraph {
        nodes: vec![start("s"), image, end("e")],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_graph_structure(&valid).is_ok());

    for output_dir in [
        String::new(),
        dir.path().join("missing").to_string_lossy().into(),
    ] {
        let invalid = TaskGraph {
            nodes: vec![
                start("s"),
                TaskNode::VideoGen {
                    id: "video".into(),
                    config: VideoGenNodeConfig {
                        output_dir,
                        prompt: None,
                        model_key: None,
                        timeout_secs: None,
                        aspect_ratio: Some("16:9".into()),
                        duration_sec: Some(5),
                    },
                },
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_graph_structure(&invalid)
            .unwrap_err()
            .contains("outputDir"));
    }
}

#[test]
fn unattended_rejects_media_nodes() {
    let dir = tempfile::tempdir().expect("tempdir");
    for node in [
        TaskNode::ImageGen {
            id: "image".into(),
            config: ImageGenNodeConfig {
                output_dir: dir.path().to_string_lossy().into_owned(),
                prompt: None,
                model_key: None,
                timeout_secs: None,
            },
        },
        TaskNode::VideoGen {
            id: "video".into(),
            config: VideoGenNodeConfig {
                output_dir: dir.path().to_string_lossy().into_owned(),
                prompt: None,
                model_key: None,
                timeout_secs: None,
                aspect_ratio: None,
                duration_sec: None,
            },
        },
    ] {
        let graph = TaskGraph {
            nodes: vec![start("s"), node, end("e")],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_unattended(&graph)
            .unwrap_err()
            .contains("媒体生成节点"));
    }
}

#[test]
fn validates_container_subgraphs_recursively() {
    let child = TaskGraph {
        nodes: vec![
            start("child_start"),
            notify("child_notify"),
            end("child_end"),
        ],
        edges: vec![
            edge("child_start", "child_notify"),
            edge("child_notify", "child_end"),
        ],
        ..Default::default()
    };
    let graph = TaskGraph {
        nodes: vec![
            start("s"),
            TaskNode::Iteration {
                id: "iter".into(),
                config: IterationNodeConfig {
                    items: "[]".into(),
                    max_iterations: 10,
                    error_strategy: IterationErrorStrategy::Terminate,
                    subgraph: Box::new(child),
                },
            },
            end("e"),
        ],
        edges: vec![edge("s", "iter"), edge("iter", "e")],
        ..Default::default()
    };
    assert!(validate_graph_structure(&graph).is_ok());

    let invalid_child = TaskGraph {
        nodes: vec![notify("n"), end("e")],
        edges: vec![],
        ..Default::default()
    };
    let invalid = TaskGraph {
        nodes: vec![
            start("s"),
            TaskNode::Loop {
                id: "loop".into(),
                config: LoopNodeConfig {
                    logical_operator: ConditionLogicalOperator::And,
                    break_conditions: vec![],
                    max_loops: 2,
                    subgraph: Box::new(invalid_child),
                },
            },
            end("e"),
        ],
        edges: vec![],
        ..Default::default()
    };
    assert!(validate_graph_structure(&invalid)
        .unwrap_err()
        .contains("缺少 start"));
}
