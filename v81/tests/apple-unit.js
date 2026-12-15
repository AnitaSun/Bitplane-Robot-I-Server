// Bitplane Robot I — Apple Music 本接続の単体テスト（Node）
// 実行: node tests/apple-unit.js（v50 フォルダ内から）
// pages/playback/apple/apple.js の純粋関数ブロックを切り出して検証するのに加え、
// import をスタブに差し替えてモジュール全体を読み込み、relay の
// トークン取得（未設定時の静かな無効化・キャッシュ）と MusicKit の
// モックで検索・再生・プレビュー フォールバックを検証する。
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'pages/playback/apple/apple.js'), 'utf8');
// i18n の t() スタブ: ja リソースをそのまま引く（文言は現行どおり）
const localeSrc = fs.readFileSync(path.join(__dirname, '..', 'common/locales/models.js'), 'utf8')
  .replace(/export const \w+ =/, 'module.exports =');
const localeMod = { exports: {} };
new Function('module', 'exports', localeSrc)(localeMod, localeMod.exports);
const jaMessages = localeMod.exports.ja;
const tStub = (key, params) => {
  let s = jaMessages[key] || jaMessages[key + '_other'] || key;
  if (params) s = s.replace(/\{(\w+)\}/g, (m, n) => params[n] === undefined ? m : String(params[n]));
  return s;
};

let pass = 0, fail = 0;
function ok(cond, id, label, extra) {
  if (cond) { pass++; console.log(`PASS | ${id} | ${label}`); }
  else { fail++; console.log(`FAIL | ${id} | ${label}` + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
function eq(got, want, id, label) { ok(JSON.stringify(got) === JSON.stringify(want), id, label, { got, want }); }

// ---------- 純粋関数 ----------
const a = src.indexOf('// __APPLE_PARSE_BEGIN__');
const b = src.indexOf('// __APPLE_PARSE_END__');
if (a < 0 || b < 0) throw new Error('pure block markers not found');
const pureMod = { exports: {} };
new Function('module', 'exports', src.slice(a, b) +
  '\nmodule.exports = { appleArtUrl, normalizeAppleCandidate, parseAppleSearchResults, appleQueueDescriptor, appleRelayEndpoint, parseAppleTokenResponse, appleTokenNeedsRefresh, shouldUseApplePreview, pickAppleStorefront, parseAppleNowPlayingItem, appleIsPlayingState, isAppleAuthError, describeMusicUserToken };\n')(pureMod, pureMod.exports);
const T = pureMod.exports;

// artUrl 置換
eq(T.appleArtUrl({ url: 'https://is1-ssl.mzstatic.com/image/thumb/x/{w}x{h}bb.jpg', width: 1400, height: 1400 }),
   'https://is1-ssl.mzstatic.com/image/thumb/x/1200x1200bb.jpg', 'AM01', 'artUrl: {w}x{h} を 1200 に置換');
eq(T.appleArtUrl('https://example.com/{w}x{h}{c}.{f}'),
   'https://example.com/1200x1200bb.jpg', 'AM02', 'artUrl: 文字列・{c}/{f} 残りにも対応');
eq(T.appleArtUrl(null), '', 'AM03', 'artUrl: なしは空');
eq(T.appleArtUrl({ url: 'https://example.com/fixed.jpg' }),
   'https://example.com/fixed.jpg', 'AM04', 'artUrl: テンプレート無しはそのまま');

// 検索結果の正規化
const searchJson = {
  data: { results: {
    songs: { data: [{
      id: '1440857781', type: 'songs',
      attributes: {
        name: 'Song', artistName: 'Artist', albumName: 'Album',
        durationInMillis: 213000,
        artwork: { url: 'https://img/{w}x{h}bb.jpg', width: 1400, height: 1400 },
        previews: [{ url: 'https://audio-ssl.itunes.apple.com/preview.m4a' }],
        url: 'https://music.apple.com/jp/song/song/1440857781',
      },
    }, null, { type: 'songs', attributes: { name: 'No ID' } }] },
    albums: { data: [{
      id: '1440857780', type: 'albums',
      attributes: { name: 'Album', artistName: 'Artist', artwork: { url: 'https://img/{w}x{h}bb.jpg' },
                    url: 'https://music.apple.com/jp/album/album/1440857780' },
    }] },
    artists: { data: [{
      id: '123', type: 'artists',
      attributes: { name: 'Artist', genreNames: ['J-Pop'], url: 'https://music.apple.com/jp/artist/artist/123' },
    }] },
    playlists: { data: [{
      id: 'pl.abc', type: 'playlists',
      attributes: { name: 'Mix', curatorName: 'Apple Music', artwork: { url: 'https://img/{w}x{h}bb.jpg' },
                    url: 'https://music.apple.com/jp/playlist/mix/pl.abc' },
    }] },
  } },
};
{
  const r = T.parseAppleSearchResults(searchJson);
  eq(r.songs, [{
    kind: 'song', id: '1440857781', title: 'Song', artist: 'Artist', album: 'Album',
    artUrl: 'https://img/1200x1200bb.jpg', durationMs: 213000,
    previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
    url: 'https://music.apple.com/jp/song/song/1440857781',
  }], 'AM05', 'search parse: song（候補の形・プレビュー・最大ジャケ）');
  eq(r.albums[0], {
    kind: 'album', id: '1440857780', title: 'Album', artist: 'Artist', album: '',
    artUrl: 'https://img/1200x1200bb.jpg', durationMs: 0, previewUrl: '',
    url: 'https://music.apple.com/jp/album/album/1440857780',
  }, 'AM06', 'search parse: album');
  eq([r.artists[0].kind, r.artists[0].title, r.artists[0].artist, r.artists[0].artUrl],
     ['artist', 'Artist', '', ''], 'AM07', 'search parse: artist（ジャケなし）');
  eq([r.playlists[0].kind, r.playlists[0].artist], ['playlist', 'Apple Music'],
     'AM08', 'search parse: playlist の artist は curatorName');
  eq(T.parseAppleSearchResults(null), { songs: [], albums: [], artists: [], playlists: [] },
     'AM09', 'search parse: null 応答');
  eq(T.parseAppleSearchResults({ results: { songs: { data: searchJson.data.results.songs.data } } }).songs.length,
     1, 'AM10', 'search parse: results 直下の形も受ける');
}

// setQueue ディスクリプタ
eq(T.appleQueueDescriptor({ kind: 'song', id: '1' }), { song: '1', startPlaying: true }, 'AM11', 'queue: song');
eq(T.appleQueueDescriptor({ kind: 'album', id: '2' }), { album: '2', startPlaying: true }, 'AM12', 'queue: album');
eq(T.appleQueueDescriptor({ kind: 'playlist', id: 'pl.x' }), { playlist: 'pl.x', startPlaying: true }, 'AM13', 'queue: playlist');
eq(T.appleQueueDescriptor({ kind: 'url', url: 'https://music.apple.com/jp/song/x/1' }),
   { url: 'https://music.apple.com/jp/song/x/1', startPlaying: true }, 'AM14', 'queue: kind=url は {url}');
eq(T.appleQueueDescriptor({ kind: 'artist', id: '3', url: 'https://music.apple.com/jp/artist/x/3' }),
   { url: 'https://music.apple.com/jp/artist/x/3', startPlaying: true }, 'AM15', 'queue: artist は URL 経由');
eq(T.appleQueueDescriptor({ kind: 'artist', id: '3' }), null, 'AM16', 'queue: URL の無い artist は null');
eq(T.appleQueueDescriptor(null), null, 'AM17', 'queue: null');

// relay エンドポイント
eq(T.appleRelayEndpoint('https://bitplane.info/player/v50/index.html'),
   'https://bitplane.info/player/relay/apple.py?op=apple-token', 'AM18', 'relay endpoint: 版フォルダの1つ上');
eq(T.appleRelayEndpoint('https://bitplane.info/player/'),
   'https://bitplane.info/player/relay/apple.py?op=apple-token', 'AM98', 'relay endpoint: ルートページ（v60以降）からも /player/relay/');
eq(T.appleRelayEndpoint('https://bitplane.info/player/panel.html'),
   'https://bitplane.info/player/relay/apple.py?op=apple-token', 'AM99', 'relay endpoint: ルート panel.html からも /player/relay/');
// MusicUserToken 診断表示（全文は出さない）
eq(T.describeMusicUserToken(''), 'missing', 'AM100', 'token diag: 空は missing');
eq(T.describeMusicUserToken(undefined), 'missing', 'AM101', 'token diag: undefined は missing');
eq(T.describeMusicUserToken('MUT-0123456789abcdef'),
   'present len=20 head=MUT- tail=cdef', 'AM102', 'token diag: 長さ＋先頭4＋末尾4だけ');
eq(T.describeMusicUserToken('short'), 'present len=5 (masked)',
   'AM103', 'token diag: 短い文字列は全体が割れるため伏せる');
eq(T.appleRelayEndpoint('file:///home/user/player/v50/index.html'), '', 'AM19', 'relay endpoint: file:// は無効化');
eq(T.appleRelayEndpoint(''), '', 'AM20', 'relay endpoint: 空は無効化');

// トークン応答のパースと再取得判定
eq(T.parseAppleTokenResponse({ status: 'ok', token: 'JWT', expiresAt: 1797141433000 }, 0),
   { token: 'JWT', expiresAtMs: 1797141433000 }, 'AM21', 'token response: epoch ms');
eq(T.parseAppleTokenResponse({ status: 'ok', token: 'JWT', expiresAt: 1797141433 }, 0),
   { token: 'JWT', expiresAtMs: 1797141433000 }, 'AM22', 'token response: epoch 秒も読める');
eq(T.parseAppleTokenResponse({ status: 'error', reason: 'key-not-configured' }, 0), null,
   'AM23', 'token response: 未設定は null（静かな無効化の材料）');
eq(T.parseAppleTokenResponse(null, 0), null, 'AM24', 'token response: null');
ok(T.appleTokenNeedsRefresh(1000000, 1000000 - 4 * 60 * 1000), 'AM25', 'token refresh: 期限4分前は再取得');
ok(!T.appleTokenNeedsRefresh(1000000 + 3600000, 1000000), 'AM26', 'token refresh: 期限1時間先はキャッシュ有効');
ok(T.appleTokenNeedsRefresh(0, 1000000), 'AM27', 'token refresh: 期限なしは再取得');

// プレビュー フォールバック判定
eq(T.shouldUseApplePreview({ configured: true, authorized: true, previewUrl: 'p' }), false,
   'AM28', 'preview判定: フル再生できるなら落とさない');
eq(T.shouldUseApplePreview({ configured: true, authorized: false, authorizeFailed: true, previewUrl: 'p' }), true,
   'AM29', 'preview判定: authorize 不可なら落とす');
eq(T.shouldUseApplePreview({ configured: true, authorized: true, playbackFailed: true, previewUrl: 'p' }), true,
   'AM30', 'preview判定: フル再生失敗（未購読等）なら落とす');
eq(T.shouldUseApplePreview({ configured: false, previewUrl: 'p' }), true,
   'AM31', 'preview判定: 未設定でもプレビューは再生できる');
eq(T.shouldUseApplePreview({ configured: true, authorized: false, authorizeFailed: true, previewUrl: '' }), false,
   'AM32', 'preview判定: previewUrl が無ければ落とせない');

// ストアフロント判断
eq(T.pickAppleStorefront(true, 'us'), 'us', 'AM33', 'storefront: ログイン済みはユーザーのもの');
eq(T.pickAppleStorefront(false, 'us'), 'jp', 'AM34', 'storefront: 未ログインは jp');
eq(T.pickAppleStorefront(true, ''), 'jp', 'AM35', 'storefront: 取得できなければ jp');

// nowPlayingItem / 再生状態 / 認証エラー
eq(T.parseAppleNowPlayingItem({
     id: '9', title: 'Song', artistName: 'Artist', albumName: 'Album',
     artworkURL: 'https://img/{w}x{h}bb.jpg', playbackDuration: 213,
   }),
   { id: '9', title: 'Song', artist: 'Artist', album: 'Album',
     artUrl: 'https://img/1200x1200bb.jpg', durationMs: 213000, previewUrl: '', url: '' },
   'AM36', 'nowPlaying: MediaItem 直接フィールド');
eq(T.parseAppleNowPlayingItem(null), null, 'AM37', 'nowPlaying: null');
ok(T.appleIsPlayingState(2, null) && !T.appleIsPlayingState(3, null), 'AM38', 'playing state: 数値判定');
ok(T.appleIsPlayingState('playing', { playing: 'playing' }), 'AM39', 'playing state: PlaybackStates 判定');
ok(T.isAppleAuthError({ status: 401 }) && T.isAppleAuthError(new Error('Unauthorized'))
   && !T.isAppleAuthError(new Error('network down')), 'AM40', 'auth error 判定');

// ---------- モジュール全体（モック環境） ----------
function loadAppleModule(opts) {
  const o = opts || {};
  const records = { toasts: [], fetchUrls: [], bodyClasses: new Set(), hookCalls: 0, localPauses: 0 };
  const elements = new Map();
  const $ = (sel) => {
    if (!elements.has(sel)) {
      elements.set(sel, { textContent: '', style: {}, src: '', hidden: false, value: 0 });
    }
    return elements.get(sel);
  };
  const S = { audio: { pause: () => { records.localPauses++; } }, source: 'apple' };
  class FakeAudio {
    constructor() {
      this.src = ''; this.paused = true; this.ended = false;
      this.currentTime = 0; this.duration = 30; this.listeners = {};
      records.previewAudio = this;
    }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    async play() { this.paused = false; if (this.listeners.play) this.listeners.play(); }
    pause() { this.paused = true; if (this.listeners.pause) this.listeners.pause(); }
  }
  const fetchMock = async (url) => {
    records.fetchUrls.push(String(url));
    const json = typeof o.relayJson === 'function' ? o.relayJson() : o.relayJson;
    return { ok: true, json: async () => json };
  };
  const documentMock = {
    activeElement: null,
    body: { classList: {
      add: (c) => records.bodyClasses.add(c),
      remove: (c) => records.bodyClasses.delete(c),
      toggle: (c, force) => { if (force) records.bodyClasses.add(c); else records.bodyClasses.delete(c); },
    } },
    addEventListener: () => {},
    createElement: () => ({}),
    head: { appendChild: () => {} },
  };
  const windowMock = {};
  if (o.music) {
    windowMock.MusicKit = {
      configure: (cfg) => { records.configure = cfg; records.configureCalls = (records.configureCalls || 0) + 1; },
      getInstance: () => o.music,
      PlaybackStates: { playing: 2, paused: 3 },
    };
  }
  const body = src
    .replace(/^import .*$/gm, '')
    .replace(/export \{([\s\S]*?)\};?\s*$/, 'module.exports = {$1};');
  const mod = { exports: {} };
  new Function(
    'module', 'exports', 'S', '$', 'fmt', 'logError', 'toast', 'setPlayIcon',
    'APP_VERSION', 'window', 'document', 'location', 'fetch', 'navigator',
    'Audio', 'MediaMetadata', 't', 'sessionStorage', 'localStorage',
    body
  )(
    mod, mod.exports, S, $,
    (sec) => Math.floor(sec / 60) + ':' + String(Math.round(sec % 60)).padStart(2, '0'),
    () => {},
    (msg) => records.toasts.push(msg),
    () => {},
    'v50', windowMock, documentMock,
    { href: 'https://bitplane.info/player/v50/index.html' },
    fetchMock, {}, FakeAudio, class {}, tStub,
    { getItem: (k) => (k === 'robotI.appleFreshSession' ? 'v50' : null), setItem: () => {}, removeItem: () => {} },
    { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 }
  );
  return { api: mod.exports, records, elements, S };
}

function fakeMusic(overrides) {
  return Object.assign({
    isAuthorized: true,
    isPlaying: false,
    storefrontId: 'us',
    listeners: {},
    addEventListener(name, fn) { this.listeners[name] = fn; },
    async authorize() { this.isAuthorized = true; this.musicUserToken = 'MUT-0123456789abcdef'; },
    async unauthorize() { this.isAuthorized = false; },
    async setQueue(desc) { this.queue = desc; },
    async play() { this.isPlaying = true; },
    async pause() { this.isPlaying = false; },
    api: { music: async (path, params) => { fakeMusic.lastSearch = { path, params }; return searchJson; } },
  }, overrides || {});
}

const TOKEN_OK = () => ({ status: 'ok', token: 'JWT', expiresAt: Date.now() + 3600 * 1000 });
const SONG = {
  kind: 'song', id: '1440857781', title: 'Song', artist: 'Artist', album: 'Album',
  artUrl: 'https://img/1200x1200bb.jpg', durationMs: 213000,
  previewUrl: 'https://audio-ssl.itunes.apple.com/preview.m4a',
  url: 'https://music.apple.com/jp/song/song/1440857781',
};

(async () => {
  // 未設定: 静かに無効化（トーストなし・否定キャッシュ）
  {
    const { api, records } = loadAppleModule({
      relayJson: { status: 'error', reason: 'key-not-configured' },
    });
    eq(await api.appleConfigured(), false, 'AM41', '未設定: appleConfigured は false');
    eq(records.toasts, [], 'AM42', '未設定: トーストを出さない（静かな無効化）');
    eq(api.amState.configured, false, 'AM43', '未設定: amState.configured=false');
    await api.appleConfigured();
    eq(records.fetchUrls.length, 1, 'AM44', '未設定: 否定キャッシュで relay を連打しない');
    eq(records.fetchUrls[0], 'https://bitplane.info/player/relay/apple.py?op=apple-token',
       'AM45', '未設定: relay URL は op=apple-token');
    await api.appleLogin();
    ok(records.toasts.some((t) => t.includes('設定されていません')), 'AM46', '未設定: ログイン試行では案内トースト');
    let threw = false;
    try { await api.searchApple('Song'); } catch (e) { threw = true; }
    ok(threw, 'AM47', '未設定: searchApple は例外（UI は事前に出し分ける）');
    eq(await api.refreshAppleStatus(), { configured: false, loggedIn: false, ready: false },
       'AM48', '未設定: refreshAppleStatus');
  }

  // 設定済み: トークンキャッシュ・検索・状態
  {
    const music = fakeMusic();
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    eq(await api.appleConfigured(), true, 'AM49', '設定済み: appleConfigured は true');
    await api.appleConfigured();
    eq(records.fetchUrls.length, 1, 'AM50', '設定済み: トークンはキャッシュされ relay を再打しない');
    const r = await api.searchApple('Song');
    eq(r.songs[0].title, 'Song', 'AM51', '検索: 候補が正規化されて返る');
    eq(fakeMusic.lastSearch.path, '/v1/catalog/us/search', 'AM52', '検索: ログイン済みはユーザーのストアフロント');
    eq(fakeMusic.lastSearch.params,
       { term: 'Song', types: 'songs,albums,artists,playlists', limit: 10 },
       'AM53', '検索: types/limit');
    eq(records.configure.app, { name: 'Bitplane Robot I', build: '1.0' },
       'AM54', 'configure: app name/build');
    eq(api.appleLoggedIn(), true, 'AM55', 'appleLoggedIn: authorize 済み');
    eq(await api.refreshAppleStatus(), { configured: true, loggedIn: true, ready: true },
       'AM56', 'refreshAppleStatus: 設定済み＋ログイン中');
    eq(await api.searchApple('  '), { songs: [], albums: [], artists: [], playlists: [] },
       'AM57', '検索: 空クエリは API を叩かず空');
  }

  // フル再生: setQueue・ジャケ・文脈・body クラス・beforePlay フック
  {
    const music = fakeMusic();
    const { api, records, elements, S } = loadAppleModule({ relayJson: TOKEN_OK, music });
    api.setAppleBeforePlayHook(() => { records.hookCalls++; });
    await api.playAppleItem(SONG);
    eq(music.queue, { song: '1440857781', startPlaying: true }, 'AM58', 'フル再生: setQueue({song})');
    eq([api.amState.active, api.amState.preview, api.amState.playing], [true, false, true],
       'AM59', 'フル再生: amState');
    ok(records.bodyClasses.has('apple-controls-hidden'), 'AM60', 'フル再生: apple-controls-hidden');
    eq(elements.get('#nowTitle').textContent, 'Song', 'AM61', 'フル再生: #nowTitle（パネル文脈）');
    eq(elements.get('#art').src, SONG.artUrl, 'AM62', 'フル再生: ジャケ表示');
    eq(S.amNow && S.amNow.artist, 'Artist', 'AM63', 'フル再生: S.amNow 文脈');
    eq([records.hookCalls, records.localPauses], [1, 1], 'AM64', 'フル再生: beforePlay フック＋ローカル停止');
    api.pauseApple();
    eq([elements.get('#prevBtn').disabled, elements.get('#nextBtn').disabled,
        records.bodyClasses.has('apple-preview')], [false, false, false],
       'AM80', 'フル再生: ⏮⏭ は有効でプレビュー表示にならない');
    api.pauseApple();
    eq([api.amState.active, records.bodyClasses.has('apple-controls-hidden')], [false, false],
       'AM65', 'pauseApple: 他ソース開始時の後始末');
  }

  // URL 候補の直接再生
  {
    const music = fakeMusic();
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.playAppleItem({ kind: 'url', url: 'https://music.apple.com/jp/album/album/1440857780' });
    eq(music.queue, { url: 'https://music.apple.com/jp/album/album/1440857780', startPlaying: true },
       'AM66', 'URL候補: setQueue({url}) を試みる');
    api.pauseApple();
  }

  // authorize 不可 → 30秒プレビュー フォールバック
  {
    const music = fakeMusic({
      isAuthorized: false,
      async authorize() { throw new Error('user cancelled'); },
    });
    const { api, records, elements } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.playAppleItem(SONG);
    eq([api.amState.active, api.amState.preview, api.amState.playing], [true, true, true],
       'AM67', 'プレビュー: authorize 不可でフォールバック');
    eq(records.previewAudio.src, SONG.previewUrl, 'AM68', 'プレビュー: <audio> に previewUrl');
    eq(api.amState.needsLogin, true, 'AM69', 'プレビュー: needsLogin が立つ');
    ok(records.toasts.some((t) => t.includes('プレビュー')), 'AM70', 'プレビュー: その旨をトースト');
    api.appleTogglePlay();
    eq(api.amState.playing, false, 'AM71', 'プレビュー: トグルで停止');
    eq([records.bodyClasses.has('apple-preview'),
        elements.get('#prevBtn').disabled, elements.get('#nextBtn').disabled],
       [true, true, true],
       'AM81', 'プレビュー: apple-preview クラス＋⏮⏭ 無効化');
    api.pauseApple();
    eq(records.bodyClasses.has('apple-preview'), false,
       'AM82', 'プレビュー終了: apple-preview クラスが外れる');
  }

  // フル再生失敗（未購読等）→ プレビュー フォールバック
  {
    const music = fakeMusic({
      async setQueue() { throw new Error('subscription required'); },
    });
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.playAppleItem(SONG);
    eq([api.amState.preview, api.amState.playing], [true, true],
       'AM72', 'プレビュー: フル再生失敗でフォールバック');
    eq(records.previewAudio.src, SONG.previewUrl, 'AM73', 'プレビュー: 失敗時も previewUrl を再生');
    api.pauseApple();
  }

  // ログイン／ログアウト
  {
    const music = fakeMusic({ isAuthorized: false });
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.appleLogin();
    eq([api.appleLoggedIn(), api.amState.needsLogin], [true, false], 'AM74', 'ログイン: authorize 成功');
    ok(records.toasts.some((t) => t.includes('ログインしました')), 'AM75', 'ログイン: 完了トースト');
    await api.appleLogout();
    eq([api.appleLoggedIn(), api.amState.needsLogin], [false, true], 'AM76', 'ログアウト: unauthorize＋needsLogin');
  }

  // authorize の Promise が決着しなくても isAuthorized が立てば進む
  // （2026-12-13 実機: サインイン窓の後に無言で固まった対策）
  {
    const music = fakeMusic({
      isAuthorized: false,
      authorize() { return new Promise(() => {}); }, // 永遠に返らない
    });
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    setTimeout(() => { music.isAuthorized = true; music.musicUserToken = 'MUT-0123456789abcdef'; }, 20);
    eq(await api.authorizeMusic(music, 5000), 'poll',
       'AM77', 'authorize: Promise 不決着でも isAuthorized ポーリングで決着');
  }
  {
    const music = fakeMusic({
      isAuthorized: false,
      authorize() { return new Promise(() => {}); },
    });
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    let threw = false;
    try { await api.authorizeMusic(music, 50); } catch (e) { threw = /timeout/.test(e.message); }
    ok(threw, 'AM78', 'authorize: どちらも来なければタイムアウトで失敗');
  }

  // authorize 不可＋プレビュー無し: 仮表示を畳んで通常画面へ戻す
  {
    const music = fakeMusic({
      isAuthorized: false,
      async authorize() { throw new Error('user cancelled'); },
    });
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.playAppleItem(Object.assign({}, SONG, { previewUrl: '' }));
    eq([api.amState.active, records.bodyClasses.has('apple-controls-hidden')], [false, false],
       'AM79', 'authorize不可・プレビュー無し: 仮表示を畳む');
  }


  // 設定ログインボタン無反応対策（2026-12-13 実機）:
  // ready 返却・authorize 多重実行拒否・stuck 後の再 configure・処理中案内
  {
    const music = fakeMusic({ isAuthorized: false });
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    eq(api.appleMusicKitReady(), false, 'AM83', 'ready: MusicKit 未読み込みでは false');
    eq(await api.refreshAppleStatus(), { configured: true, loggedIn: false, ready: true },
       'AM84', 'ready: 状態確認で MusicKit 読み込み＋configure まで済む');
    eq(api.appleMusicKitReady(), true, 'AM85', 'ready: 確認後は true（ボタン有効化の条件）');
  }
  {
    const music = fakeMusic({
      isAuthorized: false,
      authorize() { return new Promise(() => {}); }, // 決着しない
    });
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    await api.refreshAppleStatus();
    const first = api.authorizeMusic(music, 60).catch((e) => e);
    let secondErr = null;
    try { await api.authorizeMusic(music, 60); } catch (e) { secondErr = e; }
    ok(secondErr && secondErr.code === 'authorize-in-flight',
       'AM86', 'authorize: 実行中の二重呼び出しは拒否する（窓を二重に開かない）');
    await api.appleLogin();
    ok(records.toasts.some((t) => t.includes('処理中')),
       'AM87', 'ログイン: authorize 実行中は無言にせず処理中を案内する');
    const firstErr = await first;
    ok(firstErr && /timeout/.test(firstErr.message),
       'AM88', 'authorize: 不決着はタイムアウトで失敗（stuck 記録）');
    // stuck 後は再 configure してから authorize し直す
    music.authorize = async function () { this.isAuthorized = true; this.musicUserToken = 'MUT-0123456789abcdef'; };
    const configureBefore = records.configureCalls || 0;
    await api.appleLogin();
    ok((records.configureCalls || 0) > configureBefore && api.appleLoggedIn(),
       'AM89', 'ログイン: stuck 後は MusicKit 再 configure してから authorize する');
  }

  // 埋め込み解除（eject）の3ソース共通化（2026-12-13 お兄ちゃん指示）:
  // Apple の active 変化がフックで overlay へ通知され、解除で文脈が畳まれる
  {
    const music = fakeMusic();
    const { api, S } = loadAppleModule({ relayJson: TOKEN_OK, music });
    const seen = [];
    api.setAppleActiveHook((active) => seen.push(active));
    await api.playAppleItem(SONG);
    eq(seen, [false, true], 'AM90', 'eject共通: フル再生開始で active=true を通知する');
    api.pauseApple();
    eq(seen, [false, true, false], 'AM91', 'eject共通: 解除（pauseApple）で active=false を通知する');
    eq([api.amState.active, api.amState.track, S.amNow, music.isPlaying],
       [false, null, null, false],
       'AM92', 'eject共通: 解除で再生停止＋文脈（track / S.amNow）を畳む');
  }
  {
    // プレビューでも同じ通知が出る（フル／プレビュー両方で eject を出すため）
    const music = fakeMusic({
      isAuthorized: false,
      async authorize() { throw new Error('user cancelled'); },
    });
    const { api, records } = loadAppleModule({ relayJson: TOKEN_OK, music });
    const seen = [];
    api.setAppleActiveHook((active) => seen.push(active));
    await api.playAppleItem(SONG);
    eq([api.amState.preview, seen], [true, [false, true]],
       'AM93', 'eject共通: プレビュー開始でも active=true を通知する');
    api.pauseApple();
    eq([seen, records.previewAudio.paused], [[false, true, false], true],
       'AM94', 'eject共通: プレビュー解除で <audio> が止まり active=false を通知する');
  }
  {
    // 表示条件と解除操作の一元管理は overlay.js（共有 tests は v63 作業中の
    // ため、ここで v63 の実ソースを直接確認する）
    const overlaySrc = fs.readFileSync(
      path.join(__dirname, '..', 'pages/overlay/overlay.js'), 'utf8');
    const youtubeSrc = fs.readFileSync(
      path.join(__dirname, '..', 'pages/playback/youtube/youtube.js'), 'utf8');
    ok(overlaySrc.includes('$("#embed").hidden && !ytState.active && !amState.active')
      && overlaySrc.includes('setAppleActiveHook(() => {'),
      'AM95', 'eject共通: 表示条件は Bandcamp / YouTube / Apple のどれかで出す');
    ok(/function onEmbedCloseClick\(\) \{[\s\S]*?closeEmbed\(\);[\s\S]*?stopYouTube\(\);[\s\S]*?pauseApple\(\);[\s\S]*?restoreLocalDisplay\(\);/.test(overlaySrc),
      'AM96', 'eject共通: 解除操作は3ソースを止めてローカル表示へ戻す');
    ok(youtubeSrc.includes('updateEmbedClose } from "../../overlay/overlay.js"')
      && !youtubeSrc.includes('function updateEmbedClose()')
      && youtubeSrc.includes('pauseApple();')
      && overlaySrc.includes('pauseApple(); // 再生源は1つに保つ'),
      'AM97', 'eject共通: YouTube / Bandcamp 開始時も Apple を止め、表示管理は overlay に一本化');
  }

  // isAuthorized だけ立って MusicUserToken が来ない場合は猶予後に進む
  // （2026-12-15 実機: missing MusicUserToken の切り分け）
  {
    const music = fakeMusic({
      isAuthorized: false,
      authorize() { return new Promise(() => {}); },
    });
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    setTimeout(() => { music.isAuthorized = true; }, 20); // トークンは来ない
    eq(await api.authorizeMusic(music, 5000, 100), 'poll-no-token',
       'AM104', 'authorize: isAuthorized のみ＋トークン無しは猶予後に poll-no-token で進む');
  }
  {
    // トークンが猶予内に遅れて届けば通常の poll 決着になる
    const music = fakeMusic({
      isAuthorized: false,
      authorize() { return new Promise(() => {}); },
    });
    const { api } = loadAppleModule({ relayJson: TOKEN_OK, music });
    setTimeout(() => { music.isAuthorized = true; }, 20);
    setTimeout(() => { music.musicUserToken = 'MUT-0123456789abcdef'; }, 120);
    eq(await api.authorizeMusic(music, 5000, 2000), 'poll',
       'AM105', 'authorize: トークンが遅れて届けば poll で決着する');
  }

  console.log(`\n${pass} PASS / ${fail} FAIL`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FAIL | テスト実行自体が例外', e);
  process.exit(1);
});
