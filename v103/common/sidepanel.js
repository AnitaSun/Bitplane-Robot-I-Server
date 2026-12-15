// Bitplane Robot I — サイドパネル基盤（ホスト）
// コントロール画面から開く各パネル（購入リンク / 作者情報 / コメント / メディア /
// ディスコグラフィ）は子ウィンドウ（panel.html）に出す。殻版はブリッジ
// （window.panelWindow）経由、ブラウザ版（PWA）は window.open の名前付き
// ウィンドウで開き、既に開いていれば postMessage でパネル／文脈を切り替える。
// ポップアップがブロックされた場合だけ、従来どおり #panel 内のペインとして
// #mainPane / #searchPane と表示を切り替えるフォールバックになる。
// パネル本体は pages/<name>/ に HTML/js/css が 1:1 で独立しており、ホストへの
// 登録（registerSidePanel）だけで連携する。単独表示ページ（panel-main.js）は
// getSidePanelDef で登録済み定義を取り出して onShow を呼ぶ。
// ホストはホスト側の都合（ペインの出し分け・Back ボタン・開くボタンの配線）だけを持ち、
// パネルの中身には触らない。openPanel は control.js のものを使うが、モジュール評価順の
// 都合で import せず、initSidePanelHost で注入してもらう。
import { S} from "./state.js";
import { $} from "./util.js";
import { t } from "./i18n.js";

const panels = new Map(); // id -> { def, pane}
let activeId = null;
let openPanelFn = null;

// ---------- 子ウィンドウ連携の純粋部分（unit テストが切り出して検証する） ----------
// __PANEL_WINDOW_BEGIN__
export const SIDE_PANEL_IDS = ["buy", "artist", "comments", "media", "discography"];
// リリース準備で隠すパネル（2026-12-15 お兄ちゃん指示。購入は同日復活）。コードは消さず
// 非表示フラグで止める: アイコンを出さず、開く要求は作者情報へ寄せる。
// 再表示するときはこの配列から外すだけ。
export const HIDDEN_PANEL_IDS = ["comments", "media"];
export function isPanelHidden(id) { return HIDDEN_PANEL_IDS.includes(id); }
export const PANEL_WINDOW_NAME = "squareplayer-panel";
export const PANEL_WINDOW_MESSAGE_TYPE = "squareplayer:panel-context";
export const PANEL_WINDOW_READY_TYPE = "squareplayer:panel-ready";

export function normalizePanelId(id) {
  return SIDE_PANEL_IDS.includes(id) && !isPanelHidden(id) ? id : "artist";
}

export function normalizePanelContext(ctx) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const str = (v) => (v == null ? "" : String(v));
  return {
    artist: str(c.artist),
    album: str(c.album),
    track: str(c.track),
    hasTrack: c.hasTrack === true,
    appleArtistId: str(c.appleArtistId),
  };
}

// 子ウィンドウを新規に開くときの URL。パネル単独ページは版フォルダでは
// なく /player/panel.html（ルート）に置かれる。window.open の相対解決は
// <base>（版フォルダ）を基準にするため "../panel.html" と書く（ルート
// ページ・版フォルダ直接のどちらから開いても同じ着地になる）。空の文脈項目は省くが、hasTrack は
// track が空でも true になり得る（YouTube でアーティストだけ取れた場合等）
// ため明示的に引き継ぐ。
export function buildPanelWindowUrl(id, ctx) {
  const c = normalizePanelContext(ctx);
  const q = new URLSearchParams();
  q.set("panel", normalizePanelId(id));
  if (c.artist) q.set("artist", c.artist);
  if (c.album) q.set("album", c.album);
  if (c.track) q.set("track", c.track);
  if (c.hasTrack) q.set("hasTrack", "1");
  if (c.appleArtistId) q.set("appleArtistId", c.appleArtistId);
  return "../panel.html?" + q.toString();
}

export function panelWindowMessage(id, ctx) {
  return {
    type: PANEL_WINDOW_MESSAGE_TYPE,
    panel: normalizePanelId(id),
    ctx: normalizePanelContext(ctx),
  };
}

// 子側の受信判定: 同一オリジンからの、型の合ったメッセージだけを受ける。
// パネル ID が未知のものは受けない（normalize で寄せると誤動作が隠れるため）。
export function parsePanelWindowMessage(data, origin, expectedOrigin) {
  if (!expectedOrigin || origin !== expectedOrigin) return null;
  if (!data || typeof data !== "object" || data.type !== PANEL_WINDOW_MESSAGE_TYPE) return null;
  if (!SIDE_PANEL_IDS.includes(data.panel) || isPanelHidden(data.panel)) return null;
  return { panel: data.panel, ctx: normalizePanelContext(data.ctx) };
}

export function isPanelWindowReadyMessage(data, origin, expectedOrigin) {
  return !!expectedOrigin && origin === expectedOrigin
    && !!data && typeof data === "object" && data.type === PANEL_WINDOW_READY_TYPE;
}

export function panelContextKey(id, ctx) {
  const c = normalizePanelContext(ctx);
  return JSON.stringify([normalizePanelId(id), c.artist, c.album, c.track, c.hasTrack, c.appleArtistId]);
}

// 開き方の振り分け: 殻ブリッジ最優先、次に生きている子ウィンドウの再利用、
// それ以外は新規に開く試行（ブロックされたらペインへフォールバック）。
export function panelOpenMode(hasBridge, hasLiveChild) {
  if (hasBridge) return "bridge";
  if (hasLiveChild) return "reuse-child";
  return "open-child";
}

export function shouldFallbackToPane(opened) {
  return !opened || opened.closed === true;
}
// __PANEL_WINDOW_END__

// パネルが受け取る現在の文脈（再生中の曲）。いま鳴っているソースを優先する:
// Bandcamp 埋め込み表示中 > YouTube 表示中 > Apple Music 表示中 > ローカル再生中
// > パネル上の曲表示 > 選択中アルバム。ローカルで最後に開いたアルバム
// （S.currentAlbum / S.qIndex）はソース切替後も残るため、他ソース表示中は
// そちらを先に判定しないと文脈がローカルに固定されてしまう。
function getPanelContext() {
// Bandcamp の埋め込み／マウント表示中は、その文脈を最優先する。ただし発火条件は
// 「埋め込み iframe がそのアルバムを実際に表示中」かつ「メタ情報（アーティスト
// 名かアルバム名）がある」場合に限る。素の埋め込み貼付（メタ情報なし）や、
// 埋め込みを閉じた後の古い文脈では発火せず、従来の判定に落ちる。
const bc = S.bcNow;
if (bc && (bc.artist || bc.album)) {
const ef = $("#embed");
if (ef && !ef.hidden && (ef.getAttribute("src") || "").includes("/" + bc.kind + "=" + bc.id + "/")) {
return { artist: bc.artist || "", album: bc.album || "", track: bc.track || "", hasTrack: false};
}
}
const yt = S.ytNow;
if (yt && (yt.artist || yt.track)) {
const yl = $("#ytLayer");
if (yl && !yl.hidden) return { artist: yt.artist || "", album: "", track: yt.track || "", hasTrack: true};
}
const am = S.amNow;
if (am && (am.artist || am.album || am.track) &&
typeof document !== "undefined" && document.body &&
document.body.classList.contains("apple-controls-hidden")) {
return { artist: am.artist || "", album: am.album || "", track: am.track || "", hasTrack: !!am.track, appleArtistId: am.appleArtistId || ""};
}
const al = S.currentAlbum;
const tr = al && S.qIndex >= 0? al.tracks[S.qIndex]: null;
if (tr) return { artist: tr.artist || al.artist || "", album: al.title || "", track: tr.title || "", hasTrack: true};
const t = $("#nowTitle")? $("#nowTitle").textContent: "";
const a = $("#nowArtist")? $("#nowArtist").textContent: "";
if (t && t!== "—") return { artist: a || "", album: "", track: t, hasTrack: true};
if (al) return { artist: al.artist || "", album: al.title || "", track: "", hasTrack: false};
return { artist: "", album: "", track: "", hasTrack: false};
}

// パネル内の「現在の曲」表示（.SidePanel__now__box）を文脈で埋める共通処理。
// 曲名・アーティストは textContent で入れる（HTML として解釈させない）。
export function renderPanelNow(pane, ctx) {
const box = pane? pane.querySelector("[data-now]"): null;
if (!box) return;
box.innerHTML = "";
if (!ctx || (!ctx.track &&!ctx.album &&!ctx.artist)) {
box.textContent = t("panel.now.none");
return;
}
const title = document.createElement("div");
title.className = "SidePanel__now__title";
// data-now-artist のパネル（作者情報・Discography）は作者のページなので
// 曲名/アルバムではなくアーティスト名だけ出す（2026-12-15 お兄ちゃん指示）
if (box.hasAttribute("data-now-artist")) {
title.textContent = ctx.artist || "";
box.appendChild(title);
return;
}
title.textContent = ctx.track || ctx.album || "";
const sub = document.createElement("div");
sub.className = "SidePanel__now__artist";
sub.textContent = [ctx.artist, ctx.track && ctx.album? ctx.album: ""].filter(Boolean).join(" — ");
box.appendChild(title);
box.appendChild(sub);
}

// パネルをホストに登録する。各パネルの JS が import 時に呼ぶ。
// def: { onShow(ctx), onHide()}（どちらも任意）
export function registerSidePanel(id, def) {
const pane = document.getElementById("pane-" + id);
if (!pane) return;
panels.set(id, { def: def || {}, pane});
const back = pane.querySelector(".SidePanel__back__button");
function onSidePanelBackClick() { closeSidePanel(); }
if (back) back.addEventListener("click", onSidePanelBackClick);
}

// ---------- ブラウザ版の子ウィンドウ（window.open） ----------
// 文脈の変化検知はポーリング（子が開いている間だけ 1 秒間隔）。文脈の出所が
// ローカル / YouTube / Bandcamp / Apple Music / DOM 表示と多岐にわたり、
// 共通の「曲が変わった」イベントが無いため、getPanelContext() の結果を
// 定期的に突き合わせるのが一番漏れが無い。子が閉じられたことの検知と
// 参照の掃除も同じポーリングで兼ねる。
const CHILD_POLL_MS = 1000;
let childWin = null;
let childPanelId = null;
let childCtxKey = null;
let childPollTimer = null;

function hasPanelBridge() {
  return typeof window !== "undefined" && !!window.panelWindow
    && typeof window.panelWindow.open === "function";
}

function cleanupChild() {
  childWin = null;
  childPanelId = null;
  childCtxKey = null;
  if (childPollTimer) { clearInterval(childPollTimer); childPollTimer = null; }
}

function liveChild() {
  if (childWin && !childWin.closed) return childWin;
  if (childWin) cleanupChild();
  return null;
}

function sendChildState(id, ctx) {
  const w = liveChild();
  if (!w) return false;
  try {
    w.postMessage(panelWindowMessage(id, ctx), window.location.origin);
  } catch (e) {
    return false;
  }
  childPanelId = id;
  childCtxKey = panelContextKey(id, ctx);
  return true;
}

function pollChildContext() {
  if (!liveChild()) return;
  const id = childPanelId || "artist";
  const ctx = getPanelContext();
  if (panelContextKey(id, ctx) !== childCtxKey) sendChildState(id, ctx);
}

function startChildPoll() {
  if (!childPollTimer) childPollTimer = setInterval(pollChildContext, CHILD_POLL_MS);
}

function focusChild(w) {
  try { w.focus(); } catch (e) { /* フォーカスできなくても表示自体は成立する */ }
}

// 子側の起動完了通知を受けたら、現在の希望状態（パネル＋文脈）を送り直す。
// 開いた直後に別パネルを押した場合など、子のリスナー登録前に postMessage が
// 届いて取りこぼす競合をこれで吸収する。送信元が保持中の子そのもので、
// 同一オリジンの場合だけ反応する。
function onPanelWindowReadyMessage(e) {
  const w = liveChild();
  if (!w || e.source !== w) return;
  if (!isPanelWindowReadyMessage(e.data, e.origin, window.location.origin)) return;
  sendChildState(childPanelId || "artist", getPanelContext());
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("message", onPanelWindowReadyMessage);
}

// ポップアップブロック時のフォールバック: 従来の画面内ペイン表示。
function openSidePanelInPane(id) {
  const rec = panels.get(id);
  if (!rec) return;
  hideSidePanes();
  $("#mainPane").hidden = true;
  $("#searchPane").hidden = true;
  rec.pane.hidden = false;
  activeId = id;
  if (openPanelFn) openPanelFn();
  if (rec.def.onShow) rec.def.onShow(getPanelContext());
}

function openSidePanel(id) {
  id = normalizePanelId(id); // 非表示パネルへの要求は作者情報へ寄せる
  const mode = panelOpenMode(hasPanelBridge(), !!liveChild());
  if (mode === "bridge") {
    // 殻版: 従来どおりブリッジへ委ねる（挙動不変）。
    window.panelWindow.open(id, getPanelContext());
    return;
  }
  const ctx = getPanelContext();
  if (mode === "reuse-child") {
    // 既に開いている子へフォーカスし、パネル／文脈の切替を送る。
    // 同じパネルの再押しは最新化として扱う（殻版と同じ）。
    focusChild(childWin);
    sendChildState(id, ctx);
    startChildPoll();
    closeSidePanel();
    return;
  }
  let opened = null;
  try {
    opened = window.open(
      buildPanelWindowUrl(id, ctx),
      PANEL_WINDOW_NAME,
      "popup=yes,width=400,height=720",
    );
  } catch (e) {
    opened = null;
  }
  if (shouldFallbackToPane(opened)) {
    cleanupChild();
    openSidePanelInPane(id);
    return;
  }
  childWin = opened;
  childPanelId = id;
  childCtxKey = panelContextKey(id, ctx);
  focusChild(opened);
  startChildPoll();
  // フォールバックのペインが開いていた場合は閉じて二重表示を避ける。
  closeSidePanel();
}

// 開いているペイン（フォールバック表示）を隠すだけ（遷移先のペイン表示は
// 呼び出し側が決める）。子ウィンドウは対象外で、閉じるのは子側の
// Back / × の役割（検索を開いたりメインへ戻ったりするたびに子が閉じると
// 「開いたまま曲に追随する」使い方が壊れるため）。
export function hideSidePanes() {
if (!activeId) return;
const rec = panels.get(activeId);
activeId = null;
if (rec) {
rec.pane.hidden = true;
if (rec.def.onHide) rec.def.onHide();
}
}

// パネルを閉じてコントロール画面（#mainPane）へ戻る
// （パネル単独表示ページ panel.html には #mainPane / #searchPane が無いので、
//  要素が無い環境では静かに何もしない）
export function closeSidePanel() {
hideSidePanes();
const sp = $("#searchPane"); if (sp) sp.hidden = true;
const mp = $("#mainPane"); if (mp) mp.hidden = false;
}

// 言語切替時は、開いているパネルを現在の文脈で描き直す（静的文言は
// setLocalePref の applyI18n が差し替えるが、動的表示とコンテンツ言語
// （Wikipedia 等）は各パネルの onShow 再実行で追随させる）。
if (typeof document !== "undefined") {
function onLocaleChangeRefreshSidePanel() {
const rec = activeId? panels.get(activeId): null;
if (rec && rec.def.onShow) rec.def.onShow(getPanelContext());
}
document.addEventListener("localechange", onLocaleChangeRefreshSidePanel);
}

// パネル単独表示ページ（panel.html）が、登録済みパネルの定義（onShow 等）を
// 取り出すための口。ペインの出し分けは行わず、定義だけを返す。
export function getSidePanelDef(id) {
const rec = panels.get(id);
return rec? rec.def: null;
}

// コントロール画面の「開くボタン」4つを配線する（main.js がフラグメント配置後に呼ぶ）
export function initSidePanelHost(opts) {
openPanelFn = (opts && opts.openPanel) || null;
const wire = (btnId, panelId) => {
const b = document.getElementById(btnId);
if (b && isPanelHidden(panelId)) { b.hidden = true; return; } // 非表示パネルはアイコンも出さない
function onSidePanelOpenButtonClick() { openSidePanel(panelId); }
if (b) b.addEventListener("click", onSidePanelOpenButtonClick);
};
wire("buyPanelBtn", "buy");
wire("artistPanelBtn", "artist");
wire("commentsPanelBtn", "comments");
wire("mediaPanelBtn", "media");
wire("discographyPanelBtn", "discography");
}
