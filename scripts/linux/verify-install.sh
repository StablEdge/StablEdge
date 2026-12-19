#!/usr/bin/env bash
# 把打好的包真装进一个干净的容器，再在里面跑装后检查（check-package.mjs --installed），
# 问系统：stabledge:// 开头的链接现在交给谁，扩展名是 .seplugin 的文件认成什么类型、交给谁；再把包推荐的
# 那几个包补装上（只在桌面会话里用得上的那个不装，只问源里有没有），问阿拉伯文、孟加拉文、泰文有没有字体；
# 最后卸载，看安装目录和类型登记有没有留下东西。图形包不带终端版（Q-296），不再问虚拟屏幕、会话总线的命令。
#
# 纯终端包（文件名以 stabledge-tui、Me 是 stabledge-me-tui 开头）走短的一串：装后检查按纯终端包的期望值查（桌面入口、图形主程序不该有）；
# 客户端只用 setsid 拉起宿主、不套任何命令（12-02 起不再套 dbus-run-session），所以没有「套起来跑一句空命令」那段；
# 它不带桌面入口和类型登记，链接、.seplugin、字体三段不问；它自己推荐的包只问源里有没有、不装；卸载只看安装目录。
#
# 为什么要有：包检查只读得到程序文件自己声明的 glibc 要求，辅助程序运行时解出来的库、漏写的依赖，
# 都要装上真跑才露得出来。11-20 三样都碰上了：Ubuntu 24.04 上出的包，辅助程序在 22.04 上起不来；
# 依赖里漏了 D-Bus 和 OpenSSL，解包看不出来；声卡库的依赖名在 24.04 上被一个不全的兼容库顶了，库在、
# 符号不在，主程序一启动就退。出包后必须在支持的最老系统（Ubuntu 22.04）上跑一遍，其余承诺支持的系统
# 各跑一遍。
#
# 用法：bash scripts/linux/verify-install.sh <包文件> <容器镜像>
#   例：bash scripts/linux/verify-install.sh stabledge_0.4.5-1_amd64.deb docker.io/library/ubuntu:22.04
#       bash scripts/linux/verify-install.sh stabledge-0.4.5-1.x86_64.rpm registry.fedoraproject.org/fedora:43
#       bash scripts/linux/verify-install.sh stabledge-tui_0.4.5-1_amd64.deb docker.io/library/debian:13
# 要联网（装依赖）；不用 root，容器用完即丢，这台机器上什么都不装。
# 环境变量：
#   CONTAINER_ENGINE        容器命令，默认 podman
#   STABLEDGE_VERIFY_SETUP  装包前先在容器里执行的一段 sh（比如把软件源换成近的镜像站），默认没有
#   STABLEDGE_LINUX_PRODUCT 产品形态：official（默认）或 me（个人版 stabledge-me / stabledge-me-tui，不登记 .seplugin）；
#                           和出包时的同一个值，也传进容器给装后检查。取值和 linux-product.mjs 同口径。
set -euo pipefail

readonly ENGINE="${CONTAINER_ENGINE:-podman}"
readonly SETUP="${STABLEDGE_VERIFY_SETUP:-}"
readonly PRODUCT_ENV_NAME="STABLEDGE_LINUX_PRODUCT"
readonly PRODUCT="${STABLEDGE_LINUX_PRODUCT:-official}"
# 按形态取的几个值，和 linux-product.mjs 的 layoutOf 同口径，由 package-desktop.test.mjs、linux-product.test.mjs 比对。
# 容器里没有 Node，用包自己带的那个跑检查脚本：它起不来的话检查也就不用往下跑了。
case "${PRODUCT}" in
  official)
    readonly INSTALL_PREFIX="/usr/lib/stabledge"
    readonly MAIN_PACKAGE_NAME="stabledge"
    readonly TERMINAL_PACKAGE_NAME="stabledge-tui"
    readonly URL_SCHEME_MIME="x-scheme-handler/stabledge"
    readonly DESKTOP_ENTRY="stabledge.desktop"
    readonly SEPLUGIN_REGISTERED="1"
    ;;
  me)
    readonly INSTALL_PREFIX="/usr/lib/stabledge-me"
    readonly MAIN_PACKAGE_NAME="stabledge-me"
    readonly TERMINAL_PACKAGE_NAME="stabledge-me-tui"
    readonly URL_SCHEME_MIME="x-scheme-handler/stabledge-me"
    readonly DESKTOP_ENTRY="stabledge-me.desktop"
    readonly SEPLUGIN_REGISTERED="0"
    ;;
  *)
    echo "${PRODUCT_ENV_NAME} 只认 official 和 me：${PRODUCT}" >&2
    exit 2
    ;;
esac
readonly NODE_IN_PACKAGE="${INSTALL_PREFIX}/node/bin/node"
# 包检查认的包型名，和 package-flavor.mjs 同口径；两种包型的包名在上面按形态取，由 terminal-packages.test.mjs、
# linux-product.test.mjs 比对。
readonly TERMINAL_FLAVOR="terminal"
readonly PKG_MOUNT="/pkg"
readonly CHECKS_MOUNT="/checks"
readonly CHECK_SCRIPT="check-package.mjs"
readonly LOG_PREFIX="[verify-install]"
# 链接登记：系统按 URL_SCHEME_MIME 找桌面入口 DESKTOP_ENTRY（插件授权完成后浏览器跳回应用靠它）。两个值在上面
# 按形态取，和 package-desktop.mjs、package-constants.mjs 里的同口径，由 package-desktop.test.mjs 比对。
readonly APPLICATIONS_DIR="/usr/share/applications"
# 查询工具和刷新索引的工具，最小的容器里都没有（桌面系统自带）。两个发行版家族里包名相同；
# 问文件类型用的 gio 在两边的包名不同，写在下面各自的分支里。
readonly SCHEME_TOOLS="xdg-utils desktop-file-utils"
# 文件类型登记：双击一个 .seplugin（插件包）要到得了应用，系统得先把这个扩展名认成我们的类型，再把这种类型
# 交给我们的桌面入口。类型名、扩展名、数据库的位置、内置 Python 的位置和 package-constants.mjs 同口径，
# 由 package-desktop.test.mjs 比对。
readonly SEPLUGIN_MIME_TYPE="application/x-stabledge-plugin"
readonly SEPLUGIN_EXTENSION="seplugin"
# 系统的类型数据库里「文件名按什么样子匹配到哪种类型」的那张表，一行是 权重:类型:样子。
readonly MIME_GLOBS_FILE="/usr/share/mime/globs2"
# 数据库所在的目录、放说明文件的子目录、每次重建数据库都会重写的那个文件；后两样的修改时间用来认「同秒」。
readonly MIME_DIR="/usr/share/mime"
readonly MIME_PACKAGES_DIR="/usr/share/mime/packages"
readonly MIME_VERSION_FILE="/usr/share/mime/version"
readonly SEPLUGIN_GLOB_ENTRY=":${SEPLUGIN_MIME_TYPE}:*.${SEPLUGIN_EXTENSION}"
readonly PYTHON_IN_PACKAGE="${INSTALL_PREFIX}/python/bin/python3"
readonly SEPLUGIN_SAMPLE="/tmp/verify-install-sample.${SEPLUGIN_EXTENSION}"
# 字体：界面语言里这几种文字，系统没有认得它们的字体时语言菜单里就是空白行，所以包把字体写成了推荐依赖
# （package-constants.mjs 的 REQUIRED_RECOMMENDS）。这里是 fontconfig 认的语言代号，和那边的 FONT_CHECK_LANGS 同口径，
# 由 package-desktop.test.mjs 比对。中日韩文不在这里问：只有 deb 推荐了它的字体，为什么见那边的说明。
readonly FONT_LANGS="ar bn th"
# 只在桌面会话里才用得上的推荐（文件对话框要的文件管理器）。桌面系统上补装它只多几个包，这里的裸容器里却要带进两百多个
# （11-25 在 Fedora 43、44、45 的裸容器里问过，不装推荐的也要 219～275 个包、下载 171～193 MiB、装上 660～708 MiB），
# 装上也验不出什么。所以这几个不装，只问源里有没有这个名字（写错的名字包照样装得上，只是什么也带不进来）。
# 门户服务（专注在 Wayland 上经它取画面，11-26 加的推荐）也在这里：它要有会话总线和桌面的后端才起得来，裸容器里装上
# 同样验不出什么（它在裸容器里要带进多少包没量过）。
# 和 package-constants.mjs 的 SESSION_ONLY_RECOMMENDS 同口径，由 package-desktop.test.mjs 比对。
readonly SESSION_ONLY_RECOMMENDS="nautilus xdg-desktop-portal"

if [[ $# -ne 2 ]]; then
  echo "用法：$0 <包文件> <容器镜像>" >&2
  exit 2
fi
PKG_PATH="$(realpath "$1")"
readonly IMAGE="$2"
readonly PKG_DIR="${PKG_PATH%/*}"
readonly PKG_FILE="${PKG_PATH##*/}"
CHECKS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly CHECKS_DIR

# 包型按文件名认：纯终端包的文件名是「包名_版本…」（deb）或「包名-版本…」（rpm），版本以数字开头。
case "${PKG_FILE}" in
  "${TERMINAL_PACKAGE_NAME}"[_-][0-9]*) readonly PACKAGE_NAME="${TERMINAL_PACKAGE_NAME}" ;;
  *) readonly PACKAGE_NAME="${MAIN_PACKAGE_NAME}" ;;
esac

# 只装硬依赖，不装推荐的包：要证明的正是「依赖里写的这些就够它跑起来」。
case "${PKG_FILE}" in
  *.deb)
    INSTALL="export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends '${PKG_MOUNT}/${PKG_FILE}'
dpkg-query -W -f 'installed: \${Package} \${Version}\n' ${PACKAGE_NAME}"
    INSTALL_TOOLS="apt-get install -y -q --no-install-recommends ${SCHEME_TOOLS} libglib2.0-bin"
    UNINSTALL="apt-get remove -y -q ${PACKAGE_NAME}"
    # 推荐了哪几个问装好的包自己，不在这里另抄一份名单。deb 的推荐是「甲 | 乙, 丙 | 丁」这样几组，每组取第一个：
    # 一组里一个都没装时，apt 选的也是第一个（11-25 在四个系统里用只带控制信息的空包试过）。
    RECOMMENDED_QUERY="dpkg-query -W -f '\${Recommends}' ${PACKAGE_NAME} | tr ',' '\n' | sed -E 's/^ *([^ |(]+).*/\1/' | tr '\n' ' '"
    INSTALL_FONT_TOOL="apt-get install -y -q --no-install-recommends fontconfig"
    INSTALL_RECOMMENDED="apt-get install -y -q --no-install-recommends"
    REPO_QUERY="apt-cache show"
    ;;
  *.rpm)
    INSTALL="dnf install -y -q --setopt=install_weak_deps=False '${PKG_MOUNT}/${PKG_FILE}'
rpm -q --qf 'installed: %{NAME} %{VERSION}-%{RELEASE}\n' ${PACKAGE_NAME}"
    INSTALL_TOOLS="dnf install -y -q --setopt=install_weak_deps=False ${SCHEME_TOOLS} glib2"
    UNINSTALL="dnf remove -y -q ${PACKAGE_NAME}"
    RECOMMENDED_QUERY="rpm -q --recommends ${PACKAGE_NAME} | awk '{ print \$1 }' | tr '\n' ' '"
    INSTALL_FONT_TOOL="dnf install -y -q --setopt=install_weak_deps=False fontconfig"
    INSTALL_RECOMMENDED="dnf install -y -q --setopt=install_weak_deps=False"
    REPO_QUERY="dnf -q repoquery"
    ;;
  *)
    echo "只认 .deb 和 .rpm：${PKG_FILE}" >&2
    exit 2
    ;;
esac

# 类型数据库这一项在装工具之前查，而且不手工刷新：要证明的是包一行安装脚本不用加，系统自己的触发器就把说明
# 文件读进去了。建这个数据库的 shared-mime-info 是包的硬依赖带进来的，和包在同一次安装里。11-23 在
# Ubuntu 22.04、24.04、Fedora 43、44 的干净容器里量过：同一次安装里装它和一个只带说明文件、桌面入口的小包，
# 装完数据库里就有，卸完就没。
#
# 例外是「同秒」：Fedora 的触发器跑的是带 -n 的 update-mime-database（没有比数据库新的东西就不重建），它比新旧
# 只比到整秒（11-23 在 Fedora 43、44 上量出来的，源码没读）。说明文件要是在上一次重建的同一秒里、重建之后落盘
# 或被删，这一次刷新就被跳过，数据库停在旧样子，要到下一次有别的包动说明文件才改对。几 KB 的小包连着装卸，
# Fedora 43、44 上几乎每轮都碰到；真包装完到卸隔着好几步，没专门量过会不会碰到。Ubuntu 的触发器不带 -n，没碰到过。
# 认法：说明文件目录和数据库的 version 文件修改时间在同一秒，而且目录比 version 晚（晚就是改完以后没重建过）。
# 只比目录、不比目录里的文件：包管理器装、卸、换说明文件都是在目录里添、删、改名，动的是目录的修改时间；文件
# 自己的修改时间是打包时定的，装进来就比数据库旧，拿它比认不出「刚落盘」。不经包管理器、原地改写文件内容的情况
# 目录时间不动，这里认不出，也没量过。
# 碰到了记一行，由本脚本跑一次不带 -n 的重建再判，这时还不对就是真的不对；没碰到就直接判、不刷，系统触发器
# 这条路才每次都被验到。包里不为这个加安装脚本，这里也不加等待。两个发行版家族走同一套。
readonly MIME_DB_SETTLE="mime_same_second=0
mime_db_settle() {
  version_s=\"\$(stat -c %Y ${MIME_VERSION_FILE} 2>/dev/null || true)\"
  packages_s=\"\$(stat -c %Y ${MIME_PACKAGES_DIR} 2>/dev/null || true)\"
  if [ -z \"\${version_s}\" ] || [ \"\${version_s}\" != \"\${packages_s}\" ]; then return 0; fi
  version_ns=\"\$(stat -c %y ${MIME_VERSION_FILE} | cut -d. -f2 | cut -c1-9)\"
  packages_ns=\"\$(stat -c %y ${MIME_PACKAGES_DIR} | cut -d. -f2 | cut -c1-9)\"
  if [ \"1\${packages_ns}\" -le \"1\${version_ns}\" ]; then return 0; fi
  mime_same_second=\$((mime_same_second + 1))
  echo \"${LOG_PREFIX} 同秒，系统触发器跳过 · \$1：说明文件目录（.\${packages_ns}）比数据库（.\${version_ns}）晚、在同一秒，本脚本刷一次再判\"
  update-mime-database ${MIME_DIR}
}"
readonly MIME_DB_CHECK="mime_db_settle 装完
if ! grep -q -F '${SEPLUGIN_GLOB_ENTRY}' ${MIME_GLOBS_FILE}; then
  echo \"${LOG_PREFIX} FAIL .${SEPLUGIN_EXTENSION} · 装完包，类型数据库 ${MIME_GLOBS_FILE} 里没有 '${SEPLUGIN_GLOB_ENTRY}'\"
  exit 1
fi
echo \"${LOG_PREFIX} OK .${SEPLUGIN_EXTENSION} · 类型数据库里有 \$(grep -F '${SEPLUGIN_GLOB_ENTRY}' ${MIME_GLOBS_FILE})\""

# 工具放在装后检查之后才装：前一步要证明的是只靠包里声明的硬依赖就跑得起来（主程序起一次、缺库缺符号
# 都在那一步查），不能让工具带进来的库帮忙。
# 索引要手工刷新一次：桌面系统上装包时由系统自动刷新，这里工具是包装完以后才有的。
readonly SCHEME_CHECK="${INSTALL_TOOLS} >/dev/null
update-desktop-database ${APPLICATIONS_DIR}
handler=\"\$(xdg-mime query default ${URL_SCHEME_MIME} || true)\"
if [ \"\${handler}\" != \"${DESKTOP_ENTRY}\" ]; then
  echo \"${LOG_PREFIX} FAIL ${URL_SCHEME_MIME} · 系统交给的是 \\\"\${handler}\\\"，应为 ${DESKTOP_ENTRY}\"
  exit 1
fi
echo \"${LOG_PREFIX} OK ${URL_SCHEME_MIME} · 系统交给 ${DESKTOP_ENTRY}\""

# 样本用包里的 Python 现做，正文是真的 zip（插件包就是 zip）：系统既认得出 zip 的文件头、又认扩展名，要看的正是
# 两样撞在一起时判成哪个。不能用空文件（0 字节的文件不按名字判），也不用 xdg-mime query filetype
# （容器里没有桌面环境变量，它会退到只看文件头的 file 命令，答的不是类型数据库）。11-23 实测。
readonly SEPLUGIN_CHECK="${PYTHON_IN_PACKAGE} -c 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1], \"w\"); z.writestr(\"plugin.json\", \"{}\"); z.close()' ${SEPLUGIN_SAMPLE}
detected=\"\$(gio info -a standard::content-type ${SEPLUGIN_SAMPLE} | awk '/standard::content-type/ { print \$2 }')\"
if [ \"\${detected}\" != \"${SEPLUGIN_MIME_TYPE}\" ]; then
  echo \"${LOG_PREFIX} FAIL .${SEPLUGIN_EXTENSION} · 正文是 zip 的样本被认成 \\\"\${detected}\\\"，应为 ${SEPLUGIN_MIME_TYPE}\"
  exit 1
fi
opener=\"\$(xdg-mime query default ${SEPLUGIN_MIME_TYPE} || true)\"
if [ \"\${opener}\" != \"${DESKTOP_ENTRY}\" ]; then
  echo \"${LOG_PREFIX} FAIL ${SEPLUGIN_MIME_TYPE} · 系统交给的是 \\\"\${opener}\\\"，应为 ${DESKTOP_ENTRY}\"
  exit 1
fi
echo \"${LOG_PREFIX} OK .${SEPLUGIN_EXTENSION} · 正文是 zip 的样本认成 ${SEPLUGIN_MIME_TYPE}，系统交给 ${DESKTOP_ENTRY}\""

# 字体：前面装包时故意没装推荐的包，这里把包推荐的那几个补装上，再逐种语言问系统有没有认得它的字体。要证明两件事：
# 推荐里写的名字在这个系统的源里装得上（写错的名字包照样装得上，只是什么也带不进来）；装上以后这几种语言真有字体。
# 问字体用的 fc-list（fontconfig）先单独装，装完问一遍记下来，再装推荐的包：fontconfig 自己会带进一款字体
# （Ubuntu 22.04 的裸镜像上装完它阿拉伯文就有 2 个家族，11-25 实测），那一种语言这一次就不是推荐的包验出来的，
# 前后两遍的数都打出来，照实看。
# 「用户那边装包时会不会顺带装推荐的」是包管理器的设置，不在这里验。
# 只在桌面会话里用得上的那几个（SESSION_ONLY_RECOMMENDS）不装，先从名单里摘出来，只问源里有没有。
readonly REPO_HAS="repo_has() { [ -n \"\$(${REPO_QUERY} \"\$1\" 2>/dev/null)\" ]; }"
readonly FONTS_CHECK="recommended=\"\$(${RECOMMENDED_QUERY})\"
if [ -z \"\${recommended}\" ]; then
  echo \"${LOG_PREFIX} FAIL 字体 · 装好的包没有推荐依赖，字体包没写进去\"
  exit 1
fi
to_install=''
for one in \${recommended}; do
  case \" ${SESSION_ONLY_RECOMMENDS} \" in
    *\" \${one} \"*)
      if ! repo_has \"\${one}\"; then
        echo \"${LOG_PREFIX} FAIL 推荐 · 包推荐了 \${one}，这个系统的源里没有这个名字\"
        exit 1
      fi
      echo \"${LOG_PREFIX} OK 推荐 · \${one} 在源里有；它只在桌面会话里用得上，这里不装\"
      ;;
    *) to_install=\"\${to_install}\${one} \" ;;
  esac
done
recommended=\"\${to_install}\"
${INSTALL_FONT_TOOL} >/dev/null
fonts_before=''
for lang in ${FONT_LANGS}; do
  fonts_before=\"\${fonts_before}\${lang}=\$(fc-list \":lang=\${lang}\" family | sort -u | wc -l) \"
done
${INSTALL_RECOMMENDED} \${recommended} >/dev/null
for lang in ${FONT_LANGS}; do
  families=\"\$(fc-list \":lang=\${lang}\" family | sort -u | wc -l)\"
  if [ \"\${families}\" -eq 0 ]; then
    echo \"${LOG_PREFIX} FAIL 字体 · 装上推荐的包（\${recommended}）以后，系统里还是没有认得 \${lang} 的字体\"
    exit 1
  fi
  echo \"${LOG_PREFIX} OK 字体 · \${lang}：\${families} 个字体家族\"
done
echo \"${LOG_PREFIX} 字体 · 补装的是 \${recommended}；装它们之前（只有 fontconfig 带进来的）各语言的字体家族数：\${fonts_before}\""

# 纯终端包自己列的推荐（现在只有带 pkexec 的那个包）：只问这个系统的源里有没有这些名字，不装。
# 要拦的是名字写错：写错的名字包照样装得上，只是什么也带不进来。排在卸载前面，推荐了谁是问装好的包自己的。
readonly TERMINAL_RECOMMENDS_CHECK="recommended=\"\$(${RECOMMENDED_QUERY})\"
if [ -z \"\${recommended}\" ]; then
  echo \"${LOG_PREFIX} FAIL 推荐 · 装好的纯终端包没有推荐依赖，它自己那几条没写进去\"
  exit 1
fi
for one in \${recommended}; do
  if ! repo_has \"\${one}\"; then
    echo \"${LOG_PREFIX} FAIL 推荐 · 包推荐了 \${one}，这个系统的源里没有这个名字\"
    exit 1
  fi
done
echo \"${LOG_PREFIX} OK 推荐 · \${recommended}在源里都有（只问、没装）\""

# 最后卸载，看安装目录还在不在：rpm 卸载时只删清单里登记的东西，而清单里目录只登记了安装目录本身，子目录要靠
# 包里的卸载后脚本（src-tauri/linux/rpm-postun.sh）删。11-21 没有那段脚本时留下过 2083 个空目录。
# 卸载用的是发布说明里写给用户的那条命令。
# 前一半（卸载、看安装目录）两种包型都跑；后一半（类型数据库）只有带类型登记的图形包跑。
readonly REMOVE_PREFIX_CHECK="${UNINSTALL} >/dev/null
if [ -e ${INSTALL_PREFIX} ]; then
  echo \"${LOG_PREFIX} FAIL 卸载 · ${INSTALL_PREFIX} 还在，第一层有：\$(ls -A ${INSTALL_PREFIX} | head -n 8 | tr '\n' ' ')\"
  exit 1
fi
echo \"${LOG_PREFIX} OK 卸载 · ${INSTALL_PREFIX} 不在了\""
readonly REMOVE_CHECK="${REMOVE_PREFIX_CHECK}
mime_db_settle 卸完
if grep -q -F '${SEPLUGIN_GLOB_ENTRY}' ${MIME_GLOBS_FILE} 2>/dev/null; then
  echo \"${LOG_PREFIX} FAIL 卸载 · 类型数据库 ${MIME_GLOBS_FILE} 里还留着 '${SEPLUGIN_GLOB_ENTRY}'\"
  exit 1
fi
echo \"${LOG_PREFIX} OK 卸载 · 类型数据库里没有 .${SEPLUGIN_EXTENSION} 了\"
echo \"${LOG_PREFIX} 类型数据库装完、卸完各判一次，其中同秒 \${mime_same_second} 次\""

# 纯终端包的那一串（为什么短见文件头）。
readonly TERMINAL_INNER="set -eu
. /etc/os-release
echo \"system: \${PRETTY_NAME}\"
${SETUP}
${INSTALL}
${NODE_IN_PACKAGE} ${CHECKS_MOUNT}/${CHECK_SCRIPT} --installed --flavor ${TERMINAL_FLAVOR}
${REPO_HAS}
${TERMINAL_RECOMMENDS_CHECK}
${REMOVE_PREFIX_CHECK}"

readonly INNER="set -eu
. /etc/os-release
echo \"system: \${PRETTY_NAME}\"
${MIME_DB_SETTLE}
${SETUP}
${INSTALL}
${NODE_IN_PACKAGE} ${CHECKS_MOUNT}/${CHECK_SCRIPT} --installed
${MIME_DB_CHECK}
${SCHEME_CHECK}
${SEPLUGIN_CHECK}
${REPO_HAS}
${FONTS_CHECK}
${REMOVE_CHECK}"

# 不登记 .seplugin 的形态（Me）：装完、卸完类型数据库里都不该有这个扩展名（干净容器里只有这一个包），
# 也就不问样本认成什么、交给谁。链接、字体、卸载后的安装目录照问。
readonly SEPLUGIN_ABSENT_CHECK="if grep -q -F '${SEPLUGIN_GLOB_ENTRY}' ${MIME_GLOBS_FILE} 2>/dev/null; then
  echo \"${LOG_PREFIX} FAIL .${SEPLUGIN_EXTENSION} · ${MAIN_PACKAGE_NAME} 不该登记这个扩展名，类型数据库里却有 '${SEPLUGIN_GLOB_ENTRY}'\"
  exit 1
fi
echo \"${LOG_PREFIX} OK .${SEPLUGIN_EXTENSION} · 类型数据库里没有（${MAIN_PACKAGE_NAME} 不登记它）\""
readonly UNREGISTERED_INNER="set -eu
. /etc/os-release
echo \"system: \${PRETTY_NAME}\"
${SETUP}
${INSTALL}
${NODE_IN_PACKAGE} ${CHECKS_MOUNT}/${CHECK_SCRIPT} --installed
${SEPLUGIN_ABSENT_CHECK}
${SCHEME_CHECK}
${REPO_HAS}
${FONTS_CHECK}
${REMOVE_PREFIX_CHECK}
${SEPLUGIN_ABSENT_CHECK}"

if [[ "${PACKAGE_NAME}" == "${TERMINAL_PACKAGE_NAME}" ]]; then
  readonly CHOSEN_INNER="${TERMINAL_INNER}"
elif [[ "${SEPLUGIN_REGISTERED}" != "1" ]]; then
  readonly CHOSEN_INNER="${UNREGISTERED_INNER}"
else
  readonly CHOSEN_INNER="${INNER}"
fi

exec "${ENGINE}" run --rm \
  -e "${PRODUCT_ENV_NAME}=${PRODUCT}" \
  -v "${PKG_DIR}:${PKG_MOUNT}:ro" -v "${CHECKS_DIR}:${CHECKS_MOUNT}:ro" \
  "${IMAGE}" sh -c "${CHOSEN_INNER}" </dev/null
