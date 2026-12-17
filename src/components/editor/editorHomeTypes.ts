/** 主页常用网站卡片。 */
export interface HomeWebsiteShortcut {
  id: string;
  title: string;
  url: string;
  /** 站点图标（data: URL）。首次访问 / 批量抓取后回填缓存，缺省回退地球图标。 */
  icon?: string;
}
