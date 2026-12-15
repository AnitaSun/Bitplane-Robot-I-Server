// Bitplane Robot I リゾルバ層（PANEL_REQUIREMENTS §13）
// MusicBrainz を ID／リンクのハブとして、再生中アーティストの Discogs
// アーティスト ID と Bandcamp アーティスト URL を解決し、両ソースの
// ディスコグラフィをマージして返す。キャッシュは「解決済みリンク」だけの
// 薄いもの（IndexedDB kv: resolver:<正規化名>、30日）。大きな DB は作らない。
//
// Discogs API は全エンドポイントで認証必須（無認証は 401 を実測済み）。
// トークンはサーバ側に寄せてある（2026-12-10 本人決定）: クライアントは
// api.discogs.com を直接叩かず、同 origin リレー（/player/relay/discogs.py）
// がサーバ側 config のトークンで代理する。利用者にトークンを用意させる
// 設計は公開時に成り立たないため（設定画面の入力欄も廃止）。
import { kvGet, kvSet } from "./db.js";
import { KV_KEY_PREFIX } from "./state.js";
import { logError, sleepMs, MB_REQUEST_INTERVAL_MS, escMbQuery } from "./util.js";
import { bcArtworkUrl, parseBandcampSearchResults } from "./bandcamp-parse.js";
import { t } from "./i18n.js";

// __RESOLVER_BEGIN__
// リゾルバの純粋関数群（ネットワーク・DOM に触れない。テストが切り出して使う）
// エンティティ復号は common/bandcamp-parse.js の bcDecodeEntities とは規則が
// 違う（&amp; を先に復号し &nbsp; も空白化する）。混ぜるな: こちらは
// リゾルバの表示テキスト（Discogs / YouTube 応答・/music 列挙）用。
function rsDecodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ");
}
function rsStripTags(s) {
  return rsDecodeEntities(String(s || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}
// アーティスト名の照合用正規化。artist.js の normArtistName とは規則が違う:
// こちらは feat. 以降を落とし、英数字以外をすべて空白化する強い正規化
// （Discogs / YTM の完全一致照合とキャッシュキー用）。あちらは大文字小文字と
// 空白の揺れだけを吸収する弱い正規化（Wikipedia 同定で記号差を残すため）。
// 統一すると同定結果が変わるので、混ぜずに両方残す。
function rsNormName(s) {
  return String(s || "").normalize("NFKC").toLowerCase()
    .replace(/\s*(feat\.?|ft\.?|featuring)\s+.*$/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
// MusicBrainz アーティスト検索結果から同定する（完全一致優先、無ければ score 90 以上）
function pickResolverArtist(results, query) {
  if (!Array.isArray(results) || !results.length) return null;
  const q = rsNormName(query);
  const exact = results.find((a) => rsNormName(a && a.name) === q
    || (Array.isArray(a && a.aliases) && a.aliases.some((al) => rsNormName(al && al.name) === q)));
  if (exact) return exact;
  const top = results[0];
  return top && (top.score | 0) >= 90 ? top : null;
}
// MusicBrainz artist の URL relations から Discogs ID / Bandcamp URL / Apple Music URL を抜く
function parseResolverRelations(relations) {
  const out = { discogsId: null, bandcampUrl: null, appleMusicUrl: null };
  if (!Array.isArray(relations)) return out;
  for (const r of relations) {
    const u = r && r.url && r.url.resource;
    if (!u) continue;
    if (r.type === "discogs" && !out.discogsId) {
      const m = String(u).match(/discogs\.com\/artist\/(\d+)/);
      if (m) out.discogsId = m[1];
    } else if (r.type === "bandcamp" && !out.bandcampUrl) {
      out.bandcampUrl = String(u).replace(/\/+$/, "");
    } else if ((r.type === "free streaming" || r.type === "streaming") && !out.appleMusicUrl
      && /music\.apple\.com\//.test(u)) {
      out.appleMusicUrl = String(u);
    }
  }
  return out;
}
// Bandcamp アーティストページ（/music）の HTML からアルバム／曲を列挙する。
// music-grid の <li data-item-id="album-123"> が主経路（ID がそのまま埋め込みに
// 使えるので各アルバムページを解決し直す必要がない）。グリッドが無い形の
// ページ向けにリンク走査のフォールバックも持つ。
function parseBandcampMusicPage(html, baseUrl) {
  const text = String(html || "");
  const items = [];
  const seen = new Set();
  const push = (kind, albumId, title, artId, href) => {
    if (!kind || !albumId || seen.has(kind + ":" + albumId)) return;
    let pageUrl = "";
    try { pageUrl = href ? new URL(href, baseUrl || "https://bandcamp.com/").href : ""; } catch (e) { pageUrl = ""; }
    seen.add(kind + ":" + albumId);
    items.push({
      kind, albumId: String(albumId),
      title: title || "",
      artworkUrl: artId ? bcArtworkUrl(artId) : "",
      pageUrl,
    });
  };
  const liRe = /<li[^>]*data-item-id="(album|track)-(\d+)"[^>]*>([\s\S]*?)<\/li>/g;
  let lm;
  while ((lm = liRe.exec(text))) {
    const block = lm[3];
    const a = block.match(/<a[^>]+href="([^"]+)"/);
    const img = block.match(/<img[^>]+src="([^"]+)"/);
    const t = block.match(/<p[^>]*class="title"[^>]*>([\s\S]*?)<\/p>/);
    const art = img && img[1].match(/\/a(\d+)_\d+\.jpg/);
    push(lm[1], lm[2], t ? rsStripTags(t[1]) : "", art ? art[1] : "", a ? rsDecodeEntities(a[1]) : "");
  }
  if (!items.length) {
    // フォールバック: /album/ /track/ リンクを走査し、近くの画像からアートを拾う
    const linkRe = /<a[^>]+href="((?:https?:\/\/[^"]*?)?\/(?:album|track)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    let am;
    while ((am = linkRe.exec(text))) {
      const inner = am[2];
      const img = inner.match(/<img[^>]+src="([^"]+)"/);
      const art = img && img[1].match(/\/a(\d+)_\d+\.jpg/);
      const t = inner.match(/<p[^>]*class="title"[^>]*>([\s\S]*?)<\/p>/);
      // ID はリンク先からは分からない（フォールバックではページ URL のみ保持し、
      // albumId は空にする。マウント時は URL 解決に回す）
      const title = t ? rsStripTags(t[1]) : "";
      if (!title) continue;
      const pageUrl = (() => { try { return new URL(rsDecodeEntities(am[1]), baseUrl || "https://bandcamp.com/").href; } catch (e) { return ""; } })();
      if (!pageUrl || items.some((x) => x.pageUrl === pageUrl)) continue;
      items.push({ kind: pageUrl.includes("/track/") ? "track" : "album", albumId: "", title, artworkUrl: art ? bcArtworkUrl(art[1]) : "", pageUrl });
    }
  }
  return items;
}
// Discogs /artists/:id/releases の応答（公式ドキュメントの形）から一覧を抜く。
// role が Main（または無し）のものだけを本人のディスコグラフィとみなす。
// 同名・同年に master と release が両方あれば master を優先する。
function parseDiscogsReleases(json) {
  const rels = json && Array.isArray(json.releases) ? json.releases : [];
  const out = [];
  for (const r of rels) {
    if (!r || !r.id || !r.title) continue;
    if (r.role && r.role !== "Main") continue;
    const type = r.type === "master" ? "master" : "release";
    out.push({
      discogsId: String(r.id), discogsType: type,
      title: rsDecodeEntities(String(r.title)).trim(),
      year: r.year > 0 ? r.year : 0,
      thumb: r.cover_image || r.thumb || "", // 複数サイズがあれば最大（cover_image）を採る
      url: "https://www.discogs.com/" + type + "/" + r.id,
    });
  }
  const masterKeys = new Set(out.filter((x) => x.discogsType === "master").map((x) => normAlbumTitle(x.title) + "|" + x.year));
  return out.filter((x) => x.discogsType === "master" || !masterKeys.has(normAlbumTitle(x.title) + "|" + x.year));
}
// アルバム名の照合用正規化: 括弧書き（サントラ表記等）を落として比べる
function normAlbumTitle(s) {
  return String(s || "").normalize("NFKC").toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, " ").replace(/[［\[][^\］\]]*[\］\]]/g, " ")
    // 末尾の形態注記（- Single / - EP / - Deluxe Edition / - Remastered 等）は落とす
    .replace(/\s*[-–—]\s*(single|ep|album|deluxe( edition)?|remaster(ed)?( \d{4})?|expanded( edition)?|anniversary( edition)?)\s*$/i, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim()
    // 括弧なしの末尾注記（"Album Deluxe Edition" 等）も落とす
    .replace(/\s+(deluxe edition|expanded edition|anniversary edition|remastered|remaster)$/, "");
}
// Bandcamp 列挙と Discogs 一覧をタイトル照合でマージする。
// 返り値: [{ title, year, artworkUrl, bandcamp|null, discogs|null, sources[] }]
// 年のあるものを新しい順に、年の無いものは後ろにタイトル順で並べる。
function mergeDiscography(bcItems, dgItems) {
  const out = [];
  const byKey = new Map();
  for (const b of bcItems || []) {
    const item = {
      title: b.title || "", year: 0,
      artworkUrl: b.artworkUrl || "",
      bandcamp: { kind: b.kind, albumId: b.albumId, pageUrl: b.pageUrl || "" },
      discogs: null, sources: ["bandcamp"],
    };
    out.push(item);
    const key = normAlbumTitle(b.title);
    if (key && !byKey.has(key)) byKey.set(key, item);
  }
  for (const d of dgItems || []) {
    const key = normAlbumTitle(d.title);
    const hit = key ? byKey.get(key) : null;
    const dg = { id: d.discogsId, type: d.discogsType, url: d.url };
    if (hit) {
      if (!hit.discogs) { hit.discogs = dg; hit.sources.push("discogs"); }
      if (!hit.year && d.year) hit.year = d.year;
      if (!hit.artworkUrl && d.thumb) hit.artworkUrl = d.thumb;
    } else {
      const item = {
        title: d.title || "", year: d.year || 0,
        artworkUrl: d.thumb || "",
        bandcamp: null, discogs: dg, sources: ["discogs"],
      };
      out.push(item);
      if (key && !byKey.has(key)) byKey.set(key, item);
    }
  }
  out.sort((a, b) => {
    if (!!a.year !== !!b.year) return a.year ? -1 : 1;
    if (a.year !== b.year) return b.year - a.year;
    return String(a.title).localeCompare(String(b.title));
  });
  return out;
}
// リレー配置の基準 URL（/player/ ルート）。アプリのドキュメントは
// /player/（ルートページ）と /player/vXX/（版フォルダ直接）の両方にあり、
// リレーはどちらから見ても /player/relay/ に共有で置かれる。版フォルダの
// セグメントがあれば取り除き、無ければドキュメントのフォルダ自体が
// ルート。リレーは配信元サーバーにだけ存在するので、http(s) 以外の
// ベース（file:// 等）では null
function relayBaseUrl(baseHref) {
  let base;
  try { base = new URL(".", String(baseHref || "")); } catch (e) { return null; }
  if (base.protocol !== "http:" && base.protocol !== "https:") return null;
  const segs = base.pathname.split("/");
  const idx = segs.findIndex((x) => /^v[0-9]+$/.test(x));
  if (idx !== -1) base.pathname = segs.slice(0, idx).join("/") + "/";
  return base;
}
// PWA 用リレー（同 origin の /player/relay/bc-music.py）のエンドポイント URL を
// 組み立てる。baseHref はアプリのドキュメント URL（index.html / panel.html）。
// アプリ本体は版フォルダ（/player/vXX/）の中にあり、リレーはその1つ上の
// /player/relay/ に共有で置かれるため、"relay/" で指す。
// リレーは配信元サーバーにだけ存在するので、http(s) 以外のベースでは "" を返す。
function bcRelayEndpoint(baseHref, bandcampUrl) {
  const u = String(bandcampUrl || "").trim();
  if (!u) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  return new URL("relay/bc-music.py?url=" + encodeURIComponent(u), base).href;
}
// PWA 用キーワード検索リレー（同 origin の /player/relay/bc-search.py）の
// エンドポイント URL を組み立てる。リレー側はキーワードを受け取り検索 URL を
// 固定で組み立てるため、こちらは q を渡すだけ（bcRelayEndpoint と同じ配置規則）。
function bcSearchRelayEndpoint(baseHref, query) {
  const q = String(query || "").trim();
  if (!q) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  return new URL("relay/bc-search.py?q=" + encodeURIComponent(q), base).href;
}
// Discogs リレー（同 origin の /player/relay/discogs.py）のエンドポイント
// URL を組み立てる。params は { op:"search", q } /
// { op:"releases", id, page } / { op:"image", type, id }。リレー側で
// 入力検証されるが、ここでも op 以外は素通ししない形に組み立てる
// （bcRelayEndpoint と同じ配置規則）。
function discogsRelayEndpoint(baseHref, params) {
  if (!params || (params.op !== "search" && params.op !== "releases" && params.op !== "image")) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  const qs = new URLSearchParams();
  qs.set("op", params.op);
  if (params.op === "search") {
    const q = String(params.q || "").trim();
    if (!q) return "";
    qs.set("q", q);
  } else if (params.op === "image") {
    const type = params.type === "master" ? "master" : params.type === "release" ? "release" : "";
    const id = String(params.id || "").trim();
    if (!type || !/^\d+$/.test(id)) return "";
    qs.set("type", type);
    qs.set("id", id);
  } else {
    const id = String(params.id || "").trim();
    if (!/^\d+$/.test(id)) return "";
    qs.set("id", id);
    qs.set("page", String(Math.max(1, params.page | 0 || 1)));
  }
  return new URL("relay/discogs.py?" + qs.toString(), base).href;
}
// MusicBrainz のエラー応答かどうか。MB は混雑時に HTTP 200 で
// {"error": "The MusicBrainz web server is currently busy.…"} を返すことが
// あり、通常の検索結果（artists 配列）と区別するにはこの判定が要る。
function isMbErrorJson(json) {
  return !!(json && json.error);
}
// Discogs /database/search?type=artist の応答から候補を抜く
function parseDiscogsArtistSearch(json) {
  const results = json && Array.isArray(json.results) ? json.results : [];
  const out = [];
  for (const r of results) {
    if (!r || !r.id || !r.title) continue;
    if (r.type && r.type !== "artist") continue;
    out.push({ discogsId: String(r.id), name: rsDecodeEntities(String(r.title)).trim() });
  }
  return out;
}
// Discogs アーティスト検索の候補から同定する。表記ゆれで別人を掴まないよう、
// 名前の完全一致（正規化後）だけを採用し、無ければ null（推測で決めない）。
function pickDiscogsArtist(candidates, query) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const q = rsNormName(query);
  return candidates.find((c) => rsNormName(c && c.name) === q) || null;
}
// Discogs の同名アーティストは "Bitplane (2)" のように番号サフィックスが付く。
// サフィックスを外して完全一致する候補を全部返す（同名複数候補の判定用）。
function stripDiscogsSuffix(name) {
  return String(name || "").replace(/\s*\(\d+\)\s*$/, "").trim();
}
function discogsArtistCandidates(candidates, query) {
  if (!Array.isArray(candidates)) return [];
  const q = rsNormName(query);
  return candidates.filter((c) => c && rsNormName(stripDiscogsSuffix(c.name)) === q);
}
// Discogs 同名候補の証拠スコア: ①再生中アルバム名と一致するリリース
// ②Main ロールのリリース数 ③検索順（先頭優先）
function scoreDiscogsCandidate(ev) {
  const e = ev || {};
  return (e.albumMatch ? 10000 : 0) + Math.min(e.mainCount | 0, 100) * 10 - (e.index | 0);
}
// MusicBrainz 検索結果のうち名前（または alias）完全一致の候補全部
function exactMbCandidates(results, query) {
  if (!Array.isArray(results)) return [];
  const q = rsNormName(query);
  return results.filter((a) => a && a.id && (rsNormName(a.name) === q
    || (Array.isArray(a.aliases) && a.aliases.some((al) => rsNormName(al && al.name) === q))));
}
// MB 同名候補の証拠スコア: ①再生中アルバム名と一致する release-group
// ②url-rels が再生元（Bandcamp 等）と一致 ③Bandcamp/Discogs リンク有り
// ④release-group 数 ⑤検索スコア
function scoreMbCandidate(ev) {
  const e = ev || {};
  return (e.albumMatch ? 100000 : 0) + (e.sourceMatch ? 10000 : 0)
    + (e.hasStoreLink ? 1000 : 0) + Math.min(e.rgCount | 0, 100) * 10
    + Math.min(e.score | 0, 100);
}
function albumTitleMatches(titles, album) {
  const want = normAlbumTitle(album);
  if (!want || !Array.isArray(titles)) return false;
  return titles.some((t) => {
    const got = normAlbumTitle(t);
    if (!got) return false;
    if (got === want) return true;
    // 正規化後の前方一致・包含も一致とみなす（副題の有無等の表記ゆれ）。
    // 短すぎる題名や比率の低い包含は別作品を掴むので除く
    const [shorter, longer] = got.length <= want.length ? [got, want] : [want, got];
    if (shorter.length < 5) return false;
    if (longer.startsWith(shorter + " ") && shorter.length / longer.length >= 0.5) return true;
    return longer.includes(shorter) && shorter.length / longer.length >= 0.7;
  });
}
// 公式ストア探索リレー（/player/relay/store.py）のエンドポイント。
// 候補生成と実地検証はリレー側が行う（推測リンクは出さない）。
function storeRelayEndpoint(baseHref, artist, web) {
  const a = String(artist || "").trim();
  if (!a) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  let q = "relay/store.py?artist=" + encodeURIComponent(a);
  if (web) q += "&web=" + encodeURIComponent(web);
  return new URL(q, base).href;
}
// YouTube 検索リレー（同 origin の /player/relay/youtube.py）のエンド
// ポイント URL を組み立てる。API キーはサーバ側 config にあり、クライ
// アントは q を渡すだけ（discogsRelayEndpoint と同じ配置規則）。
function youtubeSearchRelayEndpoint(baseHref, query) {
  const q = String(query || "").trim();
  if (!q) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  return new URL("relay/youtube.py?op=search&q=" + encodeURIComponent(q), base).href;
}
// YouTube Data API v3 search の応答から候補を抜く。タイトルは HTML
// エンティティ化されて返ることがあるためデコードする。サムネイルは
// 複数サイズのうち最大のもの（maxres → standard → high → medium →
// default の順）を拾い、ytimg 形式なら maxresdefault へ差し替える
// （API が maxres を返さない動画でも実在することがある。無い場合は
// プレースホルダ 120x90 が返り、表示側が sd → hq へ落とす）。
// なお API が返す uhd（3840x2160 表記）は実体がプレースホルダの
// ことがあるため使わない（実測 2026-12-13）。
function parseYouTubeSearchResults(json) {
  const items = json && Array.isArray(json.items) ? json.items : [];
  const out = [];
  for (const it of items) {
    const videoId = it && it.id && it.id.videoId;
    const sn = it && it.snippet;
    if (!videoId || !sn) continue;
    const thumbs = sn.thumbnails || {};
    const picked = [thumbs.maxres, thumbs.standard, thumbs.high, thumbs.medium, thumbs.default]
      .map((t) => t && t.url).find(Boolean) || "";
    const thumb = picked ? ytmHiResThumb(picked) : "";
    out.push({
      videoId: String(videoId),
      title: rsDecodeEntities(String(sn.title || "")).trim(),
      artist: rsDecodeEntities(String(sn.channelTitle || "")).trim(),
      thumb: String(thumb || ""),
    });
  }
  return out;
}
// YouTube Music ジャケ検索リレー（youtube.py の op=ytmsearch）のエンド
// ポイント。クエリは「アーティスト 曲名」の1文字列（リレーは songs
// 検索にそのまま使う）。
function ytmSearchRelayEndpoint(baseHref, artist, track) {
  const q = [artist, track].map((s) => String(s || "").trim()).filter(Boolean).join(" ");
  if (!q) return "";
  const base = relayBaseUrl(baseHref);
  if (!base) return "";
  return new URL("relay/youtube.py?op=ytmsearch&q=" + encodeURIComponent(q), base).href;
}
// リレーが整形した YTM 候補配列を取り出す（形式が崩れていても落ちない）。
function parseYtmSearchResults(json) {
  const items = Array.isArray(json) ? json : [];
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    out.push({
      title: String(it.title || "").trim(),
      artists: (Array.isArray(it.artists) ? it.artists : []).map((n) => String(n || "").trim()).filter(Boolean),
      album: String(it.album || "").trim(),
      thumb: String(it.thumb || "").trim(),
    });
  }
  return out;
}
// カラオケ・トリビュート系の誤爆を避けるためのキーワード（タイトル・
// アーティスト名・アルバム名に含まれたら採用しない）。ハイフンは空白に
// 畳んでから照合する（"8-bit" と "8 bit" の両形に対応）。
const YTM_ART_BAD_KEYWORDS = ["karaoke", "カラオケ", "tribute", "トリビュート", "in the style of", "cover version", "8 bit", "originally performed by", "made famous by", "soundalike"];
function ytmArtTextBad(text) {
  const t = String(text || "").toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  return YTM_ART_BAD_KEYWORDS.some((k) => t.includes(k));
}
// YTM 候補からジャケを採用する（ジャケ取得の第1段）。誤ったジャケは
// 出さない方針で厳しめに判定する:
//   - 曲名は正規化後の完全一致を必須とする
//   - アーティストが分かっている場合は候補の artists のいずれかと完全
//     一致を必須とする
//   - カラオケ等のキーワードを含む候補は採用しない
// 戻り値: 候補オブジェクト | null
function pickYtmArt(candidates, artist, track) {
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const wantTrack = rsNormName(track);
  if (!wantTrack) return null;
  const wantArtist = rsNormName(artist);
  for (const c of candidates) {
    if (!c || !c.thumb) continue;
    if (rsNormName(c.title) !== wantTrack) continue;
    if (wantArtist && !(c.artists || []).some((n) => rsNormName(n) === wantArtist)) continue;
    if (ytmArtTextBad(c.title) || (c.artists || []).some((n) => ytmArtTextBad(n)) || ytmArtTextBad(c.album)) continue;
    return c;
  }
  return null;
}
// YTM 候補のサムネイル URL を高解像度指定に書き換える。
// - googleusercontent: =w120-h120-l90-rj → =w1200-h1200-l90-rj
//   （=s120 形式も =s1200 へ）
// - i.ytimg.com: songs 検索でも動画型の候補は hqdefault.jpg（480x360）
//   等の低解像度サムネイルで返ることがある（実測 2026-12-13）。
//   そのままジャケ全面（最大700px・正方形クロップで実効360px）に
//   出すと明らかに粗いため、maxresdefault へ差し替える。maxres が
//   無い動画ではプレースホルダ（120x90）が返るが、表示側の
//   naturalWidth 判定で次候補へ落ちる。
// サイズ指定が無い URL はそのまま返す。
function ytmHiResThumb(url) {
  const u = String(url || "");
  const yt = u.match(/^(https?:\/\/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\/)[A-Za-z0-9_-]+\.jpg(?:\?.*)?$/);
  if (yt) return yt[1] + "maxresdefault.jpg";
  return u.replace(/=w\d+-h\d+/, "=w1200-h1200").replace(/=s\d+(?=$|[-?])/, "=s1200");
}
// Discogs リレー op=image の応答（{ image: { uri, uri150, width, height } | null }）
// から、ジャケ正面（images[0]）の高解像度 uri を抜く。一覧の thumb は
// 150px・q:40 で署名付きのため書き換え不可（403 を実測）。詳細の uri が
// 本命。i.discogs.com の https のみ通す。無ければ ""。
function parseDiscogsPrimaryArt(json) {
  const img = json && json.image;
  const uri = img && typeof img.uri === "string" ? img.uri : "";
  return /^https:\/\/i\.discogs\.com\/[^\s"']+$/.test(uri) ? uri : "";
}
function pickWikidataSearchHit(json, name) {
  const hits = (json && json.search) || [];
  if (!hits.length) return null;
  const want = rsNormName(name);
  return hits.find((h) => h && rsNormName(h.label) === want) || hits[0];
}
function parseWikidataMb(json, qid) {
  const ent = json && json.entities && json.entities[qid];
  if (!ent) return null;
  const c = ent.claims && ent.claims.P434;
  const v = c && c[0] && c[0].mainsnak && c[0].mainsnak.datavalue && c[0].mainsnak.datavalue.value;
  const en = ent.labels && ent.labels.en && ent.labels.en.value;
  return { mbid: typeof v === "string" ? v : null, name: en || null, qid };
}
function parseItunesArtistName(json) {
  const r = json && json.results && json.results[0];
  return (r && r.artistName) || null;
}
function parseJaWikiEnTitle(json) {
  const pages = json && json.query && json.query.pages;
  if (!pages) return null;
  for (const pg of Object.values(pages)) {
    const ll = (pg && pg.langlinks) || [];
    const en = ll.find((l) => l && l.lang === "en");
    if (en && en["*"]) return en["*"];
  }
  return null;
}
// __RESOLVER_END__

// ---- ここから非同期の実処理（ネットワーク・ストレージ） ----

const LINK_CACHE_MS = 30 * 24 * 3600 * 1000;

// 現在ページの URL（リレーエンドポイント組み立ての基準。window が無い環境では ""）
function currentBaseHref() {
  return typeof window !== "undefined" && window.location ? window.location.href : "";
}

// 同 origin リレーへの共通取得（Discogs / Bandcamp / YouTube 系で共用）。
// リレー応答は { status:"ok", json|html } | { status:"error", reason } の形。
// 戻り値: { state:"ok", json } | { state:"unavailable", error? }（リレー不在・
// 到達不可。error は fetch 自体の例外で、ログは呼び出し側が出す）|
// { state:"error", reason, json }。httpErrorAsUnavailable は HTTP エラー応答も
// リレー不在として扱う経路（YTM ジャケ）用。
async function fetchRelayJson(endpoint, { httpErrorAsUnavailable = false } = {}) {
  let res;
  try {
    res = await fetch(endpoint);
  } catch (e) {
    return { state: "unavailable", error: e };
  }
  if (!res || res.status === 404 || (httpErrorAsUnavailable && !res.ok)) return { state: "unavailable" };
  let json = null;
  try { json = await res.json(); } catch (e) { json = null; }
  if (!json || json.status !== "ok") {
    return { state: "error", reason: (json && json.reason) || "fetch", json };
  }
  return { state: "ok", json };
}

// Discogs リレーへの取得。戻り値:
//   { ok:true, json } — Discogs の応答そのもの
//   { ok:false, reason } — "unavailable"（リレー不在・到達不可）/
//     "token-not-configured"（サーバ側トークン未設定）/"auth"/"http"/"fetch"
// 理由は握らず呼び出し側が表示に使える形で返す（無言で失敗しない）。
async function discogsRelayFetch(params) {
  const baseHref = currentBaseHref();
  const endpoint = discogsRelayEndpoint(baseHref, params);
  if (!endpoint) return { ok: false, reason: "unavailable" };
  const r = await fetchRelayJson(endpoint);
  if (r.state === "unavailable") {
    if (r.error) logError("resolver", r.error);
    return { ok: false, reason: "unavailable" };
  }
  if (r.state === "error") return { ok: false, reason: r.reason };
  return { ok: true, json: r.json.json };
}

// MusicBrainz への取得（混雑エラーに短いリトライをかける）。
// MB は混雑時に 503 や、HTTP 200 で {"error": …} を返す。どちらも一時的な
// 失敗として最大2回まで 1.2 秒間隔で再試行し、それでも駄目なら理由を返す。
// 戻り値: { ok:true, json } | { ok:false, reason:"busy"|"http"|"fetch" }
const MB_RETRY_MAX = 2;
async function mbFetchJson(url) {
  let reason = "fetch";
  for (let attempt = 0; attempt <= MB_RETRY_MAX; attempt++) {
    if (attempt) await sleepMs(1200);
    let res;
    try { res = await fetch(url); } catch (e) { reason = "fetch"; continue; }
    if (res.status === 503 || res.status === 429) { reason = "busy"; continue; }
    if (!res.ok) { logError(t("resolver.mbFetchFailedHttp", { status: res.status }), new Error(url)); return { ok: false, reason: "http" }; }
    let json = null;
    try { json = await res.json(); } catch (e) { logError(t("resolver.mbResponseParseFailed"), e); return { ok: false, reason: "fetch" }; }
    if (isMbErrorJson(json)) { reason = "busy"; continue; }
    return { ok: true, json };
  }
  // リトライを尽きた理由は握らず console に残す（PWA の切り分け用）
  logError(t("resolver.mbFetchFailed", { reason }), new Error(url));
  return { ok: false, reason };
}


// ---------- カタカナ名等の同定フォールバック（Wikidata / ja Wikipedia） ----------
// MB に alias が無い表記（クロマティックス=Chromatics 等）は、Wikidata の
// ja ラベル検索 → P434（MusicBrainz ID）で同定する。それも無ければ
// ja Wikipedia 記事の langlinks en タイトルを正式名として MB 再検索に使う。
// Apple Music アーティストID → us ストアフロントの英語名（iTunes lookup、トークン不要）
export async function fetchAppleArtistEnglishName(appleArtistId) {
  if (!appleArtistId) return null;
  try {
    const r = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(appleArtistId)}&country=US`);
    if (!r.ok) return null;
    return parseItunesArtistName(await r.json());
  } catch (e) { return null; }
}
export async function findMbidViaWikidata(name) {
  try {
    const u = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(name)}&language=ja&uselang=ja&format=json&origin=*&limit=5`;
    const r = await fetch(u);
    if (r.ok) {
      const hit = pickWikidataSearchHit(await r.json(), name);
      if (hit && hit.id) {
        const u2 = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(hit.id)}&props=claims|labels&languages=en|ja&format=json&origin=*`;
        const r2 = await fetch(u2);
        if (r2.ok) {
          const parsed = parseWikidataMb(await r2.json(), hit.id);
          if (parsed && (parsed.mbid || parsed.name)) return parsed;
        }
      }
    }
  } catch (e) { /* フォールバック失敗は主経路に影響させない */ }
  try {
    const u = `https://ja.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(name)}&prop=langlinks&lllang=en&format=json&origin=*`;
    const r = await fetch(u);
    if (r.ok) {
      const enTitle = parseJaWikiEnTitle(await r.json());
      if (enTitle) return { mbid: null, name: enTitle, qid: null };
    }
  } catch (e) { /* 同上 */ }
  return null;
}

// Discogs のアーティスト検索で ID を直接引く（MB 経由で Discogs ID が
// 得られない場合の補完。リレー経由。完全一致が無い場合は null）。
// リレー不在の環境では補完できないだけで、主経路（MB）には影響しない。
// トークン未設定も同様（ユーザー向けの通知はディスコグラフィ側が担う）。
// YouTube Music からジャケを取得する（ジャケ取得の第1段。リレー経由）。
// 戻り値: { ok:true, url } — 採用できるジャケが見つかった
//         { ok:true, url:null } — 検索はできたが一致する候補なし
//         { ok:false, reason } — リレー不在・ytmusic 未導入・通信失敗。
//         理由は握らず返し、呼び出し側は動画サムネイルへフォールバック
//         する（無言で失敗しない）。
export async function searchYtmArt(artist, track) {
  const baseHref = currentBaseHref();
  const endpoint = ytmSearchRelayEndpoint(baseHref, artist, track);
  if (!endpoint) return { ok: false, reason: "unavailable" };
  const r = await fetchRelayJson(endpoint, { httpErrorAsUnavailable: true });
  if (r.state === "unavailable") {
    if (r.error) logError(t("resolver.ytmArtConnectFailed"), r.error);
    return { ok: false, reason: "unavailable" };
  }
  if (r.state === "error") return { ok: false, reason: r.reason };
  const hit = pickYtmArt(parseYtmSearchResults(r.json.json), artist, track);
  if (!hit) return { ok: true, url: null };
  return { ok: true, url: ytmHiResThumb(hit.thumb) };
}

async function searchDiscogsArtistId(artistName, opts) {
  const r = await discogsRelayFetch({ op: "search", q: artistName });
  if (!r.ok) {
    if (r.reason === "auth" || r.reason === "http" || r.reason === "fetch") {
      logError(t("resolver.discogsArtistSearchFailed", { reason: r.reason }), new Error(artistName));
    }
    return null;
  }
  const cands = discogsArtistCandidates(parseDiscogsArtistSearch(r.json), artistName);
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0].discogsId;
  // 同名複数（"Bitplane" と "Bitplane (2)" 等）: リリース一覧を引いて
  // 再生中アルバム一致 → Main リリース数で決める。完全一致の先頭を
  // 無条件に採ると別物（TrackAppearance のみの同名）を掴む。
  let best = null;
  for (let i = 0; i < Math.min(cands.length, 3); i++) {
    const rel = await fetchDiscogsReleases(cands[i].discogsId);
    const items = rel && rel.status === "ok" ? rel.items : [];
    const score = scoreDiscogsCandidate({
      albumMatch: albumTitleMatches(items.map((x) => x.title), opts && opts.album),
      mainCount: items.length, index: i,
    });
    if (!best || score > best.score) best = { id: cands[i].discogsId, score };
  }
  return best ? best.id : cands[0].discogsId;
}

// MB 同名複数候補の同定。完全一致が複数あれば上位3候補の
// release-group と url-rels を引いて証拠スコアで決める。
// 戻り値: { artist, relations|null } | null
export async function chooseMbArtist(results, query, opts) {
  const exact = exactMbCandidates(results, query);
  if (!exact.length) {
    const hit = pickResolverArtist(results, query);
    return hit ? { artist: hit, relations: null } : null;
  }
  if (exact.length === 1) return { artist: exact[0], relations: null };
  let best = null;
  for (const cand of exact.slice(0, 3)) {
    await sleepMs(MB_REQUEST_INTERVAL_MS);
    const rg = await mbFetchJson(`https://musicbrainz.org/ws/2/release-group/?artist=${cand.id}&fmt=json&limit=100`);
    const groups = rg.ok && rg.json && Array.isArray(rg.json["release-groups"]) ? rg.json["release-groups"] : [];
    const rgCount = rg.ok && rg.json && typeof rg.json["release-group-count"] === "number"
      ? rg.json["release-group-count"] : groups.length;
    await sleepMs(MB_REQUEST_INTERVAL_MS);
    const rel = await mbFetchJson(`https://musicbrainz.org/ws/2/artist/${cand.id}?inc=url-rels&fmt=json`);
    const relations = rel.ok && rel.json && Array.isArray(rel.json.relations) ? rel.json.relations : null;
    const links = parseResolverRelations(relations || []);
    let sourceMatch = false;
    const src = opts && opts.sourceUrl;
    if (src && relations) {
      try {
        const host = new URL(src).hostname.replace(/^www\./, "");
        sourceMatch = relations.some((x) => {
          try { return new URL(x.url.resource).hostname.replace(/^www\./, "") === host; } catch (e) { return false; }
        });
      } catch (e) { /* 再生元URLが読めなければ不一致扱い */ }
    }
    const score = scoreMbCandidate({
      albumMatch: albumTitleMatches(groups.map((g) => g.title), opts && opts.album),
      sourceMatch,
      hasStoreLink: !!(links.bandcampUrl || links.discogsId),
      rgCount, score: cand.score,
    });
    if (!best || score > best.score) best = { artist: cand, relations, score };
  }
  return best ? { artist: best.artist, relations: best.relations } : null;
}

// アーティスト名 → { mbid, name, discogsId, bandcampUrl, appleMusicUrl, status }
// MusicBrainz 検索→同定→URL relations が主経路。Discogs ID が MB から
// 得られなければ、Discogs 検索（リレー経由）で補完する。
// status は "ok" | "not-found" | "busy" | "error"。結果は kv に薄く
// キャッシュする（リンクが取れた場合のみ＝混雑・未同定はキャッシュしない）。
export async function resolveArtistLinks(artistName, opts) {
  const empty = { mbid: null, name: null, discogsId: null, bandcampUrl: null, appleMusicUrl: null, status: "not-found" };
  const name = String(artistName || "").trim();
  if (!name) return empty;
  const cacheKey = KV_KEY_PREFIX.resolver + rsNormName(name);
  try {
    const cached = await kvGet(cacheKey);
    if (cached && cached.at && Date.now() - cached.at < LINK_CACHE_MS && cached.mbid) {
      return { mbid: cached.mbid, name: cached.name || name, discogsId: cached.discogsId || null, bandcampUrl: cached.bandcampUrl || null, appleMusicUrl: cached.appleMusicUrl || null, status: "ok" };
    }
  } catch (e) { /* キャッシュが読めなくても解決は続ける */ }
  try {
    // Apple Music ID があれば us 英語名を優先して同定する
    let searchName = name;
    if (opts && opts.appleArtistId) {
      const en = await fetchAppleArtistEnglishName(opts.appleArtistId);
      if (en) searchName = en;
    }
    const q = encodeURIComponent(`(artist:"${escMbQuery(searchName)}" OR alias:"${escMbQuery(searchName)}")`); // カタカナ表記は alias 側
    const s = await mbFetchJson(`https://musicbrainz.org/ws/2/artist/?query=${q}&fmt=json&limit=5`);
    if (!s.ok) return { ...empty, status: s.reason === "busy" ? "busy" : "error" };
    const chosen = await chooseMbArtist(s.json && s.json.artists, searchName, opts);
    let artist = chosen ? chosen.artist : null;
    let chosenRelations = chosen ? chosen.relations : null;
    if (!artist || !artist.id) {
      // alias が無い表記は Wikidata P434 / ja Wikipedia 経由で同定を試みる
      const fb = await findMbidViaWikidata(name);
      if (fb && fb.mbid) {
        artist = { id: fb.mbid, name: fb.name || name };
      } else if (fb && fb.name && fb.name !== name) {
        await sleepMs(MB_REQUEST_INTERVAL_MS);
        const q2 = encodeURIComponent(`artist:"${escMbQuery(fb.name)}"`);
        const s2 = await mbFetchJson(`https://musicbrainz.org/ws/2/artist/?query=${q2}&fmt=json&limit=5`);
        if (s2.ok) {
          const c2 = await chooseMbArtist(s2.json && s2.json.artists, fb.name, opts);
          artist = c2 ? c2.artist : null;
          chosenRelations = c2 ? c2.relations : null;
        }
      }
    }
    if (!artist || !artist.id) {
      // MB で同定できなくても、Discogs 検索で完全一致があれば ID だけでも返す
      const dgId = await searchDiscogsArtistId(searchName, opts) || await searchDiscogsArtistId(name, opts);
      if (!dgId) logError(t("resolver.mbArtistNotIdentified"), new Error(name));
      return dgId ? { ...empty, name, discogsId: dgId, status: "ok" } : empty;
    }
    let d;
    if (chosenRelations) {
      d = { ok: true, json: { relations: chosenRelations } };
    } else {
      await sleepMs(MB_REQUEST_INTERVAL_MS); // MusicBrainz のレートリミット配慮（order.js と同じ間隔）
      d = await mbFetchJson(`https://musicbrainz.org/ws/2/artist/${artist.id}?inc=url-rels&fmt=json`);
    }
    if (!d.ok || !d.json || !Array.isArray(d.json.relations)) {
      // 同定だけできた状態。「リンク無し」をキャッシュしてしまわないよう
      // ここで終わるが、Discogs ID の補完だけは試みる
      const partial = { ...empty, mbid: artist.id, name: artist.name || name, status: !d.ok && d.reason === "busy" ? "busy" : "ok" };
      partial.discogsId = await searchDiscogsArtistId(artist.name || name, opts);
      return partial;
    }
    const links = parseResolverRelations(d.json.relations);
    const result = { mbid: artist.id, name: artist.name || name, ...links, status: "ok" };
    if (!result.discogsId) result.discogsId = await searchDiscogsArtistId(artist.name || name, opts);
    try { await kvSet(cacheKey, { ...result, at: Date.now() }); } catch (e) { /* キャッシュ失敗は不問 */ }
    return result;
  } catch (e) {
    logError("resolver", e);
    return { ...empty, status: "error" };
  }
}

// Bandcamp アーティストページの /music 列挙。取得経路は:
//   1. Electron 殻のブリッジ（window.bandcampSession.fetchMusicPage）
//   2. PWA では同 origin リレー（/player/relay/bc-music.py、配信元サーバーが
//      代わりに取得して HTML を返す。Bandcamp は CORS ヘッダを返さないため
//      ブラウザから直接は読めない）
// どちらも無い環境（ローカル開発など）では unavailable を返す。
export async function fetchBandcampMusic(bandcampUrl) {
  const bridge = typeof window !== "undefined" ? window.bandcampSession : null;
  if (bridge && typeof bridge.fetchMusicPage === "function") {
    try {
      const res = await bridge.fetchMusicPage(bandcampUrl);
      if (res && res.status === "ok") return { status: "ok", items: Array.isArray(res.items) ? res.items : [] };
      const reason = (res && res.reason) || "fetch";
      logError(t("resolver.bcMusicFetchFailed", { reason }), new Error(bandcampUrl));
      return { status: "error", reason, items: [] };
    } catch (e) {
      logError("resolver", e);
      return { status: "error", reason: "fetch", items: [] };
    }
  }
  return fetchBandcampMusicViaRelay(bandcampUrl);
}

// 同 origin リレー経由の /music 列挙（PWA 用）。リレーが無い配信（404 等）は
// unavailable、リレーが返したエラーは reason をそのまま伝える。
async function fetchBandcampMusicViaRelay(bandcampUrl) {
  const baseHref = currentBaseHref();
  const endpoint = bcRelayEndpoint(baseHref, bandcampUrl);
  if (!endpoint) return { status: "unavailable", items: [] };
  const r = await fetchRelayJson(endpoint);
  if (r.state === "unavailable") {
    if (r.error) logError("resolver", r.error);
    return { status: "unavailable", items: [] };
  }
  if (r.state === "error" || typeof r.json.html !== "string") {
    const reason = r.state === "error" ? r.reason : (r.json.reason || "fetch");
    logError(t("resolver.bcMusicFetchFailedRelay", { reason }), new Error(bandcampUrl));
    return { status: "error", reason, items: [] };
  }
  return { status: "ok", items: parseBandcampMusicPage(r.json.html, bandcampUrl) };
}

// Bandcamp キーワード検索（PWA 用、同 origin リレー経由）。
// 殻のブリッジ（bandcamp:search）と同じ形 { status, results:[{kind, title,
// artist, url, artUrl}] } を返し、Search 側は環境で候補の形を区別しない。
// リレーが無い配信（404・接続不可）は unavailable（呼び出し側はリゾルバ
// 経路にフォールバックする）、リレーが返したエラーは reason を伝える。
export async function searchBandcampRelay(query) {
  const q = String(query || "").trim();
  if (!q) return { status: "unavailable", results: [] };
  const baseHref = currentBaseHref();
  const endpoint = bcSearchRelayEndpoint(baseHref, q);
  if (!endpoint) return { status: "unavailable", results: [] };
  const r = await fetchRelayJson(endpoint);
  if (r.state === "unavailable") {
    if (r.error) logError("resolver", r.error);
    return { status: "unavailable", results: [] };
  }
  if (r.state === "error" || typeof r.json.html !== "string") {
    const reason = r.state === "error" ? r.reason : (r.json.reason || "fetch");
    logError(t("resolver.bcSearchFailedRelay", { reason }), new Error(q));
    return { status: "error", reason, results: [] };
  }
  return { status: "ok", results: parseBandcampSearchResults(r.json.html) };
}

// Discogs のリリース一覧（リレー経由。トークンはサーバ側。最大3ページまで）
// status: "ok" | "no-token"（サーバ側トークン未設定）| "unavailable"
// （リレー不在の環境）| "error"（reason: "id" | "auth" | "fetch" | "http"）
export async function fetchDiscogsReleases(discogsId) {
  if (!discogsId) return { status: "error", reason: "id", items: [] };
  const items = [];
  for (let page = 1; page <= 3; page++) {
    const r = await discogsRelayFetch({ op: "releases", id: discogsId, page });
    if (!r.ok) {
      if (r.reason === "token-not-configured") return { status: "no-token", items: [] };
      if (r.reason === "unavailable") return { status: "unavailable", items: [] };
      if (r.reason === "auth") return { status: "error", reason: "auth", items: [] };
      logError(t("resolver.discogsReleasesFetchFailed", { reason: r.reason }), new Error(String(discogsId)));
      return { status: "error", reason: "fetch", items: [] };
    }
    items.push(...parseDiscogsReleases(r.json));
    const pages = r.json && r.json.pagination && r.json.pagination.pages;
    if (!pages || page >= pages) break;
  }
  return { status: "ok", items };
}

// Discogs release/master のジャケ正面（images[0]）高解像度 uri をリレー
// 経由で取る。ディスコグラフィのセルが画面に入ったときだけ呼ぶ想定
// （一覧の thumb 150px を差し替える）。結果は kv に30日キャッシュし、
// 画像なし（""）も7日だけ覚えて再取得を抑える（Discogs レート制限対策。
// サーバ側リレーにも30日キャッシュがある）。
// 戻り値: uri 文字列（取れなければ ""。失敗理由は握らず console に残すが、
// 表示は thumb のまま続行できるため呼び出し側へは返さない）。
const ART_CACHE_MS = 30 * 24 * 3600 * 1000;
const ART_NEGATIVE_CACHE_MS = 7 * 24 * 3600 * 1000;
export async function fetchDiscogsPrimaryArt(type, id) {
  const type2 = type === "master" ? "master" : type === "release" ? "release" : "";
  const rid = String(id || "").replace(/\D/g, "");
  if (!type2 || !rid) return "";
  const cacheKey = KV_KEY_PREFIX.discogsArt + type2 + ":" + rid;
  try {
    const cached = await kvGet(cacheKey);
    if (cached && cached.at) {
      const ttl = cached.uri ? ART_CACHE_MS : ART_NEGATIVE_CACHE_MS;
      if (Date.now() - cached.at < ttl) return cached.uri || "";
    }
  } catch (e) { /* キャッシュが読めなくても取得は続ける */ }
  const r = await discogsRelayFetch({ op: "image", type: type2, id: rid });
  if (!r.ok) {
    // レート制限・認証・到達不可はキャッシュせず、次回表示で再試行する
    logError(t("resolver.discogsArtFailed", { reason: r.reason }), new Error(type2 + "/" + rid));
    return "";
  }
  const uri = parseDiscogsPrimaryArt(r.json);
  try { await kvSet(cacheKey, { uri, at: Date.now() }); } catch (e) { /* 保存できなくても表示は続ける */ }
  return uri;
}

// YouTube キーワード検索（同 origin リレー経由。API キーはサーバ側）。
// 戻り値は Bandcamp 検索と同じ流儀: { status:"ok", results } |
// { status:"error", reason } | { status:"unavailable", results:[] }。
// reason: "key-not-configured"（サーバ側キー未設定）/ "quota" / "http" /
// "fetch"。理由は握らず呼び出し側が表示に使える形で返す。
export async function searchYouTubeRelay(query) {
  const q = String(query || "").trim();
  if (!q) return { status: "unavailable", results: [] };
  const baseHref = currentBaseHref();
  const endpoint = youtubeSearchRelayEndpoint(baseHref, q);
  if (!endpoint) return { status: "unavailable", results: [] };
  const r = await fetchRelayJson(endpoint);
  if (r.state === "unavailable") {
    if (r.error) logError(t("resolver.ytSearchFailedRelay", { reason: "fetch" }), r.error);
    return { status: "unavailable", results: [] };
  }
  if (r.state === "error") {
    logError(t("resolver.ytSearchFailedRelay", { reason: r.reason }), new Error(q));
    return { status: "error", reason: r.reason, results: [] };
  }
  return { status: "ok", results: parseYouTubeSearchResults(r.json.json) };
}

export { pickResolverArtist, parseItunesArtistName, pickWikidataSearchHit, parseWikidataMb, parseJaWikiEnTitle, parseResolverRelations, parseBandcampMusicPage, parseDiscogsReleases, parseDiscogsPrimaryArt, normAlbumTitle, mergeDiscography, bcRelayEndpoint, bcSearchRelayEndpoint, discogsRelayEndpoint, isMbErrorJson, parseDiscogsArtistSearch, pickDiscogsArtist, stripDiscogsSuffix, discogsArtistCandidates, scoreDiscogsCandidate, exactMbCandidates, scoreMbCandidate, albumTitleMatches, youtubeSearchRelayEndpoint, storeRelayEndpoint, parseYouTubeSearchResults, ytmSearchRelayEndpoint, parseYtmSearchResults, pickYtmArt, ytmHiResThumb };
