//! `{{nodeId.portId}}` 变量引用的结构性校验（由 [`super::validate`] 在每次保存时调用）。
//!
//! 引用的节点 id 不存在与「边引用不存在的节点」是同一类错，只是以前不查：删掉上游
//! 节点后，别的节点配置里指向它的引用会一路落盘，直到运行到那个节点才抛「引用变量
//! 不可用」。编辑期的同名提示在前端 `src/features/flow/engine/varRefAudit.ts`。

use std::collections::HashSet;

use super::types::{ConditionClause, TaskGraph, TaskNode};

/// 变量引用指向的节点必须在同一作用域内存在。
///
/// 子图 outputs 与父图是两张表（前端 `runSubflow` 每层新建），所以逐层用本层的 id
/// 集合判，不做跨层放行；`ids` 由调用方传入，与结构校验共用同一份。
pub(super) fn validate_variable_refs(graph: &TaskGraph, ids: &HashSet<&str>) -> Result<(), String> {
    for node in &graph.nodes {
        for text in templated_strings(node) {
            reject_dangling_refs(node.id(), text, ids)?;
        }
        if let TaskNode::Loop { id, config } = node {
            let inner: HashSet<&str> = config.subgraph.nodes.iter().map(TaskNode::id).collect();
            for text in clause_strings(&config.break_conditions) {
                reject_dangling_refs(id, text, &inner)?;
            }
        }
    }
    Ok(())
}

/// 运行时会被模板解析的配置字段（前端 `resolveConfigString` /
/// `resolveTemplateValue` 的入参）。
///
/// 与 TS 侧 `varRefAudit.ts` 的 `TEMPLATED_CONFIG_FIELDS` 成对维护：那份和 runner
/// 同域。这里必须逐字段列，不能图省事把所有字符串字段都当模板扫——`agent.prompt`、
/// `code.code`、`script.args`、`notify.body` 是原样下发的，里面的 `{{a.b}}` 只是字面
/// 量，扫了就会拦住本来能跑的图。
fn templated_strings(node: &TaskNode) -> Vec<&str> {
    match node {
        TaskNode::TextInput { config, .. } => vec![config.content.as_str()],
        TaskNode::Llm { config, .. } => vec![config.prompt.as_str(), config.system_prompt.as_str()],
        TaskNode::Condition { config, .. } => clause_strings(&config.conditions),
        TaskNode::Template { config, .. } => vec![config.template.as_str()],
        TaskNode::HttpRequest { config, .. } => {
            let mut fields = vec![config.url.as_str(), config.body.as_str()];
            fields.extend(config.headers.values().map(String::as_str));
            fields
        }
        // 容器的两个模板字段作用域相反：`items` 在父图解析，`breakConditions` 在子图
        // 跑完后用子图 outputs 判，所以后者在 validate_variable_refs 里单独过。
        TaskNode::Iteration { config, .. } => vec![config.items.as_str()],
        _ => Vec::new(),
    }
}

fn clause_strings(clauses: &[ConditionClause]) -> Vec<&str> {
    clauses
        .iter()
        .flat_map(|clause| [clause.left.as_str(), clause.right.as_str()])
        .collect()
}

fn reject_dangling_refs(node_id: &str, text: &str, ids: &HashSet<&str>) -> Result<(), String> {
    for (ref_node, ref_port) in variable_refs(text) {
        if !ids.contains(ref_node) {
            return Err(format!(
                "节点 {node_id} 引用了不存在的节点：{{{{{ref_node}.{ref_port}}}}}"
            ));
        }
    }
    Ok(())
}

/// 扫出 `{{nodeId.portId}}`，语义对齐前端 `inputResolver.ts` 的 `VAR_REF_RE`：
/// 花括号内不许有空白，`nodeId` 不含 `.`，`portId` 可含 `.`。
fn variable_refs(text: &str) -> Vec<(&str, &str)> {
    let bytes = text.as_bytes();
    let mut refs = Vec::new();
    let mut cursor = 0usize;
    while cursor + 1 < bytes.len() {
        if bytes[cursor] != b'{' || bytes[cursor + 1] != b'{' {
            cursor += 1;
            continue;
        }
        match parse_ref(text, cursor + 2) {
            Some((ref_node, ref_port, end)) => {
                refs.push((ref_node, ref_port));
                cursor = end;
            }
            None => cursor += 1,
        }
    }
    refs
}

fn parse_ref(text: &str, start: usize) -> Option<(&str, &str, usize)> {
    let bytes = text.as_bytes();
    let mut cursor = start;
    while cursor < bytes.len()
        && !matches!(bytes[cursor], b'.' | b'}')
        && !bytes[cursor].is_ascii_whitespace()
    {
        cursor += 1;
    }
    if cursor == start || bytes.get(cursor) != Some(&b'.') {
        return None;
    }
    let ref_node = &text[start..cursor];
    let port_start = cursor + 1;
    cursor = port_start;
    while cursor < bytes.len() && bytes[cursor] != b'}' && !bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor == port_start || !text[cursor..].starts_with("}}") {
        return None;
    }
    Some((ref_node, &text[port_start..cursor], cursor + 2))
}

#[cfg(test)]
mod tests {
    use super::super::types::*;
    use super::super::validate::validate_graph_structure;
    use super::*;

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
    fn text_input(id: &str, content: &str) -> TaskNode {
        TaskNode::TextInput {
            id: id.into(),
            config: TextInputNodeConfig {
                content: content.into(),
                max_length: None,
            },
        }
    }
    fn llm(id: &str, prompt: &str) -> TaskNode {
        TaskNode::Llm {
            id: id.into(),
            config: LlmNodeConfig {
                model: "test-model".into(),
                prompt: prompt.into(),
                system_prompt: String::new(),
                output_format: None,
                temperature: None,
                reasoning_effort: None,
                thinking: None,
            },
        }
    }

    #[test]
    fn rejects_a_reference_to_a_node_that_no_longer_exists() {
        // 删掉上游节点再加一个新的 → id 变了，prompt 里的引用还指着旧的。
        let graph = TaskGraph {
            nodes: vec![
                start("s"),
                text_input("text_input_2", "写一篇文章"),
                llm("llm_1", "{{text_input_1.text}}"),
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        let error = validate_graph_structure(&graph).unwrap_err();
        assert!(error.contains("llm_1"), "错误要指名是哪个节点：{error}");
        assert!(
            error.contains("{{text_input_1.text}}"),
            "错误要带上坏掉的引用原文：{error}"
        );

        let fixed = TaskGraph {
            nodes: vec![
                start("s"),
                text_input("text_input_2", "写一篇文章"),
                llm("llm_1", "{{text_input_2.text}}"),
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_graph_structure(&fixed).is_ok());
    }

    #[test]
    fn leaves_literal_braces_in_non_template_fields_alone() {
        // agent.prompt / code.code 是原样下发的，里面的 `{{a.b}}` 不是变量引用。
        let graph = TaskGraph {
            nodes: vec![
                start("s"),
                TaskNode::Agent {
                    id: "a".into(),
                    config: AgentNodeConfig {
                        prompt: "照着 {{ghost.text}} 这种写法举例".into(),
                        model_key: None,
                        allowed_tools: vec![],
                        unattended_profile: None,
                        timeout_secs: None,
                        reasoning_effort: None,
                        thinking: None,
                    },
                },
                TaskNode::Code {
                    id: "c".into(),
                    config: CodeNodeConfig {
                        language: CodeLanguage::Python,
                        code: "print('{{ghost.text}}')".into(),
                    },
                },
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_graph_structure(&graph).is_ok());
    }

    #[test]
    fn scopes_references_per_subgraph_layer() {
        // 子图 outputs 与父图是两张表：子图节点引用父图 id 运行时也拿不到。
        let child = TaskGraph {
            nodes: vec![
                start("child_start"),
                llm("child_llm", "{{outer_text.text}}"),
                end("child_end"),
            ],
            edges: vec![],
            ..Default::default()
        };
        let graph = TaskGraph {
            nodes: vec![
                start("s"),
                text_input("outer_text", "x"),
                TaskNode::Iteration {
                    id: "iter".into(),
                    config: IterationNodeConfig {
                        items: "{{outer_text.text}}".into(),
                        max_iterations: 10,
                        error_strategy: IterationErrorStrategy::Terminate,
                        subgraph: Box::new(child),
                    },
                },
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        let error = validate_graph_structure(&graph).unwrap_err();
        assert!(
            error.contains("child_llm") && error.contains("{{outer_text.text}}"),
            "容器 items 走父图作用域，子图节点不该跟着放行：{error}"
        );
    }

    #[test]
    fn checks_loop_break_conditions_against_the_subgraph() {
        // 跳出条件是子图跑完后用子图 outputs 判的，所以它看的是子图 id。
        let child = TaskGraph {
            nodes: vec![start("child_start"), llm("child_llm", ""), end("child_end")],
            edges: vec![],
            ..Default::default()
        };
        let clause = |left: &str| ConditionClause {
            left: left.into(),
            operator: ConditionOperator::Contains,
            right: "done".into(),
        };
        let build = |left: &str| TaskGraph {
            nodes: vec![
                start("s"),
                text_input("outer_text", "x"),
                TaskNode::Loop {
                    id: "loop".into(),
                    config: LoopNodeConfig {
                        logical_operator: ConditionLogicalOperator::And,
                        break_conditions: vec![clause(left)],
                        max_loops: 2,
                        subgraph: Box::new(child.clone()),
                    },
                },
                end("e"),
            ],
            edges: vec![],
            ..Default::default()
        };
        assert!(validate_graph_structure(&build("{{child_llm.text}}")).is_ok());
        assert!(validate_graph_structure(&build("{{outer_text.text}}"))
            .unwrap_err()
            .contains("{{outer_text.text}}"));
    }

    #[test]
    fn parses_only_well_formed_references() {
        assert_eq!(variable_refs("{{a.b}}"), vec![("a", "b")]);
        assert_eq!(
            variable_refs("{{a.b.c}} 与 {{d.e}}"),
            vec![("a", "b.c"), ("d", "e")]
        );
        assert!(variable_refs("{{ a.b }}").is_empty(), "空白不算引用");
        assert!(variable_refs("{{noport}}").is_empty());
        assert!(variable_refs("{{.b}}").is_empty());
        assert!(variable_refs("{{a.}}").is_empty());
        assert_eq!(variable_refs("前缀 {{a.b}} 后缀"), vec![("a", "b")]);
        assert_eq!(variable_refs("{{a.b}}}"), vec![("a", "b")]);
    }
}
