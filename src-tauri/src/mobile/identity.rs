//! 桌面的 TLS 身份：自签 ECDSA P-256 证书，指纹经二维码交给手机固定（§4.1）。
//!
//! 证书生成一次后连同私钥存进钥匙串，重启指纹不变，已配对的手机不必重扫。
use std::sync::Arc;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha2::{Digest, Sha256};
use tokio_rustls::rustls;
use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};

use super::vault::SecretBundle;

#[derive(Clone)]
pub struct Identity {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub fingerprint: String,
}

pub fn fingerprint_of(cert_der: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(cert_der))
}

impl Identity {
    /// 从钥匙串里那份取；没有（或坏了）就生成新的写回 `bundle`，返回是否新生成。
    pub fn ensure(bundle: &mut SecretBundle, common_name: &str) -> Result<(Self, bool), String> {
        if let (Ok(cert_der), Ok(key_der)) = (
            URL_SAFE_NO_PAD.decode(&bundle.cert_der),
            URL_SAFE_NO_PAD.decode(&bundle.key_der),
        ) {
            if !cert_der.is_empty() && !key_der.is_empty() {
                let fingerprint = fingerprint_of(&cert_der);
                return Ok((
                    Self {
                        cert_der,
                        key_der,
                        fingerprint,
                    },
                    false,
                ));
            }
        }
        let identity = Self::generate(common_name)?;
        bundle.cert_der = URL_SAFE_NO_PAD.encode(&identity.cert_der);
        bundle.key_der = URL_SAFE_NO_PAD.encode(&identity.key_der);
        Ok((identity, true))
    }

    pub fn generate(common_name: &str) -> Result<Self, String> {
        let mut params = rcgen::CertificateParams::new(vec!["stabledge.local".to_owned()])
            .map_err(|error| error.to_string())?;
        params
            .distinguished_name
            .push(rcgen::DnType::CommonName, common_name);
        // 指纹固定校验不看有效期，但 iOS 的 TLS 栈会先拒掉过期证书；给足十年。
        params.not_before = rcgen::date_time_ymd(2024, 1, 1);
        params.not_after = rcgen::date_time_ymd(2034, 1, 1);
        let key_pair = rcgen::KeyPair::generate().map_err(|error| error.to_string())?;
        let cert = params
            .self_signed(&key_pair)
            .map_err(|error| error.to_string())?;
        let cert_der = cert.der().to_vec();
        Ok(Self {
            fingerprint: fingerprint_of(&cert_der),
            cert_der,
            key_der: key_pair.serialize_der(),
        })
    }

    pub fn server_config(&self) -> Result<Arc<rustls::ServerConfig>, String> {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|error| error.to_string())?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(self.cert_der.clone())],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key_der.clone())),
            )
            .map_err(|error| error.to_string())?;
        Ok(Arc::new(config))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_is_generated_once_and_reused() {
        let mut bundle = SecretBundle::default();
        let (first, created) = Identity::ensure(&mut bundle, "Mac").expect("generate");
        assert!(created);
        assert_eq!(first.fingerprint.len(), 43);
        let (second, created) = Identity::ensure(&mut bundle, "Mac").expect("reuse");
        assert!(!created);
        assert_eq!(first.fingerprint, second.fingerprint);
        first
            .server_config()
            .expect("rustls accepts the generated pair");
    }
}
