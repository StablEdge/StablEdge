/** 图形版和终端宿主共用。Rust 将这个文件原文编入 Me；只放 Me 的公开更新地址。 */

/** Me 没有官网下载页，指向公开仓库的最新发行页（Q-531）。 */
export const ME_DOWNLOAD_PAGE_URL = "https://github.com/stabledge/stabledge/releases/latest";

/**
 * 和 latest.json 一起发布的静态文件。先试 GitHub，连不上、404 或坏文件就静默试国内备用地址。
 * 顺序和 tauri.me.conf.json 的 updater.endpoints 一致（Q-611）。
 */
export const ME_UPDATE_POLICY_URLS: readonly string[] = [
  "https://github.com/stabledge/stabledge/releases/latest/download/update-policy.json",
  "https://stabledge.cn/me/update-policy.json",
];
