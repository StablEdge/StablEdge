//! 应用帧分片与重组（relay-service.md §4.6）。
//!
//! 每条 transport 明文 = flags(1) ‖ chunk；最后一片置 FIN。应用帧（含重组缓冲）上限 64 KiB，
//! 超限即断开，防止对端用无 FIN 的分片撑爆内存。
use super::constants::{MAX_APP_FRAME, RECORD_FLAG_FIN, RECORD_HEADER_LEN, RECORD_MAX_CHUNK};

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum RecordError {
    #[error("app frame exceeds limit")]
    TooLarge,
    #[error("empty record")]
    Empty,
    #[error("reserved record flags set")]
    ReservedFlags,
}

/// 应用帧 → 若干条 transport 明文；空帧也产出一条只有 FIN 的记录。
pub fn split_frame(frame: &[u8]) -> Result<Vec<Vec<u8>>, RecordError> {
    if frame.len() > MAX_APP_FRAME {
        return Err(RecordError::TooLarge);
    }
    if frame.is_empty() {
        return Ok(vec![vec![RECORD_FLAG_FIN]]);
    }
    let chunks: Vec<&[u8]> = frame.chunks(RECORD_MAX_CHUNK).collect();
    let last = chunks.len() - 1;
    Ok(chunks
        .into_iter()
        .enumerate()
        .map(|(idx, chunk)| {
            let mut record = Vec::with_capacity(RECORD_HEADER_LEN + chunk.len());
            record.push(if idx == last { RECORD_FLAG_FIN } else { 0 });
            record.extend_from_slice(chunk);
            record
        })
        .collect())
}

#[derive(Default)]
pub struct Reassembler {
    buf: Vec<u8>,
}

impl Reassembler {
    /// 喂一条解密后的明文；收齐（FIN）时返回完整应用帧。
    pub fn feed(&mut self, record: &[u8]) -> Result<Option<Vec<u8>>, RecordError> {
        let Some((&flags, chunk)) = record.split_first() else {
            return Err(RecordError::Empty);
        };
        if flags & !RECORD_FLAG_FIN != 0 {
            return Err(RecordError::ReservedFlags);
        }
        if self.buf.len() + chunk.len() > MAX_APP_FRAME {
            self.buf.clear();
            return Err(RecordError::TooLarge);
        }
        self.buf.extend_from_slice(chunk);
        if flags & RECORD_FLAG_FIN == 0 {
            return Ok(None);
        }
        Ok(Some(std::mem::take(&mut self.buf)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_frame_splits_into_two_records_and_reassembles() {
        let big = vec![b'x'; MAX_APP_FRAME];
        let parts = split_frame(&big).expect("split");
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0][0], 0);
        assert_eq!(parts[1][0], RECORD_FLAG_FIN);
        assert_eq!(parts[0].len(), RECORD_HEADER_LEN + RECORD_MAX_CHUNK);
        let mut ra = Reassembler::default();
        assert_eq!(ra.feed(&parts[0]).expect("first"), None);
        assert_eq!(ra.feed(&parts[1]).expect("second"), Some(big));
    }

    #[test]
    fn small_and_empty_frames_are_single_fin_records() {
        assert_eq!(split_frame(b"{}").expect("split"), vec![b"\x01{}".to_vec()]);
        assert_eq!(
            split_frame(b"").expect("split"),
            vec![vec![RECORD_FLAG_FIN]]
        );
        let mut ra = Reassembler::default();
        assert_eq!(
            ra.feed(&[RECORD_FLAG_FIN]).expect("empty"),
            Some(Vec::new())
        );
    }

    #[test]
    fn oversize_reserved_flags_and_empty_records_are_rejected() {
        assert_eq!(
            split_frame(&[0u8; MAX_APP_FRAME + 1]),
            Err(RecordError::TooLarge)
        );
        let mut ra = Reassembler::default();
        assert_eq!(ra.feed(&[]), Err(RecordError::Empty));
        assert_eq!(ra.feed(&[0x02, b'a']), Err(RecordError::ReservedFlags));
        let chunk = vec![0u8; RECORD_MAX_CHUNK + RECORD_HEADER_LEN];
        assert_eq!(ra.feed(&chunk), Ok(None));
        // 无 FIN 的第二片把缓冲推过 64 KiB：拒绝并清空缓冲。
        assert_eq!(ra.feed(&chunk), Err(RecordError::TooLarge));
        assert_eq!(ra.feed(b"\x01ok"), Ok(Some(b"ok".to_vec())));
    }
}
