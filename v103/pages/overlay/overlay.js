// Bitplane Robot I — 上に重なるUI（ジャケ・埋め込みの上に重なる操作）
// 埋め込み iframe の開閉、ネットからのジャケ候補取得と候補切替・保存、
// アート URL の解決を持つ。要素はすべて #stage 直下に集約されている。
import { S } from "../../common/state.js";
import { $, fmt, logError, toast, notifyShellAspect, escMbQuery, setPlayIcon } from "../../common/util.js";
import { cacheGetOne, cachePutMany } from "../../common/db.js";
import { scoreItunesResults } from "../../common/order.js";
import { buildTaggedFile } from "../../common/id3.js";
import { updateEmptyState } from "../home/home.js";
import { stopYouTube, ytState } from "../playback/youtube/youtube.js";
import { amState, pauseApple, setAppleActiveHook } from "../playback/apple/apple.js";
import { t, fmtNum} from "../../common/i18n.js";

// #ytToggle のラベルはモード依存（ジャケ表示中は「動画を表示」）のため
// data-i18n は付けず、初期表示と言語切替時にここで描く
// （モード切替時の更新は pages/playback/youtube/youtube.js の setYtMode 側）
function syncYtToggleLabel() {
const toggle = $("#ytToggle");
if (!toggle) return;
const label = t(ytState.mode === "art" ? "overlay.showVideo" : "overlay.showArt");
toggle.title = label;
toggle.setAttribute("aria-label", label);
}
syncYtToggleLabel();
document.addEventListener("localechange", syncYtToggleLabel);

// ---------- 【トップ】アート（バイト列から遅延で object URL 化） ----------
function trackArtUrl(tr) {
  if (tr._artUrl) return tr._artUrl;
  if (tr.artData) {
    tr._artUrl = URL.createObjectURL(new Blob([tr.artData], { type: tr.artFormat || "image/jpeg" }));
  }
  return tr._artUrl || null;
}
// 「Save the album art」で保存が完了したアルバム（album key → 保存した画像バイト列）。
// 同一セッション内ではローカルアート扱いにし、候補取得と保存ボタンを出さない。
// 裏側スキャンでアルバムオブジェクトが作り直されても key で引き継げるよう、Map に持つ。
const netArtSaved = new Map();
// ジャケ候補取得に失敗したアルバム（album key → 失敗時刻）。裏側スキャンで
// アルバムオブジェクトが作り直されると _netState が消えて再取得が走るため、
// key 単位で失敗時刻を持ち、MusicBrainz 503 時の連打を防ぐ。
const netArtFailAt = new Map();
// MusicBrainz が 503/429 を返したら、しばらく MusicBrainz へ行かない
let mbCooldownUntil = 0;
function albumArtUrl(al) {
  if (al._artUrl !== undefined) return al._artUrl;
  let url = null;
  const t = al.tracks.find((x) => x.artData);
  if (t) url = trackArtUrl(t);
  else if (al.coverBlob) url = URL.createObjectURL(al.coverBlob);
  else if (netArtSaved.has(al.key)) {
    // 保存済みアルバムの保険: 作り直されたアルバムで曲の artData がまだ無い場合に、保存した画像を表示する
    const s = netArtSaved.get(al.key);
    if (!s.url) s.url = URL.createObjectURL(new Blob([s.data], { type: s.format || "image/jpeg" }));
    url = s.url;
  }
  al._artUrl = url;
  return url;
}
// ---------- 【上に重なるUI】埋め込み共通レイヤ（汎用埋め込み / YouTube） ----------
// 埋め込み表示中のパネル出し分け（2026-12-05 ユーザー決定の新仕様）:
// 埋め込み iframe はステージ全面を覆い、実マウスでは iframe 上の pointermove が
// 親ドキュメントに届かないため、ホバー開閉のパネルとは両立しない。そこで
// 埋め込み中はパネルをホバーで開かず（control.js 側のガード）、下部中央の
// ハンバーガーアイコン（#panelShowBtn）でだけ開く。開いた後は同じ席に
// 閉じるアイコン（#panelCloseBtn）を出し、開く操作と対の閉じる導線を
// 確保する（パネル内の「埋め込みに戻る」は重複するため 2026-12-13 に削除）。
// この出し分けは埋め込みの種類を問わない共通仕様とする（2026-12-10 お兄ちゃん
// 指示）: 汎用埋め込み（#embed: Bandcamp）だけでなく、専用レイヤを
// 持つ YouTube（#ytLayer）にも同じコードを適用する。YouTube だけホバー開閉の
// 対象に残っていたため、パネルボタンが動画の上に重なって押せない実機バグに
// なった。判定は必ずこの embedActive() を使い、ソースごとに個別判定しない。
function embedActive() {
  return !$("#embed").hidden || !$("#ytLayer").hidden;
}
// YouTube ジャケ表示モードか（2026-12-13 お兄ちゃん指示）: ジャケ表示中は
// ステージ全面が親ドキュメントの img なので、ローカル再生時と同様に
// ホバーでパネルを開閉できる。動画表示中と汎用埋め込み（iframe 全面）は
// 従来どおりホバー開閉を止める。下部中央アイコン列は --z-settings で
// パネル（--z-panel）より上に保つため、ホバー開閉と競合しない。
function ytArtMode() {
  return $("#embed").hidden && !$("#ytLayer").hidden && ytState.active && ytState.mode === "art";
}
// ホバー開閉を止めるべき状態か（control.js の開閉ガード用）。
// 共通ルール（2026-12-15 お兄ちゃん明示・同日改定）: ホバーでパネルが
// 切り替わるのは Your Computer / YouTube Music ジャケ / Apple Music。
// Bandcamp 埋め込みと YouTube 動画だけ下部中央ハンバーガーのクリック。
function embedHoverBlocked() {
  return embedActive() && !ytArtMode();
}
// この関数は埋め込みの有無とパネルの開閉状態から、各ボタンの表示を同期する
// （control.js の openPanel / closePanel からも呼ばれる）。
function syncEmbedUi() {
  const active = embedActive();
  // Your Computer（ローカル）以外ではローカル用コントロール（タイトル・
  // 作家名・⏮⏸⏭・シークバー・アルバムバー等）を消す（2026-12-13
  // お兄ちゃん指示）。パネルボタン行と下部中央アイコンは残す。
  // Apple Music 再生中は apple.js が別クラス（apple-controls-hidden）を付けるが、
  // MusicKit は画面を持たないためトランスポートは残し、ローカル専用UIだけ消す。
  document.body.classList.toggle("embed-controls-hidden", active);
  // 汎用埋め込み（Bandcamp）表示中: 埋め込み上部バー（左タイトル／右
  // download・share／シークバー）を押せるようにする印。ページ側 #dragBand の
  // 中央寄せ（overlay.css）と、パネル全面のクリック透過（control.css）が使う。
  // 殻 shim 側の帯だけ狭めても、ページ側 #dragBand が全幅で残ると上部一帯の
  // クリックを食う（2026-12-13 実機動画で顕在化）。
  document.body.classList.toggle("bc-embed-active", !$("#embed").hidden);
  const panelOpen = $("#panel").classList.contains("open");
  const hamburger = active && !ytArtMode();
  const show = $("#panelShowBtn");
  if (show) show.hidden = !(hamburger && !panelOpen);
  const close = $("#panelCloseBtn");
  if (close) close.hidden = !(hamburger && panelOpen);
}
function openEmbed(url) {
  stopYouTube();
  pauseApple(); // 再生源は1つに保つ（ローカル／Apple 開始時と対称）
  notifyShellAspect("square"); // 汎用埋め込み（Bandcamp）は正方形のまま
  S.audio.pause();
  const f = $("#embed");
  f.src = url; f.hidden = false;
  updateEmbedClose();
  $("#art").style.display = "none";
  $("#noart").style.display = "none";
  updateArtControls();
  // 埋め込みを開いたらパネルは閉じておく（新仕様: いきなりパネルは出さない。
  // Search からのマウントでは検索ペインごと閉じ、下部中央のアイコンだけが入口になる）
    $("#panel").classList.remove("open");
  syncEmbedUi();
  showEmbedTools(); // 開いた直後だけ一時表示して入口を知らせ、やがて消える
}
function closeEmbed() {
  const f = $("#embed");
  if (!f.hidden) {
    f.src = "about:blank"; f.hidden = true;
    updateEmptyState();
    updateArtControls();
  }
  // 既に閉じていた場合も、切替ボタンの表示状態だけは必ず実状態に合わせる
  updateEmbedClose();
  syncEmbedUi();
}
// ---------- 埋め込み解除（eject）: Bandcamp / YouTube / Apple Music 共通 ----------
// 表示条件と解除操作はここで一元管理する（2026-12-13 お兄ちゃん指示:
// 解除ボタンは3ソース共通にできるはず）。Apple Music は MusicKit の
// ヘッドレス再生で iframe は無いが、「再生を止めて通常画面へ戻る」
// 解除操作は同じ。表示は「どれか1つでも現在の再生源なら出す」。
// 各遷移（開始・終了・ローカル再生への切替など）は updateEmbedClose()
// を呼ぶこと。Apple の active 変化はフックで受け取る（循環 import 回避）。
function updateEmbedClose() {
  const btn = $("#embedClose");
  if (btn) btn.hidden = $("#embed").hidden && !ytState.active && !amState.active;
}
// ---------- 埋め込み操作アイコン列はホバーするまで非表示 ----------
// 2026-12-15 お兄ちゃん指示: YouTube/Bandcamp のハンバーガーと eject は
// ホバーするまで表示不要。Apple Music の eject も同じ扱いに統一する
// （アイコン列 #embedTools 全体をフェードさせるので ytToggle も一緒）。
// iframe（Bandcamp/YouTube動画）上では親に pointermove が届かないため、
// 下部の #hoverZone（iframe の上に重なる帯）と #stage の移動・タップで拾い、
// 最後の操作から一定時間で自動的に消す（動画プレイヤーの操作列と同じ作法）。
// パネルを開いている間とアイコン列自体に乗っている間・フォーカス中は消さない
// （閉じるアイコンへの導線を保つ）。
const EMBED_TOOLS_HIDE_MS = 2500;
let embedToolsHideTimer = null;
let embedToolsPointerOver = false;
function showEmbedTools() {
  const tools = $("#embedTools");
  if (!tools) return;
  tools.classList.add("visible");
  if (embedToolsHideTimer) clearTimeout(embedToolsHideTimer);
  embedToolsHideTimer = setTimeout(hideEmbedTools, EMBED_TOOLS_HIDE_MS);
}
function hideEmbedTools() {
  if (embedToolsHideTimer) { clearTimeout(embedToolsHideTimer); embedToolsHideTimer = null; }
  const tools = $("#embedTools");
  if (!tools) return;
  if (embedToolsPointerOver || tools.contains(document.activeElement)) {
    embedToolsHideTimer = setTimeout(hideEmbedTools, EMBED_TOOLS_HIDE_MS);
    return;
  }
  if ($("#panel").classList.contains("open")) {
    embedToolsHideTimer = setTimeout(hideEmbedTools, EMBED_TOOLS_HIDE_MS);
    return;
  }
  tools.classList.remove("visible");
}
(function initEmbedToolsHover() {
  const stage = $("#stage");
  const zone = $("#hoverZone");
  const tools = $("#embedTools");
  if (!stage || !tools) return;
  stage.addEventListener("pointermove", showEmbedTools);
  stage.addEventListener("pointerenter", showEmbedTools);
  stage.addEventListener("touchstart", showEmbedTools, { passive: true });
  stage.addEventListener("mouseleave", hideEmbedTools);
  if (zone) {
    zone.addEventListener("mouseenter", showEmbedTools);
    zone.addEventListener("touchstart", showEmbedTools, { passive: true });
  }
  tools.addEventListener("mouseenter", () => { embedToolsPointerOver = true; showEmbedTools(); });
  tools.addEventListener("mouseleave", () => { embedToolsPointerOver = false; showEmbedTools(); });
  tools.addEventListener("focusin", showEmbedTools);
  document.documentElement.addEventListener("mouseleave", hideEmbedTools);
})();
setAppleActiveHook(() => {
  // Apple 開始時はパネルを閉じてジャケ＋ハンバーガーの形にする
  // （検索ペインから候補を選んだ直後はパネルが開いたまま残るため）
  if (amState.active) $("#panel").classList.remove("open");
  updateEmbedClose(); syncEmbedUi();
  if (amState.active) showEmbedTools();
  if (amState.active) showEmbedTools();
});
// 解除後にローカル側の表示へ戻す（タイトル・作家名・アルバム名・ジャケ・
// 進捗・再生アイコン）。stopYouTube / closeEmbed の個別復帰だけでは
// Apple の表示（ジャケ・時刻等）が残るため、共通の後始末として行う。
function restoreLocalDisplay() {
  const al = S.currentAlbum;
  const tr = al && S.qIndex >= 0 ? al.tracks[S.qIndex] : null;
  if (tr) {
    $("#nowTitle").textContent = tr.title;
    $("#nowArtist").textContent = tr.artist + (al.title ? " — " + al.title : "");
  }
  if (al) {
    $("#albumName").textContent = (al.artist ? al.artist + " — " : "") + al.title;
    refreshArtDisplay();
  } else {
    $("#albumName").textContent = t("control.noAlbum");
    $("#art").style.display = "none";
  }
  const dur = S.audio && isFinite(S.audio.duration) ? S.audio.duration : 0;
  const pos = dur ? Math.min(S.audio.currentTime || 0, dur) : 0;
  const p = dur ? (pos / dur) * 100 : 0;
  $("#curTime").textContent = fmt(pos);
  $("#durTime").textContent = fmt(dur);
  $("#edgeFill").style.width = p + "%";
  if (!S.seekScrubbing) $("#seek").value = Math.round(p * 10);
  setPlayIcon(!!(S.audio && !S.audio.paused));
  updateEmptyState();
  updateArtControls();
}
function onEmbedCloseClick() {
  closeEmbed();
  stopYouTube();
  pauseApple();
  restoreLocalDisplay();
  updateEmbedClose();
  syncEmbedUi();
}
$("#embedClose").addEventListener("click", onEmbedCloseClick);
// ---------- 【上に重なるUI】ネットからジャケ取得（ローカルにジャケが無いアルバムだけ） ----------
// 候補ソースは CORS（Access-Control-Allow-Origin: *）を確認済み:
//   iTunes Search API / mzstatic の画像 / MusicBrainz API / Cover Art Archive（archive.org へ転送後も *）
// MusicBrainz はレート制限（1req/s）配慮のため、iTunes で候補ゼロのときだけ叩く。
// ストリーミング／埋め込みがジャケ表示の持ち主か。Apple Music / YouTube /
// Bandcamp 表示中は #art がそちらのジャケなので、ローカル側の再描画
// （裏側スキャン完了・ジャケ候補取得の完了等）で上書き・非表示にしない
// （2026-12-15 実機: 起動直後に Apple Music を再生すると、裏側スキャン完了と
// ローカルアルバムのジャケ候補取得失敗が重なって最初の一回だけジャケが消えた）
function streamingArtActive() {
  return amState.active || ytState.active || !$("#embed").hidden;
}
function refreshArtDisplay() {
  if (streamingArtActive()) { updateArtControls(); return; }
  const al = S.currentAlbum;
  if (!al) { updateArtControls(); return; }
  const au = albumArtUrl(al);
  if (au) { $("#art").src = au; $("#art").style.display = "block"; }
  else if (al.netCandidates && al.netCandidates.length) {
    $("#art").src = al.netCandidates[al.netIndex || 0];
    $("#art").style.display = "block";
  } else {
    $("#art").style.display = "none";
    ensureNetArt(al);
  }
  updateArtControls();
}
function updateArtControls() {
  const al = S.currentAlbum;
  const hasNet = !!(al && al.netCandidates && al.netCandidates.length && !albumArtUrl(al) && !netArtSaved.has(al.key));
  const uiOk = $("#settings").hidden && !streamingArtActive();
  $("#artPrev").hidden = !(hasNet && al.netCandidates.length > 1 && uiOk);
  $("#artNext").hidden = !(hasNet && al.netCandidates.length > 1 && uiOk);
  $("#artSave").hidden = !(hasNet && uiOk);
}
// 候補取得の通信失敗は、連続表示で煩くならないよう1分に1回までトーストでも知らせる
let lastArtErrToastAt = 0;
function notifyArtFetchFailed() {
  if (streamingArtActive()) return; // ローカル候補の失敗をストリーミング再生中に知らせない
  const now = Date.now();
  if (now - lastArtErrToastAt < 300000) return; // MusicBrainz 503 等の連発防止に5分に1回まで
  lastArtErrToastAt = now;
  toast(t("overlay.artFetchFailedToast"), 5000);
}
async function ensureNetArt(al) {
  // S.source は検索画面のソース選択であって再生ソースではない。
  // Apple 検索後にローカル再生しても推測が止まらないよう、ここでは見ない
  // （2026-12-13 実機: 通信自体が止まって黒画面になった）
  if (!al) return;
  if (streamingArtActive()) return; // 埋め込み・ストリーミング中は走らせない（ローカル表示に戻った時に取得する）
  if (al._netState) return; // loading / done / none のいずれかなら再検索しない
  if (Date.now() - (netArtFailAt.get(al.key) || 0) < 600000) return; // 失敗直後は10分空ける（裏側スキャンで作り直されても連打しない）
  if (netArtSaved.has(al.key)) return; // 保存済みアルバムは候補取得しない
  if (albumArtUrl(al)) return;
  al._netState = "loading";
  let failed = false;
  try {
    const cands = await searchArtCandidates(al);
    al.netCandidates = cands;
    al.netIndex = 0;
    al._netState = cands.length ? "done" : "none";
    failed = !!cands.failed;
  } catch (e) {
    logError(t("overlay.logArtFetchFailed"), e);
    al.netCandidates = [];
    al._netState = "none";
    failed = true;
  }
  if (failed) { netArtFailAt.set(al.key, Date.now()); notifyArtFetchFailed(); }
  if (S.currentAlbum === al) refreshArtDisplay();
}
async function searchArtCandidates(al) {
  const artist = (al.artist || "").trim();
  const album = (al.title || "").trim();
  const urls = [];
  let fetchFailed = false; // 「候補なし」と「取得失敗」を呼び出し側が区別できるようにする
  // iTunes Search API（artworkUrl100 の 100x100bb を 1200x1200bb に差し替えて高解像度化）
  try {
    const term = encodeURIComponent([artist, album].filter(Boolean).join(" "));
    const r = await fetch(`https://itunes.apple.com/search?term=${term}&media=music&entity=album&limit=12`);
    if (r.ok) {
      const j = await r.json();
      const scored = scoreItunesResults(j.results, artist, album);
      for (const { it } of scored) {
        if (it.artworkUrl100) {
          const u = it.artworkUrl100.replace(/\/100x100bb\.(jpg|png)/, "/1200x1200bb.$1");
          if (!urls.includes(u)) urls.push(u);
        }
        if (urls.length >= 8) break;
      }
    } else { fetchFailed = true; logError(t("overlay.logItunesFailed"), new Error("HTTP " + r.status)); }
  } catch (e) { fetchFailed = true; logError(t("overlay.logItunesFailed"), e); }
  if (urls.length) { urls.failed = fetchFailed; return urls; }
  // MusicBrainz + Cover Art Archive（iTunes で候補ゼロのときだけ。検索1回＋候補の実在確認だけに留める）
  if (Date.now() < mbCooldownUntil) { urls.failed = true; return urls; }
  try {
    const q = encodeURIComponent(`releasegroup:"${escMbQuery(album)}" AND artist:"${escMbQuery(artist)}"`);
    const r = await fetch(`https://musicbrainz.org/ws/2/release-group/?query=${q}&fmt=json&limit=3`);
    if (r.ok) {
      const j = await r.json();
      for (const rg of (j["release-groups"] || [])) {
        const u = `https://coverartarchive.org/release-group/${rg.id}/front-1200`;
        try { const cr = await fetch(u); if (cr.ok && !urls.includes(u)) urls.push(u); } catch (e) { fetchFailed = true; logError(t("overlay.logCoverArtFailed"), e); }
        if (urls.length >= 3) break;
      }
    } else {
      fetchFailed = true;
      if (r.status === 503 || r.status === 429) mbCooldownUntil = Date.now() + 300000; // 5分クールダウン
      logError(t("overlay.logMusicBrainzFailed"), new Error("HTTP " + r.status));
    }
  } catch (e) { fetchFailed = true; logError(t("overlay.logMusicBrainzFailed"), e); }
  urls.failed = fetchFailed;
  return urls;
}
function stepCandidate(d) {
  const al = S.currentAlbum;
  if (!al || !al.netCandidates || al.netCandidates.length < 2) return;
  const n = al.netCandidates.length;
  al.netIndex = (((al.netIndex || 0) + d) % n + n) % n;
  $("#art").src = al.netCandidates[al.netIndex];
  $("#art").style.display = "block";
}
function onArtPrevClick() { stepCandidate(-1); }
$("#artPrev").addEventListener("click", onArtPrevClick);
function onArtNextClick() { stepCandidate(1); }
$("#artNext").addEventListener("click", onArtNextClick);
// 候補 URL が読み込めなかったら、その候補を外して次を表示する
function onArtError() {
  const al = S.currentAlbum;
  if (!al || !al.netCandidates || !al.netCandidates.length) return;
  if ($("#art").src !== al.netCandidates[al.netIndex || 0]) return; // ローカルアートのエラーは対象外
  al.netCandidates.splice(al.netIndex || 0, 1);
  al.netIndex = 0;
  refreshArtDisplay();
}
$("#art").addEventListener("error", onArtError);
// ---------- 【上に重なるUI】ジャケ画像のサイズ調整（2MB 以上なら 1920x1920 以下＋JPEG 圧縮） ----------
const ART_LIMIT = 2 * 1024 * 1024;
async function prepareArtImage(blob) {
  if (blob.size < ART_LIMIT) {
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || "image/jpeg" };
  }
  const bmp = await createImageBitmap(blob);
  let scale = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
  let quality = 0.85;
  let last = null;
  for (let i = 0; i < 8; i++) {
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const cv = document.createElement("canvas");
    cv.width = w; cv.height = h;
    cv.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const out = await new Promise((res) => cv.toBlob(res, "image/jpeg", quality));
    if (!out) break;
    last = out;
    if (out.size < ART_LIMIT) return { bytes: new Uint8Array(await out.arrayBuffer()), mime: "image/jpeg" };
    if (quality > 0.5) quality -= 0.12; else scale *= 0.8;
  }
  if (last) return { bytes: new Uint8Array(await last.arrayBuffer()), mime: "image/jpeg" };
  throw new Error(t("overlay.errImageResize"));
}
// ---------- 【上に重なるUI】「Save the album art」: アルバム全曲の mp3 に埋め込む ----------
let artSaving = false;
async function embedArtIntoTrack(tr, img) {
  if (!/\.mp3$/i.test(tr.name || "")) return "skip"; // mp3 以外は対象外
  if (!tr.handle) throw new Error(t("overlay.errNoHandle"));
  const perm = await tr.handle.requestPermission({ mode: "readwrite" });
  if (perm !== "granted") throw new DOMException(t("overlay.errWritePermission", { state: perm}), "NotAllowedError");
  const file = await tr.handle.getFile();
  const out = buildTaggedFile(await file.arrayBuffer(), img, tr);
  const w = await tr.handle.createWritable();
  await w.write(out);
  await w.close();
  // 簡易検証: サイズ一致と ID3 マジック
  const chk = await tr.handle.getFile();
  if (chk.size !== out.byteLength) throw new Error(t("overlay.errVerifySize"));
  const head = new Uint8Array(await chk.slice(0, 3).arrayBuffer());
  if (!(head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33)) throw new Error(t("overlay.errVerifyId3"));
  // メモリ上の曲とタグキャッシュにも新しいジャケを反映する
  tr.artData = img.bytes; tr.artFormat = img.mime; tr._artUrl = undefined; tr.file = chk;
  if (tr.key) {
    // 既存レコードの項目（discNo の有無など）は引き継ぎ、変わった分だけ上書きする
    const old = await cacheGetOne(tr.key).catch((e) => { logError(t("overlay.logCacheReadFailed"), e); return null; });
    const rec = Object.assign({}, old, {
      size: chk.size, mtime: chk.lastModified,
      title: tr.title, artist: tr.artist, album: tr.album,
      trackNo: tr.trackNo, duration: tr.duration,
      art: { data: img.bytes, format: img.mime },
      handle: tr.handle, dirHandle: tr.dirHandle,
    });
    if (!old && tr.discNo) rec.discNo = tr.discNo;
    await cachePutMany([[tr.key, rec]]).catch((e) => logError(t("overlay.logCacheSaveFailed"), e));
  }
  return "ok";
}
async function saveAlbumArt() {
  const al = S.currentAlbum;
  if (!al || artSaving) return;
  const cand = al.netCandidates && al.netCandidates[al.netIndex || 0];
  if (!cand) return;
  artSaving = true;
  const btn = $("#artSave");
  btn.disabled = true;
  try {
    btn.textContent = t("overlay.artFetching");
    const resp = await fetch(cand);
    if (!resp.ok) throw new Error(t("overlay.errArtworkFetch"));
    const img = await prepareArtImage(await resp.blob());
    let ok = 0, skipped = 0, failed = 0, firstError = null;
    for (let i = 0; i < al.tracks.length; i++) {
      btn.textContent = t("overlay.artEmbedding", { current: fmtNum(i + 1), total: fmtNum(al.tracks.length)});
      try {
        const r = await embedArtIntoTrack(al.tracks[i], img);
        if (r === "ok") ok++; else skipped++;
      } catch (e) {
        failed++;
        console.error(t("overlay.logEmbedFailed", { name: al.tracks[i].name}), e);
        if (!firstError) firstError = e;
      }
    }
    let msg = t("overlay.artEmbedded", { count: ok, okText: fmtNum(ok), skippedText: fmtNum(skipped), failedText: fmtNum(failed)});
    if (failed > 0 && firstError) {
      let reason = `${firstError.name || "Error"}: ${firstError.message || String(firstError)}`;
      if (reason.length > 90) reason = reason.slice(0, 90) + "…";
      msg += t("overlay.artEmbeddedReason", { reason});
    }
    toast(msg, failed > 0 ? 9000 : 5600);
    if (ok > 0) {
      // 1曲でも埋め込めたら保存済みとして扱い、Save ボタンと候補切替を消す
      // （全曲失敗・スキップのみのときはボタンを残して再試行できるようにする）
      netArtSaved.set(al.key, { data: img.bytes, format: img.mime, url: null });
      al._artUrl = undefined;
      al.netCandidates = null; al.netIndex = 0; al._netState = "done";
      refreshArtDisplay();
    }
  } catch (e) {
    console.error(t("overlay.logArtSaveFailed") + ":", e);
    toast(t("overlay.artSaveFailedToast", { error: `${e.name || "Error"}: ${e.message || e}`}), 7000);
  } finally {
    artSaving = false;
    btn.disabled = false;
    btn.textContent = t("overlay.saveArt");
    updateArtControls();
  }
}
$("#artSave").addEventListener("click", saveAlbumArt);

export { trackArtUrl, albumArtUrl, refreshArtDisplay, updateArtControls, ensureNetArt, openEmbed, closeEmbed, syncEmbedUi, embedHoverBlocked, updateEmbedClose };
