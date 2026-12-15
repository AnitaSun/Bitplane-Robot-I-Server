# Bitplane Robot I — リレー CGI（relay/）の単体テスト（Python）
# 実行: python3 tests/relay.test.py
# ネットワークには触れず、入力検証・URL 組み立て・リダイレクト検証・
# チャレンジ検出の純粋関数だけを検証する。実ページの取得可否（Fastly の
# チャレンジ方針）はデプロイ時の live 確認（TEST_PLAN.md M11/M14）が担当。
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
RELAY = os.path.join(HERE, "..", "relay")


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(RELAY, name))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


search = load("bc-search.py")
music = load("bc-music.py")
dg = load("discogs.py")
yt = load("youtube.py")
am = load("apple.py")
store = load("store.py")

pass_count = 0
failures = []


def eq(got, want, label):
    global pass_count
    if got == want:
        pass_count += 1
        print("PASS | %s" % label)
    else:
        failures.append(label)
        print("FAIL | %s | got=%r want=%r" % (label, got, want))


# ---- bc-search: キーワード検証 ----
eq(search.clean_query("Bitplane"), "Bitplane", "clean_query: 通常のキーワード")
eq(search.clean_query("  Nala   Sinephro "), "Nala Sinephro", "clean_query: 空白を詰めて trim")
eq(search.clean_query("a\tb\nc"), "a b c", "clean_query: 制御文字は空白に落とす")
eq(search.clean_query(""), "", "clean_query: 空 → ''")
eq(search.clean_query("   "), "", "clean_query: 空白だけ → ''")
eq(search.clean_query("x" * 200), "x" * 200, "clean_query: 200 文字は上限内")
eq(search.clean_query("x" * 201), "", "clean_query: 201 文字は上限超え → ''")

# ---- bc-search: 検索 URL は固定で組み立てる ----
eq(search.build_search_url("Bitplane"), "https://bandcamp.com/search?q=Bitplane", "build_search_url: 基本形")
eq(search.build_search_url("a&b c"), "https://bandcamp.com/search?q=a%26b+c", "build_search_url: & と空白をエンコード")

# ---- bc-search: リダイレクト検証（bandcamp.com 配下・https のみ） ----
eq(search.redirect_target_ok("https://bandcamp.com/search?q=x", 1), True, "redirect: bandcamp.com は可")
eq(search.redirect_target_ok("https://artist.bandcamp.com/", 1), True, "redirect: サブドメインは可")
eq(search.redirect_target_ok("https://example.com/search", 1), False, "redirect: 他ホストは不可")
eq(search.redirect_target_ok("http://bandcamp.com/search", 1), False, "redirect: http は不可")
eq(search.redirect_target_ok("https://bandcamp.com/search", 4), False, "redirect: 回数上限超えは不可")

# ---- bc-search: チャレンジ検出（本文のふりをしない） ----
eq(search.is_challenge("<title>Client Challenge</title>"), True, "is_challenge: Client Challenge を検出")
eq(search.is_challenge('<script src="/_fs-ch-abc/x.js"></script>'), True, "is_challenge: /_fs-ch- を検出")
eq(search.is_challenge("<html>normal page</html>"), False, "is_challenge: 通常ページは検出しない")

# ---- bc-music: 既存の URL 検証が壊れていないこと（回帰確認） ----
eq(music.normalize_music_url("https://testartist.bandcamp.com/"), "https://testartist.bandcamp.com/music", "bc-music normalize: ルート → /music")
eq(music.normalize_music_url("https://example.com/"), "", "bc-music normalize: 他ホストは拒否")

# ---- discogs: 入力検証と URL 組み立て ----
eq(dg.clean_artist_id("999"), "999", "discogs clean_artist_id: 数字は可")
eq(dg.clean_artist_id(" 42 "), "42", "discogs clean_artist_id: 前後の空白は落とす")
eq(dg.clean_artist_id("12a3"), "", "discogs clean_artist_id: 数字以外は拒否")
eq(dg.clean_artist_id(""), "", "discogs clean_artist_id: 空は拒否")
eq(dg.clean_page("2"), 2, "discogs clean_page: 通常")
eq(dg.clean_page("0"), 1, "discogs clean_page: 0 は 1 に丸める")
eq(dg.clean_page("99"), 10, "discogs clean_page: 上限 10 に丸める")
eq(dg.clean_page("x"), 1, "discogs clean_page: 不正値は 1")
eq(dg.clean_query("a&b"), "a&b", "discogs clean_query: 通常のキーワード")
eq(dg.clean_query("x" * 201), "", "discogs clean_query: 上限超え → ''")
eq(dg.build_search_url("Test Artist"), "https://api.discogs.com/database/search?q=Test%20Artist&type=artist&per_page=10", "discogs build_search_url: 固定形＋エンコード")
eq(dg.build_releases_url("999", 2), "https://api.discogs.com/artists/999/releases?sort=year&sort_order=desc&per_page=100&page=2", "discogs build_releases_url: 固定形")
eq(dg.clean_release_type("master"), "master", "discogs clean_release_type: master 可")
eq(dg.clean_release_type("release"), "release", "discogs clean_release_type: release 可")
eq(dg.clean_release_type("artist"), "", "discogs clean_release_type: それ以外は拒否")
eq(dg.build_image_url("master", "101"), "https://api.discogs.com/masters/101", "discogs build_image_url: master")
eq(dg.build_image_url("release", "102"), "https://api.discogs.com/releases/102", "discogs build_image_url: release")
# images[0]（1枚目＝primary＝ジャケ正面）の高解像度 uri だけを抜く
eq(dg.pick_primary_image({"images": [
    {"type": "primary", "uri": "https://i.discogs.com/a/rs:fit/g:sm/q:90/h:600/w:600/x.jpeg",
     "uri150": "https://i.discogs.com/a150.jpeg", "width": 600, "height": 594},
    {"type": "secondary", "uri": "https://i.discogs.com/b.jpeg", "width": 600, "height": 600},
]}), {"uri": "https://i.discogs.com/a/rs:fit/g:sm/q:90/h:600/w:600/x.jpeg",
      "uri150": "https://i.discogs.com/a150.jpeg", "width": 600, "height": 594},
   "discogs pick_primary_image: 1枚目の uri/寸法を返す")
eq(dg.pick_primary_image({"images": []}), None, "discogs pick_primary_image: 画像なし → None")
eq(dg.pick_primary_image({}), None, "discogs pick_primary_image: images 無し → None")
eq(dg.pick_primary_image({"images": [{"uri": "https://evil.example/x.jpg"}]}), None,
   "discogs pick_primary_image: i.discogs.com 以外は通さない")

# ---- discogs: config からのトークン読み込み ----
import io
import tempfile

with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
    tf.write('{"discogs_token": "tok-xyz"}')
    cfg_ok = tf.name
with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
    tf.write('{"discogs_token": ""}')
    cfg_empty = tf.name
dg.CONFIG_PATH = cfg_ok
eq(dg.load_token(), "tok-xyz", "discogs load_token: 設定済みなら値を返す")
dg.CONFIG_PATH = cfg_empty
eq(dg.load_token(), "", "discogs load_token: 空文字は未設定")
dg.CONFIG_PATH = "/nonexistent/player-relay-config.json"
eq(dg.load_token(), "", "discogs load_token: ファイルが無ければ未設定")


def run_main(env):
    """discogs.main() を CGI 環境で実行し、(ステータス行, JSON) を返す。"""
    class FakeStdout:
        def __init__(self):
            self.buffer = io.BytesIO()
    old_env = dict(os.environ)
    old_out = sys.stdout
    fake = FakeStdout()
    try:
        os.environ.update(env)
        sys.stdout = fake
        dg.main()
    finally:
        sys.stdout = old_out
        os.environ.clear()
        os.environ.update(old_env)
    raw = fake.buffer.getvalue().decode("utf-8")
    head, _, body = raw.partition("\r\n\r\n")
    import json as _json
    return head, _json.loads(body)


# トークン未設定なら Discogs を叩かず正直に返す
dg.CONFIG_PATH = "/nonexistent/player-relay-config.json"
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=search&q=Test"})
eq(body, {"status": "error", "reason": "token-not-configured"}, "discogs main: トークン未設定 → token-not-configured")
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=releases&id=999"})
eq(body, {"status": "error", "reason": "token-not-configured"}, "discogs main: releases でもトークン未設定を先に返す")
# 入力検証がトークン確認より先に働く
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=other"})
eq(body, {"status": "error", "reason": "op"}, "discogs main: 未知の op は 400 reason=op")
eq("Status: 400" in head, True, "discogs main: op 不正は HTTP 400")
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=releases&id=12a3"})
eq(body, {"status": "error", "reason": "id"}, "discogs main: id が数字でない → reason=id")
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=search&q="})
eq(body, {"status": "error", "reason": "query"}, "discogs main: q が空 → reason=query")
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=image&type=artist&id=101"})
eq(body, {"status": "error", "reason": "id"}, "discogs main: image の type 不正 → reason=id")
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=image&type=master&id=12a3"})
eq(body, {"status": "error", "reason": "id"}, "discogs main: image の id が数字でない → reason=id")
# image op: キャッシュがあればトークン未設定でも Discogs を叩かず返す
import os as _os
_cache_dir = tempfile.mkdtemp()
dg.IMAGE_CACHE_DIR = _cache_dir
dg.save_image_cache("master", "101", {"uri": "https://i.discogs.com/x.jpeg", "uri150": "", "width": 600, "height": 600})
head, body = run_main({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=image&type=master&id=101"})
eq(body, {"status": "ok", "json": {"image": {"uri": "https://i.discogs.com/x.jpeg", "uri150": "", "width": 600, "height": 600}}},
   "discogs main: image はサーバ側キャッシュから返す")
eq(dg.load_image_cache("release", "999"), False, "discogs load_image_cache: 無ければ False")
head, body = run_main({"REQUEST_METHOD": "POST", "QUERY_STRING": "op=search&q=Test"})
eq(body, {"status": "error", "reason": "method"}, "discogs main: POST は 405 reason=method")
eq("Status: 405" in head, True, "discogs main: POST は HTTP 405")


# ---- youtube: 入力検証と URL 組み立て ----
eq(yt.clean_query("a&b"), "a&b", "youtube clean_query: 通常のキーワード")
eq(yt.clean_query("x" * 201), "", "youtube clean_query: 上限超え → ''")
eq(yt.build_search_url("Test Query", "KEY-abc"),
   "https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=15&q=Test%20Query&key=KEY-abc",
   "youtube build_search_url: 固定形＋エンコード（キーは Google 向け URL のみ）")

# ---- youtube: config からのキー読み込み ----
with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
    tf.write('{"youtube_api_key": "key-xyz", "discogs_token": "tok"}')
    ycfg_ok = tf.name
with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
    tf.write('{"youtube_api_key": ""}')
    ycfg_empty = tf.name
yt.CONFIG_PATH = ycfg_ok
eq(yt.load_api_key(), "key-xyz", "youtube load_api_key: 設定済みなら値を返す")
yt.CONFIG_PATH = ycfg_empty
eq(yt.load_api_key(), "", "youtube load_api_key: 空文字は未設定")
yt.CONFIG_PATH = "/nonexistent/player-relay-config.json"
eq(yt.load_api_key(), "", "youtube load_api_key: ファイルが無ければ未設定")


def run_main_yt(env):
    """youtube.main() を CGI 環境で実行し、(ステータス行, JSON) を返す。"""
    class FakeStdout:
        def __init__(self):
            self.buffer = io.BytesIO()
    old_env = dict(os.environ)
    old_out = sys.stdout
    fake = FakeStdout()
    try:
        os.environ.update(env)
        sys.stdout = fake
        yt.main()
    finally:
        sys.stdout = old_out
        os.environ.clear()
        os.environ.update(old_env)
    raw = fake.buffer.getvalue().decode("utf-8")
    head, _, body = raw.partition("\r\n\r\n")
    import json as _json
    return head, _json.loads(body)


# キー未設定なら Google を叩かず正直に返す
yt.CONFIG_PATH = "/nonexistent/player-relay-config.json"
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=search&q=Test"})
eq(body, {"status": "error", "reason": "key-not-configured"}, "youtube main: キー未設定 → key-not-configured")
# 入力検証がキー確認より先に働く
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=other&q=Test"})
eq(body, {"status": "error", "reason": "op"}, "youtube main: 未知の op は 400 reason=op")
eq("Status: 400" in head, True, "youtube main: op 不正は HTTP 400")
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=search&q="})
eq(body, {"status": "error", "reason": "query"}, "youtube main: q が空 → reason=query")
head, body = run_main_yt({"REQUEST_METHOD": "POST", "QUERY_STRING": "op=search&q=Test"})
eq(body, {"status": "error", "reason": "method"}, "youtube main: POST は 405 reason=method")
eq("Status: 405" in head, True, "youtube main: POST は HTTP 405")

# ---- youtube ytmsearch: 候補の整形（純粋関数） ----
eq(yt.shape_song_results([
    {"title": "Beta Song", "artists": [{"name": "Test Artist"}], "album": {"name": "Test Album", "id": "MPREb_x"},
     "thumbnails": [{"url": "http://img/w120", "width": 120, "height": 120}, {"url": "http://img/w60", "width": 60, "height": 60}]},
    {"title": "No Album", "artists": [], "album": None, "thumbnails": []},
    "junk",
]), [
    {"title": "Beta Song", "artists": ["Test Artist"], "album": "Test Album", "albumId": "MPREb_x", "thumb": "http://img/w120"},
    {"title": "No Album", "artists": [], "album": "", "albumId": None, "thumb": ""},
], "youtube shape_song_results: 整形・最大サムネ・欠損フィールドの吸収")
eq(yt.shape_song_results(None), [], "youtube shape_song_results: None → []")

# ---- youtube ytmsearch: 取得（ytmusicapi を差し替えて検証） ----
import types as _types


class _FakeYT:
    def search(self, q, filter=None, limit=None):
        return [{"title": "Beta Song", "artists": [{"name": "Test Artist"}],
                 "album": {"name": "Test Album", "id": "MPREb_x"},
                 "thumbnails": [{"url": "http://img/w120"}]}]


_saved_ytm = sys.modules.get("ytmusicapi")
sys.modules["ytmusicapi"] = _types.SimpleNamespace(YTMusic=lambda: _FakeYT())
eq(yt.fetch_ytm_songs("Test Artist Beta Song"),
   ([{"title": "Beta Song", "artists": ["Test Artist"], "album": "Test Album", "albumId": "MPREb_x", "thumb": "http://img/w120"}], None),
   "youtube fetch_ytm_songs: 検索できれば整形済み候補を返す")
sys.modules["ytmusicapi"] = None  # import を失敗させる
eq(yt.fetch_ytm_songs("Test Artist Beta Song"), (None, "ytmusic-unavailable"),
   "youtube fetch_ytm_songs: ytmusicapi 未導入 → ytmusic-unavailable")
if _saved_ytm is not None:
    sys.modules["ytmusicapi"] = _saved_ytm
else:
    del sys.modules["ytmusicapi"]

# ---- youtube ytmsearch: main() の振る舞い ----
_orig_fetch = yt.fetch_ytm_songs
yt.fetch_ytm_songs = lambda q: (None, "ytmusic-unavailable")
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=ytmsearch&q=Test"})
eq(body, {"status": "error", "reason": "ytmusic-unavailable"}, "youtube main: ytmsearch で ytmusic 未導入 → 正直に理由を返す")
yt.fetch_ytm_songs = lambda q: ([{"title": "Beta Song", "artists": ["Test Artist"], "album": "Test Album", "albumId": "MPREb_x", "thumb": "http://img/w120"}], None)
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=ytmsearch&q=Test"})
eq(body, {"status": "ok", "json": [{"title": "Beta Song", "artists": ["Test Artist"], "album": "Test Album", "albumId": "MPREb_x", "thumb": "http://img/w120"}]},
   "youtube main: ytmsearch 成功時は整形済み候補を返す")
yt.fetch_ytm_songs = _orig_fetch
head, body = run_main_yt({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=ytmsearch&q="})
eq(body, {"status": "error", "reason": "query"}, "youtube main: ytmsearch で q が空 → reason=query")

# ---- apple: config からの設定読み込み ----
def _write_cfg(obj):
    import json as _json
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as tf:
        tf.write(_json.dumps(obj))
        return tf.name


am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456", "apple_key_id": "KEY1234567",
                             "apple_key_path": "/home/ubuntu/AuthKey_KEY1234567.p8"})
eq(am.load_apple_config(),
   {"team_id": "TEAM123456", "key_id": "KEY1234567",
    "key_path": "/home/ubuntu/AuthKey_KEY1234567.p8"},
   "apple load_apple_config: 設定済みなら値を返す")
am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456", "apple_key_id": "KEY1234567"})
eq(am.load_apple_config(), None, "apple load_apple_config: key_path が無ければ未設定")
am.CONFIG_PATH = _write_cfg({"apple_team_id": "", "apple_key_id": "KEY1234567",
                             "apple_key_path": "/x.p8"})
eq(am.load_apple_config(), None, "apple load_apple_config: 空文字は未設定")
am.CONFIG_PATH = "/nonexistent/player-relay-config.json"
eq(am.load_apple_config(), None, "apple load_apple_config: ファイルが無ければ未設定")


def run_main_am(env):
    """apple.main() を CGI 環境で実行し、(ステータス行, JSON) を返す。"""
    class FakeStdout:
        def __init__(self):
            self.buffer = io.BytesIO()
    old_env = dict(os.environ)
    old_out = sys.stdout
    fake = FakeStdout()
    try:
        os.environ.update(env)
        sys.stdout = fake
        am.main()
    finally:
        sys.stdout = old_out
        os.environ.clear()
        os.environ.update(old_env)
    raw = fake.buffer.getvalue().decode("utf-8")
    head, _, body = raw.partition("\r\n\r\n")
    import json as _json
    return head, _json.loads(body)


# 未設定なら鍵に触れず正直に返す（クライアントは静かに無効化する）
am.CONFIG_PATH = "/nonexistent/player-relay-config.json"
head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=apple-token"})
eq(body, {"status": "error", "reason": "key-not-configured"},
   "apple main: 未設定 → key-not-configured")
head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=other"})
eq(body, {"status": "error", "reason": "op"}, "apple main: 未知の op は 400 reason=op")
eq("Status: 400" in head, True, "apple main: op 不正は HTTP 400")
head, body = run_main_am({"REQUEST_METHOD": "POST", "QUERY_STRING": "op=apple-token"})
eq(body, {"status": "error", "reason": "method"}, "apple main: POST は 405 reason=method")
eq("Status: 405" in head, True, "apple main: POST は HTTP 405")

# config にパスはあるが .p8 が無い／壊れている場合は理由を区別する
am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456", "apple_key_id": "KEY1234567",
                             "apple_key_path": "/nonexistent/AuthKey.p8"})
head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=apple-token"})
eq(body, {"status": "error", "reason": "key-unreadable"},
   "apple main: .p8 が読めない → key-unreadable")
with tempfile.NamedTemporaryFile("w", suffix=".p8", delete=False) as tf:
    tf.write("-----BEGIN PRIVATE KEY-----\nnot-base64!!\n-----END PRIVATE KEY-----\n")
    bad_p8 = tf.name
am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456", "apple_key_id": "KEY1234567",
                             "apple_key_path": bad_p8})
head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=apple-token"})
eq(body, {"status": "error", "reason": "key-invalid"},
   "apple main: .p8 が壊れている → key-invalid")

# ---- apple: ES256 JWT 発行（openssl で生成した使い捨て鍵で検証。実鍵は使わない） ----
import base64 as _b64
import json as _json
import shutil as _shutil
import subprocess as _subprocess


def _b64url_decode(s):
    return _b64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


if _shutil.which("openssl"):
    with tempfile.TemporaryDirectory() as td:
        p8_path = os.path.join(td, "AuthKey_TEST.p8")
        _subprocess.run(["openssl", "genpkey", "-algorithm", "EC",
                         "-pkeyopt", "ec_paramgen_curve:P-256", "-out", p8_path],
                        check=True, capture_output=True)
        with open(p8_path, "r", encoding="utf-8") as f:
            pem_text = f.read()
        cfg = {"team_id": "TEAM123456", "key_id": "KEY1234567", "key_path": p8_path}
        token, expires_at = am.make_developer_token(cfg, pem_text, now=1700000000)
        header_b64, payload_b64, sig_b64 = token.split(".")
        eq(_json.loads(_b64url_decode(header_b64)),
           {"alg": "ES256", "kid": "KEY1234567", "typ": "JWT"},
           "apple JWT: header（alg/kid/typ）")
        eq(_json.loads(_b64url_decode(payload_b64)),
           {"iss": "TEAM123456", "iat": 1700000000, "exp": 1700003600,
            "origin": ["https://bitplane.info", "https://example.com"]},
           "apple JWT: payload（iss/iat/exp=1時間）")
        eq(expires_at, 1700003600000, "apple JWT: expiresAt は epoch ms")
        # 署名（r||s 生形式）を DER に直して openssl で検証する
        raw_sig = _b64url_decode(sig_b64)
        eq(len(raw_sig), 64, "apple JWT: ES256 署名は r||s 各32バイト")

        def _der_int(b):
            b = b.lstrip(b"\x00") or b"\x00"
            if b[0] & 0x80:
                b = b"\x00" + b
            return b"\x02" + bytes([len(b)]) + b

        der_sig = _der_int(raw_sig[:32]) + _der_int(raw_sig[32:])
        der_sig = b"\x30" + bytes([len(der_sig)]) + der_sig
        sig_path = os.path.join(td, "sig.der")
        input_path = os.path.join(td, "input.txt")
        pub_path = os.path.join(td, "pub.pem")
        with open(sig_path, "wb") as f:
            f.write(der_sig)
        with open(input_path, "wb") as f:
            f.write((header_b64 + "." + payload_b64).encode("ascii"))
        _subprocess.run(["openssl", "pkey", "-in", p8_path, "-pubout", "-out", pub_path],
                        check=True, capture_output=True)
        verify = _subprocess.run(["openssl", "dgst", "-sha256", "-verify", pub_path,
                                  "-signature", sig_path, input_path],
                                 capture_output=True, text=True)
        eq(verify.stdout.strip(), "Verified OK", "apple JWT: 署名が openssl 検証を通る")

        # openssl が使えない場合の標準ライブラリ実装でも署名できる
        # （key_path を渡さなければフォールバック経路になる）
        pure_token, _ = am.make_developer_token(
            {"team_id": "TEAM123456", "key_id": "KEY1234567"}, pem_text, now=1700000000)
        ph, pp, ps = pure_token.split(".")
        praw = _b64url_decode(ps)
        pder = _der_int(praw[:32]) + _der_int(praw[32:])
        with open(sig_path, "wb") as f:
            f.write(b"\x30" + bytes([len(pder)]) + pder)
        with open(input_path, "wb") as f:
            f.write((ph + "." + pp).encode("ascii"))
        verify = _subprocess.run(["openssl", "dgst", "-sha256", "-verify", pub_path,
                                  "-signature", sig_path, input_path],
                                 capture_output=True, text=True)
        eq(verify.stdout.strip(), "Verified OK",
           "apple JWT: 標準ライブラリ実装の署名も openssl 検証を通る")

        # main() 経由でも発行できる
        am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456",
                                     "apple_key_id": "KEY1234567",
                                     "apple_key_path": p8_path})
        head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=apple-token"})
        eq(body.get("status"), "ok", "apple main: 設定済みなら status=ok")
        eq(len(str(body.get("token", "")).split(".")), 3, "apple main: token は JWT 形式")
        eq(isinstance(body.get("expiresAt"), int), True, "apple main: expiresAt は数値")

        # 別曲線（P-384）の鍵は署名前に弾く
        p384_path = os.path.join(td, "AuthKey_P384.p8")
        _subprocess.run(["openssl", "genpkey", "-algorithm", "EC",
                         "-pkeyopt", "ec_paramgen_curve:P-384", "-out", p384_path],
                        check=True, capture_output=True)
        am.CONFIG_PATH = _write_cfg({"apple_team_id": "TEAM123456",
                                     "apple_key_id": "KEY1234567",
                                     "apple_key_path": p384_path})
        head, body = run_main_am({"REQUEST_METHOD": "GET", "QUERY_STRING": "op=apple-token"})
        eq(body, {"status": "error", "reason": "key-invalid"},
           "apple main: P-256 でない鍵 → key-invalid")
else:
    print("SKIP | apple JWT: openssl が無いため署名検証を省略")

# ---- store: スラッグと候補生成 ----
eq(store.slugify("Björk"), "bjork", "store slugify: Björk→bjork")
eq(store.slugify("The Chemical Brothers"), "thechemicalbrothers", "store slugify: 空白除去")
eq(store.build_candidates("Björk", "https://bjork.com/")[1], ("https://shop.bjork.com/", "official-subdomain"), "store candidates: shop.bjork.com")
eq(store.build_candidates("The Chemical Brothers", "https://www.thechemicalbrothers.com/")[0], ("https://store.thechemicalbrothers.com/", "official-subdomain"), "store candidates: store.thechemicalbrothers.com")
eq(("https://store.chemicalbrothers.com/", "slug-store") in store.build_candidates("The Chemical Brothers", ""), True, "store candidates: the無しスラッグ")
eq(store.build_candidates("Björk", "https://127.0.0.1/"), [("https://store.bjork.com/", "slug-store"), ("https://shop.bjork.com/", "slug-shop"), ("https://bjork.booth.pm/", "booth-guess")], "store candidates: IP公式URLは無視＋BOOTH推測候補")
eq(store.official_host("https://localhost/"), ("", ""), "store official_host: localhost拒否")
eq(len(store.build_candidates("A Very Long Artist Name Here", "https://example.com/")) <= 8, True, "store candidates: 上限8")
eq(store.page_looks_like_store("<title>Björk Shop</title> merch cart", "Björk"), True, "store判定: 名前+ストア語")
eq(store.page_looks_like_store("<title>Shop</title> products checkout", "Björk"), False, "store判定: 名前なし不採用")
eq(store.page_looks_like_store("bjork.com domain for sale shop", "Björk"), False, "store判定: 駐車不採用")
eq(store.page_looks_like_store("The Chemical Brothers official store", "The Chemical Brothers"), True, "store判定: 複数語名")
eq(store.host_is_public("127.0.0.1"), False, "store SSRF: IP拒否")
eq(store.host_is_public("localhost"), False, "store SSRF: localhost拒否")
# ---- store: 検索パース・除外・スコア・キュー ----
_ddg = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fshop.bjork.com%2F">Björk Official Shop</a><a class="result__snippet">merch</a>'
eq(store.parse_ddg_html(_ddg)[0]["url"], "https://shop.bjork.com/", "store検索: DDG uddg展開")
import base64 as _b64
_bing = '<h2><a href="https://www.bing.com/ck/a?u=a1' + _b64.urlsafe_b64encode(b"https://store.example.com/").decode().rstrip("=") + '">Official Store</a></h2>'
eq(store.parse_bing_html(_bing)[0]["url"], "https://store.example.com/", "store検索: Bing ck/a展開")
eq(store.is_excluded("https://en.wikipedia.org/wiki/Bjork"), True, "store検索: wikipedia除外")
eq(store.is_excluded("https://bjork.bandcamp.com/"), True, "store検索: bandcamp除外")
eq(store.is_excluded("https://shop.bjork.com/"), False, "store検索: 公式shop残る")
eq(store.score_candidate({"url":"https://shop.bjork.com/","title":"Björk Official Shop","snippet":""}, "Björk", "https://bjork.com/") > store.score_candidate({"url":"https://example.com/","title":"stuff","snippet":""}, "Björk", "https://bjork.com/"), True, "store検索: スコア順")
eq(store.search_queries("Björk")[0], '"Björk" official store merch', "store検索: クエリ")
eq(hasattr(store, "claude_judge"), False, "store: Muse API経路なし")
eq(hasattr(store, "enqueue_judgement"), True, "store: 判定キューあり")
eq(store.score_candidate({"url":"https://www.bjork.com/","title":"Björk Official","snippet":""}, "Björk", "https://bjork.com/") < 30, True, "store検索: 公式トップ減点")
eq(any("BOOTH" in q for q in store.search_queries("BITPLANE")), True, "store検索: BOOTHクエリあり")
eq(any(q.startswith("site:booth.pm") for q in store.search_queries("BITPLANE")), True, "store検索: site:booth.pmクエリあり")
eq(store.is_excluded("https://bitplane.booth.pm/"), False, "store検索: booth.pmは除外しない")
eq(store.score_candidate({"url":"https://bitplane.booth.pm/","title":"BITPLANE - BOOTH","snippet":""}, "BITPLANE", "") > store.score_candidate({"url":"https://example.com/bitplane","title":"BITPLANE","snippet":""}, "BITPLANE", ""), True, "store検索: BOOTHサブドメインを加点")
eq(store.page_looks_like_store("<title>BITPLANE - BOOTH</title> 商品をカートに入れる", "BITPLANE"), True, "store判定: BOOTHページ（日本語ストア語）")
import tempfile as _tf, os as _os, json as _json
with _tf.NamedTemporaryFile("w", suffix=".json", delete=False) as _f:
    _json.dump({"BITPLANE": {"url": "https://bitplane.booth.pm/"}}, _f); _rp = _f.name
_old_rp = store.RESULTS_PATH; store.RESULTS_PATH = _rp
eq(store.find_store("BITPLANE", "")[0], {"url": "https://bitplane.booth.pm/", "via": "sakurako-judged"}, "store: 桜子判定済みBOOTHは実地検証なしで返す")
store.RESULTS_PATH = _old_rp; _os.unlink(_rp)

print("RELAY SUMMARY: pass=%d fail=%d" % (pass_count, len(failures)))
if failures:
    print("FAILURES: " + " ; ".join(failures))
sys.exit(1 if failures else 0)
