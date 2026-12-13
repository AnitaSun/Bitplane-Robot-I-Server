#!/usr/bin/env python3
# Bitplane Robot I — YouTube Data API v3 中継（リレー）
#
# YouTube のキーワード検索は Data API v3 の API キーが要る。キーを
# クライアント（公開されるプレイヤー）に埋め込む設計は成り立たないため、
# Discogs リレーと同じくキーをサーバ側 config に寄せ、この CGI が代理で
# 検索する。クライアントは googleapis.com を直接叩かない。
#
# 使い方（GET のみ）:
#   /player/relay/youtube.py?op=search&q=<キーワード>
#       → https://www.googleapis.com/youtube/v3/search?part=snippet
#           &type=video&videoEmbeddable=true&maxResults=15&q=...&key=...
#   /player/relay/youtube.py?op=ytmsearch&q=<アーティスト+曲名>
#       → YouTube Music の songs 検索（非公式ライブラリ ytmusicapi 経由）。
#           ジャケ取得の第1段: YTM は通常の YouTube が持っていない公式
#           アートワークを持っているケースがあるため。応答は整形済みの
#           候補配列 {"status":"ok","json":[{title, artists, album,
#           albumId, thumb}, ...]}。採用可否（曲・アーティストの厳密照合、
#           カラオケ等の除外）はクライアント側の純粋関数が判定する。
#           ytmusicapi がサーバに導入されていない場合は Google を叩かず
#           reason="ytmusic-unavailable" を正直に返し、クライアントは
#           動画サムネイルへフォールバックする。
#           ※ VPS 側の前提: python3 -m pip install ytmusicapi
# 応答: JSON {"status":"ok","json":<Data API の応答そのもの>} または
#       {"status":"error","reason":"key-not-configured"|"op"|"query"|
#        "quota"|"http"|"fetch"|"method"|"internal"|
#        "ytmusic-unavailable", "httpStatus":<任意>}
#       （形式は discogs.py / bc-search.py と揃えてある）
#
# キーの置き場所: サーバ上の config ファイル（Discogs トークンと共用）
#   /home/ubuntu/player-relay-config.json（権限 600、web 公開領域の外）
#   形式: {"discogs_token": "...", "youtube_api_key": ""}
# 値は本人がサーバ上で直接入力する。この CGI は読むだけ。未設定
# （空文字・ファイル無し・キー無し）の場合は Google を叩かず
# reason="key-not-configured" を正直に返し、クライアントはその旨を
# 表示する（無言で失敗しない）。
#
# 入力検証: op は search のみ、q は整形＋上限あり。取得先 URL は固定形で
# 組み立てるため、任意 URL の取得には構造的に使えない（オープン
# proxy 化しない。discogs.py と同じ方針）。API キーは応答・ログに
# 絶対に出さない（URL に含むのは Google へのリクエストだけ）。
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common
import json
import urllib.parse

CONFIG_PATH = relay_common.config_path_from_env()
FETCH_TIMEOUT = 15
MAX_QUERY_LEN = 200  # discogs.py の clean_query と同じ上限
MAX_RESULTS = 15
UA = "BitplaneRobotI/1.0 (+https://bitplane.info/player/)"


def load_api_key():
    """config から YouTube API キーを読む。読めない・未設定なら ""。
    キーの値はログにも応答にも絶対に出さない。"""
    return relay_common.config_str(CONFIG_PATH, "youtube_api_key")


def clean_query(raw):
    """検索キーワードの検証・整形（discogs.py と同じ規則）。"""
    return relay_common.clean_query(raw, MAX_QUERY_LEN)


def build_search_url(q, api_key):
    return ("https://www.googleapis.com/youtube/v3/search?part=snippet"
            "&type=video&videoEmbeddable=true&maxResults=" + str(MAX_RESULTS)
            + "&q=" + urllib.parse.quote(q, safe="")
            + "&key=" + urllib.parse.quote(api_key, safe=""))


def fetch_youtube(url):
    """(json_obj, None, None) か (None, reason, http_status) を返す。
    クォータ超過（403 + quotaExceeded）は reason="quota" として区別する。"""
    def reason_for(e):
        try:
            err = json.loads(e.read().decode("utf-8", "replace"))
            reasons = [x.get("reason", "") for x in err.get("error", {}).get("errors", [])]
            if any("quota" in r or "LimitExceeded" in r for r in reasons):
                return "quota"
        except Exception:
            pass
        return "http"
    return relay_common.fetch_json(url, {
        "Accept": "application/json",
        "User-Agent": UA,
    }, FETCH_TIMEOUT, reason_for)


def shape_song_results(raw_items):
    """ytmusicapi の songs 検索結果を、クライアントが照合しやすい形に
    整形する純粋関数。欠けたフィールドは空文字・空配列・None で埋め、
    サムネイルは複数サイズのうち最大のもの（width×height 最大）を採る。"""
    out = []
    for it in raw_items or []:
        if not isinstance(it, dict):
            continue
        album = it.get("album") if isinstance(it.get("album"), dict) else {}
        names = []
        for a in it.get("artists") or []:
            if isinstance(a, dict) and a.get("name"):
                names.append(str(a["name"]))
        thumb = ""
        thumbs = [t for t in (it.get("thumbnails") or []) if isinstance(t, dict) and t.get("url")]
        if thumbs:
            # 複数サイズのうち最大のものを採る（並び順は保証されないため
            # width×height で選ぶ。寸法が無いものは末尾優先の従来挙動）
            best = max(enumerate(thumbs),
                       key=lambda p: ((p[1].get("width") or 0) * (p[1].get("height") or 0), p[0]))[1]
            thumb = str(best.get("url") or "")
        out.append({
            "title": str(it.get("title") or ""),
            "artists": names,
            "album": str(album.get("name") or ""),
            "albumId": album.get("id"),
            "thumb": thumb,
        })
    return out


def fetch_ytm_songs(q):
    """(整形済み候補配列, None) か (None, reason) を返す。
    ytmusicapi が導入されていなければ reason="ytmusic-unavailable"、
    通信・検索の失敗は reason="fetch"（握り潰さず理由を返す）。"""
    try:
        from ytmusicapi import YTMusic
    except Exception:
        return None, "ytmusic-unavailable"
    try:
        yt = YTMusic()
        raw = yt.search(q, filter="songs", limit=8)
    except Exception:
        return None, "fetch"
    return shape_song_results(raw), None


respond = relay_common.respond


def main():
    if relay_common.reject_non_get():
        return
    qs = relay_common.query_params()
    op = relay_common.query_param(qs, "op")
    if op not in ("search", "ytmsearch"):
        relay_common.respond_error(400, "op")
        return
    q = clean_query(relay_common.query_param(qs, "q"))
    if not q:
        relay_common.respond_error(400, "query")
        return
    if op == "ytmsearch":
        results, reason = fetch_ytm_songs(q)
        if results is None:
            relay_common.respond_error(200, reason or "fetch")
            return
        respond(200, {"status": "ok", "json": results})
        return
    api_key = load_api_key()
    if not api_key:
        relay_common.respond_error(200, "key-not-configured")
        return
    data, reason, http_status = fetch_youtube(build_search_url(q, api_key))
    if data is None:
        relay_common.respond_error(200, reason or "fetch", http_status)
        return
    respond(200, {"status": "ok", "json": data})


if __name__ == "__main__":
    relay_common.run_cgi("youtube", main)
