// Bitplane Robot I — ディスコグラフィパネル
import { STORAGE_KEYS } from "../../common/state.js";
// 再生中アーティストの作品一覧を、リゾルバ層（common/resolver.js、§13）が
// MusicBrainz→Discogs / Bandcamp から集めてマージした結果で表示する。
// - Bandcamp アイテム: クリックでマウントして再生（メインウィンドウ内表示時）。
//   Electron の子ウィンドウ表示時は埋め込みを操作できないため、マウントだけ
//   保存して案内を出す（子→親の再生指示 IPC は残件）。
// - Discogs のみのアイテム: 購入先候補として Discogs ページへのリンクにする。
// ホストとは registerSidePanel だけで連携する（他のパネルと同じ流儀）。
import { registerSidePanel, renderPanelNow, closeSidePanel } from "../../common/sidepanel.js";
import { logError, toast } from "../../common/util.js";
import { t } from "../../common/i18n.js";
import { resolveArtistLinks, fetchBandcampMusic, fetchDiscogsReleases, fetchDiscogsPrimaryArt, mergeDiscography, searchBandcampRelay } from "../../common/resolver.js";
import { bandcampEmbedUrl, bcMountEmbedText, saveBcMount, setBcNowFromMount } from "../playback/bandcamp/bandcamp.js";

const pane = document.getElementById("pane-discography");
// 最後に開いた Bandcamp 埋め込みの記録先（購入リンクパネルの所有チェックが読む。
// pages/search・pages/buy と同じキー文字列。値は互換のため変えない）
let loadSeq = 0;

// Discogs セルのジャケ高解像度化: 一覧の thumb は 150px・q:40 で粗いため、
// セルが画面に入ったら release/master 詳細の images[0]（ジャケ正面）の
// 高解像度 uri をリレー経由で取り、読み込み完了後に差し替える。
// Bandcamp セルは元々高解像度（_10）なので対象外。同時実行は3件まで
// （Discogs レート制限 60回/分を守る。結果は resolver 側でキャッシュ）。
const artQueue = [];
let artActive = 0;
function pumpArtQueue() {
  while (artActive < 3 && artQueue.length) {
    const job = artQueue.shift();
    artActive++;
    job().catch(() => {}).finally(() => { artActive--; pumpArtQueue(); });
  }
}
function upgradeCellArt(cell, item, seq) {
  artQueue.push(async () => {
    if (seq !== loadSeq || !cell.isConnected) return;
    const uri = await fetchDiscogsPrimaryArt(item.discogs.type, item.discogs.id);
    if (!uri || seq !== loadSeq || !cell.isConnected) return;
    const pre = new Image();
    function onCellArtPreloadLoad() {
      if (seq !== loadSeq || !cell.isConnected) return;
      let img = cell.querySelector("img.DiscographyPanel__art");
      if (!img) {
        img = document.createElement("img");
        img.className = "DiscographyPanel__art";
        img.alt = "";
        const ph = cell.querySelector(".DiscographyPanel__artEmpty");
        if (ph) ph.replaceWith(img); else cell.prepend(img);
      }
      img.src = uri;
    }
    pre.onload = onCellArtPreloadLoad;
    pre.src = uri;
  });
  pumpArtQueue();
}
let artObserver = null;
function observeCellArt(cell, item, seq) {
  if (!item.discogs) return;
  // Bandcamp の高解像度アート（bcbits）があるセルは対象外。併合で
  // Discogs thumb を使っているセルは対象に含める
  if (item.bandcamp && /bcbits\.com/.test(item.artworkUrl || "")) return;
  if (typeof IntersectionObserver === "undefined") { upgradeCellArt(cell, item, seq); return; }
  if (!artObserver) {
    function onCellArtIntersect(entries) {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        artObserver.unobserve(en.target);
        const job = en.target._artJob;
        if (job) { en.target._artJob = null; upgradeCellArt(en.target, job.item, job.seq); }
      }
    }
    artObserver = new IntersectionObserver(onCellArtIntersect, { rootMargin: "200px" });
  }
  cell._artJob = { item, seq };
  artObserver.observe(cell);
}

function noteEl(text) {
  const d = document.createElement("div");
  d.className = "SidePanel__note__text";
  d.textContent = text;
  return d;
}
function setStatus(text) {
  const box = pane.querySelector("[data-status]");
  box.innerHTML = "";
  if (text) box.appendChild(noteEl(text));
}
function addNote(text) {
  pane.querySelector("[data-notes]").appendChild(noteEl(text));
}

// Bandcamp アイテムのクリック: マウント保存＋（メインウィンドウ内なら）再生
async function playItem(item, artistName) {
  const bc = item.bandcamp;
  if (!bc) return;
  let rec = {
    kind: bc.kind, albumId: bc.albumId, title: item.title, artist: artistName,
    artworkUrl: item.artworkUrl || "", pageUrl: bc.pageUrl || "", mountedAt: Date.now(),
  };
  // フォールバック列挙（ID 無し）の場合はページ URL から解決してからマウントする
  if (!rec.albumId) {
    const bridge = typeof window !== "undefined" ? window.bandcampSession : null;
    if (!bridge || typeof bridge.resolveUrl !== "function" || !rec.pageUrl) {
      toast(t("disco.toast.resolveFailedItem"), 3200);
      return;
    }
    toast(t("disco.toast.resolvingPage"), 4000);
    try {
      const r = await bridge.resolveUrl(rec.pageUrl);
      if (!r || r.status !== "ok" || !r.album) { toast(t("disco.toast.resolvePageFailed"), 3600); return; }
      rec = { ...rec, kind: r.album.kind, albumId: String(r.album.albumId), title: r.album.title || rec.title, artworkUrl: r.album.artworkUrl || rec.artworkUrl, pageUrl: r.album.pageUrl || rec.pageUrl };
    } catch (e) { logError(t("disco.error.context"), e); toast(t("disco.toast.resolvePageFailed"), 3600); return; }
  }
  try { await saveBcMount(rec); } catch (e) { logError(t("disco.error.context"), e); }
  if (document.getElementById("embed")) {
    // メインウィンドウ内: Search のマウント再生と同じ流れで埋め込みを開く
    const em = bandcampEmbedUrl(bcMountEmbedText(rec));
    if (!em) return;
    setBcNowFromMount(rec);
    try { localStorage.setItem(STORAGE_KEYS.bcEmbed, JSON.stringify({ kind: rec.kind, id: String(rec.albumId) })); } catch (e) { /* 保存できなくても再生は続ける */ }
    const { openEmbed } = await import("../overlay/overlay.js");
    openEmbed(em);
    closeSidePanel();
  } else {
    // 子ウィンドウ: 埋め込みはメインウィンドウ側の持ち物なので、マウントのみ
    toast(t("disco.toast.mounted"), 4200);
  }
}

function renderCellArt(item) {
  if (item.artworkUrl) {
    const img = document.createElement("img");
    img.className = "DiscographyPanel__art";
    img.src = item.artworkUrl;
    img.alt = "";
    img.loading = "lazy";
    function onCellArtError() { img.remove(); }
    img.addEventListener("error", onCellArtError);
    return img;
  }
  const ph = document.createElement("div");
  ph.className = "DiscographyPanel__art DiscographyPanel__artEmpty";
  ph.textContent = t("disco.noImage");
  return ph;
}
function renderCellMeta(item) {
  const meta = document.createElement("div");
  meta.className = "DiscographyPanel__meta";
  if (item.year) {
    const y = document.createElement("span");
    y.textContent = String(item.year);
    meta.appendChild(y);
  }
  if (item.bandcamp) {
    // チップは Bandcamp ページへのリンク（セル本体クリックはマウント再生）
    const a = document.createElement("a");
    a.className = "DiscographyPanel__chip";
    a.href = item.bandcamp.pageUrl || "#";
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Bandcamp";
    function onBandcampChipClick(ev) { ev.stopPropagation(); }
    a.addEventListener("click", onBandcampChipClick);
    meta.appendChild(a);
  }
  if (item.discogs) {
    const a = document.createElement("a");
    a.className = "DiscographyPanel__chip";
    a.href = item.discogs.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Discogs";
    function onDiscogsChipClick(ev) { ev.stopPropagation(); }
    a.addEventListener("click", onDiscogsChipClick);
    meta.appendChild(a);
  }
  return meta;
}
function renderCell(item, artistName) {
  const cell = document.createElement("div");
  cell.className = "DiscographyPanel__cell";
  cell.setAttribute("data-title", item.title || "");
  const art = renderCellArt(item);
  if (item.bandcamp && item.discogs && item.bandcamp.pageUrl) {
    // チップが複数ある盤は、ジャケ絵クリックで Bandcamp ページへ
    const a = document.createElement("a");
    a.href = item.bandcamp.pageUrl; a.target = "_blank"; a.rel = "noopener";
    function onArtLinkClick(ev) { ev.stopPropagation(); }
    a.addEventListener("click", onArtLinkClick);
    a.appendChild(art);
    cell.appendChild(a);
  } else {
    cell.appendChild(art);
  }
  const title = document.createElement("div");
  title.className = "DiscographyPanel__title";
  title.textContent = item.title || "";
  cell.appendChild(title);
  cell.appendChild(renderCellMeta(item));
  function onCellClick() {
    if (item.bandcamp) { playItem(item, artistName); return; }
    if (item.discogs) window.open(item.discogs.url, "_blank", "noopener");
  }
  cell.addEventListener("click", onCellClick);
  return cell;
}

async function load(ctx) {
  const seq = ++loadSeq;
  const grid = pane.querySelector("[data-grid]");
  const notes = pane.querySelector("[data-notes]");
  grid.innerHTML = "";
  notes.innerHTML = "";
  const artistName = (ctx && ctx.artist) || "";
  if (!artistName) {
    setStatus(t("disco.status.noArtist"));
    return;
  }
  setStatus(t("disco.status.loading"));
  let links;
  try {
    links = await resolveArtistLinks(artistName, { appleArtistId: ctx && ctx.appleArtistId, album: ctx && ctx.album });
  } catch (e) {
    logError(t("disco.error.context"), e);
    links = null;
  }
  if (seq !== loadSeq) return;
  if (links && links.name) renderPanelNow(pane, { artist: links.name }); // ヘッダーは正式名
  if (!links || (!links.mbid && !links.discogsId && !links.bandcampUrl)) {
    setStatus(links && links.status === "busy"
      ? t("disco.status.musicbrainzBusy")
      : t("disco.status.artistNotFound"));
    return;
  }
  const [bcRes, dgRes] = await Promise.all([
    links.bandcampUrl ? fetchBandcampMusic(links.bandcampUrl) : Promise.resolve(null),
    links.discogsId ? fetchDiscogsReleases(links.discogsId) : Promise.resolve(null),
  ]);
  if (seq !== loadSeq) return;
  let bcItems = bcRes && bcRes.status === "ok" ? bcRes.items : [];
  const dgItems = dgRes && dgRes.status === "ok" ? dgRes.items : [];
  let merged = mergeDiscography(bcItems, dgItems);
  if (!merged.length && !links.bandcampUrl) {
    // Bandcamp 検索補完: MB/Discogs で作品が取れなければ、Bandcamp 検索で
    // アーティスト名完全一致の結果からアーティストページを割り出して列挙する
    const sr = await searchBandcampRelay(links.name || artistName).catch(() => null);
    if (seq !== loadSeq) return;
    const hit = sr && sr.status === "ok" ? sr.results.find((x) => x.url
      && String(x.artist || "").trim().toLowerCase() === String(links.name || artistName).trim().toLowerCase()) : null;
    if (hit) {
      try {
        const origin = new URL(hit.url).origin;
        const bc2 = await fetchBandcampMusic(origin);
        if (seq !== loadSeq) return;
        if (bc2 && bc2.status === "ok" && bc2.items.length) {
          bcItems = bc2.items;
          merged = mergeDiscography(bcItems, dgItems);
        }
      } catch (e) { logError(t("disco.error.context"), e); }
    }
  }
  setStatus("");
  if (!merged.length) {
    setStatus(t("disco.status.noWorks"));
  } else {
    for (const item of merged) {
      const cell = renderCell(item, artistName);
      grid.appendChild(cell);
      observeCellArt(cell, item, seq);
    }
  }
  addSourceNotes(links, bcRes, dgRes);
}

// 取得できなかったソースは理由を注記する（黙って欠かさない）
function addSourceNotes(links, bcRes, dgRes) {
  if (links.bandcampUrl && bcRes && bcRes.status === "unavailable") {
    addNote(t("disco.note.bandcampUnavailable"));
  } else if (links.bandcampUrl && bcRes && bcRes.status === "error") {
    addNote(bcRes.reason === "challenge"
      ? t("disco.note.bandcampChallenge")
      : t("disco.note.bandcampError"));
  }
  if (links.discogsId && dgRes && dgRes.status === "no-token") {
    addNote(t("disco.note.discogsNoToken"));
  } else if (links.discogsId && dgRes && dgRes.status === "unavailable") {
    addNote(t("disco.note.discogsUnavailable"));
  } else if (links.discogsId && dgRes && dgRes.status === "error") {
    addNote(dgRes.reason === "auth"
      ? t("disco.note.discogsAuth")
      : t("disco.note.discogsError"));
  }
  if (!links.bandcampUrl && !links.discogsId) {
    addNote(t("disco.note.noLinks"));
  }
}

registerSidePanel("discography", {
  onShow(ctx) { renderPanelNow(pane, ctx); load(ctx); },
});
