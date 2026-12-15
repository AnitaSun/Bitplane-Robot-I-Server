#!/usr/bin/env python3
# Bitplane Robot I — 公式ストア探索リレー
#
# 作者情報 Links 最上段「本人の売り場 (store)」を積極的に探す。
# 例: https://store.thechemicalbrothers.com/ https://shop.bjork.com/
# 単純な推測リンクは出さず、候補をサーバー側で実際に叩いて検証する。
#
# 使い方（GET のみ）:
#   /player/relay/store.py?artist=<正式名>&web=<公式サイトURL(任意)>
#   → {"status":"ok","store":{"url":...,"via":...}|null,"checked":N}
#
# 候補生成（このパターン以外は叩かない＝任意URL取得に使えない）:
#   公式ホストの store./shop. サブドメイン、公式サイト /store /shop、
#   アーティスト名スラッグの store.<slug>.com / shop.<slug>.com
# 検証: 200 かつ本文に store/shop/merch 等の語とアーティスト名（または
# スラッグ）を含むものだけ採用。駐車ドメイン（for sale 等）は不採用。
# SSRF対策: http/https のみ、IPリテラル・localhost・プライベートIP
# （DNS解決結果）拒否、リダイレクト先も毎回同じ検証、候補数・
# タイムアウト・本文サイズに上限。
import base64
import html as html_mod
import ipaddress
import json
import os
import re
import socket
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import relay_common

MAX_CANDIDATES = 8
FETCH_TIMEOUT = 3.5
MAX_BYTES = 65536
MAX_REDIRECTS = 3
UA = "Mozilla/5.0 (compatible; BitplaneRobotI/1.0; +https://bitplane.info/player/)"
STORE_WORDS = ("store", "shop", "merch", "cart", "checkout", "add to cart", "products", "booth", "カート", "購入", "商品", "ショップ", "ストア")
PARKED_MARKERS = ("domain for sale", "buy this domain", "parked domain", "domain parking")


def slugify(name):
    """アーティスト名 → ドメイン用スラッグ（Björk→bjork, The Chemical Brothers→thechemicalbrothers）。"""
    s = unicodedata.normalize("NFKD", str(name or ""))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("&", "and")
    return re.sub(r"[^a-z0-9]", "", s)


def slug_variants(name):
    slug = slugify(name)
    out = []
    for cand in (slug, re.sub(r"^the", "", slug)):
        if len(cand) >= 3 and cand not in out:
            out.append(cand)
    return out


def official_host(web):
    """公式サイトURLからホストを取り出す。不正・IPリテラル・localhost は ""。"""
    try:
        u = urllib.parse.urlparse(str(web or "").strip())
    except Exception:
        return "", ""
    if u.scheme not in ("http", "https") or not u.hostname:
        return "", ""
    host = u.hostname.lower().rstrip(".")
    if host == "localhost" or host.endswith(".local") or "." not in host:
        return "", ""
    try:
        ipaddress.ip_address(host)
        return "", ""  # IPリテラルは受け付けない
    except ValueError:
        pass
    if not re.fullmatch(r"[a-z0-9.-]+", host):
        return "", ""
    base = host[4:] if host.startswith("www.") else host
    return host, base


def build_candidates(artist, web):
    """[(url, via)] を優先順に返す。via は採用理由の記録用。"""
    out = []
    seen = set()

    def push(url, via):
        if url not in seen and len(out) < MAX_CANDIDATES:
            seen.add(url)
            out.append((url, via))

    host, base = official_host(web)
    if base:
        push("https://store." + base + "/", "official-subdomain")
        push("https://shop." + base + "/", "official-subdomain")
    for slug in slug_variants(artist):
        push("https://store." + slug + ".com/", "slug-store")
        push("https://shop." + slug + ".com/", "slug-shop")
        push("https://" + slug + ".booth.pm/", "booth-guess")
    if host:
        push("https://" + host + "/store", "official-path")
        push("https://" + host + "/shop", "official-path")
    return out


def host_is_public(host):
    """DNS解決結果が全てグローバルIPなら True。解決不能・私設は False。"""
    if not host or host == "localhost":
        return False
    try:
        ipaddress.ip_address(host)
        return False  # IPリテラルは叩かない
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except Exception:
        return False
    if not infos:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except Exception:
            return False
        if not ip.is_global:
            return False
    return True


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def fetch_candidate(url):
    """(final_url, body_text) か (None, "")。リダイレクトは手動で追い、
    飛び先ホストも毎回公開IP検証する。"""
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        u = urllib.parse.urlparse(current)
        if u.scheme not in ("http", "https") or not host_is_public(u.hostname or ""):
            return None, ""
        req = urllib.request.Request(current, headers={"User-Agent": UA, "Accept": "text/html"})
        try:
            with _OPENER.open(req, timeout=FETCH_TIMEOUT) as res:
                if res.status != 200:
                    return None, ""
                body = res.read(MAX_BYTES)
                return current, body.decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                loc = e.headers.get("Location") if e.headers else None
                if not loc:
                    return None, ""
                current = urllib.parse.urljoin(current, loc)
                continue
            return None, ""
        except Exception:
            return None, ""
    return None, ""


def page_looks_like_store(body, artist):
    """本文判定: 駐車ドメインでなく、ストア語とアーティスト名/スラッグを含む。"""
    text = unicodedata.normalize("NFKD", re.sub(r"<[^>]+>", " ", body or "")).lower()
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"\s+", " ", text)
    if any(m in text for m in PARKED_MARKERS):
        return False
    if not any(w in text for w in STORE_WORDS):
        return False
    name = unicodedata.normalize("NFKD", str(artist or "")).lower()
    name = "".join(c for c in name if not unicodedata.combining(c))
    tokens = [t for t in re.split(r"[^a-z0-9]+", name) if len(t) >= 3 and t != "the"]
    compact = re.sub(r"[^a-z0-9]", "", text)
    if slugify(artist) and slugify(artist) in compact:
        return True
    return bool(tokens) and all(t in text for t in tokens)


def probe(candidate, artist):
    url, via = candidate
    final, body = fetch_candidate(url)
    if final and page_looks_like_store(body, artist):
        return {"url": final, "via": via}
    return None


# ---------- 検索経路 ----------
SEARCH_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
SEARCH_TIMEOUT = 6
EXCLUDED_HOSTS = ("wikipedia.org","youtube.com","youtu.be","spotify.com","apple.com","amazon.","discogs.com","musicbrainz.org","bandcamp.com","twitter.com","x.com","instagram.com","facebook.com","tiktok.com","duckduckgo.com","bing.com","google.","ebay.","etsy.com","pinterest.","reddit.com","genius.com","allmusic.com","last.fm","soundcloud.com","tidal.com","deezer.com","qobuz.com","hdtracks.com","beatport.com","juno.co.uk","bleep.com")

def search_queries(artist):
    return [f'"{artist}" official store merch', f'"{artist}" 公式 ストア',
            f'"{artist}" merch shop official', f'"{artist}" BOOTH 公式',
            f'site:booth.pm "{artist}"']

def _clean_text(t):
    return re.sub(r"\s+", " ", html_mod.unescape(re.sub(r"<[^>]+>", " ", t or ""))).strip()

def parse_ddg_html(body):
    out=[]
    for m in re.finditer(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', body or "", re.S):
        url=html_mod.unescape(m.group(1))
        q=urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        if q.get("uddg"): url=q["uddg"][0]
        out.append({"url":url,"title":_clean_text(m.group(2)),"snippet":""})
    snips=[_clean_text(m.group(1)) for m in re.finditer(r'class="result__snippet"[^>]*>(.*?)</a>', body or "", re.S)]
    for i,sn in enumerate(snips[:len(out)]): out[i]["snippet"]=sn
    return out

def parse_bing_html(body):
    out=[]
    for m in re.finditer(r'<h2[^>]*><a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', body or "", re.S):
        url=html_mod.unescape(m.group(1))
        q=urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        u=(q.get("u") or [""])[0]
        if u.startswith("a1"):
            try: url=base64.urlsafe_b64decode(u[2:]+"="*(-len(u[2:])%4)).decode()
            except Exception: continue
        out.append({"url":url,"title":_clean_text(m.group(2)),"snippet":""})
    return out

def parse_bing_rss(body):
    out=[]
    for m in re.finditer(r"<item><title>(.*?)</title><link>(.*?)</link>(?:<description>(.*?)</description>)?", body or "", re.S):
        out.append({"url":html_mod.unescape(m.group(2)),"title":_clean_text(m.group(1)),"snippet":_clean_text(m.group(3) or "")})
    return out

def is_excluded(url):
    try: host=(urllib.parse.urlparse(url).hostname or "").lower()
    except Exception: return True
    if not host or "." not in host: return True
    return any(host==e or host.endswith("."+e) or e in host for e in EXCLUDED_HOSTS)

def score_candidate(cand, artist, web):
    url=cand.get("url",""); title=(cand.get("title","")+" "+cand.get("snippet","")).lower()
    u=urllib.parse.urlparse(url); host=(u.hostname or "").lower(); path=u.path.lower()
    slug=slugify(artist); compact_host=re.sub(r"[^a-z0-9]","",host)
    score=0
    if slug and slug in compact_host: score+=40
    elif slug and slug in re.sub(r"[^a-z0-9]","",path): score+=15
    if any(w in host for w in ("store","shop","merch")): score+=25
    if any(w in path for w in ("store","shop","merch")): score+=15
    if "official" in title or "公式" in title: score+=15
    if host=="booth.pm" or host.endswith(".booth.pm"): score+=35  # BOOTH公式ショップ（同人・グッズ売り場）
    if "booth" in title: score+=10
    if any(w in title for w in ("store","shop","merch")): score+=10
    _,base=official_host(web)
    if base and (host==base or host.endswith("."+base)): score+=30
    if base and host in (base, "www."+base) and path in ("", "/"): score-=60  # 公式トップ自体はストアではない
    return score

def fetch_search(url):
    req=urllib.request.Request(url, headers={"User-Agent":SEARCH_UA,"Accept-Language":"en,ja"})
    try:
        with urllib.request.urlopen(req, timeout=SEARCH_TIMEOUT) as r:
            if r.status!=200: return ""
            return r.read(512*1024).decode("utf-8","replace")
    except Exception:
        return ""

def search_candidates(artist, web):
    found={}; engines=[]
    for q in search_queries(artist):
        enc=urllib.parse.quote_plus(q)
        body=fetch_search("https://html.duckduckgo.com/html/?q="+enc)
        res=parse_ddg_html(body)
        if res: engines.append("ddg")
        if not res:
            body=fetch_search("https://www.bing.com/search?q="+enc)
            res=parse_bing_html(body)
            if res: engines.append("bing")
        if not res:
            body=fetch_search("https://www.bing.com/search?format=rss&q="+enc)
            res=parse_bing_rss(body)
            if res: engines.append("bing-rss")
        for rank,c in enumerate(res[:10]):
            if is_excluded(c["url"]): continue
            key=c["url"].split("#")[0]
            if key not in found:
                c=dict(c); c["score"]=score_candidate(c,artist,web)-rank; found[key]=c
    return sorted(found.values(), key=lambda c:-c["score"])[:8], engines


# ---------- 分身桜子への判定キュー ----------
# relay はヒューリスティック暫定判定で即答しつつ、検索候補をキューに積む。
# 桜子側が定期巡回で判定し store-results.json に書き戻すと、次回以降
# relay はその結果を最優先で返す。公開領域外（config と同じ場所）。
QUEUE_PATH = os.environ.get("PLAYER_STORE_QUEUE", "/home/ubuntu/player-store-queue.jsonl")
RESULTS_PATH = os.environ.get("PLAYER_STORE_RESULTS", "/home/ubuntu/player-store-results.json")

def read_store_results():
    try:
        with open(RESULTS_PATH, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}

def enqueue_judgement(artist, web, candidates):
    """未判定の同一artistが既にあれば積まない。積んだら True。"""
    try:
        existing = set()
        try:
            with open(QUEUE_PATH, encoding="utf-8") as f:
                for line in f:
                    try: existing.add(json.loads(line).get("artist"))
                    except Exception: pass
        except FileNotFoundError:
            pass
        if artist in existing:
            return False
        import time
        entry = {"artist": artist, "web": web, "at": int(time.time()),
                 "candidates": [{"url": c["url"], "title": c.get("title",""), "snippet": c.get("snippet","")[:200], "score": c.get("score",0)} for c in candidates]}
        with open(QUEUE_PATH, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        return True
    except Exception:
        return False


def find_store(artist, web):
    guessed = [(u, v, 50 - i * 2) for i, (u, v) in enumerate(build_candidates(artist, web))]
    searched, engines = search_candidates(artist, web)
    judge = "heuristic"
    judged = read_store_results().get(artist)
    if isinstance(judged, dict) and judged.get("url"):
        # 桜子判定済みは信頼してそのまま返す（BOOTH等はbot判定で403になり
        # 実地検証を通らないため、検証で落とすと判定が無効化されてしまう）
        u = urllib.parse.urlparse(str(judged["url"]))
        if u.scheme in ("http", "https") and u.hostname and "." in u.hostname:
            return {"url": str(judged["url"]), "via": "sakurako-judged"}, 1, "sakurako", [], False
    if isinstance(judged, dict) and judged.get("url") is None and judged.get("none"):
        return None, 0, "sakurako", [], False
    pool = list(guessed)
    seen = {u for u, _, _ in pool}
    for c in searched:
        if c["url"] not in seen:
            seen.add(c["url"]); pool.append((c["url"], "search", c["score"]))
    queued = enqueue_judgement(artist, web, searched) if searched else False
    if not pool:
        return None, 0, judge, engines, queued
    pool.sort(key=lambda x: -x[2])
    pool = pool[:10]
    with ThreadPoolExecutor(max_workers=4) as ex:
        results = list(ex.map(lambda c: probe((c[0], c[1]), artist), pool))
    for (u, v, sc), r in zip(pool, results):
        if r:
            r["score"] = sc
            return r, len(pool), judge, engines, queued
    return None, len(pool), judge, engines, queued


def main():
    if relay_common.reject_non_get():
        return
    qs = relay_common.query_params()
    artist = relay_common.clean_query(relay_common.query_param(qs, "artist"))
    web = relay_common.query_param(qs, "web")[:500]
    if not artist:
        relay_common.respond_error(400, "artist")
        return
    store, checked, judge, engines, queued = find_store(artist, web)
    relay_common.respond(200, {"status": "ok", "store": store, "checked": checked, "judge": judge, "engines": engines, "queued": queued})


if __name__ == "__main__":
    relay_common.run_cgi("store", main)
