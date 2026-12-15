// Bitplane Robot I — 【共通】曲順（トラック順）の決定と外部DBからの取得・記憶
import { S, KV_KEY_PREFIX } from "./state.js";
import { logError, sleepMs, $, MB_REQUEST_INTERVAL_MS, escMbQuery } from "./util.js";
import { kvGet, kvSet } from "./db.js";
import { t } from "./i18n.js";

// 曲順確定後のトラックリスト再描画は control ページが登録するフック経由
// （common → pages の逆依存を作らないため。未登録なら何もしない）
let tracklistRenderHook = null;
export function setTracklistRenderHook(fn) { tracklistRenderHook = fn; }

// ---------- 【共通】曲順（トラック順）の決定： 純粋関数ブロック（Node テスト対象） ----------
// 優先順: (a) タグのディスク番号→トラック番号 (b) 外部DBのトラックリストと曲名照合 (c) 従来順
// タイトル正規化: 大文字小文字・記号・末尾の括弧書き・feat. 表記・ファイル名先頭の曲番号を吸収する
function normTitle(s) {
  if (!s) return "";
  let t = String(s).toLowerCase();
  t = t.replace(/^\s*\d{1,3}[\s.\-_：:）)]+/, ""); // 先頭の「01 - 」「01.」等の曲番号プレフィックス
  t = t.replace(/[（(【\[][^）)】\]]*[)）】\]]/g, " "); // 括弧書き（バージョン表記等）を除去
  t = t.replace(/\s+(feat\.?|ft\.?|featuring)\s+.*$/, " "); // feat. 以降を除去
  t = t.replace(/[^\p{L}\p{N}]+/gu, " "); // 記号類は空白に
  return t.replace(/\s+/g, " ").trim();
}
// 照合キー: 空白の有無の揺れも吸収するため、空白を詰めた形で引く
function squeezeTitle(s) { return normTitle(s).replace(/\s+/g, ""); }
// 従来順（タグ順）: ディスク番号 → トラック番号 → ファイル名
function cmpTagOrder(a, b) {
  return (a.discNo || 0) - (b.discNo || 0)
    || (a.trackNo || 999) - (b.trackNo || 999)
    || String(a.name || "").localeCompare(String(b.name || ""), "ja");
}
// タグだけで曲順が決まると言える条件: 全曲にトラック番号があり、(disc, trackNo) が重複しない。
// 全曲同じ番号のような壊れたタグは「決まらない」扱いにして DB 照合へ回す。
function tagsDetermineOrder(tracks) {
  if (!tracks.length) return false;
  const seen = new Set();
  for (const tr of tracks) {
    if (!(tr.trackNo > 0)) return false;
    const k = (tr.discNo || 0) + ":" + tr.trackNo;
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}
// DB の曲順メモリ（{byKey, byTitle}）から1曲の位置を引く。byTitle のキーは squeezeTitle 済み。
function dbPosOf(mem, tr) {
  if (!mem) return Infinity;
  if (tr.key && mem.byKey.has(tr.key)) return mem.byKey.get(tr.key);
  const t1 = squeezeTitle(tr.title);
  if (t1 && mem.byTitle.has(t1)) return mem.byTitle.get(t1);
  const t2 = squeezeTitle(String(tr.name || "").replace(/\.[^.]+$/, ""));
  if (t2 && mem.byTitle.has(t2)) return mem.byTitle.get(t2);
  return Infinity;
}
// DB トラックリスト [{title, disc, no}] とローカル曲群から、曲順メモリを組み立てる。
// 位置は disc * 1000 + no（no が無い DB 項目はリスト内の連番で代替）。
function buildOrderMemory(tracks, dbTracks) {
  const byTitle = new Map();
  dbTracks.forEach((dt, idx) => {
    const pos = (dt.disc || 1) * 1000 + (dt.no || idx + 1);
    const k = squeezeTitle(dt.title);
    if (k && !byTitle.has(k)) byTitle.set(k, pos);
  });
  const byKey = new Map();
  let matched = 0;
  for (const tr of tracks) {
    const p = dbPosOf({ byKey: new Map(), byTitle }, tr);
    if (p !== Infinity) { byKey.set(tr.key, p); matched++; }
  }
  return { byKey, byTitle, matched };
}
// tracks をインプレースで並べ替える。返り値: "tag" | "db" | null（未確定＝従来順の仮並び）
function resolveTrackOrder(tracks, mem) {
  if (tagsDetermineOrder(tracks)) { tracks.sort(cmpTagOrder); return "tag"; }
  if (mem) {
    tracks.sort((a, b) => {
      const pa = dbPosOf(mem, a), pb = dbPosOf(mem, b);
      if (pa !== pb) return pa - pb;
      return cmpTagOrder(a, b); // 照合できなかった曲は照合できた曲の後ろに、従来順で並ぶ
    });
    return "db";
  }
  tracks.sort(cmpTagOrder);
  return null;
}
// ---------- /曲順ブロック ----------

// ---------- 【共通】曲順の記憶（IndexedDB）と外部DBからの取得 ----------
// 一度DBから取った曲順は kv の "order:<albumKey>" に保存し、次回以降は取得し直さない。
// 「未取得」も at 付きで保存し、ORDER_NONE_TTL の間は再取得しない（DB側の収録が増えたら再試行する）。
const orderMemory = new Map(); // albumKey -> {byKey: Map, byTitle: Map, matched}
const ORDER_NONE_TTL = 30 * 24 * 3600 * 1000;
function serializeOrder(mem, source) {
  return { map: Object.fromEntries(mem.byKey), titles: Object.fromEntries(mem.byTitle), source, at: Date.now() };
}
function deserializeOrder(data) {
  if (!data || !data.map || !data.titles) return null;
  return { byKey: new Map(Object.entries(data.map)), byTitle: new Map(Object.entries(data.titles)), matched: Object.keys(data.map).length };
}
// アルバムオブジェクトへ曲順を適用する（タグ確定／記憶済みDB順／仮並び）。状態は al._orderState に残す。
function applyOrderToAlbum(al) {
  const st = resolveTrackOrder(al.tracks, orderMemory.get(al.key) || null);
  if (st) al._orderState = st;
  return st;
}
// アルバム群の構築直後に呼ぶ: kv に記憶済みの曲順（と新鮮な「未取得」）を先に読み込んでから適用する。
async function applyTrackOrders(list) {
  for (const al of list) {
    if (!orderMemory.has(al.key) && !tagsDetermineOrder(al.tracks)) {
      try {
        const saved = await kvGet(KV_KEY_PREFIX.order + al.key);
        if (saved && saved.none) {
          if (Date.now() - (saved.at || 0) < ORDER_NONE_TTL) al._orderFetch = "none";
        } else {
          const mem = deserializeOrder(saved);
          if (mem) orderMemory.set(al.key, mem);
        }
      } catch (e) { logError(t("order.savedLoadFailed"), e); }
    }
    applyOrderToAlbum(al);
  }
}
// 表示中のアルバムの曲順状態を、アルバム名の下に小さく出す
function updateOrderStatus() {
  const el = $("#orderStatus");
  if (!el) return;
  const al = S.currentAlbum;
  let txt = "";
  if (al && al.tracks.length > 1) { // S.source は検索選択であり再生ソースではない
    if (al._orderState === "tag" || al._orderState === "db") txt = "";
    else if (al._orderFetch === "none") txt = t("order.statusNone");
    else txt = t("order.statusFetching"); // 取得中、および取得開始直前の未確定もこちら
  }
  el.textContent = txt;
  el.hidden = !txt;
}
// 曲順状態表示は言語切替に追随させる
document.addEventListener("localechange", () => updateOrderStatus());
// iTunes: アルバム検索→ best match の collectionId で lookup し、曲一覧（disc/track 番号付き）を取る
// 【共通】iTunes 検索結果を、アーティスト/アルバム名の一致度でスコア付けして降順に並べる
// （曲順 DB 取得とジャケ候補取得で共用）
function scoreItunesResults(results, artist, album) {
  return (results || []).map((it) => {
    let s = 0;
    const cn = (it.collectionName || "").toLowerCase(), an = (it.artistName || "").toLowerCase();
    if (album && cn.includes(album.toLowerCase())) s += 2;
    if (artist && an.includes(artist.toLowerCase())) s += 1;
    return { it, s };
  }).sort((a, b) => b.s - a.s);
}
async function fetchItunesTracklist(al) {
  const artist = (al.artist || "").trim();
  const album = (al.title || "").trim();
  const term = encodeURIComponent([artist, album].filter(Boolean).join(" "));
  const r = await fetch(`https://itunes.apple.com/search?term=${term}&media=music&entity=album&limit=12`);
  if (!r.ok) return null;
  const j = await r.json();
  const scored = scoreItunesResults(j.results, artist, album)
    .map((x) => ({ ...x, diff: Math.abs((x.it.trackCount || 0) - al.tracks.length) }))
    .sort((a, b) => b.s - a.s || a.diff - b.diff);
  if (!scored.length || !scored[0].it.collectionId) return null;
  const lr = await fetch(`https://itunes.apple.com/lookup?id=${scored[0].it.collectionId}&entity=song&limit=300`);
  if (!lr.ok) return null;
  const lj = await lr.json();
  const tracks = (lj.results || [])
    .filter((x) => x.wrapperType === "track" && (!x.kind || x.kind === "song"))
    .map((x) => ({ title: x.trackName || "", disc: x.discNumber || 1, no: x.trackNumber || 0 }));
  tracks.sort((a, b) => (a.disc - b.disc) || (a.no - b.no));
  return tracks.length ? tracks : null;
}
// MusicBrainz: release-group 検索 → release → media/tracks（1req/s のレート制限に配慮して間隔を空ける）
async function fetchMbTracklist(al) {
  const artist = (al.artist || "").trim();
  const album = (al.title || "").trim();
  const q = encodeURIComponent(`releasegroup:"${escMbQuery(album)}" AND artist:"${escMbQuery(artist)}"`);
  const r = await fetch(`https://musicbrainz.org/ws/2/release-group/?query=${q}&fmt=json&limit=3`);
  if (!r.ok) return null;
  const j = await r.json();
  const rg = (j["release-groups"] || [])[0];
  if (!rg) return null;
  await sleepMs(MB_REQUEST_INTERVAL_MS);
  const rr = await fetch(`https://musicbrainz.org/ws/2/release-group/${rg.id}?inc=releases&fmt=json`);
  if (!rr.ok) return null;
  const rj = await rr.json();
  const releases = rj.releases || [];
  const rel = releases.find((x) => x.status === "Official") || releases[0];
  if (!rel) return null;
  await sleepMs(MB_REQUEST_INTERVAL_MS);
  const tr = await fetch(`https://musicbrainz.org/ws/2/release/${rel.id}?inc=recordings&fmt=json`);
  if (!tr.ok) return null;
  const tj = await tr.json();
  const tracks = [];
  for (const med of (tj.media || [])) {
    for (const t of (med.tracks || [])) {
      tracks.push({ title: t.title || (t.recording && t.recording.title) || "", disc: med.position || 1, no: t.position || parseInt(t.number, 10) || 0 });
    }
  }
  tracks.sort((a, b) => (a.disc - b.disc) || (a.no - b.no));
  return tracks.length ? tracks : null;
}
async function fetchDbTracklist(al) {
  const it = await fetchItunesTracklist(al).catch((e) => { logError(t("order.itunesFetchFailed"), e); return null; });
  if (it && it.length) return { source: "itunes", tracks: it };
  const mb = await fetchMbTracklist(al).catch((e) => { logError(t("order.mbFetchFailed"), e); return null; });
  if (mb && mb.length) return { source: "musicbrainz", tracks: mb };
  return null;
}
// 表示されたアルバムの曲順が未確定なら、外部DBへ取りに行く（セッション内で再試行しない）
async function ensureTrackOrder(al) {
  if (!al) return; // S.source（検索選択）で止めない。呼び出し側はローカル文脈のみ
  if (al.tracks.length < 2) { if (!al._orderState) al._orderState = "tag"; updateOrderStatus(); return; }
  if (al._orderState === "tag" || al._orderState === "db") { updateOrderStatus(); return; }
  if (al._orderFetch) { updateOrderStatus(); return; } // "fetching" / "none"（kv 由来含む）
  al._orderFetch = "fetching";
  updateOrderStatus();
  const markNone = async () => {
    al._orderFetch = "none";
    try { await kvSet(KV_KEY_PREFIX.order + al.key, { none: true, at: Date.now() }); } catch (e) { logError(t("order.memorySaveFailed"), e); }
  };
  try {
    const got = await fetchDbTracklist(al);
    if (got) {
      const mem = buildOrderMemory(al.tracks, got.tracks);
      if (mem.matched > 0) {
        orderMemory.set(al.key, mem);
        try { await kvSet(KV_KEY_PREFIX.order + al.key, serializeOrder(mem, got.source)); } catch (e) { logError(t("order.memorySaveFailed"), e); }
        // 再生中の曲の位置を保ったまま並べ替える
        const playKey = (S.currentAlbum === al && S.qIndex >= 0 && al.tracks[S.qIndex]) ? al.tracks[S.qIndex].key : null;
        applyOrderToAlbum(al);
        if (playKey) S.qIndex = al.tracks.findIndex((t) => t.key === playKey);
        al._orderFetch = "done";
      } else await markNone();
    } else await markNone();
  } catch (e) { logError(t("order.fetchFailed"), e); await markNone(); }
  if (S.currentAlbum === al && tracklistRenderHook) tracklistRenderHook();
  updateOrderStatus();
}

export { normTitle, squeezeTitle, cmpTagOrder, tagsDetermineOrder, dbPosOf, buildOrderMemory, resolveTrackOrder, serializeOrder, deserializeOrder };
export { applyTrackOrders, updateOrderStatus, scoreItunesResults, ensureTrackOrder };
