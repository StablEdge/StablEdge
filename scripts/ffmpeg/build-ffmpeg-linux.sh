#!/usr/bin/env bash
# 编译随 Linux 包分发的精简 LGPL 版 ffmpeg（只处理音频）。Windows 版见同目录的 build-ffmpeg.sh；
# 两边的版本、源码校验值、组件清单必须一致，由 scripts/linux/ffmpeg-linux.test.mjs 逐项比对。
#
# 和 Windows 版的差别：libopus 静态编入，glibc 动态链接（把 glibc 也静态编进去要另外承担它的
# LGPL 义务）。产物只许依赖 libc 和 libm，要求的 glibc 不得高于支持的最老系统自带的版本。
#
# 环境：Ubuntu 22.04（支持的最老系统）容器，装 build-essential nasm pkg-config curl xz-utils
#       ca-certificates。在更新的系统上编出来的程序会要求更高的 glibc，脚本末尾会拦下。
# 用法：build-ffmpeg-linux.sh <工作目录> <输出目录>
#       build-ffmpeg-linux.sh --fetch-only <工作目录>
#   工作目录：放下载的源码包和中间产物，可以随时整个丢掉；
#   输出目录：放 ffmpeg、许可文件、build-info.txt 和对应源码包；
#   --fetch-only：只下载两个源码包并核对校验值。下载不占 CPU 却可能很慢，构建机上需要排队的
#     只有编译：先在队外跑这一条，排到了再跑完整的（已经下好的不会重下）。
# 许可约束：不得加 --enable-gpl / --enable-nonfree / --enable-version3，发版检查会拦截。
set -euo pipefail
# 产物要进安装包：同组可写的文件装成 root 属主后是提权入口，不能跟着登录环境的默认值走。
umask 022

readonly FFMPEG_VERSION="9.0.2"
readonly FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
readonly FFMPEG_SHA256="8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e"
readonly OPUS_VERSION="1.6.1"
readonly OPUS_URL="https://downloads.xiph.org/releases/opus/opus-${OPUS_VERSION}.tar.gz"
readonly OPUS_SHA256="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"
readonly SOURCE_BUNDLE_NAME="stabledge-ffmpeg-${FFMPEG_VERSION}-linux-src"
# 与 scripts/linux/package-constants.mjs 的 MAX_GLIBC_VERSION 同值（Ubuntu 22.04 自带的版本）。
readonly MAX_GLIBC_VERSION="2.35"
# 动态依赖只许有这两个：多出别的库说明 configure 自动探测到了系统里的东西，换台机器就可能缺。
readonly ALLOWED_NEEDED="libc.so.6 libm.so.6"

# 只开音频需要的组件；不解码视频，只从视频容器里取音轨。
readonly DEMUXERS="mov,matroska,avi,asf,flv,mpegts,mpegps,ogg,wav,w64,mp3,aac,flac,aiff,caf,amr,ac3,eac3"
readonly PARSERS="aac,aac_latm,mpegaudio,opus,vorbis,flac,ac3"
readonly DECODERS="aac,aac_latm,mp3,mp3float,mp2,mp2float,opus,vorbis,flac,alac,ac3,eac3,wmav1,wmav2,wmapro,wmavoice,amrnb,amrwb,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw,adpcm_ima_wav,adpcm_ms"
readonly ENCODERS="libopus,flac,pcm_s16le"
readonly MUXERS="ogg,opus,flac,wav,segment,null"
# volumedetect：提交前做静音检测（纯静音会让识别服务报错）。
readonly FILTERS="aresample,aformat,anull,volumedetect"
# ffmpeg -L 的许可声明里必须出现的两句（原文按 60 列换行，所以先把换行合并再匹配）。
readonly LGPL_MARKER="GNU Lesser General Public License"
readonly LGPL_VERSION_MARKER="version 2.1 of the License, or (at your option) any later version"
readonly PROTOCOLS="file,pipe"
# build-info.txt 会随源码包对外公开：里面的本机工作目录一律换成这个占位符。
readonly BUILD_ROOT_PLACEHOLDER="<build-root>"
readonly FETCH_ONLY_FLAG="--fetch-only"
# 下载会坏在三处：连不上、连上了不动、下到一半断掉。--retry 只管得了最后一种，前两种各要一道限制，
# 否则一条挂住的连接会一直等下去。速度下限定得很低：慢不要紧，只拦完全不动的。
readonly DOWNLOAD_RETRIES="3"
readonly CONNECT_TIMEOUT_SECONDS="30"
readonly STALL_BYTES_PER_SECOND="1024"
readonly STALL_SECONDS="60"
readonly PARTIAL_SUFFIX=".part"

if [[ "${1:-}" == "${FETCH_ONLY_FLAG}" ]]; then
  MODE="fetch"
  WANTED_ARGS=1
  shift
else
  MODE="build"
  WANTED_ARGS=2
fi
if [[ $# -ne ${WANTED_ARGS} ]]; then
  echo "用法：$0 <工作目录> <输出目录>" >&2
  echo "      $0 ${FETCH_ONLY_FLAG} <工作目录>" >&2
  exit 2
fi
if [[ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]]; then
  echo "只在 x86_64 Linux 上运行（当前 $(uname -s)-$(uname -m)）" >&2
  exit 2
fi

WORK_DIR="$(realpath -m "$1")"
SRC_DIR="${WORK_DIR}/src"
mkdir -p "${SRC_DIR}"

fetch_verified() {
  local url="$1" sha="$2" dest="${SRC_DIR}/${1##*/}"
  if [[ ! -f "${dest}" ]]; then
    # 先下到临时名字再改名：下到一半断掉的文件不会被下一次当成已经下好的。
    curl -fL --retry "${DOWNLOAD_RETRIES}" --connect-timeout "${CONNECT_TIMEOUT_SECONDS}" \
      --speed-limit "${STALL_BYTES_PER_SECOND}" --speed-time "${STALL_SECONDS}" \
      -o "${dest}${PARTIAL_SUFFIX}" "${url}"
    mv "${dest}${PARTIAL_SUFFIX}" "${dest}"
  fi
  echo "${sha}  ${dest}" | sha256sum -c -
}

fetch_verified "${FFMPEG_URL}" "${FFMPEG_SHA256}"
fetch_verified "${OPUS_URL}" "${OPUS_SHA256}"
if [[ "${MODE}" == "fetch" ]]; then
  echo "源码包已下好并核对：${SRC_DIR}"
  exit 0
fi

OUT_DIR="$(realpath -m "$2")"
BUILD_DIR="${WORK_DIR}/build"
PREFIX="${WORK_DIR}/prefix"
JOBS="$(nproc)"
mkdir -p "${BUILD_DIR}" "${PREFIX}" "${OUT_DIR}"

# ---- libopus（BSD-3）：静态库，关掉需要额外模型数据的深度学习特性，减小体积 ----
OPUS_SRC="${BUILD_DIR}/opus-${OPUS_VERSION}"
[[ -d "${OPUS_SRC}" ]] || tar -xf "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" -C "${BUILD_DIR}"
[[ -f "${PREFIX}/lib/libopus.a" ]] || (
  cd "${OPUS_SRC}"
  # --with-pic：静态库要链进位置无关的可执行文件（这套工具链的默认产物）。
  ./configure --prefix="${PREFIX}" --with-pic \
    --enable-static --disable-shared --disable-doc --disable-extra-programs \
    --disable-deep-plc --disable-dred --disable-osce
  make -j"${JOBS}"
  make install
)

# ---- FFmpeg（LGPL 2.1 or later）----
FFMPEG_SRC="${BUILD_DIR}/ffmpeg-${FFMPEG_VERSION}"
[[ -d "${FFMPEG_SRC}" ]] || tar -xf "${SRC_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz" -C "${BUILD_DIR}"
CONFIGURE_ARGS=(
  --prefix="${PREFIX}"
  --pkg-config=pkg-config --pkg-config-flags=--static
  --extra-cflags="-I${PREFIX}/include"
  --extra-ldflags="-L${PREFIX}/lib"
  --enable-static --disable-shared --enable-small
  --disable-everything --disable-autodetect --disable-network
  --disable-doc --disable-debug --disable-ffplay --disable-ffprobe
  --disable-avdevice --disable-swscale
  --enable-libopus
  --enable-protocol="${PROTOCOLS}"
  --enable-demuxer="${DEMUXERS}"
  --enable-parser="${PARSERS}"
  --enable-decoder="${DECODERS}"
  --enable-encoder="${ENCODERS}"
  --enable-muxer="${MUXERS}"
  --enable-filter="${FILTERS}"
)
(
  cd "${FFMPEG_SRC}"
  PKG_CONFIG_PATH="${PREFIX}/lib/pkgconfig" ./configure "${CONFIGURE_ARGS[@]}"
  make -j"${JOBS}" ffmpeg
)

# ---- 产物、许可文件 ----
EXE="${OUT_DIR}/ffmpeg"
install -m 755 "${FFMPEG_SRC}/ffmpeg" "${EXE}"
install -m 644 "${FFMPEG_SRC}/COPYING.LGPLv2.1" "${OUT_DIR}/COPYING.LGPLv2.1"
install -m 644 "${FFMPEG_SRC}/LICENSE.md" "${OUT_DIR}/FFMPEG-LICENSE.md"
install -m 644 "${OPUS_SRC}/COPYING" "${OUT_DIR}/OPUS-COPYING"

# ---- 核对：许可、动态依赖、glibc 要求 ----
# 先整体取输出再截取：直接接 head 会让上游收到 SIGPIPE，在 pipefail 下误判失败。
BUILDCONF="$("${EXE}" -hide_banner -buildconf)"
LICENSE_TEXT="$("${EXE}" -hide_banner -L)"
LICENSE_FLAT="$(tr -s '\r\n' '  ' <<<"${LICENSE_TEXT}")"
GCC_LINE="$(gcc --version)"
GCC_LINE="$(head -n 1 <<<"${GCC_LINE}")"
for forbidden in --enable-gpl --enable-nonfree --enable-version3; do
  if grep -q -- "${forbidden}" <<<"${BUILDCONF}"; then
    echo "构建配置里出现了 ${forbidden}，不能分发" >&2
    exit 1
  fi
done
if ! grep -qF "${LGPL_MARKER}" <<<"${LICENSE_FLAT}" || ! grep -qF "${LGPL_VERSION_MARKER}" <<<"${LICENSE_FLAT}"; then
  echo "ffmpeg -L 没有声明 LGPL，不能分发" >&2
  exit 1
fi

DYNAMIC_SECTION="$(objdump -p "${EXE}")"
NEEDED="$(awk '$1 == "NEEDED" {print $2}' <<<"${DYNAMIC_SECTION}" | sort -u | tr '\n' ' ')"
NEEDED="${NEEDED% }"
for lib in ${NEEDED}; do
  if [[ " ${ALLOWED_NEEDED} " != *" ${lib} "* ]]; then
    echo "ffmpeg 动态依赖了 ${lib}，只许依赖 ${ALLOWED_NEEDED}" >&2
    exit 1
  fi
done
DYNAMIC_SYMBOLS="$(objdump -T "${EXE}")"
# 没有带版本的符号时 grep 以 1 退出，不算失败。
GLIBC_VERSIONS="$(grep -o 'GLIBC_[0-9.]*' <<<"${DYNAMIC_SYMBOLS}" || true)"
GLIBC_REQUIRED="$(sort -u -V <<<"${GLIBC_VERSIONS}" | tail -n 1)"
GLIBC_REQUIRED="${GLIBC_REQUIRED#GLIBC_}"
if [[ -z "${GLIBC_REQUIRED}" ]]; then
  echo "读不出 ffmpeg 要求的 glibc 版本" >&2
  exit 1
fi
HIGHER="$(printf '%s\n%s\n' "${GLIBC_REQUIRED}" "${MAX_GLIBC_VERSION}" | sort -V | tail -n 1)"
if [[ "${HIGHER}" != "${MAX_GLIBC_VERSION}" ]]; then
  echo "ffmpeg 要求 glibc ${GLIBC_REQUIRED}，高于上限 ${MAX_GLIBC_VERSION}（要在支持的最老系统上编译）" >&2
  exit 1
fi

# ---- 构建记录 ----
BUILD_OS="$(. /etc/os-release && echo "${PRETTY_NAME}")"
BUILD_INFO_RAW="$({
  echo "ffmpeg_version=${FFMPEG_VERSION}"
  echo "ffmpeg_source=${FFMPEG_URL}"
  echo "ffmpeg_source_sha256=${FFMPEG_SHA256}"
  echo "opus_version=${OPUS_VERSION}"
  echo "opus_source=${OPUS_URL}"
  echo "opus_source_sha256=${OPUS_SHA256}"
  echo "build_os=${BUILD_OS}"
  echo "toolchain=${GCC_LINE}"
  echo "nasm=$(nasm -v)"
  echo "exe_size_bytes=$(stat -c %s "${EXE}")"
  echo "exe_sha256=$(sha256sum "${EXE}" | cut -d ' ' -f 1)"
  echo "license=LGPL v2.1 or later（ffmpeg -L 已核对）"
  echo "needed_libs=${NEEDED}"
  echo "glibc_required=${GLIBC_REQUIRED}"
  echo "---- ffmpeg -version ----"
  "${EXE}" -hide_banner -version
  echo "---- ffmpeg -buildconf ----"
  echo "${BUILDCONF}"
})"
# configure 行里的 --prefix / -I / -L 都是工作目录下的绝对路径。
BUILD_INFO="${BUILD_INFO_RAW//"${WORK_DIR}"/${BUILD_ROOT_PLACEHOLDER}}"
printf '%s\n' "${BUILD_INFO}" >"${OUT_DIR}/build-info.txt"
for local_path in "${WORK_DIR}" "${OUT_DIR}" "${HOME}"; do
  # 容器里 HOME 可能就是 /root 甚至 /，太短的路径拿来搜没有意义。
  [[ "${#local_path}" -gt 1 ]] || continue
  if grep -qiF -- "${local_path}" "${OUT_DIR}/build-info.txt"; then
    echo "build-info.txt 里还有本机路径 ${local_path}，不能对外公开" >&2
    exit 1
  fi
done

# ---- 对应源码包（LGPL 第 4 条：和二进制在同一处提供）----
BUNDLE_DIR="${WORK_DIR}/${SOURCE_BUNDLE_NAME}"
mkdir -p "${BUNDLE_DIR}"
cp "${SRC_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz" "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" "${BUNDLE_DIR}/"
cp "$0" "${BUNDLE_DIR}/build-ffmpeg-linux.sh"
cp "${OUT_DIR}/build-info.txt" "${BUNDLE_DIR}/build-info.txt"
: >"${BUNDLE_DIR}/changes.diff" # 未修改上游源码
# 归档里不记本机用户名与组名。
tar -cf "${OUT_DIR}/${SOURCE_BUNDLE_NAME}.tar" --owner=0 --group=0 --numeric-owner \
  -C "${WORK_DIR}" "${SOURCE_BUNDLE_NAME}"

echo "完成：${EXE}"
head -n 14 "${OUT_DIR}/build-info.txt"
