/**
 * Linux 包的产品形态：官方版（official）和个人版（me，StablEdge Me）。两者要能同机并存（维护者 12-14 派活，
 * 合入清单-mac-linux.md §4）：Me 装进系统的每一个路径都由包名 stabledge-me 推出来，和官方包的文件交集必须为空，
 * 也不声明 Conflicts、Replaces、Obsoletes、Provides。例外只有同一个形态自己的两种包：纯终端包（<包名>-tui）和
 * 图形包装的是同一批安装目录，声明和它互斥（package-flavor.mjs）。
 *
 * 选哪个形态看环境变量 STABLEDGE_LINUX_PRODUCT：不设就是 official；设成别的不认识的值直接报错，不猜。
 * 出包、包检查、真装检查都在同一个环境里跑，所以 package-constants.mjs 在加载时按它取一次（CURRENT_*）；
 * 单测要看另一个形态时直接用 linuxProduct / layoutOf，不改环境。
 *
 * 宿主（src-tauri/src/linux_package_layout.rs，feature me）和前端（src/platform/linuxPackageLayout.ts，
 * VITE_STABLEDGE_FLAVOR=me）各有一份同口径的路径，由 linux-product.test.mjs 比对。
 *
 * 各形态的期望值在 linux-product-table.mjs。纯逻辑，不碰文件系统、不起子进程。
 */
import { LINUX_PRODUCT, PRODUCTS } from "./linux-product-table.mjs";

export { LINUX_PRODUCT };
export const LINUX_PRODUCT_ENV = "STABLEDGE_LINUX_PRODUCT";
export const DEFAULT_LINUX_PRODUCT = LINUX_PRODUCT.OFFICIAL;

export const LINUX_BIN_DIR = "/usr/bin";
export const POLKIT_ACTIONS_DIR = "/usr/share/polkit-1/actions";
const APPARMOR_ETC_DIR = "/etc/apparmor.d";
const APPARMOR_DISABLE_DIR = `${APPARMOR_ETC_DIR}/disable`;
/** 升级时另存包里新版配置用的后缀（deb-postinst.sh 的 DIST）。 */
const DPKG_DIST_SUFFIX = ".dpkg-dist";
/** 官方版的随包脚本、配置在仓库里的原位置（相对仓库根）；Me 的是照它们渲染出来的（render-product-files.mjs）。 */
const OFFICIAL_SOURCES = {
  DEB_POSTINST: "src-tauri/sandbox-launcher/apparmor/deb-postinst.sh",
  DEB_POSTRM: "src-tauri/sandbox-launcher/apparmor/deb-postrm.sh",
  RPM_POSTUN: "src-tauri/linux/rpm-postun.sh",
  APPARMOR_PROFILE: "src-tauri/sandbox-launcher/apparmor/stabledge-sandbox",
  UPDATE_POLICY: "src-tauri/update-helper/polkit/com.stabledge.update.policy",
  DESKTOP_TEMPLATE: "src-tauri/linux/stabledge.desktop.hbs",
};
export const PRODUCT_FILE_KEYS = Object.keys(OFFICIAL_SOURCES);

/** 形态名 → 期望值；不认识的名字抛错。 */
export function linuxProduct(name) {
  if (!Object.hasOwn(PRODUCTS, name)) {
    const known = Object.values(LINUX_PRODUCT).join("、");
    throw new Error(`不认识的 Linux 产品形态 ${JSON.stringify(name)}；只认 ${known}`);
  }
  return PRODUCTS[name];
}

/** 按环境变量取形态：不设、设成空是官方版。 */
export function resolveLinuxProduct(env) {
  const raw = env[LINUX_PRODUCT_ENV];
  return linuxProduct(raw === undefined || raw === "" ? DEFAULT_LINUX_PRODUCT : raw);
}

/** 由包名推出的安装布局（都是装好以后的绝对路径或文件名）。 */
export function layoutOf(product) {
  const pkg = product.pkgName;
  const sandboxName = `${pkg}-sandbox`;
  const apparmorShareDir = `/usr/share/${pkg}/apparmor`;
  const updateHelperName = `${pkg}-update-helper`;
  const updateHelperDir = `/usr/libexec/${pkg}`;
  const installPrefix = `/usr/lib/${pkg}`;
  return {
    installPrefix,
    // 纯终端包的包型标记文件（内容 deb / rpm）；宿主 linux_package_layout.rs 的 PACKAGE_KIND_FILE 同值。
    packageKindFile: `${installPrefix}/package-kind`,
    mainProgramName: `${pkg}-desktop`,
    sidecarName: `${pkg}-agent-sidecar`,
    connectorName: `${pkg}-channel-connector`,
    sandboxName,
    sandboxProgram: `${LINUX_BIN_DIR}/${sandboxName}`,
    apparmorShareDir,
    apparmorPackaged: `${apparmorShareDir}/${sandboxName}`,
    apparmorProfile: `${APPARMOR_ETC_DIR}/${sandboxName}`,
    apparmorDisableLink: `${APPARMOR_DISABLE_DIR}/${sandboxName}`,
    apparmorSavedPackaged: `${APPARMOR_ETC_DIR}/${sandboxName}${DPKG_DIST_SUFFIX}`,
    stateDir: `/var/lib/${pkg}`,
    updateCacheDir: `/var/cache/${pkg}`,
    updateHelperName,
    updateHelperDir,
    updateHelperProgram: `${updateHelperDir}/${updateHelperName}`,
    updateHelperLock: `/run/${updateHelperName}.lock`,
    updatePolicyName: `${product.polkitPrefix}.policy`,
    updateActionId: `${product.polkitPrefix}.install`,
    desktopEntryName: `${pkg}.desktop`,
    desktopEntryFile: `/usr/share/applications/${pkg}.desktop`,
    docDir: `/usr/share/doc/${pkg}`,
    // 纯终端包的包名和 /usr/bin 里的终端版客户端同名，宿主叫 <包名>-host。官方版推出来就是原来的
    // stabledge-tui、stabledge-host；Me 是 stabledge-me-tui、stabledge-me-host，两个形态的纯终端包能同机并存。
    // 客户端在同目录找这个名字的宿主（tui/src/bridge/spawn_linux.rs）。
    terminalPkgName: `${pkg}-tui`,
    tuiClientName: `${pkg}-tui`,
    hostName: `${pkg}-host`,
    logPrefix: `${pkg}: `,
  };
}

/** 随包脚本、配置的源文件（相对仓库根）：官方版是原文件，别的形态是渲染目录下按布局起名的那份。 */
export function productFiles(product) {
  if (product.renderedDir === null) return { ...OFFICIAL_SOURCES };
  const layout = layoutOf(product);
  const names = {
    DEB_POSTINST: "deb-postinst.sh",
    DEB_POSTRM: "deb-postrm.sh",
    RPM_POSTUN: "rpm-postun.sh",
    APPARMOR_PROFILE: layout.sandboxName,
    UPDATE_POLICY: layout.updatePolicyName,
    DESKTOP_TEMPLATE: `${layout.desktopEntryName}.hbs`,
  };
  return Object.fromEntries(
    PRODUCT_FILE_KEYS.map((key) => [key, `${product.renderedDir}/${names[key]}`]),
  );
}

export const OFFICIAL_PRODUCT = linuxProduct(LINUX_PRODUCT.OFFICIAL);
export const CURRENT_PRODUCT = resolveLinuxProduct(process.env);
export const CURRENT_LAYOUT = layoutOf(CURRENT_PRODUCT);
export const CURRENT_PRODUCT_FILES = productFiles(CURRENT_PRODUCT);
