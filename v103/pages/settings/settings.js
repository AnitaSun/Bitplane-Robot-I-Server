// Bitplane Robot I — 設定（画面と隠しデバッグ画面）
// デバッグ画面は画面を4つに固定する規則のため Settings 傘下（.Settings__debug__*）。
import { S } from "../../common/state.js";
import { $, toast, logError, isImeComposing, sleepMs } from "../../common/util.js";
import { debugLog, DEBUG_LOG_MAX, fmtClock, isDebugOpen, setDebugOpen, setDebugRenderHook, persistDebugLog } from "../../common/debuglog.js";
import { openPanel } from "../control/control.js";
import { updateArtControls } from "../overlay/overlay.js";
import { pickFolder } from "../playback/local/local.js";
import { ytStartMode, setYtStartMode } from "../playback/youtube/youtube.js";
import { appleLogin, appleLogout, refreshAppleStatus } from "../playback/apple/apple.js";
import { forceAppUpdate, resolveSwVersion, isUpdateAvailable, onUpdateAvailable } from "../../common/appupdate.js";
import { APP_VERSION, RELEASE_VERSION } from "../../common/version.js";
import { t, fmtNum, getLocalePref, setLocalePref } from "../../common/i18n.js";

let debugVersion = ""; // SW キャッシュ名から解決したバージョン（openDebug で取得）

function onGearButtonClick() { $("#settings").hidden = false; openPanel(); updateArtControls(); refreshAmStatus(); refreshBcStatus(); refreshAppUpdateUi(); refreshAppVersion(); }
$("#gearBtn").addEventListener("click", onGearButtonClick);
function onSettingsBackClick() { $("#settings").hidden = true; updateArtControls(); }
$("#settingsBack").addEventListener("click", onSettingsBackClick);
$("#pickBtn").addEventListener("click", pickFolder);
$("#ytArtFirstTgl").checked = ytStartMode() === "art";
function onYtArtFirstToggleChange(e) { setYtStartMode(e.target.checked ? "art" : "video"); }
$("#ytArtFirstTgl").addEventListener("change", onYtArtFirstToggleChange);

// 言語切替（設定の先頭行）。静的文言は setLocalePref 内の applyI18n が差し替え、
// 動的な状態表示は下の localechange で再描画する
const localeSel = $("#localeSel");
if (localeSel) {
  localeSel.value = getLocalePref();
  function onLocaleSelectChange(e) { setLocalePref(e.target.value); }
  localeSel.addEventListener("change", onLocaleSelectChange);
}
// 状態表示の初期値（HTML の ja 初期テキストを現在の言語へ寄せる。
// #folderName は起動処理が前回フォルダ名で上書きすることがあるため、
// 「未設定」表示の間だけ言語切替に追随させる）
let folderUnsetText = t("settings.folderUnset");
if ($("#folderName")) $("#folderName").textContent = folderUnsetText;
if ($("#amStatus")) $("#amStatus").textContent = t("settings.checkingStatus");
function onLocaleChangeRefreshSettings() {
  if (localeSel) localeSel.value = getLocalePref();
  const fn = $("#folderName");
  if (fn && fn.textContent === folderUnsetText) {
    folderUnsetText = t("settings.folderUnset");
    fn.textContent = folderUnsetText;
  }
  refreshAmStatus();
  refreshBcStatus();
  refreshAppVersion();
  if (isDebugOpen()) { renderDebugSummary(); renderDebugLog(); }
}
document.addEventListener("localechange", onLocaleChangeRefreshSettings);


// ---------- 【設定】Apple Music ログイン（本接続） ----------
// サーバ側（リレー）に MusicKit 用トークンが未設定の間は「未設定（サーバ側）」と
// 表示する。ログインボタン自体は無効化しない: 無効のままだとクリックが
// ハンドラに届かず、節目ログも案内も出ない無言故障になるため
// （2026-12-13 実機、リレー URL ずれで未設定扱いになり固まった）。
// 押されたら状態を再確認し、準備できていれば再押下を、未設定なら
// その旨を案内する。authorize は必ず新鮮なユーザー操作の中で開く。
let amStatusSeq = 0; // 状態確認の競合防止（後から始めた確認を正とする）
let amReady = false; // MusicKit 読み込み＋configure 済みか（直近の確認結果）
async function refreshAmStatus() {
  const el = $("#amStatus");
  if (!el) return;
  const seq = ++amStatusSeq;
  el.textContent = t("settings.checkingStatus");
  let st = null;
  try {
    st = await refreshAppleStatus();
  } catch (e) {
    logError(t("settings.logAmStatusFailed"), e);
  }
  if (seq !== amStatusSeq) return; // 古い確認結果で上書きしない
  const configured = st ? !!st.configured : false;
  const loggedIn = st ? !!st.loggedIn : false;
  amReady = st ? (st.ready !== undefined ? !!st.ready : configured) : false;
  $("#amLoginBtn").hidden = loggedIn;
  $("#amLogoutBtn").hidden = !loggedIn;
  // 未設定でも無効化しない（クリック側で再確認して案内する）
  $("#amLoginBtn").disabled = false;
  el.textContent = !configured
    ? t("settings.amNotConfigured")
    : loggedIn
      ? t("common.loggedIn")
      : t("common.notLoggedIn");
  console.log(`[Bitplane Robot I] apple: settings status configured=${configured} loggedIn=${loggedIn} ready=${amReady}`);
}
async function onAppleLoginButtonClick() {
  console.log(`[Bitplane Robot I] apple: login button click ready=${amReady}`);
  if (!amReady) {
    // MusicKit 未読み込みのまま authorize へ進むとポップアップが
    // 止められ得るため、先に読み込みを済ませて再押下を案内する。
    // 未設定のままならその旨を案内して無言にしない
    await refreshAmStatus();
    toast(t(amReady ? "settings.amPressAgain" : "settings.amNotConfigured"), 4200);
    return;
  }
  try { await appleLogin(); } catch (e) { logError(t("settings.logAmLoginFailed"), e); }
  refreshAmStatus();
}
$("#amLoginBtn").addEventListener("click", onAppleLoginButtonClick);
async function onAppleLogoutButtonClick() {
  try { await appleLogout(); } catch (e) { logError(t("settings.logAmLogoutFailed"), e); }
  refreshAmStatus();
}
$("#amLogoutBtn").addEventListener("click", onAppleLogoutButtonClick);
// ---------- 【設定】Bandcamp ログイン（アプリ版のみ） ----------
// 殻のブリッジ（window.bandcampSession）がある場合だけログインできる。
// ログイン状態だと購入済みアルバムで Buy→Download 表示になり、購入済み
// 楽曲の再生制限も受けにくくなるため、導線を復活させた（2026-12-13）。
// ブラウザ版ではブリッジが無いので、欄は出したままボタン無効＋その旨表示。
// ログイン自体は殻が開く専用ウィンドウで Bandcamp サイト上に行い、
// ここでは状態表示とウィンドウを開く導線だけを持つ（認証情報は扱わない）。
const bcBridge = (typeof window !== "undefined" && window.bandcampSession) ? window.bandcampSession : null;
async function refreshBcStatus() {
  const el = $("#bcStatus");
  if (!el) return;
  if (!bcBridge) {
    $("#bcLoginBtn").disabled = true;
    el.textContent = t("settings.bcAppOnly");
    return;
  }
  el.textContent = t("settings.checkingStatus");
  try {
    const st = await bcBridge.loginState();
    el.textContent = st && st.loggedIn
      ? (st.username ? t("settings.bcLoggedInAs", { username: st.username }) : t("common.loggedIn"))
      : t("common.notLoggedIn");
  } catch (e) {
    logError(t("settings.logBcStatusFailed"), e);
    el.textContent = t("settings.bcStatusUnknown");
  }
}
if (bcBridge) {
  function onBandcampLoginButtonClick() {
    try { bcBridge.openLogin(); } catch (e) { logError(t("settings.logBcOpenLoginFailed"), e); }
    toast(t("settings.bcLoginWindowOpened"), 4200);
  }
  $("#bcLoginBtn").addEventListener("click", onBandcampLoginButtonClick);
  refreshBcStatus();
} else {
  refreshBcStatus();
}
// ---------- 【設定】アプリを最新版に更新（強制リロード） ----------
// 起動時に新版が検知されていたらボタンへ目印（ドット）と注記を出す。
// 現在の SW バージョンはキャッシュ名から解決してボタンの横に小さく出す。
function refreshAppUpdateUi() {
  const avail = isUpdateAvailable();
  const dot = $("#appUpdateDot");
  if (dot) dot.hidden = !avail;
  const note = $("#appUpdateNote");
  if (note) note.hidden = !avail;
}
let cachedSwVersion = ""; // 一度解決した SW 版（言語切替時の即時再描画用）
async function refreshAppVersion() {
  const el = $("#appVersion");
  if (!el) return;
  const render = () => {
    el.textContent = t("settings.currentVersion", { version: RELEASE_VERSION + " (" + APP_VERSION + ")" })
      + (cachedSwVersion && cachedSwVersion !== APP_VERSION
        ? t("settings.currentVersionSw", { version: cachedSwVersion }) : "");
  };
  render();
  if (cachedSwVersion) return;
  // 表示の主役は「いま動いているページの版」（version.js）。SW のキャッシュ名は
  // 中身と食い違うことがある（2026-12-05 の混在事故）ため、違うときだけ併記して
  // 不整合に気づけるようにする。SW 版はインストール直後は解決できないことが
  // あるため、取れない間は少し待って再試行する
  let sw = "";
  for (let i = 0; i < 6 && !sw; i++) {
    sw = await resolveSwVersion();
    if (!sw) await sleepMs(700);
  }
  if (sw) { cachedSwVersion = sw; render(); }
}
onUpdateAvailable(refreshAppUpdateUi);
refreshAppUpdateUi();
refreshAppVersion();
async function onAppUpdateButtonClick() {
  toast(t("settings.updatingToast"), 3000);
  await forceAppUpdate();
}
$("#appUpdateBtn").addEventListener("click", onAppUpdateButtonClick);

// ---------- 【設定】隠しデバッグ画面（↑↑↓↓ で開閉） ----------
// 画面は4つに固定する規則のため、デバッグ画面は Settings 画面傘下として命名する
// （.Settings__debug__*）。ジャケ全体を覆うオーバーレイとして #debugPanel を出す。
const DEBUG_SEQ = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"];
// キー列マッチの純粋関数: pos は「ここまで一致した長さ」。hit=true でシーケンス完成。
function debugSeqStep(pos, key) {
  const p = (key === DEBUG_SEQ[pos]) ? pos + 1 : (key === DEBUG_SEQ[0] ? 1 : 0);
  if (p >= DEBUG_SEQ.length) return { pos: 0, hit: true };
  return { pos: p, hit: false };
}
let debugSeqPos = 0;
function onDocumentKeydownDebugSeq(e) {
  if (isImeComposing(e)) return; // 変換中のキーはアプリのショートカットに使わない
  if (e.key === "Escape") { if (isDebugOpen()) closeDebug(); return; }
  if (e.repeat) return; // 長押しのリピートは数えない
  const r = debugSeqStep(debugSeqPos, e.key);
  debugSeqPos = r.pos;
  if (r.hit) toggleDebug();
}
document.addEventListener("keydown", onDocumentKeydownDebugSeq);
function toggleDebug() { if (isDebugOpen()) closeDebug(); else openDebug(); }
function openDebug() {
  setDebugOpen(true);
  $("#debugPanel").hidden = false;
  renderDebugSummary();
  renderDebugLog();
  // バージョンは SW のキャッシュ名（square-player-vXX）から取れる範囲で解決する
  if ("caches" in window) {
    caches.keys().then((ks) => {
      const k = ks.find((x) => x.indexOf("square-player") === 0);
      if (k) { debugVersion = k.replace("square-player-", ""); if (isDebugOpen()) renderDebugSummary(); }
    }).catch((e) => console.warn("[Bitplane Robot I] " + t("settings.logSwCacheResolveFailed") + ":", e));
  }
  console.log("[Bitplane Robot I] debug open");
}
function closeDebug() {
  setDebugOpen(false);
  $("#debugPanel").hidden = true;
}
function renderDebugSummary() {
  const el = $("#debugSummary");
  if (!el) return;
  const total = S.albums.reduce((s, a) => s + a.tracks.length, 0);
  const cur = S.currentAlbum && S.qIndex >= 0 && S.currentAlbum.tracks[S.qIndex] ? S.currentAlbum.tracks[S.qIndex] : null;
  const syncEl = $("#syncStatus");
  el.textContent = [
    t("settings.debugVersionLine", { page: APP_VERSION, sw: debugVersion || "…" }),
    t("settings.debugUaLine", { ua: navigator.userAgent }),
    t("settings.debugFolderLine", {
      folder: S.rootHandle ? S.rootHandle.name : t("settings.folderUnset"),
      support: t(window.showDirectoryPicker ? "settings.debugPickerSupported" : "settings.debugPickerUnsupported"),
    }),
    t("settings.debugLibraryLine", { albums: fmtNum(S.albums.length), tracks: fmtNum(total) }),
    t("settings.debugNowPlayingLine", { track: cur ? `${cur.title} — ${cur.artist}` : "—" })
      + (S.currentAlbum ? t("settings.debugAlbumSuffix", { album: S.currentAlbum.title }) : ""),
    t("settings.debugSyncLine", { state: syncEl && syncEl.textContent ? syncEl.textContent : "—" }),
    t("settings.debugLogLine", { count: debugLog.length, countText: fmtNum(debugLog.length), maxText: fmtNum(DEBUG_LOG_MAX) }),
  ].join("\n");
}
// ログ一覧を新しい順に描く。ログ本文は text node で入れる（HTML として解釈させない）
function renderDebugLog() {
  const box = $("#debugLog");
  if (!box) return;
  const frag = document.createDocumentFragment();
  for (let i = debugLog.length - 1; i >= 0; i--) {
    const e = debugLog[i];
    const row = document.createElement("div");
    row.className = "Settings__debug__entry" + (e.level !== "log" ? " " + e.level : "");
    const time = document.createElement("span");
    time.className = "Settings__debug__time";
    time.textContent = fmtClock(e.ts) + " ";
    row.appendChild(time);
    row.appendChild(document.createTextNode(`[${e.level}] ${e.text}`));
    frag.appendChild(row);
  }
  box.innerHTML = "";
  box.appendChild(frag);
  if (isDebugOpen()) renderDebugSummary();
}
$("#debugClose").addEventListener("click", closeDebug);
function onDebugClearButtonClick() {
  debugLog.length = 0;
  persistDebugLog();
  renderDebugLog();
  renderDebugSummary();
  toast(t("settings.debugLogCleared"));
}
$("#debugClear").addEventListener("click", onDebugClearButtonClick);
async function onDebugCopyButtonClick() {
  const lines = debugLog.map((e) => `${fmtClock(e.ts)} [${e.level}] ${e.text}`);
  const text = t("settings.debugLogHeader", { count: debugLog.length, countText: fmtNum(debugLog.length) })
    + "\n" + t("settings.debugVersionLine", { page: APP_VERSION, sw: debugVersion || "?" })
    + "\n" + t("settings.debugUaLine", { ua: navigator.userAgent }) + "\n\n" + lines.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast(t("settings.debugLogCopied"));
  } catch (e) {
    // clipboard API が使えない環境向けのフォールバック
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); toast(t("settings.debugLogCopied")); }
    catch (e2) { toast(t("settings.debugCopyFailed"), 3600); }
    ta.remove();
  }
}
$("#debugCopy").addEventListener("click", onDebugCopyButtonClick);

// デバッグログ収集（common/debuglog.js）から再描画を受けられるよう登録する
setDebugRenderHook(renderDebugLog);
