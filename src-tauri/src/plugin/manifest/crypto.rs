use base64::{engine::general_purpose::STANDARD, Engine as _};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use sha2::{Digest, Sha256};
use std::path::Path;

use super::{ManifestError, PluginManifest};

impl PluginManifest {
    pub fn verify_files(&self, package_root: &Path) -> Result<(), ManifestError> {
        for (relative, expected) in &self.files {
            let bytes = std::fs::read(package_root.join(relative))
                .map_err(|_| ManifestError::HashMismatch(relative.clone()))?;
            let actual = format!("{:x}", Sha256::digest(bytes));
            if !actual.eq_ignore_ascii_case(expected) {
                return Err(ManifestError::HashMismatch(relative.clone()));
            }
        }
        Ok(())
    }

    pub fn verify_signature(&self, trusted_key: &VerifyingKey) -> Result<(), ManifestError> {
        let encoded = self
            .signature
            .as_deref()
            .ok_or(ManifestError::InvalidSignature)?;
        let raw = STANDARD
            .decode(encoded.as_bytes())
            .map_err(|_| ManifestError::InvalidSignature)?;
        let signature = Signature::from_slice(&raw).map_err(|_| ManifestError::InvalidSignature)?;
        let payload = self.signing_payload()?;
        trusted_key
            .verify(&payload, &signature)
            .map_err(|_| ManifestError::InvalidSignature)
    }

    /// Returns the exact bytes covered by the manifest signature.
    ///
    /// Packers and verifiers must share this API so a schema extension cannot
    /// accidentally be signed with a different canonical representation.
    pub fn signing_payload(&self) -> Result<Vec<u8>, ManifestError> {
        let mut unsigned = self.clone();
        unsigned.signature = Some(String::new());
        if self.schema_version != 3 {
            return serde_json::to_vec(&unsigned).map_err(ManifestError::InvalidJson);
        }
        let mut payload = b"STABLEDGE_PLUGIN_MANIFEST_V3\0".to_vec();
        let mut value = serde_json::to_value(&unsigned).map_err(ManifestError::InvalidJson)?;
        if let Some(object) = value.as_object_mut() {
            for legacy in [
                "entrypoint",
                "protocol_version",
                "capabilities",
                "network_domains",
                "resource_limits",
                "workspaces",
                "agent_integration",
            ] {
                object.remove(legacy);
            }
        }
        payload.extend(serde_jcs::to_vec(&value).map_err(|_| ManifestError::InvalidSignature)?);
        Ok(payload)
    }
}
