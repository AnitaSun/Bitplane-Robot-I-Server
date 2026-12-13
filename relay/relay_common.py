#!/usr/bin/env python3
# Bitplane Robot I — リレー CGI 共通処理
#
# relay/ の各 CGI（apple / bc-music / bc-search / discogs / youtube）が
# 共用する処理だけを集めたモジュール: JSON 応答、入力整形、config 読み、
# JSON API 取得、Bandcamp ページ取得（wget）とファイルキャッシュ。
# 取得先 URL の組み立てと検証規則は各 CGI 側に残す（任意 URL の取得には
# 構造的に使えない形を保つため、このモジュールは URL を受け取って
# 取得するだけの部品に留め、入力から URL を作る判断は持たない）。
#
# デプロイ注意: このファイルは CGI 本体ではないが、relay/ の .py は
# 全て 755 で両 docroot（/var/www/bitplane-info/player/relay と
# /var/www/html/player/relay）へ配置される運用のため、両方へ一緒に
# 置くこと。片方に無いと、その docroot のリレーが全て import 失敗で
# 落ちる。直接アクセスされた場合は下の __main__ が 404 JSON を返す
# （秘密情報はこのモジュールに含まれない。config の値は読むだけで、
# 応答・ログには出さない）。
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_CONFIG_PATH = "/home/ubuntu/player-relay-config.json"
MAX_QUERY_LEN = 200  # 各リレーのキーワード上限（殻の bandcamp:search と同じ）


def config_path_from_env():
    return os.environ.get("PLAYER_RELAY_CONFIG", DEFAULT_CONFIG_PATH)


# ---------- config ----------

def read_config(path):
    """config JSON を dict で返す。読めない・dict でない場合は None。
    値はログにも応答にも出さないこと（呼び出し側の責務）。"""
    try:
        with open(path, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        return None
    return cfg if isinstance(cfg, dict) else None


def config_str(path, key):
    """config の文字列値を trim して返す。未設定（無し・空）なら ""。"""
    cfg = read_config(path)
    value = cfg.get(key) if cfg else None
    return str(value).strip() if value else ""


# ---------- 入力整形 ----------

def clean_query(raw, max_len=MAX_QUERY_LEN):
    """キーワードを検証・整形する。制御文字は空白に落とし、空白を詰めて
    前後を trim する。空、または上限超えは "" を返す。"""
    if not raw:
        return ""
    q = re.sub(r"[\x00-\x1f\x7f]+", " ", str(raw))
    q = re.sub(r"\s+", " ", q).strip()
    if not q or len(q) > max_len:
        return ""
    return q


def query_params():
    return urllib.parse.parse_qs(os.environ.get("QUERY_STRING", ""))


def query_param(qs, name, default=""):
    return (qs.get(name) or [default])[0]


# ---------- 応答 ----------

def respond(code, obj):
    """JSON 応答を CGI 形式で書く（全リレー共通のヘッダ）。同 origin
    前提のため CORS ヘッダは付けない（従来どおり）。"""
    body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    out = sys.stdout.buffer
    if code != 200:
        out.write(("Status: %d\r\n" % code).encode("ascii"))
    out.write(b"Content-Type: application/json; charset=utf-8\r\n")
    out.write(b"Cache-Control: no-store\r\n")
    out.write(b"X-Content-Type-Options: nosniff\r\n")
    out.write(("Content-Length: %d\r\n" % len(body)).encode("ascii"))
    out.write(b"\r\n")
    out.write(body)
    out.flush()


def respond_error(code, reason, http_status=None):
    obj = {"status": "error", "reason": reason}
    if http_status:
        obj["httpStatus"] = http_status
    respond(code, obj)


def reject_non_get():
    """GET 以外なら 405 を応答して True を返す（呼び出し側は return する）。"""
    if os.environ.get("REQUEST_METHOD", "GET") != "GET":
        respond_error(405, "method")
        return True
    return False


def run_cgi(name, main_fn, log_type_only=False):
    """CGI 入口の共通ラッパー。トレースバックを応答に混ぜず、失敗は
    stderr（Apache のログ）へ出して reason="internal" を返す。
    log_type_only は例外文に鍵等が混ざり得るリレー（apple）用で、
    型名だけをログに出す。"""
    try:
        main_fn()
    except Exception as e:
        if log_type_only:
            print("%s relay error: %s" % (name, type(e).__name__), file=sys.stderr)
        else:
            print("%s relay error: %r" % (name, e), file=sys.stderr)
        try:
            respond_error(500, "internal")
        except Exception:
            pass


# ---------- ファイルキャッシュ ----------

def read_fresh_text(path, ttl):
    """mtime が ttl 秒以内のファイル内容を返す。古い・読めない場合は None。"""
    try:
        if time.time() - os.path.getmtime(path) > ttl:
            return None
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except Exception:
        return None


def write_text_atomic(cache_dir, path, text, tmp_suffix):
    """tmp ファイルへ書いて os.replace する。失敗しても黙る
    （キャッシュは最適化であり、応答を止めない）。"""
    try:
        os.makedirs(cache_dir, exist_ok=True)
        tmp = path + tmp_suffix
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    except Exception:
        pass


# ---------- JSON API 取得（discogs / youtube） ----------

def fetch_json(url, headers, timeout, http_error_reason):
    """(json_obj, None, None) か (None, reason, http_status) を返す。
    HTTP エラーの reason への写像は http_error_reason(HTTPError) が担う
    （サービスごとに quota / auth 等の区別が違うため）。"""
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            body = res.read()
    except urllib.error.HTTPError as e:
        return None, http_error_reason(e), e.code
    except Exception:
        return None, "fetch", None
    try:
        return json.loads(body.decode("utf-8", "replace")), None, None
    except Exception:
        return None, "fetch", None


# ---------- Bandcamp ページ取得（bc-music / bc-search） ----------

BANDCAMP_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
               "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
# 殻側のチャレンジ検出と同じマーカー（チャレンジページを本文とみなさない）
CHALLENGE_MARKERS = ("Client Challenge", "/_fs-ch-", "Enter the characters")


def is_challenge(html):
    return any(m in html for m in CHALLENGE_MARKERS)


def fetch_bandcamp_html(url, redirect_target_ok, max_bytes, timeout, max_redirects):
    """(html, None) か (None, reason) を返す。取得は wget 子プロセス
    （理由は bc-music.py 冒頭: TLS 指紋の関係で urllib では Fastly の
    チャレンジに阻まれる）。--server-response の stderr からステータスと
    Location チェーンを取り、リダイレクト先を全て redirect_target_ok で
    検証してから本文を採用する。URL の正当性は呼び出し側で検証済みの
    前提（この関数は任意 URL 取得の入口にはしない）。"""
    cmd = [
        "wget", "-O", "-", "--server-response",
        "--max-redirect=" + str(max_redirects),
        "--timeout=" + str(timeout), "--tries=1",
        "--header=User-Agent: " + BANDCAMP_UA,
        url,
    ]
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except Exception:
        return None, "fetch"
    err_chunks = []

    def drain_stderr():
        try:
            while True:
                b = proc.stderr.read(65536)
                if not b:
                    break
                err_chunks.append(b)
        except Exception:
            pass

    t = threading.Thread(target=drain_stderr, daemon=True)
    t.start()
    body = bytearray()
    oversize = False
    try:
        while True:
            chunk = proc.stdout.read(65536)
            if not chunk:
                break
            body.extend(chunk)
            if len(body) > max_bytes:
                oversize = True
                proc.kill()
                break
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        return None, "fetch"
    try:
        proc.wait(timeout=10)
    except Exception:
        proc.kill()
        return None, "fetch"
    t.join(timeout=5)
    if oversize:
        return None, "size"
    err_text = b"".join(err_chunks).decode("utf-8", "replace")
    # リダイレクトチェーンの検証（Location が1つでも規則外なら本文を採用しない）
    locations = re.findall(r"(?im)^\s*Location:\s*(\S+)", err_text)
    for i, loc in enumerate(locations, start=1):
        if not redirect_target_ok(loc, i):
            return None, "fetch"
    statuses = re.findall(r"HTTP/[\d.]+ (\d{3})", err_text)
    if not statuses or statuses[-1] != "200":
        return None, "fetch"
    html = bytes(body).decode("utf-8", "replace")
    if is_challenge(html):
        return None, "challenge"
    return html, None


def bandcamp_cache_path(cache_dir, url):
    return os.path.join(cache_dir, hashlib.sha256(url.encode("utf-8")).hexdigest() + ".html")


def bandcamp_cache_read(cache_dir, ttl, url):
    return read_fresh_text(bandcamp_cache_path(cache_dir, url), ttl)


def bandcamp_cache_write(cache_dir, url, html):
    write_text_atomic(cache_dir, bandcamp_cache_path(cache_dir, url), html,
                      ".tmp" + str(os.getpid()))


if __name__ == "__main__":
    # CGI 本体ではない。直接叩かれたら正直に 404 を返すだけ。
    respond_error(404, "not-found")
