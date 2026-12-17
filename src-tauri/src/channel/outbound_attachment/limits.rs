//! 各渠道出站附件的能力与字节上限。
//!
//! 每接一个能发文件的渠道都要在这里补一档；上限常量与判定放在一起，改一个渠道的口径只动
//! 这一处。

use crate::channel::generated_outbound::ChannelProvider;

/// 飞书 `im/v1/images` 的上限（见 `connector_app/providers/lark_media.py` 头注释）。
const LARK_MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// 飞书 `im/v1/files` 的上限。
const LARK_MAX_FILE_BYTES: u64 = 30 * 1024 * 1024;
/// 微信出站图片的上限。官方没公开出站限制，取与飞书图片同阶的保守值。
const WECHAT_MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// 微信出站文件的上限。同样是保守值——它走 CDN 上传，而入站侧官方客户端的口径是 32 MiB。
const WECHAT_MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// 钉钉 `media/upload` 对图片与普通文件都是 20 MB。
const DINGTALK_MAX_MEDIA_BYTES: u64 = 20 * 1024 * 1024;
/// webhook 对面是用户自己的服务，没有平台上限可依；20 MB 是多数 HTTP 服务默认请求体上限
/// 之内的保守值，再大就该让对面来取而不是推过去。
const WEBHOOK_MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// Discord 未加成服务器的单文件上限（与 `providers/discord.py` 的 `MAX_UPLOAD_BYTES` 一致）。
const DISCORD_MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
/// QQ 富媒体走单次 `files` 上传，不做分片；超过这一档由宿主提前拒，见 `qq_api.py`。
const QQ_MAX_MEDIA_BYTES: u64 = 5 * 1024 * 1024;
/// 企业微信临时素材的图片上限（长连接分片上传协议本身允许到 50 MB，素材接口对图片卡得更紧）。
const WECOM_MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// 企业微信临时素材的文件上限。
const WECOM_MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// Slack 外部上传平台上限远高于此；字节要在宿主与连接器内存里走一遍，取与飞书文件同档。
const SLACK_MAX_FILE_BYTES: u64 = 30 * 1024 * 1024;

/// 这个 provider 能不能收出站附件。
///
/// Telegram 的 adapter 没实现 `send_attachment`，基类抛 `CHANNEL_ATTACHMENT_UNSUPPORTED`。
/// **提前**知道这件事才有意义：自动交付可以在读盘之前就改口说"文件在这个路径"，而不是走完
/// 读盘切块再拿回一个含糊的失败。
pub fn supports_attachment(provider: ChannelProvider) -> bool {
    matches!(
        provider,
        ChannelProvider::Lark
            | ChannelProvider::Wechat
            | ChannelProvider::Dingtalk
            | ChannelProvider::Webhook
            | ChannelProvider::Discord
            | ChannelProvider::Qq
            | ChannelProvider::Wecom
            | ChannelProvider::Slack
    )
}

/// 这一份字节的上限。
///
/// 按 provider 分流而不是取全局最小公约数：飞书文件能到 30 MB，用一个通吃的 20 MB 会让本可以
/// 送达的文件白白被拒。图片再单列一档，因为 provider 的图片接口卡得更死（飞书 10 MB）——不在
/// 这里提前拒的话，一张 15 MB 的图会走完读盘、切块、上传，最后拿回一个笼统的上传失败，而那个
/// 失败码的解释是"多半缺 im:resource 权限"，于是用户被指去改一个本来就没问题的配置。
///
/// 不支持附件的 provider 返回 0：任何文件都过不了，但真正该说的话由
/// [`supports_attachment`] 的调用方给出——"这个渠道发不了文件"和"这个文件太大"是两回事。
pub(super) fn size_limit(provider: ChannelProvider, is_image: bool) -> u64 {
    match (provider, is_image) {
        (ChannelProvider::Lark, true) => LARK_MAX_IMAGE_BYTES,
        (ChannelProvider::Lark, false) => LARK_MAX_FILE_BYTES,
        (ChannelProvider::Wechat, true) => WECHAT_MAX_IMAGE_BYTES,
        (ChannelProvider::Wechat, false) => WECHAT_MAX_FILE_BYTES,
        (ChannelProvider::Dingtalk, _) => DINGTALK_MAX_MEDIA_BYTES,
        (ChannelProvider::Webhook, _) => WEBHOOK_MAX_FILE_BYTES,
        (ChannelProvider::Discord, _) => DISCORD_MAX_FILE_BYTES,
        (ChannelProvider::Qq, _) => QQ_MAX_MEDIA_BYTES,
        (ChannelProvider::Wecom, true) => WECOM_MAX_IMAGE_BYTES,
        (ChannelProvider::Wecom, false) => WECOM_MAX_FILE_BYTES,
        (ChannelProvider::Slack, _) => SLACK_MAX_FILE_BYTES,
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_oversized_image_is_refused_here_rather_than_by_the_provider() {
        // 12 MB 的图会被飞书的图片接口拒掉，而那个失败码的解释是"多半缺 im:resource 权限"——
        // 让它走到那一步，用户就会被指去改一个本来没问题的配置。
        let oversized_image = 12 * 1024 * 1024;
        assert!(oversized_image > size_limit(ChannelProvider::Lark, true));
        assert!(oversized_image < size_limit(ChannelProvider::Lark, false));
    }

    #[test]
    fn each_provider_keeps_its_own_ceiling() {
        // 取全局最小公约数会让本可以送达的文件白白被拒：飞书的文件接口到 30 MB。
        let twenty_five_mb = 25 * 1024 * 1024;
        assert!(twenty_five_mb < size_limit(ChannelProvider::Lark, false));
        assert!(twenty_five_mb > size_limit(ChannelProvider::Wechat, false));
        assert!(twenty_five_mb > size_limit(ChannelProvider::Wecom, false));
        assert!(
            size_limit(ChannelProvider::Wecom, true) < size_limit(ChannelProvider::Wecom, false)
        );
    }

    #[test]
    fn qq_media_is_capped_at_its_single_upload_limit() {
        // 不做分片上传：6 MB 的图在这里就拒，而不是上传到一半被 QQ 打回。
        assert!(supports_attachment(ChannelProvider::Qq));
        assert!(6 * 1024 * 1024 > size_limit(ChannelProvider::Qq, true));
        assert!(4 * 1024 * 1024 < size_limit(ChannelProvider::Qq, false));
    }

    #[test]
    fn slack_takes_files_up_to_its_own_ceiling() {
        assert!(supports_attachment(ChannelProvider::Slack));
        assert_eq!(
            size_limit(ChannelProvider::Slack, true),
            SLACK_MAX_FILE_BYTES
        );
        assert_eq!(
            size_limit(ChannelProvider::Slack, false),
            SLACK_MAX_FILE_BYTES
        );
    }

    #[test]
    fn providers_without_an_attachment_path_are_known_upfront() {
        // 提前知道才有意义：自动交付可以在读盘之前就改口说"文件在这个路径"。
        assert!(supports_attachment(ChannelProvider::Lark));
        assert!(supports_attachment(ChannelProvider::Wechat));
        assert!(supports_attachment(ChannelProvider::Dingtalk));
        assert!(supports_attachment(ChannelProvider::Webhook));
        assert!(supports_attachment(ChannelProvider::Discord));
        assert_eq!(
            size_limit(ChannelProvider::Discord, true),
            DISCORD_MAX_FILE_BYTES
        );
        assert!(supports_attachment(ChannelProvider::Wecom));
        assert!(!supports_attachment(ChannelProvider::Telegram));
        // 发不了的渠道没有"多大算大"这回事，判据只有 supports_attachment。
        assert_eq!(size_limit(ChannelProvider::Telegram, false), 0);
    }
}
