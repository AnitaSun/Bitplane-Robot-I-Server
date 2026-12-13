#!/usr/bin/env python3
# Bitplane Robot I — Bandcamp キーワード検索 中継（PWA 用リレー）
#
# bandcamp.com/search は CORS ヘッダが無いためブラウザ（PWA）からは直接
# 読めない。そのため PWA の配信元と同 origin のこの CGI が、キーワードを
# 受け取って検索結果ページの HTML を代わりに取得して返す。PWA 側は
# js/models/bandcamp.js の parseBandcampSearchResults で候補に変換する。
#
# 使い方: GET /player/relay/bc-search.py?q=<キーワード>
# 応答: JSON {"status":"ok","html":"..."} または
#       {"status":"error","reason":"query"|"fetch"|"challenge"|"size"|"method"|"internal"}
#       （形式は bc-music.py と揃えてある）
#
# bc-music.py と別 CGI にした理由: あちらは「アーティスト URL を受け取り
# /music に正規化する」専用で検証規則もキャッシュキーも URL 前提。検索は
# 「キーワードを受け取り固定の検索 URL を組み立てる」もので入力モデルが
# 根本的に違う。入力が URL ではないため、任意 URL の取得（オープン proxy）
# には構造的に使えない。取得・チャレンジ検出・キャッシュ・応答の共通処理は
# relay_common.py に集約してある（デプロイ時は両 docroot へ一緒に置く）。
#
# 取得に wget を使う理由と Fastly チャレンジの注意は bc-music.py の冒頭
# コメントと同じ。特に /search は殻側の実測でもチャレンジ対象ページで
# あるため、チャレンジページが返った場合は本文のふりをせず
# reason="challenge" を正直に返す（PWA 側はリゾルバ経路へのフォール
# バックとトースト表示でその旨を伝える）。
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common
from urllib.parse import quote_plus, urlparse

MAX_BYTES = 2 * 1024 * 1024
CACHE_TTL = 300  # 秒
CACHE_DIR = "/var/tmp/player-relay-cache"
FETCH_TIMEOUT = 15
MAX_REDIRECTS = 3
MAX_QUERY_LEN = 200  # 殻の bandcamp:search と同じ上限
UA = relay_common.BANDCAMP_UA
CHALLENGE_MARKERS = relay_common.CHALLENGE_MARKERS


def clean_query(raw):
    return relay_common.clean_query(raw, MAX_QUERY_LEN)


def build_search_url(q):
    """検索 URL はこの形に固定で組み立てる（入力から URL を受け取らない）。"""
    return "https://bandcamp.com/search?q=" + quote_plus(q)


is_challenge = relay_common.is_challenge


def redirect_target_ok(newurl, hops):
    """リダイレクト先の検証: 回数上限内、https、bandcamp.com 配下のみ。
    検索エンドポイントからの遷移先パスは固定できない（クエリ付き等）ため、
    bc-music.py と違いパスは問わないが、ホストは配下に限定する。"""
    if hops > MAX_REDIRECTS:
        return False
    try:
        u = urlparse(newurl)
    except Exception:
        return False
    host = (u.hostname or "").lower()
    return u.scheme == "https" and (host == "bandcamp.com" or host.endswith(".bandcamp.com"))


def fetch_html(url):
    """(html, None) か (None, reason) を返す。実処理は relay_common
    （wget 取得＋リダイレクト全検証＋チャレンジ検出）。"""
    return relay_common.fetch_bandcamp_html(
        url, redirect_target_ok, MAX_BYTES, FETCH_TIMEOUT, MAX_REDIRECTS)


def cache_path(url):
    return relay_common.bandcamp_cache_path(CACHE_DIR, url)


def cache_read(url):
    return relay_common.bandcamp_cache_read(CACHE_DIR, CACHE_TTL, url)


def cache_write(url, html):
    relay_common.bandcamp_cache_write(CACHE_DIR, url, html)


respond = relay_common.respond


def main():
    if relay_common.reject_non_get():
        return
    qs = relay_common.query_params()
    q = clean_query(relay_common.query_param(qs, "q"))
    if not q:
        relay_common.respond_error(400, "query")
        return
    url = build_search_url(q)
    html = cache_read(url)
    cached = html is not None
    if html is None:
        html, err = fetch_html(url)
        if html is None:
            relay_common.respond_error(200, err or "fetch")
            return
        cache_write(url, html)
    respond(200, {"status": "ok", "html": html, "cached": cached})


if __name__ == "__main__":
    relay_common.run_cgi("bc-search", main)
