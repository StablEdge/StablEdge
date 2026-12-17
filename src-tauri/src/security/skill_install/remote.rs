use super::error::SkillInstallError;
use super::progress::{ProgressReporter, PHASE_DOWNLOADING};
use crate::security::outbound_url::{
    resolve_public_addresses, validate_https_url as shared_validate_https_url, OutboundUrlError,
    MAX_REDIRECTS,
};
use futures_util::{Stream, StreamExt};
use std::path::Path;
use tokio::io::AsyncWriteExt;

/// 单次请求超时；512 MiB 的包在慢网下需要更长时间（Q-75）。
const DOWNLOAD_TIMEOUT_SECS: u64 = 15 * 60;

fn map_url_error(error: OutboundUrlError) -> SkillInstallError {
    match error {
        OutboundUrlError::Invalid => SkillInstallError::InvalidSource,
        OutboundUrlError::Insecure => SkillInstallError::InsecureSource,
    }
}

pub(super) fn validate_https_url(raw: &str) -> Result<url::Url, SkillInstallError> {
    shared_validate_https_url(raw).map_err(map_url_error)
}

pub(super) fn github_archive_url(
    raw: &str,
    requested_reference: Option<&str>,
) -> Result<url::Url, SkillInstallError> {
    let parsed = validate_https_url(raw)?;
    if parsed.host_str() != Some("github.com") {
        return Err(SkillInstallError::UnsupportedRemoteSource);
    }
    let segments = parsed
        .path_segments()
        .ok_or(SkillInstallError::InvalidSource)?
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    if segments.len() < 2 {
        return Err(SkillInstallError::InvalidSource);
    }
    let owner = validate_github_segment(segments[0])?;
    let repository = validate_github_segment(segments[1].trim_end_matches(".git"))?;
    let reference = requested_reference.unwrap_or("HEAD");
    if reference.is_empty()
        || reference.contains("..")
        || reference.starts_with('/')
        || reference.contains('\\')
        || !reference
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
    {
        return Err(SkillInstallError::InvalidSource);
    }
    let encoded_ref = reference
        .split('/')
        .map(urlencoding::encode)
        .collect::<Vec<_>>()
        .join("/");
    url::Url::parse(&format!(
        "https://codeload.github.com/{owner}/{repository}/zip/{encoded_ref}"
    ))
    .map_err(|_| SkillInstallError::InvalidSource)
}

fn validate_github_segment(value: &str) -> Result<&str, SkillInstallError> {
    if value.is_empty()
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(SkillInstallError::InvalidSource);
    }
    Ok(value)
}

/// 把归档流式下载到 `destination`（Q-75）：边写边计数，超过 `max_archive_bytes` 立即中止。
/// 内存只持有当前一个网络分块。任何失败都删掉半截文件。
pub(super) async fn download_to_file(
    url: url::Url,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<(), SkillInstallError> {
    let result = download_inner(url, destination, max_archive_bytes).await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(destination).await;
    }
    result
}

async fn download_inner(
    mut url: url::Url,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<(), SkillInstallError> {
    for redirect_count in 0..=MAX_REDIRECTS {
        let (host, addresses) =
            resolve_public_addresses(&url)
                .await
                .map_err(|error| match error {
                    OutboundUrlError::Invalid => SkillInstallError::SourceUnavailable,
                    OutboundUrlError::Insecure => SkillInstallError::InsecureSource,
                })?;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(&host, &addresses)
            .timeout(std::time::Duration::from_secs(DOWNLOAD_TIMEOUT_SECS))
            .build()
            .map_err(|_| SkillInstallError::DownloadFailed)?;
        let response = client
            .get(url.clone())
            .send()
            .await
            .map_err(|_| SkillInstallError::DownloadFailed)?;
        if response.status().is_redirection() {
            if redirect_count == MAX_REDIRECTS {
                return Err(SkillInstallError::DownloadFailed);
            }
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or(SkillInstallError::DownloadFailed)?;
            let next = url
                .join(location)
                .map_err(|_| SkillInstallError::DownloadFailed)?;
            url = validate_https_url(next.as_str())?;
            continue;
        }
        if !response.status().is_success() {
            return Err(SkillInstallError::DownloadFailed);
        }
        let declared = response.content_length();
        write_stream(
            response.bytes_stream(),
            declared,
            destination,
            max_archive_bytes,
        )
        .await?;
        return Ok(());
    }
    Err(SkillInstallError::DownloadFailed)
}

/// 把调用方已发出请求的响应体流式写到 `destination`（Q-81）：市场 / 第三方安装用各自带认证头的
/// 客户端拿到 2xx 响应后复用这里，上限与进度口径同 [`download_to_file`]。声明长度或累计字节超过
/// `max_archive_bytes` 立即中止，空响应算下载失败；任何失败都删掉半截文件。返回写出的字节数。
pub async fn response_to_file(
    response: reqwest::Response,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<u64, SkillInstallError> {
    let declared = response.content_length();
    stream_to_file(
        response.bytes_stream(),
        declared,
        destination,
        max_archive_bytes,
    )
    .await
}

/// [`response_to_file`] 的流版本，`declared` 是服务器声明的长度（可缺省）；单测直接喂分块。
async fn stream_to_file<S, B, E>(
    stream: S,
    declared: Option<u64>,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<u64, SkillInstallError>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
{
    let result = write_stream(stream, declared, destination, max_archive_bytes).await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(destination).await;
    }
    result
}

/// 边写边计数，内存只持有当前一个网络分块；不负责删除失败时的半截文件。
async fn write_stream<S, B, E>(
    stream: S,
    declared: Option<u64>,
    destination: &Path,
    max_archive_bytes: u64,
) -> Result<u64, SkillInstallError>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
{
    if declared.is_some_and(|size| size > max_archive_bytes) {
        return Err(SkillInstallError::ArchiveTooLarge);
    }
    let mut reporter = ProgressReporter::for_bytes(PHASE_DOWNLOADING, declared.unwrap_or(0));
    let mut file = tokio::fs::File::create(destination).await?;
    let copied = copy_chunks(stream, &mut file, max_archive_bytes, &mut reporter).await;
    // 中止时也先等后台写完再关句柄，调用方随后才能删掉文件。
    let flushed = file.flush().await;
    let written = copied?;
    flushed?;
    if written == 0 {
        return Err(SkillInstallError::DownloadFailed);
    }
    reporter.finish();
    Ok(written)
}

async fn copy_chunks<S, B, E>(
    stream: S,
    file: &mut tokio::fs::File,
    max_archive_bytes: u64,
    reporter: &mut ProgressReporter,
) -> Result<u64, SkillInstallError>
where
    S: Stream<Item = Result<B, E>>,
    B: AsRef<[u8]>,
{
    let mut stream = std::pin::pin!(stream);
    let mut written = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| SkillInstallError::DownloadFailed)?;
        let chunk = chunk.as_ref();
        written = written.saturating_add(chunk.len() as u64);
        if written > max_archive_bytes {
            return Err(SkillInstallError::ArchiveTooLarge);
        }
        file.write_all(chunk).await?;
        reporter.tick(written);
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_standard_https_ports_are_rejected() {
        assert!(matches!(
            validate_https_url("https://example.com:8443/skill.zip"),
            Err(SkillInstallError::InsecureSource)
        ));
    }

    type Chunk = Result<Vec<u8>, std::io::Error>;
    type Outcome = Result<u64, SkillInstallError>;

    fn chunks(sizes: &[usize]) -> Vec<Chunk> {
        sizes
            .iter()
            .enumerate()
            .map(|(index, size)| Ok(vec![index as u8; *size]))
            .collect()
    }

    async fn stream_into(
        items: Vec<Chunk>,
        declared: Option<u64>,
        max: u64,
    ) -> (tempfile::TempDir, std::path::PathBuf, Outcome) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("archive.zip");
        let stream = futures_util::stream::iter(items);
        let result = stream_to_file(stream, declared, &path, max).await;
        (dir, path, result)
    }

    #[tokio::test]
    async fn chunks_are_written_in_order_and_counted() {
        let (_dir, path, result) = stream_into(chunks(&[3, 5, 2]), None, 10).await;
        assert_eq!(result.expect("fits"), 10);
        assert_eq!(
            std::fs::read(&path).expect("file"),
            [vec![0u8; 3], vec![1u8; 5], vec![2u8; 2]].concat()
        );
    }

    #[tokio::test]
    async fn exceeding_limit_mid_stream_aborts_and_removes_partial_file() {
        let (dir, path, result) = stream_into(chunks(&[6, 6, 6]), None, 10).await;
        assert!(matches!(result, Err(SkillInstallError::ArchiveTooLarge)));
        assert!(!path.exists(), "半截文件必须删除");
        assert_eq!(std::fs::read_dir(dir.path()).expect("dir").count(), 0);
    }

    #[tokio::test]
    async fn declared_length_over_limit_is_rejected_before_creating_file() {
        let (_dir, path, result) = stream_into(chunks(&[1]), Some(11), 10).await;
        assert!(matches!(result, Err(SkillInstallError::ArchiveTooLarge)));
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn body_equal_to_limit_is_accepted() {
        let (_dir, path, result) = stream_into(chunks(&[4, 6]), Some(10), 10).await;
        assert_eq!(result.expect("equal to limit"), 10);
        assert_eq!(std::fs::metadata(&path).expect("file").len(), 10);
    }

    #[tokio::test]
    async fn stream_error_mid_way_removes_partial_file() {
        let mut items = chunks(&[4]);
        items.push(Err(std::io::Error::other("connection reset")));
        let (_dir, path, result) = stream_into(items, None, 10).await;
        assert!(matches!(result, Err(SkillInstallError::DownloadFailed)));
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn empty_body_is_a_download_failure() {
        let (_dir, path, result) = stream_into(Vec::new(), None, 10).await;
        assert!(matches!(result, Err(SkillInstallError::DownloadFailed)));
        assert!(!path.exists());
    }
}
