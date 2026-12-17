// Provider presets are pure configuration data. Business code never branches on a provider id;
// it only reads imap/smtp endpoints and flags such as `oauth_only` from this table.
const tls = (host, port = 993) => ({ host, port, secure: "tls" });
const smtps = (host, port = 465) => ({ host, port, secure: "tls" });
const starttls = (host, port = 587) => ({ host, port, secure: "starttls" });

export const PROVIDERS = [
  {
    id: "qq", label: { "zh-CN": "QQ 邮箱", "en-US": "QQ Mail" },
    domains: ["qq.com", "vip.qq.com", "foxmail.com"],
    imap: tls("imap.qq.com"), smtp: smtps("smtp.qq.com"),
    auth: "app_code", help_url: "https://service.mail.qq.com/"
  },
  {
    id: "exmail", label: { "zh-CN": "腾讯企业邮", "en-US": "Tencent Exmail" },
    domains: [],
    imap: tls("imap.exmail.qq.com"), smtp: smtps("smtp.exmail.qq.com"),
    auth: "app_code", help_url: "https://exmail.qq.com/"
  },
  {
    id: "netease163", label: { "zh-CN": "网易 163 邮箱", "en-US": "NetEase 163" },
    domains: ["163.com"],
    imap: tls("imap.163.com"), smtp: smtps("smtp.163.com"),
    auth: "app_code", help_url: "https://help.mail.163.com/"
  },
  {
    id: "netease126", label: { "zh-CN": "网易 126 邮箱", "en-US": "NetEase 126" },
    domains: ["126.com"],
    imap: tls("imap.126.com"), smtp: smtps("smtp.126.com"),
    auth: "app_code", help_url: "https://help.mail.163.com/"
  },
  {
    id: "yeah", label: { "zh-CN": "网易 yeah.net", "en-US": "NetEase yeah.net" },
    domains: ["yeah.net"],
    imap: tls("imap.yeah.net"), smtp: smtps("smtp.yeah.net"),
    auth: "app_code", help_url: "https://help.mail.163.com/"
  },
  {
    id: "netease_qiye", label: { "zh-CN": "网易企业邮", "en-US": "NetEase Enterprise" },
    domains: [],
    imap: tls("imap.qiye.163.com"), smtp: smtps("smtp.qiye.163.com"),
    auth: "app_code", help_url: "https://qiye.163.com/"
  },
  {
    id: "aliyun_qiye", label: { "zh-CN": "阿里企业邮", "en-US": "Alibaba Enterprise Mail" },
    domains: [],
    imap: tls("imap.qiye.aliyun.com"), smtp: smtps("smtp.qiye.aliyun.com"),
    auth: "password", help_url: "https://qiye.aliyun.com/"
  },
  {
    id: "aliyun", label: { "zh-CN": "阿里邮箱个人版", "en-US": "Aliyun Mail" },
    domains: ["aliyun.com"],
    imap: tls("imap.aliyun.com"), smtp: smtps("smtp.aliyun.com"),
    auth: "password", help_url: "https://mail.aliyun.com/"
  },
  {
    id: "sina", label: { "zh-CN": "新浪邮箱", "en-US": "Sina Mail" },
    domains: ["sina.com", "sina.cn", "vip.sina.com"],
    imap: tls("imap.sina.com"), smtp: smtps("smtp.sina.com"),
    auth: "app_code", help_url: "https://mail.sina.com.cn/"
  },
  {
    id: "sohu", label: { "zh-CN": "搜狐邮箱", "en-US": "Sohu Mail" },
    domains: ["sohu.com"],
    imap: tls("imap.sohu.com"), smtp: smtps("smtp.sohu.com"),
    auth: "app_code", help_url: "https://mail.sohu.com/"
  },
  {
    id: "mail139", label: { "zh-CN": "139 邮箱", "en-US": "139 Mail" },
    domains: ["139.com"],
    imap: tls("imap.139.com"), smtp: smtps("smtp.139.com"),
    auth: "app_code", help_url: "https://mail.10086.cn/"
  },
  {
    id: "mail189", label: { "zh-CN": "189 邮箱", "en-US": "189 Mail" },
    domains: ["189.cn"],
    imap: tls("imap.189.cn"), smtp: smtps("smtp.189.cn"),
    auth: "app_code", help_url: "https://webmail30.189.cn/"
  },
  {
    id: "gmail", label: { "zh-CN": "Gmail", "en-US": "Gmail" },
    domains: ["gmail.com", "googlemail.com"],
    imap: tls("imap.gmail.com"), smtp: smtps("smtp.gmail.com"),
    auth: "app_password", help_url: "https://support.google.com/accounts/answer/185833"
  },
  {
    id: "yahoo", label: { "zh-CN": "Yahoo Mail", "en-US": "Yahoo Mail" },
    domains: ["yahoo.com", "ymail.com", "rocketmail.com"],
    imap: tls("imap.mail.yahoo.com"), smtp: smtps("smtp.mail.yahoo.com"),
    auth: "app_password", help_url: "https://help.yahoo.com/kb/SLN15241.html"
  },
  {
    id: "icloud", label: { "zh-CN": "iCloud 邮件", "en-US": "iCloud Mail" },
    domains: ["icloud.com", "me.com", "mac.com"],
    imap: tls("imap.mail.me.com"), smtp: starttls("smtp.mail.me.com"),
    auth: "app_password", help_url: "https://support.apple.com/102654"
  },
  {
    id: "aol", label: { "zh-CN": "AOL Mail", "en-US": "AOL Mail" },
    domains: ["aol.com"],
    imap: tls("imap.aol.com"), smtp: smtps("smtp.aol.com"),
    auth: "app_password", help_url: "https://help.aol.com/"
  },
  {
    id: "zoho", label: { "zh-CN": "Zoho Mail", "en-US": "Zoho Mail" },
    domains: ["zoho.com", "zohomail.com"],
    imap: tls("imap.zoho.com"), smtp: smtps("smtp.zoho.com"),
    auth: "app_password", help_url: "https://www.zoho.com/mail/help/imap-access.html"
  },
  {
    id: "zoho_cn", label: { "zh-CN": "Zoho 中国", "en-US": "Zoho China" },
    domains: ["zoho.com.cn"],
    imap: tls("imap.zoho.com.cn"), smtp: smtps("smtp.zoho.com.cn"),
    auth: "app_password", help_url: "https://www.zoho.com.cn/mail/"
  },
  {
    id: "yandex", label: { "zh-CN": "Yandex Mail", "en-US": "Yandex Mail" },
    domains: ["yandex.com", "yandex.ru", "ya.ru"],
    imap: tls("imap.yandex.com"), smtp: smtps("smtp.yandex.com"),
    auth: "app_password", help_url: "https://yandex.com/support/mail/"
  },
  {
    id: "mailru", label: { "zh-CN": "Mail.ru", "en-US": "Mail.ru" },
    domains: ["mail.ru", "inbox.ru", "list.ru", "bk.ru"],
    imap: tls("imap.mail.ru"), smtp: smtps("smtp.mail.ru"),
    auth: "app_password", help_url: "https://help.mail.ru/"
  },
  {
    id: "gmx", label: { "zh-CN": "GMX", "en-US": "GMX" },
    domains: ["gmx.com"],
    imap: tls("imap.gmx.com"), smtp: starttls("mail.gmx.com"),
    auth: "password", help_url: "https://support.gmx.com/"
  },
  {
    id: "gmx_de", label: { "zh-CN": "GMX 德国", "en-US": "GMX Germany" },
    domains: ["gmx.net", "gmx.de", "gmx.at", "gmx.ch"],
    imap: tls("imap.gmx.net"), smtp: starttls("mail.gmx.net"),
    auth: "password", help_url: "https://hilfe.gmx.net/"
  },
  {
    id: "webde", label: { "zh-CN": "WEB.DE", "en-US": "WEB.DE" },
    domains: ["web.de"],
    imap: tls("imap.web.de"), smtp: starttls("smtp.web.de"),
    auth: "password", help_url: "https://hilfe.web.de/"
  },
  {
    id: "fastmail", label: { "zh-CN": "Fastmail", "en-US": "Fastmail" },
    domains: ["fastmail.com", "fastmail.fm"],
    imap: tls("imap.fastmail.com"), smtp: smtps("smtp.fastmail.com"),
    auth: "app_password", help_url: "https://www.fastmail.help/"
  },
  {
    id: "outlook", label: { "zh-CN": "Outlook / Hotmail", "en-US": "Outlook / Hotmail" },
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"],
    imap: tls("outlook.office365.com"), smtp: starttls("smtp-mail.outlook.com"),
    auth: "oauth", oauth_only: true, help_url: "https://support.microsoft.com/"
  },
  {
    id: "custom", label: { "zh-CN": "其他（手动填写服务器）", "en-US": "Other (manual servers)" },
    domains: [], imap: tls(""), smtp: smtps(""), auth: "password", help_url: ""
  }
];

export function findProvider(id) {
  return PROVIDERS.find((item) => item.id === id) ?? null;
}

export function detectProvider(email) {
  const domain = String(email ?? "").split("@")[1]?.trim().toLowerCase() ?? "";
  if (!domain) return null;
  return PROVIDERS.find((item) => item.domains.includes(domain)) ?? null;
}

export function publicPresets(locale) {
  const lang = String(locale ?? "").toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
  return PROVIDERS.map((item) => ({
    id: item.id,
    label: item.label[lang],
    domains: item.domains,
    imap: item.imap,
    smtp: item.smtp,
    auth: item.auth,
    oauth_only: Boolean(item.oauth_only),
    help_url: item.help_url
  }));
}
