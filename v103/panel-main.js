// Bitplane Robot I — サイドパネル単独表示ページ（panel.html）の起動
// 殻版の子ウィンドウと、ブラウザ版で window.open した子ウィンドウの両方が
// 開くページ。クエリパラメータで指定されたパネルを最初に配置し、文脈
// （アーティスト／アルバム／曲名）をそのパネルの onShow に渡す。
// ブラウザ版では、メインウィンドウから postMessage（同一オリジンのみ受理）で
// パネル切替と文脈更新を受け取り、開いたまま曲の変化に追随する。
// パネルの描画ロジックはペイン版と共通（pages/<id>/<id>.js が registerSidePanel で
// 登録した定義を、ホストの getSidePanelDef 経由で取り出して呼ぶ）。
// ブラウザで直接開いてもそのまま動く（パネル単体の確認用）。
import "./common/debuglog.js";
import { logError } from "./common/util.js";
import {
  getSidePanelDef,
  normalizePanelId,
  PANEL_WINDOW_READY_TYPE,
  parsePanelWindowMessage,
  normalizePanelContext,
} from "./common/sidepanel.js";
import { t, applyI18n } from "./common/i18n.js";

const PANEL_TITLE_KEYS = { buy: "buy.title", artist: "artist.title", comments: "comments.title", media: "media.title", discography: "disco.title" };

const root = document.getElementById("panelRoot");
// 一度開いたパネルのペインは DOM に残して表示だけ切り替える。各パネルの JS は
// import 時に自分のペイン要素を掴んで onShow がそこへ描くため、フラグメントを
// 差し替えて作り直すと、再訪時に描画先が切り離された旧ペインになってしまう。
const loadedPanels = new Map(); // id -> { pane, def }
const loadingPanels = new Map(); // id -> Promise<{ pane, def }>
let currentId = null;
let currentCtx = normalizePanelContext(null);
let currentDef = null;
let showSeq = 0;

function setTitle() {
  const key = PANEL_TITLE_KEYS[currentId] || "panel.title";
  document.title = t("panel.documentTitle", { title: t(key) });
}

function wireBackButton(pane) {
  // 単独表示では「Back」の戻り先（コントロール画面）が無いので、Back は
  // ウィンドウを閉じる操作にする。ホスト側の Back ハンドラ（closeSidePanel）は
  // このページでは意味を持たないため、capture 段階で拾って伝播を止める。
  const back = pane.querySelector(".SidePanel__back__button");
  if (!back) return;
  back.addEventListener("click", (e) => {
    e.stopPropagation();
    try {
      if (window.windowControls) { window.windowControls.close(); return; }
    } catch (err) { /* ブリッジが無い環境では window.close() に落とす */ }
    window.close();
  }, true);
}

function ensurePanel(id) {
  if (loadedPanels.has(id)) return Promise.resolve(loadedPanels.get(id));
  if (loadingPanels.has(id)) return loadingPanels.get(id);
  const job = (async () => {
    const res = await fetch(`pages/${id}/${id}.html`);
    if (!res.ok) throw new Error(t("panel.error.fragmentLoad", { id, status: res.status }));
    const tpl = document.createElement("template");
    tpl.innerHTML = (await res.text()).trim();
    root.append(...tpl.content.childNodes);
    const pane = document.getElementById("pane-" + id);
    if (!pane) throw new Error(t("panel.error.paneMissing", { id }));
    pane.hidden = true;
    applyI18n(document);
    wireBackButton(pane);
    await import(`./pages/${id}/${id}.js`);
    const rec = { pane, def: getSidePanelDef(id) };
    loadedPanels.set(id, rec);
    return rec;
  })();
  loadingPanels.set(id, job);
  job.catch(() => {}).then(() => loadingPanels.delete(id));
  return job;
}

// パネルを表示する。同じパネルの文脈だけが変わった場合は onShow 再実行、
// 別パネルへの切替はペインの表示切替＋onShow。読み込み中にさらに切替が
// 来た場合は、最後の要求だけが表示に勝つ（showSeq）。
async function showPanel(id, ctx) {
  currentCtx = normalizePanelContext(ctx);
  if (id === currentId && loadedPanels.has(id)) {
    setTitle();
    if (currentDef && currentDef.onShow) currentDef.onShow(currentCtx);
    return;
  }
  const seq = ++showSeq;
  const rec = await ensurePanel(id);
  if (seq !== showSeq) return;
  if (currentDef && currentId !== id && currentDef.onHide) currentDef.onHide();
  for (const [pid, r] of loadedPanels) r.pane.hidden = pid !== id;
  currentId = id;
  currentDef = rec.def;
  setTitle();
  if (rec.def && rec.def.onShow) rec.def.onShow(currentCtx);
}

function onPanelWindowMessage(e) {
  const msg = parsePanelWindowMessage(e.data, e.origin, window.location.origin);
  if (!msg) return;
  showPanel(msg.panel, msg.ctx).catch((err) => logError(t("panel.error.initFailed"), err));
}

(async () => {
  try {
    const q = new URLSearchParams(location.search);
    const id = normalizePanelId(q.get("panel")); // 非表示パネル指定は作者情報へ寄せる
    const ctx = {
      artist: q.get("artist") || "",
      album: q.get("album") || "",
      track: q.get("track") || "",
      hasTrack: q.get("hasTrack") === "1" || !!q.get("track"),
      appleArtistId: q.get("appleArtistId") || "",
    };
    currentId = id;
    setTitle();

    // メインウィンドウからの切替／文脈更新を受ける（ブラウザ版の子ウィンドウ）。
    // 初期表示の読み込みより先にリスナーを張り、直後の切替を取りこぼさない。
    window.addEventListener("message", onPanelWindowMessage);
    // 言語切替（設定はメインウィンドウ側でも変わり得る）に追随する:
    // 静的文言は setLocalePref の applyI18n が差し替えるので、ここでは
    // タイトルと動的表示（onShow 再実行）だけを更新する。
    document.addEventListener("localechange", () => {
      setTitle();
      if (currentDef && currentDef.onShow) currentDef.onShow(currentCtx);
    });

    const initial = showPanel(id, ctx);
    // 起動完了を opener（メインウィンドウ）へ知らせる。メイン側はこれを受けて
    // 現在の希望状態を送り直すので、リスナー登録前に送られた切替も吸収できる。
    // 文脈などの中身は含めず、targetOrigin は同一オリジンに限定する。
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: PANEL_WINDOW_READY_TYPE }, window.location.origin);
      }
    } catch (err) { /* opener が無い／触れない環境では単独表示として続行する */ }
    await initial;
    // 起動完了を panel.html のウォッチドッグへ知らせる
    window.__appReady = true;
    if (window.__bootTimer) { clearTimeout(window.__bootTimer); window.__bootTimer = null; }
  } catch (e) {
    logError(t("panel.error.initFailed"), e);
  }
})();
