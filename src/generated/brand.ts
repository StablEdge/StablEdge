// 由 scripts/brand-apply.mjs 生成，勿手改。字段说明见 docs/品牌配置.md。

// 纯静态模块：不 import 运行期模块、不调命令；不设的字段为 null 或空串。

/** 显示层读取的品牌信息（身份层不在这里，0.4.6 锁定）。 */
export interface BrandInfo {
  /** 产品显示名：关于页品牌头。 */
  readonly displayName: string;
  /** 发布者；空串表示不显示。 */
  readonly publisher: string;
  /** 版权声明；空串表示不显示。 */
  readonly copyright: string;
  /** 官网地址；空串表示不显示。 */
  readonly website: string;
  /** 支持邮箱；空串表示不显示。 */
  readonly supportEmail: string;
  /** 许可协议全文（构建时嵌入）；null 表示不显示。 */
  readonly licenseText: string | null;
  /** 关于页品牌头图（data URL）；null 时用主题标志。 */
  readonly aboutLogo: string | null;
  /** 应用图标（icons.dir 下 128x128.png 的 data URL）；null 时用自带图标。 */
  readonly appIcon: string | null;
  /** 是否在关于页底部显示 Powered by。 */
  readonly poweredBy: boolean;
  /** Powered by 署名，固定值。 */
  readonly poweredByName: string;
  /** 是否默认品牌：默认品牌下关于页与原版逐项一致。 */
  readonly isDefault: boolean;
}

export const BRAND: BrandInfo = {
  displayName: "StablEdge",
  publisher: "",
  copyright: "",
  website: "",
  supportEmail: "",
  licenseText: null,
  aboutLogo: null,
  appIcon: null,
  poweredBy: false,
  poweredByName: "StablEdge",
  isDefault: true,
} as const;
