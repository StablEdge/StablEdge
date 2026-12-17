//! 远程 mTLS 客户端证书（设计 §8.3.2）的常量。配置里只存路径与 SHA-256，PEM 内容不落盘、不进钥匙串。

/// 「密钥」页 / 凭据元数据里客户端证书条目的对外键（已是 `canonical_key` 的规范形式）。
/// 只出现在远程传输上，远程不用环境变量 slot，所以不会和真实的环境变量撞名；也从不写钥匙串。
pub const CLIENT_CERT_KEY: &str = "CLIENT_CERT";
/// 单个证书 / 私钥文件的大小上限：PEM 证书链远小于此值，超出多半是选错了文件。
pub const CLIENT_CERT_FILE_MAX_BYTES: u64 = 64 * 1024;
/// PEM 节起始标记；文件里一个都没有就不是 PEM（PKCS#12 / DER 二进制）。
pub const PEM_BEGIN_MARKER: &[u8] = b"-----BEGIN ";
/// 加密私钥的标记（PKCS#8 加密节、OpenSSL 传统加密头）。本期只支持未加密 PEM。
pub const PEM_ENCRYPTED_MARKERS: &[&[u8]] = &[b"ENCRYPTED PRIVATE KEY", b"Proc-Type: 4,ENCRYPTED"];
/// 证书与私钥分两个文件时，拼接 PEM 用的分隔换行。
pub const PEM_JOIN_SEPARATOR: &[u8] = b"\n";
/// SHA-256 十六进制长度。
pub const SHA256_HEX_LEN: usize = 64;
/// 远程确认卡危险项：连接时会出示本机的客户端证书（detail 为文件名，不含目录）。
pub const DANGER_REMOTE_CLIENT_CERT: &str = "remote_client_cert";
/// 远程启动指纹里客户端证书引用的字段名（只在配置了证书时出现）。
pub const FINGERPRINT_FIELD_CLIENT_CERT: &str = "clientCert";
/// 确认卡 detail 里证书文件名与私钥文件名之间的分隔。
pub const CLIENT_CERT_NAME_SEPARATOR: &str = " + ";
