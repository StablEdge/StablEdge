//! `workers[].host_only_methods` 校验：方法名格式、去重、数量上限，以及
//! triggers / event_channels 不得把 operation 指向宿主专用方法（它们以
//! trigger / event 身份调用，必然被 broker 拒绝，属于死配置）。
//! JS 打包校验对应 `scripts/plugin-manifest-host-only.mjs`。

use std::collections::HashSet;

use super::limits::{MAX_HOST_ONLY_METHODS, MAX_HOST_ONLY_METHOD_CHARS};
use super::*;

impl PluginManifest {
    pub(super) fn validate_v3_host_only(&self) -> Result<(), ManifestError> {
        for worker in &self.workers {
            if worker.host_only_methods.len() > MAX_HOST_ONLY_METHODS {
                return Err(ManifestError::InvalidField("workers"));
            }
            let mut seen = HashSet::new();
            for method in &worker.host_only_methods {
                if !valid_host_only_method(method) || !seen.insert(method.as_str()) {
                    return Err(ManifestError::InvalidField("workers"));
                }
            }
        }
        let targets_host_only = |worker_id: &str, operation: &str| {
            self.workers
                .iter()
                .any(|worker| worker.id == worker_id && worker.is_host_only_method(operation))
        };
        if self
            .triggers
            .iter()
            .any(|trigger| targets_host_only(&trigger.worker, &trigger.operation))
        {
            return Err(ManifestError::InvalidField("triggers"));
        }
        if self
            .event_channels
            .iter()
            .any(|channel| targets_host_only(&channel.worker, &channel.operation))
        {
            return Err(ManifestError::InvalidField("event_channels"));
        }
        Ok(())
    }
}

fn valid_host_only_method(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_HOST_ONLY_METHOD_CHARS
        && value.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
        })
}
