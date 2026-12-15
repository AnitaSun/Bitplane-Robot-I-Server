// Bitplane Robot I — Bandcamp パーサ（純粋関数）
// 埋め込み URL の生成、アルバムページ／検索結果のパース。再生ページ
// （pages/playback/bandcamp）とリゾルバ（common/resolver）の両方が使うため
// 共通に置く（common → pages の逆依存を作らないため。2026-12-13 リファクター2回目）。
// C# 殻の BandcampParsers はこの複製なので、直したら両方直す。
// エンティティ復号は resolver.js の rsDecodeEntities とは規則が違う
// （復号順・&nbsp; の扱い）。混ぜるな: こちらは Bandcamp ページ HTML 用、
// あちらはリゾルバの表示テキスト用で、C# 側も2系統に分かれている。
// __BANDCAMP_PARSE_BEGIN__
function bandcampEmbedId(text) {
if (!text) return null;
let t = String(text).trim();
// 埋め込み用 HTML（<iframe src="...">）が貼られた場合は src を取り出す
const srcM = t.match(/src\s*=\s*"([^"]+)"/i) || t.match(/src\s*=\s*'([^']+)'/i);
if (srcM) t = srcM[1];
const m = t.match(/bandcamp\.com\/EmbeddedPlayer\/(album|track)=(\d+)/i);
if (!m) return null; // 通常のアルバムページ URL からは ID を引けない（CORS でページを読めない）ので null
return { kind: m[1].toLowerCase(), id: m[2]};
}
function bandcampEmbedUrl(text) {
const p = bandcampEmbedId(text);
if (!p) return null;
return `https://bandcamp.com/EmbeddedPlayer/${p.kind}=${p.id}/size=large/bgcol=333333/minimal=true/transparent=true/`;
}
// HTML エンティティの復号（data-tralbum 属性は &quot; 等でエスケープされている）
function bcDecodeEntities(s) {
return String(s == null ? "" : s)
.replace(/&quot;/g, "\"")
.replace(/&#0?39;|&apos;/g, "'")
.replace(/&lt;/g, "<")
.replace(/&gt;/g, ">")
.replace(/&amp;/g, "&");
}
// タグを取り除いてテキスト化する（検索結果の近傍解析用。ブロック境界は改行にする）
function bcStripTags(html) {
return bcDecodeEntities(String(html == null ? "" : html)
.replace(/<\/(div|li|p|tr)>/gi, "\n")
.replace(/<br\s*\/?>/gi, "\n")
.replace(/<[^>]*>/g, ""));
}
// art_id からアートワーク URL を組み立てる（10桁ゼロ埋め、_10 = 1200px 級）
function bcArtworkUrl(artId) {
const id = String(artId == null ? "" : artId).replace(/\D/g, "");
if (!id) return "";
return "https://f4.bcbits.com/img/a" + id.padStart(10, "0") + "_10.jpg";
}
// アルバム／曲ページの HTML から { kind, albumId, title, artist, artworkUrl } を
// 抽出する。第一情報源は data-tralbum 属性の JSON、欠けた項目は og: メタで補う。
// albumId と title が取れなければ null（Bandcamp のページでない／解析不能）。
function parseTralbumPage(html, pageUrl) {
if (typeof html !== "string" || !html) return null;
let data = null;
const m = html.match(/data-tralbum="([^"]*)"/);
if (m) {
try { data = JSON.parse(bcDecodeEntities(m[1])); } catch (e) { data = null; }
}
const og = (prop) => {
const mm = html.match(new RegExp("<meta[^>]+property=[\"']og:" + prop + "[\"'][^>]+content=[\"']([^\"']*)[\"']", "i")) ||
html.match(new RegExp("<meta[^>]+content=[\"']([^\"']*)[\"'][^>]+property=[\"']og:" + prop + "[\"']", "i"));
return mm ? bcDecodeEntities(mm[1]) : "";
};
let albumId = "", title = "", artist = "", artId = "", kind = "album";
if (data && data.current) {
albumId = data.current.id != null ? String(data.current.id) : "";
title = String(data.current.title || "");
kind = data.current.type === "track" ? "track" : "album";
const rawArt = data.art_id != null ? data.art_id : data.current.art_id;
artId = rawArt != null ? String(rawArt) : "";
artist = String(data.artist || data.current.artist || "");
}
if (!artId) {
const im = og("image").match(/\/a(\d+)_\d+\.jpg/);
if (im) artId = im[1];
}
if (!title) title = og("title").replace(/,\s*by\s+.+$/i, "").trim();
if (!artist) {
const bm = og("title").match(/,\s*by\s+(.+)$/i);
artist = bm ? bm[1].trim() : og("site_name");
}
if (!albumId || !title) return null;
return { kind, albumId, title, artist, artworkUrl: bcArtworkUrl(artId), pageUrl: pageUrl || "" };
}
// bandcamp.com/search の結果 HTML から候補（アルバム／曲）を取り出す。
// 第一候補は結果ブロック（li.searchresult）単位で、.heading / .title /
// .subhead の役割で切り分ける。見出しリンク内に種別表示（ALBUM / アルバム等、
// 表示ロケールで変わる）が同居してもタイトルと取り違えないため。ブロック構造が
// 無い形では「/album/・/track/ ページへのリンク＋近傍」方式に落とす。
// アーティスト結果（ルートへのリンク）は対象外。同 URL は重複排除し、上限 20 件。
// C# 殻の BandcampParsers.ParseSearchResults はこの複製なので、直したら両方直す。
function bcIsKindLabel(text) {
return /^(ALBUM|TRACK|ARTIST|アルバム|トラック|曲|アーティスト)$/i.test(String(text || "").trim());
}
// タイトルが取れないときの最後の砦: URL スラッグを人間向けに開く
// （種別ラベルだけの表示にはしない）
function bcTitleFromUrl(url) {
const m = String(url || "").match(/\/(?:album|track)\/([^/?#]+)/);
if (!m) return "";
let slug = m[1];
try { slug = decodeURIComponent(slug); } catch (e) { /* そのまま使う */ }
return slug.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}
// アーティストが取れないときの最後の砦: bandcamp.com のサブドメイン
function bcArtistFromUrl(url) {
const m = String(url || "").match(/^https?:\/\/([^.]+)\.bandcamp\.com(?:\/|$)/i);
return m && m[1].toLowerCase() !== "www" ? m[1] : "";
}
function bcCleanArtist(text) {
return String(text || "").replace(/\s+/g, " ").trim()
.replace(/^(by|アーティスト|作成者)\s*[:：]?\s*/i, "").trim();
}
function bcCleanUrl(raw) {
return bcDecodeEntities(raw).replace(/\/$/, "").split(/[?#]/)[0];
}
// .title 要素があればそこから、無ければ（または種別ラベルだけなら）
// 行単位で種別表示を読み飛ばした先頭行をタイトルとする。
// blockMode（結果ブロック単位）では genre 等の行と by 表記も除く。
// C# 殻の TitleFromFragment と対（直したら両方直す）
function bcTitleFromFragment(fragment, blockMode) {
const titleEl = fragment.match(/<[^>]*class="[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/[a-z]+>/i);
let title = titleEl ? bcStripTags(titleEl[1]).replace(/\s+/g, " ").trim() : "";
if (title && !bcIsKindLabel(title)) return title;
// .heading は入れ子 div を含むため正規表現で切り取らず、断片全体の行から拾う
const text = blockMode
? fragment.replace(/<[^>]*class="[^"]*\b(genre|released|itemurl)\b[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "")
: fragment;
let lines = bcStripTags(text).split("\n").map((x) => x.trim()).filter(Boolean);
if (blockMode) lines = lines.filter((x) => !/^(by|アーティスト|作成者)\s*[:：]?\s/i.test(x));
while (lines.length && bcIsKindLabel(lines[0])) lines.shift();
return (lines[0] || "").replace(/\s+/g, " ").trim();
}
function bcSubheadArtist(fragment) {
const sub = fragment.match(/<[^>]*class="[^"]*\bsubhead\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
return sub ? bcCleanArtist(bcStripTags(sub[1])) : "";
}
function bcSearchArtUrl(fragment) {
const im = fragment.match(/<img[^>]+src="(https?:\/\/f4\.bcbits\.com\/img\/[^"]+)"/i);
return im ? bcDecodeEntities(im[1]) : "";
}
// フォールバック時、リンク直後の近傍からアーティストを拾う
function bcArtistAfterLink(after) {
const sub = bcSubheadArtist(after);
if (sub) return sub;
const linkBy = after.match(/by\s*<a\b[^>]*>([\s\S]*?)<\/a>/i);
if (linkBy) return bcCleanArtist(bcStripTags(linkBy[1]));
const textBy = bcStripTags(after).match(/\bby\s+([^\n|]{2,80})/);
return textBy ? bcCleanArtist(textBy[1]) : "";
}
function parseBandcampSearchResults(html) {
if (typeof html !== "string" || !html) return [];
const out = [];
const byUrl = new Map();
const push = (rec) => {
if (!rec.url || byUrl.has(rec.url)) return;
if (!rec.title || bcIsKindLabel(rec.title)) rec.title = bcTitleFromUrl(rec.url);
if (!rec.artist) rec.artist = bcArtistFromUrl(rec.url);
if (!rec.title) return;
byUrl.set(rec.url, rec);
out.push(rec);
};
// 第一候補: 結果ブロック（li.searchresult）単位で読む。見出しリンクの中に
// 種別表示（ALBUM / アルバム等）が同居する形でも、.heading / .title /
// .subhead の役割で切り分ければタイトルと取り違えない。
const liRe = /<li\b[^>]*class="[^"]*\bsearchresult\b[^"]*"[^>]*>([\s\S]*?)<\/li>/gi;
let lm;
while ((lm = liRe.exec(html)) !== null && out.length < 20) {
const block = lm[1];
const link = block.match(/<a\b[^>]*?href="(https?:\/\/[^"]+?\/(album|track)\/[^"]*)"/i);
if (!link) continue; // アーティスト結果（ルートへのリンク）は対象外
push({ kind: link[2], title: bcTitleFromFragment(block, true),
artist: bcSubheadArtist(block), url: bcCleanUrl(link[1]), artUrl: bcSearchArtUrl(block) });
}
if (out.length) return out.slice(0, 20);
// フォールバック: ブロック構造が無い形では、アルバム／曲ページへのリンクを
// 手がかりに近傍から拾う（従来方式。種別ラベルはタイトルにしない）
const re = /<a\b[^>]*?href="(https?:\/\/[^"]+?\/(album|track)\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
let m;
while ((m = re.exec(html)) !== null) {
const url = bcCleanUrl(m[1]);
let rec = byUrl.get(url);
if (!rec) {
rec = { kind: m[2], title: "", artist: "", url, artUrl: "" };
byUrl.set(url, rec);
out.push(rec);
}
const text = bcTitleFromFragment(m[3], false);
if (text && !bcIsKindLabel(text) && !rec.title) rec.title = text;
if (!rec.artUrl) {
rec.artUrl = bcSearchArtUrl(m[3])
|| bcSearchArtUrl(html.slice(Math.max(0, m.index - 800), m.index));
}
if (!rec.artist) {
rec.artist = bcArtistAfterLink(html.slice(m.index + m[0].length, m.index + m[0].length + 1200));
}
if (out.length >= 40) break;
}
for (const rec of out) {
if (!rec.title || bcIsKindLabel(rec.title)) rec.title = bcTitleFromUrl(rec.url);
if (!rec.artist) rec.artist = bcArtistFromUrl(rec.url);
}
return out.filter((r) => r.title).slice(0, 20);
}
// アルバム／曲ページらしい URL か（bandcamp.com 配下、または /album/・/track/
// パスを持つカスタムドメイン。他サービスの URL は誤判定しないよう除外する）
function isBandcampPageUrl(text) {
const t = String(text == null ? "" : text).trim();
if (!/^https?:\/\//i.test(t)) return false;
let u;
try { u = new URL(t); } catch (e) { return false; }
if (!/\/(album|track)\/[^/?#]+/.test(u.pathname)) return false;
const host = u.hostname.toLowerCase();
if (host === "bandcamp.com" || host.endsWith(".bandcamp.com")) return true;
if (host === "youtu.be" || host.endsWith(".youtube.com") || host.endsWith(".spotify.com")) return false;
return true; // カスタムドメイン候補（解決できなければ呼び出し側でエラーになる）
}
// Search の Bandcamp ソースへの入力を3種に振り分ける:
// "embed" = 埋め込み用 URL、"page" = アルバム／曲ページ URL、"keyword" = それ以外
function classifyBandcampInput(text) {
const t = String(text == null ? "" : text).trim();
if (!t) return "keyword";
if (bandcampEmbedId(t)) return "embed";
if (isBandcampPageUrl(t)) return "page";
return "keyword";
}
// __BANDCAMP_PARSE_END__

export { bandcampEmbedUrl, bandcampEmbedId, bcArtworkUrl, parseTralbumPage, parseBandcampSearchResults, classifyBandcampInput, isBandcampPageUrl};
