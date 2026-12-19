/**
 * Linux 包装进系统的几个路径，按产品形态取：官方版包名 `stabledge`；个人版 StablEdge Me（出包时
 * `VITE_STABLEDGE_FLAVOR=me`）包名 `stabledge-me`，和官方包同机并存，路径一个也不重。
 *
 * 和宿主 `src-tauri/src/linux_package_layout.rs`、出包脚本 `scripts/linux/linux-product.mjs` 的 `layoutOf`
 * 是同一套规则，由 `scripts/linux/linux-product.test.mjs` 比对。现在只有沙箱状态页的 AppArmor 提示用到。
 */

/** 个人版构建时 `VITE_STABLEDGE_FLAVOR` 的取值（和 Me 分支的 `src/platform/buildFlavor.ts` 一致）。 */
const ME_FLAVOR = "me";
const OFFICIAL_PACKAGE = "stabledge";
const ME_PACKAGE = "stabledge-me";
const APPARMOR_ETC_DIR = "/etc/apparmor.d";

export interface LinuxApparmorPaths {
  /** 放到位的配置。 */
  profile: string;
  /** 停用它的链接。 */
  disableLink: string;
  /** 包里带的那份。 */
  packaged: string;
}

/** 这份构建的包名；`flavor` 不传读构建时的变量。 */
export function linuxPackageName(
  flavor: string | undefined = import.meta.env.VITE_STABLEDGE_FLAVOR,
): string {
  return flavor === ME_FLAVOR ? ME_PACKAGE : OFFICIAL_PACKAGE;
}

/** 由包名推出的 AppArmor 三个路径。 */
export function linuxApparmorPaths(pkg: string = linuxPackageName()): LinuxApparmorPaths {
  const name = `${pkg}-sandbox`;
  return {
    profile: `${APPARMOR_ETC_DIR}/${name}`,
    disableLink: `${APPARMOR_ETC_DIR}/disable/${name}`,
    packaged: `/usr/share/${pkg}/apparmor/${name}`,
  };
}
