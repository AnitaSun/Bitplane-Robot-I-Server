// Bitplane Robot I — Apple Music（MusicKit JS v3 本接続）
// 方針「Apple Music in, Spotify Out」（2026-12-13）。
// 開発者トークン（ES256 JWT）は署名鍵をサーバに置くため relay/apple.py が
// 短命（1時間）で発行し、ここは受け取って MusicKit.configure に渡すだけ。
// 鍵が未設定のサーバでは relay が key-not-configured を返し、Apple Music は
// 静かに無効化される（トーストを出さない。検索／設定 UI は appleConfigured()
// で出し分けする）。MusicKit CDN は Apple Music を使うときだけ遅延読み込み
// する（SW キャッシュ対象にしない外部 CDN）。
// 再生は購読者ログイン（authorize）でフル再生、未購読・authorize 不可の
// 場合はカタログの 30 秒プレビュー（previews[0].url）を <audio> で再生する
// フォールバックを持つ。ジャケ表示・パネル文脈は spotify.js と同型
// （#nowTitle / #nowArtist / #albumName / #art を書き、body クラス
// apple-controls-hidden でローカル専用コントロールだけを消す。
// MusicKit は画面を持たないため、タイトル・⏮⏸⏭・シークバーは
// control.css 側で残し、control.js の配線で Apple を操作する）。
import { S } from "../../../common/state.js";
import { $, fmt, logError, toast, setPlayIcon } from "../../../common/util.js";
import { APP_VERSION } from "../../../common/version.js";
import { t } from "../../../common/i18n.js";

const MUSICKIT_CDN = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
const NOT_CONFIGURED_CACHE_MS = 60 * 1000; // 未設定の否定キャッシュ（連打防止）
// authorize / setQueue が決着しない環境（殻 WebView2 の既定ポップアップで
// opener への postMessage が届かない等）で無言のまま固まらないための上限。
// authorize はサインイン＋2要素認証の時間を考えて長めに取る。
const AUTHORIZE_TIMEOUT_MS = 90 * 1000;
const SET_QUEUE_TIMEOUT_MS = 30 * 1000;

// 節目ログ（2026-12-13 実機: 候補クリック後に無言で真っ黒になり、
// console にも何も出なかったため、到達点が分かる最小限を残す）
function appleLog(msg) { console.log("[Bitplane Robot I] apple: " + msg); }
// 認可状態の診断ログ。isAuthorized と musicUserToken が食い違う
// （ログイン表示なのに再生で missing MusicUserToken）ケースの切り分け用。
// トークン全文は出さない（describeMusicUserToken で伏せる）。

// ---------- 純粋関数ブロック（Node テスト対象） ----------
// __APPLE_PARSE_BEGIN__
// artwork.url の {w}x{h} テンプレートを最大級（1200）に置換する。
// artwork は {url,width,height} でも URL 文字列でも受ける。
// {c}（切り取り方式）/ {f}（形式）が残っている形にも備える。
function appleArtUrl(artwork, size) {
  const url = typeof artwork === "string" ? artwork : (artwork && artwork.url) || "";
  if (!url) return "";
  const px = String(size || 1200);
  return String(url)
    .replace(/\{w\}/g, px)
    .replace(/\{h\}/g, px)
    .replace(/\{c\}/g, "bb")
    .replace(/\{f\}/g, "jpg");
}
// カタログ検索の1件 → 候補に正規化する（kind は song/album/artist/playlist）
function normalizeAppleCandidate(item, kind) {
  if (!item || !item.id) return null;
  const a = item.attributes || {};
  const previews = Array.isArray(a.previews) ? a.previews : [];
  return {
    kind: kind,
    id: String(item.id),
    title: a.name || "",
    artist: kind === "playlist" ? (a.curatorName || "") : kind === "artist" ? "" : (a.artistName || ""),
    album: kind === "song" ? (a.albumName || "") : "",
    artUrl: appleArtUrl(a.artwork),
    durationMs: a.durationInMillis || 0,
    previewUrl: (previews[0] && previews[0].url) || "",
    url: a.url || "",
  };
}
// music.api.music の検索応答 → 種別ごとの候補配列。
// 応答は {data:{results:{songs:{data:[...]},...}}} が基本形だが、
// results 直下・各タイプが配列の形でも落ちないように受ける。
function parseAppleSearchResults(json) {
  const out = { songs: [], albums: [], artists: [], playlists: [] };
  if (!json || typeof json !== "object") return out;
  const results = (json.data && json.data.results) || json.results || json;
  const kinds = { songs: "song", albums: "album", artists: "artist", playlists: "playlist" };
  for (const key of Object.keys(kinds)) {
    const section = results ? results[key] : null;
    const items = Array.isArray(section) ? section : (section && section.data) || [];
    for (const item of items) {
      const c = normalizeAppleCandidate(item, kinds[key]);
      if (c) out[key].push(c);
    }
  }
  return out;
}
// 候補 → music.setQueue のディスクリプタ。アーティストは setQueue に
// 直接の形が無いため、Apple Music の URL 経由（{url}）を試みる。
// kind:"url"（URL 貼付など、id を持たない候補）も {url} で試みる。
function appleQueueDescriptor(candidate) {
  if (!candidate) return null;
  if (candidate.kind === "song" && candidate.id) return { song: candidate.id, startPlaying: true };
  if (candidate.kind === "album" && candidate.id) return { album: candidate.id, startPlaying: true };
  if (candidate.kind === "playlist" && candidate.id) return { playlist: candidate.id, startPlaying: true };
  if ((candidate.kind === "url" || candidate.kind === "artist") && candidate.url) {
    return { url: candidate.url, startPlaying: true };
  }
  return null;
}
// 単曲再生でも曲終わりにアルバムの続きへ進めるよう、アルバム全曲を
// キューに入れる（{song} だけだとキューが1曲で自動送りしない。
// 2026-12-15 実機）。setQueue({songs, startPosition}) の startPosition は
// MusicKit JS v3 では効かず常に1曲目から再生された（同日実機: 5曲目を
// 選んでも1曲目、ループも1曲目だけ）。そのためキュー自体を選択曲が
// 先頭になるよう回転させる: [選択曲..末尾, 先頭..選択曲の前]。
// 自動送りは続きへ進み、末尾の次は1曲目へ戻り、全曲ループになる。
// 対象曲が一覧に無ければ null。
function appleAlbumQueueDescriptor(tracks, songId) {
  const ids = (Array.isArray(tracks) ? tracks : []).map((tr) => tr && tr.id).filter(Boolean);
  const start = ids.indexOf(String(songId || ""));
  if (!ids.length || start < 0) return null;
  return { songs: ids.slice(start).concat(ids.slice(0, start)), startPlaying: true };
}
// 曲終了時の自前自動送り（v103）。MusicKit のキュー自動送りに任せると
// repeatMode の数値解釈やキュー形式で進まない実機報告があったため、
// アルバム一覧を自前で持ち、終了検知で次曲を明示的に再生する保険を持つ。
// 次曲決定: シャッフル時は現在曲以外からランダム、通常は次の曲。
// 最終曲でループOFFなら null（停止）、ループONなら先頭へ戻る。
function appleNextTrack(tracks, currentId, opts) {
  const list = (Array.isArray(tracks) ? tracks : []).filter((tr) => tr && tr.id);
  if (!list.length) return null;
  const o = opts || {};
  const idx = list.findIndex((tr) => String(tr.id) === String(currentId || ""));
  if (o.shuffle && list.length > 1) {
    const rand = typeof o.random === "number" ? o.random : Math.random();
    const pool = list.filter((tr) => String(tr.id) !== String(currentId || ""));
    return pool[Math.min(pool.length - 1, Math.floor(rand * pool.length))];
  }
  if (idx < 0) return list[0];
  if (idx + 1 < list.length) return list[idx + 1];
  return o.loop ? list[0] : null;
}
// playbackState が終了相当か。MusicKit.PlaybackStates が取れれば
// ended/completed/stopped と比較し、無ければ既知の数値で判定する。
function appleIsEndedState(state, playbackStates) {
  if (playbackStates) {
    return state === playbackStates.ended
      || state === playbackStates.completed
      || state === playbackStates.stopped;
  }
  return state === 4 || state === 5 || state === 9;
}
// 自前自動送りすべきか。ユーザー一時停止・プレビュー・非Appleでは進めない。
// 終了状態で、直前まで再生していて、再生位置が曲末付近（または位置不明）
// のときだけ true。曲頭での stopped（読み込み失敗等）では進めない。
function appleShouldAutoAdvance(opts) {
  const o = opts || {};
  if (!o.active || o.preview || o.userPaused || !o.wasPlaying) return false;
  if (!appleIsEndedState(o.state, o.playbackStates)) return false;
  if (o.durationMs > 0 && o.positionMs >= 0) {
    return o.positionMs >= o.durationMs - 3000;
  }
  return true;
}
// トークン発行リレー（同 origin の /player/relay/apple.py）のエンドポイント。
// ドキュメントは /player/（ルートページ、v60 以降）と /player/vXX/
// （版フォルダ直接）の両方にあり、リレーはどちらから見ても
// /player/relay/ に共有で置かれる。版フォルダのセグメントがあれば
// 取り除いてルート基準で指す（resolver.js の relayBaseUrl と同じ配置
// 規則。v60 のルート化でここだけ旧 "../relay/" のまま残り、ルート
// ページから /relay/apple.py を叩いて 404 → 未設定扱いでログインボタンが
// 無効のまま固まった。2026-12-13 実機）。リレーは配信元サーバーにだけ
// 存在するので、http(s) 以外のベース（file:// 等）では "" を返し、
// 静かに無効化される。
function appleRelayEndpoint(baseHref) {
  let base;
  try { base = new URL(".", String(baseHref || "")); } catch (e) { return ""; }
  if (base.protocol !== "http:" && base.protocol !== "https:") return "";
  const segs = base.pathname.split("/");
  const idx = segs.findIndex((x) => /^v[0-9]+$/.test(x));
  if (idx !== -1) base.pathname = segs.slice(0, idx).join("/") + "/";
  return new URL("relay/apple.py?op=apple-token", base).href;
}
// relay の応答 → {token, expiresAtMs}。未設定・エラー・形式不正は null。
// expiresAt は epoch ミリ秒が正だが、秒・ISO 文字列でも読めるようにする。
function parseAppleTokenResponse(json, nowMs) {
  if (!json || json.status !== "ok" || !json.token) return null;
  let expiresAtMs = 0;
  if (typeof json.expiresAt === "number" && json.expiresAt > 0) {
    expiresAtMs = json.expiresAt < 1e12 ? json.expiresAt * 1000 : json.expiresAt;
  } else if (typeof json.expiresAt === "string") {
    const parsed = Date.parse(json.expiresAt);
    if (isFinite(parsed)) expiresAtMs = parsed;
  }
  if (!expiresAtMs) expiresAtMs = (nowMs || Date.now()) + 3600 * 1000;
  return { token: String(json.token), expiresAtMs };
}
function appleTokenNeedsRefresh(expiresAtMs, nowMs, marginMs) {
  if (!expiresAtMs) return true;
  return expiresAtMs - (nowMs || Date.now()) <= (marginMs == null ? 5 * 60 * 1000 : marginMs);
}
// 30秒プレビューへ落とすべきかの判定。フル再生できる状態
// （設定済み＋authorize 済み＋失敗なし）では落とさない。
function shouldUseApplePreview(opts) {
  const o = opts || {};
  if (!o.previewUrl) return false;
  if (o.configured === false) return true;
  if (o.authorizeFailed || o.playbackFailed) return true;
  if (!o.authorized) return true;
  return false;
}
// 検索ストアフロントの判断: ログイン済みならユーザーのストアフロント
// （music.storefrontId。再生可否と一致させるため）、未ログインなら
// "jp"（MusicKit の既定は US 寄りで、日本の曲が検索で欠けやすいため。
// このアプリの主戦場は日本のカタログ。ログイン後に再生する際、ID が
// ストアフロントで解決できなければプレビューへフォールバックする）。
function pickAppleStorefront(isAuthorized, storefrontId) {
  if (isAuthorized && storefrontId) return String(storefrontId);
  return "jp";
}
// nowPlayingItem（MediaItem）→ 表示用に正規化。v3 の MediaItem は
// title / artistName / albumName / artworkURL / playbackDuration を
// 直接持ち、attributes 経由でも読める。どちらでも落ちないように受ける。
function parseAppleNowPlayingItem(item) {
  if (!item) return null;
  const a = item.attributes || {};
  const previews = Array.isArray(a.previews) ? a.previews : [];
  return {
    id: item.id ? String(item.id) : "",
    title: a.name || item.title || "",
    artist: a.artistName || item.artistName || "",
    album: a.albumName || item.albumName || "",
    artUrl: appleArtUrl(a.artwork) || appleArtUrl(item.artworkURL),
    durationMs: a.durationInMillis || (item.playbackDuration ? Math.round(item.playbackDuration * 1000) : 0),
    previewUrl: (previews[0] && previews[0].url) || "",
    url: a.url || item.url || "",
  };
}
// playbackStateDidChange の state が「再生中」か。MusicKit.PlaybackStates
// が取れればそれと比較し、無ければ既知の数値（playing=2）で判定する。
function appleIsPlayingState(state, playbackStates) {
  if (playbackStates && typeof playbackStates.playing !== "undefined") {
    return state === playbackStates.playing;
  }
  return state === 2;
}
// 開発者トークンの期限切れ・無効が疑われるエラーか（再取得して1回だけ
// リトライする判断材料。MusicKit のエラー形式は一定しないため緩く見る）
function isAppleAuthError(e) {
  if (!e) return false;
  if (e.status === 401 || e.statusCode === 401) return true;
  const msg = String(e.message || e || "").toLowerCase();
  return msg.includes("401") || msg.includes("unauthorized") || msg.includes("developer token");
}
// MusicUserToken の診断表示（2026-12-15 実機: isAuthorized=true なのに
// 再生で "missing MusicUserToken" になったため、トークンの有無を
// ログで切り分ける）。トークンは資格情報なので全文は絶対に出さず、
// 有無・長さ・先頭4文字と末尾4文字だけに伏せる。短い文字列は
// 先頭・末尾で全体が割れるため伏せ字だけにする。
function describeMusicUserToken(token) {
  const s = typeof token === "string" ? token : "";
  if (!s) return "missing";
  if (s.length <= 12) return `present len=${s.length} (masked)`;
  return `present len=${s.length} head=${s.slice(0, 4)} tail=${s.slice(-4)}`;
}
// __APPLE_PARSE_END__

// ---------- 状態 ----------
// 公開 API の約束は {configured, needsLogin, playing}。active / loggedIn /
// preview / track などは spotify.js の spState と同型の追加情報。
const amState = {
  configured: null, // null=未確認 / true=relay がトークンを発行できる / false=未設定・取得不可
  needsLogin: false, // 設定済みだが未ログイン（設定 UI のログイン導線用）
  playing: false,
  active: false, // Apple Music（フル／プレビュー）が現在の再生源か
  loggedIn: false,
  preview: false, // 30秒プレビュー再生中か
  track: null, // 表示中の曲 {title, artist, album, artUrl, durationMs, ...}
  positionMs: 0,
  durationMs: 0,
  lastError: "",
};

// 再生開始前に他ソースを止めるフック（循環 import 回避のため search.js が
// 登録する。closeEmbed / stopYouTube などはそちらが担う）
let beforePlayHook = null;
function setAppleBeforePlayHook(fn) { beforePlayHook = fn; }
// Apple が現在の再生源になった／外れたことの通知フック（overlay.js が
// 登録し、埋め込み解除 eject ボタンの表示を3ソース共通で同期する。
// apple.js から overlay.js を import すると循環するためフックで受ける）
let activeHook = null;
let lastNotifiedActive = false;
function setAppleActiveHook(fn) {
  activeHook = fn;
  lastNotifiedActive = !amState.active; // 登録時点で現在の状態を1回同期する
  notifyAppleActive();
}
function notifyAppleActive() {
  // 仮表示→プレビュー等の beginApplePlayback 連打で重複通知しない
  if (!activeHook || amState.active === lastNotifiedActive) return;
  lastNotifiedActive = amState.active;
  try { activeHook(amState.active); } catch (e) { logError(t("apple.activeHookFailed"), e); }
}

// ---------- 開発者トークン（relay 経由） ----------
let tokenCache = null; // {token, expiresAtMs}
let tokenPromise = null;
let notConfiguredUntil = 0;

async function fetchDeveloperToken(force) {
  if (!force && tokenCache && !appleTokenNeedsRefresh(tokenCache.expiresAtMs)) {
    return tokenCache.token;
  }
  if (!force && !tokenCache && Date.now() < notConfiguredUntil) return "";
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const endpoint = appleRelayEndpoint(location.href);
    if (!endpoint) {
      // file:// 等、リレーが存在しない環境。静かに無効化する
      amState.configured = false;
      notConfiguredUntil = Date.now() + NOT_CONFIGURED_CACHE_MS;
      return "";
    }
    try {
      // タイムアウトなしだと応答が返らない環境で状態確認が決着せず、
      // 設定画面のボタンが無効のまま固まる（無言故障の温床）
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null;
      let res;
      try {
        res = await fetch(endpoint, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined });
      } finally {
        if (timer) clearTimeout(timer);
      }
      const json = await res.json().catch(() => null);
      const parsed = parseAppleTokenResponse(json, Date.now());
      if (!parsed) {
        // key-not-configured 等。未設定は正常な状態なのでトーストは出さない。
        // ただし HTTP エラーや JSON でない応答は配置ミスの疑いなので
        // ログに残す（v60 のリレー URL ずれが無言で未設定化した反省）
        amState.configured = false;
        amState.needsLogin = false;
        tokenCache = null;
        notConfiguredUntil = Date.now() + NOT_CONFIGURED_CACHE_MS;
        if (!res.ok || !json || !json.status) {
          logError(t("apple.tokenRelayError", { reason: `http-${res.status}` }),
            new Error(`apple-token relay http ${res.status}`));
        } else if (json.reason && json.reason !== "key-not-configured") {
          logError(t("apple.tokenRelayError", { reason: json.reason }),
            new Error(json.reason));
        }
        return "";
      }
      tokenCache = parsed;
      amState.configured = true;
      return parsed.token;
    } catch (e) {
      // 通信失敗も静かに無効化（検索 UI が Apple を出さなくなるだけ）
      logError(t("apple.tokenFetchFailed"), e);
      amState.configured = false;
      notConfiguredUntil = Date.now() + NOT_CONFIGURED_CACHE_MS;
      return "";
    } finally {
      tokenPromise = null;
    }
  })();
  return tokenPromise;
}

// relay がトークンを発行できるか。未設定なら false（静かに無効化）。
// トークンはキャッシュし、期限前に再取得する。MusicKit CDN は読み込まない。
async function appleConfigured() {
  return !!(await fetchDeveloperToken(false));
}

function appleLoggedIn() {
  return !!(musicInstance && musicInstance.isAuthorized);
}

// ---------- MusicKit の遅延読み込みと configure ----------
let musicInstance = null;
let configuredToken = "";
let musicKitPromise = null;

function loadMusicKitScript() {
  if (window.MusicKit) return Promise.resolve();
  if (musicKitPromise) return musicKitPromise;
  musicKitPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      musicKitPromise = null;
      reject(new Error(t("apple.musickitLoadTimeout")));
    }, 15000);
    const done = () => { clearTimeout(timer); resolve(); };
    // 公式の読み込み完了通知は document の musickitloaded イベント。
    // script の onload で window.MusicKit が既に居る場合も拾う（保険）。
    document.addEventListener("musickitloaded", done, { once: true });
    const s = document.createElement("script");
    s.src = MUSICKIT_CDN;
    s.async = true;
    function onMusicKitScriptLoad() { if (window.MusicKit) done(); }
    s.onload = onMusicKitScriptLoad;
    function onMusicKitScriptError() {
      clearTimeout(timer);
      musicKitPromise = null;
      reject(new Error(t("apple.musickitLoadFailed")));
    }
    s.onerror = onMusicKitScriptError;
    document.head.appendChild(s);
  });
  return musicKitPromise;
}

// MusicKit の認可保存（localStorage の music.* キー）がアプデ／再起動で
// 消える実機報告への対策（2026-12-15 v66 ログイン済み→v67 でログアウト）。
// authorize 成功時に music.* エントリを自前キーへ退避し、configure 前に
// music.* が無ければ戻す。値は資格情報なのでログにはキー名だけ出す。
const MK_STORAGE_BACKUP_KEY = "robotI.appleMusicKitStorage.v1";
function musicKitStorageKeys() {
  const keys = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("music.")) keys.push(k);
    }
  } catch (e) { /* storage 不可なら諦める */ }
  return keys;
}
function backupMusicKitStorage() {
  try {
    const entries = {};
    for (const k of musicKitStorageKeys()) entries[k] = localStorage.getItem(k);
    if (Object.keys(entries).length) {
      localStorage.setItem(MK_STORAGE_BACKUP_KEY, JSON.stringify(entries));
    }
  } catch (e) { /* 退避できなくても再生は止めない */ }
}
function restoreMusicKitStorage() {
  try {
    for (const k of musicKitStorageKeys()) {
      if (k.endsWith(".itre")) localStorage.removeItem(k);
    }
    if (musicKitStorageKeys().some((k) => k.endsWith(".media-user-token"))) return;
    const raw = localStorage.getItem(MK_STORAGE_BACKUP_KEY);
    if (!raw) return;
    const entries = JSON.parse(raw);
    for (const [k, v] of Object.entries(entries)) {
      // .itre はセッション系の疑いがあり、古い値を戻すと
      // CONTENT_EQUIVALENT でフル再生が落ちる（2026-12-15 実機）。
      // media-user-token だけ戻し、itre は MusicKit に作り直させる。
      if (k.startsWith("music.") && !k.endsWith(".itre") && typeof v === "string") localStorage.setItem(k, v);
    }
  } catch (e) { /* 復元できなくても configure は続ける */ }
}
function clearMusicKitStorageBackup() {
  try { localStorage.removeItem(MK_STORAGE_BACKUP_KEY); } catch (e) { /* noop */ }
}

async function ensureMusicKit(forceToken, forceConfigure) {
  const token = await fetchDeveloperToken(!!forceToken);
  if (!token) {
    const err = new Error(t("apple.notConfiguredError"));
    err.code = "key-not-configured";
    throw err;
  }
  await loadMusicKitScript();
  restoreMusicKitStorage();
  if (musicInstance && musicInstance.isAuthorized
      && (configuredToken !== token || forceConfigure)) {
    // 既に authorize 済みの場合は再 configure をスキップする。
    // 開発者トークン更新（1時間TTL）に伴う再 configure が
    // MusicUserToken を落とし、isAuthorized=true のまま再生で
    // "missing MusicUserToken" になる疑いがあるため（2026-12-15 実機）。
    // 開発者トークンの期限切れは検索・再生の 401 側で検知して
    // 再ログインへ誘導する方が、認可状態を壊すより安全。
    // configuredToken を進めておき、同じ判断のログを繰り返さない。
    configuredToken = token;
  } else if (!musicInstance || configuredToken !== token || forceConfigure) {
    // トークン更新時は再 configure を試みる（1時間超のセッション対策。
    // 再 configure が効かない実装でも、失敗を握って旧インスタンスで続行する）
    try {
      window.MusicKit.configure({
        developerToken: token,
        // app.build は版ごとに変えない。MusicKit の認可保存は
        // app 情報に紐付く疑いがあり、build に APP_VERSION を入れると
        // アプデのたびにログインが消える（2026-12-15 実機 v64→v65）。
        app: { name: "Bitplane Robot I", build: "1.0" },
        // storefrontId を指定しないと既定の us になり、日本の購読で
        // authorize しても musicUserToken はあるのに再生側が
        // "missing MusicUserToken" になる（2026-12-15 実機 v63:
        // isAuthorized=true / token present len=246 / storefrontId=us）。
        // このアプリの主戦場は日本のカタログなので jp に固定する。
        storefrontId: "jp",
        // Apple のエラーダイアログで固まらず、こちらのプレビュー
        // フォールバックとトーストで扱う。
        suppressErrorDialog: true,
      });
      configuredToken = token;
    } catch (e) {
      if (!musicInstance) throw e;
      logError(t("apple.musickitReconfigureFailed"), e);
      configuredToken = token; // 毎回再試行してログを増やさない
    }
    musicInstance = window.MusicKit.getInstance();
    attachMusicListeners(musicInstance);
  }
  syncAuthState();
  return musicInstance;
}

function syncAuthState() {
  const was = amState.loggedIn;
  amState.loggedIn = appleLoggedIn();
  amState.needsLogin = amState.configured === true && !amState.loggedIn;
  // MusicKit のログイン復元は configure 直後には間に合わず非同期に
  // authorizationStatusDidChange で届くことがある。検索ソース選択肢など
  // 表示側が追随できるよう、変化を document イベントで知らせる
  // （2026-12-15 実機: 設定ページを開くまで検索に Apple Music が出ない）。
  if (amState.loggedIn !== was && typeof document !== "undefined" && document.dispatchEvent) {
    document.dispatchEvent(new CustomEvent("appleauthchange", { detail: { loggedIn: amState.loggedIn } }));
  }
}

function attachMusicListeners(music) {
  if (!music || music.__robotListenersAttached) return;
  music.__robotListenersAttached = true;
  function onMusicPlaybackStateDidChange(e) {
    if (amState.preview) return; // プレビュー中は <audio> 側が正
    const states = window.MusicKit && window.MusicKit.PlaybackStates;
    const wasPlaying = amState.playing;
    const state = e && e.state;
    amState.playing = typeof music.isPlaying === "boolean"
      ? music.isPlaying
      : appleIsPlayingState(state, states);
    appleLog(`playbackState=${state} playing=${amState.playing} queuePos=${music.queue && music.queue.position} queueLen=${music.queue && music.queue.length} nowId=${music.nowPlayingItem && music.nowPlayingItem.id} time=${music.currentPlaybackTime} dur=${music.currentPlaybackDuration} repeat=${music.repeatMode} shuffle=${music.shuffleMode}`);
    if (appleShouldAutoAdvance({
      active: amState.active, preview: amState.preview,
      userPaused: appleUserPaused, wasPlaying, state, playbackStates: states,
      positionMs: Math.round((music.currentPlaybackTime || 0) * 1000),
      durationMs: Math.round((music.currentPlaybackDuration || 0) * 1000) || amState.durationMs,
    })) {
      scheduleAppleAutoAdvance(amState.track && amState.track.id, "state-ended");
    }
    syncAppleProgress();
    setPlayIcon(amState.playing);
    syncMediaSessionState();
  }
  music.addEventListener("playbackStateDidChange", onMusicPlaybackStateDidChange);
  function onMusicNowPlayingItemDidChange(e) {
    appleLog(`nowPlayingItemDidChange id=${(e && e.item && e.item.id) || (music.nowPlayingItem && music.nowPlayingItem.id) || ""} queuePos=${music.queue && music.queue.position} queueLen=${music.queue && music.queue.length}`);
    if (!amState.active || amState.preview) return;
    const parsed = parseAppleNowPlayingItem((e && e.item) || music.nowPlayingItem);
    if (!parsed || (!parsed.title && !parsed.artist)) return;
    // 候補クリック時の仮表示（ジャケ等）を、欠けた項目だけ引き継ぐ
    const prev = amState.track || {};
    amState.track = Object.assign({}, prev, parsed, {
      artUrl: parsed.artUrl || prev.artUrl || "",
      previewUrl: parsed.previewUrl || prev.previewUrl || "",
      url: parsed.url || prev.url || "",
    });
    amState.durationMs = parsed.durationMs || amState.durationMs;
    amState.positionMs = 0;
    syncAppleTracklistPlaying(parsed.id);
    syncAppleUi();
  }
  music.addEventListener("nowPlayingItemDidChange", onMusicNowPlayingItemDidChange);
  try {
    music.addEventListener("queuePositionDidChange", (e) => {
      appleLog(`queuePositionDidChange pos=${(e && e.position) ?? (music.queue && music.queue.position)} queueLen=${music.queue && music.queue.length} nowId=${music.nowPlayingItem && music.nowPlayingItem.id}`);
    });
  } catch (e) { /* 未対応環境では無視 */ }
  function onMusicAuthorizationStatusDidChange() {
    syncAuthState();
  }
  music.addEventListener("authorizationStatusDidChange", onMusicAuthorizationStatusDidChange);
  // 非購読など再生側の失敗。イベント名は実装依存のため、来たら
  // プレビューへ落とす（来なければ setQueue の失敗側で拾う）
  function onMusicPlaybackError(e) {
    logError(t("apple.playbackError"), new Error((e && e.message) || "playbackError"));
    if (amState.active && !amState.preview && amState.track && amState.track.previewUrl) {
      playPreview(amState.track, t("apple.previewFallbackFullFailed"));
    }
  }
  music.addEventListener("playbackError", onMusicPlaybackError);
}

// ---------- ログイン／ログアウト／状態 ----------
// authorize の多重実行と「決着しなかった authorize」の後始末。
// サインイン窓を閉じても MusicKit 側の authorize Promise が決着しない
// 環境があり、その状態で再度 authorize() を呼んでも新しい窓が開かず
// 無言になる（2026-12-13 実機: 設定のログインボタンが無反応）。
// 実行中は二重に呼ばず、タイムアウトした場合は次回ログイン時に
// MusicKit を再 configure してから authorize し直す。
let authorizeInFlight = false;
// 再起動後に復元したトークンだけではフル再生が CONTENT_EQUIVALENT で
// 落ちる（2026-12-15 実機）。セッション中1回 authorize() を通して
// 再生セッションを確立する。トークンがあれば窓は出ない想定。
let authorizeStuck = false;
function appleMusicKitReady() { return !!musicInstance; }
// music.authorize() の決着待ち。Promise が返らなくても isAuthorized が
// 立てば成功として進み（ポーリング）、どちらも来なければタイムアウトで
// 失敗にする。戻り値は決着の経路（"promise" / "poll" / "poll-no-token"）。
// ただし isAuthorized だけでは成功にしない: MusicUserToken が実際に
// 届くまで待つ（2026-12-15 実機: isAuthorized=true なのにトークンが無く
// 再生で "missing MusicUserToken" になった）。isAuthorized が立ってから
// tokenGraceMs（既定10秒）待ってもトークンが来なければ、その旨を
// ログに残して進む（無限に待たない。再生側のフォールバックに委ねる）。
const AUTHORIZE_TOKEN_GRACE_MS = 10 * 1000;
async function authorizeMusic(music, timeoutMs, tokenGraceMs) {
  if (authorizeInFlight) {
    appleLog("authorize already in flight -> skip");
    const err = new Error("authorize already in flight");
    err.code = "authorize-in-flight";
    throw err;
  }
  authorizeInFlight = true;
  appleLog("authorize start");
  const authPromise = (async () => music.authorize())();
  // race に負けた後の遅延 reject を未処理にしない。遅れて成功したら
  // ログイン状態だけ追随させる（次回クリックでフル再生できる）
  authPromise.catch(() => {});
  authPromise.then(() => syncAuthState(), () => {});
  let timer = null;
  let poll = null;
  const graceMs = tokenGraceMs == null ? AUTHORIZE_TOKEN_GRACE_MS : tokenGraceMs;
  try {
    const result = await Promise.race([
      authPromise.then(() => "promise"),
      new Promise((resolve) => {
        let authorizedAt = 0;
        poll = setInterval(() => {
          if (music.isAuthorized && music.musicUserToken) { resolve("poll"); return; }
          if (music.isAuthorized && !authorizedAt) authorizedAt = Date.now();
          if (authorizedAt && Date.now() - authorizedAt >= graceMs) {
            appleLog(`authorize: isAuthorized but no MusicUserToken after ${graceMs}ms grace`);
            resolve("poll-no-token");
          }
        }, 500);
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"),
          timeoutMs == null ? AUTHORIZE_TIMEOUT_MS : timeoutMs);
      }),
    ]);
    // Promise 経路で決着した場合も、トークンが未着なら猶予まで待つ
    if (result === "promise" && music.isAuthorized && !music.musicUserToken) {
      const deadline = Date.now() + graceMs;
      while (!music.musicUserToken && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
      }
      if (!music.musicUserToken) {
        appleLog(`authorize: promise settled but no MusicUserToken after ${graceMs}ms grace`);
      }
    }
    appleLog(`authorize settled: ${result} isAuthorized=${!!music.isAuthorized}`);
    if (music.isAuthorized && music.musicUserToken) backupMusicKitStorage();
    if (result === "timeout" && !music.isAuthorized) {
      authorizeStuck = true; // 次回ログイン時に再 configure してから試す
      throw new Error("authorize timeout (popup result never arrived)");
    }
    authorizeStuck = false;
    return result;
  } catch (e) {
    appleLog(`authorize failed: ${(e && e.message) || e}`);
    throw e;
  } finally {
    authorizeInFlight = false;
    if (timer) clearTimeout(timer);
    if (poll) clearInterval(poll);
  }
}
// setQueue / play が決着しない場合の上限（遅延 reject は握って未処理にしない）
async function withAppleTimeout(promise, timeoutMs, label) {
  promise.catch(() => {});
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(label + " timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function appleLogin() {
  appleLog(`login start configured=${amState.configured} ready=${appleMusicKitReady()} inFlight=${authorizeInFlight} stuck=${authorizeStuck}`);
  try {
    if (authorizeInFlight) {
      toast(t("apple.loginInProgress"), 4200);
      return;
    }
    if (!(await appleConfigured())) {
      toast(t("apple.notConfiguredToast"), 5600);
      return;
    }
    // 前回 authorize が決着しなかった場合は、MusicKit を再 configure
    // （新しい開発者トークンで）してから authorize し直す。そのまま
    // authorize() を呼んでも新しいサインイン窓が開かないことがあるため。
    const music = await ensureMusicKit(authorizeStuck, authorizeStuck);
    if (authorizeStuck) {
      appleLog("login: reconfigured MusicKit after stuck authorize");
      authorizeStuck = false;
    }
    if (music.isAuthorized) {
      syncAuthState();
      toast(t("apple.alreadyLoggedIn"), 3200);
      return;
    }
    await authorizeMusic(music); // Apple のポップアップでログイン
    syncAuthState();
    if (amState.loggedIn) toast(t("apple.loggedIn"), 3600);
    else {
      amState.needsLogin = true;
      toast(t("apple.loginIncomplete"), 4800);
    }
  } catch (e) {
    logError(t("apple.loginFailed"), e);
    amState.lastError = (e && e.message) || String(e);
    amState.needsLogin = amState.configured === true;
    toast(t("apple.loginFailedToast"), 5600);
  }
}

async function appleLogout() {
  try {
    if (await appleConfigured()) {
      const music = await ensureMusicKit(false);
      pauseApplePlayback();
      if (music.isAuthorized) await music.unauthorize();
    }
  } catch (e) {
    logError(t("apple.logoutFailed"), e);
  }
  clearMusicKitStorageBackup();
  deactivateApple();
  syncAuthState();
  amState.needsLogin = amState.configured === true;
  setPlayIcon(false);
  toast(t("apple.loggedOut"), 3200);
}

// 設定 UI 用の状態取得。設定済みなら MusicKit を読み込んで
// ログイン状態（前回の authorize の永続化含む）を正しく返す。
// ready は MusicKit の読み込み＋configure まで済んでいるか。設定画面は
// ready になるまでログインボタンを有効化しない（読み込み待ちの間に
// 押すと、authorize のポップアップがユーザー操作から切り離されて
// ブラウザ／殻に止められ、無言で開かないことがあるため）。
async function refreshAppleStatus() {
  // 未設定だった場合は、サーバ側を設定した直後でも拾えるよう強制再確認
  const configured = !!(await fetchDeveloperToken(amState.configured !== true));
  if (!configured) {
    amState.loggedIn = false;
    amState.needsLogin = false;
    return { configured: false, loggedIn: false, ready: false };
  }
  let ready = appleMusicKitReady();
  try {
    await ensureMusicKit(false);
    ready = appleMusicKitReady();
  } catch (e) {
    logError(t("apple.statusCheckFailed"), e);
    amState.lastError = (e && e.message) || String(e);
    ready = false;
  }
  syncAuthState();
  return { configured: true, loggedIn: amState.loggedIn, ready };
}

// ---------- 検索 ----------
// カタログ検索は開発者トークンだけで引ける（ログイン不要）。
// 未設定時は例外を投げる（spotify の searchSpotify と同型。UI は
// appleConfigured() で事前に出し分ける前提）。
async function searchApple(q) {
  const term = String(q || "").trim();
  if (!term) return { songs: [], albums: [], artists: [], playlists: [] };
  const music = await ensureMusicKit(false);
  const doSearch = async (m) => {
    const storefront = pickAppleStorefront(m.isAuthorized, m.storefrontId);
    const res = await m.api.music(`/v1/catalog/${storefront}/search`, {
      term,
      types: "songs,albums,artists,playlists",
      limit: 10,
    });
    return parseAppleSearchResults(res);
  };
  try {
    return await doSearch(music);
  } catch (e) {
    if (!isAppleAuthError(e)) throw e;
    // 開発者トークンが想定より早く切れていたら、再取得して1回だけ再試行
    tokenCache = null;
    const retryMusic = await ensureMusicKit(true);
    return doSearch(retryMusic);
  }
}

// ---------- 再生 ----------
let previewAudio = null;
let progressTimer = null;

function getPreviewAudio() {
  if (previewAudio) return previewAudio;
  previewAudio = new Audio();
  previewAudio.preload = "auto";
  function onPreviewPlay() {
    if (!amState.active || !amState.preview) return;
    amState.playing = true;
    setPlayIcon(true);
    syncMediaSessionState();
  }
  previewAudio.addEventListener("play", onPreviewPlay);
  function onPreviewPause() {
    if (!amState.active || !amState.preview) return;
    amState.playing = false;
    setPlayIcon(false);
    syncMediaSessionState();
  }
  previewAudio.addEventListener("pause", onPreviewPause);
  function onPreviewEnded() {
    if (!amState.active || !amState.preview) return;
    amState.playing = false;
    amState.positionMs = amState.durationMs;
    syncAppleProgress();
    setPlayIcon(false);
    syncMediaSessionState();
  }
  previewAudio.addEventListener("ended", onPreviewEnded);
  function onPreviewTimeUpdate() {
    if (!amState.active || !amState.preview) return;
    amState.positionMs = Math.round((previewAudio.currentTime || 0) * 1000);
    if (previewAudio.duration && isFinite(previewAudio.duration)) {
      amState.durationMs = Math.round(previewAudio.duration * 1000);
    }
    syncAppleProgress();
  }
  previewAudio.addEventListener("timeupdate", onPreviewTimeUpdate);
  function onPreviewError() {
    if (!amState.active || !amState.preview) return;
    logError(t("apple.previewPlaybackFailed"), new Error("audio error"));
    toast(t("apple.previewPlayFailedToast"), 4800);
    amState.playing = false;
    setPlayIcon(false);
  }
  previewAudio.addEventListener("error", onPreviewError);
  return previewAudio;
}

function syncAppleUi() {
  const t = amState.track;
  if (t) {
    $("#nowTitle").textContent = t.title || "Apple Music";
    $("#nowArtist").textContent = (t.artist || "") + (t.album ? " — " + t.album : "");
    $("#albumName").textContent = (t.artist ? t.artist + " — " : "") + (t.album || t.title || "Apple Music");
    if (t.artUrl) {
      const art = $("#art");
      if (art.src !== t.artUrl) art.src = t.artUrl;
      art.style.display = "block";
      $("#noart").style.display = "none";
    } else {
      // ジャケ無し候補で前のジャケが残らないようにする
      // （#noart はフォルダ選択の空状態なので Apple 表示中は出さない）
      $("#art").style.display = "none";
      $("#noart").style.display = "none";
    }
    // サイドパネル文脈（S.bcNow と同型。現行 sidepanel.js は
    // #nowTitle 経由でも拾うが、明示文脈として保持しておく）
    S.amNow = {
      kind: t.kind || "song",
      id: t.id || "",
      artist: t.artist || "",
      album: t.album || "",
      track: t.kind === "song" || !t.kind ? (t.title || "") : "",
      artworkUrl: t.artUrl || "",
      pageUrl: t.url || "",
      appleArtistId: t.kind === "artist" ? (t.id || "") : "",
    };
    fetchAppleArtistId(t);
    syncMediaSessionMetadata(t);
  }
  setPlayIcon(amState.playing);
  syncAppleProgress();
}

function syncAppleProgress() {
  const dur = amState.durationMs || 0;
  const pos = Math.min(amState.positionMs || 0, dur || Infinity);
  const cur = $("#curTime");
  const durEl = $("#durTime");
  if (cur) cur.textContent = fmt(pos / 1000);
  if (durEl) durEl.textContent = fmt(dur / 1000);
  const p = dur ? (pos / dur) * 100 : 0;
  const fill = $("#edgeFill");
  if (fill) fill.style.width = p + "%";
  const seek = $("#seek");
  if (seek && !S.seekScrubbing) seek.value = Math.round(p * 10);
}

function startProgressTimer() {
  stopProgressTimer();
  progressTimer = setInterval(() => {
    if (!amState.active || amState.preview || !amState.playing) return;
    const music = musicInstance;
    if (music && typeof music.currentPlaybackTime === "number") {
      amState.positionMs = Math.round(music.currentPlaybackTime * 1000);
      if (typeof music.currentPlaybackDuration === "number" && music.currentPlaybackDuration > 0) {
        amState.durationMs = Math.round(music.currentPlaybackDuration * 1000);
      }
    } else {
      amState.positionMs += 500;
    }
    // 終了イベントが来ない環境向けの保険（曲末到達で予約する）
    if (amState.durationMs > 0 && amState.positionMs >= amState.durationMs - 300
        && !appleUserPaused && amState.track) {
      scheduleAppleAutoAdvance(amState.track.id, "progress-end");
    }
    syncAppleProgress();
  }, 500);
}
function stopProgressTimer() {
  if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
}

// Media Session: メタデータと再生状態、play/pause/seekto を持つ。
// nexttrack / previoustrack は control.js が一元登録しているため、
// ここでは上書きしない（control.js 側で amState.active の分岐を足す）。
function syncMediaSessionMetadata(track) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title || "Apple Music",
      artist: track.artist || "",
      album: track.album || "",
      artwork: track.artUrl ? [{ src: track.artUrl, sizes: "1200x1200", type: "image/jpeg" }] : [],
    });
    function onMediaSessionPlay() { if (amState.active && !amState.playing) appleTogglePlay(); }
    navigator.mediaSession.setActionHandler("play", onMediaSessionPlay);
    function onMediaSessionPause() { if (amState.active && amState.playing) appleTogglePlay(); }
    navigator.mediaSession.setActionHandler("pause", onMediaSessionPause);
    function onMediaSessionSeekTo(details) {
      if (!amState.active || !details || typeof details.seekTime !== "number") return;
      appleSeekToSeconds(details.seekTime);
    }
    navigator.mediaSession.setActionHandler("seekto", onMediaSessionSeekTo);
  } catch (e) {
    logError(t("apple.mediaSessionFailed"), e);
  }
}
function syncMediaSessionState() {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = amState.active
      ? (amState.playing ? "playing" : "paused")
      : "none";
  } catch (e) { /* 対応していない環境では無視 */ }
}

function beginApplePlayback(candidate, isPreview) {
  if (beforePlayHook) {
    try { beforePlayHook(); } catch (e) { logError(t("apple.beforePlayCleanupFailed"), e); }
  }
  if (S.audio) S.audio.pause();
  amState.active = true;
  appleUserPaused = false;
  amState.preview = !!isPreview;
  amState.track = Object.assign({}, candidate);
  amState.positionMs = 0;
  amState.durationMs = isPreview ? 30000 : (candidate.durationMs || 0);
  document.body.classList.add("apple-controls-hidden"); // ローカル専用コントロールだけ消す
  document.body.classList.toggle("apple-preview", !!isPreview);
  syncAppleTransportButtons();
  syncAppleUi();
  startProgressTimer();
  notifyAppleActive(); // eject ボタン表示（3ソース共通）を同期する
}

async function playPreview(candidate, message) {
  const audio = getPreviewAudio();
  if (musicInstance && musicInstance.isPlaying) {
    try { await musicInstance.pause(); } catch (e) { /* 止められなくても続行 */ }
  }
  beginApplePlayback(candidate, true);
  audio.src = candidate.previewUrl;
  try {
    await audio.play();
    amState.playing = true;
    if (message) toast(message, 4800);
  } catch (e) {
    logError(t("apple.previewStartFailed"), e);
    amState.playing = false;
    toast(t("apple.previewPlayFailedToast"), 4800);
  }
  syncAppleUi();
  syncMediaSessionState();
}

// authorize 待ちの間に他ソースへ移ったら、遅れて決着した Apple 側で
// 上書きしないための世代番号（pauseApple / 次の候補クリックで進む）
let playGeneration = 0;
// 自前自動送り用のアルバム一覧と状態（v103）
let appleOwnTracks = [];
let appleUserPaused = false;
let appleAdvanceTimer = null;
let appleAdvanceForId = "";
// 未ログイン時の authorize 試行。authorize 不可（キャンセル・未購読など）
// ならプレビューへ落とす。再生経路が確定したら true（呼び出し側は終わる）
async function authorizeOrPreview(candidate, music, generation) {
  let authorizeFailed = false;
  if (!music.isAuthorized) {
    try {
      await authorizeMusic(music);
    } catch (e) {
      authorizeFailed = true;
      logError(t("apple.authorizeFailed"), e);
    }
    syncAuthState();
  }
  if (generation != null && generation !== playGeneration) return true;
  if (music.isAuthorized) return false;
  amState.needsLogin = true;
  if (shouldUseApplePreview({
    authorized: false, authorizeFailed, previewUrl: candidate.previewUrl,
  })) {
    appleLog("authorize unavailable -> preview fallback");
    await playPreview(candidate, t("apple.previewLoginFull"));
  } else {
    // 仮表示（ジャケ）のままコントロール無しで固まらないよう戻す
    deactivateApple();
    toast(t("apple.loginToPlay"), 4800);
  }
  return true;
}

// アルバム楽曲一覧（2026-12-15 お兄ちゃん指示: こちらのUIで触るなら
// ローカルと同じく一覧＋シャッフル＋ループ）。曲→アルバム→収録曲を
// API で引き、#tracklist にローカルと同じ行で描く。
// 曲/アルバム → アーティストID（us英語名で同定するため文脈に載せる）
async function fetchAppleArtistId(candidate) {
  try {
    if (!candidate || !candidate.id || candidate.kind === "artist" || !musicInstance) return;
    const kind = candidate.kind === "album" ? "albums" : "songs";
    const res = await musicInstance.api.music(`/v1/catalog/jp/${kind}/${candidate.id}`, { include: "artists" });
    const rel = res && res.data && res.data.data && res.data.data[0]
      && res.data.data[0].relationships && res.data.data[0].relationships.artists;
    const id = rel && rel.data && rel.data[0] && rel.data[0].id;
    if (id && S.amNow && S.amNow.id === candidate.id) S.amNow.appleArtistId = String(id);
  } catch (e) { /* 取れなければ Wikidata フォールバック */ }
}
const appleAlbumTracksCache = new Map(); // albumId -> tracks
async function fetchAppleAlbumTracks(candidate, music) {
  try {
    let albumId = candidate.kind === "album" ? candidate.id : null;
    if (!albumId && candidate.kind === "song") {
      const res = await music.api.music(`/v1/catalog/jp/songs/${candidate.id}`, { include: "albums" });
      const rel = res && res.data && res.data.data && res.data.data[0]
        && res.data.data[0].relationships && res.data.data[0].relationships.albums;
      albumId = rel && rel.data && rel.data[0] && rel.data[0].id;
    }
    if (!albumId) return null;
    if (appleAlbumTracksCache.has(albumId)) return appleAlbumTracksCache.get(albumId);
    const res = await music.api.music(`/v1/catalog/jp/albums/${albumId}/tracks`, { limit: 100 });
    const items = (res && res.data && res.data.data) || [];
    const tracks = items.map((it) => normalizeAppleCandidate(it, "song")).filter(Boolean);
    if (!tracks.length) return null;
    appleAlbumTracksCache.set(albumId, tracks);
    return tracks;
  } catch (e) { return null; }
}
function renderAppleAlbumTracks(tracks, currentId) {
  if (!tracks || !tracks.length || !amState.active) return;
  const el = $("#tracklist");
  if (!el) return;
  el.innerHTML = "";
  tracks.forEach((tr, i) => {
    const row = document.createElement("div");
    row.className = "Control__tracklist__row" + (tr.id === currentId ? " playing" : "");
    row.dataset.appleTrackId = tr.id;
    row.innerHTML = `<span class="Control__tracklist__no">${i + 1}</span>
      <span class="Control__tracklist__info"><span class="Control__tracklist__title"></span><span class="Control__tracklist__artist"></span></span>
      <span class="Control__tracklist__duration">${tr.durationMs ? fmt(tr.durationMs / 1000) : ""}</span>`;
    row.querySelector(".Control__tracklist__title").textContent = tr.title;
    row.querySelector(".Control__tracklist__artist").textContent = tr.artist;
    row.addEventListener("click", () => playAppleItem(tr));
    el.appendChild(row);
  });
}
async function loadAppleAlbumTracks(candidate, music) {
  const tracks = await fetchAppleAlbumTracks(candidate, music);
  if (tracks) { appleOwnTracks = tracks; renderAppleAlbumTracks(tracks, candidate.id); }
}
// 自動送りで曲が変わったら一覧の再生中行も追随させる
function syncAppleTracklistPlaying(currentId) {
  const el = $("#tracklist");
  if (!el || !currentId) return;
  for (const row of el.querySelectorAll("[data-apple-track-id]")) {
    row.classList.toggle("playing", row.dataset.appleTrackId === String(currentId));
  }
}
function syncAppleShuffleRepeat(forceShuffleOff) {
  if (!musicInstance) return;
  try {
    // キュー投入前にシャッフルが効いていると開始曲が選択曲にならない
    // ため、投入時は切っておき、再生開始後に設定へ戻す。
    // 数値の意味を推測しない: MusicKit の列挙があればそれを使う
    // （repeatMode=2 が「全曲」か「1曲」かで自動送りが壊れるため v103）。
    const SM = window.MusicKit && window.MusicKit.PlayerShuffleMode;
    const RM = window.MusicKit && window.MusicKit.PlayerRepeatMode;
    musicInstance.shuffleMode = !forceShuffleOff && $("#shuffleTgl") && $("#shuffleTgl").checked
      ? ((SM && SM.songs) ?? 1) : ((SM && SM.off) ?? 0);
    musicInstance.repeatMode = $("#loopTgl") && $("#loopTgl").checked
      ? ((RM && RM.all) ?? 2) : ((RM && RM.none) ?? 0);
    appleLog(`shuffleMode=${musicInstance.shuffleMode} repeatMode=${musicInstance.repeatMode} enumRepeat=${RM ? JSON.stringify(RM) : "none"} enumShuffle=${SM ? JSON.stringify(SM) : "none"}`);
  } catch (e) { /* 対応していない環境では無視 */ }
}
// 曲終了の保険（v103）: MusicKit が自分で次曲へ進んだら何もしない。
// 進んでいなければ（停止したまま／同じ曲が頭から繰り返されている）
// 自前のアルバム一覧から次曲を明示的に再生する。
function scheduleAppleAutoAdvance(endedId, reason) {
  if (!endedId || appleAdvanceTimer) return;
  appleAdvanceForId = String(endedId);
  appleLog(`autoAdvance scheduled reason=${reason} endedId=${endedId}`);
  appleAdvanceTimer = setTimeout(() => {
    appleAdvanceTimer = null;
    const music = musicInstance;
    if (!amState.active || amState.preview || appleUserPaused || !music) return;
    const nowId = music.nowPlayingItem && String(music.nowPlayingItem.id || "");
    if (music.isPlaying && nowId && nowId !== appleAdvanceForId) {
      appleLog(`autoAdvance cancelled: MusicKit advanced to ${nowId}`);
      return;
    }
    if (music.isPlaying && nowId === appleAdvanceForId
        && music.currentPlaybackDuration > 0
        && music.currentPlaybackTime < music.currentPlaybackDuration - 3
        && reason !== "state-ended") {
      // 進捗タイマー由来の早すぎる予約で、まだ曲末でない場合は待つ
      scheduleAppleAutoAdvance(appleAdvanceForId, "timer-retry");
      return;
    }
    const next = appleNextTrack(appleOwnTracks, appleAdvanceForId, {
      shuffle: !!($("#shuffleTgl") && $("#shuffleTgl").checked),
      loop: !!($("#loopTgl") && $("#loopTgl").checked),
    });
    if (!next) {
      appleLog("autoAdvance: no next track (loop off, album end)");
      amState.playing = false;
      setPlayIcon(false);
      return;
    }
    appleLog(`autoAdvance -> id=${next.id} title=${next.title || ""}`);
    playAppleItem(next);
  }, 900);
}
// フル再生（購読者）。仮表示（クリックした候補のジャケ・曲名）を先に出す。
// 開始に失敗してプレビューへ落とした／案内を出したら true
async function playAppleFull(candidate, music, descriptor) {
  const audio = getPreviewAudio();
  audio.pause();
  beginApplePlayback(candidate, false);
  amState.playing = true;
  syncAppleUi();
  // 単曲再生（検索・アルバム一覧クリック）はアルバム全曲をキューに
  // 入れて開始位置を指定し、曲終わりに続きへ自動で進むようにする。
  // アルバム一覧が引けない／対象曲が無い場合は単曲キューに落とす。
  let queueDescriptor = descriptor;
  let albumTracks = null;
  if (candidate.kind === "song") {
    albumTracks = await Promise.race([
      fetchAppleAlbumTracks(candidate, music),
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    const albumQueue = appleAlbumQueueDescriptor(albumTracks, candidate.id);
    if (albumQueue) queueDescriptor = albumQueue;
  }
  syncAppleShuffleRepeat(true); // ループは投入前に反映、シャッフルは開始曲を守るため投入後に戻す
  try {
    await withAppleTimeout((async () => {
      await music.setQueue(queueDescriptor);
      appleLog(`setQueue done queueLen=${music.queue && music.queue.length} queuePos=${music.queue && music.queue.position} nowId=${music.nowPlayingItem && music.nowPlayingItem.id} repeat=${music.repeatMode} shuffle=${music.shuffleMode}`);
      if (!music.isPlaying) await music.play();
    })(), SET_QUEUE_TIMEOUT_MS, "setQueue");
  } catch (e) {
    logError(t("apple.fullPlaybackStartFailed"), e);
    if (shouldUseApplePreview({
      authorized: true, playbackFailed: true, previewUrl: candidate.previewUrl,
    })) {
      await playPreview(candidate, t("apple.previewFallbackFullFailed"));
      return true;
    }
    amState.playing = false;
    toast(t("apple.playbackStartFailedSubscription"), 5600);
    syncAppleUi();
    return true;
  }
  syncAppleShuffleRepeat();
  if (albumTracks) { appleOwnTracks = albumTracks; renderAppleAlbumTracks(albumTracks, candidate.id); }
  else loadAppleAlbumTracks(candidate, music);
  return false;
}
async function playAppleItem(candidate) {
  if (!candidate) return;
  const generation = ++playGeneration;
  appleLog(`playAppleItem: kind=${candidate.kind || ""} id=${candidate.id || ""} title=${candidate.title || ""}`);
  const descriptor = appleQueueDescriptor(candidate);
  try {
    if (!(await appleConfigured())) {
      if (shouldUseApplePreview({ configured: false, previewUrl: candidate.previewUrl })) {
        await playPreview(candidate, t("apple.previewNotConfigured"));
      } else {
        toast(t("apple.notConfiguredToast"), 5600);
      }
      return;
    }
    const music = await ensureMusicKit(false);
    if (!descriptor) {
      toast(candidate.kind === "artist"
        ? t("apple.artistSearchHint")
        : t("apple.itemNotPlayable"), 4800);
      return;
    }
    if (!music.isAuthorized) {
      // サインイン窓の裏で真っ黒にならないよう、候補のジャケ・曲名を
      // 先に仮表示する（検索ペインはクリック直後に閉じるため）
      beginApplePlayback(candidate, false);
      amState.playing = false;
      syncAppleUi();
    }
    if (await authorizeOrPreview(candidate, music, generation)) return;
    if (generation !== playGeneration) {
      appleLog("authorize settled after source switch -> skip full playback");
      return;
    }
    if (await playAppleFull(candidate, music, descriptor)) return;
    syncMediaSessionState();
  } catch (e) {
    logError(t("apple.playbackStartFailedLog"), e);
    amState.lastError = (e && e.message) || String(e);
    if (shouldUseApplePreview({ playbackFailed: true, previewUrl: candidate.previewUrl })) {
      await playPreview(candidate, t("apple.previewPlaying"));
      return;
    }
    toast(t("apple.playbackStartFailedToast"), 4800);
  }
}

// ---------- コントロール統合（control.js が amState.active で分岐する） ----------
function appleTogglePlay() {
  if (!amState.active) return;
  if (amState.preview) {
    const audio = getPreviewAudio();
    if (audio.paused) {
      if (audio.ended) audio.currentTime = 0;
      audio.play().catch((e) => logError(t("apple.previewResumeFailed"), e));
    } else {
      audio.pause();
    }
    return;
  }
  const music = musicInstance;
  if (!music) return;
  const playing = typeof music.isPlaying === "boolean" ? music.isPlaying : amState.playing;
  appleUserPaused = playing; // ユーザー一時停止では自動送りしない
  const action = playing ? music.pause() : music.play();
  Promise.resolve(action)
    .catch((e) => logError(t("apple.playPauseFailed"), e));
}
function appleNext() {
  if (!amState.active || amState.preview || !musicInstance) return;
  const next = appleNextTrack(appleOwnTracks, amState.track && amState.track.id, {
    shuffle: !!($("#shuffleTgl") && $("#shuffleTgl").checked),
    loop: !!($("#loopTgl") && $("#loopTgl").checked),
  });
  if (next) { playAppleItem(next); return; }
  if (appleOwnTracks.length) return; // 最終曲・ループOFF
  Promise.resolve(musicInstance.skipToNextItem())
    .catch((e) => logError(t("apple.nextFailed"), e));
}
function applePrev() {
  if (!amState.active || amState.preview || !musicInstance) return;
  const idx = appleOwnTracks.findIndex((tr) => String(tr.id) === String((amState.track && amState.track.id) || ""));
  if (idx > 0) { playAppleItem(appleOwnTracks[idx - 1]); return; }
  if (appleOwnTracks.length) return;
  Promise.resolve(musicInstance.skipToPreviousItem())
    .catch((e) => logError(t("apple.prevFailed"), e));
}
function appleSeekToSeconds(sec) {
  if (!amState.active) return;
  const clamped = Math.max(0, sec || 0);
  amState.positionMs = Math.round(clamped * 1000);
  syncAppleProgress();
  if (amState.preview) {
    getPreviewAudio().currentTime = clamped;
  } else if (musicInstance) {
    Promise.resolve(musicInstance.seekToTime(clamped))
      .catch((e) => logError(t("apple.seekFailed"), e));
  }
}
function appleSeekFraction(frac) {
  if (!amState.active || !amState.durationMs) return;
  appleSeekToSeconds(Math.max(0, Math.min(1, frac)) * amState.durationMs / 1000);
}

// 再生だけ止める（active のまま。ログアウト前の後始末など）
function pauseApplePlayback() {
  appleUserPaused = true;
  if (previewAudio && !previewAudio.paused) previewAudio.pause();
  if (musicInstance && musicInstance.isPlaying) {
    Promise.resolve(musicInstance.pause())
      .catch((e) => logError(t("apple.pauseFailed"), e));
  }
  amState.playing = false;
}
// プレビュー中は前後曲が無いので ⏮⏭ を無効化する（フル再生・非Appleでは有効）
function syncAppleTransportButtons() {
  const disabled = !!(amState.active && amState.preview);
  for (const id of ["#prevBtn", "#nextBtn"]) {
    const el = $(id);
    if (el) el.disabled = disabled;
  }
}
function deactivateApple() {
  if (appleAdvanceTimer) { clearTimeout(appleAdvanceTimer); appleAdvanceTimer = null; }
  appleOwnTracks = [];
  amState.active = false;
  S.amNow = null;
  amState.preview = false;
  amState.playing = false;
  amState.track = null;
  amState.positionMs = 0;
  amState.durationMs = 0;
  document.body.classList.remove("apple-controls-hidden");
  document.body.classList.remove("apple-preview");
  syncAppleTransportButtons();
  stopProgressTimer();
  syncMediaSessionState();
  notifyAppleActive(); // eject ボタン表示（3ソース共通）を同期する
}
// 他ソース（ローカル等）が再生を始めたら Apple 側を止める（pauseSpotify と同型）
function pauseApple() {
  playGeneration++;
  if (amState.active) pauseApplePlayback();
  if (amState.active) {
    deactivateApple();
  }
}

for (const id of ["#shuffleTgl", "#loopTgl"]) {
  const el = $(id);
  if (el && el.addEventListener) el.addEventListener("change", () => { if (amState.active) syncAppleShuffleRepeat(); });
}
export {
  amState, setAppleBeforePlayHook, setAppleActiveHook,
  appleConfigured, appleLoggedIn, appleLogin, appleLogout, refreshAppleStatus, appleMusicKitReady,
  searchApple, playAppleItem,
  appleTogglePlay, appleNext, applePrev, appleSeekFraction, pauseApple,
  appleArtUrl, parseAppleSearchResults, authorizeMusic,
};
