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
import { resolveArtistLinks, findMbidViaWikidata, fetchAppleArtistEnglishName, chooseMbArtist } from "../../common/resolver.js";
import { kvGet, kvSet } from "../../common/db.js";
import { linkIconSvg } from "../../common/link-icon.js";
import { findOfficialStore } from "../../common/official-store.js";
import { KV_KEY_PREFIX } from "../../common/state.js";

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
  const exact = artists.filter((a) => a && (normArtistName(a.name) === want
    || (Array.isArray(a.aliases) && a.aliases.some((al) => normArtistName(al && al.name) === want))));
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
    } else if (r.type === "social network" || r.type === "streaming" || r.type === "free streaming") {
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
      } else if (host === "open.spotify.com") {
        push("spotify", "Spotify", url);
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
// 名前検索で拾った Wikipedia 記事が音楽アーティストのものか。
// 同名の会社・ソフトウェア等の記事（例: スイスのソフトウェア会社 Bitplane）を
// プロフィールに出さないため、タイトル＋冒頭に音楽関連語がある場合のみ採用する。
// MB url-rels / Wikidata qid 経由で辿れた記事にはこの判定をかけない（同定済みのため）。
const MUSIC_PROFILE_WORDS = [
  "musician", "band", "singer", "songwriter", "composer", "rapper", "vocalist",
  "musical project", "musical group", "musical duo", "recording artist", "disc jockey",
  "ミュージシャン", "バンド", "歌手", "音楽家", "作曲家", "作詞家", "シンガー",
  "ラッパー", "同人音楽", "音楽プロジェクト", "音楽グループ", "音楽ユニット",
  "ボーカリスト", "デュオ", "アイドルグループ",
  "músico", "cantante", "compositor", "rapero", "grupo musical",
  "음악가", "가수", "밴드", "작곡가", "싱어송라이터",
  "音乐家", "歌手", "乐队", "作曲家", "音乐组合",
];
function isMusicProfile(hit) {
  if (!hit) return false;
  const text = ((hit.title || "") + " " + (hit.extract || "")).toLowerCase();
  return MUSIC_PROFILE_WORDS.some((w) => /^[a-z ]+$/.test(w)
    ? new RegExp("\\b" + w.replace(/ /g, "\\s+") + "\\b").test(text)
    : text.includes(w));
}
// MB url-rels の Wikipedia URL から言語と記事タイトルを取り出す。
function parseWikiUrl(url) {
  const m = String(url || "").match(/^https?:\/\/([a-z-]+)\.wikipedia\.org\/wiki\/(.+)$/);
  if (!m) return null;
  try { return { lang: m[1], title: decodeURIComponent(m[2]).replace(/_/g, " ") }; }
  catch (e) { return { lang: m[1], title: m[2].replace(/_/g, " ") }; }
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
  bandcamp: 0, store: 0, musicbrainz: 0, discogs: 0, live: 0,
  youtube: 1, spotify: 1, apple: 1, ytmusic: 1,
  x: 2, instagram: 2, web: 2, facebook: 2, soundcloud: 2,
};
const LINK_ORDER = {
  bandcamp: 0, store: 1, musicbrainz: 2, discogs: 3, live: 4,
  youtube: 0, spotify: 1, apple: 2, ytmusic: 3,
  x: 0, instagram: 1, web: 2, facebook: 3, soundcloud: 4,
};
function linkTierOf(kind) {
  const t = LINK_TIER[kind];
  return t === undefined ? 2 : t;
}
// アイコングリッド表示用の短いサービス名（kind ごとに固定）。
// 解決元の label（「X（公式）」等）は行リスト時代の文言なので、ここで差し替える。
const LINK_SHORT_LABEL = {
  store: "ストア", bandcamp: "Bandcamp", live: "ライブ情報",
  musicbrainz: "MusicBrainz", discogs: "Discogs", spotify: "Spotify",
  apple: "Apple Music", youtube: "YouTube", ytmusic: "YouTube Music",
  x: "X", instagram: "Instagram", facebook: "Facebook", soundcloud: "SoundCloud",
  web: "公式サイト",
};
// 必須枠（Bandcamp / Apple Music / Spotify）の公式リンクが無い場合の検索リンク。
// Bandcamp の検索はアーティスト名で引ける。Apple Music は term クエリ形式の検索 URL。
function bandcampSearchUrl(artist) {
  return "https://bandcamp.com/search?q=" + encodeURIComponent(artist || "");
}
function appleMusicSearchUrl(artist) {
  return "https://music.apple.com/search?term=" + encodeURIComponent(artist || "");
}
// Spotify も実リンク（Wikidata P1902 / MB streaming）が無いアーティストが
// 多い（Bitplane / Yugen Blakrok 等）ため、検索補完で必ず出す。
function spotifySearchUrl(artist) {
  return "https://open.spotify.com/search/" + encodeURIComponent(artist || "");
}
// YouTube も公式チャンネルが Wikidata/MB に無い場合が多い（Bitplane等）
// ため、検索補完で必ず出す（v103）。
function youtubeSearchUrl(artist) {
  return "https://www.youtube.com/results?search_query=" + encodeURIComponent(artist || "");
}
// 解決済みリンク群をパネル表示用に整える:
//   1. kind で重複排除（先勝ち。呼び出し側で Wikidata → MusicBrainz の順に正）
//   2. Bandcamp / Apple Music / Spotify / YouTube の必須枠: 公式が無ければ検索リンクで補う（search: true）
//   3. ティア順に安定ソート（同ティア内は入力順を維持）
//   4. 表示ラベルを短いサービス名に差し替える
function buildPanelLinks(links, artist) {
  const out = [];
  const kinds = new Set();
  for (const l of (links || [])) {
    if (!l || !l.kind || !l.url || l.kind === "wikipedia" || kinds.has(l.kind)) continue; // Wikipedia は Profile の READ MORE へ
    kinds.add(l.kind);
    out.push({ kind: l.kind, label: l.label, url: l.url });
  }
  if (artist) {
    if (!kinds.has("bandcamp")) out.push({ kind: "bandcamp", label: "Bandcamp", url: bandcampSearchUrl(artist), search: true });
    if (!kinds.has("apple")) out.push({ kind: "apple", label: "Apple Music", url: appleMusicSearchUrl(artist), search: true });
    if (!kinds.has("spotify")) out.push({ kind: "spotify", label: "Spotify", url: spotifySearchUrl(artist), search: true });
    if (!kinds.has("youtube")) out.push({ kind: "youtube", label: "YouTube", url: youtubeSearchUrl(artist), search: true });
  }
  const sorted = out
    .map((l, i) => [linkTierOf(l.kind), LINK_ORDER[l.kind] ?? 9, i, l])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]))
    .map((t) => t[3]);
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
// 503/429（MB 混雑）は 1.5 秒待って最大2回リトライする
async function mbFetchRetry(url) {
  for (let attempt = 0; attempt <= 2; attempt++) {
    if (attempt) await sleepMs(1500);
    const r = await fetch(url);
    if (r.status === 503 || r.status === 429) continue;
    return r;
  }
  return null;
}
const ARTIST_MB_CACHE_MS = 30 * 24 * 3600 * 1000;
async function resolveViaMusicBrainz(artist, appleArtistId, album) {
  const cacheKey = KV_KEY_PREFIX.artistMb + normArtistName(artist);
  try {
    const cached = await kvGet(cacheKey);
    if (cached && cached.at && Date.now() - cached.at < ARTIST_MB_CACHE_MS && cached.mbid) {
      return { mbid: cached.mbid, qid: cached.qid || null, links: cached.links || [], name: cached.name || null };
    }
  } catch (e) { /* キャッシュが読めなくても解決は続ける */ }
  let searchName = artist;
  if (appleArtistId) {
    const en = await fetchAppleArtistEnglishName(appleArtistId);
    if (en) searchName = en;
  }
  const q = encodeURIComponent(`(artist:"${escMbQuery(searchName)}" OR alias:"${escMbQuery(searchName)}")`); // カタカナ表記（ビョーク等）は alias 側にある
  const r = await mbFetchRetry(`https://musicbrainz.org/ws/2/artist/?query=${q}&fmt=json&limit=5`);
  if (!r || !r.ok) return null;
  const j = await r.json();
  const chosen = await chooseMbArtist(j && j.artists, searchName, { album });
  let hit = chosen ? chosen.artist : null;
  let chosenRelations = chosen ? chosen.relations : null;
  if (!hit || !hit.id) {
    const fb = await findMbidViaWikidata(artist);
    if (fb && fb.mbid) hit = { id: fb.mbid, name: fb.name || null };
    else if (fb && fb.name && fb.name !== artist) {
      await sleepMs(1100);
      const q2 = encodeURIComponent(`artist:"${escMbQuery(fb.name)}"`);
      const r2 = await mbFetchRetry(`https://musicbrainz.org/ws/2/artist/?query=${q2}&fmt=json&limit=5`);
      if (r2 && r2.ok) {
        const c2 = await chooseMbArtist((await r2.json()).artists, fb.name, { album });
        hit = c2 ? c2.artist : null;
        chosenRelations = c2 ? c2.relations : null;
      }
    }
  }
  if (!hit || !hit.id) return null;
  const name = hit.name || null;
  let relations = chosenRelations;
  if (!relations) {
    await sleepMs(1100);
    const rr = await mbFetchRetry(`https://musicbrainz.org/ws/2/artist/${hit.id}?inc=url-rels&fmt=json`);
    if (!rr || !rr.ok) return { mbid: hit.id, qid: null, links: [], name };
    const rj = await rr.json();
    relations = rj && rj.relations;
  }
  const parsed = parseMbRelations(relations);
  const result = { mbid: hit.id, qid: parsed.qid, links: parsed.links, name };
  try { await kvSet(cacheKey, { ...result, at: Date.now() }); } catch (e) { /* キャッシュ失敗は不問 */ }
  return result;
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
        // アルバム記事をアーティストのプロフィールとして出さない
        if (resolved && album && normArtistName(resolved.title) === normArtistName(album)) continue;
        // 同名の会社・ソフトウェア等の記事は不採用（音楽関連語のある記事のみ）
        if (resolved && isMusicProfile(resolved)) return resolved;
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
  if (hit.url) {
    const more = document.createElement("a");
    more.className = "ArtistPanel__readMore";
    more.href = hit.url; more.target = "_blank"; more.rel = "noopener";
    more.textContent = "READ MORE";
    box.appendChild(more);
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
// MB url-rels に wikidata リンクが無いアーティスト（Bitplane / Yugen
// Blakrok 等、relations 自体が空）でも、Wikidata 側に P434（MusicBrainz
// ID）が登録されていれば mbid から逆引きできる。これが無いと qid が
// 取れず、P1902（Spotify）等の Wikidata リンク経路に入れない。
async function findQidByMbid(mbid) {
  if (!mbid) return null;
  try {
    const u = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent("haswbstatement:P434=" + mbid)}&format=json&origin=*`;
    const r = await fetch(u);
    if (!r.ok) return null;
    const j = await r.json();
    const hit = j && j.query && j.query.search && j.query.search[0];
    return hit && /^Q\d+$/.test(hit.title || "") ? hit.title : null;
  } catch (e) { return null; }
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
  const sp = firstVal("P1902"); // Spotify アーティスト ID
  if (sp) out.push({ kind: "spotify", label: "Spotify", url: "https://open.spotify.com/artist/" + sp });
  const mbid = firstVal("P434"); // MusicBrainz アーティスト ID
  if (mbid) out.push({ kind: "musicbrainz", label: "MusicBrainz", url: "https://musicbrainz.org/artist/" + mbid });
  const am = firstVal("P2850"); // Apple Music アーティスト ID
  if (am) out.push({ kind: "apple", label: "Apple Music", url: "https://music.apple.com/artist/" + am });
  const bc = firstVal("P3283"); // Bandcamp アーティスト ID
  if (bc) out.push({ kind: "bandcamp", label: "Bandcamp", url: "https://" + bc + ".bandcamp.com/" });
  const web = firstVal("P856"); // 公式サイト
  if (web) out.push({ kind: "web", label: t("artist.link.web"), url: web });
  return out;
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


async function onShow(ctx) {
  renderPanelNow(pane, ctx);
  renderNews([]); // 取得元の本実装は将来課題。器と NEW バッジは renderNews 側にある
  const seq = ++loadSeq;
  const profileBox = pane.querySelector("[data-profile]");
  const linksBox = pane.querySelector("[data-links]");
  profileBox.innerHTML = ""; profileBox.appendChild(note(t("artist.loading")));
  linksBox.innerHTML = ""; linksBox.appendChild(note(t("artist.loading")));
  if (!ctx.artist) {
    renderProfile(null);
    renderLinks([], "");
    return;
  }
  // 同定は MusicBrainz が第一候補。QID が得られればプロフィールはサイトリンク経由で引く。
  const mb = await resolveViaMusicBrainz(ctx.artist, ctx.appleArtistId, ctx.album).catch((e) => { logError(t("artist.error.musicbrainzResolve"), e); return null; });
  if (seq !== loadSeq) return; // 開き直されていたら古い結果は捨てる
  if (mb && mb.name) renderPanelNow(pane, { ...ctx, artist: mb.name }); // ヘッダーは正式名
  let qid = mb && mb.qid;
  let hit = null;
  if (qid) hit = await wikiFromQid(qid).catch((e) => { logError(t("artist.error.wikiSitelink"), e); return null; });
  if (seq !== loadSeq) return;
  // MB url-rels の Wikipedia リンクも同定済み経路として名前検索より優先する
  if (!hit && mb) {
    const wikiLink = (mb.links || []).find((l) => l.kind === "wikipedia");
    const parsed = wikiLink && parseWikiUrl(wikiLink.url);
    if (parsed) hit = await wikiByTitle(parsed.lang, parsed.title).catch((e) => { logError(t("artist.error.wikiSitelink"), e); return null; });
    if (hit && isDabPage(hit)) hit = null;
    if (seq !== loadSeq) return;
  }
  // MB 正式名（Björk 等）があればそれで引く。カタカナ名＋アルバム名検索は
  // アルバム記事（Greatest Hits 等）に落ちるため使わない
  if (!hit) hit = await findWiki((mb && mb.name) || ctx.artist, ctx.album).catch((e) => { logError(t("artist.error.fetch"), e); return null; });
  if (seq !== loadSeq) return;
  renderProfile(hit);
  if (!qid && hit && hit.qid) qid = hit.qid;
  // MB 同定済みなのに qid が無い場合、名前検索の qid は同名の別物（会社等）を
  // 掴む危険があるので使わない。MB 未同定のときだけ名前検索に落とす
  if (!qid && mb && mb.mbid) qid = await findQidByMbid(mb.mbid);
  if (seq !== loadSeq) return;
  if (!qid && !mb) qid = await findQidByName(ctx.artist).catch((e) => { logError(t("artist.error.wikidataSearch"), e); return null; });
  if (seq !== loadSeq) return;
  const wdLinks = qid
    ? await wikidataLinks(qid).catch((e) => { logError(t("artist.error.wikidataFetch"), e); return []; })
    : [];
  if (seq !== loadSeq) return;
  let links = mergeLinks(wdLinks, mb ? mb.links : []);
  if (mb && mb.mbid) links = mergeLinks(links, [{ kind: "musicbrainz", label: "MusicBrainz", url: "https://musicbrainz.org/artist/" + mb.mbid }]);
  const linkArtist = (mb && mb.name) || ctx.artist;
  let currentLinks = links;
  const addLink = (link) => {
    currentLinks = mergeLinks(currentLinks, [link]);
    renderLinks(buildPanelLinks(currentLinks, linkArtist), linkArtist);
  };
  renderLinks(buildPanelLinks(currentLinks, linkArtist), linkArtist);
  // Discogs は resolver で非同期に探して後から足す（表示を待たせない）
  resolveArtistLinks(ctx.artist, { appleArtistId: ctx.appleArtistId, album: ctx.album }).then((r) => {
    if (seq !== loadSeq || !r || !r.discogsId) return;
    addLink({ kind: "discogs", label: "Discogs", url: "https://www.discogs.com/artist/" + r.discogsId });
  }).catch(() => {});
  // 公式ストア（本人の売り場）を積極探索して後から足す
  if (!currentLinks.some((l) => l.kind === "store")) {
    const web = (currentLinks.find((l) => l.kind === "web") || {}).url || "";
    findOfficialStore(linkArtist, web).then((url) => {
      if (seq !== loadSeq || !url) return;
      addLink({ kind: "store", label: "ストア", url });
    }).catch(() => {});
  }
}

registerSidePanel("artist", { onShow });
