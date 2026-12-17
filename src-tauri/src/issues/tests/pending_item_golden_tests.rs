//! 「待接受」统一条目与前端 `pending/pendingItem.ts::pendingItemsOf` 对照同一份金样
//! `src-tauri/tests/fixtures/issue_pending_item_cases.json`（③ 提供，接口 §5）。金样在运行时读，
//! 文件还没合进来时只有这一条用例失败，不拖累整个测试编译。

use crate::issues::intake::types::IntakeItem;
use crate::issues::model::IssueRecord;
use crate::issues::pending_item::{items_of, PendingOffer, AUTO_ACCEPTED_WINDOW_MS};
use serde_json::Value;

const FIXTURE: &str = "tests/fixtures/issue_pending_item_cases.json";
/// 金样是前端共用的，转发链接按团队版前缀写；读进来换成本形态的前缀。
const FIXTURE_SHARE_PREFIX: &str = "stabledge://share/";

fn merge(base: &mut Value, patch: Option<&Value>) {
    let (Some(target), Some(Value::Object(patch))) = (base.as_object_mut(), patch) else {
        return;
    };
    for (key, value) in patch {
        target.insert(key.clone(), value.clone());
    }
}

fn list<T: serde::de::DeserializeOwned>(
    case: &Value,
    field: &str,
    build: impl Fn(&Value) -> Value,
) -> Vec<T> {
    case.get(field)
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .map(|entry| serde_json::from_value(build(entry)).unwrap())
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn pending_items_match_shared_golden() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(FIXTURE);
    let raw = std::fs::read_to_string(&path)
        .expect("金样文件由 ③ 提供，先合 ③ 的提交")
        .replace(FIXTURE_SHARE_PREFIX, crate::product::SHARE_DEEPLINK_PREFIX);
    let golden: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(
        golden["autoAcceptedWindowMs"].as_i64(),
        Some(AUTO_ACCEPTED_WINDOW_MS),
        "自动接收的保留窗口两边同值"
    );
    let now = golden["now"].as_i64().unwrap();
    let cases = golden["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let offers: Vec<PendingOffer> = list(case, "offers", Value::clone);
        let intake: Vec<IntakeItem> = list(case, "intake", |entry| {
            let mut item = golden["intakeBase"].clone();
            merge(&mut item, Some(entry));
            item
        });
        let issues: Vec<IssueRecord> = list(case, "issues", |entry| {
            let mut record = golden["issueBase"].clone();
            merge(&mut record, entry.get("patch"));
            merge(&mut record["colleague"], entry.get("colleaguePatch"));
            record
        });
        let actual = serde_json::to_value(items_of(&offers, &intake, &issues, now)).unwrap();
        assert_eq!(actual, case["expected"], "{name}");
    }
}
