// Bitplane Robot I — アプリ更新（SW の更新検知・版の整合性・反映）
// アプリの入口は /player/（ルートページ）で、資産は版フォルダ
// （/player/vXX/）に不変のツリーとして閉じ込められる。新版の公開は
// ルートページ（CURRENT・<base> の版指定）と /player/sw.js の差し替えで
// 行われ、URL は版をまたいで /player/ のまま安定する。
// 読み込み済みのページは自フォルダの外を見ないと新版に気づけないため、
// 対策は3段構え:
//   1. 検知: 起動時＋30分ごと＋画面の再表示（トレイ復帰）時に
//      registration.update()（自フォルダ内 SW の差し替え検知）に加えて、
//      ルートページを fetch して CURRENT と自版（version.js）を照合する
//      （版切替の検知）。どちらかで新版が有効化されたら検知する
//   2. 反映: 再生中でなければ自動で読み直す（forceAppUpdate）。再生中・
//      埋め込み表示中は止めず、画面上部の常駐バナー（#updateBanner）で
//      知らせ、安全になった時点で自動で読み直す。設定画面のボタンと
//      目印は手動経路として残す。読み直し先は現フォルダではなく
//      ルートページ（/player/。新版の資産指定でそのまま着地する）
//   3. 整合性: JS の版（version.js）と HTML フラグメントの版スタンプが
//      食い違う「混在」状態を main.js が検知したら、自動で修復する
// 消すのは SW と Cache Storage だけで、IndexedDB（ライブラリのタグ
// キャッシュ等）には触らない。
import { toast, logError } from "./util.js";
import { STORAGE_KEYS } from "./state.js";
import { t } from "./i18n.js";
import { APP_VERSION } from "./version.js";

// __APPUPDATE_BEGIN__
// 純粋関数ブロック（単体テスト対象。DOM・SW API に触れない）
// SW のキャッシュ名一覧（例: ["square-player-v35"]）から表示用バージョンを取り出す
function swVersionFromCacheNames(names) {
  // 新旧キャッシュが並存する移行中は、最も新しい版を返す（旧版を返すと
  // 自動リロード済み判定と重なって新版検知が握り潰される）
  let best = "";
  for (const x of names || []) {
    if (typeof x !== "string" || x.indexOf("square-player-v") !== 0) continue;
    const v = x.slice("square-player-".length);
    if (!best || parseInt(v.slice(1), 10) > parseInt(best.slice(1), 10)) best = v;
  }
  return best;
}
// HTTP キャッシュ回避用のクエリ（upd=<ts>）を付けた URL を作る。既存の upd は付け替える
function cacheBustedUrl(href, ts) {
  const u = new URL(href);
  u.searchParams.set("upd", String(ts));
  return u.toString();
}
// フラグメント本文から版スタンプ（<!-- app-version: vXX -->）を取り出す。無ければ ""
function parseAppVersionStamp(text) {
  const m = /<!--\s*app-version:\s*(v[0-9]+)\s*-->/.exec(String(text || ""));
  return m ? m[1] : "";
}
// 版の混在チェック: stamps は { 名前: 版 } の対応表。期待版と違うものが
// 1つでもあれば、その名前一覧を返す（空配列 = 整合）。スタンプが無い
// フラグメント（"" ）も「旧版が混ざっている」証拠として不一致に数える。
function findVersionMismatches(stamps, expected) {
  return Object.keys(stamps || {}).filter((k) => stamps[k] !== expected);
}
// パス（/player/v40/ や /v40/panel.html）から版フォルダの版を取り出す。
// 版フォルダではないパスでは ""（照合・誘導の対象外）
function folderVersionFromPath(pathname) {
  const segs = String(pathname || "").split("/");
  const hit = segs.find((s) => /^v[0-9]+$/.test(s));
  return hit || "";
}
// 現ページの URL からルートページ（安定 URL /player/）の URL を作る。
// 版フォルダのセグメントがあれば取り除いた位置、無ければ現フォルダが
// ルート。ファイル名（panel.html 等）は落としてフォルダ URL にし、
// HTTP キャッシュ回避用に upd=<ts> を付ける（既存の upd は付け替える）。
// 不正な URL では ""（呼び出し側で従来経路にフォールバックする）
function bootUrlFromHref(href, ts) {
  let u;
  try { u = new URL(href); } catch (e) { return ""; }
  const segs = u.pathname.split("/");
  const idx = segs.findIndex((s) => /^v[0-9]+$/.test(s));
  if (idx !== -1) {
    u.pathname = segs.slice(0, idx).join("/") + "/";
  } else {
    // 既にルート（/player/ や /player/panel.html）に居る場合は、その
    // フォルダ自体がルート。ファイル名だけ落とす
    u.pathname = u.pathname.replace(/[^/]*$/, "");
  }
  u.search = "";
  u.searchParams.set("upd", String(ts));
  u.hash = "";
  return u.toString();
}
// ブートページの本文から CURRENT の版（var CURRENT = "v46";）を取り出す。
// 取れなければ ""（検知しない）
function parseBootCurrent(text) {
  const m = /CURRENT\s*=\s*"(v[0-9]+)"/.exec(String(text || ""));
  return m ? m[1] : "";
}
// 新版検知時の反映方法の決定。
//   available: 新版が有効化済みか / busy: 再生中・埋め込み表示中か
//   dismissed: この版についてユーザーがバナーを閉じたか
//   autoReloadedFor: このセッションで自動リロード済みの版
//   targetVersion: 検知した新版
// 戻り値: "reload"（自動で読み直す）/ "banner"（常駐バナーで知らせる）/ "none"
function decideUpdateAction(o) {
  if (!o || !o.available) return "none";
  if (o.dismissed) return "none";
  if (o.autoReloadedFor && o.autoReloadedFor === o.targetVersion) return "none";
  return o.busy ? "banner" : "reload";
}
// __APPUPDATE_END__
export { swVersionFromCacheNames, cacheBustedUrl, parseAppVersionStamp, findVersionMismatches, decideUpdateAction, folderVersionFromPath, bootUrlFromHref, parseBootCurrent };

// sessionStorage の読み書き（ストレージ不可の環境ではメモリだけでもよいので握る。
// 読めなければ ""、書けなくても進む、が従来の挙動）
function sessionGet(key) {
  try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; }
}
function sessionSet(key, value) {
  try { sessionStorage.setItem(key, value); } catch (e) { /* メモリだけでもよい */ }
}

let updateAvailable = false;
let detectedVersion = ""; // ルート照合で検知した新版の版（反映・却下の照合先）
let toastShown = false;
let playbackProbe = null; // () => true なら「再生・表示で手が離せない」状態
let dismissedFor = sessionGet(STORAGE_KEYS.appUpdateDismissedFor);
const listeners = new Set();

// 再生状態の問い合わせ先を登録する（main.js が S.audio / YouTube / 埋め込みの
// 状態を見る関数を渡す。appupdate はモデル層に依存しないための受け口）
export function setPlaybackProbe(fn) { playbackProbe = fn; }
function isBusy() {
  if (!playbackProbe) return false;
  try { return !!playbackProbe(); } catch (e) { logError(t("update.playbackStateCheckFailed"), e); return false; }
}

// 新版が使える状態かどうか（設定画面の目印表示に使う）
export function isUpdateAvailable() { return updateAvailable; }
// 新版検知時に呼ばれるリスナ登録。登録時点で既に検知済みなら即座に呼ぶ
export function onUpdateAvailable(fn) {
  listeners.add(fn);
  if (updateAvailable) { try { fn(); } catch (e) { logError(t("update.listenerFailed"), e); } }
}

// ---------- 常駐バナー（再生中に新版が来たときの知らせ） ----------
function showUpdateBanner() {
  const b = document.querySelector("#updateBanner");
  if (b) b.hidden = false;
}
function hideUpdateBanner() {
  const b = document.querySelector("#updateBanner");
  if (b) b.hidden = true;
}
function wireUpdateBanner() {
  const btn = document.querySelector("#updateBannerBtn");
  if (btn && !btn.dataset.wired) {
    btn.dataset.wired = "1";
    function onUpdateBannerButtonClick() { hideUpdateBanner(); forceAppUpdate(); }
    btn.addEventListener("click", onUpdateBannerButtonClick);
  }
  const close = document.querySelector("#updateBannerClose");
  if (close && !close.dataset.wired) {
    close.dataset.wired = "1";
    async function onUpdateBannerCloseClick() {
      dismissedFor = detectedVersion || (await resolveSwVersion()) || "unknown";
      sessionSet(STORAGE_KEYS.appUpdateDismissedFor, dismissedFor);
      hideUpdateBanner();
    }
    close.addEventListener("click", onUpdateBannerCloseClick);
  }
}

// 検知済みの新版を、いまの状態に合わせて反映する（自動リロード or バナー）。
// 検知時・再表示時・一定間隔で呼ばれ、安全になったら自動で読み直す。
let delivering = false;
async function deliverUpdate() {
  if (!updateAvailable || delivering) return;
  const target = detectedVersion || (await resolveSwVersion()) || "";
  const autoFor = sessionGet(STORAGE_KEYS.appUpdateAutoReloadedFor); // 読めなければ未実施として扱う
  const action = decideUpdateAction({
    available: true, busy: isBusy(), dismissed: !!dismissedFor && dismissedFor === target,
    autoReloadedFor: autoFor, targetVersion: target,
  });
  if (action === "reload") {
    delivering = true;
    sessionSet(STORAGE_KEYS.appUpdateAutoReloadedFor, target); // 書けなくても1回は進む
    toast(t("update.updatingToast"), 2200);
    setTimeout(() => { forceAppUpdate(); }, 900);
  } else if (action === "banner") {
    wireUpdateBanner();
    showUpdateBanner();
  } else {
    hideUpdateBanner();
  }
}

// 新版の検知を記録する（冪等）。目印はリスナ経由で設定画面に出し、
// トーストはセッション中に一度だけ控えめに出す。反映は deliverUpdate が
// 再生状態を見て行う（再生中は止めない）。
function markUpdateAvailable() {
  if (updateAvailable) { deliverUpdate(); return; }
  updateAvailable = true;
  console.log("[Bitplane Robot I] " + t("update.availableLog"));
  listeners.forEach((fn) => { try { fn(); } catch (e) { logError(t("update.listenerFailed"), e); } });
  if (!toastShown) {
    toastShown = true;
    toast(t("update.availableToast"), 4600);
  }
  deliverUpdate();
}

// 現在の SW バージョン表示（"v35" 等）。キャッシュ名から解決し、取れなければ ""
export async function resolveSwVersion() {
  if (!("caches" in window)) return "";
  try { return swVersionFromCacheNames(await caches.keys()); }
  catch (e) { logError(t("update.swVersionResolveFailed"), e); return ""; }
}

// 起動時の更新チェック＋継続チェック。registration は main.js の register() の戻り値。
// 現行 sw.js は install で skipWaiting、activate で clients.claim するため、
// 新版は「waiting に留まらず即座に有効化」され、ページ側は旧コードのまま
// controllerchange が飛ぶ。そこを主経路として検知する（初回インストール時の
// claim は更新ではないので、読み込み時点で controller が無かった場合は初回分を無視）。
// あわせて waiting / updatefound の経路も持ち、将来 sw.js が skipWaiting を
// やめても検知できるようにする。
// トレイ常駐のようにページが長時間生き続ける使い方では、起動時の一度きり
// では新しい版に永遠に気づけないため、30分ごと・画面の再表示（visibility）・
// フォーカスでも update() をかけ直し、検知済みなら deliverUpdate を再評価する。
// ルートページの CURRENT と自版（version.js）の照合（版切替の検知）。
// ルート SW の update() でも検知できるが、SW が死んでいる・登録されて
// いない状態でも気づけるよう、この照合を併走させる。ページはルート
// （/player/）にも版フォルダにも居得るため、自版はパスではなく
// APP_VERSION で判定する。
// 失敗（オフライン・ブート取得不可）は検知なしとして静かに終わる。
let bootChecking = false;
async function checkBootVersion() {
  if (bootChecking || updateAvailable) return;
  const mine = APP_VERSION;
  const boot = bootUrlFromHref(location.href, Date.now());
  if (!mine || !boot) return;
  bootChecking = true;
  try {
    const res = await fetch(boot, { cache: "no-store" });
    if (!res.ok) return;
    const current = parseBootCurrent(await res.text());
    if (current && current !== mine) {
      detectedVersion = current;
      console.log("[Bitplane Robot I] " + t("update.newFolderDetectedLog"), mine, "->", current);
      markUpdateAvailable();
    }
  } catch (e) { /* 取得できなければ今回の照合は見送る */ }
  finally { bootChecking = false; }
}

export function initUpdateCheck(registration) {
  if (!("serviceWorker" in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  const recheck = () => {
    if (registration) registration.update().catch((e) => logError(t("update.swUpdateCheckFailed"), e));
    checkBootVersion();
    if (updateAvailable) deliverUpdate();
  };
  if (registration) {
    if (registration.waiting && hadController) markUpdateAvailable();
    function onSwUpdateFound() {
      const sw = registration.installing;
      if (!sw) return;
      function onSwStateChange() {
        if (sw.state === "installed" && navigator.serviceWorker.controller) markUpdateAvailable();
      }
      sw.addEventListener("statechange", onSwStateChange);
    }
    registration.addEventListener("updatefound", onSwUpdateFound);
    registration.update().catch((e) => logError(t("update.swUpdateCheckFailed"), e));
  }
  checkBootVersion();
  let ignoreFirstClaim = !hadController;
  function onSwControllerChange() {
    if (ignoreFirstClaim) { ignoreFirstClaim = false; return; }
    markUpdateAvailable();
  }
  navigator.serviceWorker.addEventListener("controllerchange", onSwControllerChange);
  setInterval(recheck, 30 * 60 * 1000);
  setInterval(() => { if (updateAvailable) deliverUpdate(); }, 60 * 1000);
  function onVisibilityChangeRecheck() { if (!document.hidden) recheck(); }
  document.addEventListener("visibilitychange", onVisibilityChangeRecheck);
  window.addEventListener("focus", recheck);
}

// 強制アップデート: ルートページへ遷移して読み直す。着地は常にルート
// （/player/）で、新版 SW が有効化済みならそのキャッシュから新版資産が
// 供給される。ここで SW 登録解除＋キャッシュ全削除をしてしまうと、
// 素のネットワーク＋HTTP キャッシュ頼みになり、ヒューリスティック・
// キャッシュの古い JS を掴んで版混在を招く（P24 で実証）。全削除は
// 版混在の自己修復（healVersionMismatch）だけが行う。ルート URL を作れ
// ない場合のみ従来経路（Electron 殻のハードリロード／現 URL のキャッシュ
// バスティング再読み込み）にフォールバックする。
export async function forceAppUpdate(clearAll) {
  console.log("[Bitplane Robot I] " + t("update.forceStartLog"));
  if (clearAll) {
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      if ("caches" in window) {
        const ks = await caches.keys();
        await Promise.all(ks.map((k) => caches.delete(k)));
      }
    } catch (e) { logError(t("update.forcePrepFailed"), e); }
  }
  const boot = bootUrlFromHref(location.href, Date.now());
  if (boot) { location.replace(boot); return; }
  const bridge = (typeof window !== "undefined" && window.appShell) ? window.appShell : null;
  if (bridge && typeof bridge.hardReload === "function") {
    try { bridge.hardReload(); return; }
    catch (e) { logError(t("update.shellHardReloadFailed"), e); }
  }
  location.replace(cacheBustedUrl(location.href, Date.now()));
}

// 版の混在（フラグメントのスタンプと JS の版の不一致）を検知したときの自己修復。
// main.js の起動時チェックから呼ばれる。同じ版への修復はセッション中に
// 1回だけ試し、直らなければループせず警告だけ残す（残りは手動の強制更新）。
export async function healVersionMismatch(detail) {
  const done = sessionGet(STORAGE_KEYS.appUpdateHealedFor); // 読めなければ未実施
  console.warn("[Bitplane Robot I] " + t("update.mismatchDetectedLog"), detail);
  if (done === detail) {
    toast(t("update.mismatchUnfixedToast"), 8000);
    return false;
  }
  sessionSet(STORAGE_KEYS.appUpdateHealedFor, detail); // 書けなくても1回は試す
  toast(t("update.mismatchRepairToast"), 4000);
  await forceAppUpdate(true);
  return true;
}
