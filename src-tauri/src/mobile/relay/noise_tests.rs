use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

use super::*;
use crate::mobile::relay::constants::{NOISE_MSG2_PAYLOAD, RECORD_MAX_CHUNK};
use crate::mobile::relay::record::Reassembler;
use crate::mobile::relay::test_vectors::{encode_hex, hex, key32, section, text};

/// 测试用发起方（手机侧），只为对拍向量与端到端回环；`session` 的假中转也复用它。
pub(crate) struct Initiator {
    s_priv: Key32,
    e_priv: Key32,
    rs: Key32,
    sym: SymmetricState,
}

impl Initiator {
    pub(crate) fn new(s_priv: Key32, e_priv: Key32, rs: Key32, prologue: &[u8]) -> Self {
        let mut sym = SymmetricState::new();
        sym.mix_hash(prologue);
        sym.mix_hash(&rs);
        Self {
            s_priv,
            e_priv,
            rs,
            sym,
        }
    }

    pub(crate) fn write_message_1(&mut self, payload: &[u8]) -> Vec<u8> {
        let e_pub = public_key(&self.e_priv);
        self.sym.mix_hash(&e_pub);
        self.sym
            .mix_key(&dh(&self.e_priv, &self.rs).unwrap())
            .unwrap();
        let mut out = e_pub.to_vec();
        out.extend(
            self.sym
                .encrypt_and_hash(&public_key(&self.s_priv))
                .unwrap(),
        );
        self.sym
            .mix_key(&dh(&self.s_priv, &self.rs).unwrap())
            .unwrap();
        out.extend(self.sym.encrypt_and_hash(payload).unwrap());
        out
    }

    /// 返回 (载荷, 发起方 send=c1, 发起方 recv=c2, h)。
    pub(crate) fn read_message_2(
        mut self,
        msg: &[u8],
    ) -> (Vec<u8>, CipherState, CipherState, Key32) {
        let re: Key32 = msg[..NOISE_DH_LEN].try_into().unwrap();
        self.sym.mix_hash(&re);
        self.sym.mix_key(&dh(&self.e_priv, &re).unwrap()).unwrap();
        self.sym.mix_key(&dh(&self.s_priv, &re).unwrap()).unwrap();
        let payload = self.sym.decrypt_and_hash(&msg[NOISE_DH_LEN..]).unwrap();
        let (c1, c2) = self.sym.split().unwrap();
        (payload, c1, c2, self.sym.h)
    }
}

#[test]
fn ik_vectors_match_byte_for_byte() {
    let c = section("c_noise_ik");
    let prologue = text(&c, "prologue_utf8").into_bytes();
    let desk_s = key32(&c, "desktop_static_priv_hex");
    assert_eq!(
        encode_hex(&public_key(&desk_s)),
        text(&c, "desktop_static_pub_hex")
    );
    assert_eq!(
        URL_SAFE_NO_PAD.encode(public_key(&desk_s)),
        text(&c, "desktop_static_pub_b64u_qr_k")
    );
    assert_eq!(prologue, super::prologue("r_l3sa9BjCjAYcHLeipcwBqA"));

    let mut phone = Initiator::new(
        key32(&c, "phone_static_priv_hex"),
        key32(&c, "phone_ephemeral_priv_hex"),
        public_key(&desk_s),
        &prologue,
    );
    let msg1 = phone.write_message_1(text(&c, "msg1_payload_utf8").as_bytes());
    assert_eq!(encode_hex(&msg1), text(&c, "msg1_hex"));

    let mut desk =
        Responder::new(desk_s, &prologue).with_ephemeral(key32(&c, "desktop_ephemeral_priv_hex"));
    let p1 = desk.read_message_1(&hex(&c, "msg1_hex")).expect("msg1");
    assert_eq!(p1, text(&c, "msg1_payload_utf8").into_bytes());
    assert_eq!(
        desk.remote_static(),
        Some(key32(&c, "phone_static_pub_hex"))
    );

    let (msg2, mut transport) = desk.write_message_2(NOISE_MSG2_PAYLOAD).expect("msg2");
    assert_eq!(encode_hex(&msg2), text(&c, "msg2_hex"));
    assert_eq!(
        encode_hex(&transport.handshake_hash),
        text(&c, "handshake_hash_hex")
    );

    let (p2, mut phone_send, mut phone_recv, phone_h) = phone.read_message_2(&msg2);
    assert_eq!(p2, text(&c, "msg2_payload_utf8").into_bytes());
    assert_eq!(phone_h, transport.handshake_hash);

    let pt1 = hex(&c, "transport_1_plaintext_hex");
    assert_eq!(
        encode_hex(&phone_send.encrypt_with_ad(&[], &pt1).unwrap()),
        text(&c, "transport_1_hex")
    );
    let rec = transport
        .recv
        .decrypt_with_ad(&[], &hex(&c, "transport_1_hex"))
        .expect("t1");
    let frame = Reassembler::default().feed(&rec).unwrap().expect("fin");
    let parsed: serde_json::Value = serde_json::from_slice(&frame).unwrap();
    assert_eq!(parsed["type"], "ping");

    let back = transport.send.encrypt_with_ad(&[], b"\x01{}").unwrap();
    assert_eq!(phone_recv.decrypt_with_ad(&[], &back).unwrap(), b"\x01{}");
    assert_eq!(
        text(&c, "record_max_chunk_bytes"),
        RECORD_MAX_CHUNK.to_string()
    );
}

#[test]
fn tampered_msg1_and_transport_fail_without_advancing_nonce() {
    let c = section("c_noise_ik");
    let prologue = text(&c, "prologue_utf8").into_bytes();
    let mut msg1 = hex(&c, "msg1_hex");
    let last = msg1.len() - 1;
    msg1[last] ^= 1;
    let mut desk = Responder::new(key32(&c, "desktop_static_priv_hex"), &prologue);
    assert_eq!(desk.read_message_1(&msg1), Err(NoiseError::Decrypt));

    // prologue 不一致（rv_id 不同）同样解不开。
    let mut other = Responder::new(
        key32(&c, "desktop_static_priv_hex"),
        b"stabledge-relay/v1|r_other",
    );
    assert_eq!(
        other.read_message_1(&hex(&c, "msg1_hex")),
        Err(NoiseError::Decrypt)
    );

    let mut desk = Responder::new(key32(&c, "desktop_static_priv_hex"), &prologue)
        .with_ephemeral(key32(&c, "desktop_ephemeral_priv_hex"));
    desk.read_message_1(&hex(&c, "msg1_hex")).unwrap();
    let (_, mut transport) = desk.write_message_2(NOISE_MSG2_PAYLOAD).unwrap();
    let mut bad = hex(&c, "transport_1_hex");
    bad[0] ^= 1;
    assert_eq!(
        transport.recv.decrypt_with_ad(&[], &bad),
        Err(NoiseError::Decrypt)
    );
    // 篡改的那条不消耗 nonce 0。
    assert!(transport
        .recv
        .decrypt_with_ad(&[], &hex(&c, "transport_1_hex"))
        .is_ok());
}

#[test]
fn short_messages_low_order_points_and_reuse_are_rejected() {
    let s = random_key();
    let mut desk = Responder::new(s, b"p");
    assert_eq!(
        desk.read_message_1(&[0u8; MSG1_MIN_LEN - 1]),
        Err(NoiseError::TooShort)
    );
    // 全 0 公钥是低阶点。
    assert_eq!(
        desk.read_message_1(&[0u8; MSG1_MIN_LEN]),
        Err(NoiseError::LowOrderPoint)
    );
    let fresh = Responder::new(s, b"p");
    assert!(matches!(
        fresh.write_message_2(b"{}"),
        Err(NoiseError::State)
    ));
}

#[test]
fn random_handshake_round_trips_both_directions() {
    let desk_s = random_key();
    let mut phone = Initiator::new(random_key(), random_key(), public_key(&desk_s), b"pro");
    let msg1 = phone.write_message_1(b"hi");
    let mut desk = Responder::new(desk_s, b"pro");
    assert_eq!(desk.read_message_1(&msg1).unwrap(), b"hi");
    let (msg2, mut t) = desk.write_message_2(b"ok").unwrap();
    let (p2, mut ps, mut pr, h) = phone.read_message_2(&msg2);
    assert_eq!(p2, b"ok");
    assert_eq!(h, t.handshake_hash);
    for i in 0..3u8 {
        let ct = ps.encrypt_with_ad(&[], &[i]).unwrap();
        assert_eq!(t.recv.decrypt_with_ad(&[], &ct).unwrap(), vec![i]);
        let back = t.send.encrypt_with_ad(&[], &[i, i]).unwrap();
        assert_eq!(pr.decrypt_with_ad(&[], &back).unwrap(), vec![i, i]);
    }
    assert!(t
        .send
        .encrypt_with_ad(&[], &[0u8; NOISE_MAX_MESSAGE])
        .is_err());
}
