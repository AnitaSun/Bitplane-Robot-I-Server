// Bitplane Robot I — 音楽メディアパネル（シェル）
// UI は未確定。当面は枠と現在の曲情報だけを表示し、メディアレビューの取得は
// 後から差し込む。ホストとは registerSidePanel だけで連携する。
import { registerSidePanel, renderPanelNow } from "../../common/sidepanel.js";

const pane = document.getElementById("pane-media");
registerSidePanel("media", {
  onShow(ctx) { renderPanelNow(pane, ctx); },
});
