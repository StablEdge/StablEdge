/**
 * 纯终端包的「声明的硬依赖 ⊇ 程序点名要的库」（对齐稿 v2 §9.2）。图形包的依赖有打包工具自动写的那几条带着，
 * 不在这里查；纯终端包的依赖是手写的一张表，漏一条装得上但起不来，所以拿 /usr/bin 下每个动态链接的程序的
 * NEEDED 逐个对。纯逻辑，读 ELF 在 package-io.mjs。
 */
import { PKG_KIND } from "./package-constants.mjs";

/**
 * glibc 自己的库和 libgcc_s：由 glibc 下限那一条依赖管（deb 的 libc6 自己依赖 libgcc-s1；rpm 的 glibc 依赖 libgcc）。
 */
const GLIBC_LIBRARY_PATTERN =
  /^(libc|libm|libdl|libpthread|librt|libresolv|libutil|libgcc_s|ld-linux-x86-64)\.so\.\d+$/;

/**
 * 别的库 → 两种包里各该写的那一条依赖（deb 写包名，rpm 写库名）。表里没有的库算不合格：要先查清是哪个包
 * 提供、在承诺的系统上叫什么，再登记到这里和依赖表里，不猜。
 */
export const NEEDED_DEPENDS = {
  "libdbus-1.so.3": { [PKG_KIND.DEB]: "libdbus-1-3", [PKG_KIND.RPM]: "libdbus-1.so.3()(64bit)" },
  "libssl.so.3": { [PKG_KIND.DEB]: "libssl3", [PKG_KIND.RPM]: "libssl.so.3()(64bit)" },
  "libcrypto.so.3": { [PKG_KIND.DEB]: "libssl3", [PKG_KIND.RPM]: "libcrypto.so.3()(64bit)" },
  // 内置的 Python 程序（sidecar、渠道连接器）的启动器要 zlib；Ubuntu 上 zlib1g 是 required。
  "libz.so.1": { [PKG_KIND.DEB]: "zlib1g", [PKG_KIND.RPM]: "libz.so.1()(64bit)" },
  // 宿主经 zip → xz2 → lzma-sys 动态链系统的 liblzma；Ubuntu 上 liblzma5 是 required。
  "liblzma.so.5": { [PKG_KIND.DEB]: "liblzma5", [PKG_KIND.RPM]: "liblzma.so.5()(64bit)" },
};

/**
 * program 点名要的 libraries 里，有哪些没被 depends（包里声明的硬依赖，只有名字）盖住；glibcDepend 是
 * 这种包里 glibc 那一条的名字。返回不合格项的文字列表。
 */
export function neededDependFailures(kind, program, libraries, depends, glibcDepend) {
  const failures = [];
  for (const library of libraries) {
    if (GLIBC_LIBRARY_PATTERN.test(library)) {
      if (!depends.includes(glibcDepend)) {
        failures.push(`${program} 要 ${library}，依赖里却没有 ${glibcDepend}`);
      }
      continue;
    }
    const wanted = NEEDED_DEPENDS[library]?.[kind];
    if (wanted === undefined) {
      failures.push(`${program} 要 ${library}，这个库还没登记该由哪个包提供（package-needed.mjs）`);
    } else if (!depends.includes(wanted)) {
      failures.push(`${program} 要 ${library}，依赖里却没有 ${wanted}`);
    }
  }
  return failures;
}
