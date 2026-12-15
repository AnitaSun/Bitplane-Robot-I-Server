// Bitplane Robot I — トップ（音楽を聞く画面そのもの）
// 空状態の表示制御と、空状態のボタン（フォルダを選ぶ／再接続／検索への導線）を持つ。
import { S } from "../../common/state.js";
import { $ } from "../../common/util.js";
import { albumArtUrl } from "../overlay/overlay.js";
import { showSearch } from "../search/search.js";
import { ytState } from "../playback/youtube/youtube.js";
import { amState } from "../playback/apple/apple.js";
import { pickFolder, reconnect } from "../playback/local/local.js";

function updateEmptyState() {
  const has = S.albums.length > 0;
  $("#noart").style.display = has || !$("#embed").hidden || ytState.active || amState.active ? "none" : "flex";
  // Apple Music / YouTube / 埋め込み表示中は #art がそちらのジャケなので触らない
  // （裏側スキャン完了の updateEmptyState がジャケを消す事故防止）
  if (has && !amState.active && !ytState.active && $("#embed").hidden) $("#art").style.display = S.currentAlbum && (albumArtUrl(S.currentAlbum) || (S.currentAlbum.netCandidates && S.currentAlbum.netCandidates.length)) ? "block" : "none";
}

$("#pickBtnEmpty").addEventListener("click", pickFolder);
$("#reconnectBtn").addEventListener("click", reconnect);
function onSearchButtonEmptyClick() {
  // 空状態＝ローカルライブラリは空なので、ソースが Your Computer のまま検索を開くと
  // 「ライブラリから検索します」の行き止まりになる。導線の文言が案内している
  // ストリーミング側へ寄せてから開く。Apple Music はログイン前は表示しない
  // ため、既定の寄せ先は YouTube Music（ログイン済みなら検索側で選べる）。
  // 切替は検索側 Select の change を発火させ、search.js 側の同期処理に寄せる。
  if (S.source === "local") {
    const sel = $("#searchSrc");
    sel.value = "ytmusic";
    sel.dispatchEvent(new Event("change"));
  }
  showSearch(true);
}
$("#searchBtnEmpty").addEventListener("click", onSearchButtonEmptyClick);

export { updateEmptyState };
