// Bitplane Robot I — 購入リンクパネル（シェル）
import { STORAGE_KEYS } from "../../common/state.js";
// UI は未確定。当面は枠と現在の曲情報だけを表示し、リンク集の中身は後から差し込む。
// 将来は Electron の子ウィンドウへ切り出せるよう、ホストとは registerSidePanel だけで連携する。
// 所有チェック（アプリ版のみ）: 最後に開いた Bandcamp 埋め込み（localStorage の
// squareplayer.bcEmbed）があれば、殻のブリッジ経由で「ログイン中ユーザーの
// コレクションにあるか」を問い合わせ、結果をこのパネルの文脈として表示する。
import { registerSidePanel, renderPanelNow } from "../../common/sidepanel.js";
import { t } from "../../common/i18n.js";

const pane = document.getElementById("pane-buy");
// 最後に開いた Bandcamp 埋め込みの記録先（pages/search・pages/discography が書く。値は互換のため変えない）

function lastBcEmbed() {
  try {
    const p = JSON.parse(localStorage.getItem(STORAGE_KEYS.bcEmbed) || "null");
    if (p && (p.kind === "album" || p.kind === "track") && /^\d+$/.test(String(p.id))) return p;
  } catch (e) { /* 読めなければ対象なしとして扱う */ }
  return null;
}

async function renderBcOwnership() {
  const box = pane.querySelector("[data-bc]");
  if (!box) return;
  box.innerHTML = "";
  const bridge = (typeof window !== "undefined" && window.bandcampSession) ? window.bandcampSession : null;
  if (!bridge) return; // ブラウザ版 PWA では所有チェックは行わない（サードパーティ Cookie 制約のため）
  const target = lastBcEmbed();
  if (!target) return; // Bandcamp 埋め込みを開いたことが無ければ対象が無い
  const note = document.createElement("div");
  note.className = "SidePanel__note__text";
  note.textContent = t("buy.bc.checking");
  box.appendChild(note);
  try {
    const r = await bridge.owns(target.kind, String(target.id));
    if (!r || r.status === "unknown") note.textContent = t("buy.bc.unknown");
    else if (r.status === "not-logged-in") note.textContent = t("buy.bc.notLoggedIn");
    else if (r.status === "owned") note.textContent = t("buy.bc.owned");
    else note.textContent = t("buy.bc.notOwned");
  } catch (e) {
    note.textContent = t("buy.bc.unknown");
  }
}

registerSidePanel("buy", {
  onShow(ctx) { renderPanelNow(pane, ctx); renderBcOwnership(); },
});
