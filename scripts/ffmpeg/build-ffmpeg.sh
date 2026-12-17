#!/usr/bin/env bash
# 编译随包分发的精简 LGPL 版 ffmpeg.exe（只处理音频）。
#
# 为什么自己编：现成的 LGPL 包体积在百兆量级，还编进了几十个第三方库，每个都要提供对应源码。
# 这里只用 FFmpeg 和 libopus 两份官方源码包，产物是一个不依赖 DLL 的静态 exe。
#
# 环境：MSYS2 的 UCRT64 shell（pacman 装 make diffutils mingw-w64-ucrt-x86_64-gcc
#       mingw-w64-ucrt-x86_64-pkgconf mingw-w64-ucrt-x86_64-nasm）。
# 用法：build-ffmpeg.sh <工作目录> <输出目录>
#   工作目录：放下载的源码包和中间产物，可以随时整个丢掉；
#   输出目录：放 ffmpeg.exe、许可文件、build-info.txt 和对应源码包。
# 许可约束：不得加 --enable-gpl / --enable-nonfree / --enable-version3，发版检查会拦截。
set -euo pipefail

readonly FFMPEG_VERSION="9.0.2"
readonly FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
readonly FFMPEG_SHA256="8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e"
readonly OPUS_VERSION="1.6.1"
readonly OPUS_URL="https://downloads.xiph.org/releases/opus/opus-${OPUS_VERSION}.tar.gz"
readonly OPUS_SHA256="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"
readonly REQUIRED_MSYSTEM="UCRT64"
readonly HOST_TRIPLET="x86_64-w64-mingw32"
readonly SOURCE_BUNDLE_NAME="stabledge-ffmpeg-${FFMPEG_VERSION}-src"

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

if [[ $# -ne 2 ]]; then
  echo "用法：$0 <工作目录> <输出目录>" >&2
  exit 2
fi
if [[ "${MSYSTEM:-}" != "${REQUIRED_MSYSTEM}" ]]; then
  echo "请在 MSYS2 ${REQUIRED_MSYSTEM} shell 里运行（当前 MSYSTEM=${MSYSTEM:-未设置}）" >&2
  exit 2
fi

WORK_DIR="$(realpath -m "$1")"
OUT_DIR="$(realpath -m "$2")"
SRC_DIR="${WORK_DIR}/src"
BUILD_DIR="${WORK_DIR}/build"
PREFIX="${WORK_DIR}/prefix"
JOBS="$(nproc)"
mkdir -p "${SRC_DIR}" "${BUILD_DIR}" "${PREFIX}" "${OUT_DIR}"

fetch_verified() {
  local url="$1" sha="$2" dest="${SRC_DIR}/${1##*/}"
  [[ -f "${dest}" ]] || curl -fL --retry 3 -o "${dest}" "${url}"
  echo "${sha}  ${dest}" | sha256sum -c -
}

fetch_verified "${FFMPEG_URL}" "${FFMPEG_SHA256}"
fetch_verified "${OPUS_URL}" "${OPUS_SHA256}"

# ---- libopus（BSD-3）：静态库，关掉需要额外模型数据的深度学习特性，减小体积 ----
OPUS_SRC="${BUILD_DIR}/opus-${OPUS_VERSION}"
[[ -d "${OPUS_SRC}" ]] || tar -xf "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" -C "${BUILD_DIR}"
# 同一工作目录重跑时跳过已装好的 libopus（MSYS2 下重编一次要十几分钟）。
[[ -f "${PREFIX}/lib/libopus.a" ]] || (
  cd "${OPUS_SRC}"
  ./configure --prefix="${PREFIX}" --host="${HOST_TRIPLET}" \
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
  --pkg-config=pkgconf --pkg-config-flags=--static
  --extra-cflags="-I${PREFIX}/include"
  --extra-ldflags="-L${PREFIX}/lib -static"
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
  make -j"${JOBS}" ffmpeg.exe
)

# ---- 产物、许可文件、构建记录 ----
EXE="${OUT_DIR}/ffmpeg.exe"
cp "${FFMPEG_SRC}/ffmpeg.exe" "${EXE}"
cp "${FFMPEG_SRC}/COPYING.LGPLv2.1" "${OUT_DIR}/COPYING.LGPLv2.1"
cp "${FFMPEG_SRC}/LICENSE.md" "${OUT_DIR}/FFMPEG-LICENSE.md"
cp "${OPUS_SRC}/COPYING" "${OUT_DIR}/OPUS-COPYING"

# 先整体取输出再截取：直接接 head 会让上游收到 SIGPIPE，在 pipefail 下误判失败。
BUILDCONF="$("${EXE}" -hide_banner -buildconf)"
LICENSE_TEXT="$("${EXE}" -hide_banner -L)"
# Windows 下输出是 CRLF，回车和换行都要换成空格。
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

BUILD_INFO_RAW="$({
  echo "ffmpeg_version=${FFMPEG_VERSION}"
  echo "ffmpeg_source=${FFMPEG_URL}"
  echo "ffmpeg_source_sha256=${FFMPEG_SHA256}"
  echo "opus_version=${OPUS_VERSION}"
  echo "opus_source=${OPUS_URL}"
  echo "opus_source_sha256=${OPUS_SHA256}"
  echo "toolchain=${GCC_LINE}"
  echo "nasm=$(nasm -v)"
  echo "exe_size_bytes=$(stat -c %s "${EXE}")"
  echo "exe_sha256=$(sha256sum "${EXE}" | cut -d ' ' -f 1)"
  echo "license=LGPL v2.1 or later（ffmpeg -L 已核对）"
  echo "dll_imports=$(objdump -p "${EXE}" | awk '/DLL Name/ {print $3}' | sort -u | tr '\n' ' ')"
  echo "---- ffmpeg -version ----"
  "${EXE}" -hide_banner -version
  echo "---- ffmpeg -buildconf ----"
  echo "${BUILDCONF}"
})"
# configure 行里的 --prefix / -I / -L 都是工作目录下的绝对路径（MSYS 形式 /d/... 与 Windows 形式 D:/... 都可能出现）。
WORK_DIR_WIN="$(cygpath -m "${WORK_DIR}")"
BUILD_INFO="${BUILD_INFO_RAW//"${WORK_DIR}"/${BUILD_ROOT_PLACEHOLDER}}"
BUILD_INFO="${BUILD_INFO//"${WORK_DIR_WIN}"/${BUILD_ROOT_PLACEHOLDER}}"
printf '%s\n' "${BUILD_INFO}" >"${OUT_DIR}/build-info.txt"
for local_path in "${WORK_DIR}" "${WORK_DIR_WIN}" "${OUT_DIR}" "$(cygpath -m "${OUT_DIR}")" "${HOME}"; do
  if grep -qiF -- "${local_path}" "${OUT_DIR}/build-info.txt"; then
    echo "build-info.txt 里还有本机路径 ${local_path}，不能对外公开" >&2
    exit 1
  fi
done

# ---- 对应源码包（LGPL 第 4 条：和二进制在同一处提供）----
BUNDLE_DIR="${WORK_DIR}/${SOURCE_BUNDLE_NAME}"
mkdir -p "${BUNDLE_DIR}"
cp "${SRC_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz" "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" "${BUNDLE_DIR}/"
cp "$0" "${BUNDLE_DIR}/build-ffmpeg.sh"
cp "${OUT_DIR}/build-info.txt" "${BUNDLE_DIR}/build-info.txt"
: >"${BUNDLE_DIR}/changes.diff" # 未修改上游源码
# 归档里不记本机用户名与组名。
tar -cf "${OUT_DIR}/${SOURCE_BUNDLE_NAME}.tar" --owner=0 --group=0 --numeric-owner \
  -C "${WORK_DIR}" "${SOURCE_BUNDLE_NAME}"

echo "完成：${EXE}"
head -n 12 "${OUT_DIR}/build-info.txt"
