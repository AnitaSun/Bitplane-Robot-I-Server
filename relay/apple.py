#!/usr/bin/env python3
# Bitplane Robot I — Apple Music MusicKit JS 開発者トークン発行（リレー）
#
# MusicKit JS の開発者トークンは ES256 JWT（header kid=Key ID、
# payload iss=Team ID, iat, exp 最大180日）で、署名鍵（.p8）は
# サーバ側にしか置けない。クライアント（公開されるプレイヤー）に
# 鍵を埋め込む設計は成り立たないため、Discogs / YouTube リレーと
# 同じく鍵をサーバ側 config に寄せ、この CGI が短命（1時間）の
# トークンを発行する。クライアントは発行されたトークンだけを受け取り、
# MusicKit.configure({developerToken}) に渡す。期限前に再取得する
# 前提なので、漏れても影響は最大1時間に閉じる。
#
# 使い方（GET のみ）:
#   /player/relay/apple.py?op=apple-token
# 応答: JSON {"status":"ok","token":"<JWT>","expiresAt":<epoch ms>}
#       または {"status":"error","reason":"key-not-configured"|
#        "key-unreadable"|"key-invalid"|"op"|"method"|"internal"}
#       （形式は discogs.py / youtube.py と揃えてある。expiresAt は
#        クライアントの Date.now() と直接比べられる epoch ミリ秒）
#
# 鍵の置き場所: サーバ上の config ファイル（他リレーと共用）
#   /home/ubuntu/player-relay-config.json（権限 600、web 公開領域の外）
#   形式: {"apple_team_id": "...", "apple_key_id": "...",
#          "apple_key_path": "/home/ubuntu/AuthKey_XXXXXXXXXX.p8"}
#   .p8 ファイル自体も権限 600 で web 公開領域の外に置く。
# 値は本人がサーバ上で直接入力する。この CGI は読むだけ。未設定
# （キー無し・空文字・ファイル無し）の場合は
# reason="key-not-configured" を正直に返し、クライアントは
# Apple Music を静かに無効化する（トーストを出さない）。
# config にパスはあるが .p8 が読めない場合は "key-unreadable"、
# 読めたが P-256 秘密鍵として解釈できない場合は "key-invalid" と
# 区別する（運用側が切り分けられるように。クライアントの扱いは同じ）。
#
# 署名: 既存リレーは標準ライブラリのみ（+ youtube.py の任意依存
# ytmusicapi）で、cryptography は前提にできない。ES256（ECDSA P-256
# + SHA-256）の署名は openssl コマンド（dgst -sign）を第一候補とし、
# openssl が無い・失敗する環境では標準ライブラリだけの実装
# （.p8 の最小限の ASN.1 パース＋整数演算による楕円曲線演算）へ
# フォールバックする。鍵の中身・発行したトークンは応答（トークン
# 自体）以外、ログにもエラー文にも絶対に出さない。
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common
import base64
import hashlib
import json
import secrets
import subprocess
import time

CONFIG_PATH = relay_common.config_path_from_env()
TOKEN_TTL_SEC = 3600  # 1時間（Apple の上限180日より十分短く）

# NIST P-256（prime256v1 / secp256r1）のパラメータ
_P256_P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
_P256_A = _P256_P - 3
_P256_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
_P256_GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
_P256_GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5
_P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
# prime256v1 の OID 1.2.840.10045.3.1.7 の DER 内容バイト列
_OID_PRIME256V1 = bytes([0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07])


def load_apple_config():
    """config から Apple の設定を読む。未設定なら None。
    戻り値は {"team_id","key_id","key_path"}（値はログに出さない）。"""
    cfg = relay_common.read_config(CONFIG_PATH)
    if cfg is None:
        return None
    team_id = str(cfg.get("apple_team_id") or "").strip()
    key_id = str(cfg.get("apple_key_id") or "").strip()
    key_path = str(cfg.get("apple_key_path") or "").strip()
    if not team_id or not key_id or not key_path:
        return None
    return {"team_id": team_id, "key_id": key_id, "key_path": key_path}


def _read_der_tlv(buf, pos):
    """DER の TLV を1つ読む。(tag, content_start, content_end, next_pos)。
    不正な入力は ValueError（内容は例外文に含めない）。"""
    if pos + 2 > len(buf):
        raise ValueError("der truncated")
    tag = buf[pos]
    pos += 1
    if tag & 0x1F == 0x1F:
        raise ValueError("der multi-byte tag unsupported")
    first_len = buf[pos]
    pos += 1
    if first_len & 0x80:
        num = first_len & 0x7F
        if num == 0 or num > 4 or pos + num > len(buf):
            raise ValueError("der length invalid")
        length = int.from_bytes(buf[pos:pos + num], "big")
        pos += num
    else:
        length = first_len
    end = pos + length
    if end > len(buf):
        raise ValueError("der truncated")
    return tag, pos, end, end


def _der_children(buf, start, end):
    """SEQUENCE の中身を [(tag, content_start, content_end), ...] に割る。"""
    out = []
    pos = start
    while pos < end:
        tag, cs, ce, pos = _read_der_tlv(buf, pos)
        out.append((tag, cs, ce))
    if pos != end:
        raise ValueError("der sequence length mismatch")
    return out


def parse_p8_private_scalar(pem_text):
    """Apple の .p8（PKCS#8 PEM、EC P-256）から秘密スカラー d を取り出す。
    形式が合わなければ ValueError。鍵の中身は例外文に含めない。

    PKCS#8: SEQUENCE { INTEGER version,
                       SEQUENCE { OID ecPublicKey, OID prime256v1 },
                       OCTET STRING { ECPrivateKey } }
    ECPrivateKey: SEQUENCE { INTEGER 1, OCTET STRING d, ... }
    """
    lines = [ln.strip() for ln in str(pem_text or "").splitlines()
             if ln.strip() and not ln.strip().startswith("-----")]
    try:
        der = base64.b64decode("".join(lines), validate=True)
    except Exception:
        raise ValueError("p8 base64 invalid")
    tag, cs, ce, nxt = _read_der_tlv(der, 0)
    if tag != 0x30 or nxt != len(der):
        raise ValueError("p8 not a pkcs8 sequence")
    top = _der_children(der, cs, ce)
    if len(top) < 3:
        raise ValueError("p8 pkcs8 fields missing")
    # アルゴリズム識別子: EC かつ prime256v1 であることを確認する
    # （別曲線の鍵で署名して Apple に弾かれる前に、ここで正直に失敗する）
    alg_tag, alg_cs, alg_ce = top[1]
    if alg_tag != 0x30:
        raise ValueError("p8 algorithm missing")
    alg = _der_children(der, alg_cs, alg_ce)
    if len(alg) < 2 or alg[1][0] != 0x06 or der[alg[1][1]:alg[1][2]] != _OID_PRIME256V1:
        raise ValueError("p8 curve is not prime256v1")
    oct_tag, oct_cs, oct_ce = top[2]
    if oct_tag != 0x04:
        raise ValueError("p8 private key octet string missing")
    inner = der[oct_cs:oct_ce]
    tag, cs, ce, nxt = _read_der_tlv(inner, 0)
    if tag != 0x30 or nxt != len(inner):
        raise ValueError("p8 ec private key sequence invalid")
    fields = _der_children(inner, cs, ce)
    if len(fields) < 2 or fields[1][0] != 0x04:
        raise ValueError("p8 ec private scalar missing")
    d = int.from_bytes(inner[fields[1][1]:fields[1][2]], "big")
    if not (1 <= d < _P256_N):
        raise ValueError("p8 ec private scalar out of range")
    return d


def _ec_add(p1, p2):
    """P-256 上の点加算。点は (x, y)、無限遠点は None。"""
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    x1, y1 = p1
    x2, y2 = p2
    if x1 == x2 and (y1 + y2) % _P256_P == 0:
        return None
    if p1 == p2:
        lam = (3 * x1 * x1 + _P256_A) * pow(2 * y1, -1, _P256_P) % _P256_P
    else:
        lam = (y2 - y1) * pow((x2 - x1) % _P256_P, -1, _P256_P) % _P256_P
    x3 = (lam * lam - x1 - x2) % _P256_P
    y3 = (lam * (x1 - x3) - y1) % _P256_P
    return (x3, y3)


def _ec_mul(k, point):
    """スカラー倍（double-and-add）。k は正の整数。"""
    result = None
    addend = point
    while k:
        if k & 1:
            result = _ec_add(result, addend)
        addend = _ec_add(addend, addend)
        k >>= 1
    return result


def sign_es256(signing_input, d):
    """ES256 署名。JWT 形式の生署名 r||s（各32バイト）を返す。
    k は secrets による暗号論的乱数（RFC 6979 の決定論的 k ではないが、
    十分なエントロピーの乱数であれば ECDSA として安全）。s は low-s に
    正規化する（検証側の malleability 対策として一般的な形）。"""
    z = int.from_bytes(hashlib.sha256(signing_input).digest(), "big")
    while True:
        k = secrets.randbelow(_P256_N - 1) + 1
        r = _ec_mul(k, (_P256_GX, _P256_GY))[0] % _P256_N
        if r == 0:
            continue
        s = pow(k, -1, _P256_N) * (z + r * d) % _P256_N
        if s == 0:
            continue
        if s > _P256_N // 2:
            s = _P256_N - s
        return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def sign_es256_openssl(signing_input, key_path):
    """openssl dgst -sha256 -sign で署名し、JWT 形式の生署名 r||s を返す。
    openssl が無い・署名に失敗した場合は例外（呼び出し側が標準ライブラリ
    実装へフォールバックする）。鍵の中身はコマンドラインにもログにも
    出さない（パスだけを渡し、入力は stdin、stderr は捨てる）。"""
    proc = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", key_path],
        input=signing_input, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=5, check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise ValueError("openssl signing failed")
    der = proc.stdout
    tag, cs, ce, nxt = _read_der_tlv(der, 0)
    if tag != 0x30 or nxt != len(der):
        raise ValueError("openssl signature der invalid")
    fields = _der_children(der, cs, ce)
    if len(fields) != 2 or fields[0][0] != 0x02 or fields[1][0] != 0x02:
        raise ValueError("openssl signature der invalid")
    r = int.from_bytes(der[fields[0][1]:fields[0][2]], "big")
    s = int.from_bytes(der[fields[1][1]:fields[1][2]], "big")
    if not (1 <= r < _P256_N and 1 <= s < _P256_N):
        raise ValueError("openssl signature out of range")
    if s > _P256_N // 2:
        s = _P256_N - s
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def make_developer_token(cfg, pem_text, now=None):
    """(JWT 文字列, expiresAt epoch ms) を返す。pem_text は .p8 の中身。
    now は epoch 秒（テスト用に注入可能）。
    署名は openssl を優先し、使えなければ標準ライブラリ実装で署名する。
    .p8 の形式・曲線の検証はどちらの経路でも先に行う。"""
    d = parse_p8_private_scalar(pem_text)
    iat = int(now if now is not None else time.time())
    exp = iat + TOKEN_TTL_SEC
    header = {"alg": "ES256", "kid": cfg["key_id"], "typ": "JWT"}
    payload = {"iss": cfg["team_id"], "iat": iat, "exp": exp,
               "origin": ["https://bitplane.info", "https://example.com"]}
    signing_input = (
        b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
        + "."
        + b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    ).encode("ascii")
    signature = None
    if cfg.get("key_path"):
        try:
            signature = sign_es256_openssl(signing_input, cfg["key_path"])
        except Exception:
            signature = None  # openssl 不在・失敗時は下の実装で署名する
    if signature is None:
        signature = sign_es256(signing_input, d)
    token = signing_input.decode("ascii") + "." + b64url(signature)
    return token, exp * 1000


def issue_token():
    """(応答 dict, None) か (None, reason) を返す。"""
    cfg = load_apple_config()
    if cfg is None:
        return None, "key-not-configured"
    try:
        with open(cfg["key_path"], "r", encoding="utf-8") as f:
            pem_text = f.read()
    except Exception:
        return None, "key-unreadable"
    try:
        token, expires_at = make_developer_token(cfg, pem_text)
    except ValueError:
        return None, "key-invalid"
    return {"status": "ok", "token": token, "expiresAt": expires_at}, None


respond = relay_common.respond


def main():
    if relay_common.reject_non_get():
        return
    qs = relay_common.query_params()
    op = relay_common.query_param(qs, "op")
    if op != "apple-token":
        relay_common.respond_error(400, "op")
        return
    obj, reason = issue_token()
    if obj is None:
        relay_common.respond_error(200, reason or "key-not-configured")
        return
    respond(200, obj)


if __name__ == "__main__":
    # 例外文に鍵やトークンが混ざらないよう、型名だけをログに出す
    relay_common.run_cgi("apple", main, log_type_only=True)
