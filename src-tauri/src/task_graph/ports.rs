//! 端口：有效输出口（start 的自定义字段追加为输出口）与连线类型判定。
//!
//! 对照前端 `flow/registry/nodeTypes.ts::computeEffectiveOutputs`、
//! `flow/canvas/connectionRules.ts::canConnect`、`flow/nodes/defs/dataType.ts::isAssignable`。

use serde_json::{Map, Value};

use super::constants::{config_keys, flow};
use super::schema::{self, PortSpec};

const TYPE_TRIGGER: &str = "trigger";
const TYPE_LIST: &str = "list";
const TYPE_FILE: &str = "file";
const TYPE_OBJECT: &str = "object";
const TYPE_TEXT: &str = "text";
/// 可以当 `file` 用的媒体类型。
const MEDIA_SUBTYPES_OF_FILE: [&str; 3] = ["image", "video", "audio"];

/// 一个端口的类型引用（list 带元素类型）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TypeRef {
    pub data_type: String,
    pub element_type: Option<String>,
}

impl TypeRef {
    fn of(port: &PortSpec) -> Self {
        let element_type = (port.data_type == TYPE_LIST).then(|| {
            port.element_type
                .clone()
                .unwrap_or_else(|| flow::DATA_TYPE_ANY.to_owned())
        });
        Self {
            data_type: port.data_type.clone(),
            element_type,
        }
    }

    fn element(&self) -> &str {
        self.element_type.as_deref().unwrap_or(flow::DATA_TYPE_ANY)
    }
}

fn is_media(data_type: &str) -> bool {
    MEDIA_SUBTYPES_OF_FILE.contains(&data_type)
}

/// 源类型的值能否喂给目标类型的口。`any` 放行排在 `trigger` 判定之前（见前端注释）。
pub(crate) fn is_assignable(source: &TypeRef, target: &TypeRef) -> bool {
    let (from, to) = (source.data_type.as_str(), target.data_type.as_str());
    if from == flow::DATA_TYPE_ANY || to == flow::DATA_TYPE_ANY {
        return true;
    }
    if from == TYPE_TRIGGER || to == TYPE_TRIGGER {
        return from == TYPE_TRIGGER && to == TYPE_TRIGGER;
    }
    if from == TYPE_LIST || to == TYPE_LIST {
        if from != to {
            return false;
        }
        let (a, b) = (source.element(), target.element());
        return a == flow::DATA_TYPE_ANY
            || b == flow::DATA_TYPE_ANY
            || a == b
            || (b == TYPE_FILE && is_media(a));
    }
    from == to || (to == TYPE_FILE && is_media(from)) || (from == TYPE_OBJECT && to == TYPE_TEXT)
}

/// 两个口能不能连（`canConnect`）：任一端不存在就不能。
pub(crate) fn can_connect(source: Option<&PortSpec>, target: Option<&PortSpec>) -> bool {
    match (source, target) {
        (Some(source), Some(target)) => is_assignable(&TypeRef::of(source), &TypeRef::of(target)),
        _ => false,
    }
}

/// 某节点在当前配置下的输出口。
pub(crate) fn effective_outputs(node_type: &str, config: &Map<String, Value>) -> Vec<PortSpec> {
    let Some(spec) = schema::node(node_type) else {
        return Vec::new();
    };
    let mut ports = spec.outputs.clone();
    let Some(source) = spec.invariants.dynamic_outputs_from.as_deref() else {
        return ports;
    };
    let types = &schema::doc().start_field_data_types;
    let fields = config.get(source).and_then(Value::as_array);
    for field in fields.into_iter().flatten() {
        let id = field
            .get(config_keys::FIELD_ID)
            .and_then(Value::as_str)
            .unwrap_or_default();
        let field_type = field
            .get(config_keys::FIELD_TYPE)
            .and_then(Value::as_str)
            .unwrap_or_default();
        let data_type = types
            .get(field_type)
            .and_then(Value::as_str)
            .unwrap_or(TYPE_TEXT);
        ports.push(PortSpec {
            id: id.to_owned(),
            data_type: data_type.to_owned(),
            element_type: None,
        });
    }
    ports
}

/// 某节点的输入口（定义里的，没有动态输入口）。
pub(crate) fn inputs(node_type: &str) -> Vec<PortSpec> {
    schema::node(node_type)
        .map(|spec| spec.inputs.clone())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn r(data_type: &str, element: Option<&str>) -> TypeRef {
        TypeRef {
            data_type: data_type.into(),
            element_type: element.map(str::to_owned),
        }
    }

    #[test]
    fn assignability_matches_the_frontend_rules() {
        assert!(is_assignable(&r("trigger", None), &r("any", None)));
        assert!(is_assignable(&r("any", None), &r("trigger", None)));
        assert!(!is_assignable(&r("text", None), &r("trigger", None)));
        assert!(is_assignable(&r("object", None), &r("text", None)));
        assert!(!is_assignable(&r("number", None), &r("text", None)));
        assert!(is_assignable(&r("image", None), &r("file", None)));
        assert!(is_assignable(
            &r("list", Some("image")),
            &r("list", Some("file"))
        ));
        assert!(!is_assignable(
            &r("list", Some("text")),
            &r("list", Some("number"))
        ));
        assert!(!is_assignable(&r("list", Some("any")), &r("text", None)));
    }

    #[test]
    fn start_fields_become_outputs() {
        let config = json!({"fields": [
            {"id": "q", "type": "number"},
            {"id": "z", "type": "unknown"}
        ]});
        let ports = effective_outputs("start", config.as_object().unwrap());
        let shape: Vec<(String, String)> = ports
            .iter()
            .map(|p| (p.id.clone(), p.data_type.clone()))
            .collect();
        assert_eq!(
            shape,
            vec![
                ("trigger".into(), "trigger".into()),
                ("q".into(), "number".into()),
                ("z".into(), "text".into())
            ]
        );
        assert!(effective_outputs("nope", &Map::new()).is_empty());
    }
}
