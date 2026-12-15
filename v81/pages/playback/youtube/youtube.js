// Bitplane Robot I — 【モデル】YouTube（IFrame Player API）
// ステージ合成は二層構造（2026-12-10 お兄ちゃん決定）: 正方形のベース
// （#ytLayer、背景は黒）に、iframe を載せる箱（#ytVideo）を重ねる。
// 動画が 16:9 でも正方形でも、余白はベースの黒で受ける（プレイヤー内部の
// 黒帯も同色に溶ける）。ジャケ表示モードではベース全面にジャケを出す。
// ジャケは2段構え（2026-12-10 お兄ちゃん決定）: 第1段は YouTube Music
// の公式ジャケ、取れなければ動画自身のサムネイル。いずれも正方形に
// cover 切り取りで出す（YouTube Music と同じ作法）。MusicBrainz /
// iTunes 等によるジャケ探索は YouTube についてはしない。
// ステージ上の切替ボタンでジャケ表示 ⇔ 動画表示。再生開始は API 経由。
// ホバーパネルとの統合範囲: 再生/停止ボタンとジャケットのクリックで YouTube も操作でき、
// 再生状態はパネルのボタン表示（▶/⏸）にも反映する。シークバー・前へ/次へは統合していない。
import { S, STORAGE_KEYS } from "../../../common/state.js";
import { $, logError, toast, setPlayIcon, notifyShellAspect } from "../../../common/util.js";
import { closeEmbed, updateArtControls, syncEmbedUi, updateEmbedClose } from "../../overlay/overlay.js";
import { pauseApple } from "../apple/apple.js";
import { searchYtmArt } from "../../../common/resolver.js";
import { updateEmptyState } from "../../home/home.js";
import { glAbort } from "../local/local.js";
import { t } from "../../../common/i18n.js";

// ---------- 埋め込み URL パースとタイトル推定： 純粋関数ブロック（Node テスト対象） ----------
// __EMBED_PARSE_BEGIN__
function parseYouTubeId(text) {
  if (!text) return null;
  const t = String(text).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(t)) return t; // 生の動画ID
  let u;
  try { u = new URL(t); } catch (e) { return null; }
  const host = u.hostname.toLowerCase();
  const okId = (s) => (s && /^[A-Za-z0-9_-]{11}$/.test(s) ? s : null);
  if (host === "youtu.be" || host.endsWith(".youtu.be")) return okId(u.pathname.split("/").filter(Boolean)[0]);
  if (host.includes("youtube.com") || host.includes("youtube-nocookie.com")) {
    const v = okId(u.searchParams.get("v")); // watch?v= / music.youtube.com/watch?v=
    if (v) return v;
    const m = u.pathname.match(/\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m) return m[1];
  }
  return null;
}
function okPlaylistId(s) {
  return (s && /^[A-Za-z0-9_-]{8,}$/.test(s) ? s : null);
}
// YouTube Music のアルバム／プレイリスト URL は list= が本体で、動画 ID を
// 伴わないことがある（music.youtube.com/playlist?list=OLAK...）。曲 URL でも
// list=OLAK... が付いていればアルバム文脈として保持し、埋め込み側で
// プレイリスト読み込み（cuePlaylist → 再生位置の解決）に使う。
// 戻り値は { videoId, playlistId }（どちらか一方は null 可）。解釈できない
// 入力は null。browse/MPREb... 形式（アルバムページ ID）は動画・リストの
// ID を含まないため解決できず null になる（Data API 検索で代替する想定）。
function parseYouTubeInput(text) {
  if (!text) return null;
  const t = String(text).trim();
  const vid = parseYouTubeId(t);
  if (vid) {
    let list = null;
    try { list = new URL(t).searchParams.get("list"); } catch (e) { /* 生の動画 ID 等 */ }
    return { videoId: vid, playlistId: okPlaylistId(list) };
  }
  // プレイリスト ID 単体の貼り付け（OLAK…=YouTube Music のアルバム、
  // RDCLAK…=ミックス、PL…=通常プレイリスト、RD…=ラジオ）。
  // 動画 ID（11 文字固定）と紛れないよう接頭辞で判定する。
  if (/^(OLAK|RDCLAK|PL|RD)[A-Za-z0-9_-]{8,}$/.test(t)) return { videoId: null, playlistId: t };
  let u;
  try { u = new URL(t); } catch (e) { return null; }
  const host = u.hostname.toLowerCase();
  if (!(host === "youtu.be" || host.endsWith(".youtu.be") || host.includes("youtube.com") || host.includes("youtube-nocookie.com"))) return null;
  const list = okPlaylistId(u.searchParams.get("list"));
  return list ? { videoId: null, playlistId: list } : null;
}
function parseYtTitle(title, author) {
  let t = String(title || "").trim();
  let artist = String(author || "").replace(/\s*-\s*Topic\s*$/i, "").trim(); // 自動生成チャンネル「Artist - Topic」
  t = t.replace(/\s*[|｜].*$/, ""); // 「曲名 | 番組名」等の後ろを落とす
  t = t.replace(/(\s*[\(（\[【][^\)）\]】]*[\)）\]】]\s*)+$/, "").trim(); // 末尾の括弧書き（Official Video 等）を落とす
  const sep = t.match(/^(.+?)\s+[-–—]\s+(.+)$/); // 「Artist - Title」形式
  if (sep) { artist = sep[1].trim(); t = sep[2].trim(); }
  return { artist, track: t };
}
// ジャケ（動画自身のサムネイル）の候補 URL を解像度の高い順に返す。
// maxres が無い動画では sd / hq へフォールバックする（読み込みエラー時と、
// maxres のプレースホルダ画像（120x90）が返った場合の見分けは表示側）。
function ytThumbCandidates(videoId) {
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) return [];
  const base = "https://i.ytimg.com/vi/" + videoId + "/";
  return [base + "maxresdefault.jpg", base + "sddefault.jpg", base + "hqdefault.jpg"];
}
// __EMBED_PARSE_END__

export { parseYouTubeId, parseYouTubeInput, parseYtTitle, ytThumbCandidates };

// YouTube の初期表示モード（"video" = 動画から / "art" = ジャケから）。
// Random Play / Loop のトグルは永続化されていないため、永続化の方式はデバッグログと同じ
// localStorage の "squareplayer." プレフィックス付きキーに合わせた。デフォルトは "video"（従来どおり）。
export function ytStartMode() {
  try { return localStorage.getItem(STORAGE_KEYS.ytStartMode) === "art" ? "art" : "video"; } catch (e) { return "video"; }
}
export function setYtStartMode(mode) {
  try { localStorage.setItem(STORAGE_KEYS.ytStartMode, mode); } catch (err) { logError(t("common.settingsSaveFailed"), err); }
}

const ytState = { active: false, mode: "video", player: null, ready: false, pendingTarget: null, pendingStart: null, artFor: null, artCands: [], artIdx: 0 };
let ytApiPromise = null;
function loadYtApi() {
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((res) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (typeof prev === "function") prev(); res(); };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return ytApiPromise;
}
// 埋め込み解除（eject）ボタンの表示・解除操作は overlay.js で
// Bandcamp / YouTube / Apple Music 共通に一元管理する（updateEmbedClose）。
// target は動画 ID 文字列、または parseYouTubeInput の { videoId, playlistId }。
// playlistId がある場合はプレイリストとして読み込み、videoId が分かって
// いればその曲の位置から再生する（アルバム URL の再生導線）。
async function startYouTube(targetArg) {
  const target = typeof targetArg === "string" ? { videoId: targetArg, playlistId: null } : targetArg;
  if (!target || (!target.videoId && !target.playlistId)) return;
  closeEmbed();
  pauseApple(); // 再生源は1つに保つ（ローカル／Apple 開始時と対称）
  S.audio.pause();
  glAbort(); // ギャップレスの先行開始済みスタンバイがあれば止める
  ytState.active = true;
  S.ytNow = null; // 前の動画の文脈を持ち越さない（再生開始時に設定し直す）
  ytState.artFor = null; ytState.artCands = []; ytState.artIdx = 0;
  $("#ytArt").removeAttribute("src");
  $("#ytArt").style.display = "none";
  $("#ytLayer").hidden = false;
  updateEmbedClose();
  // 埋め込みを開いたらパネルは閉じておく（openEmbed と共通の挙動:
  // Search からの開始でも検索ペインごと閉じ、下部中央のアイコンだけが入口になる）
    $("#panel").classList.remove("open");
  syncEmbedUi(); // 埋め込み共通レイヤ: パネル出し分けを YouTube 表示中に切り替える
  $("#noart").style.display = "none";
  setYtMode(ytStartMode()); // 初期表示は設定に従う（デフォルトは動画。ジャケは切替ボタンでも出せる）
  updateArtControls();
  try {
    await loadYtApi();
    if (!ytState.active) return; // API 読み込み待ちの間に閉じられた
    if (ytState.player && ytState.ready) {
      loadYtTarget(target);
    } else if (ytState.player) {
      ytState.pendingTarget = target; // onReady で読み込む
    } else {
      ytState.pendingTarget = target;
      ytState.player = new YT.Player("ytFrame", {
        playerVars: { rel: 0, playsinline: 1 },
        events: {
          onReady: () => {
            ytState.ready = true;
            if (ytState.pendingTarget) { loadYtTarget(ytState.pendingTarget); ytState.pendingTarget = null; }
            maybeUpdateYtArt();
          },
          onStateChange: onYtStateChange,
        },
      });
    }
  } catch (e) {
    console.error(t("youtube.playerLoadFailedLog"), e);
    toast(t("youtube.playerLoadFailedToast"), 3600);
    stopYouTube();
  }
}
// プレイリストは cuePlaylist で「読み込みだけ」して、CUED が来てから
// getPlaylist() で目的の動画の位置を解決して playVideoAt で再生する
// （loadPlaylist は常に先頭から再生してしまうため、曲指定つきアルバム
// URL では目的の曲から始められない）。
function loadYtTarget(t) {
  const p = ytState.player;
  if (!p) return;
  if (t.playlistId && typeof p.cuePlaylist === "function") {
    ytState.pendingStart = t;
    p.cuePlaylist({ listType: "playlist", list: t.playlistId });
  } else if (t.videoId) {
    ytState.pendingStart = null;
    p.loadVideoById(t.videoId);
  }
}
function onYtStateChange(e) {
  if (!ytState.active) return;
  if (e.data === YT.PlayerState.CUED && ytState.pendingStart) {
    const p = e.target || ytState.player;
    const want = ytState.pendingStart;
    ytState.pendingStart = null;
    let idx = 0;
    try {
      const ids = p && typeof p.getPlaylist === "function" ? p.getPlaylist() : null;
      if (want.videoId && Array.isArray(ids)) {
        const i = ids.indexOf(want.videoId);
        if (i > 0) idx = i;
      }
    } catch (err) { logError(t("youtube.playlistPositionFailed"), err); }
    if (p && typeof p.playVideoAt === "function") p.playVideoAt(idx);
    else if (p && typeof p.playVideo === "function") p.playVideo();
    return;
  }
  if (e.data === YT.PlayerState.PLAYING) {
    setPlayIcon(true);
    maybeUpdateYtArt();
  } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED) {
    setPlayIcon(false);
  }
}
// ジャケ取得は2段構え（2026-12-10 お兄ちゃん決定）:
//   第1段: YouTube Music の公式ジャケ（リレー経由。通常の YouTube が
//     持っていないジャケを持っているケースがあるため）
//   第2段: 取れなければ、動画自身のサムネイル（最高解像度から順に試す）
// 表示はいずれも正方形へ cover 切り取り。MusicBrainz / iTunes による
// 探索はしない。まずサムネイルを即時に出しておき、YTM が取れたら
// 差し替える（YTM ジャケの読み込みに失敗した場合は、既存のエラー
// ハンドラが次候補＝サムネイルへ自動で落とす）。
// 曲名・アーティスト表示は従来どおりタイトルから推定して更新する。
function maybeUpdateYtArt() {
  const p = ytState.player;
  if (!p || typeof p.getVideoData !== "function") return;
  const vd = p.getVideoData();
  if (!vd || !vd.video_id || ytState.artFor === vd.video_id) return;
  ytState.artFor = vd.video_id;
  const { artist, track } = parseYtTitle(vd.title, vd.author);
  $("#nowTitle").textContent = track || vd.title || "YouTube";
  $("#nowArtist").textContent = artist;
  // サイドパネル文脈（S.bcNow / S.amNow と同型）。ローカル再生の文脈より
  // 優先されるよう、表示文字列ではなく明示文脈として保持する。
  S.ytNow = { artist: artist || "", track: track || vd.title || "", videoId: vd.video_id };
  console.log(`[Bitplane Robot I] youtube: ${vd.video_id} title="${vd.title}" -> artist="${artist}" track="${track}"`);
  ytState.artCands = ytThumbCandidates(vd.video_id);
  ytState.artIdx = 0;
  showYtArt();
  searchYtmArt(artist, track).then(async (r) => {
    if (!ytState.active || ytState.artFor !== vd.video_id) return;
    if (r && r.ok && r.url) {
      // YTM ジャケは無条件優先にしない。実測解像度（正方形クロップ後の
      // 実効辺 = min(幅, 高さ)）が動画サムネイルより低い場合は動画側を
      // 先に出す（YTM 候補が低解像度サムネイルのまま返るケースや、
      // =w1200 指定でも実体が小さいケースで全面表示が粗くなるため）。
      // 同等なら公式ジャケ（YTM）を優先する。重複 URL は除く。
      const cands = [...new Set([r.url, ...ytThumbCandidates(vd.video_id)])];
      const [ytmSize, vidSize] = await Promise.all([probeArtSize(cands[0]), probeArtSize(cands[1])]);
      if (!ytState.active || ytState.artFor !== vd.video_id) return;
      if (vidSize > ytmSize && cands.length > 1) cands.push(cands.shift());
      ytState.artCands = cands;
      ytState.artIdx = 0;
      showYtArt();
    }
  }).catch((e) => logError(t("youtube.ytmArtFetchFailed"), e));
}
// ジャケ候補の実効解像度（正方形クロップ後の辺）を実測する。
// プレースホルダ（幅120以下）と読み込み失敗は 0 として扱う。
function probeArtSize(url) {
  if (!url) return Promise.resolve(0);
  return new Promise((resolve) => {
    const img = new Image();
    const done = (v) => { img.onload = img.onerror = null; resolve(v); };
    function onProbeArtLoad() { done(img.naturalWidth > 120 ? Math.min(img.naturalWidth, img.naturalHeight) : 0); }
    img.onload = onProbeArtLoad;
    function onProbeArtError() { done(0); }
    img.onerror = onProbeArtError;
    img.src = url;
  });
}
function showYtArt() {
  const img = $("#ytArt");
  const u = ytState.artCands[ytState.artIdx];
  if (u) img.src = u; // 動画モードでも読み込みだけは進めておく
  // ジャケを出すのはジャケ表示モードのときだけ。動画モードでは背面に
  // 敷かず、黒ベース＋レターボックスに統一する（ステージ合成の共通化）
  img.style.display = u && ytState.mode === "art" ? "block" : "none";
}
function onYtArtError() {
  if (!ytState.active || !ytState.artCands.length) return;
  if (ytState.artIdx < ytState.artCands.length - 1) { ytState.artIdx++; showYtArt(); }
  else $("#ytArt").style.display = "none";
}
$("#ytArt").addEventListener("error", onYtArtError);
function onYtArtLoad() {
  if (!ytState.active || !ytState.artCands.length) return;
  const img = $("#ytArt");
  // maxres が無い動画ではプレースホルダ（120x90）が 200 で返ることがある。
  // 実画像とみなさず、次候補（sd / hq）へ進める。
  if (img.naturalWidth > 0 && img.naturalWidth <= 120 && ytState.artIdx < ytState.artCands.length - 1) {
    ytState.artIdx++;
    showYtArt();
  }
}
$("#ytArt").addEventListener("load", onYtArtLoad);
function setYtMode(mode) {
  ytState.mode = mode;
  // ジャケ表示中も音は鳴らし続けたいので、動画は display:none ではなく visibility で隠す
  $("#ytVideo").style.visibility = mode === "video" ? "visible" : "hidden";
  // 切替ボタンは下部中央のアイコン（動画表示中は image＝「ジャケを表示」、
  // ジャケ表示中は video＝「動画を表示」）。文字ラベルは aria-label / title に残す
  const toggle = $("#ytToggle");
  const label = mode === "video" ? t("youtube.showArt") : t("youtube.showVideo");
  toggle.title = label;
  toggle.setAttribute("aria-label", label);
  const iconArt = toggle.querySelector(".Overlay__yt__iconArt");
  const iconVideo = toggle.querySelector(".Overlay__yt__iconVideo");
  if (iconArt) iconArt.hidden = mode !== "video";
  if (iconVideo) iconVideo.hidden = mode === "video";
  toggle.hidden = !ytState.active;
  // ステージ形状: 動画表示は 16:9（CSS で全面化＋殻へリサイズ通知）、
  // ジャケ表示は正方形（ジャケは縦いっぱい・左右クロップの cover）
  document.body.classList.toggle("yt-video-mode", ytState.active && mode === "video");
  notifyShellAspect(mode === "video" ? "video" : "square");
  showYtArt(); // モードに応じてジャケの表示を切り替える
  syncEmbedUi(); // ジャケ⇔動画でホバー開閉の可否が変わるため出し分けを同期する
}
function onYtToggleClick() { setYtMode(ytState.mode === "video" ? "art" : "video"); }
$("#ytToggle").addEventListener("click", onYtToggleClick);
// 切替ボタンのラベル（title / aria-label）は言語切替に追随させる
function onLocaleChangeSyncYtMode() { if (ytState.active) setYtMode(ytState.mode); }
document.addEventListener("localechange", onLocaleChangeSyncYtMode);
function ytTogglePlay() {
  const p = ytState.player;
  if (!p || !ytState.ready || typeof p.getPlayerState !== "function") return;
  if (p.getPlayerState() === YT.PlayerState.PLAYING) p.pauseVideo(); else p.playVideo();
}
function stopYouTube() {
  if (!ytState.active) return;
  ytState.active = false;
  S.ytNow = null;
  ytState.pendingTarget = null;
  ytState.pendingStart = null;
  if (ytState.player && typeof ytState.player.stopVideo === "function") { try { ytState.player.stopVideo(); } catch (e) { console.warn("[Bitplane Robot I] " + t("youtube.stopFailed"), e); } }
  $("#ytLayer").hidden = true;
  $("#ytToggle").hidden = true;
  document.body.classList.remove("yt-video-mode");
  notifyShellAspect("square"); // 終了したら正方形ウィンドウへ戻す
  updateEmbedClose();
  syncEmbedUi(); // 埋め込み共通レイヤ: 専用ボタンを消し、ホバー開閉（ローカル仕様）に戻す
  setPlayIcon(!S.audio.paused);
  // パネルの曲表示をローカル側に戻す
  if (S.currentAlbum && S.qIndex >= 0 && S.currentAlbum.tracks[S.qIndex]) {
    const tr = S.currentAlbum.tracks[S.qIndex];
    $("#nowTitle").textContent = tr.title;
    $("#nowArtist").textContent = tr.artist + (S.currentAlbum.title ? " — " + S.currentAlbum.title : "");
  }
  updateEmptyState();
  updateArtControls();
}

export { ytState, startYouTube, stopYouTube, ytTogglePlay };
