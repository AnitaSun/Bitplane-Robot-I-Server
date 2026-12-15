// Bitplane Robot I — 【モデル】Your Computer（ローカルフォルダ）
// フォルダ走査・タグキャッシュ・ギャップレス再生エンジンを持つ、ローカルソースのモデル。
// 再生デッキ（audio 要素×2）の所有者はこのモジュールで、アクティブ側は S.audio が指す。
import { S, STORAGE_KEYS, KV_KEY_PREFIX } from "../../../common/state.js";
import { $, logError, toast, setLibStatus, setSyncState, setPlayIcon, fmt } from "../../../common/util.js";
import { kvGet, kvSet, cacheGetAll, cachePutMany, cacheDeleteMany } from "../../../common/db.js";
import { applyTrackOrders, ensureTrackOrder } from "../../../common/order.js";
import { updateEmptyState } from "../../home/home.js";
import { trackArtUrl, albumArtUrl, ensureNetArt, updateArtControls, closeEmbed, refreshArtDisplay } from "../../overlay/overlay.js";
import { selectAlbum, renderTracklist } from "../../control/control.js";
import { stopYouTube, ytState } from "../youtube/youtube.js";
import { pauseApple, amState } from "../apple/apple.js";
import { t, fmtNum, getLocale } from "../../../common/i18n.js";

// ギャップレス再生: S.audio 要素を2つ持ち、再生中（アクティブ）と次の曲の先読み用（スタンバイ）を
// 交互に使う。従来コードが参照する `S.audio` は常にアクティブ側を指し、役割交代時に向き先を切り替える。
const decks = [new Audio(), new Audio()];
decks.forEach((d) => { d.preload = "auto"; });
S.audio = decks[0];
let activeDeck = 0; // decks[activeDeck] === S.audio
const deckState = [{ album: null, key: null, url: null }, { album: null, key: null, url: null }]; // 各デッキが読み込んでいる曲
let preloadSeq = 0; // 先読みの世代カウンタ（古い先読みの完了を捨てるため）
let mm = null; // music-metadata module (CDN, 読めなければファイル名で代替)

// ライブラリ状態テキストは生成関数ごと覚え、言語切替時に出し直す
let lastLibStatusFn = null;
function libStatusText(fn) { lastLibStatusFn = fn; setLibStatus(fn()); }
function onLocaleChangeRefreshLibStatus() { if (lastLibStatusFn) setLibStatus(lastLibStatusFn()); }
document.addEventListener("localechange", onLocaleChangeRefreshLibStatus);
// 「N アルバム / M 曲」（件数はロケールの桁区切り、en / es は複数形）
function albumTrackCounts(albums, tracks) {
  return t("local.albumCount", { count: albums, albums: fmtNum(albums) })
    + " / " + t("local.trackCount", { count: tracks, tracks: fmtNum(tracks) });
}


// __TAG_TEXT_BEGIN__
// タグ文字列の文字化け修復: ID3 の encoding=0（ISO-8859-1）で書かれた
// 日本語タグは、実体が Shift_JIS / EUC-JP / UTF-8 のバイト列であることが
// 多く、music-metadata が Latin-1 として読むと「□□□1□ç□Ä」のように化ける
// （0x80-0x9F が制御文字になり □ 表示になる）。Latin-1 として読まれた
// 文字列をバイト列に戻し、UTF-8 / Shift_JIS / EUC-JP で読み直して、
// 日本語らしく読めた場合だけ差し替える。既に日本語・韓国語・中国語を
// 含む文字列、Latin-1 の範囲を超える文字を含む文字列、欧文のアクセント
// 程度（Café / Björk 等）は触らない。
function fixTagText(s) {
  if (typeof s !== "string" || !s) return s;
  if (/[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(s)) return s;
  const bytes = new Uint8Array(s.length);
  let high = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) return s;
    bytes[i] = c;
    if (c >= 0x80) high++;
  }
  if (high < 2) return s;
  const score = (text) => {
    let sc = 0;
    for (const ch of text) {
      const c = ch.codePointAt(0);
      if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x4e00 && c <= 0x9fff)) sc += 3;
      else if (c === 0xfffd || (c >= 0x80 && c <= 0x9f)) sc -= 5;
      else if (c >= 0xa0 && c <= 0xff) sc -= 1;
    }
    return sc;
  };
  let best = null, bestScore = 0;
  for (const enc of ["utf-8", "shift_jis", "euc-jp"]) {
    let text;
    try { text = new TextDecoder(enc, { fatal: enc === "utf-8" }).decode(bytes); }
    catch (e) { continue; }
    const sc = score(text);
    if (sc > bestScore) { best = text; bestScore = sc; }
  }
  return best !== null && bestScore >= 3 ? best : s;
}
// __TAG_TEXT_END__

const AUDIO_EXT = /\.(mp3|flac|m4a|mp4|aac|ogg|opus|wav|aif|aiff)$/i;
async function walk(dir, path, out) {
  for await (const entry of dir.values()) {
    if (entry.kind === "file" && AUDIO_EXT.test(entry.name)) out.push({ handle: entry, dirHandle: dir, path });
    else if (entry.kind === "directory") { try { await walk(entry, path + "/" + entry.name, out); } catch (e) { logError(t("local.walkFailed", { path: path + "/" + entry.name }), e); } }
  }
}
async function loadMM() {
  if (mm !== null) return mm;
  try { mm = await import("https://cdn.jsdelivr.net/npm/music-metadata@11.12.3/+esm"); }
  catch (e) { logError(t("local.tagLibLoadFailed"), e); mm = false; }
  return mm;
}
async function parseTrack(item, file) {
  let title = file.name.replace(/\.[^.]+$/, ""), artist = "", album = "", albumArtist = "", compilation = false, trackNo = 0, discNo = 0, duration = 0, artData = null, artFormat = null;
  const m = await loadMM();
  if (m) {
    try {
      const meta = await m.parseBlob(file);
      const c = meta.common || {};
      title = fixTagText(c.title) || title; artist = fixTagText(c.artist || ""); album = fixTagText(c.album || "");
      albumArtist = fixTagText(c.albumartist || ""); compilation = !!c.compilation;
      trackNo = (c.track && c.track.no) || 0; discNo = (c.disk && c.disk.no) || 0;
      duration = (meta.format && meta.format.duration) || 0;
      if (c.picture && c.picture[0]) {
        artData = c.picture[0].data; // Uint8Array（キャッシュにそのまま保存できる）
        artFormat = c.picture[0].format || "image/jpeg";
      }
    } catch (e) { logError(t("local.tagParseFailed", { name: file.name }), e); }
  }
  return { file, title, artist, album, albumArtist, compilation, trackNo, discNo, duration, artData, artFormat, dirHandle: item.dirHandle, name: file.name, folder: item.path };
}
// フォルダカバー画像の候補ファイル名（優先順）
const COVER_FILE_NAMES = ["cover.jpg", "cover.png", "folder.jpg", "folder.png", "Cover.jpg", "Folder.jpg"];
async function coverFromFolder(dirHandle, folderPath) {
  for (const n of COVER_FILE_NAMES) {
    try {
      const fh = await dirHandle.getFileHandle(n);
      const f = await fh.getFile();
      const ck = KV_KEY_PREFIX.cover + folderPath + "/" + n;
      const cached = await kvGet(ck).catch(() => null);
      if (cached && cached.size === f.size && cached.mtime === f.lastModified && cached.blob) return cached.blob;
      kvSet(ck, { size: f.size, mtime: f.lastModified, blob: f }).catch(() => {});
      return f;
    } catch (e) {}
  }
  return null;
}

// フォルダカバー画像を、ディスクに触らず kv キャッシュからだけ探す（起動時の即時表示用）
async function coverFromCacheOnly(folderPath) {
  for (const n of COVER_FILE_NAMES) {
    const cached = await kvGet(KV_KEY_PREFIX.cover + folderPath + "/" + n).catch(() => null);
    if (cached && cached.blob) return cached.blob;
  }
  return null;
}

// __ALBUM_GROUP_BEGIN__
// 【共通】アルバムの束ね方（純粋関数ブロック、Node テスト対象）
// コンピレーションは曲ごとに artist が違うため、artist+album では1曲ずつに割れてしまう。
// 束ねる根拠は明示的なタグだけにする（2026-12-13 お兄ちゃん指示）:
//   - albumartist タグがあれば albumartist+album
//   - compilation フラグがあれば album 名のみ（表示は Various Artists）
//   - どちらも無ければ従来どおり artist+album（検索側の「アルバム全曲」導線で辿れる）
// フォルダ名・アーティスト名の類似・ファイル名パターン等からの推察では束ねない。
// アルバム名タグが無い曲はコンピとして束ねず、従来どおりフォルダ単位のまま。
function explicitAlbumTitle(tr) {
  return String((tr && tr.album) || "").trim();
}
function albumKeyOf(tr) {
  const album = explicitAlbumTitle(tr);
  if (!album) return "folder:" + tr.folder;
  const aa = String(tr.albumArtist || "").trim();
  if (aa) return "albumartist\n" + aa + "\n" + album;
  if (tr.compilation) return "compilation\n" + album;
  return tr.artist + "\n" + album;
}
// 検索から「このアルバムの他の曲」へ辿るための同一判定。明示的なアルバム名タグの
// 一致が必須で、albumartist タグ同士が食い違う場合は別アルバムとして扱う。
// アルバム名タグが無い曲は、フォルダが同じでもここでは束ねない。
function sameExplicitAlbum(a, b) {
  const album = explicitAlbumTitle(a);
  if (!album || album !== explicitAlbumTitle(b)) return false;
  const aa = String(a.albumArtist || "").trim(), ba = String(b.albumArtist || "").trim();
  if (aa && ba && aa !== ba) return false;
  return true;
}
// ライブラリ全体から、seed と同じ明示アルバム名タグを持つ曲を集める。
// seed に albumartist が無く、候補内に食い違う albumartist が複数ある場合は
// 最も多い albumartist の曲群を正とし、それと食い違う曲は混ぜない
// （同名の別アルバムが1つに溶けるのを防ぐ。判定材料は明示タグだけ）。
function collectExplicitAlbumTracks(albums, seed) {
  const out = [], seen = new Set();
  for (const al of albums || []) {
    for (const tr of al.tracks || []) {
      if (seen.has(tr) || !sameExplicitAlbum(seed, tr)) continue;
      seen.add(tr); out.push(tr);
    }
  }
  const seedAa = String(seed.albumArtist || "").trim();
  if (!seedAa) {
    const counts = new Map();
    for (const tr of out) {
      const aa = String(tr.albumArtist || "").trim();
      if (aa) counts.set(aa, (counts.get(aa) || 0) + 1);
    }
    if (counts.size > 1) {
      const dominant = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return out.filter((tr) => {
        const aa = String(tr.albumArtist || "").trim();
        return !aa || aa === dominant;
      });
    }
  }
  return out;
}
// 集めた曲群を1つのアルバムとして表示・再生できる形にする（検索の「アルバム全曲」用）。
// 曲順はタグの disc/track 番号（無ければファイル名）だけで決め、推察はしない。
function buildExplicitAlbum(albums, seed) {
  const tracks = collectExplicitAlbumTracks(albums, seed);
  if (!tracks.length) return null;
  tracks.sort((a, b) => (a.discNo || 0) - (b.discNo || 0)
    || (a.trackNo || 999) - (b.trackNo || 999)
    || String(a.name || "").localeCompare(String(b.name || ""), "ja"));
  const aa = String(seed.albumArtist || "").trim()
    || (tracks.find((t) => String(t.albumArtist || "").trim()) || {}).albumArtist || "";
  const artists = new Set(tracks.map((t) => t.artist).filter(Boolean));
  const coverAlbum = (albums || []).find((al) => al.coverBlob && (al.tracks || []).some((t) => tracks.includes(t)));
  return {
    key: "explicit-album\n" + (aa ? aa + "\n" : "") + explicitAlbumTitle(seed),
    title: explicitAlbumTitle(seed),
    artist: aa || (artists.size > 1 ? "Various Artists" : (seed.artist || "")),
    coverBlob: coverAlbum ? coverAlbum.coverBlob : null,
    tracks,
  };
}
function groupTracksIntoAlbums(tracks, fallbackTitle) {
  const map = new Map();
  for (const tr of tracks) {
    const akey = albumKeyOf(tr);
    if (!map.has(akey)) {
      const artist = String(tr.albumArtist || "").trim() || (tr.compilation ? "Various Artists" : tr.artist);
      map.set(akey, { key: akey, title: explicitAlbumTitle(tr) || tr.folder.replace(/^\//, "") || fallbackTitle, artist, coverBlob: null, tracks: [] });
    }
    const al = map.get(akey);
    const aa = String(tr.albumArtist || "").trim();
    if (aa && (!al.artist || al.artist === "Various Artists")) al.artist = aa;
    al.tracks.push(tr);
  }
  return [...map.values()];
}
// __ALBUM_GROUP_END__
// 【共通】トラック列をアルバムにまとめ、フォルダカバー・代表アーティスト・曲順・並び順まで仕上げる
// （スキャンとキャッシュ表示で共用。coverFetcher はアルバム先頭トラックからカバーを探す関数）
async function finalizeAlbums(list, coverFetcher) {
  let trackCount = 0;
  for (const al of list) {
    trackCount += al.tracks.length;
    if (!al.tracks.some((t) => t.artData) && al.tracks[0]) al.coverBlob = await coverFetcher(al.tracks[0]);
    if (!al.artist) al.artist = al.tracks[0] ? al.tracks[0].artist : "";
  }
  await applyTrackOrders(list); // 記憶済みの曲順（タグ／DB）を適用する
  list.sort((a, b) => (a.artist + a.title).localeCompare(b.artist + b.title, getLocale()));
  return trackCount;
}

// 起動時: 「変更なしの前提で」IndexedDB キャッシュからライブラリを即表示する。
// 曲は File 本体を持たず、再生時に handle から遅延取得する（playTrack 参照）。
async function showLibraryFromCache(handle) {
  const cache = await cacheGetAll();
  if (!cache.size) return false;
  const tracks = [];
  for (const [key, rec] of cache) {
    if (!rec || typeof rec.title !== "string") continue;
    const idx = key.lastIndexOf("/");
    const folder = idx >= 0 ? key.slice(0, idx) : "";
    const name = idx >= 0 ? key.slice(idx + 1) : key;
    tracks.push({
      key, file: null, handle: rec.handle || null,
      title: fixTagText(rec.title), artist: fixTagText(rec.artist || ""), album: fixTagText(rec.album || ""),
      albumArtist: fixTagText(rec.albumArtist || ""), compilation: !!rec.compilation,
      trackNo: rec.trackNo || 0, discNo: rec.discNo || 0, duration: rec.duration || 0,
      artData: rec.art ? rec.art.data : null, artFormat: rec.art ? rec.art.format : null,
      dirHandle: rec.dirHandle || null, name, folder,
    });
  }
  const list = groupTracksIntoAlbums(tracks, handle.name);
  if (!list.length) return false;
  const trackCount = await finalizeAlbums(list, (tr) => coverFromCacheOnly(tr.folder));
  S.albums = list;
  if (S.albums.length) selectAlbum(S.albums[0], false);
  libStatusText(() => albumTrackCounts(S.albums.length, trackCount) + t("local.cacheShowingSuffix"));
  updateEmptyState();
  return true;
}

// 裏側スキャンの結果を、選択中アルバムと再生位置を保ったまま静かに反映する
function applyRefreshedLibrary(newAlbums) {
  const curKey = S.currentAlbum ? S.currentAlbum.key : null;
  const playKey = S.currentAlbum && S.qIndex >= 0 && S.currentAlbum.tracks[S.qIndex] ? S.currentAlbum.tracks[S.qIndex].key : null;
  S.albums = newAlbums;
  if (!S.albums.length) {
    if (!playKey) {
      S.currentAlbum = null; S.qIndex = -1;
      $("#albumName").textContent = t("local.noAlbumSelected");
      $("#art").style.display = "none";
    }
    updateEmptyState();
    return;
  }
  if (curKey) {
    const na = S.albums.find((a) => a.key === curKey);
    if (na) {
      S.currentAlbum = na;
      if (playKey) S.qIndex = na.tracks.findIndex((t) => t.key === playKey); // 消えた曲なら -1（再生自体は blob URL で継続）
      // ストリーミング／埋め込み表示中は画面がそちらのものなので、裏側スキャン
      // 完了でアルバム名・曲リスト・ジャケを上書きしない（2026-12-15 実機バグ）
      if (!amState.active && !ytState.active && $("#embed").hidden) {
        $("#albumName").textContent = (na.artist ? na.artist + " — " : "") + na.title;
        if (S.qIndex < 0) refreshArtDisplay();
        renderTracklist();
      }
      ensureTrackOrder(na); // 作り直された表示中アルバムでも、未確定なら取得を続ける
      updateEmptyState();
      return;
    }
    if (playKey) { updateEmptyState(); return; } // 再生中アルバムが消えた: 音は続くので画面は触らない
  }
  selectAlbum(S.albums[0], false);
  updateEmptyState();
}

// 起動・再接続用: キャッシュを即表示してから、裏側で差分チェックする
async function startLibrary(h) {
  S.rootHandle = h;
  $("#folderName").textContent = h.name;
  const shown = await showLibraryFromCache(h).catch((e) => { logError(t("local.cacheShowFailed"), e); return false; });
  await scan(h, { quiet: shown });
}

// キャッシュレコードからトラックを復元する。書き戻しが必要な場合
// （ハンドル未保存・文字化け修復）は書き戻しレコードも返す
function trackFromCacheRecord(rec, file, it) {
  const tr = {
    file, title: fixTagText(rec.title), artist: fixTagText(rec.artist), album: fixTagText(rec.album), albumArtist: fixTagText(rec.albumArtist || ""), compilation: !!rec.compilation,
    trackNo: rec.trackNo, discNo: rec.discNo || 0, duration: rec.duration,
    artData: rec.art ? rec.art.data : null, artFormat: rec.art ? rec.art.format : null,
    dirHandle: it.dirHandle, name: file.name, folder: it.path,
  };
  // 旧キャッシュ（ハンドル無し）には、次回起動時に即再生できるようハンドルを書き足す。
  // 文字化けしたまま保存されていたタグは、修復後の文字列で書き戻して移行する
  const mojibakeFixed = tr.title !== rec.title || tr.artist !== rec.artist
    || tr.album !== rec.album || tr.albumArtist !== (rec.albumArtist || "");
  const writeBack = (!rec.handle || mojibakeFixed)
    ? { ...rec, title: tr.title, artist: tr.artist, album: tr.album,
        albumArtist: tr.albumArtist, handle: it.handle, dirHandle: it.dirHandle }
    : null;
  return { tr, writeBack };
}
// 新規パースしたトラックのキャッシュレコード
function cacheRecordForTrack(tr, file, it) {
  return {
    size: file.size, mtime: file.lastModified,
    title: tr.title, artist: tr.artist, album: tr.album, albumArtist: tr.albumArtist || "", compilation: !!tr.compilation,
    trackNo: tr.trackNo, discNo: tr.discNo, duration: tr.duration,
    art: tr.artData ? { data: tr.artData, format: tr.artFormat } : null,
    handle: it.handle, dirHandle: it.dirHandle,
  };
}

async function scan(handle, opts = {}) {
  const quiet = !!opts.quiet; // キャッシュ表示済みの裏側チェックでは toast を出さない
  const fresh = !!opts.fresh; // フォルダ選び直し: 従来どおり丸ごと差し替える
  S.rootHandle = handle;
  $("#folderName").textContent = handle.name;
  setSyncState("checking");
  S.scanDepth++;
  if (!quiet) toast(t("local.loadingLibrary"), 0);
  libStatusText(() => t("local.fetchingFileList"));
  console.log("[Bitplane Robot I] " + t("local.scanStartLog", { name: handle.name, mode: t(quiet ? "local.scanModeBackground" : fresh ? "local.scanModeReselect" : "local.scanModeNormal") }));
  try {
    const items = [];
    await walk(handle, "", items);
    items.sort((a, b) => (a.path + "/" + a.handle.name).localeCompare(b.path + "/" + b.handle.name, "ja"));

    // キャッシュ済みタグを全件読み、size + mtime が一致するファイルは読み直さない
    const cache = await cacheGetAll().catch((e) => { logError(t("local.tagCacheLoadFailed"), e); return new Map(); });
    const seen = new Set();
    const toWrite = [];
    const parsedTracks = [];
    let done = 0, parsed = 0, fromCache = 0;
    for (const it of items) {
      const key = it.path + "/" + it.handle.name;
      seen.add(key);
      let file;
      try { file = await it.handle.getFile(); } catch (e) { logError(t("local.fileReadSkipped", { key }), e); continue; }
      const rec = cache.get(key);
      let tr;
      // discNo / albumArtist を持たない旧レコードは移行のため1回だけ読み直す（ディスク番号・コンピ判定タグを取得するため）
      if (rec && rec.size === file.size && rec.mtime === file.lastModified && rec.discNo !== undefined && rec.albumArtist !== undefined) {
        const restored = trackFromCacheRecord(rec, file, it);
        tr = restored.tr;
        fromCache++;
        if (restored.writeBack) toWrite.push([key, restored.writeBack]);
      } else {
        tr = await parseTrack(it, file);
        toWrite.push([key, cacheRecordForTrack(tr, file, it)]);
        parsed++;
        if (toWrite.length >= 200) { await cachePutMany(toWrite.splice(0)).catch((e) => logError(t("local.cacheInterimSaveFailed"), e)); console.log("[Bitplane Robot I] " + t("local.cacheInterimSavedLog")); }
      }
      tr.key = key;
      tr.handle = it.handle;
      parsedTracks.push(tr);
      done++;
      if (done % 20 === 0) { const d = done, total = items.length, cached = fromCache; libStatusText(() => t("local.loadingProgress", { done: fmtNum(d), total: fmtNum(total), cached: fmtNum(cached) })); }
    }
    if (toWrite.length) await cachePutMany(toWrite).catch((e) => logError(t("local.cacheSaveFailed"), e));
    // 消えたファイルのキャッシュを掃除
    const stale = [...cache.keys()].filter((k) => !seen.has(k));
    if (stale.length) await cacheDeleteMany(stale).catch((e) => logError(t("local.staleCacheDeleteFailed"), e));

    const newAlbums = groupTracksIntoAlbums(parsedTracks, handle.name);
    await finalizeAlbums(newAlbums, (tr) => coverFromFolder(tr.dirHandle, tr.folder));
    console.log("[Bitplane Robot I] " + t("local.scanCompleteLogPrefix") + albumTrackCounts(newAlbums.length, items.length) + t("local.scanStatsSuffix", { cached: fmtNum(fromCache), loaded: fmtNum(parsed) }));
    { const na = newAlbums.length, total = items.length, cached = fromCache, loaded = parsed; libStatusText(() => albumTrackCounts(na, total) + t("local.scanStatsSuffix", { cached: fmtNum(cached), loaded: fmtNum(loaded) })); }
    if (fresh || !S.albums.length) {
      S.albums = newAlbums;
      if (S.albums.length) selectAlbum(S.albums[0], false);
      updateEmptyState();
    } else {
      applyRefreshedLibrary(newAlbums);
    }
    setSyncState("done");
    if (!quiet) toast(t("local.loadCompletePrefix") + albumTrackCounts(newAlbums.length, items.length));
  } catch (e) {
    logError(t("local.libraryLoadFailed"), e);
    setSyncState("error");
    if (!quiet) toast(t("local.libraryLoadFailedToast"), 3600);
    else libStatusText(() => t("local.updateCheckFailedCache"));
  }
  S.scanDepth--;
}

async function pickFolder() {
  if (!window.showDirectoryPicker) { toast(t("local.folderPickerUnsupported"), 4200); return; }
  try {
    const h = await window.showDirectoryPicker();
    await kvSet(STORAGE_KEYS.rootHandle, h);
    await scan(h, { fresh: true });
  } catch (e) {
    if (e && e.name === "AbortError") console.log("[Bitplane Robot I] " + t("local.folderPickCancelledLog"));
    else { logError(t("local.folderLoadFailed"), e); toast(t("local.libraryLoadFailedToast"), 3600); }
  }
}
async function reconnect() {
  try {
    const h = await kvGet(STORAGE_KEYS.rootHandle);
    if (!h) return;
    let perm = await h.queryPermission({ mode: "read" });
    if (perm !== "granted") perm = await h.requestPermission({ mode: "read" });
    if (perm === "granted") await startLibrary(h);
    else toast(t("local.folderAccessDenied"), 3600);
  } catch (e) { logError(t("local.reconnectFailed"), e); toast(t("local.reconnectFailedToast"), 3600); }
}

let playSeq = 0;
// 診断用: 再生中の曲のファイル名と場所を console.log に出す。
// File System Access API ではドライブレターを含む絶対パスは取得できないため、
// 取得可能な最大限の形＝ルートフォルダ名＋ルートからの相対パスで出す（拡張子で形式を確認できる）。
async function logNowPlayingPath(tr) {
  let rel = null;
  try {
    if (S.rootHandle && tr.handle && typeof S.rootHandle.resolve === "function") {
      const parts = await S.rootHandle.resolve(tr.handle);
      if (parts && parts.length) rel = parts.join("/");
    }
  } catch (e) { console.warn("[Bitplane Robot I] " + t("local.pathResolveFailed"), e); }
  if (!rel) rel = (tr.key || ((tr.folder || "") + "/" + (tr.name || ""))).replace(/^\/+/, "");
  const rootName = S.rootHandle ? S.rootHandle.name : "";
  console.log("[Bitplane Robot I] now playing:", rootName ? rootName + "/" + rel : rel);
}

// ---------- 【コントロールUI】ギャップレス再生（次の曲の先読み＋デッキ交代） ----------
// 自動送りで次に来る曲のインデックス（先読み対象）。シャッフル時は次が決まらないので -1。
function nextIndexForPreload() {
  if (!S.currentAlbum) return -1;
  const n = S.currentAlbum.tracks.length;
  if (!n || S.qIndex < 0) return -1;
  if ($("#shuffleTgl").checked) return -1;
  if (S.qIndex + 1 < n) return S.qIndex + 1;
  if ($("#loopTgl").checked) return 0;
  return -1;
}
// ---------- 【コントロールUI】ギャップレス第2段: 切替の事前スケジュール＋LAME ヘッダ補正 ----------
// v13 は 'ended' 起点で切り替えていたため、イベント発火と play() 開始の遅延がそのまま
// 無音になっていた（実機フィードバック）。第2段では (1) 終了前に切替をスケジュールし、
// (2) MP3 先頭フレームの Xing/LAME ヘッダにある encoder delay / padding（サンプル数）で
// 開始位置と切替位置を補正する。LAME 情報が無いファイルでは補正なし（従来どおり）。
const GL_LEAD = 0.05; // スタンバイを境界より先行して再生開始するリード（秒）
let glTimer = null;   // スケジューラの interval
let glCtx = null;     // {album, idx, next, switchAt, started, earlyMs, padMs}

// __LAME_PARSE_BEGIN__
// 先頭フレームの Xing/Info + LAME ヘッダから gapless 情報を読む純粋関数。
// buf は「ID3v2 を除いた位置」から始まるバイト列（先頭フレームを含むこと）。
// 戻り値: {delay, padding, sampleRate, frames}（delay/padding はサンプル数）| null
function parseLameGapless(buf) {
  const SR = [[44100, 22050, 11025], [48000, 24000, 12000], [32000, 16000, 8000]]; // [srIdx][MPEG1, MPEG2, MPEG2.5]
  let p = -1, hdr = 0;
  const scan = Math.min(buf.length - 4, 2048);
  for (let i = 0; i <= scan; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const h = ((buf[i] << 24) | (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3]) >>> 0;
      const ver = (h >> 19) & 3, layer = (h >> 17) & 3, brIdx = (h >> 12) & 15, srIdx = (h >> 10) & 3;
      if (ver !== 1 && layer === 1 && brIdx !== 0 && brIdx !== 15 && srIdx !== 3) { p = i; hdr = h; break; }
    }
  }
  if (p < 0) return null;
  const ver = (hdr >> 19) & 3;              // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
  const mono = ((hdr >> 6) & 3) === 3;
  const srIdx = (hdr >> 10) & 3;
  const sampleRate = SR[srIdx][ver === 3 ? 0 : ver === 2 ? 1 : 2];
  const side = ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17); // サイド情報のバイト数
  const xo = p + 4 + side;                  // Xing/Info ヘッダの位置
  if (xo + 8 > buf.length) return null;
  const tag = String.fromCharCode(buf[xo], buf[xo + 1], buf[xo + 2], buf[xo + 3]);
  if (tag !== "Xing" && tag !== "Info") return null;
  const flags = ((buf[xo + 4] << 24) | (buf[xo + 5] << 16) | (buf[xo + 6] << 8) | buf[xo + 7]) >>> 0;
  let q = xo + 8, frames = 0;
  if (flags & 1) { frames = ((buf[q] << 24) | (buf[q + 1] << 16) | (buf[q + 2] << 8) | buf[q + 3]) >>> 0; q += 4; }
  if (flags & 2) q += 4;                    // bytes フィールド
  if (flags & 4) q += 100;                  // TOC フィールド
  if (flags & 8) q += 4;                    // quality フィールド
  // LAME 拡張: 先頭9バイトがエンコーダ文字列、その +21..+23 に delay(12bit) / padding(12bit)
  if (q + 24 > buf.length) return null;
  const delay = (buf[q + 21] << 4) | (buf[q + 22] >> 4);
  const padding = ((buf[q + 22] & 0x0f) << 8) | buf[q + 23];
  if (!delay && !padding) return null;
  return { delay, padding, sampleRate, frames };
}
// __LAME_PARSE_END__

// File の先頭（ID3v2 を飛ばした位置）を読んで gapless 情報を返す
async function readGaplessInfo(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    let off = 0;
    if (head.length >= 10 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) { // "ID3"
      const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
      off = 10 + size + ((head[5] & 0x10) ? 10 : 0); // フッタ付きなら +10
    }
    const chunk = new Uint8Array(await file.slice(off, off + 16384).arrayBuffer());
    return parseLameGapless(chunk);
  } catch (e) { console.warn("[Bitplane Robot I] " + t("local.gaplessReadFailed"), e); return null; }
}
// 曲の gapless 情報をメモ化して返す（tr._gi: undefined=未取得 / null=情報なし / object=情報あり）
async function gaplessInfoFor(tr) {
  if (tr._gi !== undefined) return tr._gi;
  if (!tr.file) return null;
  tr._gi = await readGaplessInfo(tr.file);
  return tr._gi;
}
// 再生開始位置（秒）: 先頭のエンコーダ遅延（無音）分を飛ばす。情報が無ければ 0
function gaplessStartSec(tr) {
  const gi = tr && tr._gi;
  return gi ? gi.delay / gi.sampleRate : 0;
}

function glDisarm() {
  if (glTimer) { clearInterval(glTimer); glTimer = null; }
  glCtx = null;
}
// スケジューラを中止する。先行開始済みのスタンバイがあれば止める
// （そのスタンバイへ切り替える操作の途中では呼ばないこと）
function glAbort() {
  if (glCtx && glCtx.started) { try { decks[1 - activeDeck].pause(); } catch (e) { console.warn("[Bitplane Robot I] " + t("local.deckStopFailed"), e); } }
  glDisarm();
}
// 終了が近づき、スタンバイが準備できていたら切替をアームする（timeupdate から呼ばれる）
function maybeArmGapless() {
  if (glCtx || !S.currentAlbum || S.qIndex < 0 || S.audio.paused) return;
  const ni = nextIndexForPreload(); // シャッフル時・最終曲（Loop OFF）では -1 ＝ アームしない
  if (ni < 0) return;
  const si = 1 - activeDeck, st = deckState[si], d = decks[si];
  const ntr = S.currentAlbum.tracks[ni];
  if (!st.url || st.album !== S.currentAlbum || st.key !== ntr.key || d.error || d.readyState < 2) return;
  const dur = S.audio.duration;
  if (!isFinite(dur) || dur <= 0 || dur - S.audio.currentTime > 1.0) return;
  const cur = S.currentAlbum.tracks[S.qIndex];
  const padSec = cur && cur._gi ? cur._gi.padding / cur._gi.sampleRate : 0;
  glCtx = {
    album: S.currentAlbum, idx: S.qIndex, next: ni,
    switchAt: Math.max(0, dur - padSec), started: false, earlyMs: 0,
    padMs: Math.round(padSec * 1000),
  };
  glTimer = setInterval(glTick, 25);
}
function glTick() {
  const ctx = glCtx;
  if (!ctx) return;
  // 曲・アルバムが変わった／ユーザーが止めた場合は中止する
  if (S.currentAlbum !== ctx.album || S.qIndex !== ctx.idx || S.audio.paused) { glAbort(); return; }
  const nowSec = S.audio.currentTime;
  if (ctx.started && nowSec < ctx.switchAt - GL_LEAD - 0.15) { glAbort(); return; } // シークで手前に戻った
  const si = 1 - activeDeck, d = decks[si], ntr = S.currentAlbum.tracks[ctx.next];
  if (!ctx.started && nowSec >= ctx.switchAt - GL_LEAD) {
    // 境界の少し手前でスタンバイを先行再生開始する（役割はまだ交代しない）。
    // 境界まで最大 GL_LEAD 秒だけ両デッキが重なるが、曲間がつながっているアルバムでは
    // この重なりは無音ギャップより目立たない、という判断（UPDATES.md に記録）。
    try { d.currentTime = gaplessStartSec(ntr); } catch (e) { console.warn("[Bitplane Robot I] " + t("local.seekFailed"), e); }
    d.play().catch((e) => console.warn("[Bitplane Robot I] " + t("local.playbackStartFailed"), e));
    ctx.started = true;
    ctx.earlyMs = Math.round((ctx.switchAt - nowSec) * 1000);
  }
  if (nowSec >= ctx.switchAt) {
    // 境界: 現行デッキを止めて役割を交代する
    const readyState = d.readyState;
    const nextDelayMs = ntr._gi ? Math.round(ntr._gi.delay / ntr._gi.sampleRate * 1000) : 0;
    const earlyMs = ctx.started ? ctx.earlyMs : Math.round((ctx.switchAt - nowSec) * 1000);
    const fromKey = S.currentAlbum.tracks[ctx.idx].key;
    const old = S.audio;
    glDisarm();
    activeDeck = si; S.audio = d;
    old.pause();
    if (!ctx.started) { // タイマーが間引かれて先行開始できなかった場合はここで開始する
      try { d.currentTime = gaplessStartSec(ntr); } catch (e) { console.warn("[Bitplane Robot I] " + t("local.seekFailed"), e); }
      d.play().catch((e) => console.warn("[Bitplane Robot I] " + t("local.playbackStartFailed"), e));
    } else {
      setPlayIcon(true); // 先行開始済みだと play イベントを取りこぼすため表示を合わせる
    }
    S.qIndex = ctx.next;
    console.log(`[Bitplane Robot I] gapless: path=scheduled from=${fromKey} to=${ntr.key} standbyReadyState=${readyState} padMs=${ctx.padMs} nextDelayMs=${nextDelayMs} earlyMs=${earlyMs}`);
    finishTrackStart(ctx.next);
  }
}

// 次の曲をスタンバイ側デッキに先読みしておく。File の取得（ハンドル経由）まで済ませ、
// blob URL を張って読み込みを進める。Drive マウント越しで間に合わない場合は、
// 切り替え側（activateStandby）が見送って通常経路へフォールバックする。
async function preloadNext() {
  const seq = ++preloadSeq;
  const ni = nextIndexForPreload();
  const si = 1 - activeDeck;
  const st = deckState[si];
  const d = decks[si];
  if (ni < 0 || !S.currentAlbum || !S.currentAlbum.tracks[ni]) {
    // 先読み不要（アルバム最終曲など）: スタンバイを空にしておく
    if (st.url) {
      URL.revokeObjectURL(st.url);
      st.url = null; st.album = null; st.key = null;
      try { d.removeAttribute("src"); d.load(); } catch (e) { console.warn("[Bitplane Robot I] " + t("local.deckReleaseFailed"), e); }
    }
    return;
  }
  const tr = S.currentAlbum.tracks[ni];
  if (st.url && st.album === S.currentAlbum && st.key === tr.key) return; // 先読み済み
  if (!tr.file && tr.handle) { try { tr.file = await tr.handle.getFile(); } catch (e) { logError(t("local.trackFileFetchFailed", { name: tr.name || "" }), e); } }
  if (seq !== preloadSeq) return; // 待ち時間の間に別の操作が入っていたら、この先読みは破棄する
  if (!tr.file) return; // File が取れない場合は先読みを諦める（切り替え時に通常経路で取得する）
  await gaplessInfoFor(tr); // LAME ヘッダの delay/padding も先読みしておく（切替の補正に使う）
  if (seq !== preloadSeq) return;
  if (st.url) URL.revokeObjectURL(st.url);
  st.url = URL.createObjectURL(tr.file);
  st.album = S.currentAlbum; st.key = tr.key;
  d.src = st.url;
  d.load();
}
// スタンバイ側デッキに曲 i が先読み済みなら、役割を交代して即座に再生する。成功したら true。
// アルバムと曲キーと読み込み状態を必ず照合するので、古い先読みが誤って再生されることはない。
function activateStandby(i) {
  const tr = S.currentAlbum && S.currentAlbum.tracks[i];
  if (!tr) return false;
  const si = 1 - activeDeck;
  const st = deckState[si];
  const d = decks[si];
  if (!st.url || st.album !== S.currentAlbum || st.key !== tr.key) return false;
  if (d.error || d.readyState < 2) return false; // 先読みが間に合っていない場合は通常経路に任せる
  const old = S.audio;
  activeDeck = si;
  S.audio = d;
  old.pause();
  // 先頭のエンコーダ遅延（無音）分を飛ばして開始する。スケジューラが先行再生開始済みの
  // スタンバイは位置を触らない（巻き戻しになるため）
  if (d.paused) { try { d.currentTime = gaplessStartSec(tr); } catch (e) { console.warn("[Bitplane Robot I] " + t("local.seekFailed"), e); } }
  d.play().catch((e) => console.warn("[Bitplane Robot I] " + t("local.playbackStartFailed"), e));
  finishTrackStart(i);
  return true;
}
// 曲の再生が始まった後の共通処理（UI 更新＋次の曲の先読み開始）
function finishTrackStart(i) {
  // 曲切替時はシーク表示を即リセットする（前曲のつまみ位置・時刻が残らないように。
  // duration はタグ値があれば先に出し、無ければ timeupdate で埋まる）
  $("#seek").value = 0;
  $("#curTime").textContent = fmt(0);
  const _tr0 = S.currentAlbum.tracks[i];
  $("#durTime").textContent = fmt(_tr0 && _tr0.duration ? _tr0.duration : 0);
  $("#edgeFill").style.width = "0%";
  glDisarm(); // 新しい曲が始まったので、前の曲向けの切替スケジュールは破棄する
  const tr = S.currentAlbum.tracks[i];
  logNowPlayingPath(tr); // 診断用: 再生中のファイルの場所をコンソールに出す（再生は妨げない）
  $("#nowTitle").textContent = tr.title;
  $("#nowArtist").textContent = tr.artist + (S.currentAlbum.title ? " — " + S.currentAlbum.title : "");
  const artUrl = trackArtUrl(tr) || albumArtUrl(S.currentAlbum);
  if (artUrl) { $("#art").src = artUrl; $("#art").style.display = "block"; }
  else if (S.currentAlbum.netCandidates && S.currentAlbum.netCandidates.length) {
    $("#art").src = S.currentAlbum.netCandidates[S.currentAlbum.netIndex || 0];
    $("#art").style.display = "block";
  } else ensureNetArt(S.currentAlbum);
  updateArtControls();
  renderTracklist();
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: tr.title, artist: tr.artist, album: S.currentAlbum.title,
        artwork: artUrl ? [{ src: artUrl }] : [],
      });
    } catch (e) { console.warn("[Bitplane Robot I] " + t("local.mediaSessionMetadataFailed"), e); }
  }
  preloadNext().catch((e) => logError(t("local.preloadNextFailed"), e)); // ギャップレス用に次の曲を先読みする
}

async function playTrack(i) {
  if (!S.currentAlbum || !S.currentAlbum.tracks[i]) return;
  closeEmbed();
  stopYouTube(); // ローカル再生を始めたら YouTube は止める（逆は startYouTube 側で S.audio.pause）
  pauseApple(); // ローカル再生を始めたら Apple Music も止める
  // スケジューラが先行開始したスタンバイが「これから再生する曲」そのものなら止めずに
  // activateStandby へ引き継ぐ。それ以外の先行開始済みスタンバイは止める。
  const keepStandby = !!(glCtx && glCtx.started && deckState[1 - activeDeck].key === S.currentAlbum.tracks[i].key);
  if (keepStandby) glDisarm(); else glAbort();
  S.qIndex = i;
  const seq = ++playSeq;
  // 先読み済みのスタンバイがこの曲なら、デッキを交代して即座に再生する（ギャップレス経路。
  // 自動送りでも手動選択でも使う）
  if (activateStandby(i)) return;
  const tr = S.currentAlbum.tracks[i];
  // キャッシュ表示直後の曲は File をまだ持っていないので、ハンドルから遅延取得する
  if (!tr.file && tr.handle) { try { tr.file = await tr.handle.getFile(); } catch (e) { logError(t("local.trackFileFetchFailed", { name: tr.name || "" }), e); } }
  if (seq !== playSeq) return; // 連続して選ばれた場合は最後の選択だけを再生する
  if (!tr.file) { toast(t("local.trackNotLoaded"), 3200); renderTracklist(); return; }
  await gaplessInfoFor(tr); // この曲の padding（切替位置の補正）も読んでおく
  if (seq !== playSeq) return;
  const st = deckState[activeDeck];
  if (st.url) URL.revokeObjectURL(st.url);
  st.url = URL.createObjectURL(tr.file);
  st.album = S.currentAlbum; st.key = tr.key;
  S.audio.src = st.url;
  S.audio.play().catch((e) => console.warn("[Bitplane Robot I] " + t("local.playbackStartFailed"), e));
  // 先頭のエンコーダ遅延（無音）分を飛ばす。メタデータ確定後にシークする
  const startSec = gaplessStartSec(tr);
  if (startSec > 0) {
    const dk = S.audio, key = tr.key;
    function onDeckLoadedMetadataSeekPastEncoderDelay() {
      if (dk === S.audio && deckState[activeDeck].key === key) { try { dk.currentTime = startSec; } catch (e) { console.warn("[Bitplane Robot I] " + t("local.seekFailed"), e); } }
    }
    dk.addEventListener("loadedmetadata", onDeckLoadedMetadataSeekPastEncoderDelay, { once: true });
  }
  finishTrackStart(i);
}

function next(auto = false) {
  if (!S.currentAlbum) return;
  const n = S.currentAlbum.tracks.length;
  if (!n) return;
  if ($("#shuffleTgl").checked && n > 1) {
    let j; do { j = Math.floor(Math.random() * n); } while (j === S.qIndex);
    playTrack(j); return;
  }
  if (S.qIndex + 1 < n) playTrack(S.qIndex + 1);
  else if ($("#loopTgl").checked) playTrack(0);
  else if (!auto) playTrack(0);
}
function prev() {
  if (!S.currentAlbum) return;
  if (S.audio.currentTime > 3) { S.audio.currentTime = 0; return; }
  if (S.qIndex > 0) playTrack(S.qIndex - 1);
}
// イベントは両デッキに付け、アクティブ側のものだけに反応する（スタンバイ側の play/pause 等で
// ボタン表示やプログレスが乱れないようにするため。役割交代時は S.audio の向き先が先に切り替わる）
function wireDeck(d) {
  function onDeckEnded() {
    if (d !== S.audio) return;
    // スケジューラが境界で切り替えられなかった場合のフォールバック経路（v13 相当）。
    // 診断用に、スタンバイが間に合っていたかを1行ログする（デバッグ画面で見られる）
    const si = 1 - activeDeck, st = deckState[si], sd = decks[si];
    const ni = nextIndexForPreload(); // Loop 時の先頭曲も含め、先読み対象と同基準で判定する
    const ntr = ni >= 0 && S.currentAlbum ? S.currentAlbum.tracks[ni] : null;
    console.log(`[Bitplane Robot I] gapless: path=fallback(ended) standby=${st.url ? (ntr && st.key === ntr.key ? "ready" : "mismatch") : "none"} standbyReadyState=${sd.readyState} standbyStarted=${!!(glCtx && glCtx.started)}`);
    glDisarm(); // 先行開始済みスタンバイは next→playTrack→activateStandby が引き継ぐので止めない
    next(true);
  }
  d.addEventListener("ended", onDeckEnded);
  function onDeckPlay() { if (d === S.audio) setPlayIcon(true); }
  d.addEventListener("play", onDeckPlay);
  function onDeckPause() { if (d === S.audio) { setPlayIcon(false); glAbort(); } }
  d.addEventListener("pause", onDeckPause);
  function onDeckTimeUpdate() {
    if (d !== S.audio) return;
    if (isFinite(S.audio.duration) && S.audio.duration > 0) {
      const p = Math.min(100, Math.max(0, (S.audio.currentTime / S.audio.duration) * 100));
      $("#edgeFill").style.width = p + "%";
      if (!S.seekScrubbing) $("#seek").value = Math.round(p * 10);
      $("#curTime").textContent = fmt(S.audio.currentTime);
      $("#durTime").textContent = fmt(S.audio.duration);
    }
    maybeArmGapless(); // 終了が近づいたらギャップレス切替をアームする
  }
  d.addEventListener("timeupdate", onDeckTimeUpdate);
}
decks.forEach(wireDeck);

export { scan, startLibrary, pickFolder, reconnect, playTrack, next, prev, glAbort, buildExplicitAlbum, collectExplicitAlbumTracks };
