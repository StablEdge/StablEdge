#!/usr/bin/env bash
# 编译 macOS 随包的精简 LGPL 版 ffmpeg（只处理音频；mac 分支专属，保护清单 §51）。
#
# 与 Windows 的 build-ffmpeg.sh 同一份上游源码、同一组组件和许可约束，只换工具链：
#   - Apple clang + macOS SDK，arm64 与 x86_64 各编一份后 lipo 成通用二进制
#     （与 resources/ripgrep-macos/rg 一样，两个架构的包共用同一份文件）；
#   - 最低系统 12.0（与 tauri.macos.conf.json 的 minimumSystemVersion 一致）；
#   - libopus 静态链入；macOS 不支持全静态，产物只依赖 libSystem 与系统自带 framework；
#   - x86_64 关掉 x86asm（本机不装 nasm），音频转码对性能不敏感；
#   - 不依赖 pkg-config：用一个只认 opus 的小 shim 交给 configure。
# 签名不在这里做：tauri build 会给 Resources 里的 Mach-O 签 Developer ID + hardened runtime。
#
# 用法：build-ffmpeg-macos.sh <工作目录> <输出目录>
#   工作目录：源码包、中间产物与对外提供的源码包 tar，可随时整个丢掉；
#   输出目录：放 ffmpeg、许可文件、build-info.txt（即 src-tauri/resources/ffmpeg-macos）。
# 许可约束：不得加 --enable-gpl / --enable-nonfree / --enable-version3，发版检查会拦截。
set -euo pipefail

readonly FFMPEG_VERSION="9.0.2"
readonly FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
readonly FFMPEG_SHA256="8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e"
readonly OPUS_VERSION="1.6.1"
readonly OPUS_URL="https://downloads.xiph.org/releases/opus/opus-${OPUS_VERSION}.tar.gz"
readonly OPUS_SHA256="6ffcb593207be92584df15b32466ed64bbec99109f007c82205f0194572411a1"
readonly MACOS_MIN="12.0"
readonly ARCHS=(arm64 x86_64)
readonly SOURCE_BUNDLE_NAME="stabledge-ffmpeg-${FFMPEG_VERSION}-macos-src"

# 组件清单与 build-ffmpeg.sh 保持一致。
readonly DEMUXERS="mov,matroska,avi,asf,flv,mpegts,mpegps,ogg,wav,w64,mp3,aac,flac,aiff,caf,amr,ac3,eac3"
readonly PARSERS="aac,aac_latm,mpegaudio,opus,vorbis,flac,ac3"
readonly DECODERS="aac,aac_latm,mp3,mp3float,mp2,mp2float,opus,vorbis,flac,alac,ac3,eac3,wmav1,wmav2,wmapro,wmavoice,amrnb,amrwb,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s32le,pcm_f32le,pcm_u8,pcm_alaw,pcm_mulaw,adpcm_ima_wav,adpcm_ms"
readonly ENCODERS="libopus,flac,pcm_s16le"
readonly MUXERS="ogg,opus,flac,wav,segment,null"
readonly FILTERS="aresample,aformat,anull,volumedetect"
readonly PROTOCOLS="file,pipe"
readonly LGPL_MARKER="GNU Lesser General Public License"
readonly LGPL_VERSION_MARKER="version 2.1 of the License, or (at your option) any later version"
readonly BUILD_ROOT_PLACEHOLDER="<build-root>"
# 只允许系统自带的库：libavutil 在 darwin 上固定链 CoreFoundation / CoreVideo / CoreMedia（macOS 12 均自带），
# 第三方库（Homebrew、/usr/local 等）一律拒。
readonly ALLOWED_DYLIB="/usr/lib/libSystem.B.dylib"
readonly ALLOWED_FRAMEWORK_PREFIX="/System/Library/Frameworks/"

if [[ $# -ne 2 ]]; then
  echo "用法：$0 <工作目录> <输出目录>" >&2
  exit 2
fi
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "只能在 macOS 上运行" >&2
  exit 2
fi

mkdir -p "$1" "$2"
WORK_DIR="$(cd "$1" && pwd -P)"
OUT_DIR="$(cd "$2" && pwd -P)"
SRC_DIR="${WORK_DIR}/src"
mkdir -p "${SRC_DIR}"
JOBS="$(sysctl -n hw.ncpu)"
SDK="$(xcrun --sdk macosx --show-sdk-path)"

fetch_verified() {
  local url="$1" sha="$2" dest="${SRC_DIR}/${1##*/}"
  [[ -f "${dest}" ]] || curl -fL --retry 3 -o "${dest}" "${url}"
  echo "${sha}  ${dest}" | shasum -a 256 -c -
}
fetch_verified "${FFMPEG_URL}" "${FFMPEG_SHA256}"
fetch_verified "${OPUS_URL}" "${OPUS_SHA256}"

build_arch() {
  local arch="$1"
  local build="${WORK_DIR}/build-${arch}" prefix="${WORK_DIR}/prefix-${arch}"
  local cflags="-arch ${arch} -isysroot ${SDK} -mmacosx-version-min=${MACOS_MIN}"
  local host_triplet
  case "${arch}" in
    arm64) host_triplet="aarch64-apple-darwin" ;;
    x86_64) host_triplet="x86_64-apple-darwin" ;;
  esac
  mkdir -p "${build}" "${prefix}"

  # ---- libopus（BSD-3）：静态库，关掉需要额外模型数据的深度学习特性 ----
  local opus_src="${build}/opus-${OPUS_VERSION}"
  [[ -d "${opus_src}" ]] || tar -xf "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" -C "${build}"
  [[ -f "${prefix}/lib/libopus.a" ]] || (
    cd "${opus_src}"
    CC="clang" CFLAGS="${cflags} -O2" LDFLAGS="${cflags}" \
      ./configure --prefix="${prefix}" --host="${host_triplet}" \
      --enable-static --disable-shared --disable-doc --disable-extra-programs \
      --disable-deep-plc --disable-dred --disable-osce
    make -j"${JOBS}"
    make install
  )

  # ---- 只认 opus 的 pkg-config shim ----
  local shim="${prefix}/pkg-config-shim"
  cat >"${shim}" <<SHIM
#!/bin/sh
# configure 只会问 opus；其它模块一律回答不存在。
want=""; out=""
for a in "\$@"; do
  case "\$a" in
    --exists|--print-errors|--static|--short-errors) ;;
    --cflags) out="\$out -I${prefix}/include/opus" ;;
    --libs) out="\$out -L${prefix}/lib -lopus" ;;
    --modversion) out="\$out ${OPUS_VERSION}" ;;
    -*) ;;
    *) want="\$want \$a" ;;
  esac
done
for m in \$want; do case "\$m" in opus|'>='|'='|[0-9]*) ;; *) exit 1 ;; esac; done
[ -n "\$out" ] && echo \$out
exit 0
SHIM
  chmod +x "${shim}"

  # ---- FFmpeg（LGPL 2.1 or later）----
  local ff_src="${build}/ffmpeg-${FFMPEG_VERSION}"
  [[ -d "${ff_src}" ]] || tar -xf "${SRC_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz" -C "${build}"
  local args=(
    --prefix="${prefix}"
    --cc=clang --arch="${arch}" --target-os=darwin --enable-cross-compile
    --pkg-config="${shim}" --pkg-config-flags=--static
    --extra-cflags="${cflags} -I${prefix}/include"
    --extra-ldflags="${cflags} -L${prefix}/lib"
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
  [[ "${arch}" == "x86_64" ]] && args+=(--disable-x86asm)
  (
    cd "${ff_src}"
    ./configure "${args[@]}"
    make -j"${JOBS}" ffmpeg
  )
  strip -x "${ff_src}/ffmpeg"
}

for arch in "${ARCHS[@]}"; do
  build_arch "${arch}"
done

# ---- 通用二进制、许可文件 ----
EXE="${OUT_DIR}/ffmpeg"
THIN=()
for arch in "${ARCHS[@]}"; do THIN+=("${WORK_DIR}/build-${arch}/ffmpeg-${FFMPEG_VERSION}/ffmpeg"); done
lipo -create "${THIN[@]}" -output "${EXE}"
chmod 755 "${EXE}"
# 本地 ad-hoc 签名：arm64 上未签名的 Mach-O 不能运行（下面要跑 -buildconf），发版时由 tauri 换成 Developer ID。
codesign --force --sign - "${EXE}"
FIRST_SRC="${WORK_DIR}/build-${ARCHS[0]}"
cp "${FIRST_SRC}/ffmpeg-${FFMPEG_VERSION}/COPYING.LGPLv2.1" "${OUT_DIR}/COPYING.LGPLv2.1"
cp "${FIRST_SRC}/ffmpeg-${FFMPEG_VERSION}/LICENSE.md" "${OUT_DIR}/FFMPEG-LICENSE.md"
cp "${FIRST_SRC}/opus-${OPUS_VERSION}/COPYING" "${OUT_DIR}/OPUS-COPYING"

BUILDCONF="$("${EXE}" -hide_banner -buildconf)"
LICENSE_TEXT="$("${EXE}" -hide_banner -L)"
LICENSE_FLAT="$(tr -s '\r\n' '  ' <<<"${LICENSE_TEXT}")"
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
# 通用二进制的 otool -L 每个架构先输出一行「<文件> (architecture x):」，以冒号结尾，要跳过。
DYLIBS="$(otool -L "${EXE}" | awk '$1 ~ /^\// && $0 !~ /:$/ {print $1}' | sort -u | tr '\n' ' ')"
for lib in ${DYLIBS}; do
  if [[ "${lib}" != "${ALLOWED_DYLIB}" && "${lib}" != "${ALLOWED_FRAMEWORK_PREFIX}"* ]]; then
    echo "ffmpeg 依赖了 ${lib}（只允许 ${ALLOWED_DYLIB} 与 ${ALLOWED_FRAMEWORK_PREFIX}*）" >&2
    exit 1
  fi
done
MINOS="$(for arch in "${ARCHS[@]}"; do vtool -arch "${arch}" -show-build "${EXE}" | awk '/minos/ {print $2}'; done | sort -u | tr '\n' ' ')"
CLANG_LINE="$(clang --version)"
CLANG_LINE="$(head -n 1 <<<"${CLANG_LINE}")"

BUILD_INFO_RAW="$({
  echo "ffmpeg_version=${FFMPEG_VERSION}"
  echo "ffmpeg_source=${FFMPEG_URL}"
  echo "ffmpeg_source_sha256=${FFMPEG_SHA256}"
  echo "opus_version=${OPUS_VERSION}"
  echo "opus_source=${OPUS_URL}"
  echo "opus_source_sha256=${OPUS_SHA256}"
  echo "toolchain=${CLANG_LINE}"
  echo "sdk=macosx $(xcrun --sdk macosx --show-sdk-version)"
  echo "archs=$(lipo -archs "${EXE}")"
  echo "macos_min=${MINOS}"
  echo "exe_size_bytes=$(stat -f %z "${EXE}")"
  echo "exe_sha256=$(shasum -a 256 "${EXE}" | cut -d ' ' -f 1)"
  echo "license=LGPL v2.1 or later（ffmpeg -L 已核对）"
  echo "dylib_imports=${DYLIBS}"
  echo "---- ffmpeg -version ----"
  "${EXE}" -hide_banner -version
  echo "---- ffmpeg -buildconf (${ARCHS[0]}) ----"
  echo "${BUILDCONF}"
})"
BUILD_INFO="${BUILD_INFO_RAW//"${WORK_DIR}"/${BUILD_ROOT_PLACEHOLDER}}"
BUILD_INFO="${BUILD_INFO//"${SDK}"/<macos-sdk>}"
printf '%s\n' "${BUILD_INFO}" >"${OUT_DIR}/build-info.txt"
for local_path in "${WORK_DIR}" "${OUT_DIR}" "${HOME}"; do
  if grep -qiF -- "${local_path}" "${OUT_DIR}/build-info.txt"; then
    echo "build-info.txt 里还有本机路径 ${local_path}，不能对外公开" >&2
    exit 1
  fi
done

# ---- 对应源码包（LGPL 第 4 条：和二进制在同一处提供），放工作目录，不进随包资源 ----
BUNDLE_DIR="${WORK_DIR}/${SOURCE_BUNDLE_NAME}"
mkdir -p "${BUNDLE_DIR}"
cp "${SRC_DIR}/ffmpeg-${FFMPEG_VERSION}.tar.xz" "${SRC_DIR}/opus-${OPUS_VERSION}.tar.gz" "${BUNDLE_DIR}/"
cp "$0" "${BUNDLE_DIR}/build-ffmpeg-macos.sh"
cp "${OUT_DIR}/build-info.txt" "${BUNDLE_DIR}/build-info.txt"
: >"${BUNDLE_DIR}/changes.diff" # 未修改上游源码
tar -cf "${WORK_DIR}/${SOURCE_BUNDLE_NAME}.tar" --uid 0 --gid 0 --uname root --gname wheel \
  -C "${WORK_DIR}" "${SOURCE_BUNDLE_NAME}"

echo "完成：${EXE}"
head -n 14 "${OUT_DIR}/build-info.txt"
