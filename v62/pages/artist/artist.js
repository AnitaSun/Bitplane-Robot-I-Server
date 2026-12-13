// Bitplane Robot I — 作者情報パネル
// 再生中のアーティストについて、以下を1つのパネルに集約する:
//   - 最新情報（新曲・新商品・ライブ）: 器と NEW バッジの UI のみ（取得元の本実装は将来課題）
//   - プロフィール: Wikipedia の要約（記事ページは CSP の frame-ancestors で埋め込み不可のため、
//     API で要約を取る）。記事見出しはアーティスト名の重複になるため出さず、全文リンクは
//     リンクグリッド側の Wikipedia スロット（A tier）が担う
//   - リンク: Wikidata のプロパティ（X: P2002 / Instagram: P2003 / YouTube: P2397 /
//     公式サイト: P856）と MusicBrainz の relations から解決し、ティア制
//     （S=売り場 ＞ A=Wikipedia・Apple Music・YouTube ＞ B=SNS ＞ C=公式サイト）の
//     順で 4 列のアイコングリッドに並べる。Bandcamp / Apple Music は公式リンクが
//     無くても検索リンクで必須枠として必ず出す（docs/PANEL_REQUIREMENTS.md §1）
//   - インタビュー: 当面はリンク集の器＋検索リンク
// アーティストの同定は MusicBrainz を第一候補にする（同名の一般語に引っ張られる
// Wikipedia / Wikidata の名前検索より、音楽アーティストとしての同定が確実なため）。
// MusicBrainz で解決できない場合は Wikipedia 検索に落とし、曖昧さ回避ページに
// 当たった場合はその中の音楽関連エントリを辿って記事を取り直す。
// ホストとは registerSidePanel だけで連携し、将来 Electron の子ウィンドウへ切り出せる。
import { registerSidePanel, renderPanelNow } from "../../common/sidepanel.js";
import { logError, sleepMs, escMbQuery } from "../../common/util.js";
import { t, getLocale, wikiLangOrder, fmtDate } from "../../common/i18n.js";

const pane = document.getElementById("pane-artist");
let loadSeq = 0;

function note(text) {
  const d = document.createElement("div");
  d.className = "SidePanel__note__text";
  d.textContent = text;
  return d;
}
function linkRow(label, url) {
  const a = document.createElement("a");
  a.className = "ArtistPanel__link";
  a.href = url; a.target = "_blank"; a.rel = "noopener";
  a.textContent = label;
  return a;
}

// __ARTIST_RESOLVE_BEGIN__
// ---------- アーティスト同定の純粋関数（単体テスト対象） ----------
// 弱い正規化: NFKC・小文字化・空白の圧縮だけ（記号や feat. 表記は残す）。
// common/resolver.js の rsNormName は feat. 除去＋英数字以外を空白化する
// 強い正規化で、規則が違う。統一すると同定結果が変わるので混ぜない。
function normArtistName(s) {
  return String(s || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}
// MusicBrainz の artist 検索候補から同定先を選ぶ。
// 完全一致（大文字小文字・空白の揺れは吸収）を最優先し、その中で最高スコア。
// 完全一致が無い場合は、先頭候補のスコアが 90 以上ならそれを採用する
// （異体字・ダイアクリティカルの有無など、表記揺れの範囲とみなす）。
// それ以外は誤同定を避けて null（Wikipedia フォールバックに委ねる）。
function pickMbArtist(artists, name) {
  if (!Array.isArray(artists) || !artists.length) return null;
  const want = normArtistName(name);
  const exact = artists.filter((a) => a && normArtistName(a.name) === want);
  const pool = exact.length ? exact : artists;
  const best = pool.slice().sort((x, y) => (y.score || 0) - (x.score || 0))[0];
  if (!best) return null;
  if (!exact.length && (best.score || 0) < 90) return null;
  return best;
}
// MusicBrainz の url-rels から Wikidata ID と公式リンクを抜き出す。
// links は {kind, label, url} の配列（kind: web / x / instagram / youtube / facebook）。
function parseMbRelations(relations) {
  const out = { qid: null, links: [] };
  if (!Array.isArray(relations)) return out;
  const seen = new Set();
  const push = (kind, label, url) => {
    if (url && !seen.has(kind)) { seen.add(kind); out.links.push({ kind, label, url }); }
  };
  for (const r of relations) {
    const url = r && r.url && r.url.resource;
    if (!url) continue;
    if (r.type === "wikidata") {
      const m = url.match(/(Q\d+)\/?$/);
      if (m) out.qid = m[1];
    } else if (r.type === "official homepage") {
      push("web", "公式サイト", url);
    } else if (r.type === "youtube") {
      push("youtube", "YouTube（公式）", url);
    } else if (r.type === "wikipedia") {
      push("wikipedia", "Wikipedia", url);
    } else if (r.type === "bandcamp") {
      push("bandcamp", "Bandcamp", url);
    } else if (r.type === "social network") {
      let u = null;
      try { u = new URL(url); } catch (e) { /* URL として解釈できないものは読み飛ばす */ }
      if (!u) continue;
      const host = u.hostname.replace(/^www\./, "");
      const seg = u.pathname.split("/").filter(Boolean)[0] || "";
      if ((host === "twitter.com" || host === "x.com") && seg) {
        push("x", "X（公式）", "https://x.com/" + seg.replace(/^@/, ""));
      } else if (host === "instagram.com" && seg) {
        push("instagram", "Instagram（公式）", "https://www.instagram.com/" + seg + "/");
      } else if ((host === "facebook.com" || host.endsWith(".facebook.com")) && seg) {
        push("facebook", "Facebook（公式）", url);
      } else if (host === "bandcamp.com" || host.endsWith(".bandcamp.com")) {
        push("bandcamp", "Bandcamp", url);
      } else if (host === "music.apple.com") {
        push("apple", "Apple Music", url);
      } else if (host === "soundcloud.com" && seg) {
        push("soundcloud", "SoundCloud", url);
      }
    }
  }
  return out;
}
// Wikipedia のページが曖昧さ回避ページかどうか。
// 第一の判定は pageprops の disambiguation フラグ（ja / en とも API が返す）。
// 予備として英語版の定型リード文 "may refer to:" も見る。
function isDabPage(page) {
  if (!page) return false;
  if (page.pageprops && page.pageprops.disambiguation !== undefined) return true;
  if (/may refer to:|puede referirse a:|다음을 가리|可以指/i.test(page.extract || "")) return true;
  return false;
}
const DAB_MUSIC_QUALIFIERS = [
  "ミュージシャン", "音楽プロジェクト", "音楽グループ", "バンド", "歌手",
  "シンガーソングライター", "音楽家", "作曲家", "ラッパー", "デュオ", "ユニット",
  "musician", "band", "singer", "songwriter", "composer", "rapper",
  "musical project", "musical group", "musical duo", "recording artist", "dj",
  // es / ko / zh の曖昧さ回避修飾子（判定用。表示文言ではない）
  "músico", "cantante", "compositor", "rapero", "grupo musical", "proyecto musical", "dúo",
  "음악가", "가수", "밴드", "싱어송라이터", "작곡가", "래퍼", "음악 그룹", "듀오",
  "音乐家", "歌手", "乐队", "词曲作者", "作曲家", "说唱歌手", "音乐组合", "二重唱",
];
// 曖昧さ回避ページのリンク先タイトル群から、音楽関連のエントリを選ぶ。
// タイトル末尾の括弧書き（修飾子）が音楽系のものを候補とし、優先順位は:
//   1. 基底名が曖昧さ回避ページ自身のタイトルと一致（同じ見出し語の音楽エントリ）
//   2. 基底名がアーティスト名と一致
// 例: 「エニグマ」の曖昧さ回避には「エニグマ (ミュージシャン)」と「ENIGMA (ラッパー)」が
// 並ぶが、見出し語と一致する前者がそのページの本命である。
function pickDabMusicTitle(titles, artist, dabTitle) {
  if (!Array.isArray(titles)) return null;
  const want = normArtistName(artist);
  const dabBase = normArtistName(dabTitle);
  const cand = [];
  for (const t of titles) {
    if (typeof t !== "string") continue;
    const m = t.match(/^(.*?)\s*[（(]([^）)]+)[）)]\s*$/);
    if (!m) continue;
    const qual = m[2].toLowerCase();
    if (!DAB_MUSIC_QUALIFIERS.some((q) => qual.includes(q))) continue;
    const base = normArtistName(m[1]);
    cand.push({ title: t, score: (base === dabBase ? 2 : 0) + (base === want ? 1 : 0) });
  }
  if (!cand.length) return null;
  cand.sort((a, b) => b.score - a.score);
  return cand[0].title;
}
// 公式リンクのマージ: primary（Wikidata 由来）を正とし、
// kind が欠けているものだけ extra（MusicBrainz 由来）で補う。
function mergeLinks(primary, extra) {
  const out = Array.isArray(primary) ? primary.slice() : [];
  const kinds = new Set(out.map((l) => l && l.kind));
  for (const l of (extra || [])) {
    if (l && l.kind && !kinds.has(l.kind)) { kinds.add(l.kind); out.push(l); }
  }
  return out;
}
// ---------- リンクのティア制・必須枠・最新情報の表示選別（純粋関数） ----------
// ティア制（docs/PANEL_REQUIREMENTS.md §1 の決定）:
//   S tier（0）= 売り場: ストア / Bandcamp / ライブ情報
//   A tier（1）= Wikipedia / Apple Music / YouTube（Music 含む）
//   B tier（2）= その他の SNS（X / Instagram / Facebook / SoundCloud 等）
//   C tier（3）= 公式サイト
// 未知の kind は B 扱いにする（SNS 類の想定）。
const LINK_TIER = {
  store: 0, bandcamp: 0, live: 0,
  wikipedia: 1, apple: 1, youtube: 1, ytmusic: 1,
  x: 2, instagram: 2, facebook: 2, soundcloud: 2,
  web: 3,
};
function linkTierOf(kind) {
  const t = LINK_TIER[kind];
  return t === undefined ? 2 : t;
}
// アイコングリッド表示用の短いサービス名（kind ごとに固定）。
// 解決元の label（「X（公式）」等）は行リスト時代の文言なので、ここで差し替える。
const LINK_SHORT_LABEL = {
  store: "ストア", bandcamp: "Bandcamp", live: "ライブ情報",
  wikipedia: "Wikipedia", apple: "Apple Music", youtube: "YouTube", ytmusic: "YouTube Music",
  x: "X", instagram: "Instagram", facebook: "Facebook", soundcloud: "SoundCloud",
  web: "公式サイト",
};
// 必須枠（Bandcamp / Apple Music）の公式リンクが無い場合の検索リンク。
// Bandcamp の検索はアーティスト名で引ける。Apple Music は term クエリ形式の検索 URL。
function bandcampSearchUrl(artist) {
  return "https://bandcamp.com/search?q=" + encodeURIComponent(artist || "");
}
function appleMusicSearchUrl(artist) {
  return "https://music.apple.com/search?term=" + encodeURIComponent(artist || "");
}
// 解決済みリンク群をパネル表示用に整える:
//   1. kind で重複排除（先勝ち。呼び出し側で Wikidata → MusicBrainz の順に正）
//   2. Bandcamp / Apple Music の必須枠: 公式が無ければ検索リンクで補う（search: true）
//   3. ティア順に安定ソート（同ティア内は入力順を維持）
//   4. 表示ラベルを短いサービス名に差し替える
function buildPanelLinks(links, artist) {
  const out = [];
  const kinds = new Set();
  for (const l of (links || [])) {
    if (!l || !l.kind || !l.url || kinds.has(l.kind)) continue;
    kinds.add(l.kind);
    out.push({ kind: l.kind, label: l.label, url: l.url });
  }
  if (artist) {
    if (!kinds.has("bandcamp")) out.push({ kind: "bandcamp", label: "Bandcamp", url: bandcampSearchUrl(artist), search: true });
    if (!kinds.has("apple")) out.push({ kind: "apple", label: "Apple Music", url: appleMusicSearchUrl(artist), search: true });
  }
  const sorted = out
    .map((l, i) => [linkTierOf(l.kind), i, l])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    .map((t) => t[2]);
  for (const l of sorted) l.label = LINK_SHORT_LABEL[l.kind] || l.label || l.kind;
  return sorted;
}
// 最新情報の表示選別（§1 決定の表示形式）: 頭 2 件 ＋ 最新譜 1 件だけを表示する。
// 最新譜は kind: "新曲" の先頭（リストは新しい順の前提）。頭 2 件に最新譜が
// 含まれていれば表示は 2 件のまま。残りは件数だけ返し、送り先リンクは
// 取得元の決定後に renderNews 側で繋ぐ。
function selectNewsToShow(items) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  const shown = [];
  const push = (it) => { if (it && !shown.includes(it)) shown.push(it); };
  list.slice(0, 2).forEach(push);
  push(list.find((it) => it.kind === "新曲"));
  return { shown, rest: list.length - shown.length };
}
// __ARTIST_RESOLVE_END__

// ---------- 最新情報（器＋NEW バッジ） ----------
// items: [{kind: "新曲"|"新商品"|"ライブ", title, date, url, isNew}]
// isNew の項目には行内バッジを付け、1件でもあれば見出し横のバッジも出す。
// 表示形式（§1 決定）: 頭 2 件＋最新譜 1 件（selectNewsToShow）だけを出し、
// 残りは「ほか N 件」の行にする。送り先は取得元の決定後に opts.moreUrl で渡す。
// 取得元の本実装は将来課題で、現行は renderNews([])（準備中表示）だけが呼ばれる。
const NEWS_KIND_KEYS = {
  "新曲": "artist.news.kind.release",
  "新商品": "artist.news.kind.goods",
  "ライブ": "artist.news.kind.live",
};
function renderNewsRow(it) {
  const row = document.createElement("div");
  row.className = "ArtistPanel__newsRow";
  const kind = document.createElement("span");
  kind.className = "ArtistPanel__newsKind";
  // kind は取得元側の分類値（"新曲" 等の日本語固定値）なので、表示時に訳す
  const kindKey = NEWS_KIND_KEYS[it.kind];
  kind.textContent = kindKey ? t(kindKey) : (it.kind || t("artist.news.kind.fallback"));
  row.appendChild(kind);
  if (it.date) {
    const date = document.createElement("span");
    date.className = "ArtistPanel__newsDate";
    date.textContent = fmtDate(it.date);
    row.appendChild(date);
  }
  const title = document.createElement("span");
  title.className = "ArtistPanel__newsTitle";
  if (it.url) {
    const a = document.createElement("a");
    a.href = it.url; a.target = "_blank"; a.rel = "noopener";
    a.textContent = it.title || "";
    title.appendChild(a);
  } else {
    title.textContent = it.title || "";
  }
  row.appendChild(title);
  if (it.isNew) {
    const b = document.createElement("span");
    b.className = "ArtistPanel__badge";
    b.textContent = t("artist.badgeNew");
    row.appendChild(b);
  }
  return row;
}
function renderNewsMore(rest, opts) {
  const more = document.createElement("div");
  more.className = "ArtistPanel__newsMore";
  const moreUrl = opts && opts.moreUrl;
  if (moreUrl) {
    const a = document.createElement("a");
    a.href = moreUrl; a.target = "_blank"; a.rel = "noopener";
    a.textContent = t("artist.news.more", { count: rest });
    more.appendChild(a);
  } else {
    more.textContent = t("artist.news.more", { count: rest });
  }
  return more;
}
function renderNews(items, opts) {
  const box = pane.querySelector("[data-news]");
  const badge = pane.querySelector("[data-news-badge]");
  box.innerHTML = "";
  const list = Array.isArray(items) ? items : [];
  badge.hidden = !list.some((it) => it && it.isNew);
  if (!list.length) {
    box.appendChild(note(t("artist.news.empty")));
    return;
  }
  const sel = selectNewsToShow(list);
  for (const it of sel.shown) box.appendChild(renderNewsRow(it));
  if (sel.rest > 0) box.appendChild(renderNewsMore(sel.rest, opts));
}

// ---------- MusicBrainz 経由のアーティスト同定（第一候補） ----------
// artist 検索 → 候補を同定 → url-rels から Wikidata ID と公式リンクを得る。
// レート制限（1req/s）に配慮し、リクエスト間隔を空ける（order.js の曲順取得と同じ流儀）。
async function resolveViaMusicBrainz(artist) {
  const q = encodeURIComponent(`artist:"${escMbQuery(artist)}"`);
  const r = await fetch(`https://musicbrainz.org/ws/2/artist/?query=${q}&fmt=json&limit=5`);
  if (!r.ok) return null;
  const j = await r.json();
  const hit = pickMbArtist(j && j.artists, artist);
  if (!hit || !hit.id) return null;
  await sleepMs(1100);
  const rr = await fetch(`https://musicbrainz.org/ws/2/artist/${hit.id}?inc=url-rels&fmt=json`);
  if (!rr.ok) return { mbid: hit.id, qid: null, links: [] };
  const rj = await rr.json();
  const parsed = parseMbRelations(rj && rj.relations);
  return { mbid: hit.id, qid: parsed.qid, links: parsed.links };
}

// ---------- プロフィール（Wikipedia 要約） ----------
function pageToHit(lang, p) {
  if (!p || p.missing !== undefined) return null;
  return {
    title: p.title,
    extract: p.extract || "",
    thumb: (p.thumbnail && p.thumbnail.source) || null,
    url: p.fullurl || `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(p.title)}`,
    qid: (p.pageprops && p.pageprops.wikibase_item) || null,
    pageprops: p.pageprops || null,
  };
}
async function wikiQuery(lang, q) {
  const u = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=1&prop=pageprops|extracts|pageimages|info&exintro&explaintext&pithumbsize=320&inprop=url&format=json&origin=*`;
  const r = await fetch(u);
  if (!r.ok) return null;
  const j = await r.json();
  const pages = j && j.query && j.query.pages;
  if (!pages) return null;
  return pageToHit(lang, Object.values(pages)[0]);
}
async function wikiByTitle(lang, title) {
  const u = `https://${lang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(title)}&prop=pageprops|extracts|pageimages|info&exintro&explaintext&pithumbsize=320&inprop=url&format=json&origin=*`;
  const r = await fetch(u);
  if (!r.ok) return null;
  const j = await r.json();
  const pages = j && j.query && j.query.pages;
  if (!pages) return null;
  return pageToHit(lang, Object.values(pages)[0]);
}
async function wikiPageLinks(lang, title) {
  const u = `https://${lang}.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(title)}&prop=links&plnamespace=0&pllimit=max&format=json&origin=*`;
  const r = await fetch(u);
  if (!r.ok) return [];
  const j = await r.json();
  const pages = j && j.query && j.query.pages;
  if (!pages) return [];
  const p = Object.values(pages)[0];
  return ((p && p.links) || []).map((l) => l.title);
}
// ヒットが曖昧さ回避ページなら、その中の音楽関連エントリを辿って記事を取り直す。
// 辿り先が無い・辿り先も曖昧さ回避なら、そのヒットは無かったことにする（null）。
async function resolveDab(lang, hit, artist) {
  if (!isDabPage(hit)) return hit;
  const titles = await wikiPageLinks(lang, hit.title).catch((e) => { logError(t("artist.error.dabLinks"), e); return []; });
  const next = pickDabMusicTitle(titles, artist, hit.title);
  if (!next) return null;
  const p2 = await wikiByTitle(lang, next).catch((e) => { logError(t("artist.error.dabResolve"), e); return null; });
  if (!p2 || isDabPage(p2)) return null;
  return p2;
}
async function findWiki(artist, album) {
  // コンテンツ言語は UI 言語に追随し、無ければ en → ja の順にフォールバックする
  const langs = wikiLangOrder(getLocale());
  const tries = [];
  if (artist) for (const lang of langs) tries.push([lang, artist]);
  if (artist && album) for (const lang of langs) tries.push([lang, `${artist} ${album}`]);
  for (const [lang, q] of tries) {
    try {
      const hit = await wikiQuery(lang, q);
      if (hit) {
        const resolved = await resolveDab(lang, hit, artist);
        if (resolved) return resolved;
      }
    } catch (e) { logError(t("artist.error.wikiSearch"), e); }
  }
  return null;
}
// 同定済みの Wikidata エンティティから、その Wikipedia 記事（サイトリンク）を引く。
// 名前検索を経ないので、同名の一般語や曖昧さ回避に引っ張られない。
async function wikiFromQid(qid) {
  const u = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=sitelinks&format=json&origin=*`;
  const r = await fetch(u);
  if (!r.ok) return null;
  const j = await r.json();
  const ent = j && j.entities && j.entities[qid];
  const sl = (ent && ent.sitelinks) || {};
  // サイトリンクも UI 言語 → en → ja の順（zh は zhwiki）
  for (const lang of wikiLangOrder(getLocale())) {
    const key = lang + "wiki";
    if (sl[key] && sl[key].title) {
      const hit = await wikiByTitle(lang, sl[key].title).catch((e) => { logError(t("artist.error.wikiSitelink"), e); return null; });
      if (hit && !isDabPage(hit)) return hit;
    }
  }
  return null;
}
function renderProfile(hit) {
  const box = pane.querySelector("[data-profile]");
  box.innerHTML = "";
  if (!hit) {
    box.appendChild(note(t("artist.profile.notFound")));
    return;
  }
  if (hit.thumb) {
    const img = document.createElement("img");
    img.className = "ArtistPanel__thumb";
    img.src = hit.thumb; img.alt = "";
    box.appendChild(img);
  }
  // 記事タイトルは出さない: Wikipedia の記事見出しはアーティスト名そのもの
  // （またはその言語版）で、パネル上部の現在曲表示と重複するため（§1 決定）。
  // 全文へのリンクはリンクグリッドの Wikipedia スロット（A tier）が担う。
  if (hit.extract) {
    const ex = document.createElement("div");
    ex.className = "ArtistPanel__extract";
    ex.textContent = hit.extract.length > 600 ? hit.extract.slice(0, 600) + "…" : hit.extract;
    box.appendChild(ex);
  }
  const clear = document.createElement("div");
  clear.style.clear = "both";
  box.appendChild(clear);
}

// ---------- 公式リンク（Wikidata） ----------
async function findQidByName(artist) {
  for (const lang of wikiLangOrder(getLocale())) {
    try {
      const u = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(artist)}&language=${lang}&limit=1&format=json&origin=*`;
      const r = await fetch(u);
      if (!r.ok) continue;
      const j = await r.json();
      if (j && j.search && j.search[0] && j.search[0].id) return j.search[0].id;
    } catch (e) { logError(t("artist.error.wikidataSearch"), e); }
  }
  return null;
}
async function wikidataLinks(qid) {
  const out = [];
  if (!qid) return out;
  const u = `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=claims&format=json&origin=*`;
  const r = await fetch(u);
  if (!r.ok) return out;
  const j = await r.json();
  const ent = j && j.entities && j.entities[qid];
  const claims = (ent && ent.claims) || {};
  const firstVal = (prop) => {
    const c = claims[prop];
    if (!c || !c.length) return null;
    const v = c[0].mainsnak && c[0].mainsnak.datavalue && c[0].mainsnak.datavalue.value;
    return typeof v === "string" ? v : null;
  };
  const tw = firstVal("P2002"); // X（Twitter）のユーザ名
  if (tw) out.push({ kind: "x", label: "X", url: "https://x.com/" + tw.replace(/^@/, "") });
  const ig = firstVal("P2003"); // Instagram のユーザ名
  if (ig) out.push({ kind: "instagram", label: "Instagram", url: "https://www.instagram.com/" + ig.replace(/^@/, "") + "/" });
  const yt = firstVal("P2397"); // YouTube チャンネル ID
  if (yt) out.push({ kind: "youtube", label: "YouTube", url: "https://www.youtube.com/channel/" + yt });
  const web = firstVal("P856"); // 公式サイト
  if (web) out.push({ kind: "web", label: t("artist.link.web"), url: web });
  return out;
}
// リンクアイコン: 外部画像に依存しないインライン SVG（24x24、currentColor）。
// 各サービスの判別できるマーク／モノグラムを単色で描く。
function linkIconSvg(kind) {
  const open = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">';
  switch (kind) {
    case "bandcamp": // 斜めの帯（Bandcamp の "b" の旗形）
      return open + '<path d="M3.6 17.6 9.9 6.4h10.5l-6.3 11.2z" fill="currentColor"/></svg>';
    case "apple": // 音符
      return open + '<path d="M9 18.5V6l10-2v11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="6.5" cy="18.5" r="2.8" fill="currentColor"/><circle cx="16.5" cy="15.5" r="2.8" fill="currentColor"/></svg>';
    case "wikipedia": // セリフ体の W
      return open + '<text x="12" y="17.5" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor" font-family="Georgia, \'Times New Roman\', serif">W</text></svg>';
    case "youtube":
    case "ytmusic": // 丸角の枠＋再生三角
      return open + '<rect x="3" y="6" width="18" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.4 9.7v4.6l4.2-2.3z" fill="currentColor"/></svg>';
    case "x": // ✕ の字形
      return open + '<path d="M4.5 4.5l15 15M19.5 4.5l-15 15" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
    case "instagram": // 丸角の正方形＋レンズ
      return open + '<rect x="4" y="4" width="16" height="16" rx="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="16.9" cy="7.1" r="1.3" fill="currentColor"/></svg>';
    case "facebook": // f の字形
      return open + '<text x="12" y="18.5" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor">f</text></svg>';
    case "web": // 地球儀
      return open + '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.9 5.2 3.9 8.5s-1.3 6.1-3.9 8.5c-2.6-2.4-3.9-5.2-3.9-8.5s1.3-6.1 3.9-8.5z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    case "store": // 買い物袋
      return open + '<path d="M5.2 8h13.6l-1.1 11.2A1.8 1.8 0 0 1 15.9 21H8.1a1.8 1.8 0 0 1-1.8-1.8L5.2 8z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M9 10.5V6.8a3 3 0 0 1 6 0v3.7" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
    case "live": // チケット
      return open + '<path d="M4 9V7a1.5 1.5 0 0 1 1.5-1.5h13A1.5 1.5 0 0 1 20 7v2a2.5 2.5 0 0 0 0 5v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16v-2a2.5 2.5 0 0 0 0-5z" fill="none" stroke="currentColor" stroke-width="1.7"/><line x1="14" y1="7.5" x2="14" y2="16.5" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 2.2"/></svg>';
    case "soundcloud": // 雲
      return open + '<path d="M7.2 18.5a3.8 3.8 0 0 1-.5-7.55A5.6 5.6 0 0 1 17.6 9.6a4.4 4.4 0 0 1 1 8.65z" fill="currentColor" transform="translate(0.6 0.4)"/></svg>';
    default: // 汎用リンク
      return open + '<path d="M10.2 13.8a4 4 0 0 0 5.6 0l2.8-2.8a4 4 0 1 0-5.6-5.6l-1.4 1.4M13.8 10.2a4 4 0 0 0-5.6 0l-2.8 2.8a4 4 0 1 0 5.6 5.6l1.4-1.4" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
  }
}
// 短いリンク名のうち一般名詞（ストア / ライブ情報 / 公式サイト）は表示時に
// t() で差し替える。純粋関数ブロック側の LINK_SHORT_LABEL は日本語固定の
// まま（単体テスト対象のため t() を入れない）。サービス名は現行表記のまま。
const LINK_LABEL_KEYS = {
  store: "artist.link.store",
  live: "artist.link.live",
  web: "artist.link.web",
};
function displayLinkLabel(l) {
  const key = LINK_LABEL_KEYS[l.kind];
  return key ? t(key) : (l.label || l.kind);
}
function linkCell(l, artist) {
  const a = document.createElement("a");
  a.className = "ArtistPanel__linkCell" + (l.search ? " ArtistPanel__linkCell--search" : "");
  a.href = l.url; a.target = "_blank"; a.rel = "noopener";
  const labelText = displayLinkLabel(l);
  a.title = l.search ? t("artist.link.searchTitle", { label: labelText, artist }) : labelText;
  const icon = document.createElement("span");
  icon.className = "ArtistPanel__linkIcon";
  icon.innerHTML = linkIconSvg(l.kind); // アイコンは自前の固定文字列のみ（外部データは入れない）
  a.appendChild(icon);
  const label = document.createElement("span");
  label.className = "ArtistPanel__linkLabel";
  label.textContent = labelText;
  a.appendChild(label);
  return a;
}
function renderLinks(links, artist) {
  const box = pane.querySelector("[data-links]");
  box.innerHTML = "";
  if (!links || !links.length) {
    box.appendChild(note(t("artist.links.notFound")));
    return;
  }
  const grid = document.createElement("div");
  grid.className = "ArtistPanel__linkGrid";
  for (const l of links) grid.appendChild(linkCell(l, artist));
  box.appendChild(grid);
}

// ---------- インタビュー（リンク集の器） ----------
// 厳選リンクの蓄積は将来課題。当面は検索リンクを置く。
function renderInterviews(artist) {
  const box = pane.querySelector("[data-interviews]");
  box.innerHTML = "";
  if (!artist) {
    box.appendChild(note(t("artist.interviews.noArtist")));
    return;
  }
  box.appendChild(linkRow(t("artist.interviews.searchArticles"), "https://www.google.com/search?q=" + encodeURIComponent(artist + " " + t("artist.interviews.queryWord"))));
  box.appendChild(linkRow(t("artist.interviews.searchVideos"), "https://www.youtube.com/results?search_query=" + encodeURIComponent(artist + " " + t("artist.interviews.queryWord"))));
  box.appendChild(note(t("artist.interviews.note")));
}

async function onShow(ctx) {
  renderPanelNow(pane, ctx);
  renderNews([]); // 取得元の本実装は将来課題。器と NEW バッジは renderNews 側にある
  const seq = ++loadSeq;
  const profileBox = pane.querySelector("[data-profile]");
  const linksBox = pane.querySelector("[data-links]");
  profileBox.innerHTML = ""; profileBox.appendChild(note(t("artist.loading")));
  linksBox.innerHTML = ""; linksBox.appendChild(note(t("artist.loading")));
  renderInterviews(ctx.artist || "");
  if (!ctx.artist) {
    renderProfile(null);
    renderLinks([], "");
    return;
  }
  // 同定は MusicBrainz が第一候補。QID が得られればプロフィールはサイトリンク経由で引く。
  const mb = await resolveViaMusicBrainz(ctx.artist).catch((e) => { logError(t("artist.error.musicbrainzResolve"), e); return null; });
  if (seq !== loadSeq) return; // 開き直されていたら古い結果は捨てる
  let qid = mb && mb.qid;
  let hit = null;
  if (qid) hit = await wikiFromQid(qid).catch((e) => { logError(t("artist.error.wikiSitelink"), e); return null; });
  if (seq !== loadSeq) return;
  if (!hit) hit = await findWiki(ctx.artist, ctx.album).catch((e) => { logError(t("artist.error.fetch"), e); return null; });
  if (seq !== loadSeq) return;
  renderProfile(hit);
  if (!qid && hit && hit.qid) qid = hit.qid;
  if (!qid) qid = await findQidByName(ctx.artist).catch((e) => { logError(t("artist.error.wikidataSearch"), e); return null; });
  if (seq !== loadSeq) return;
  const wdLinks = qid
    ? await wikidataLinks(qid).catch((e) => { logError(t("artist.error.wikidataFetch"), e); return []; })
    : [];
  if (seq !== loadSeq) return;
  let links = mergeLinks(wdLinks, mb ? mb.links : []);
  // Wikipedia は A tier のリンクとしてグリッドに含める（プロフィール側の
  // 「Wikipedia で開く」は重複になるため廃止し、こちらに一本化した）。
  if (hit) links = mergeLinks(links, [{ kind: "wikipedia", label: "Wikipedia", url: hit.url }]);
  renderLinks(buildPanelLinks(links, ctx.artist), ctx.artist);
}

registerSidePanel("artist", { onShow });
