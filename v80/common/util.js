// Bitplane Robot I — 小さな道具と共通UI（toast / 状態表示 / アイコン）
import { t } from "./i18n.js";

export const $ = (s) => document.querySelector(s);
export const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
// MusicBrainz へのリクエスト間隔（レート制限 1req/s への配慮。order.js / resolver.js 共用）
export const MB_REQUEST_INTERVAL_MS = 1100;
// MusicBrainz 検索クエリの引用符内に入れる文字列の無害化（" と \ を空白に）
export const escMbQuery = (s) => String(s).replace(/["\\]/g, " ").trim();

// ---------- エラー報告 ----------
// 方針: エラーは握り潰さない。起きたエラーは必ずここを通して console.error に出し
// （console はデバッグ画面のリングバッファにも残る）、ユーザーの操作に関わる失敗は
// 呼び出し側でトーストでも知らせる。読み込みの節目のログも console.log で残す
// （2026-12-03 の「読み込みの瞬間にログを出す」要望の本実装）。
export function logError(context, e) {
console.error("[Bitplane Robot I] " + context + ":", (e && e.name? e.name + ": ": "") + (e && e.message? e.message: String(e)));
}

// ---------- toast ----------
let toastTimer = null;
export function toast(msg, ms = 2600) {
const t = $("#toast");
t.textContent = msg; t.hidden = false;
clearTimeout(toastTimer);
if (ms > 0) toastTimer = setTimeout(() => (t.hidden = true), ms);
}

// ---------- ライブラリ状態テキストの二重表示 ----------
// 状態テキストは設定画面（#libStatus）と空状態画面（#libStatusEmpty）の両方へ出す。
// 初回スキャン中は設定画面に辿り着けない時間帯があるため、進捗を空状態でも見せる。
export function setLibStatus(text) {
$("#libStatus").textContent = text;
const sub = $("#libStatusEmpty");
if (sub) { sub.textContent = text; sub.hidden =!text;}
}

// ---------- 同期状態表示（設定画面の Your Computer 欄） ----------
let lastSyncState = "";
export function setSyncState(state) {
lastSyncState = state;
const el = $("#syncStatus");
if (!el) return;
el.textContent =
state === "checking"? t("common.syncChecking"):
state === "done"? t("common.syncDone"):
state === "error"? t("common.syncError"): "";
}
// 同期状態表示は言語切替に追随させる（最後の状態を出し直す）
document.addEventListener("localechange", () => { if (lastSyncState) setSyncState(lastSyncState); });

function fmt(sec) {
if (!isFinite(sec) || sec == null) return "0:00";
sec = Math.max(0, Math.round(sec));
return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}
// __FMT_END__

// ---------- UI アイコン（Font Awesome Free 6.5.2 Solid の SVG パスを inline SVG 化） ----------
// Font Awesome Free License: Icons: CC BY 4.0, Code: MIT License. Copyright Fonticons, Inc. https://fontawesome.com
// webfont / CDN は使わず、必要なアイコンだけをここに埋め込む（オフライン動作・Electron 配布のため）。
// 色は fill: currentColor で各所の CSS（CSS Variables）に追随する。
function faSvg(viewBox, d) {
return `<svg viewBox="${viewBox}" aria-hidden="true"><path fill="currentColor" d="${d}"/></svg>`;
}
const ICON_PLAY = faSvg("0 0 384 512", "M73 39c-14.8-9.1-33.4-9.4-48.5-.9S0 62.6 0 80V432c0 17.4 9.4 33.4 24.5 41.9s33.7 8.1 48.5-.9L361 297c14.3-8.7 23-24.2 23-41s-8.7-32.2-23-41L73 39z");
const ICON_PAUSE = faSvg("0 0 320 512", "M48 64C21.5 64 0 85.5 0 112V400c0 26.5 21.5 48 48 48H80c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H48zm192 0c-26.5 0-48 21.5-48 48V400c0 26.5 21.5 48 48 48h32c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H240z");
export const ICON_MUSIC = faSvg("0 0 512 512", "M499.1 6.3c8.1 6 12.9 15.6 12.9 25.7v80V368c0 44.2-43 80-96 80s-96-35.8-96-80s43-80 96-80c11.2 0 22 1.6 32 4.6V147L192 223.8V432c0 44.2-43 80-96 80s-96-35.8-96-80s43-80 96-80c11.2 0 22 1.6 32 4.6V200 128c0-14.1 9.3-26.6 22.8-30.7l320-96c9.7-2.9 20.2-1.1 28.3 5z");
// 再生ボタンのアイコン切替（再生中は pause、停止中は play を出す）
export function setPlayIcon(playing) {
$("#playBtn").innerHTML = playing? ICON_PAUSE: ICON_PLAY;
}

// IME 変換中のキーイベント判定。変換候補の選択（↑↓）や確定（Enter）などが
// アプリ側のグローバルなキーハンドラに漏れないよう、各ハンドラの先頭で使う。
// key === "Process" / keyCode 229 は、isComposing が立たない環境向けの保険。
function isImeComposing(e) {
return e.isComposing === true || e.key === "Process" || e.keyCode === 229;
}
// __UTIL_END__

export { fmt, isImeComposing };

// ---------- 殻（C# / Electron）へのステージ形状の通知 ----------
// YouTube 動画表示は 16:9、ジャケ表示・通常表示は正方形（2026-12-13
// お兄ちゃん指示）。殻が居れば window.windowControls.setAspect(mode) で
// ウィンドウ自体をリサイズしてもらう。ブラウザ単体では何も起きない
// （ステージの形は CSS の body.yt-video-mode が受け持つ）ので、
// 殻が無い・古い殻で setAspect が無い場合も壊れないよう握って捨てる。
export function notifyShellAspect(mode) {
  try {
    const wc = window.windowControls;
    if (wc && typeof wc.setAspect === "function") wc.setAspect(mode === "video" ? "video" : "square");
  } catch (e) { logError(t("common.shellAspectFailed"), e); }
}
