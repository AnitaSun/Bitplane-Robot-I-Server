// Bitplane Robot I — 購入パネル（カート）
// アーティスト名＋ Bandcamp / Official Store の大きなリンクだけを出す
// （「Links」見出しなし。2026-12-15 お兄ちゃん決定: カートと作者情報を
// 両方出し、一部ダブってよい）。Bandcamp は実リンク優先、無ければ
// 検索補完（破線）。Official Store は公式ストア探索の結果。
import { registerSidePanel, renderPanelNow } from "../../common/sidepanel.js";
import { t } from "../../common/i18n.js";
import { resolveArtistLinks } from "../../common/resolver.js";
import { findOfficialStore } from "../../common/official-store.js";
import { linkIconSvg } from "../../common/link-icon.js";

const pane = document.getElementById("pane-buy");
let loadSeq = 0;

function note(text) {
  const d = document.createElement("div");
  d.className = "SidePanel__note__text";
  d.textContent = text;
  return d;
}
function bigCell(kind, label, url, search, artist) {
  const a = document.createElement("a");
  a.className = "ArtistPanel__linkCell BuyPanel__cell" + (search ? " ArtistPanel__linkCell--search" : "");
  a.href = url; a.target = "_blank"; a.rel = "noopener";
  a.title = search ? t("artist.link.searchTitle", { label, artist }) : label;
  const icon = document.createElement("span");
  icon.className = "ArtistPanel__linkIcon";
  icon.innerHTML = linkIconSvg(kind); // アイコンは自前の固定文字列のみ
  a.appendChild(icon);
  const text = document.createElement("span");
  text.className = "ArtistPanel__linkLabel";
  text.textContent = label;
  a.appendChild(text);
  return a;
}
function bandcampSearchUrl(artist) {
  return "https://bandcamp.com/search?q=" + encodeURIComponent(artist || "");
}

// 表示用リンクの組み立て（純粋関数・テスト対象）:
// Bandcamp 実リンクがあればそれ、無ければ検索補完。Official Store は
// 探索で見つかった場合だけ。どちらも出せない（アーティスト不明）場合は空。
function buildBuyLinks(opts) {
  const artist = opts && opts.artist;
  const bandcampUrl = opts && opts.bandcampUrl;
  const storeUrl = opts && opts.storeUrl;
  if (!artist) return [];
  const out = [{
    kind: "bandcamp", label: "Bandcamp",
    url: bandcampUrl || bandcampSearchUrl(artist),
    search: !bandcampUrl,
  }];
  if (storeUrl) out.push({ kind: "store", label: "Official Store", url: storeUrl, search: false });
  return out;
}

function renderBuyLinks(links, artist) {
  const box = pane.querySelector("[data-store-links]");
  box.innerHTML = "";
  if (!links.length) {
    box.appendChild(note(t("buy.notFound")));
    return;
  }
  const grid = document.createElement("div");
  grid.className = "BuyPanel__grid";
  for (const l of links) {
    const label = l.kind === "store" ? t("artist.link.store") : l.label;
    grid.appendChild(bigCell(l.kind, label, l.url, l.search, artist));
  }
  box.appendChild(grid);
}

async function onShow(ctx) {
  renderPanelNow(pane, ctx);
  const seq = ++loadSeq;
  if (!ctx.artist) {
    renderBuyLinks([], "");
    return;
  }
  // まず検索補完の Bandcamp を出しておき、実リンク／公式ストアが
  // 解決できたら差し替える（表示を待たせない）
  let artist = ctx.artist;
  let bandcampUrl = null;
  let storeUrl = null;
  renderBuyLinks(buildBuyLinks({ artist, bandcampUrl, storeUrl }), artist);
  const resolved = await resolveArtistLinks(ctx.artist, { appleArtistId: ctx.appleArtistId, album: ctx.album }).catch(() => null);
  if (seq !== loadSeq) return;
  if (resolved) {
    if (resolved.name) {
      artist = resolved.name;
      renderPanelNow(pane, { ...ctx, artist }); // ヘッダーは正式名
    }
    bandcampUrl = resolved.bandcampUrl || null;
    renderBuyLinks(buildBuyLinks({ artist, bandcampUrl, storeUrl }), artist);
  }
  const found = await findOfficialStore(artist, "").catch(() => null);
  if (seq !== loadSeq || !found) return;
  storeUrl = found;
  renderBuyLinks(buildBuyLinks({ artist, bandcampUrl, storeUrl }), artist);
}

registerSidePanel("buy", { onShow });
