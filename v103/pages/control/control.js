// Bitplane Robot I — コントロールUI（シーク・選曲など物理プレイヤーのコントロール相当）
// パネルの開閉もここが持つ（ステージ／ウィンドウ基準で制御し、ウィンドウ外への離脱も検出する）。
import { S, isScanning } from "../../common/state.js";
import { $, fmt, ICON_MUSIC } from "../../common/util.js";
import { ensureTrackOrder, updateOrderStatus, setTracklistRenderHook } from "../../common/order.js";
import { refreshArtDisplay, syncEmbedUi, updateArtControls, embedHoverBlocked } from "../overlay/overlay.js";
import { playTrack, next, prev } from "../playback/local/local.js";
import { ytState, ytTogglePlay } from "../playback/youtube/youtube.js";
import { amState, appleTogglePlay, appleNext, applePrev, appleSeekFraction } from "../playback/apple/apple.js";
import { t } from "../../common/i18n.js";

// アルバム名欄は選択中アルバム名を出す動的表示のため data-i18n は付けず、
// 未選択のときだけここで言語に合わせて描く（Apple Music / YouTube 再生中は
// その題名が入っているので触らない）
function renderNoAlbum() {
  if (!S.currentAlbum && !amState.active && !ytState.active) $("#albumName").textContent = t("control.noAlbum");
}
renderNoAlbum();
document.addEventListener("localechange", renderNoAlbum);

function selectAlbum(al, autoplay = true) {
  S.currentAlbum = al; S.qIndex = -1;
  $("#albumName").textContent = (al.artist ? al.artist + " — " : "") + al.title;
  renderTracklist();
  refreshArtDisplay();
  ensureTrackOrder(al); // 曲順が未確定なら外部DBへ取りに行く（状態表示も更新される）
  if (autoplay && al.tracks.length) playTrack(0);
}
function renderTracklist() {
  const el = $("#tracklist"); el.innerHTML = "";
  if (!S.currentAlbum) return;
  S.currentAlbum.tracks.forEach((tr, i) => {
    const row = document.createElement("div");
    row.className = "Control__tracklist__row" + (i === S.qIndex ? " playing" : "");
    row.innerHTML = `<span class="Control__tracklist__no">${tr.trackNo || i + 1}</span>
      <span class="Control__tracklist__info"><span class="Control__tracklist__title"></span><span class="Control__tracklist__artist"></span></span>
      ${i === S.qIndex ? `<span class="Control__tracklist__eq">${ICON_MUSIC}</span>` : ""}<span class="Control__tracklist__duration">${tr.duration ? fmt(tr.duration) : ""}</span>`;
    row.querySelector(".Control__tracklist__title").textContent = tr.title;
    row.querySelector(".Control__tracklist__artist").textContent = tr.artist;
    function onTrackRowClick() { playTrack(i); }
    row.addEventListener("click", onTrackRowClick);
    el.appendChild(row);
  });
  updateOrderStatus();
}

// ドラッグ中だけ timeupdate 側のつまみ更新を止める。フォーカス（activeElement）で
// 判定すると、シーク後にフォーカスが残ったまま曲が切り替わってもつまみが
// 前の位置に凍り、表示時刻と食い違う（2026-12-13 実機報告）。
function onSeekPointerDown() { S.seekScrubbing = true; }
$("#seek").addEventListener("pointerdown", onSeekPointerDown);
function onWindowPointerUpEndSeekScrub() { S.seekScrubbing = false; }
window.addEventListener("pointerup", onWindowPointerUpEndSeekScrub);
function onWindowPointerCancelEndSeekScrub() { S.seekScrubbing = false; }
window.addEventListener("pointercancel", onWindowPointerCancelEndSeekScrub);
function onSeekChange() { S.seekScrubbing = false; }
$("#seek").addEventListener("change", onSeekChange);
function onSeekInput(e) {
  if (amState.active) { appleSeekFraction(e.target.value / 1000); return; }
  if (S.audio.duration) S.audio.currentTime = (e.target.value / 1000) * S.audio.duration;
}
$("#seek").addEventListener("input", onSeekInput);
function onPlayButtonClick() {
  if (amState.active) { appleTogglePlay(); return; } // Apple Music 再生中はパネルのボタンで Apple Music を操作する
  if (ytState.active) { ytTogglePlay(); return; } // YouTube 表示中はパネルのボタンで YouTube を操作する
  if (!S.currentAlbum) return;
  if (S.qIndex < 0) { playTrack(0); return; }
  S.audio.paused ? S.audio.play() : S.audio.pause();
}
$("#playBtn").addEventListener("click", onPlayButtonClick);
function onNextButtonClick() { if (amState.active) { appleNext(); return; } next(false); }
$("#nextBtn").addEventListener("click", onNextButtonClick);
function onPrevButtonClick() { if (amState.active) { applePrev(); return; } prev(); }
$("#prevBtn").addEventListener("click", onPrevButtonClick);
function onSurfaceClick(e) {
  if (!$("#settings").hidden) return;
  if (e.target.closest("button") || e.target.closest("#settings") || e.target.closest("input") || e.target.closest("label")) return;
  if (!$("#embed").hidden) return;
  if (amState.active) { appleTogglePlay(); return; } // Apple Music のジャケ面クリックは Apple Music の再生/停止
  if (!$("#ytLayer").hidden) { ytTogglePlay(); return; } // YouTube のジャケ面クリックは YouTube の再生/停止
  if (!S.currentAlbum) return;
  if (S.qIndex < 0) { playTrack(0); return; }
  S.audio.paused ? S.audio.play() : S.audio.pause();
}
$("#jacket").addEventListener("click", onSurfaceClick);
$("#ytLayer").addEventListener("click", onSurfaceClick);
$("#hoverZone").addEventListener("click", onSurfaceClick);
function stepAlbum(d) {
  if (!S.albums.length) return;
  let i = S.currentAlbum ? S.albums.indexOf(S.currentAlbum) : 0;
  i = (i + d + S.albums.length) % S.albums.length;
  selectAlbum(S.albums[i], true);
}
function onAlbumNextClick() { stepAlbum(1); }
$("#albumNext").addEventListener("click", onAlbumNextClick);
function onAlbumPrevClick() { stepAlbum(-1); }
$("#albumPrev").addEventListener("click", onAlbumPrevClick);
if ("mediaSession" in navigator) {
  try {
    function onMediaSessionNextTrack() { if (amState.active) appleNext(); else next(false); }
    navigator.mediaSession.setActionHandler("nexttrack", onMediaSessionNextTrack);
    function onMediaSessionPrevTrack() { if (amState.active) applePrev(); else prev(); }
    navigator.mediaSession.setActionHandler("previoustrack", onMediaSessionPrevTrack);
  } catch (e) { console.warn("[Bitplane Robot I] " + t("control.logMediaSessionFailed") + ":", e); }
}

// ---------- 【コントロールUI】パネル開閉（ステージ基準で制御し、ウィンドウ外への離脱も検出する） ----------
// 以前は #jacket の mouseenter で閉じタイマーを打ち消していたが、パネル（#jacket の
// 兄弟要素）からジャケットへポインタを移すたびに閉じ予約が消え、そのままウィンドウ外へ
// 出るとパネルが開いたまま残るバグがあった。開閉はステージ／ウィンドウ基準で制御する。
const panel = $("#panel");
// 埋め込み表示中はパネルの出し分けが変わる（2026-12-05 ユーザー決定）: iframe が
// ステージ全面を覆い、実マウスでは iframe 上の pointermove が親に届かないため
// ホバー開閉は成立しない。埋め込み中はホバーで開かず・ホバー離脱で閉じず、
// 下部中央のハンバーガーアイコン（明示操作）でだけ開き、同じ席の閉じる
// アイコンでだけ閉じる。ローカル再生時は従来どおり。
// 「埋め込み表示中か」の判定は overlay.js の共通 embedActive() を使う
// （汎用埋め込み #embed と YouTube #ytLayer の両方が対象。2026-12-10 共通化）。
function openPanel(explicit) {
  // 空状態（#noart 表示中＝フォルダ未選択）の間は原則開かない。全面オーバーレイのパネルが
  // 「フォルダを選ぶ」「前回のフォルダを再接続」ボタンを覆って押せなくなるため
  // （Electron 版の初回起動で実際に踏んだ。ブラウザ版でも新規プロファイルでは同じ）。
  // 例外: スキャン実行中は開ける。初回スキャンは S.albums が埋まるまで #noart が出続けるが、
  // その間も進捗の確認と設定の歯車に辿り着ける必要がある（2026-12-03 お兄ちゃん実機報告）。
  // スキャンしていない空状態（未選択・再接続待ち）では従来どおりブロックする。
  // 例外2: ユーザーが明示的に開く操作をしたとき（検索ボタンのクリック、空状態の検索導線）は
  // 開ける。ホバー系の呼び出しは引数にイベントオブジェクトが渡るため、
  // 厳密に true のときだけ例外として扱い、ホバーのブロックは維持する。
  if ($("#noart").style.display !== "none" && !isScanning() && explicit !== true) return;
  // 埋め込み中はホバーで開かない（明示操作＝下部中央のアイコン／検索ボタン等だけ許可）。
  // ただし YouTube ジャケ表示中はローカル同様ホバーで開く（embedHoverBlocked が除外する）
  if (embedHoverBlocked() && explicit !== true) return;
  panel.classList.add("open");
  syncEmbedUi();
}
// 閉じる側は遅延なしで即消す（2026-12-02 お兄ちゃん指示で 700ms タイマーを廃止）
function closePanel(force) {
  // 埋め込み中はホバー離脱で閉じない（閉じるアイコン等の明示操作＝force のときだけ閉じる）。
  // YouTube ジャケ表示中はローカル同様マウスアウトで閉じる
  if (embedHoverBlocked() && force !== true) return;
  // 設定を開いている間は閉じない（設定はパネルの上に重なるので、戻ったとき開いたままにする）。
  // ただし「ポインタがステージ／ウィンドウの外へ出た」場合は下の
  // closeSettingsOnLeave が先に設定を閉じるため、ここには設定を閉じた
  // 状態で到達し、パネルも続けて閉じる（設定だけ残る問題の修正経路）。
  if (!$("#settings").hidden) return;
    panel.classList.remove("open");
  syncEmbedUi();
}
// 設定を開いている間は、ステージ内のポインタ移動では閉じない（設定は
// フォーム画面で、Back で戻るのが基本。上の抑止もそのためのもの）。
// 一方、ポインタがステージ／ウィンドウの外へ出た場合は、他パネルと
// 挙動を揃えて設定ごと閉じる。以前は設定を閉じる経路が Back ボタン
// しか無く、ウィンドウ外へのマウスアウトでは設定画面（とその下の
// パネル）が開いたまま残り続けた（2026-12-10 お兄ちゃん実機報告。
// 原因は closePanel の設定中抑止が離脱経路まで塞いでいたこと）。
// 後処理は Back ボタンと同じ（updateArtControls でアート側を戻す）。
function closeSettingsOnLeave() {
  const st = $("#settings");
  if (st.hidden) return;
  st.hidden = true;
  updateArtControls();
}
// 埋め込み中のパネル開閉は下部中央のハンバーガー／閉じるアイコンでだけ行う
function onPanelShowButtonClick() { openPanel(true); }
$("#panelShowBtn").addEventListener("click", onPanelShowButtonClick);
function onPanelCloseButtonClick() { closePanel(true); }
$("#panelCloseBtn").addEventListener("click", onPanelCloseButtonClick);
$("#hoverZone").addEventListener("mouseenter", openPanel);
$("#hoverZone").addEventListener("mouseleave", closePanel);
panel.addEventListener("mouseenter", openPanel);
panel.addEventListener("mouseleave", closePanel);
// 開く側はステージ全体でも拾う: ウィンドウ外からどの辺を通って入ってきても、
// ステージ上の pointerenter / pointermove で必ず開く（hoverZone だけだと入る位置で取りこぼした）
$("#stage").addEventListener("pointerenter", openPanel);
$("#stage").addEventListener("pointermove", openPanel);
// ステージ全体からポインタが出たら閉じる（ジャケット上から直接外へ出る経路の取りこぼし対策）。
// 設定を開いている場合は、離脱時に設定も一緒に閉じる（closeSettingsOnLeave）
function onStageMouseLeave() { closeSettingsOnLeave(); closePanel(); }
$("#stage").addEventListener("mouseleave", onStageMouseLeave);
// ウィンドウ（ドキュメント）自体からポインタが出たことを確実に拾う
function onDocumentMouseLeave() { closeSettingsOnLeave(); closePanel(); }
document.documentElement.addEventListener("mouseleave", onDocumentMouseLeave);
function onWindowMouseOut(e) { if (!e.relatedTarget) { closeSettingsOnLeave(); closePanel(); } }
window.addEventListener("mouseout", onWindowMouseOut);

setTracklistRenderHook(renderTracklist);

setTracklistRenderHook(renderTracklist);

export { selectAlbum, renderTracklist, openPanel };
