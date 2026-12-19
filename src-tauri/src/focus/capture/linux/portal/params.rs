//! 报给 PipeWire 的参数：连流时的 EnumFormat（要什么格式），格式定下后的 Buffers（要什么缓冲）
//! 与 Meta（要 VideoCrop 元数据）。

use pipewire::spa;
use spa::param::format::{FormatProperties, MediaSubtype, MediaType};
use spa::param::video::VideoFormat;
use spa::param::ParamType;
use spa::pod::{self, ChoiceValue, Property, Value as PodValue};
use spa::utils::{Choice, ChoiceEnum, ChoiceFlags, Fraction, Id, Rectangle, SpaTypes};

use super::format::{MAX_DIMENSION, OFFERED_FORMATS};

/// 盯梢一秒取一次，而每来一帧都要整帧拷一遍（4K 下一帧 30 MB 上下）：最高帧率在 1～5
/// 之间协商，默认 2。不在我们这头按时间跳帧：画面不变时合成器不再发帧，跳掉的那帧
/// 可能就是最后一帧。
const MAX_FPS_MIN: u32 = 1;
const MAX_FPS_DEFAULT: u32 = 2;
const MAX_FPS_CEIL: u32 = 5;
/// 合成器的屏幕流 framerate 报 0/1（按需出帧），范围要包含它，否则协商不上。
const VARIABLE_RATE: Fraction = Fraction { num: 0, denom: 1 };
const RATE_CEIL: Fraction = Fraction {
    num: 1000,
    denom: 1,
};
/// 尺寸由生产端定，这里只给一个宽的范围和起点。
const SIZE_DEFAULT: Rectangle = Rectangle {
    width: 1920,
    height: 1080,
};
const SIZE_MIN: Rectangle = Rectangle {
    width: 1,
    height: 1,
};
const SIZE_MAX: Rectangle = Rectangle {
    width: MAX_DIMENSION,
    height: MAX_DIMENSION,
};

const fn fps(num: u32) -> Fraction {
    Fraction { num, denom: 1 }
}

/// 只报原始视频的四种 4 字节格式；不带 VideoModifier，生产端就不会走 DMA-BUF。
pub(super) fn enum_format() -> Result<Vec<u8>, String> {
    let [default_format, ..] = OFFERED_FORMATS;
    let object = pod::object!(
        SpaTypes::ObjectParamFormat,
        ParamType::EnumFormat,
        pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
        pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
        pod::property!(
            FormatProperties::VideoFormat,
            Choice,
            Enum,
            Id,
            default_format,
            VideoFormat::BGRx,
            VideoFormat::BGRA,
            VideoFormat::RGBx,
            VideoFormat::RGBA,
        ),
        pod::property!(
            FormatProperties::VideoSize,
            Choice,
            Range,
            Rectangle,
            SIZE_DEFAULT,
            SIZE_MIN,
            SIZE_MAX
        ),
        pod::property!(
            FormatProperties::VideoFramerate,
            Choice,
            Range,
            Fraction,
            VARIABLE_RATE,
            VARIABLE_RATE,
            RATE_CEIL
        ),
        pod::property!(
            FormatProperties::VideoMaxFramerate,
            Choice,
            Range,
            Fraction,
            fps(MAX_FPS_DEFAULT),
            fps(MAX_FPS_MIN),
            fps(MAX_FPS_CEIL)
        ),
    );
    serialize(object)
}

/// `SPA_PARAM_BUFFERS_dataType` 是可选位的集合（Choice Flags），只放 MemFd 与 MemPtr 两位。
pub(super) fn buffers() -> Result<Vec<u8>, String> {
    let mem_types = (1_i32 << spa::sys::SPA_DATA_MemFd) | (1_i32 << spa::sys::SPA_DATA_MemPtr);
    let data_type = PodValue::Choice(ChoiceValue::Int(Choice(
        ChoiceFlags::empty(),
        ChoiceEnum::Flags {
            default: mem_types,
            flags: Vec::new(),
        },
    )));
    serialize(pod::Object {
        type_: SpaTypes::ObjectParamBuffers.as_raw(),
        id: ParamType::Buffers.as_raw(),
        properties: vec![Property::new(
            spa::sys::SPA_PARAM_BUFFERS_dataType,
            data_type,
        )],
    })
}

/// 请生产端在缓冲上附 VideoCrop：窗口流的帧按显示器大小给（窗口变大小时流尺寸不变），
/// 窗口实际在帧里的哪一块只写在这个元数据里。生产端不支持时协商不出它，不影响连流。
pub(super) fn video_crop_meta() -> Result<Vec<u8>, String> {
    let size = std::mem::size_of::<spa::sys::spa_meta_region>();
    let size = i32::try_from(size).map_err(|e| format!("VideoCrop meta size: {e}"))?;
    serialize(pod::Object {
        type_: SpaTypes::ObjectParamMeta.as_raw(),
        id: ParamType::Meta.as_raw(),
        properties: vec![
            Property::new(
                spa::sys::SPA_PARAM_META_type,
                PodValue::Id(Id(spa::sys::SPA_META_VideoCrop)),
            ),
            Property::new(spa::sys::SPA_PARAM_META_size, PodValue::Int(size)),
        ],
    })
}

/// 格式定下后要报的参数（Buffers 与 VideoCrop 元数据）；建不出来的记日志后跳过。
pub(super) fn after_format() -> Vec<Vec<u8>> {
    [("Buffers", buffers()), ("Meta", video_crop_meta())]
        .into_iter()
        .filter_map(|(what, built)| match built {
            Ok(bytes) => Some(bytes),
            Err(error) => {
                tracing::warn!(what, %error, "focus portal: param pod");
                None
            }
        })
        .collect()
}

fn serialize(object: pod::Object) -> Result<Vec<u8>, String> {
    pod::serialize::PodSerializer::serialize(
        std::io::Cursor::new(Vec::new()),
        &PodValue::Object(object),
    )
    .map(|(cursor, _)| cursor.into_inner())
    .map_err(|e| format!("serialize pod: {e:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use spa::pod::Pod;

    #[test]
    fn all_params_serialize_into_valid_object_pods() {
        let all = [
            enum_format().unwrap(),
            buffers().unwrap(),
            video_crop_meta().unwrap(),
        ];
        assert_eq!(after_format().len(), 2);
        for bytes in all {
            let pod = Pod::from_bytes(&bytes).expect("well-formed pod");
            assert!(pod.is_object());
        }
    }
}
