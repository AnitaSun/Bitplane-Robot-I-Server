// Bitplane Robot I — コメントパネル（シェル）
// UI は未確定。当面は枠と現在の曲情報だけを表示し、YouTube / Discogs のコメント
// 取得は後から差し込む。ホストとは registerSidePanel だけで連携する。
import { registerSidePanel, renderPanelNow } from "../../common/sidepanel.js";

const pane = document.getElementById("pane-comments");
registerSidePanel("comments", {
  onShow(ctx) { renderPanelNow(pane, ctx); },
});
