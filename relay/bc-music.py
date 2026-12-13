#!/usr/bin/env python3
# Bitplane Robot I — Bandcamp /music 中継（PWA 用リレー）
#
# Bandcamp のアーティストページ（/music）は CORS ヘッダが無いためブラウザ
# （PWA）からは直接読めない。そのため PWA の配信元と同 origin のこの CGI が
# 代わりに取得して返す。
#
# 使い方: GET /player/relay/bc-music.py?url=<Bandcamp アーティスト URL>
# 応答: JSON {"status":"ok","html":"..."} または
#       {"status":"error","reason":"url"|"fetch"|"challenge"|"size"|"method"|"internal"}
#
# オープン proxy 化を防ぐため、受け付ける URL は Electron 殻 IPC の
# bcMusicPageUrl と同じ規則で検証・正規化する（https かつ bandcamp.com
# 配下、パスはアーティストルートか /music のみ → origin + "/music" に固定）。
# リダイレクトも https かつパスが / か /music のものだけを最大3回まで許可し、
# チェーン中の Location を全て検証する。応答サイズ上限 2MB、成功応答は
# 5分だけファイルキャッシュする。
#
# 取得に wget を使う理由（2026-12-05 実測）: このサーバー（さくら VPS の
# IP）から bandcamp.com へは、curl / Python urllib（どちらも OpenSSL）の
# TLS 指紋だと Fastly の bot チャレンジ（Client Challenge、3,038 bytes）が
# 全ページに返り、通常の取得ができない。一方 GnuTLS を使う wget は同じ IP
# からでも実ページ（約160KB）を取得できた。Fastly 側の方針が変われば
# wget でも止まる可能性があるため、チャレンジ検出は残し、その場合は
# reason="challenge" を正直に返す。
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common
from urllib.parse import urlparse

MAX_BYTES = 2 * 1024 * 1024
CACHE_TTL = 300  # 秒
CACHE_DIR = "/var/tmp/player-relay-cache"
FETCH_TIMEOUT = 15
MAX_REDIRECTS = 3
UA = relay_common.BANDCAMP_UA
CHALLENGE_MARKERS = relay_common.CHALLENGE_MARKERS


def normalize_music_url(raw):
    """https かつ bandcamp.com 配下、パスは / か /music のみ受け付け、
    origin + "/music" に正規化する。正規化できなければ "" を返す。"""
    if not raw:
        return ""
    try:
        u = urlparse(raw)
    except Exception:
        return ""
    if u.scheme != "https":
        return ""
    host = (u.hostname or "").lower()
    if host != "bandcamp.com" and not host.endswith(".bandcamp.com"):
        return ""
    if u.path not in ("", "/", "/music", "/music/"):
        return ""
    return "https://" + host + "/music"


def redirect_target_ok(newurl, hops):
    """リダイレクト先の検証: 回数上限内、https、パスは / か /music のみ。
    Bandcamp のアーティストページがカスタムドメインへ転送するケースを
    許しつつ、任意 URL への到達には使わせない。"""
    if hops > MAX_REDIRECTS:
        return False
    try:
        u = urlparse(newurl)
    except Exception:
        return False
    return u.scheme == "https" and u.path in ("", "/", "/music", "/music/")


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
    raw = relay_common.query_param(qs, "url")
    url = normalize_music_url(raw)
    if not url:
        relay_common.respond_error(400, "url")
        return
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
    relay_common.run_cgi("bc-music", main)
