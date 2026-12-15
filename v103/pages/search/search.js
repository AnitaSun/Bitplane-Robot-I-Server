// Bitplane Robot I — 検索（Select 1つ＋テキスト入力 1つ）
// ソースがローカルの間はライブラリ内検索、ストリーミングの間は入力欄が
// そのまま URL 貼り付け欄になり、Enter で各モデルの埋め込みを確定する。
import { S, STORAGE_KEYS } from "../../common/state.js";
import { $, fmt, isImeComposing, logError, toast } from "../../common/util.js";
import { openPanel, selectAlbum } from "../control/control.js";
import { playTrack, buildExplicitAlbum } from "../playback/local/local.js";
import { parseYouTubeInput, startYouTube, stopYouTube } from "../playback/youtube/youtube.js";
import { amState, refreshAppleStatus, searchApple, playAppleItem, setAppleBeforePlayHook } from "../playback/apple/apple.js";
import { bandcampEmbedUrl, bandcampEmbedId, classifyBandcampInput, loadBcMounts, cachedBcMounts, saveBcMount, removeBcMount, applyBcEmbedContext, setBcNowFromMount, bcMountEmbedText } from "../playback/bandcamp/bandcamp.js";
import { resolveArtistLinks, fetchBandcampMusic, searchBandcampRelay, searchYouTubeRelay } from "../../common/resolver.js";
import { openEmbed, closeEmbed } from "../overlay/overlay.js";
import { hideSidePanes } from "../../common/sidepanel.js";
import { t, fmtNum } from "../../common/i18n.js";

// 最後に開いた Bandcamp 埋め込みの記録先（購入リンクパネルの所有チェックが読む。
// pages/buy・pages/discography と同じキー文字列。値は互換のため変えない）

// Apple Music 本接続の再生開始前に、埋め込み／YouTube を止める（apple.js との循環回避フック）
function stopEmbedAndYouTubeBeforeApplePlay() { closeEmbed(); stopYouTube(); }
setAppleBeforePlayHook(stopEmbedAndYouTubeBeforeApplePlay);

function showSearch(show) {
  if (show) hideSidePanes();
  $("#searchPane").hidden = !show;
  $("#mainPane").hidden = show;
  // showSearch(true) に来るのは検索ボタンや空状態の検索導線など明示クリックだけなので、
  // 空状態でもパネルを開けるよう explicit=true で渡す（ホバーの空状態ガードは別経路で維持）
  if (show) { openPanel(true); syncSearchMode(); refreshAppleSourceVisibility(); }
}
function onSearchButtonClick() { showSearch(true); }
$("#searchBtn").addEventListener("click", onSearchButtonClick);
function onSearchBackClick() { showSearch(false); }
$("#searchBack").addEventListener("click", onSearchBackClick);
function onSearchSourceChange(e) {
  S.source = e.target.value;
  syncSearchMode();
}
$("#searchSrc").addEventListener("change", onSearchSourceChange);
// Apple Music はログインするまで表示しない（2026-12-13 お兄ちゃん判断）:
// 検索ソースの選択肢も候補表示も、ログイン確認が取れるまで出さない。
// ログイン導線は設定画面に残す。未ログインで apple が選択されていたら
// Your Computer へ戻す。旧版で保存された "spotify" 等、現行の選択肢に
// 無いソース値も同様に Your Computer へ寄せる（Select に該当項目が無いと
// 値が空になり、検索が行き止まりになるため）
function appleSourceVisible() { return amState.loggedIn === true; }
function syncAppleSourceOption() {
  const sel = $("#searchSrc");
  const opt = sel && sel.querySelector('option[value="apple"]');
  if (opt) opt.hidden = !appleSourceVisible();
}
function normalizeSource() {
  if (S.source === "apple" && !appleSourceVisible()) S.source = "local";
  if (!["apple", "ytmusic", "bandcamp", "local"].includes(S.source)) S.source = "local";
  syncAppleSourceOption();
  const sel = $("#searchSrc");
  if (sel && sel.value !== S.source) sel.value = S.source;
}
// 検索を開くたびにログイン状態を確認し、選択肢の表示を追随させる
// （設定画面でログイン／ログアウトした直後でも次に開いたとき反映される）
let amVisibilityChecking = false;
function refreshAppleSourceVisibility(retriesLeft) {
  if (amVisibilityChecking) return;
  amVisibilityChecking = true;
  refreshAppleStatus()
    .catch((e) => logError(t("search.logAmConfigCheckFailed"), e))
    .finally(() => {
      amVisibilityChecking = false;
      normalizeSource();
      if (!$("#searchPane").hidden) syncSearchMode();
      // MusicKit のログイン復元は configure 直後に間に合わないことがあり、
      // その場合 isAuthorized が後から true になる（設定ページを一度開くと
      // 2回目の確認で拾えていたのが実機症状）。未ログイン判定でも
      // 設定済みなら少し待って再確認し、選択肢を追随させる。
      const left = retriesLeft === undefined ? 2 : retriesLeft;
      if (!appleSourceVisible() && amState.configured === true && left > 0) {
        setTimeout(() => refreshAppleSourceVisibility(left - 1), 1200);
      }
    });
}
// ログイン状態が後から変わったら（復元・ログイン・ログアウト）
// 検索ソース選択肢を即追随させる
function onAppleAuthChangeRefreshSearch() {
  normalizeSource();
  if (!$("#searchPane").hidden) syncSearchMode();
}
document.addEventListener("appleauthchange", onAppleAuthChangeRefreshSearch);
// 起動時に先行して確認しておく。検索を開く頃にはログイン復元が済み、
// Apple Music が最初から選択肢に出る（設定ページ経由を不要にする）。
// ただしログイン痕跡が無い環境では MusicKit CDN を読みに行かない
// （未ログインでは選択肢を出さない既存方針のまま）。
function hasStoredAppleLogin() {
  try {
    if (localStorage.getItem("robotI.appleMusicKitStorage.v1")) return true;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("music.") && k.endsWith(".media-user-token")) return true;
    }
  } catch (e) { /* storage 不可なら先行確認しない */ }
  return false;
}
if (hasStoredAppleLogin()) refreshAppleSourceVisibility();
function syncSearchMode() {
  normalizeSource();
  // 埋め込みフィールドは原設計どおり「Select 1つ＋テキスト入力 1つ」:
  // ソースがストリーミングの間は、検索入力欄がそのまま URL 貼り付け欄になる（Enter で確定、ボタンなし）
  // Bandcamp のキーワード入力はどちらの環境でも主経路: Electron 版は殻の
  // ブリッジ検索、PWA は同 origin リレーの検索（ダメならリゾルバ経路=
  // MusicBrainz 同定→/music 列挙にフォールバック）で候補を出す。
  // 埋め込み用 URL の貼付はどちらの環境でも副経路として残る。
  $("#searchInput").placeholder = searchPlaceholder();
  renderSearch();
  if (S.source === "bandcamp") refreshBcMounts();
}
// プレースホルダはソース依存のため data-i18n-placeholder（初期値）だけでは
// 足りず、言語切替時は applyI18n の後にここで正しい文言へ戻し、結果欄の
// ヒント・ラベルも描き直す（候補データ自体は保持される）
function searchPlaceholder() {
  return t(
    S.source === "local" ? "search.placeholderLocal" :
    S.source === "ytmusic" ? "search.placeholderYt" :
    S.source === "apple" ? "search.placeholderApple" :
    "search.placeholderBandcamp");
}
function onLocaleChangeRefreshSearch() {
  $("#searchInput").placeholder = searchPlaceholder();
  if (!$("#searchPane").hidden) renderSearch();
}
document.addEventListener("localechange", onLocaleChangeRefreshSearch);
$("#searchInput").addEventListener("input", renderSearch);
function onSearchInputKeydown(e) {
  if (isImeComposing(e)) return; // 変換確定の Enter で埋め込み確定しないようにする
  if (e.key === "Enter" && S.source !== "local") { e.preventDefault(); submitEmbedInput(); }
}
$("#searchInput").addEventListener("keydown", onSearchInputKeydown);
function renderSearch() {
  const box = $("#searchResults"); box.innerHTML = "";
  const q = $("#searchInput").value.trim().toLowerCase();
  if (S.source === "bandcamp") { renderBandcampSearch(box); return; }
  if (S.source === "ytmusic") { renderYouTubeSearch(box); return; }
  if (S.source === "apple") { renderAppleSearch(box); return; }
  if (!q) { box.appendChild(bcHintEl(t("search.localHint"))); return; }
  let count = 0;
  const explicitCache = new Map(); // 明示アルバム名タグで集めた全曲（描画内キャッシュ）
  for (const al of S.albums) {
    al.tracks.forEach((tr, i) => {
      if (count >= 60) return;
      if ((tr.title + " " + tr.artist + " " + al.title).toLowerCase().includes(q)) {
        const row = document.createElement("div");
        row.className = "Search__results__row";
        row.innerHTML = `<span class="Search__results__info"><span class="Search__results__title"></span><span class="Search__results__artist"></span></span><span class="Search__results__duration">${tr.duration ? fmt(tr.duration) : ""}</span>`;
        row.querySelector(".Search__results__title").textContent = tr.title;
        row.querySelector(".Search__results__artist").textContent = tr.artist + " — " + al.title;
        function onLocalTrackRowClick() { selectAlbum(al, false); playTrack(i); showSearch(false); }
        row.addEventListener("click", onLocalTrackRowClick);
        // コンピ等でアルバムがアーティストごとに割れている場合の導線:
        // 明示的なアルバム名タグが一致する曲が現在のアルバムより多ければ、
        // 「アルバム全曲」ボタンで1つのアルバムとして開けるようにする。
        // アルバム名タグが無い曲には出さない（推察で束ねない）。
        if (String(tr.album || "").trim()) {
          const cacheKey = String(tr.album).trim() + "\n" + String(tr.albumArtist || "").trim();
          if (!explicitCache.has(cacheKey)) explicitCache.set(cacheKey, buildExplicitAlbum(S.albums, tr));
          const whole = explicitCache.get(cacheKey);
          if (whole && whole.tracks.length > al.tracks.length) {
            const btn = document.createElement("button");
            btn.className = "Search__results__albumBtn";
            btn.textContent = t("search.albumAllTracks", { count: whole.tracks.length, countText: fmtNum(whole.tracks.length) });
            btn.title = t("search.albumAllTracksTitle");
            function onAlbumAllTracksButtonClick(ev) {
              ev.stopPropagation();
              selectAlbum(whole, false);
              playTrack(whole.tracks.indexOf(tr));
              showSearch(false);
            }
            btn.addEventListener("click", onAlbumAllTracksButtonClick);
            row.insertBefore(btn, row.querySelector(".Search__results__duration"));
          }
        }
        box.appendChild(row); count++;
      }
    });
  }
  if (!count) box.appendChild(bcHintEl(t("common.notFound")));
}

// ---------- 【検索】Bandcamp（キーワード検索→候補→マウント／URL 貼付は副経路） ----------
// キーワード検索の実処理は環境で異なる: Electron 殻ではブリッジ
// （window.bandcampSession）が Bandcamp 検索を担い、PWA では同 origin
// リレー（bc-search.py）の検索が担う（ダメならリゾルバ経路=MusicBrainz
// 同定 → Bandcamp アーティスト解決 → /music 列挙にフォールバック）。
// ブリッジは呼び出しのたびに遅延参照する（テストでの差し替えもこのため）。
const bcBridge = () => (typeof window !== "undefined" && window.bandcampSession) || null;
// ソース別のキーワード検索状態（candidates: 直近の候補。未検索は null、
// Bandcamp / YouTube は0件が []、Apple はセクション別オブジェクト）
const searchState = {
  bandcamp: { candidates: null, searching: false },
  ytmusic: { candidates: null, searching: false },
  apple: { candidates: null, searching: false },
};

async function refreshBcMounts() {
  try { await loadBcMounts(); } catch (e) { logError(t("search.logBcMountsLoadFailed"), e); }
  if (S.source === "bandcamp") renderSearch();
}

function bcHintEl(text) {
  const d = document.createElement("div");
  d.className = "Search__results__hint";
  d.textContent = text;
  return d;
}
function bcLabelEl(text) {
  const d = document.createElement("div");
  d.className = "Search__bc__label";
  d.textContent = text;
  return d;
}
function bcRow(artUrl, title, artist) {
  const row = document.createElement("div");
  row.className = "Search__results__row";
  const img = document.createElement("img");
  img.className = "Search__bc__thumb";
  img.alt = "";
  // YouTube サムネイルは maxres が無い動画でプレースホルダ（120x90）が
  // 200 で返ることがある。その場合は sd → hq へ落として実画像を出す。
  function onResultThumbLoad() {
    if (img.naturalWidth > 0 && img.naturalWidth <= 120) {
      if (img.src.includes("maxresdefault")) img.src = img.src.replace("maxresdefault", "sddefault");
      else if (img.src.includes("sddefault")) img.src = img.src.replace("sddefault", "hqdefault");
    }
  }
  img.addEventListener("load", onResultThumbLoad);
  if (artUrl) img.src = artUrl;
  const info = document.createElement("span");
  info.className = "Search__results__info";
  const t = document.createElement("span");
  t.className = "Search__results__title";
  t.textContent = title || "";
  const a = document.createElement("span");
  a.className = "Search__results__artist";
  a.textContent = artist || "";
  info.appendChild(t); info.appendChild(a);
  row.appendChild(img); row.appendChild(info);
  return row;
}

function renderBandcampSearch(box) {
  box.appendChild(bcHintEl(t("search.bcHint")));
  if (searchState.bandcamp.searching) box.appendChild(bcHintEl(t("search.bcSearching")));
  if (searchState.bandcamp.candidates) {
    box.appendChild(bcLabelEl(t("common.searchResults")));
    if (!searchState.bandcamp.candidates.length) box.appendChild(bcHintEl(t("common.notFound")));
    for (const c of searchState.bandcamp.candidates) {
      const row = bcRow(c.artUrl, c.title, c.artist);
      // リゾルバ経路の候補は albumId を既に持つので、ページ解決なしで直接マウントする。
      // albumId の無い候補（ブリッジ／リレーの検索結果）はページ URL から解決する
      // （殻ではブリッジ、PWA ではリレーの /music 列挙との照合）。
      function onBandcampCandidateRowClick() {
        if (c.albumId) mountFromResolverItem(c);
        else if (bcBridge()) mountFromPageUrl(c.url);
        else mountFromPageUrlViaRelay(c.url);
      }
      row.addEventListener("click", onBandcampCandidateRowClick);
      box.appendChild(row);
    }
  }
  const mounts = cachedBcMounts();
  if (mounts.length) {
    box.appendChild(bcLabelEl(t("search.bcMountedLabel")));
    for (const m of mounts) {
      const row = bcRow(m.artworkUrl, m.title, m.artist);
      const del = document.createElement("button");
      del.className = "Search__bc__del";
      del.textContent = "×";
      del.title = t("search.bcUnmountTitle");
      async function onBandcampUnmountButtonClick(ev) {
        ev.stopPropagation();
        await removeBcMount(m.kind, m.albumId);
        renderSearch();
      }
      del.addEventListener("click", onBandcampUnmountButtonClick);
      row.appendChild(del);
      function onBandcampMountRowClick() { playBcMount(m); }
      row.addEventListener("click", onBandcampMountRowClick);
      box.appendChild(row);
    }
  }
}

// マウントしたアルバムを minimal 埋め込みで開く。文脈（S.bcNow）と、購入リンク
// パネルの所有チェック対象（localStorage の bcEmbed 記録）もあわせて設定する。
function playBcMount(m) {
  const em = bandcampEmbedUrl(bcMountEmbedText(m));
  if (!em) return;
  setBcNowFromMount(m);
  try { localStorage.setItem(STORAGE_KEYS.bcEmbed, JSON.stringify({ kind: m.kind, id: String(m.albumId) })); } catch (e) { /* 保存できなくても再生は続ける */ }
  openEmbed(em);
  showSearch(false);
}

// アルバム／曲ページ URL を殻のブリッジで解決し、マウントして再生する
async function mountFromPageUrl(pageUrl) {
  const bridge = bcBridge();
  if (!bridge || typeof bridge.resolveUrl !== "function") {
    toast(t("search.bcResolveUnavailable"), 3600);
    return;
  }
  toast(t("search.bcResolving"), 4000);
  let res = null;
  try { res = await bridge.resolveUrl(pageUrl); } catch (e) { logError(t("search.logBcResolveFailed"), e); }
  if (!res || res.status !== "ok" || !res.album) {
    if (res && res.reason === "challenge") {
      toast(t("search.bcChallengeLogin"), 6400);
    } else {
      toast(t("search.bcResolveFailedToast"), 4200);
    }
    return;
  }
  const a = res.album;
  const rec = {
    kind: a.kind === "track" ? "track" : "album",
    albumId: String(a.albumId),
    title: a.title || "",
    artist: a.artist || "",
    artworkUrl: a.artworkUrl || "",
    pageUrl: a.pageUrl || pageUrl,
    mountedAt: Date.now(),
  };
  if (!rec.albumId || !rec.title) { toast(t("search.bcResolveFailedToast"), 4200); return; }
  await saveBcMount(rec);
  playBcMount(rec);
  toast(t("search.bcMountedToast", { title: rec.title }), 3000);
  if (S.source === "bandcamp") renderSearch();
}

// リゾルバ経路の候補（/music 列挙で albumId まで取れている）を直接マウントする
async function mountFromResolverItem(c) {
  const rec = {
    kind: c.kind === "track" ? "track" : "album",
    albumId: String(c.albumId || ""),
    title: c.title || "",
    artist: c.artist || "",
    artworkUrl: c.artUrl || "",
    pageUrl: c.url || "",
    mountedAt: Date.now(),
  };
  if (!rec.albumId || !rec.title) { toast(t("search.bcResolveFailedToast"), 4200); return; }
  await saveBcMount(rec);
  playBcMount(rec);
  toast(t("search.bcMountedToast", { title: rec.title }), 3000);
  if (S.source === "bandcamp") renderSearch();
}

// Bandcamp ページ URL の同一判定（末尾スラッシュとクエリ・フラグメントは無視する）
function sameBcPage(a, b) {
  try {
    const ua = new URL(a), ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname.replace(/\/+$/, "") === ub.pathname.replace(/\/+$/, "");
  } catch (e) { return false; }
}

// アルバム／曲ページ URL の貼付（PWA）: アーティストの /music 列挙（リレー経由）
// から該当アイテムを照合できれば、そのままマウントする。カスタムドメインや
// 照合できない場合は従来どおり埋め込み用 URL の案内を出す。
async function mountFromPageUrlViaRelay(pageUrl) {
  let artistRoot = "";
  try {
    const u = new URL(pageUrl);
    if (u.hostname === "bandcamp.com" || u.hostname.endsWith(".bandcamp.com")) artistRoot = u.origin + "/";
  } catch (e) { /* URL として読めない場合は案内に落とす */ }
  if (!artistRoot) {
    toast(t("search.bcEmbedUrlOnly"), 5200);
    return;
  }
  toast(t("search.bcResolving"), 4000);
  const res = await fetchBandcampMusic(artistRoot);
  if (res.status === "ok") {
    const hit = res.items.find((it) => it.pageUrl && sameBcPage(it.pageUrl, pageUrl));
    if (hit && hit.albumId) {
      await mountFromResolverItem({ kind: hit.kind, albumId: hit.albumId, title: hit.title, artist: "", artUrl: hit.artworkUrl, url: hit.pageUrl });
      return;
    }
  }
  toast(t("search.bcEmbedUrlOnly"), 5200);
}

// キーワードで Bandcamp を検索し、候補を結果欄に出す（主経路）
async function searchBandcamp(q) {
  const bridge = bcBridge();
  if (!bridge || typeof bridge.search !== "function") { await searchBandcampPwa(q); return; }
  if (!q) return;
  searchState.bandcamp.searching = true; searchState.bandcamp.candidates = null; renderSearch();
  let res = null;
  try { res = await bridge.search(q); } catch (e) { logError(t("search.logBcSearchFailed"), e); }
  searchState.bandcamp.searching = false;
  if (!res || res.status !== "ok") {
    if (res && res.reason === "challenge") {
      toast(t("search.bcChallengeSearchLogin"), 6400);
    } else {
      toast(t("search.bcSearchFailedToast"), 4200);
    }
    renderSearch();
    return;
  }
  searchState.bandcamp.candidates = Array.isArray(res.results) ? res.results : [];
  renderSearch();
}

// キーワード検索の PWA 経路（第1段）: 同 origin リレー（bc-search.py）で
// Bandcamp 本体の検索結果を取得し、候補として出す。殻のブリッジ検索と候補の
// 形は同じ（albumId は無く、クリック時にページ URL から解決する）。
// リレーが無い配信ではリゾルバ経路に、リレーがチャレンジ等で失敗した場合は
// リゾルバ経路も試し、それでもダメならリレー側の理由を正直に伝える。
async function searchBandcampPwa(q) {
  if (!q) return;
  searchState.bandcamp.searching = true; searchState.bandcamp.candidates = null; renderSearch();
  const res = await searchBandcampRelay(q);
  if (res.status === "ok") {
    searchState.bandcamp.searching = false;
    searchState.bandcamp.candidates = res.results;
    renderSearch();
    return;
  }
  if (res.status === "unavailable") {
    // リレー未設置の配信: 従来のリゾルバ経路そのものにフォールバックする
    searchState.bandcamp.searching = false;
    await searchBandcampViaResolver(q);
    return;
  }
  const ok = await searchBandcampViaResolver(q, { reportFailure: false });
  if (ok) return;
  searchState.bandcamp.searching = false;
  toast(res.reason === "challenge"
    ? t("search.bcChallengeWait")
    : t("search.bcSearchFailedToast"), 6400);
  renderSearch();
}

// キーワード検索の PWA 経路（第2段・フォールバック）: リゾルバでアーティスト
// を同定し、その Bandcamp アーティストページの /music 列挙（リレー経由）を
// 候補として出す。候補が提示できたら true を返す。
// opts.reportFailure=false のときは失敗時のトーストを出さない（呼び出し側が
// 別の理由を伝える場合）。
async function searchBandcampViaResolver(q, opts = {}) {
  const report = !opts || opts.reportFailure !== false;
  if (!q) return false;
  searchState.bandcamp.searching = true; searchState.bandcamp.candidates = null; renderSearch();
  let links = null;
  try { links = await resolveArtistLinks(q); } catch (e) { logError(t("search.logBcArtistResolveFailed"), e); }
  if (!links || !links.bandcampUrl) {
    searchState.bandcamp.searching = false;
    if (links && links.mbid) logError(t("search.logBcNotOnMusicBrainz"), new Error(links.name || q));
    if (report) {
      toast(links && links.status === "busy"
        ? t("search.musicBrainzBusy")
        : links && links.mbid
        ? t("search.bcNotOnMusicBrainz")
        : t("search.musicBrainzNotFound"), 5200);
    }
    renderSearch();
    return false;
  }
  const res = await fetchBandcampMusic(links.bandcampUrl);
  searchState.bandcamp.searching = false;
  if (res.status !== "ok") {
    if (report) {
      if (res.status === "error" && res.reason === "challenge") {
        toast(t("search.bcChallengeWait"), 6400);
      } else {
        toast(t("search.bcAlbumListFailed"), 4200);
      }
    }
    renderSearch();
    return false;
  }
  const artistName = links.name || q;
  searchState.bandcamp.candidates = res.items.map((it) => ({
    kind: it.kind, albumId: it.albumId, title: it.title, artist: artistName,
    url: it.pageUrl, artUrl: it.artworkUrl,
  }));
  renderSearch();
  return true;
}

// ---------- 【検索】YouTube（URL 貼付が主経路／キーワード検索はリレー経由） ----------
// キーワード検索は YouTube Data API v3 が要り、キーはサーバ側 config に
// ある（relay/youtube.py が代理する）。未設定・失敗は理由を正直に表示し、
// URL 貼付の経路は常に使える。

function renderYouTubeSearch(box) {
  if (searchState.ytmusic.searching) { box.appendChild(bcHintEl(t("common.searching"))); return; }
  if (searchState.ytmusic.candidates === null) {
    box.appendChild(bcHintEl(t("search.ytHint")));
    return;
  }
  if (!searchState.ytmusic.candidates.length) { box.appendChild(bcHintEl(t("common.notFound"))); return; }
  box.appendChild(bcLabelEl(t("common.searchResults")));
  for (const c of searchState.ytmusic.candidates) {
    const row = bcRow(c.thumb, c.title, c.artist);
    function onYouTubeCandidateRowClick() { startYouTube({ videoId: c.videoId, playlistId: null }); showSearch(false); }
    row.addEventListener("click", onYouTubeCandidateRowClick);
    box.appendChild(row);
  }
}

async function searchYouTube(text) {
  searchState.ytmusic.searching = true;
  searchState.ytmusic.candidates = null;
  renderSearch();
  const res = await searchYouTubeRelay(text);
  searchState.ytmusic.searching = false;
  if (res.status === "ok") {
    searchState.ytmusic.candidates = res.results;
  } else if (res.status === "error" && res.reason === "key-not-configured") {
    toast(t("search.ytKeyNotConfigured"), 5600);
  } else if (res.status === "unavailable") {
    toast(t("search.ytRelayUnavailable"), 4800);
  } else if (res.reason === "quota") {
    toast(t("search.ytQuota"), 5200);
  } else {
    toast(t("search.ytSearchFailed"), 4200);
  }
  renderSearch();
}


// ---------- 【検索】Apple Music（本接続: キーワード検索→候補→MusicKit 再生／URL 貼付は直接再生） ----------
// ログインするまで表示しない（選択肢自体を隠す。上の normalizeSource /
// refreshAppleSourceVisibility 参照）。ここへ来るのはログイン済みのときだけ
// だが、ログアウト直後等の競合でも候補を出さないようゲートでも守る。
function renderAppleSearchGate(box) {
  if (!appleSourceVisible()) return true;
  if (searchState.apple.searching) { box.appendChild(bcHintEl(t("search.amSearching"))); return true; }
  if (searchState.apple.candidates === null) {
    box.appendChild(bcHintEl(t("search.amHint")));
    return true;
  }
  return false;
}
function renderAppleCandidateRow(c) {
  const sub = (c.kind === "song" || c.kind === "track") ? ((c.artist || "") + (c.album ? " — " + c.album : "")) : (c.artist || "");
  const row = bcRow(c.artUrl, c.title, sub);
  if (c.durationMs) {
    const d = document.createElement("span");
    d.className = "Search__results__duration";
    d.textContent = fmt(c.durationMs / 1000);
    row.appendChild(d);
  }
  function onAppleCandidateRowClick() {
    playAppleItem(c).catch((e) => logError(t("search.logAmPlayFailed"), e));
    showSearch(false);
  }
  row.addEventListener("click", onAppleCandidateRowClick);
  return row;
}
function renderAppleSearch(box) {
  if (renderAppleSearchGate(box)) return;
  const sections = [
    [t("search.sectionSongs"), searchState.apple.candidates.songs], [t("search.sectionAlbums"), searchState.apple.candidates.albums],
    [t("search.sectionArtists"), searchState.apple.candidates.artists], [t("search.sectionPlaylists"), searchState.apple.candidates.playlists],
  ];
  let total = 0;
  for (const [label, items] of sections) {
    if (!items || !items.length) continue;
    total += items.length;
    box.appendChild(bcLabelEl(label));
    for (const c of items) box.appendChild(renderAppleCandidateRow(c));
  }
  if (!total) box.appendChild(bcHintEl(t("common.notFound")));
}

async function searchAppleKeyword(text) {
  if (!appleSourceVisible()) { normalizeSource(); renderSearch(); return; }
  searchState.apple.searching = true;
  searchState.apple.candidates = null;
  renderSearch();
  try {
    searchState.apple.candidates = await searchApple(text);
  } catch (e) {
    logError(t("search.logAmSearchFailed"), e);
    if (!amState.needsLogin) {
      toast(t("search.amSearchFailedToast", { error: (e && e.message) || e }), 4800);
    }
    searchState.apple.candidates = null;
  }
  searchState.apple.searching = false;
  if (S.source === "apple") renderSearch();
}

function isAppleMusicUrl(text) {
  try {
    const u = new URL(text);
    return u.hostname === "music.apple.com" || u.hostname.endsWith(".music.apple.com");
  } catch (e) { return false; }
}

// Search 画面の入力欄で Enter が押されたときの確定処理（ソースは Select の選択に従う）
function submitEmbedInput() {
  const text = $("#searchInput").value.trim();
  if (!text) return;
  if (S.source === "ytmusic") submitYouTubeInput(text);
  else if (S.source === "apple") submitAppleInput(text);
  else if (S.source === "bandcamp") submitBandcampInput(text);
}
function submitYouTubeInput(text) {
  const target = parseYouTubeInput(text);
  if (target) { startYouTube(target); showSearch(false); return; } // 候補クリック時と同じく検索ペインを畳む（再生開始時の共通挙動）
  // URL らしい入力は従来どおり読み取り失敗として案内し、それ以外は
  // キーワード検索として扱う（Data API リレー経由）
  if (/^https?:\/\//i.test(text) || text.includes("youtube") || text.includes("youtu.be")) {
    toast(t("search.ytUrlUnreadable"), 3600);
    return;
  }
  searchYouTube(text);
}
function submitAppleInput(text) {
  if (!appleSourceVisible()) { normalizeSource(); renderSearch(); return; }
  if (isAppleMusicUrl(text)) {
    // Apple Music の URL はキーワード検索ではなく直接再生を試みる。
    // 成功したら検索ペインを畳み、失敗したらペインに残して案内する
    // playAppleItem は失敗時も内部でトーストして resolve するため、
    // 再生が始まったかは amState.active で判定する
    playAppleItem({ kind: "url", url: text })
      .then(() => { if (amState.active) showSearch(false); else renderSearch(); })
      .catch((e) => {
        logError(t("search.logAmUrlPlayFailed"), e);
        toast(t("search.amUrlPlayFailedToast"), 5200);
        renderSearch();
      });
  }
  else if (/^https?:\/\//i.test(text)) toast(t("search.amUrlUnreadable"), 3600);
  else searchAppleKeyword(text); // URL でなければキーワード検索（本接続）
}
function submitBandcampInput(text) {
  const cls = classifyBandcampInput(text);
  if (cls === "page") {
    // アルバム／曲ページ URL: 殻のブリッジで解決してマウントする。
    // PWA ではリレー経由の /music 列挙と照合してマウントする（mountFromPageUrlViaRelay）。
    if (bcBridge() && typeof bcBridge().resolveUrl === "function") mountFromPageUrl(text);
    else mountFromPageUrlViaRelay(text);
    return;
  }
  if (cls === "keyword") { searchBandcamp(text); return; }
  // cls === "embed": 従来経路（埋め込み用 URL の貼付）
  const em = bandcampEmbedUrl(text);
  if (em) {
    openEmbed(em);
    // 最後に開いた Bandcamp 埋め込み（種別＋ID）を覚えておく。
    // 購入リンクパネルの所有チェック（アプリ版・ログイン時）が対象を引くために使う。
    const p = bandcampEmbedId(text);
    if (p) {
      try { localStorage.setItem(STORAGE_KEYS.bcEmbed, JSON.stringify(p)); } catch (e) { /* 保存できなくても再生は続ける */ }
      // マウント済みのアルバムなら、そのメタ情報をパネルへの文脈として補う
      applyBcEmbedContext(p.kind, p.id);
    }
  }
  else toast(t("search.bcEmbedUrlOnly"), 5200);
}

export { showSearch };
