// Bitplane Robot I — 起動（main）
// 画面ごとの HTML フラグメントを配置してから、機能モジュールを読み込む。
// デバッグログ収集だけは、他のモジュールのログも拾えるよう最初に評価する。
import "./common/debuglog.js";
import { $, logError, notifyShellAspect } from "./common/util.js";
import { kvGet} from "./common/db.js";
import { S, STORAGE_KEYS } from "./common/state.js";
import { initSidePanelHost} from "./common/sidepanel.js";
import { initUpdateCheck, setPlaybackProbe, parseAppVersionStamp, findVersionMismatches, healVersionMismatch } from "./common/appupdate.js";
import { APP_VERSION } from "./common/version.js";
import { t, applyI18n } from "./common/i18n.js";

// 読み込んだフラグメントの版スタンプ（url → "vXX"）。起動時の整合性チェック用
const fragmentStamps = {};
async function loadFragment(url, parent) {
// SW が居ない読み直し（修復時など）でも HTTP キャッシュの古い応答を掴まない
// よう、フラグメントは常に再検証して取る（SW が居れば SW 側が応答する）
const res = await fetch(url, { cache: "no-cache" });
if (!res.ok) throw new Error(t("common.fragmentLoadFailed", { url, status: res.status }));
const text = await res.text();
fragmentStamps[url] = parseAppVersionStamp(text);
const tpl = document.createElement("template");
tpl.innerHTML = text.trim();
parent.append(...tpl.content.childNodes);
}

(async () => {
try {
// 起動・再読み込み時は常に正方形（YouTube動画の16:9のまま再起動しない）
notifyShellAspect("square");
const stage = $("#stage");
// #stage 直下の並び: #jacket（トップ）→ #panel（コントロール＋検索＋サイドパネル）
// → オーバーレイ系 → #settings / #debugPanel（設定）。重なりは z-index で決まる。
await loadFragment("pages/home/home.html", stage);
await loadFragment("pages/control/control.html", stage);
const panel = $("#panel");
// 曲リスト（local再生ページ）は #mainPane 内、パネルボタン行の下
await loadFragment("pages/playback/local/local.html", $("#mainPane"));
await loadFragment("pages/search/search.html", panel);
await loadFragment("pages/buy/buy.html", panel);
await loadFragment("pages/artist/artist.html", panel);
await loadFragment("pages/comments/comments.html", panel);
await loadFragment("pages/media/media.html", panel);
await loadFragment("pages/discography/discography.html", panel);
// 再生ページの面（Bandcamp埋め込み／YouTubeレイヤ）とオーバーレイ。
// 重なりは z-index で決まるため、この順で従来と同じ見た目になる
await loadFragment("pages/playback/bandcamp/bandcamp.html", stage);
await loadFragment("pages/overlay/overlay.html", stage);
await loadFragment("pages/playback/youtube/youtube.html", stage);
await loadFragment("pages/playback/apple/apple.html", stage);
await loadFragment("pages/settings/settings.html", stage);
// フラグメント配置後に静的文言（data-i18n）を現在の言語へ差し替える
applyI18n(document);

// 機能モジュール（トップレベルでイベント登録を行う。依存グラフは local から辿る）
const local = await import("./pages/playback/local/local.js");
await import("./pages/home/home.js");
await import("./pages/overlay/overlay.js");
const control = await import("./pages/control/control.js");
await import("./pages/search/search.js");
await import("./pages/settings/settings.js");

// サイドパネル基盤と各パネル
initSidePanelHost({ openPanel: control.openPanel});
await import("./pages/buy/buy.js");
await import("./pages/artist/artist.js");
await import("./pages/comments/comments.js");
await import("./pages/media/media.js");
await import("./pages/discography/discography.js");

await startup(local);
} catch (e) {
logError(t("common.initFailed"), e);
}
})();

// 再接続待ちのフォルダ名表示は言語切替に追随させる（再接続ボタンが
// 見えている間だけ。接続済み表示は local.js 側がフォルダ名そのものを出す）
let pendingReconnectName = "";
document.addEventListener("localechange", () => {
  const btn = $("#reconnectBtn");
  if (pendingReconnectName && btn && !btn.hidden) {
    $("#folderName").textContent = t("common.folderReconnectWaiting", { name: pendingReconnectName });
  }
});

// ---------- 初期化 ----------
async function startup(local) {
const h = await kvGet(STORAGE_KEYS.rootHandle).catch((e) => { logError(t("common.prevFolderLoadFailed"), e); return null;});
if (h) {
pendingReconnectName = h.name;
$("#folderName").textContent = t("common.folderReconnectWaiting", { name: h.name });
// 許可が既に付与されていれば、キャッシュから即表示し、裏側で差分チェックする
let granted = false;
try { granted = (await h.queryPermission({ mode: "read"})) === "granted";} catch (e) { logError(t("common.folderPermissionCheckFailed"), e);}
if (granted) { local.startLibrary(h);}
else { $("#reconnectBtn").hidden = false;}
}
if ("serviceWorker" in navigator) {
try {
    // SW は /player/sw.js（スコープ /player/）。資産は版フォルダに閉じ込め、
    // ルートページ・パネルページ・版フォルダの全てをこの1本が制御する。
    // document.baseURI はどちらの入口でも版フォルダを指すため "../sw.js"。
    const reg = await navigator.serviceWorker.register(new URL("../sw.js", document.baseURI).href);
    initUpdateCheck(reg);
    // 旧方式（版フォルダ内 SW）の登録が残っていたら掃除する。initUpdateCheck
    // より前に await を挟むと、初回 claim の controllerchange を取り逃がして
    // 次の更新検知まで無視してしまうため、掃除は後ろで非同期に行う
    navigator.serviceWorker.getRegistrations().then((regs) => Promise.all(
      regs.filter((r) => /\/v[0-9]+\/$/.test(new URL(r.scope).pathname)).map((r) => r.unregister().catch(() => false)),
    )).catch(() => {});
  } catch (e) { logError(t("common.swRegisterFailed"), e);}
}
// 更新の自動反映に使う再生状態の問い合わせ先（再生中・YouTube 表示中・
// 埋め込み表示中は「手が離せない」ので自動リロードしない）
setPlaybackProbe(() => {
const busyAudio = !!(S.audio && !S.audio.paused && !S.audio.ended);
const embedEl = $("#embed"), ytEl = $("#ytLayer");
return busyAudio || (embedEl && !embedEl.hidden) || (ytEl && !ytEl.hidden);
});
// 版の整合性チェック: 動いている JS の版（APP_VERSION）と、実際に供給された
// フラグメント／文書の版スタンプが食い違っていたら「混在」として自動修復する。
// SW のキャッシュ名だけでは中身の混在に気づけない（2026-12-05 実機事故）。
try {
const stamps = Object.assign({}, fragmentStamps);
const meta = document.querySelector('meta[name="app-version"]');
stamps["index.html"] = meta ? (meta.getAttribute("content") || "") : "";
const bad = findVersionMismatches(stamps, APP_VERSION);
if (bad.length) {
await healVersionMismatch(APP_VERSION + " vs " + bad.map((k) => k + "=" + (stamps[k] || t("common.versionNone"))).join(","));
}
} catch (e) { logError(t("common.versionCheckFailed"), e);}
// 起動完了を index.html のウォッチドッグへ知らせる（立たなければ混在表示が出る）
window.__appReady = true;
if (window.__bootTimer) { clearTimeout(window.__bootTimer); window.__bootTimer = null;}
}
