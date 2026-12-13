#!/usr/bin/env python3
# Bitplane Robot I — Discogs API 中継（リレー）
#
# Discogs API は全エンドポイントで認証必須（無認証は 401）。以前は利用者
# 自身のパーソナルトークンをプレイヤーの設定画面で登録してもらい、
# クライアントが api.discogs.com を直接叩いていたが、「公開するなら
# 利用者全員にトークンを用意させる設計は成り立たない」という本人の
# 判断（2026-12-10）で、トークンをサーバ側に寄せた。クライアントは
# api.discogs.com を直接叩かず、この CGI がサーバ側 config のトークンで
# Discogs API を代理する。
#
# 使い方（GET のみ）:
#   /player/relay/discogs.py?op=search&q=<アーティスト名>
#       → https://api.discogs.com/database/search?q=...&type=artist&per_page=10
#   /player/relay/discogs.py?op=releases&id=<アーティストID>&page=<n>
#       → https://api.discogs.com/artists/<id>/releases?sort=year&sort_order=desc&per_page=100&page=<n>
#   /player/relay/discogs.py?op=image&type=<master|release>&id=<ID>
#       → https://api.discogs.com/<masters|releases>/<id> の images[0]
#         （1枚目＝primary＝ジャケ正面）の高解像度 uri だけを返す。
#         アーティスト releases 一覧の thumb は 150px・q:40 で、署名付き
#         URL のためサイズ書き換えは 403 になる（2026-12-13 実測）。
#         応答: {"status":"ok","json":{"image":{uri,uri150,width,height}|null}}
#         結果はサーバ側 /tmp に30日キャッシュし、Discogs のレート制限
#         （認証時 60回/分）を全利用者で分け合っても枯らさない。
# 応答: JSON {"status":"ok","json":<Discogs の応答そのもの>} または
#       {"status":"error","reason":"token-not-configured"|"op"|"query"|"id"|
#        "auth"|"http"|"fetch"|"method"|"internal", "httpStatus":<任意>}
#       （形式は bc-music.py / bc-search.py と揃えてある）
#
# トークンの置き場所: サーバ上の config ファイル
#   /home/ubuntu/player-relay-config.json（権限 600、web 公開領域の外）
#   形式: {"discogs_token": ""}
# 値は本人がサーバ上で直接入力する。この CGI は読むだけ。未設定
# （空文字・ファイル無し・キー無し）の場合は Discogs を叩かず
# reason="token-not-configured" を正直に返し、クライアントはその旨を
# 表示する（無言で失敗しない）。
#
# 入力検証: op は search / releases / image のみ、id は数字のみ、page は
# 1〜10 に丸める。任意 URL の取得には構造的に使えない（オープン
# proxy 化しない。bc-search.py と同じ方針）。
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common
import json
import re
import urllib.parse

CONFIG_PATH = relay_common.config_path_from_env()
FETCH_TIMEOUT = 15
MAX_QUERY_LEN = 200  # bc-search.py の clean_query と同じ上限
MAX_PAGE = 10
UA = "BitplaneRobotI/1.0 (+https://bitplane.info/player/)"
IMAGE_CACHE_DIR = os.environ.get("PLAYER_DISCOGS_CACHE_DIR", "/tmp/player-discogs-image-cache")
IMAGE_CACHE_TTL = 30 * 24 * 3600


def load_token():
    """config から Discogs トークンを読む。読めない・未設定なら ""。
    トークン値はログにも応答にも絶対に出さない。"""
    return relay_common.config_str(CONFIG_PATH, "discogs_token")


def clean_query(raw):
    """検索キーワードの検証・整形（bc-search.py と同じ規則）。"""
    return relay_common.clean_query(raw, MAX_QUERY_LEN)


def clean_artist_id(raw):
    """Discogs アーティスト ID は数字のみ。それ以外は "" を返す。"""
    s = str(raw or "").strip()
    return s if re.fullmatch(r"\d{1,12}", s) else ""


def clean_page(raw):
    """ページ番号は 1〜MAX_PAGE に丸める。不正値は 1。"""
    try:
        n = int(str(raw or "1"), 10)
    except Exception:
        return 1
    return max(1, min(MAX_PAGE, n))


def build_search_url(q):
    return ("https://api.discogs.com/database/search?q=" + urllib.parse.quote(q, safe="")
            + "&type=artist&per_page=10")


def clean_release_type(raw):
    """image op の対象種別は master / release のみ。それ以外は ""。"""
    s = str(raw or "").strip()
    return s if s in ("master", "release") else ""


def build_image_url(release_type, release_id):
    return ("https://api.discogs.com/"
            + ("masters" if release_type == "master" else "releases")
            + "/" + release_id)


def pick_primary_image(data):
    """Discogs release/master 応答から images[0]（1枚目＝primary＝ジャケ
    正面）の高解像度 uri を抜く。無ければ None。uri は i.discogs.com の
    https のみ通す（応答をそのまま img src に入れるため）。"""
    images = data.get("images") if isinstance(data, dict) else None
    if not isinstance(images, list) or not images:
        return None
    first = images[0] if isinstance(images[0], dict) else {}
    uri = str(first.get("uri") or "")
    if not re.fullmatch(r"https://i\.discogs\.com/[^\s\"']+", uri):
        return None
    uri150 = str(first.get("uri150") or "")
    if not re.fullmatch(r"https://i\.discogs\.com/[^\s\"']+", uri150):
        uri150 = ""
    def _int(v):
        try:
            return max(0, int(v))
        except Exception:
            return 0
    return {"uri": uri, "uri150": uri150,
            "width": _int(first.get("width")), "height": _int(first.get("height"))}


def image_cache_path(release_type, release_id):
    return os.path.join(IMAGE_CACHE_DIR, release_type + "-" + release_id + ".json")


def load_image_cache(release_type, release_id):
    """キャッシュが新しければ image（None 含む）を、無ければ False を返す。"""
    text = relay_common.read_fresh_text(
        image_cache_path(release_type, release_id), IMAGE_CACHE_TTL)
    if text is None:
        return False
    try:
        return json.loads(text).get("image")
    except Exception:
        return False


def save_image_cache(release_type, release_id, image):
    relay_common.write_text_atomic(
        IMAGE_CACHE_DIR, image_cache_path(release_type, release_id),
        json.dumps({"image": image}), ".tmp")


def build_releases_url(artist_id, page):
    return ("https://api.discogs.com/artists/" + artist_id
            + "/releases?sort=year&sort_order=desc&per_page=100&page=" + str(page))


def fetch_discogs(url, token):
    """(json_obj, None, None) か (None, reason, http_status) を返す。"""
    def reason_for(e):
        if e.code in (401, 403):
            return "auth"
        if e.code == 429:
            return "ratelimit"
        return "http"
    return relay_common.fetch_json(url, {
        "Authorization": "Discogs token=" + token,
        "Accept": "application/json",
        "User-Agent": UA,
    }, FETCH_TIMEOUT, reason_for)


respond = relay_common.respond


def main():
    if relay_common.reject_non_get():
        return
    qs = relay_common.query_params()
    op = relay_common.query_param(qs, "op")
    if op == "search":
        q = clean_query(relay_common.query_param(qs, "q"))
        if not q:
            relay_common.respond_error(400, "query")
            return
        url = build_search_url(q)
    elif op == "image":
        release_type = clean_release_type(relay_common.query_param(qs, "type"))
        release_id = clean_artist_id(relay_common.query_param(qs, "id"))
        if not release_type or not release_id:
            relay_common.respond_error(400, "id")
            return
        cached = load_image_cache(release_type, release_id)
        if cached is not False:
            respond(200, {"status": "ok", "json": {"image": cached}})
            return
        url = build_image_url(release_type, release_id)
    elif op == "releases":
        artist_id = clean_artist_id(relay_common.query_param(qs, "id"))
        if not artist_id:
            relay_common.respond_error(400, "id")
            return
        url = build_releases_url(
            artist_id, clean_page(relay_common.query_param(qs, "page", "1")))
    else:
        relay_common.respond_error(400, "op")
        return
    token = load_token()
    if not token:
        relay_common.respond_error(200, "token-not-configured")
        return
    data, reason, http_status = fetch_discogs(url, token)
    if data is None:
        relay_common.respond_error(200, reason or "fetch", http_status)
        return
    if op == "image":
        image = pick_primary_image(data)
        save_image_cache(release_type, release_id, image)
        respond(200, {"status": "ok", "json": {"image": image}})
        return
    respond(200, {"status": "ok", "json": data})


if __name__ == "__main__":
    relay_common.run_cgi("discogs", main)
