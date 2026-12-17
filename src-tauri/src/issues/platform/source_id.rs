//! 外部平台的来源 id（`IssueSource::External` / `IntakeSource::External` 的载荷）。
//!
//! 只能从平台规格表里解析出来，且排除内置来源的字符串（`github` 等仍走内置变体），所以
//! 拿到一个 [`SourceId`] 就一定有对应的 [`PlatformSpec`] 行。载荷是表里的 `&'static str`，
//! 两个来源枚举因此仍是 `Copy`。

use super::spec::PlatformSpec;
use crate::issues::model::IssueSource;
use serde::{de, Deserialize, Deserializer, Serialize, Serializer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SourceId(&'static str);

impl SourceId {
    /// 表里有这一行、且不是内置来源时才有值。
    pub fn parse(raw: &str) -> Option<Self> {
        if IssueSource::parse_builtin(raw).is_some() {
            return None;
        }
        super::spec_of(raw).map(|spec| SourceId(spec.id))
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }

    /// 对应的平台规格行（构造时已保证存在）。
    pub fn spec(self) -> &'static PlatformSpec {
        super::spec_of(self.0).expect("SourceId 只能从平台规格表解析")
    }
}

impl std::fmt::Display for SourceId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl Serialize for SourceId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.0)
    }
}

impl<'de> Deserialize<'de> for SourceId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let raw = String::deserialize(deserializer)?;
        SourceId::parse(&raw).ok_or_else(|| de::Error::custom(format!("未知外部来源 `{raw}`")))
    }
}
