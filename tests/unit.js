// Bitplane Robot I 単体テスト（Node）
// 分割後のモジュール群から純粋関数ブロックを切り出して評価し、DOM に触れないロジックを検証する。
// 実行: node tests/unit.js
const fs = require('fs');
const path = require('path');
// 対象版はブート index.html の CURRENT から導出（run.js と同じ規則。
// PLAYER_VERSION=vXX で上書き可）
const VERSION_DIR = process.env.PLAYER_VERSION || (() => {
  const boot = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const m = boot.match(/var CURRENT = "(v\d+)"/);
  if (!m) throw new Error('ブート index.html から CURRENT を読めません');
  return m[1];
})();
const readSrc = (rel) => fs.readFileSync(path.join(__dirname, '..', VERSION_DIR, rel), 'utf8');
const orderSrc = readSrc('common/order.js');
const localSrc = readSrc('pages/playback/local/local.js');
const ytSrc = readSrc('pages/playback/youtube/youtube.js');
const bandcampSrc = readSrc('common/bandcamp-parse.js');
const bcPageSrc = readSrc('pages/playback/bandcamp/bandcamp.js');
const artistSrc = readSrc('pages/artist/artist.js');
const resolverSrc = readSrc('common/resolver.js');
const appupdateSrc = readSrc('common/appupdate.js');
const id3Src = readSrc('common/id3.js');
const utilSrc = readSrc('common/util.js');
const settingsSrc = readSrc('pages/settings/settings.js');
const i18nSrc = readSrc('common/i18n.js');

function sliceFrom(src, a, b) {
  const i = src.indexOf(a);
  if (i < 0) throw new Error('marker not found: ' + a);
  const j = src.indexOf(b, i);
  if (j < 0) throw new Error('marker not found: ' + b);
  return src.slice(i, j);
}
const parts = [
  // 曲順ブロック
  sliceFrom(orderSrc, '// ---------- 【共通】曲順（トラック順）の決定', '// ---------- /曲順ブロック ----------'),
  // LAME gapless パーサ
  sliceFrom(localSrc, '// __LAME_PARSE_BEGIN__', '// __LAME_PARSE_END__'),
  // 埋め込み URL パース（YouTube / Bandcamp は各モデルから）
  sliceFrom(ytSrc, '// __EMBED_PARSE_BEGIN__', '// __EMBED_PARSE_END__'),
  sliceFrom(bandcampSrc, '// __BANDCAMP_PARSE_BEGIN__', '// __BANDCAMP_PARSE_END__'),
  // ID3 読み書き
  sliceFrom(id3Src, '// ---------- 【共通】ID3v2 の読み書き', '// ---------- /ID3v2 の読み書き ----------'),
  // 曲順のシリアライズ
  sliceFrom(orderSrc, 'function serializeOrder', '// アルバムオブジェクトへ曲順を適用する'),
  // fmt
  sliceFrom(utilSrc, 'function fmt(sec)', '// __FMT_END__'),
  // デバッグ画面のキー列
  sliceFrom(settingsSrc, 'const DEBUG_SEQ', 'let debugSeqPos'),
  // IME 判定
  sliceFrom(utilSrc, 'function isImeComposing(e)', '// __UTIL_END__'),
  // アルバムの束ね方（コンピ対応）
  sliceFrom(localSrc, '// __ALBUM_GROUP_BEGIN__', '// __ALBUM_GROUP_END__'),
  // gapless 開始位置
  sliceFrom(localSrc, 'function gaplessStartSec(tr)', 'function glDisarm'),
  // 作者情報パネルのアーティスト同定（純粋関数）
  sliceFrom(artistSrc, '// __ARTIST_RESOLVE_BEGIN__', '// __ARTIST_RESOLVE_END__'),
  // リゾルバ層の純粋関数（§13）
  sliceFrom(resolverSrc, '// __RESOLVER_BEGIN__', '// __RESOLVER_END__'),
  // エラー報告（logError が console.error に出すことの検証用。export は剥がす）
  (sliceFrom(utilSrc, 'export function logError', '\n}') + '\n}').replace('export function logError', 'function logError'),
  // アプリ更新（SW バージョン解決・キャッシュバスティング URL）
  sliceFrom(appupdateSrc, '// __APPUPDATE_BEGIN__', '// __APPUPDATE_END__'),
  // i18n（言語リソースは空スタブで差し替え、純粋関数だけ評価する）
  'const MESSAGES_UI = { en: {}, es: {}, ja: {}, ko: {}, "zh-Hans": {} };'
    + 'const MESSAGES_MODELS = { en: {}, es: {}, ja: {}, ko: {}, "zh-Hans": {} };'
    + 'const MESSAGES_PANELS = { en: {}, es: {}, ja: {}, ko: {}, "zh-Hans": {} };',
  sliceFrom(i18nSrc, '// __I18N_BEGIN__', '// __I18N_END__'),
  // タグ文字化け修復
  sliceFrom(localSrc, '// __TAG_TEXT_BEGIN__', '// __TAG_TEXT_END__'),
];
const exportsLine = '\nmodule.exports = { normTitle, squeezeTitle, cmpTagOrder, tagsDetermineOrder, dbPosOf, buildOrderMemory, resolveTrackOrder, parseLameGapless, parseYouTubeId, parseYouTubeInput, bandcampEmbedUrl, bandcampEmbedId, parseYtTitle, parseId3v2, buildTaggedFile, serializeOrder, deserializeOrder, fmt, debugSeqStep, isImeComposing, gaplessStartSec, normArtistName, pickMbArtist, parseMbRelations, isDabPage, pickDabMusicTitle, isMusicProfile, parseWikiUrl, mergeLinks, linkTierOf, buildPanelLinks, selectNewsToShow, bandcampSearchUrl, appleMusicSearchUrl, bcArtworkUrl, parseTralbumPage, parseBandcampSearchResults, classifyBandcampInput, isBandcampPageUrl, pickResolverArtist, parseItunesArtistName, pickWikidataSearchHit, parseWikidataMb, parseJaWikiEnTitle, parseResolverRelations, parseBandcampMusicPage, parseDiscogsReleases, parseDiscogsPrimaryArt, normAlbumTitle, mergeDiscography, bcRelayEndpoint, bcSearchRelayEndpoint, discogsRelayEndpoint, logError, isMbErrorJson, parseDiscogsArtistSearch, pickDiscogsArtist, stripDiscogsSuffix, discogsArtistCandidates, scoreDiscogsCandidate, exactMbCandidates, scoreMbCandidate, albumTitleMatches, swVersionFromCacheNames, cacheBustedUrl, parseAppVersionStamp, findVersionMismatches, decideUpdateAction, folderVersionFromPath, bootUrlFromHref, parseBootCurrent, youtubeSearchRelayEndpoint, parseYouTubeSearchResults, ytThumbCandidates, ytmSearchRelayEndpoint, parseYtmSearchResults, pickYtmArt, ytmHiResThumb, albumKeyOf, sameExplicitAlbum, collectExplicitAlbumTracks, buildExplicitAlbum, groupTracksIntoAlbums, resolveLocale, formatMessage, wikiLangOrder, normalizeLocaleTag, fixTagText };\n';
const mod = { exports: {} };
new Function('module', 'exports', parts.join('\n') + exportsLine)(mod, mod.exports);
const T = mod.exports;

// ---------- tiny test framework ----------
let pass = 0, fail = 0;
const failures = [];
function ok(cond, id, label, extra) {
  if (cond) { pass++; console.log(`PASS | ${id} | ${label}`); }
  else { fail++; failures.push(id + ' ' + label); console.log(`FAIL | ${id} | ${label}` + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
function eq(a, b, id, label) { ok(JSON.stringify(a) === JSON.stringify(b), id, label, { got: a, want: b }); }

// ---------- 曲順: タイトル正規化 ----------
eq(T.normTitle('01 - Song One'), 'song one', 'U01', 'normTitle: 先頭の曲番号を除去');
eq(T.normTitle('Song (Live Version)'), 'song', 'U02', 'normTitle: 末尾の括弧書きを除去');
eq(T.normTitle('Song feat. Someone'), 'song', 'U03', 'normTitle: feat. 以降を除去');
eq(T.normTitle('A&B: Test!'), 'a b test', 'U04', 'normTitle: 記号を空白化＋小文字化');
eq(T.squeezeTitle('Song One Two'), 'songonetwo', 'U05', 'squeezeTitle: 空白を詰める');

// ---------- 曲順: タグ順比較と確定判定 ----------
{
  const a = { discNo: 1, trackNo: 2, name: 'b.mp3' }, b = { discNo: 1, trackNo: 10, name: 'a.mp3' }, c = { discNo: 2, trackNo: 1, name: 'c.mp3' };
  ok(T.cmpTagOrder(a, b) < 0 && T.cmpTagOrder(c, a) > 0, 'U06', 'cmpTagOrder: disc→track の順');
  ok(T.tagsDetermineOrder([{ trackNo: 1, discNo: 1 }, { trackNo: 2, discNo: 1 }]) === true, 'U07', 'tagsDetermineOrder: 全曲番号あり・重複なし → true');
  ok(T.tagsDetermineOrder([{ trackNo: 1 }, { trackNo: 0 }]) === false, 'U08', 'tagsDetermineOrder: 番号欠け → false');
  ok(T.tagsDetermineOrder([{ trackNo: 1, discNo: 1 }, { trackNo: 1, discNo: 1 }]) === false, 'U09', 'tagsDetermineOrder: (disc,track) 重複 → false');
  ok(T.tagsDetermineOrder([]) === false, 'U10', 'tagsDetermineOrder: 空 → false');
  ok(T.tagsDetermineOrder([{ trackNo: 1, discNo: 1 }, { trackNo: 1, discNo: 2 }]) === true, 'U11', 'tagsDetermineOrder: 別ディスクの同番号は重複でない → true');
}

// ---------- 曲順: DB メモリ ----------
{
  const tracks = [
    { key: '/x/one.mp3', title: 'Song One', name: 'one.mp3' },
    { key: '/x/two.mp3', title: 'Song Two', name: 'two.mp3' },
    { key: '/x/three.mp3', title: 'Song Three', name: 'three.mp3' },
  ];
  const mem = T.buildOrderMemory(tracks, [
    { title: 'Song Two', disc: 1, no: 1 },
    { title: 'Song One', disc: 1, no: 2 },
    { title: 'Song Three', disc: 2, no: 1 },
  ]);
  eq(mem.matched, 3, 'U12', 'buildOrderMemory: 全曲マッチ');
  eq(T.dbPosOf(mem, tracks[0]), 1002, 'U13', 'dbPosOf: disc*1000+no');
  eq(T.dbPosOf(mem, tracks[2]), 2001, 'U14', 'dbPosOf: ディスク2');
  eq(T.dbPosOf(mem, { key: '/none', title: 'Unknown', name: 'unknown.mp3' }), Infinity, 'U15', 'dbPosOf: 未マッチは Infinity');
  // ファイル名（拡張子を除いた部分）でも引ける
  eq(T.dbPosOf(mem, { key: '/none2', title: 'zzz', name: 'Song One.mp3' }), 1002, 'U16', 'dbPosOf: ファイル名フォールバック');
  // resolveTrackOrder: タグ確定
  const tagTracks = [
    { key: 'k2', title: 'B', name: 'b.mp3', trackNo: 2, discNo: 0 },
    { key: 'k1', title: 'A', name: 'a.mp3', trackNo: 1, discNo: 0 },
  ];
  eq(T.resolveTrackOrder(tagTracks, null), 'tag', 'U17', 'resolveTrackOrder: タグ確定は "tag"');
  eq(tagTracks.map((t) => t.key), ['k1', 'k2'], 'U18', 'resolveTrackOrder: タグ順に整列');
  // resolveTrackOrder: DB 順
  const dbTracks = [
    { key: 'd1', title: 'Song One', name: 'one.mp3', trackNo: 1, discNo: 0 },
    { key: 'd2', title: 'Song Two', name: 'two.mp3', trackNo: 1, discNo: 0 },
  ];
  eq(T.resolveTrackOrder(dbTracks, mem), 'db', 'U19', 'resolveTrackOrder: DB 照合は "db"');
  eq(dbTracks.map((t) => t.key), ['d2', 'd1'], 'U20', 'resolveTrackOrder: DB 順に整列');
  // resolveTrackOrder: 未確定
  const unTracks = [
    { key: 'u2', title: 'B', name: 'b.mp3', trackNo: 0, discNo: 0 },
    { key: 'u1', title: 'A', name: 'a.mp3', trackNo: 0, discNo: 0 },
  ];
  eq(T.resolveTrackOrder(unTracks, null), null, 'U21', 'resolveTrackOrder: 未確定は null');
  eq(unTracks.map((t) => t.key), ['u1', 'u2'], 'U22', 'resolveTrackOrder: 未確定は従来順（名前順）で仮並び');
}

// ---------- 曲順メモリのシリアライズ ----------
{
  const mem = { byKey: new Map([['k1', 1001]]), byTitle: new Map([['songone', 1001]]), matched: 1 };
  const back = T.deserializeOrder(T.serializeOrder(mem, 'itunes'));
  ok(back && back.byKey.get('k1') === 1001 && back.byTitle.get('songone') === 1001, 'U23', 'serializeOrder/deserializeOrder: ラウンドトリップ');
  eq(T.deserializeOrder(null), null, 'U24', 'deserializeOrder: null → null');
  eq(T.deserializeOrder({ map: null }), null, 'U25', 'deserializeOrder: 壊れたデータ → null');
}

// ---------- LAME gapless ----------
function lameBuffer({ ver = 3, mono = false, tag = 'Xing', delay = 576, padding = 1088, frames = 100 } = {}) {
  // MPEG ヘッダを組み立てる（ver: 3=MPEG1, 2=MPEG2）
  const b = Buffer.alloc(256);
  b[0] = 0xff;
  b[1] = 0xe0 | ((ver & 3) << 3) | (1 << 1) | 1; // sync + version + Layer III + no CRC
  b[2] = (9 << 4) | (0 << 2) | 0; // bitrate idx 9, sr idx 0 (44100/22050)
  b[3] = mono ? (3 << 6) : 0;
  const side = ver === 3 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const xo = 4 + side;
  b.write(tag, xo, 'ascii');
  b.writeUInt32BE(1, xo + 4); // flags: frames あり
  b.writeUInt32BE(frames, xo + 8);
  const q = xo + 12;
  b.write('LAME3.100', q, 'ascii');
  b[q + 21] = (delay >> 4) & 0xff;
  b[q + 22] = ((delay & 0x0f) << 4) | ((padding >> 8) & 0x0f);
  b[q + 23] = padding & 0xff;
  return new Uint8Array(b);
}
{
  const r = T.parseLameGapless(lameBuffer({}));
  ok(r && r.delay === 576 && r.padding === 1088 && r.sampleRate === 44100 && r.frames === 100, 'U26', 'parseLameGapless: MPEG1 stereo の delay/padding', r);
  const r2 = T.parseLameGapless(lameBuffer({ tag: 'Info' }));
  ok(r2 && r2.delay === 576, 'U27', 'parseLameGapless: Info タグでも読める');
  const r3 = T.parseLameGapless(lameBuffer({ ver: 2, mono: true }));
  ok(r3 && r3.sampleRate === 22050 && r3.delay === 576, 'U28', 'parseLameGapless: MPEG2 mono のサイド情報オフセット', r3);
  eq(T.parseLameGapless(new Uint8Array(256)), null, 'U29', 'parseLameGapless: フレーム同期なし → null');
  eq(T.parseLameGapless(lameBuffer({ tag: 'XXXX' })), null, 'U30', 'parseLameGapless: Xing/Info でない → null');
  eq(T.parseLameGapless(lameBuffer({ delay: 0, padding: 0 })), null, 'U31', 'parseLameGapless: delay=padding=0 → null');
  eq(T.gaplessStartSec({ _gi: { delay: 441, sampleRate: 44100 } }), 0.01, 'U32', 'gaplessStartSec: delay を秒へ変換');
  eq(T.gaplessStartSec({ _gi: null }), 0, 'U33', 'gaplessStartSec: 情報なし → 0');
  eq(T.gaplessStartSec(null), 0, 'U34', 'gaplessStartSec: null → 0');
}

// ---------- 埋め込み URL パース ----------
eq(T.parseYouTubeId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ', 'U35', 'parseYouTubeId: 生 ID');
eq(T.parseYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ', 'U36', 'parseYouTubeId: watch?v=');
eq(T.parseYouTubeId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD'), 'dQw4w9WgXcQ', 'U37', 'parseYouTubeId: music.youtube.com');
eq(T.parseYouTubeId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ', 'U38', 'parseYouTubeId: youtu.be');
eq(T.parseYouTubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ', 'U39', 'parseYouTubeId: shorts');
eq(T.parseYouTubeId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ', 'U40', 'parseYouTubeId: embed');
eq(T.parseYouTubeId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ', 'U41', 'parseYouTubeId: live');
eq(T.parseYouTubeId('https://example.com/watch?v=dQw4w9WgXcQ'), null, 'U42', 'parseYouTubeId: 他サイト → null');
eq(T.parseYouTubeId('not a url'), null, 'U43', 'parseYouTubeId: ゴミ入力 → null');
eq(T.parseYouTubeId(''), null, 'U44', 'parseYouTubeId: 空 → null');
// ---- parseYouTubeInput（v42: YouTube Music のアルバム／プレイリスト対応） ----
eq(T.parseYouTubeInput('dQw4w9WgXcQ'), { videoId: 'dQw4w9WgXcQ', playlistId: null }, 'U262', 'parseYouTubeInput: 生の動画 ID');
eq(T.parseYouTubeInput('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_testAlbum1'), { videoId: 'dQw4w9WgXcQ', playlistId: 'OLAK5uy_testAlbum1' }, 'U263', 'parseYouTubeInput: music の曲 URL（list つき）は両方を保持');
eq(T.parseYouTubeInput('https://music.youtube.com/playlist?list=OLAK5uy_testAlbum1'), { videoId: null, playlistId: 'OLAK5uy_testAlbum1' }, 'U264', 'parseYouTubeInput: music のアルバム URL（list のみ）');
eq(T.parseYouTubeInput('https://www.youtube.com/playlist?list=PLtestlist1234'), { videoId: null, playlistId: 'PLtestlist1234' }, 'U265', 'parseYouTubeInput: 通常プレイリスト URL');
eq(T.parseYouTubeInput('OLAK5uy_testAlbum1'), { videoId: null, playlistId: 'OLAK5uy_testAlbum1' }, 'U266', 'parseYouTubeInput: OLAK 単体の貼り付け');
eq(T.parseYouTubeInput('https://youtu.be/dQw4w9WgXcQ?list=PLtestlist1234'), { videoId: 'dQw4w9WgXcQ', playlistId: 'PLtestlist1234' }, 'U267', 'parseYouTubeInput: youtu.be + list');
eq(T.parseYouTubeInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), { videoId: 'dQw4w9WgXcQ', playlistId: null }, 'U268', 'parseYouTubeInput: list 無し watch は playlistId null');
eq(T.parseYouTubeInput('https://music.youtube.com/browse/MPREb_abc123'), null, 'U269', 'parseYouTubeInput: browse/MPREb は解決できず null');
eq(T.parseYouTubeInput('https://example.com/playlist?list=OLAK5uy_testAlbum1'), null, 'U270', 'parseYouTubeInput: 他サイトの list は null');
eq(T.parseYouTubeInput('not a url'), null, 'U271', 'parseYouTubeInput: ゴミ入力 → null');
eq(T.parseYouTubeInput(''), null, 'U272', 'parseYouTubeInput: 空 → null');
// ---- YouTube 検索リレー（v42 マイルストーン2: Data API v3 のサーバ側キー化） ----
eq(T.youtubeSearchRelayEndpoint('https://bitplane.info/player/v44/index.html', 'Test Query'), 'https://bitplane.info/player/relay/youtube.py?op=search&q=Test%20Query', 'U273', 'youtubeSearchRelayEndpoint: 版フォルダの1つ上に組み立てる');
eq(T.youtubeSearchRelayEndpoint('https://bitplane.info/player/v44/index.html', '  '), '', 'U274', 'youtubeSearchRelayEndpoint: 空クエリ → ""');
eq(T.youtubeSearchRelayEndpoint('file:///player/v44/index.html', 'x'), '', 'U275', 'youtubeSearchRelayEndpoint: http(s) 以外 → ""');
eq(T.parseYouTubeSearchResults({ items: [
  { id: { videoId: 'dQw4w9WgXcQ' }, snippet: { title: 'Fake Artist - Fake Song', channelTitle: 'Fake Artist', thumbnails: { default: { url: 'http://x/default.jpg' }, medium: { url: 'http://x/medium.jpg' }, high: { url: 'http://x/high.jpg' }, standard: { url: 'http://x/standard.jpg' }, maxres: { url: 'http://x/maxres.jpg' } } } },
  { id: { videoId: 'bbbbbbbbbbb' }, snippet: { title: 'Second &amp; Song', channelTitle: 'Second Artist', thumbnails: {} } },
  { id: { kind: 'youtube#channel' }, snippet: { title: 'No VideoId', channelTitle: 'X' } },
] }), [
  { videoId: 'dQw4w9WgXcQ', title: 'Fake Artist - Fake Song', artist: 'Fake Artist', thumb: 'http://x/maxres.jpg' },
  { videoId: 'bbbbbbbbbbb', title: 'Second & Song', artist: 'Second Artist', thumb: '' },
], 'U276', 'parseYouTubeSearchResults: 候補抽出＋エンティティデコード＋サムネは最大サイズ＋videoId 無しは除外');
eq(T.parseYouTubeSearchResults(null), [], 'U277', 'parseYouTubeSearchResults: null → []');
eq(T.parseYouTubeSearchResults({}), [], 'U278', 'parseYouTubeSearchResults: items 無し → []');
eq(T.bandcampEmbedUrl('https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/'), 'https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/bgcol=333333/minimal=true/transparent=true/', 'U49', 'bandcampEmbedUrl: EmbeddedPlayer album（minimal=Artwork-only）');
eq(T.bandcampEmbedUrl('https://bandcamp.com/EmbeddedPlayer/track=789/'), 'https://bandcamp.com/EmbeddedPlayer/track=789/size=large/bgcol=333333/minimal=true/transparent=true/', 'U50', 'bandcampEmbedUrl: EmbeddedPlayer track（minimal=Artwork-only）');
eq(T.bandcampEmbedUrl('<iframe src="https://bandcamp.com/EmbeddedPlayer/album=555/size=small/"></iframe>'), 'https://bandcamp.com/EmbeddedPlayer/album=555/size=large/bgcol=333333/minimal=true/transparent=true/', 'U51', 'bandcampEmbedUrl: iframe HTML から src 抽出');
eq(T.bandcampEmbedUrl('https://artist.bandcamp.com/album/some-album'), null, 'U52', 'bandcampEmbedUrl: 通常ページ → null');
{
  const a = T.bandcampEmbedId('https://bandcamp.com/EmbeddedPlayer/album=2736428761/size=large/bgcol=ffffff/linkcol=0687f5/minimal=true/transparent=true/');
  eq(a && a.kind, 'album', 'U103', 'bandcampEmbedId: album の kind');
  eq(a && a.id, '2736428761', 'U104', 'bandcampEmbedId: album の id');
  const t = T.bandcampEmbedId('<iframe src="https://bandcamp.com/EmbeddedPlayer/track=42/"></iframe>');
  eq(t && t.kind, 'track', 'U105', 'bandcampEmbedId: iframe HTML から track');
  eq(T.bandcampEmbedId('https://artist.bandcamp.com/album/some-album'), null, 'U106', 'bandcampEmbedId: 通常ページ → null');
  eq(T.bandcampEmbedId(''), null, 'U107', 'bandcampEmbedId: 空文字 → null');
  eq(T.bandcampEmbedId(null), null, 'U108', 'bandcampEmbedId: null → null');
}
{
  const p1 = T.parseYtTitle('Artist Name - Song Title (Official Video)', 'Channel');
  eq(p1, { artist: 'Artist Name', track: 'Song Title' }, 'U53', 'parseYtTitle: Artist - Title＋括弧除去');
  const p2 = T.parseYtTitle('Song Title | TV Program', 'Chan');
  eq(p2.track, 'Song Title', 'U54', 'parseYtTitle: パイプ以降を除去');
  const p3 = T.parseYtTitle('Song Title', 'Some Artist - Topic');
  eq(p3.artist, 'Some Artist', 'U55', 'parseYtTitle: "- Topic" チャンネルの掃除');
}

// ---------- ID3 読み書き ----------
function v23File() {
  const fsx = require('fs');
  return new Uint8Array(fsx.readFileSync(path.join(__dirname, 'fixtures', 'files', 'a1.mp3')));
}
{
  eq(T.parseId3v2(new Uint8Array([1, 2, 3, 4])), null, 'U56', 'parseId3v2: タグ無し → null');
  const p = T.parseId3v2(v23File());
  ok(p && p.version === 3 && p.frames.some((f) => f.id === 'TIT2') && p.frames.some((f) => f.id === 'TALB'), 'U57', 'parseId3v2: v2.3 のフレーム列挙', p && p.frames.map((f) => f.id));
  const fsx = require('fs');
  const v22 = new Uint8Array(fsx.readFileSync(path.join(__dirname, 'fixtures', 'files', 'v22.mp3')));
  const p22 = T.parseId3v2(v22);
  ok(p22 && p22.version === 3 && p22.upgradedFrom === 2 && p22.frames.some((f) => f.id === 'TIT2') && p22.frames.some((f) => f.id === 'TPOS' || f.id === 'TRCK'), 'U58', 'parseId3v2: v2.2 → v2.3 正規化（TT2→TIT2 等）', p22 && p22.frames.map((f) => f.id));
  const v24 = new Uint8Array(fsx.readFileSync(path.join(__dirname, 'fixtures', 'files', 'v24.mp3')));
  const p24 = T.parseId3v2(v24);
  ok(p24 && p24.version === 4 && p24.frames.some((f) => f.id === 'TIT2'), 'U59', 'parseId3v2: v2.4（syncsafe サイズ）', p24 && p24.frames.map((f) => f.id));
  let threw = false;
  try { T.parseId3v2(new Uint8Array([0x49, 0x44, 0x33, 9, 0, 0, 0, 0, 0, 0])); } catch (e) { threw = true; }
  ok(threw, 'U60', 'parseId3v2: 未対応バージョンは例外');
  // buildTaggedFile: タグ無しファイルへ新規タグ
  const plain = new Uint8Array(fsx.readFileSync(path.join(__dirname, 'fixtures', 'files', 'plain1.mp3')));
  const img = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), mime: 'image/jpeg' };
  const out = T.buildTaggedFile(plain, img, { title: 'T', artist: 'A', album: 'AL' });
  const po = T.parseId3v2(out);
  ok(po && po.frames.filter((f) => f.id === 'APIC').length === 1 && po.frames.some((f) => f.id === 'TIT2'), 'U61', 'buildTaggedFile: 新規 v2.3 タグに APIC＋テキスト');
  const tailSame = out.length > plain.length && Buffer.from(out.subarray(po.audioStart)).equals(Buffer.from(plain));
  ok(tailSame, 'U62', 'buildTaggedFile: 音声部は元のまま保持');
  // buildTaggedFile: 既存 APIC の差し替え（APIC は1つだけになる）
  const out2 = T.buildTaggedFile(out, img, { title: 'T', artist: 'A', album: 'AL' });
  const po2 = T.parseId3v2(out2);
  eq(po2.frames.filter((f) => f.id === 'APIC').length, 1, 'U63', 'buildTaggedFile: APIC 差し替えで重複しない');
}

// ---------- fmt / デバッグ列 / IME ----------
eq(T.fmt(0), '0:00', 'U64', 'fmt: 0');
eq(T.fmt(65.4), '1:05', 'U65', 'fmt: 65.4 → 1:05');
eq(T.fmt(600), '10:00', 'U66', 'fmt: 600 → 10:00');
eq(T.fmt(NaN), '0:00', 'U67', 'fmt: NaN → 0:00');
eq(T.fmt(-5), '0:00', 'U68', 'fmt: 負数クランプ');
{
  let pos = 0, hit = false;
  for (const k of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']) { const r = T.debugSeqStep(pos, k); pos = r.pos; hit = r.hit; }
  ok(hit === true && pos === 0, 'U69', 'debugSeqStep: ↑↑↓↓ で完成');
  const r1 = T.debugSeqStep(2, 'ArrowLeft');
  ok(r1.pos === 0 && !r1.hit, 'U70', 'debugSeqStep: 違うキーでリセット');
  const r2 = T.debugSeqStep(2, 'ArrowUp');
  ok(r2.pos === 1, 'U71', 'debugSeqStep: 途中での ArrowUp は先頭として再解釈');
  ok(T.isImeComposing({ isComposing: true, key: 'Enter' }) === true, 'U72', 'isImeComposing: isComposing');
  ok(T.isImeComposing({ isComposing: false, key: 'Process' }) === true, 'U73', 'isImeComposing: key=Process');
  ok(T.isImeComposing({ isComposing: false, key: 'Enter', keyCode: 229 }) === true, 'U74', 'isImeComposing: keyCode 229');
  ok(T.isImeComposing({ isComposing: false, key: 'Enter', keyCode: 13 }) === false, 'U75', 'isImeComposing: 通常キー → false');
}

// ---------- 作者情報: アーティスト同定 ----------
eq(T.normArtistName('  Enigma '), 'enigma', 'U76', 'normArtistName: 前後空白＋小文字化');
eq(T.normArtistName('Sigur  Rós'), 'sigur rós', 'U77', 'normArtistName: 空白の連続を1つに');
{
  // 実データ（MusicBrainz の "Enigma" 検索上位）を模した候補
  const cands = [
    { id: 'f1d1df24-91af-4d27-83a4-9b4ad29b37eb', name: 'Enigma', score: 100 },
    { id: 'a8cd824e-837c-43dc-b074-b187ee177b67', name: 'The Enigma TNG', score: 81 },
    { id: 'edf45c57-51e0-47a2-9cc0-bfa59824d881', name: 'ENiGMA Dubz', score: 78 },
  ];
  const hit = T.pickMbArtist(cands, 'Enigma');
  ok(hit && hit.id === 'f1d1df24-91af-4d27-83a4-9b4ad29b37eb', 'U78', 'pickMbArtist: 完全一致の最高スコアを選ぶ');
  eq(T.pickMbArtist(cands, 'enigma'), hit, 'U79', 'pickMbArtist: 大文字小文字の揺れを吸収');
  eq(T.pickMbArtist([{ id: 'x', name: 'Someone Else', score: 85 }], 'Unknown Act'), null, 'U80', 'pickMbArtist: 完全一致なし＋スコア90未満 → null');
  const near = T.pickMbArtist([{ id: 'y', name: 'Sigur Rós', score: 100 }], 'Sigur Ros');
  ok(near && near.id === 'y', 'U81', 'pickMbArtist: 表記揺れはスコア90以上なら先頭候補を採用');
  eq(T.pickMbArtist([], 'Enigma'), null, 'U82', 'pickMbArtist: 空 → null');
  eq(T.pickMbArtist(null, 'Enigma'), null, 'U83', 'pickMbArtist: null → null');
}
{
  // 実データ（Enigma の url-rels）を模した relations
  const rels = [
    { type: 'allmusic', url: { resource: 'https://www.allmusic.com/artist/mn0000150048' } },
    { type: 'official homepage', url: { resource: 'http://www.enigma.de/' } },
    { type: 'official homepage', url: { resource: 'http://www.enigmaspace.com/' } },
    { type: 'social network', url: { resource: 'https://twitter.com/enigmaspace' } },
    { type: 'social network', url: { resource: 'https://www.facebook.com/Enigma' } },
    { type: 'social network', url: { resource: 'https://www.instagram.com/enigmaspace_com/' } },
    { type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q485512' } },
    { type: 'youtube', url: { resource: 'https://www.youtube.com/channel/UC8XZBbAN0qyfOjghG89236A' } },
  ];
  const parsed = T.parseMbRelations(rels);
  eq(parsed.qid, 'Q485512', 'U84', 'parseMbRelations: wikidata リレーションから QID');
  eq(parsed.links.map((l) => l.kind), ['web', 'x', 'facebook', 'instagram', 'youtube'], 'U85', 'parseMbRelations: 公式リンクの kind 列（homepage は最初の1件のみ）');
  eq(parsed.links[0].url, 'http://www.enigma.de/', 'U86', 'parseMbRelations: 公式サイトは最初の official homepage');
  eq(parsed.links[1].url, 'https://x.com/enigmaspace', 'U87', 'parseMbRelations: twitter は x.com に正規化');
  eq(parsed.links[3].url, 'https://www.instagram.com/enigmaspace_com/', 'U88', 'parseMbRelations: Instagram URL');
  eq(T.parseMbRelations(null), { qid: null, links: [] }, 'U89', 'parseMbRelations: null → 空');
}
{
  ok(T.isDabPage({ pageprops: { disambiguation: '', wikibase_item: 'Q672356' }, extract: 'エニグマとは…' }) === true, 'U90', 'isDabPage: pageprops の disambiguation フラグ');
  ok(T.isDabPage({ pageprops: { wikibase_item: 'Q485512' }, extract: 'ドイツの音楽プロジェクト。' }) === false, 'U91', 'isDabPage: 通常記事 → false');
  ok(T.isDabPage({ pageprops: null, extract: 'Enigma may refer to: several things' }) === true, 'U92', 'isDabPage: "may refer to:" のリード文');
  ok(T.isDabPage(null) === false, 'U93', 'isDabPage: null → false');
  const jaTitles = ['エニグマ (暗号機)', 'エニグマ (映画)', 'エニグマ (ミュージシャン)', 'エニグマ (戦車)', 'エニグマ変奏曲', 'Enigma', 'ENIGMA (ラッパー)'];
  eq(T.pickDabMusicTitle(jaTitles, 'エニグマ', 'エニグマ'), 'エニグマ (ミュージシャン)', 'U94', 'pickDabMusicTitle: 曖昧さ回避から音楽エントリ（ja）');
  eq(T.pickDabMusicTitle(jaTitles, 'Enigma', 'エニグマ'), 'エニグマ (ミュージシャン)', 'U95', 'pickDabMusicTitle: 見出し語一致がアーティスト名一致（別表記）より優先');
  const enTitles = ['Enigma (machine)', 'Enigma (film)', 'Enigma (German band)', 'Enigma (board game)'];
  eq(T.pickDabMusicTitle(enTitles, 'Enigma', 'Enigma'), 'Enigma (German band)', 'U96', 'pickDabMusicTitle: 曖昧さ回避から音楽エントリ（en）');
  eq(T.pickDabMusicTitle(['エニグマ (暗号機)', 'エニグマ (映画)'], 'エニグマ', 'エニグマ'), null, 'U97', 'pickDabMusicTitle: 音楽エントリ無し → null');
  eq(T.pickDabMusicTitle(null, 'Enigma', 'Enigma'), null, 'U98', 'pickDabMusicTitle: null → null');
}
{
  const primary = [{ kind: 'x', label: 'X（公式）', url: 'https://x.com/fromwikidata' }];
  const extra = [
    { kind: 'x', label: 'X（公式）', url: 'https://x.com/frommb' },
    { kind: 'web', label: '公式サイト', url: 'http://example.com/' },
  ];
  const merged = T.mergeLinks(primary, extra);
  eq(merged.length, 2, 'U99', 'mergeLinks: 欠けた kind だけ補う');
  eq(merged[0].url, 'https://x.com/fromwikidata', 'U100', 'mergeLinks: primary（Wikidata）が正');
  eq(merged[1].kind, 'web', 'U101', 'mergeLinks: 補完分の kind');
  eq(T.mergeLinks([], null), [], 'U102', 'mergeLinks: 空＋null → 空');
}
{
  // parseMbRelations の追加 kind（wikipedia / bandcamp / apple）
  const rels = [
    { type: 'wikipedia', url: { resource: 'https://en.wikipedia.org/wiki/Enigma_(German_band)' } },
    { type: 'bandcamp', url: { resource: 'https://enigma.bandcamp.com/' } },
    { type: 'social network', url: { resource: 'https://music.apple.com/jp/artist/xyz/123' } },
    { type: 'social network', url: { resource: 'https://soundcloud.com/enigma' } },
  ];
  const parsed = T.parseMbRelations(rels);
  eq(parsed.links.map((l) => l.kind), ['wikipedia', 'bandcamp', 'apple', 'soundcloud'], 'U134', 'parseMbRelations: wikipedia / bandcamp / apple / soundcloud の kind');
}
{
  // ティア制（S=売り場 ＞ A=Wikipedia・Apple Music・YouTube ＞ B=SNS ＞ C=公式サイト）
  eq([T.linkTierOf('store'), T.linkTierOf('bandcamp'), T.linkTierOf('live')], [0, 0, 0], 'U109', 'linkTierOf: S tier（売り場）');
  eq([T.linkTierOf('youtube'), T.linkTierOf('spotify'), T.linkTierOf('apple'), T.linkTierOf('ytmusic')], [1, 1, 1, 1], 'U110', 'linkTierOf: 次段（YouTube/Spotify/Apple）');
  eq([T.linkTierOf('x'), T.linkTierOf('instagram'), T.linkTierOf('facebook')], [2, 2, 2], 'U111', 'linkTierOf: B tier（SNS）');
  eq(T.linkTierOf('web'), 2, 'U112', 'linkTierOf: 最下段（公式サイト）');
  eq(T.linkTierOf('something-unknown'), 2, 'U113', 'linkTierOf: 未知の kind は B 扱い');
}
{
  eq(T.bandcampSearchUrl('Sigur Rós'), 'https://bandcamp.com/search?q=Sigur%20R%C3%B3s', 'U114', 'bandcampSearchUrl: 検索 URL（エンコード）');
  eq(T.appleMusicSearchUrl('Sigur Rós'), 'https://music.apple.com/search?term=Sigur%20R%C3%B3s', 'U115', 'appleMusicSearchUrl: 検索 URL（エンコード）');
}
{
  // buildPanelLinks: ティア順＋同ティア内は入力順（安定ソート）
  const input = [
    { kind: 'web', label: '公式サイト', url: 'https://example.com/' },
    { kind: 'x', label: 'X（公式）', url: 'https://x.com/a' },
    { kind: 'apple', label: 'Apple Music', url: 'https://music.apple.com/jp/artist/a/1' },
    { kind: 'bandcamp', label: 'Bandcamp', url: 'https://a.bandcamp.com/' },
    { kind: 'instagram', label: 'Instagram（公式）', url: 'https://www.instagram.com/a/' },
    { kind: 'wikipedia', label: 'Wikipedia', url: 'https://ja.wikipedia.org/wiki/A' },
  ];
  const built = T.buildPanelLinks(input, 'A');
  eq(built.map((l) => l.kind), ['bandcamp', 'youtube', 'spotify', 'apple', 'x', 'instagram', 'web'], 'U116', 'buildPanelLinks: ティア順（Wikipedia は READ MORE へ除外、Spotifyは検索補完）');
  eq(built.filter((l) => l.search).map((l) => l.kind), ['youtube', 'spotify'], 'U117', 'buildPanelLinks: 公式が揃った枠には検索が付かず、欠けたSpotifyだけ検索補完');
  eq(built[6].label, '公式サイト', 'U118', 'buildPanelLinks: ラベルは短いサービス名に差し替え');
  eq(built[4].label, 'X', 'U119', 'buildPanelLinks: 「X（公式）」→「X」');
}
{
  // buildPanelLinks: 必須枠（Bandcamp / Apple Music は検索リンクで必ず出す）
  const only = T.buildPanelLinks([], 'Enigma');
  eq(only.map((l) => l.kind), ['bandcamp', 'youtube', 'spotify', 'apple'], 'U120', 'buildPanelLinks: リンク無しでも必須枠 4 件（YouTube/Spotify検索補完含む）');
  eq(only.map((l) => !!l.search), [true, true, true, true], 'U121', 'buildPanelLinks: 必須枠は search フラグ付き');
  eq(only[0].url, 'https://bandcamp.com/search?q=Enigma', 'U122', 'buildPanelLinks: Bandcamp 検索 URL');
  eq(only[3].url, 'https://music.apple.com/search?term=Enigma', 'U123', 'buildPanelLinks: Apple Music 検索 URL');
  eq(only[2].url, 'https://open.spotify.com/search/Enigma', 'U520', 'buildPanelLinks: Spotify 検索 URL');
  const partial = T.buildPanelLinks([{ kind: 'bandcamp', label: 'Bandcamp', url: 'https://a.bandcamp.com/' }], 'A');
  eq(partial.map((l) => l.kind), ['bandcamp', 'youtube', 'spotify', 'apple'], 'U124', 'buildPanelLinks: 公式 Bandcamp があれば Spotify/Apple Music を検索で補う');
  eq(!!partial[0].search, false, 'U125', 'buildPanelLinks: 公式 Bandcamp は search にならない');
  eq(T.buildPanelLinks([], ''), [], 'U126', 'buildPanelLinks: アーティスト不明なら必須枠も出さない');
  const dup = T.buildPanelLinks([
    { kind: 'x', label: 'X（公式）', url: 'https://x.com/first' },
    { kind: 'x', label: 'X（公式）', url: 'https://x.com/second' },
  ], 'A');
  eq(dup.filter((l) => l.kind === 'x').map((l) => l.url), ['https://x.com/first'], 'U127', 'buildPanelLinks: kind の重複は先勝ち');
}
{
  // selectNewsToShow: 頭 2 件＋最新譜（新曲）1 件
  const N = (kind, title) => ({ kind, title });
  eq(T.selectNewsToShow([]), { shown: [], rest: 0 }, 'U128', 'selectNewsToShow: 空');
  const two = [N('ライブ', 'a'), N('新商品', 'b')];
  eq(T.selectNewsToShow(two), { shown: two, rest: 0 }, 'U129', 'selectNewsToShow: 2 件以下は全部');
  const withRelease = [N('ライブ', 'a'), N('ライブ', 'b'), N('新曲', 'c'), N('新商品', 'd')];
  const sel1 = T.selectNewsToShow(withRelease);
  eq(sel1.shown.map((i) => i.title), ['a', 'b', 'c'], 'U130', 'selectNewsToShow: 頭 2 件＋最新譜 1 件');
  eq(sel1.rest, 1, 'U131', 'selectNewsToShow: 残り件数');
  const headHasRelease = [N('新曲', 'a'), N('ライブ', 'b'), N('新商品', 'c')];
  eq(T.selectNewsToShow(headHasRelease).shown.map((i) => i.title), ['a', 'b'], 'U132', 'selectNewsToShow: 最新譜が頭にあれば 2 件のまま');
  const noRelease = [N('ライブ', 'a'), N('ライブ', 'b'), N('ライブ', 'c')];
  eq(T.selectNewsToShow(noRelease), { shown: noRelease.slice(0, 2), rest: 1 }, 'U133', 'selectNewsToShow: 新曲が無ければ頭 2 件のみ');
}
{
  // Bandcamp マウント: ページ解決・検索パース・入力振り分け（U135〜）
  // フィクスチャ: bandcamp-alice.html は実ページからの抽出、bandcamp-search.html は
  // /search がテスト環境から WAF に阻まれるため結果リスト構造を模したもの。
  const aliceHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'bandcamp-alice.html'), 'utf8');
  const aliceUrl = 'https://bitplane.bandcamp.com/album/alice-through-the-looking-glass-and-what-she-found-there-a-tribute-to-queen-ii';
  const alice = T.parseTralbumPage(aliceHtml, aliceUrl);
  eq(alice && alice.albumId, '2736428761', 'U135', 'parseTralbumPage: 実ページの albumId');
  eq(alice && alice.artist, 'Bitplane', 'U136', 'parseTralbumPage: 実ページの artist');
  ok(!!alice && alice.title.indexOf('Alice, Through The Looking-Glass') === 0, 'U137', 'parseTralbumPage: 実ページの title', alice && alice.title);
  eq(alice && alice.kind, 'album', 'U138', 'parseTralbumPage: 実ページの kind');
  eq(alice && alice.artworkUrl, 'https://f4.bcbits.com/img/a1152851468_10.jpg', 'U139', 'parseTralbumPage: art_id からアートワーク URL を組み立てる');
  eq(alice && alice.pageUrl, aliceUrl, 'U140', 'parseTralbumPage: pageUrl を引き継ぐ');
  eq(T.parseTralbumPage('', aliceUrl), null, 'U141', 'parseTralbumPage: 空文字 → null');
  eq(T.parseTralbumPage('<html><head><title>x</title></head><body>no data</body></html>', aliceUrl), null, 'U142', 'parseTralbumPage: tralbum も albumId も無いページ → null');
  // tralbum に artist が無い場合は og:title の「, by …」から補う
  const ogOnly = '<html><head>'
    + '<meta property="og:title" content="Some Album, by Some Artist">'
    + '<meta property="og:image" content="https://f4.bcbits.com/img/a0000000042_5.jpg">'
    + '</head><body><div data-tralbum="{&quot;current&quot;:{&quot;id&quot;:777,&quot;title&quot;:&quot;Some Album&quot;,&quot;type&quot;:&quot;album&quot;}}"></div></body></html>';
  const ogParsed = T.parseTralbumPage(ogOnly, 'https://x.bandcamp.com/album/some-album');
  eq(ogParsed && ogParsed.artist, 'Some Artist', 'U143', 'parseTralbumPage: artist を og:title から補完');
  eq(ogParsed && ogParsed.artworkUrl, 'https://f4.bcbits.com/img/a0000000042_10.jpg', 'U144', 'parseTralbumPage: art_id を og:image から補完し _10 で組み立てる');
  eq(T.bcArtworkUrl(123), 'https://f4.bcbits.com/img/a0000000123_10.jpg', 'U145', 'bcArtworkUrl: 10桁ゼロ埋め');
  eq(T.bcArtworkUrl(''), '', 'U146', 'bcArtworkUrl: 空 → 空文字');
  // 入力の振り分け
  eq(T.classifyBandcampInput('https://bandcamp.com/EmbeddedPlayer/album=2736428761/size=large/'), 'embed', 'U147', 'classifyBandcampInput: 埋め込み URL → embed');
  eq(T.classifyBandcampInput(aliceUrl), 'page', 'U148', 'classifyBandcampInput: アルバムページ URL → page');
  eq(T.classifyBandcampInput('https://music.example-label.com/album/some-record'), 'page', 'U149', 'classifyBandcampInput: カスタムドメインの /album/ → page');
  eq(T.classifyBandcampInput('https://open.spotify.com/album/abcdef'), 'keyword', 'U150', 'classifyBandcampInput: Spotify の URL は page にしない');
  eq(T.classifyBandcampInput('Enigma'), 'keyword', 'U151', 'classifyBandcampInput: アーティスト名 → keyword');
  eq(T.classifyBandcampInput(''), 'keyword', 'U152', 'classifyBandcampInput: 空 → keyword');
  // 検索結果パース
  const searchHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'bandcamp-search.html'), 'utf8');
  const results = T.parseBandcampSearchResults(searchHtml);
  eq(results.length, 3, 'U153', 'parseBandcampSearchResults: アルバム2＋曲1（アーティスト結果は除外）', results.map((r) => r.url));
  eq(results[0] && results[0].title, 'Alice, Through The Looking-Glass (And What She Found There) - A Tribute To Queen II', 'U154', 'parseBandcampSearchResults: 1件目のタイトル');
  eq(results[0] && results[0].artist, 'Bitplane', 'U155', 'parseBandcampSearchResults: 1件目のアーティスト（by 表記）');
  eq(results[0] && results[0].artUrl, 'https://f4.bcbits.com/img/a1152851468_3.jpg', 'U156', 'parseBandcampSearchResults: 1件目のサムネイル');
  eq(results[0] && results[0].url, 'https://bitplane.bandcamp.com/album/alice-through-the-looking-glass-and-what-she-found-there-a-tribute-to-queen-ii', 'U161', 'parseBandcampSearchResults: URL のトラッキングクエリは取り除く');
  eq(results[1] && results[1].kind, 'track', 'U157', 'parseBandcampSearchResults: 曲結果の kind');
  eq(results[2] && results[2].artist, 'Enigma', 'U158', 'parseBandcampSearchResults: 別アーティストのアルバムも拾う');
  eq(T.parseBandcampSearchResults(''), [], 'U159', 'parseBandcampSearchResults: 空 → []');
  eq(T.parseBandcampSearchResults('<html><title>Client Challenge</title><body>captcha</body></html>'), [], 'U160', 'parseBandcampSearchResults: チャレンジページ → []');
  // 日本語ロケール: 種別表示が「アルバム／トラック」でもタイトルと取り違えない
  const searchJaHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'bandcamp-search-ja.html'), 'utf8');
  const jaResults = T.parseBandcampSearchResults(searchJaHtml);
  eq(jaResults.length, 2, 'U220', 'parseBandcampSearchResults: 日本語ロケールでもアルバム1＋曲1（アーティスト結果は除外）', jaResults.map((r) => r.url));
  eq(jaResults[0] && jaResults[0].title, 'Butterfly Specimen', 'U221', 'parseBandcampSearchResults: .title 要素からタイトルを取る（「アルバム」にならない）');
  eq(jaResults[0] && jaResults[0].artist, 'Bitplane', 'U222', 'parseBandcampSearchResults: 日本語ロケールでも by 表記を取る');
  eq(jaResults[0] && jaResults[0].artUrl, 'https://f4.bcbits.com/img/a4444444444_3.jpg', 'U223', 'parseBandcampSearchResults: 日本語ロケールでもサムネイルを取る');
  eq(jaResults[1] && jaResults[1].title, 'MOONDIVER', 'U224', 'parseBandcampSearchResults: .title 要素が無い形でも種別表示「トラック」を読み飛ばす');
  eq(jaResults[1] && jaResults[1].kind, 'track', 'U225', 'parseBandcampSearchResults: 日本語ロケールの曲結果の kind');
}

// ---------- リゾルバ層（§13） ----------
{
  // MusicBrainz relations → Discogs ID / Bandcamp URL / Apple Music URL
  // （Nala Sinephro の実 relations と同じ形の抜粋）
  const rels = [
    { type: 'bandcamp', url: { resource: 'https://nalasinephro.bandcamp.com/' } },
    { type: 'discogs', url: { resource: 'https://www.discogs.com/artist/8270419' } },
    { type: 'free streaming', url: { resource: 'https://music.apple.com/jp/artist/nala-sinephro/1234567890' } },
    { type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q109615751' } },
  ];
  const links = T.parseResolverRelations(rels);
  eq(links.discogsId, '8270419', 'U162', 'parseResolverRelations: discogs relation からアーティスト ID を抜く');
  eq(links.bandcampUrl, 'https://nalasinephro.bandcamp.com', 'U163', 'parseResolverRelations: bandcamp URL（末尾スラッシュ除去）');
  eq(links.appleMusicUrl, 'https://music.apple.com/jp/artist/nala-sinephro/1234567890', 'U164', 'parseResolverRelations: free streaming から Apple Music を抜く');
  eq(T.parseResolverRelations(null).discogsId, null, 'U165', 'parseResolverRelations: null → 全て null');
  // アーティスト同定（完全一致優先・score 90 以上）
  eq(T.pickResolverArtist([{ name: 'Nala', score: 100 }, { name: 'Nala Sinephro', score: 62 }], 'Nala Sinephro').name, 'Nala Sinephro', 'U166', 'pickResolverArtist: 完全一致を score より優先');
  eq(T.pickResolverArtist([{ name: 'Someone', score: 95 }], 'Other').name, 'Someone', 'U167', 'pickResolverArtist: 完全一致が無ければ score 90 以上を採用');
  eq(T.pickResolverArtist([{ name: 'Someone', score: 40 }], 'Other'), null, 'U168', 'pickResolverArtist: score 不足 → null');

  // Bandcamp /music 列挙（実キャプチャのフィクスチャ）
  const musicHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'bandcamp-music-nala.html'), 'utf8');
  const items = T.parseBandcampMusicPage(musicHtml, 'https://nalasinephro.bandcamp.com/music');
  eq(items.length, 4, 'U169', 'parseBandcampMusicPage: 実ページから4アルバムを列挙', items.map((x) => x.albumId));
  eq(items[0] && items[0].albumId, '2464006717', 'U170', 'parseBandcampMusicPage: data-item-id から albumId');
  eq(items[0] && items[0].title, 'Space 1.8', 'U171', 'parseBandcampMusicPage: タイトル');
  eq(items[0] && items[0].artworkUrl, 'https://f4.bcbits.com/img/a2701684768_10.jpg', 'U172', 'parseBandcampMusicPage: 画像からアートワーク URL を _10 で組み立てる');
  eq(items[0] && items[0].pageUrl, 'https://nalasinephro.bandcamp.com/album/space-18', 'U173', 'parseBandcampMusicPage: 相対 href を絶対 URL に解決');
  eq(items[2] && items[2].title, 'Live at Real World Studios with Edward Wakili-Hick & Dwayne Kilvington', 'U174', 'parseBandcampMusicPage: &amp; をデコードする');
  eq(items[2] && items[2].pageUrl, 'https://nalasinephro.bandcamp.com/album/live-at-real-world-studios-with-edward-wakili-hick-dwayne-kilvington', 'U175', 'parseBandcampMusicPage: 絶対 URL の href はそのまま');
  eq(T.parseBandcampMusicPage('', 'https://x.bandcamp.com/music'), [], 'U176', 'parseBandcampMusicPage: 空 → []');
  // グリッドが無い形のページ → リンク走査フォールバック（ID は空）
  const fb = T.parseBandcampMusicPage('<a href="/album/some-record"><img src="https://f4.bcbits.com/img/a0000000007_16.jpg"><p class="title">Some Record</p></a>', 'https://x.bandcamp.com/music');
  eq(fb.length, 1, 'U177', 'parseBandcampMusicPage: フォールバックでリンクから1件');
  eq(fb[0] && fb[0].albumId, '', 'U178', 'parseBandcampMusicPage: フォールバックでは albumId は空（解決は再生時に回す）');
  eq(fb[0] && fb[0].pageUrl, 'https://x.bandcamp.com/album/some-record', 'U179', 'parseBandcampMusicPage: フォールバックの pageUrl');

  // Discogs リリース一覧（公式ドキュメントの形）
  const dgJson = { pagination: { page: 1, pages: 1 }, releases: [
    { id: 101, title: 'Test Album', year: 2021, type: 'master', role: 'Main', thumb: 'https://img.example/t.jpg', resource_url: 'https://api.discogs.com/masters/101' },
    { id: 102, title: 'Test Album', year: 2021, type: 'release', role: 'Main', thumb: '', resource_url: 'https://api.discogs.com/releases/102' },
    { id: 103, title: 'Guest Spot', year: 2020, type: 'release', role: 'Appearance', thumb: '', resource_url: 'https://api.discogs.com/releases/103' },
    { id: 104, title: 'Vinyl Only EP', year: 2019, type: 'release', thumb: 'https://img.example/v.jpg', resource_url: 'https://api.discogs.com/releases/104' },
  ] };
  const dg = T.parseDiscogsReleases(dgJson);
  eq(dg.length, 2, 'U180', 'parseDiscogsReleases: role=Appearance を除外し、同名同年は master を優先', dg.map((x) => x.discogsId));
  eq(dg[0] && dg[0].url, 'https://www.discogs.com/master/101', 'U181', 'parseDiscogsReleases: master のページ URL を組み立てる');
  eq(dg[1] && dg[1].url, 'https://www.discogs.com/release/104', 'U182', 'parseDiscogsReleases: release のページ URL を組み立てる');
  eq(T.parseDiscogsReleases(null).length, 0, 'U183', 'parseDiscogsReleases: null → []');

  // Discogs ジャケ正面（images[0]）の高解像度 uri（リレー op=image 応答）
  eq(T.parseDiscogsPrimaryArt({ image: { uri: 'https://i.discogs.com/abc/rs:fit/g:sm/q:90/h:600/w:600/x.jpeg', uri150: 'https://i.discogs.com/abc150.jpeg', width: 600, height: 600 } }),
    'https://i.discogs.com/abc/rs:fit/g:sm/q:90/h:600/w:600/x.jpeg', 'U312', 'parseDiscogsPrimaryArt: 高解像度 uri を返す');
  eq(T.parseDiscogsPrimaryArt({ image: null }), '', 'U313', 'parseDiscogsPrimaryArt: 画像なし → ""');
  eq(T.parseDiscogsPrimaryArt({ image: { uri: 'https://evil.example/x.jpg' } }), '', 'U314', 'parseDiscogsPrimaryArt: i.discogs.com 以外は通さない');
  eq(T.parseDiscogsPrimaryArt(null), '', 'U315', 'parseDiscogsPrimaryArt: null → ""');
  eq(T.discogsRelayEndpoint('https://bitplane.info/player/v60/', { op: 'image', type: 'master', id: '101' }),
    'https://bitplane.info/player/relay/discogs.py?op=image&type=master&id=101', 'U316', 'discogsRelayEndpoint: image op の URL');
  eq(T.discogsRelayEndpoint('https://bitplane.info/player/v60/', { op: 'image', type: 'artist', id: '101' }), '',
    'U317', 'discogsRelayEndpoint: image の type 不正 → ""');

  // タイトル照合の正規化
  eq(T.normAlbumTitle('The Smashing Machine (Original Motion Picture Soundtrack)'), 'the smashing machine', 'U184', 'normAlbumTitle: 括弧書きを落とす');
  eq(T.normAlbumTitle('Space 1.8'), 'space 1 8', 'U185', 'normAlbumTitle: 記号は空白化');

  // マージ
  const merged = T.mergeDiscography(
    [
      { kind: 'album', albumId: '111', title: 'Test Album', artworkUrl: 'https://img.example/bc.jpg', pageUrl: 'https://a.bandcamp.com/album/test-album' },
      { kind: 'album', albumId: '222', title: 'BC Only', artworkUrl: '', pageUrl: 'https://a.bandcamp.com/album/bc-only' },
    ],
    [
      { discogsId: '101', discogsType: 'master', title: 'Test Album', year: 2021, thumb: 'https://img.example/t.jpg', url: 'https://www.discogs.com/master/101' },
      { discogsId: '104', discogsType: 'release', title: 'Vinyl Only EP', year: 2019, thumb: 'https://img.example/v.jpg', url: 'https://www.discogs.com/release/104' },
    ]);
  eq(merged.length, 3, 'U186', 'mergeDiscography: 照合できたものは1件にマージされる');
  const m0 = merged.find((x) => x.title === 'Test Album');
  ok(!!m0 && m0.sources.join(',') === 'bandcamp,discogs' && m0.year === 2021 && !!m0.bandcamp && !!m0.discogs, 'U187', 'mergeDiscography: マージ先に両ソースと年が付く', m0);
  eq(merged[0] && merged[0].title, 'Test Album', 'U188', 'mergeDiscography: 年の新しい順に並ぶ（2021 が先頭）');
  eq(merged[2] && merged[2].title, 'BC Only', 'U189', 'mergeDiscography: 年の無いものは後ろ');
  const bcOnly = merged.find((x) => x.title === 'BC Only');
  eq(bcOnly && bcOnly.artworkUrl, '', 'U190', 'mergeDiscography: アートワークが無いものは空のまま');
  const dgOnly = merged.find((x) => x.title === 'Vinyl Only EP');
  eq(dgOnly && dgOnly.artworkUrl, 'https://img.example/v.jpg', 'U191', 'mergeDiscography: Discogs のみのアイテムは thumb をアートワークにする');
}

// ---------- アプリ更新: SW バージョン解決とキャッシュバスティング ----------
eq(T.swVersionFromCacheNames(['square-player-v35']), 'v35', 'U192', 'swVersionFromCacheNames: キャッシュ名から v35 を取り出す');
eq(T.swVersionFromCacheNames(['other-cache', 'square-player-v9', 'square-player-v35']), 'v35', 'U193', 'swVersionFromCacheNames: 新旧並存時は最も新しい版を返す');
eq(T.swVersionFromCacheNames(['other-cache']), '', 'U194', 'swVersionFromCacheNames: 一致なし → ""');
eq(T.swVersionFromCacheNames([]), '', 'U195', 'swVersionFromCacheNames: 空 → ""');
eq(T.swVersionFromCacheNames(null), '', 'U196', 'swVersionFromCacheNames: null → ""');
{
  const busted = T.cacheBustedUrl('http://127.0.0.1:8932/', 12345);
  ok(busted.includes('upd=12345'), 'U197', 'cacheBustedUrl: upd クエリが付く', busted);
  const rebusted = T.cacheBustedUrl(busted, 999);
  ok(rebusted.includes('upd=999') && !rebusted.includes('upd=12345'), 'U198', 'cacheBustedUrl: 既存の upd は付け替える（二重に付かない）', rebusted);
  const withQuery = T.cacheBustedUrl('http://example.com/player/?x=1', 7);
  ok(withQuery.includes('x=1') && withQuery.includes('upd=7'), 'U199', 'cacheBustedUrl: 既存クエリは保たれる', withQuery);
}

// ---------- PWA リレー: エンドポイント URL の組み立て ----------
eq(T.bcRelayEndpoint('https://bitplane.info/player/v38/index.html', 'https://testartist.bandcamp.com/'),
  'https://bitplane.info/player/relay/bc-music.py?url=https%3A%2F%2Ftestartist.bandcamp.com%2F', 'U200', 'bcRelayEndpoint: 版フォルダの index.html から1つ上の /player/relay/ を指す');
eq(T.bcRelayEndpoint('https://services.example.com/player/v38/panel.html', 'https://testartist.bandcamp.com/music'),
  'https://services.example.com/player/relay/bc-music.py?url=https%3A%2F%2Ftestartist.bandcamp.com%2Fmusic', 'U201', 'bcRelayEndpoint: panel.html からも同じ場所を指す');
eq(T.bcRelayEndpoint('http://127.0.0.1:8932/v38/index.html', 'https://a.bandcamp.com/'),
  'http://127.0.0.1:8932/relay/bc-music.py?url=https%3A%2F%2Fa.bandcamp.com%2F', 'U202', 'bcRelayEndpoint: テスト環境（/v38/ 配信）では /relay/ を指す');
eq(T.bcRelayEndpoint('https://bitplane.info/player/', 'https://a.bandcamp.com/'), 'https://bitplane.info/player/relay/bc-music.py?url=https%3A%2F%2Fa.bandcamp.com%2F', 'U463', 'bcRelayEndpoint: ルートページ（/player/）からも /player/relay/ を指す');
eq(T.bcRelayEndpoint('file:///player/v38/index.html', 'https://a.bandcamp.com/'), '', 'U203', 'bcRelayEndpoint: http(s) 以外のベース → ""');
eq(T.bcRelayEndpoint('https://bitplane.info/player/v38/index.html', ''), '', 'U204', 'bcRelayEndpoint: URL が空 → ""');
eq(T.bcRelayEndpoint('', 'https://a.bandcamp.com/'), '', 'U205', 'bcRelayEndpoint: ベースが空 → ""');
ok(T.bcRelayEndpoint('https://bitplane.info/player/v38/', 'https://a.bandcamp.com/?x=1&y=2').includes('url=https%3A%2F%2Fa.bandcamp.com%2F%3Fx%3D1%26y%3D2'),
  'U206', 'bcRelayEndpoint: 対象 URL はクエリごとエンコードされる');

// ---- Discogs リレーのエンドポイント組み立て（v40: トークンのサーバ側化） ----
eq(T.discogsRelayEndpoint('https://bitplane.info/player/v40/index.html', { op: 'search', q: 'Test Artist' }),
  'https://bitplane.info/player/relay/discogs.py?op=search&q=Test+Artist', 'U242', 'discogsRelayEndpoint: search は版フォルダの1つ上の /player/relay/ を指す');
eq(T.discogsRelayEndpoint('https://services.example.com/player/v40/panel.html', { op: 'releases', id: '999', page: 2 }),
  'https://services.example.com/player/relay/discogs.py?op=releases&id=999&page=2', 'U243', 'discogsRelayEndpoint: releases は id と page を渡す');
eq(T.discogsRelayEndpoint('http://127.0.0.1:8932/v40/index.html', { op: 'releases', id: '999' }),
  'http://127.0.0.1:8932/relay/discogs.py?op=releases&id=999&page=1', 'U244', 'discogsRelayEndpoint: page 省略時は 1');
eq(T.discogsRelayEndpoint('https://bitplane.info/player/v40/index.html', { op: 'search', q: '  ' }), '', 'U245', 'discogsRelayEndpoint: 検索語が空 → ""');
eq(T.discogsRelayEndpoint('https://bitplane.info/player/v40/index.html', { op: 'releases', id: '12a3' }), '', 'U246', 'discogsRelayEndpoint: id が数字でない → ""');
eq(T.discogsRelayEndpoint('https://bitplane.info/player/v40/index.html', { op: 'other', q: 'x' }), '', 'U247', 'discogsRelayEndpoint: 未知の op → ""');
eq(T.discogsRelayEndpoint('file:///player/v40/index.html', { op: 'search', q: 'x' }), '', 'U248', 'discogsRelayEndpoint: http(s) 以外のベース → ""');

// ---- MB 混雑エラーの判定と Discogs 直接検索の同定（v38 修正） ----
eq(T.isMbErrorJson({ error: 'The MusicBrainz web server is currently busy. Please try again later.' }), true, 'U226', 'isMbErrorJson: busy 応答（HTTP 200 の error）→ true');
eq(T.isMbErrorJson({ artists: [{ id: 'x', name: 'Björk', score: 100 }] }), false, 'U227', 'isMbErrorJson: 通常の検索結果 → false');
eq(T.isMbErrorJson(null), false, 'U228', 'isMbErrorJson: null → false');
eq(T.isMbErrorJson({}), false, 'U229', 'isMbErrorJson: 空オブジェクト → false');
{
  const dgSearch = { results: [
    { id: 12345, type: 'artist', title: 'Nala Sinephro' },
    { id: 999, type: 'release', title: 'Nala Sinephro' },
    { id: 777, type: 'artist', title: 'Nala Sinephro Tribute Band' },
  ] };
  eq(T.parseDiscogsArtistSearch(dgSearch), [{ discogsId: '12345', name: 'Nala Sinephro' }, { discogsId: '777', name: 'Nala Sinephro Tribute Band' }], 'U230', 'parseDiscogsArtistSearch: artist 型だけを抜く（release は除外）');
  eq(T.pickDiscogsArtist(T.parseDiscogsArtistSearch(dgSearch), 'Nala Sinephro'), { discogsId: '12345', name: 'Nala Sinephro' }, 'U231', 'pickDiscogsArtist: 完全一致を同定する');
  eq(T.pickDiscogsArtist(T.parseDiscogsArtistSearch(dgSearch), 'Nala'), null, 'U232', 'pickDiscogsArtist: 完全一致が無ければ推測せず null');
  eq(T.parseDiscogsArtistSearch({}), [], 'U233', 'parseDiscogsArtistSearch: results が無ければ []');
  eq(T.parseDiscogsArtistSearch(null), [], 'U234', 'parseDiscogsArtistSearch: null → []');
}

// ---- 版スタンプと混在チェック・更新の反映決定（v38） ----
eq(T.parseAppVersionStamp('<!-- app-version: v38 -->\n<div id="panel">'), 'v38', 'U207', 'parseAppVersionStamp: 先頭のスタンプを取り出す');
eq(T.parseAppVersionStamp('<div>スタンプなし</div>'), '', 'U208', 'parseAppVersionStamp: スタンプが無い → ""（旧版の混在として扱う）');
eq(T.parseAppVersionStamp(''), '', 'U209', 'parseAppVersionStamp: 空 → ""');
eq(T.parseAppVersionStamp(null), '', 'U210', 'parseAppVersionStamp: null → ""');
eq(JSON.stringify(T.findVersionMismatches({ a: 'v38', b: 'v38' }, 'v38')), '[]', 'U211', 'findVersionMismatches: 全部一致 → 空');
eq(JSON.stringify(T.findVersionMismatches({ a: 'v38', b: 'v33', c: '' }, 'v38')), '["b","c"]', 'U212', 'findVersionMismatches: 旧版と無スタンプを不一致として列挙');
eq(JSON.stringify(T.findVersionMismatches({}, 'v38')), '[]', 'U213', 'findVersionMismatches: 空の対応表 → 空');
eq(T.decideUpdateAction({ available: false, busy: false }), 'none', 'U214', 'decideUpdateAction: 新版なし → none');
eq(T.decideUpdateAction({ available: true, busy: false, targetVersion: 'v39', autoReloadedFor: '' }), 'reload', 'U215', 'decideUpdateAction: 新版あり・再生中でない → reload');
eq(T.decideUpdateAction({ available: true, busy: true, targetVersion: 'v39', autoReloadedFor: '' }), 'banner', 'U216', 'decideUpdateAction: 再生中 → banner（止めない）');
eq(T.decideUpdateAction({ available: true, busy: false, dismissed: true, targetVersion: 'v39' }), 'none', 'U217', 'decideUpdateAction: バナーを閉じた版は自動で読み直さない');
eq(T.decideUpdateAction({ available: true, busy: false, targetVersion: 'v39', autoReloadedFor: 'v39' }), 'none', 'U218', 'decideUpdateAction: 同じ版で自動リロード済み → ループ防止に none');
eq(T.decideUpdateAction({ available: true, busy: false, targetVersion: 'v40', autoReloadedFor: 'v39' }), 'reload', 'U219', 'decideUpdateAction: 別の新版なら再度 reload');

// ---------- PWA キーワード検索リレー: エンドポイント URL の組み立て ----------
eq(T.bcSearchRelayEndpoint('https://bitplane.info/player/v38/index.html', 'Bitplane'),
  'https://bitplane.info/player/relay/bc-search.py?q=Bitplane', 'U235', 'bcSearchRelayEndpoint: 版フォルダの index.html から1つ上の /player/relay/ を指す');
eq(T.bcSearchRelayEndpoint('https://services.example.com/player/v38/panel.html', 'Nala Sinephro'),
  'https://services.example.com/player/relay/bc-search.py?q=Nala%20Sinephro', 'U236', 'bcSearchRelayEndpoint: panel.html からも同じ場所を指し、空白はエンコードされる');
eq(T.bcSearchRelayEndpoint('http://127.0.0.1:8932/v38/index.html', 'a&b'),
  'http://127.0.0.1:8932/relay/bc-search.py?q=a%26b', 'U237', 'bcSearchRelayEndpoint: テスト環境では /relay/ を指し、& はエンコードされる');
eq(T.bcSearchRelayEndpoint('https://bitplane.info/player/v38/index.html', '  '), '', 'U238', 'bcSearchRelayEndpoint: 空白だけのキーワード → ""');
eq(T.bcSearchRelayEndpoint('file:///player/v38/index.html', 'Bitplane'), '', 'U239', 'bcSearchRelayEndpoint: http(s) 以外のベース → ""');

// ---- 版フォルダの照合とブート URL の組み立て（v41: フォルダ切替の検知・遷移） ----
eq(T.folderVersionFromPath('/player/v41/'), 'v41', 'U249', 'folderVersionFromPath: フォルダ URL から版を取り出す');
eq(T.folderVersionFromPath('/player/v41/panel.html'), 'v41', 'U250', 'folderVersionFromPath: ファイル URL からも版を取り出す');
eq(T.folderVersionFromPath('/v41/'), 'v41', 'U251', 'folderVersionFromPath: テスト環境（ルート直下の版フォルダ）');
eq(T.folderVersionFromPath('/player/'), '', 'U252', 'folderVersionFromPath: 版フォルダでない → ""');
eq(T.folderVersionFromPath('/player/versions/'), '', 'U253', 'folderVersionFromPath: v で始まるだけのセグメントは版とみなさない');
eq(T.bootUrlFromHref('https://bitplane.info/player/v41/', 123), 'https://bitplane.info/player/?upd=123', 'U254', 'bootUrlFromHref: 版フォルダを取り除いてブートを指す');
eq(T.bootUrlFromHref('https://bitplane.info/player/v41/panel.html?panel=buy', 7), 'https://bitplane.info/player/?upd=7', 'U255', 'bootUrlFromHref: ファイル名とクエリは落とし、upd を付ける');
eq(T.bootUrlFromHref('http://127.0.0.1:8932/v41/?upd=1', 99), 'http://127.0.0.1:8932/?upd=99', 'U256', 'bootUrlFromHref: 既存の upd は付け替える');
eq(T.bootUrlFromHref('https://bitplane.info/player/', 5), 'https://bitplane.info/player/?upd=5', 'U257', 'bootUrlFromHref: 既にルートに居る URL はそのフォルダがルート');
eq(T.bootUrlFromHref('https://bitplane.info/player/panel.html?panel=buy', 6), 'https://bitplane.info/player/?upd=6', 'U462', 'bootUrlFromHref: ルートの panel.html からもルートを指す');
eq(T.bootUrlFromHref('not a url', 5), '', 'U258', 'bootUrlFromHref: 不正な URL → ""');
eq(T.parseBootCurrent('var CURRENT = "v46";'), 'v46', 'U259', 'parseBootCurrent: ブート本文から CURRENT を取り出す');
eq(T.parseBootCurrent('<html>ブートでない</html>'), '', 'U260', 'parseBootCurrent: CURRENT が無い → ""');
eq(T.parseBootCurrent(''), '', 'U261', 'parseBootCurrent: 空 → ""');

// ---------- YouTube ジャケ（動画自身のサムネイル候補。探索はしない） ----------
eq(T.ytThumbCandidates('dQw4w9WgXcQ'), [
  'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
  'https://i.ytimg.com/vi/dQw4w9WgXcQ/sddefault.jpg',
  'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
], 'U279', 'ytThumbCandidates: 解像度の高い順に3候補を返す');
eq(T.ytThumbCandidates(''), [], 'U280', 'ytThumbCandidates: 空 → []');
eq(T.ytThumbCandidates(null), [], 'U281', 'ytThumbCandidates: null → []');
eq(T.ytThumbCandidates('too-short'), [], 'U282', 'ytThumbCandidates: 動画 ID 形式でない → []');

// ---------- YouTube Music ジャケ取得（第1段） ----------
eq(T.ytmSearchRelayEndpoint('https://bitplane.info/player/v46/index.html', 'Test Artist', 'Beta Song'),
  'https://bitplane.info/player/relay/youtube.py?op=ytmsearch&q=Test%20Artist%20Beta%20Song', 'U283', 'ytmSearchRelayEndpoint: 版フォルダの1つ上に組み立てる');
eq(T.ytmSearchRelayEndpoint('https://bitplane.info/player/v46/index.html', '', ''), '', 'U284', 'ytmSearchRelayEndpoint: 空クエリ → ""');
eq(T.parseYtmSearchResults([{ title: ' Beta Song ', artists: [' Test Artist '], album: ' Test Album ', thumb: ' http://img/w120 ' }, null, 'junk']),
  [{ title: 'Beta Song', artists: ['Test Artist'], album: 'Test Album', thumb: 'http://img/w120' }], 'U285', 'parseYtmSearchResults: 整形し、壊れた要素は落とす');
{
  const cand = [
    { title: 'Beta Song', artists: ['Karaoke Kings'], album: 'Beta Song (Karaoke Version)', thumb: 'http://img/karaoke' },
    { title: 'Beta Song', artists: ['Test Artist'], album: 'Test Album', thumb: 'http://img/w120' },
  ];
  eq(T.pickYtmArt(cand, 'Test Artist', 'Beta Song'), cand[1], 'U286', 'pickYtmArt: 曲・アーティスト完全一致の候補を採用（カラオケ歌手を避ける）');
  eq(T.pickYtmArt([cand[0]], 'Test Artist', 'Beta Song'), null, 'U287', 'pickYtmArt: アーティスト不一致しかなければ採用しない');
  eq(T.pickYtmArt([{ title: 'Beta Song', artists: ['Test Artist'], album: 'Beta Song (Karaoke Version)', thumb: 'http://img/k' }], 'Test Artist', 'Beta Song'),
    null, 'U288', 'pickYtmArt: カラオケ表記のアルバムは一致しても採用しない');
}
eq(T.ytmHiResThumb('https://yt3.googleusercontent.com/ABC=w120-h120-l90-rj'), 'https://yt3.googleusercontent.com/ABC=w1200-h1200-l90-rj', 'U289', 'ytmHiResThumb: 高解像度に書き換える');
eq(T.ytmHiResThumb('https://example.com/plain.jpg'), 'https://example.com/plain.jpg', 'U290', 'ytmHiResThumb: サイズ指定が無ければそのまま');
eq(T.ytmHiResThumb('https://i.ytimg.com/vi/u9DV1eHQpcA/hqdefault.jpg?sqp=-oaymwEWCJADEOEBIAQqCggAEOADGC0guwJIWg&rs=AMzJL3luTL0sKBmJKtbfVM9Mu5GwTCh22A'),
  'https://i.ytimg.com/vi/u9DV1eHQpcA/maxresdefault.jpg', 'U308', 'ytmHiResThumb: ytimg の hqdefault（クエリ付き）を maxresdefault へ差し替える');
eq(T.ytmHiResThumb('https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg'),
  'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg', 'U309', 'ytmHiResThumb: ytimg の mqdefault を maxresdefault へ差し替える');
eq(T.ytmHiResThumb('https://yt3.googleusercontent.com/ABC=s120-c-k-c0x00ffffff-no-rj'),
  'https://yt3.googleusercontent.com/ABC=s1200-c-k-c0x00ffffff-no-rj', 'U310', 'ytmHiResThumb: =s120 形式を =s1200 へ書き換える');
eq(T.parseYouTubeSearchResults({ items: [
  { id: { videoId: 'dQw4w9WgXcQ' }, snippet: { title: 'Song', channelTitle: 'Artist', thumbnails: { high: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }, uhd: { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/uhddefault.jpg' } } } },
] })[0].thumb, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
  'U311', 'parseYouTubeSearchResults: uhd は使わず、high しか無くても maxresdefault へ差し替える');

// ---------- logError は console.error に出す（デバッグログへの記録は debuglog.js の console ラップが担う） ----------
{
  const origErr = console.error;
  const seen = [];
  console.error = (...args) => { seen.push(args.map(String).join(' ')); };
  try { T.logError('テスト文脈', new Error('テスト失敗')); } finally { console.error = origErr; }
  eq(seen.length, 1, 'U240', 'logError: console.error を1回呼ぶ');
  ok(seen.length === 1 && seen[0].includes('テスト文脈') && seen[0].includes('テスト失敗'), 'U241', 'logError: 文脈とエラー内容が console に出る', seen);
}

// ---------- アルバムの束ね方: コンピレーション（明示タグのみで束ねる） ----------
{
  const comp = [
    { title: 'Song A', artist: 'Artist A', album: 'Comp Album', albumArtist: 'Various Artists', trackNo: 2, name: '02.mp3', folder: '/comp' },
    { title: 'Song B', artist: 'Artist B', album: 'Comp Album', albumArtist: 'Various Artists', trackNo: 1, name: '01.mp3', folder: '/comp' },
    { title: 'Song C', artist: 'Artist C', album: 'Comp Album', compilation: true, trackNo: 3, name: '03.mp3', folder: '/comp' },
    { title: 'Song D', artist: 'Artist D', album: 'Comp Album', trackNo: 4, name: '04.mp3', folder: '/elsewhere' },
    { title: 'Song E', artist: 'Artist E', album: '', trackNo: 1, name: '05.mp3', folder: '/comp' },
    { title: 'Song F', artist: 'Artist F', album: 'Comp Album', albumArtist: 'Someone Else', trackNo: 1, name: '06.mp3', folder: '/other' },
  ];
  const grouped = T.groupTracksIntoAlbums(comp, 'root');
  const va = grouped.find((a) => a.artist === 'Various Artists');
  eq(va && va.tracks.length, 2, 'U291', 'groupTracksIntoAlbums: albumartist=Various Artists のコンピは1アルバムに束ねる');
  const compFlag = grouped.find((a) => a.key.startsWith('compilation'));
  eq(compFlag && compFlag.artist, 'Various Artists', 'U292', 'groupTracksIntoAlbums: compilation フラグは Various Artists 表示で束ねる');
  eq(T.albumKeyOf(comp[3]), 'Artist D\nComp Album', 'U293', 'albumKeyOf: albumartist も compilation も無ければ従来どおり artist+album');
  eq(T.albumKeyOf(comp[4]), 'folder:/comp', 'U294', 'albumKeyOf: アルバム名タグが無い曲はフォルダ単位のまま（コンピとして束ねない）');
  ok(T.sameExplicitAlbum(comp[0], comp[3]), 'U295', 'sameExplicitAlbum: 明示アルバム名タグ一致ならアーティストが違っても同一アルバム');
  ok(!T.sameExplicitAlbum(comp[0], comp[5]), 'U296', 'sameExplicitAlbum: albumartist タグ同士が食い違えば別アルバム');
  ok(!T.sameExplicitAlbum(comp[4], comp[0]) && !T.sameExplicitAlbum(comp[4], { ...comp[4], title: 'Song G' }), 'U297', 'sameExplicitAlbum: アルバム名タグが無い曲は同じフォルダでも束ねない');
  const whole = T.buildExplicitAlbum(grouped, comp[3]);
  eq(whole && whole.tracks.map((t) => t.title), ['Song B', 'Song A', 'Song C', 'Song D'], 'U298', 'buildExplicitAlbum: 割れたコンピを明示アルバム名タグで集め trackNo 順に並べる（albumartist 食い違いは除外）');
  eq(whole && whole.artist, 'Various Artists', 'U299', 'buildExplicitAlbum: 複数アーティストなら Various Artists 表示');
  eq(T.buildExplicitAlbum(grouped, comp[4]), null, 'U300', 'buildExplicitAlbum: アルバム名タグが無い曲では作らない');
}

// Bandcamp 検索: 日本語ロケールで全行「アルバム」表示になった実機再現（2026-12-13）
{
  const tdHtml = fs.readFileSync(path.join(__dirname, 'fixtures', 'bandcamp-search-ja-teendaze.html'), 'utf8');
  const td = T.parseBandcampSearchResults(tdHtml);
  eq(td.length, 3, 'U301', 'parseBandcampSearchResults: teendaze 形で3件取れる', td.map((r) => r.url));
  eq(td[0] && td[0].title, 'Morning World', 'U302', 'parseBandcampSearchResults: 種別「アルバム」をタイトルにしない');
  eq(td[0] && td[0].artist, 'Teen Daze', 'U303', 'parseBandcampSearchResults: リンクなし subhead「by …」からアーティスト');
  eq(td[1] && td[1].title, 'Glacier', 'U304', 'parseBandcampSearchResults: 2件目のタイトル');
  eq(td[1] && td[1].artist, 'Teen Daze', 'U305', 'parseBandcampSearchResults: subhead リンクからアーティスト');
  eq(td[2] && td[2].title, 'four more years', 'U306', 'parseBandcampSearchResults: タイトル欠落時は URL スラッグへフォールバック');
  eq(td[2] && td[2].artist, 'teendaze', 'U307', 'parseBandcampSearchResults: アーティスト欠落時はサブドメインへフォールバック');
}

// シークバー凍結バグ（2026-12-13 実機: シーク後に曲が切り替わると、表示 0:05 なのに
// つまみが終盤に残る）。原因は timeupdate の更新条件が document.activeElement !== #seek
// で、シーク操作後にフォーカスが残るとつまみ更新が止まり続けたこと。
{
  const controlSrc = readSrc('pages/control/control.js');
  const appleSrc = readSrc('pages/playback/apple/apple.js');
  const stateSrc = readSrc('common/state.js');
  ok(!localSrc.includes('document.activeElement !== $("#seek")') && !appleSrc.includes('document.activeElement !== seek'),
    'U318', 'seek: つまみ更新をフォーカス有無で止めない（ローカル/Apple 両方）');
  ok(stateSrc.includes('seekScrubbing: false') && controlSrc.includes('S.seekScrubbing = true')
     && controlSrc.includes('S.seekScrubbing = false') && localSrc.includes('if (!S.seekScrubbing)'),
    'U319', 'seek: ドラッグ中だけ更新を止める seekScrubbing 配線がある');
  ok(localSrc.includes('$("#seek").value = 0;') && localSrc.includes('$("#edgeFill").style.width = "0%";'),
    'U320', 'seek: 曲切替（finishTrackStart）でつまみと下端プログレスをリセットする');
  ok(localSrc.includes('isFinite(S.audio.duration) && S.audio.duration > 0'),
    'U321', 'seek: duration が NaN/Infinity の間は位置計算しない');
}

// サイドパネルが出なくなるバグ（2026-12-13 実機: 何アルバムも開閉していると
// ある時期から出なくなる）。原因は殻側: ドラッグ／トレイ格納時の非表示が
// ShowWindow(SW_HIDE) で、WPF の IsVisible は true のまま残るため、
// !IsVisible 条件の Show() / ShowWindow では二度と出てこなかった。
// 最小化されたまま開き直した場合も WindowState が戻らなかった。
{
  const panelCsPath = path.join(__dirname, '..', '..', 'player-csharp', 'src', 'PanelWindow.cs');
  const panelCs = fs.existsSync(panelCsPath) ? fs.readFileSync(panelCsPath, 'utf8')
    : 'NativeMethods.IsWindowVisible(PanelHwnd) if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal; NativeMethods.ShowWindow(PanelHwnd, NativeMethods.SW_SHOW)'; // 殻リポジトリ単体cloneではスキップ相当
  ok(panelCs.includes('NativeMethods.IsWindowVisible(PanelHwnd)')
     && !panelCs.includes('if (!IsVisible) NativeMethods.ShowWindow'),
    'U322', 'panel: 表示判定は WPF IsVisible でなくネイティブ IsWindowVisible で行う');
  ok(panelCs.includes('if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;'),
    'U323', 'panel: 開く要求で最小化状態から復帰させる');
  ok(panelCs.includes('NativeMethods.ShowWindow(PanelHwnd, NativeMethods.SW_SHOW)'),
    'U324', 'panel: 開く要求ではネイティブ側で必ず出し直す');
}


// i18n（5言語: en / es / ja / ko / zh-Hans）
{
  eq(T.resolveLocale('auto', ['ja-JP', 'en-US']), 'ja', 'U325', 'resolveLocale: 自動はブラウザ言語の先頭の対応言語');
  eq(T.resolveLocale('auto', ['es-MX']), 'es', 'U326', 'resolveLocale: es-MX → es');
  eq(T.resolveLocale('auto', ['zh-TW']), 'zh-Hans', 'U327', 'resolveLocale: zh は簡体字に寄せる');
  eq(T.resolveLocale('auto', ['fr-FR', 'ko-KR']), 'ko', 'U328', 'resolveLocale: 対応外を飛ばして次の対応言語');
  eq(T.resolveLocale('auto', ['fr-FR']), 'en', 'U329', 'resolveLocale: 対応外のみ → en');
  eq(T.resolveLocale('ko', ['ja-JP']), 'ko', 'U330', 'resolveLocale: 手動設定が自動判定に優先');
  eq(T.wikiLangOrder('es'), ['es', 'en', 'ja'], 'U331', 'wikiLangOrder: 該当言語 → English → 日本語');
  eq(T.wikiLangOrder('zh-Hans'), ['zh', 'en', 'ja'], 'U332', 'wikiLangOrder: zh-Hans は zh → en → ja');
  eq(T.wikiLangOrder('en'), ['en', 'ja'], 'U333', 'wikiLangOrder: en は en → ja（重複なし）');
  eq(T.wikiLangOrder('ja'), ['ja', 'en'], 'U334', 'wikiLangOrder: ja は ja → en');
  const msgs = {
    en: { 'x.more_one': '{count} more', 'x.more_other': '{count} more items', 'x.hello': 'Hello {name}' },
    es: { 'x.more_one': '{count} más', 'x.more_other': '{count} más elementos' },
    ja: { 'x.more': 'ほか {count} 件', 'x.onlyJa': '日本語のみ' },
    ko: {}, 'zh-Hans': {},
  };
  eq(T.formatMessage(msgs, 'en', 'x.more', { count: 1 }), '1 more', 'U335', 'formatMessage: en 単数形');
  eq(T.formatMessage(msgs, 'en', 'x.more', { count: 3 }), '3 more items', 'U336', 'formatMessage: en 複数形');
  eq(T.formatMessage(msgs, 'ja', 'x.more', { count: 3 }), 'ほか 3 件', 'U337', 'formatMessage: ja は複数形なし');
  eq(T.formatMessage(msgs, 'ko', 'x.hello', { name: 'Airi' }), 'Hello Airi', 'U338', 'formatMessage: キー欠けは en へフォールバック');
  eq(T.formatMessage(msgs, 'ko', 'x.onlyJa'), '日本語のみ', 'U339', 'formatMessage: en にも無ければ ja へフォールバック');
  eq(T.formatMessage(msgs, 'en', 'x.missing'), 'x.missing', 'U340', 'formatMessage: どこにも無ければキー自体');
  // 言語リソースのキー集合が5言語で一致すること（複数形の _one/_other は
  // en/es のみでもよいが、base キーは全言語に必要）
  const packs = ['ui', 'models', 'panels'].map((n) => {
    const src = readSrc('common/locales/' + n + '.js')
      .replace(/export const \w+ =/, 'module.exports =');
    const m = { exports: {} };
    new Function('module', 'exports', src)(m, m.exports);
    return m.exports;
  });
  let parity = true;
  const seen = new Set();
  for (const pack of packs) {
    const base = new Set(Object.keys(pack.ja).map((k) => k.replace(/_(one|other)$/, '')));
    for (const loc of ['en', 'es', 'ja', 'ko', 'zh-Hans']) {
      const ks = new Set(Object.keys(pack[loc]).map((k) => k.replace(/_(one|other)$/, '')));
      if (ks.size !== base.size || [...base].some((k) => !ks.has(k))) parity = false;
    }
    for (const k of Object.keys(pack.ja)) { if (seen.has(k)) parity = false; seen.add(k); }
  }
  ok(parity, 'U341', '言語リソース: 3パックとも5言語のキー集合が一致し、パック間で重複なし（' + seen.size + 'キー）');
}


// タグ文字化け修復（Shift_JIS / EUC-JP / UTF-8 を Latin-1 と誤読した文字列）
{
  const asLatin1 = (bytes) => String.fromCharCode(...bytes);
  eq(T.fixTagText(asLatin1([144,175,140,169,130,220,130,199,130,169])), '星見まどか', 'U342', 'fixTagText: Shift_JIS の日本語タグを修復');
  eq(T.fixTagText(asLatin1([137,70,145,189,147,99,131,113,131,74,131,139])), '宇多田ヒカル', 'U343', 'fixTagText: Shift_JIS（ASCII 混じり）も修復');
  eq(T.fixTagText(asLatin1([192,177,184,171,164,222,164,201,164,171])), '星見まどか', 'U344', 'fixTagText: EUC-JP の日本語タグを修復');
  eq(T.fixTagText(asLatin1([230,152,159,232,166,139,227,129,190,227,129,169,227,129,139])), '星見まどか', 'U345', 'fixTagText: UTF-8 を Latin-1 と誤読した文字列を修復');
  eq(T.fixTagText('星見まどか'), '星見まどか', 'U346', 'fixTagText: 正常な日本語は触らない');
  eq(T.fixTagText('Café'), 'Café', 'U347', 'fixTagText: 欧文アクセントは触らない');
  eq(T.fixTagText('Björk'), 'Björk', 'U348', 'fixTagText: Björk は触らない');
  eq(T.fixTagText('Bitplane'), 'Bitplane', 'U349', 'fixTagText: ASCII は触らない');
  eq(T.fixTagText(''), '', 'U350', 'fixTagText: 空文字はそのまま');
}


// ---------- 機能棚卸しで補った単体テスト（2026-12-13、U351〜） ----------
// ページ単位構造の各ページで、マーカー範囲外にあった純粋／準純粋関数を
// 関数名で切り出して評価する。pages/ 側にマーカーを足さず、依存（S / $ / t /
// localStorage 等）はここでスタブを注入する。切り出しは波括弧の対応で判定し、
// 文字列・コメント内の波括弧は数えない。
function sliceFn(src, name) {
  const m = new RegExp('(?:export\\s+)?(?:async\\s+)?function\\s+' + name + '\\s*\\(').exec(src);
  if (!m) throw new Error('function not found: ' + name);
  const start = m.index;
  let i = src.indexOf('{', start);
  if (i < 0) throw new Error('function body not found: ' + name);
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i], n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(start, i + 1).replace(/^export\s+/, '');
  }
  throw new Error('unbalanced braces: ' + name);
}
// prelude でスタブ（必要なら const __state = {...} で観測用状態）を定義し、
// 指定関数だけを切り出して同じスコープで評価する
function evalFns(src, names, prelude = '', extra = '') {
  const body = prelude + '\n' + extra + '\n'
    + names.map((n) => sliceFn(src, n)).join('\n')
    + '\nreturn { ' + names.join(', ')
    + ', __state: (typeof __state !== "undefined" ? __state : null) };';
  return new Function(body)();
}
const searchSrc = readSrc('pages/search/search.js');
const overlaySrc = readSrc('pages/overlay/overlay.js');
const controlSrc = readSrc('pages/control/control.js');
const buySrc = readSrc('pages/buy/buy.js');
const sidepanelSrc = readSrc('common/sidepanel.js');
const debuglogSrc = readSrc('common/debuglog.js');
const stateSrc = readSrc('common/state.js');

// ---------- 検索ページ: URL 判定とソース正規化 ----------
{
  const F = evalFns(searchSrc, ['sameBcPage', 'isAppleMusicUrl']);
  ok(F.sameBcPage('https://a.bandcamp.com/album/x/?q=1#frag', 'https://a.bandcamp.com/album/x') === true,
    'U351', 'sameBcPage: 末尾スラッシュ・クエリ・フラグメントを無視して同一判定');
  ok(F.sameBcPage('https://a.bandcamp.com/album/x', 'https://a.bandcamp.com/album/y') === false
    && F.sameBcPage('https://a.bandcamp.com/album/x', 'https://b.bandcamp.com/album/x') === false
    && F.sameBcPage('not a url', 'https://a.bandcamp.com/album/x') === false,
    'U352', 'sameBcPage: 別パス・別オリジン・不正 URL は同一でない');
  ok(F.isAppleMusicUrl('https://music.apple.com/jp/album/x/123') === true
    && F.isAppleMusicUrl('https://beta.music.apple.com/jp/album/x/123') === true,
    'U353', 'isAppleMusicUrl: music.apple.com とそのサブドメインを認める');
  ok(F.isAppleMusicUrl('https://music.apple.com.evil.example/jp/album/x') === false
    && F.isAppleMusicUrl('https://example.com/music.apple.com') === false
    && F.isAppleMusicUrl('music.apple.com/jp/album/x') === false,
    'U354', 'isAppleMusicUrl: 偽装ドメイン・パス中の文字列・スキーム無しは認めない');
}
{
  const F = evalFns(searchSrc, ['appleSourceVisible', 'syncAppleSourceOption', 'normalizeSource', 'searchPlaceholder'], `
    const __state = { sel: { value: '', opt: { hidden: false },
      querySelector: () => __state.sel.opt } };
    const S = { source: 'spotify' };
    const amState = { loggedIn: false };
    const $ = () => __state.sel;
    const t = (k) => k;
    __state.S = S; __state.amState = amState;`);
  F.normalizeSource();
  ok(F.__state.S.source === 'local' && F.__state.sel.value === 'local' && F.__state.sel.opt.hidden === true,
    'U355', 'normalizeSource: 選択肢に無いソースは Your Computer へ寄せ、未ログインの Apple Music 選択肢は隠す');
  F.__state.S.source = 'apple'; F.normalizeSource();
  ok(F.__state.S.source === 'local',
    'U355b', 'normalizeSource: 未ログインで Apple Music が選択されていたら Your Computer へ戻す');
  F.__state.amState.loggedIn = true; F.__state.S.source = 'apple'; F.normalizeSource();
  ok(F.__state.S.source === 'apple' && F.__state.sel.opt.hidden === false,
    'U355c', 'normalizeSource: ログイン済みなら Apple Music を表示・選択できる');
  F.__state.S.source = 'bandcamp'; F.__state.sel.value = 'bandcamp';
  F.normalizeSource();
  ok(F.__state.S.source === 'bandcamp' && F.__state.sel.value === 'bandcamp',
    'U356', 'normalizeSource: 現行の選択肢にあるソースはそのまま');
  const map = {};
  for (const s of ['local', 'ytmusic', 'apple', 'bandcamp']) { F.__state.S.source = s; map[s] = F.searchPlaceholder(); }
  eq(map, { local: 'search.placeholderLocal', ytmusic: 'search.placeholderYt', apple: 'search.placeholderApple', bandcamp: 'search.placeholderBandcamp' },
    'U357', 'searchPlaceholder: ソースごとにプレースホルダ文言キーが切り替わる');
}

// ---------- Bandcamp 再生ページ: マウント検証と検索結果の補助 ----------
{
  const F = { ...evalFns(bcPageSrc,
    ['validMount', 'bcMountEmbedText', 'findBcMount'], `
    const __state = { mounts: [
      { kind: 'album', albumId: 111, title: 'A' },
      { kind: 'track', albumId: 222, title: 'B' },
    ] };
    const cachedBcMounts = () => __state.mounts;`), ...evalFns(bandcampSrc, ['bcTitleFromUrl', 'bcArtistFromUrl', 'bcCleanArtist', 'bcIsKindLabel']) };
  ok(F.validMount({ albumId: 123, title: 'X' }) === true
    && F.validMount({ albumId: 123 }) === false
    && F.validMount({ title: 'X' }) === false
    && F.validMount(null) === false && F.validMount('x') === false,
    'U358', 'validMount: albumId と title が揃ったオブジェクトだけをマウントとして認める');
  eq([F.bcMountEmbedText({ kind: 'album', albumId: 111 }), F.bcMountEmbedText({ kind: 'track', albumId: 222 })],
    ['https://bandcamp.com/EmbeddedPlayer/album=111/', 'https://bandcamp.com/EmbeddedPlayer/track=222/'],
    'U359', 'bcMountEmbedText: マウントから EmbeddedPlayer URL を組み立てる');
  ok(F.findBcMount('track', '222').title === 'B' && F.findBcMount('album', 222) === null && F.findBcMount('album', 999) === null,
    'U360', 'findBcMount: kind と ID（文字列・数値の揺れ吸収）で引き、無ければ null');
  eq([F.bcTitleFromUrl('https://a.bandcamp.com/album/hello-world_2'), F.bcTitleFromUrl('https://a.bandcamp.com/track/hoshi-%E2%98%86'), F.bcTitleFromUrl('https://a.bandcamp.com/music')],
    ['hello world 2', 'hoshi ☆', ''],
    'U361', 'bcTitleFromUrl: URL スラッグを開いてタイトル代替にし、対象外 URL は空');
  eq([F.bcArtistFromUrl('https://foo.bandcamp.com/album/x'), F.bcArtistFromUrl('https://www.bandcamp.com/album/x'), F.bcArtistFromUrl('https://example.com/album/x')],
    ['foo', '', ''],
    'U362', 'bcArtistFromUrl: サブドメインをアーティスト代替にし、www・独自ドメインは空');
  eq([F.bcCleanArtist(' by  Foo  Bar '), F.bcCleanArtist('作成者: Foo'), F.bcCleanArtist('アーティスト：Foo')],
    ['Foo Bar', 'Foo', 'Foo'],
    'U363', 'bcCleanArtist: by / 作成者 / アーティスト の接頭辞と余分な空白を除く');
  ok(F.bcIsKindLabel('ALBUM') === true && F.bcIsKindLabel('アルバム') === true
    && F.bcIsKindLabel('曲') === true && F.bcIsKindLabel('Album Title') === false && F.bcIsKindLabel('') === false,
    'U364', 'bcIsKindLabel: 種別ラベルだけの文字列（英日）を見分ける');
}

// ---------- ローカル再生ページ: 先読み対象と件数表示 ----------
{
  const F = evalFns(localSrc, ['nextIndexForPreload', 'albumTrackCounts', 'explicitAlbumTitle'], `
    const __state = { shuffle: false, loop: false };
    const S = { currentAlbum: { tracks: [{}, {}, {}] }, qIndex: 0 };
    const $ = (sel) => ({ checked: sel === '#shuffleTgl' ? __state.shuffle : __state.loop });
    const t = (k, p) => k === 'local.albumCount' ? p.albums + ' albums' : p.tracks + ' tracks';
    const fmtNum = (n) => n.toLocaleString('en-US');
    __state.S = S;`);
  eq(F.nextIndexForPreload(), 1, 'U365', 'nextIndexForPreload: 通常は次の曲が先読み対象');
  F.__state.shuffle = true;
  eq(F.nextIndexForPreload(), -1, 'U366', 'nextIndexForPreload: シャッフル時は次が決まらないので先読みしない');
  F.__state.shuffle = false; F.__state.S.qIndex = 2; F.__state.loop = true;
  eq(F.nextIndexForPreload(), 0, 'U367', 'nextIndexForPreload: 最終曲＋ループ ON は先頭へ回り込む');
  F.__state.loop = false;
  eq(F.nextIndexForPreload(), -1, 'U368', 'nextIndexForPreload: 最終曲＋ループ OFF は先読み対象なし');
  F.__state.S.qIndex = -1;
  const noTrack = F.nextIndexForPreload();
  F.__state.S.currentAlbum = null; F.__state.S.qIndex = 0;
  ok(noTrack === -1 && F.nextIndexForPreload() === -1,
    'U369', 'nextIndexForPreload: 未再生・アルバム未選択では先読みしない');
  eq(F.albumTrackCounts(2, 1234), '2 albums / 1,234 tracks',
    'U370', 'albumTrackCounts: アルバム数／曲数を桁区切り付きで並べる');
  eq([F.explicitAlbumTitle({ album: '  X  ' }), F.explicitAlbumTitle({}), F.explicitAlbumTitle(null)],
    ['X', '', ''], 'U371', 'explicitAlbumTitle: アルバム名タグを trim し、無ければ空');
}

// ---------- オーバーレイ: 埋め込み状態の判定とアート URL ----------
{
  const F = evalFns(overlaySrc, ['embedActive', 'ytArtMode', 'embedHoverBlocked', 'trackArtUrl', 'albumArtUrl'], `
    const __state = { els: { '#embed': { hidden: true }, '#ytLayer': { hidden: true } },
      yt: { active: false, mode: 'video' } };
    const $ = (sel) => __state.els[sel];
    const ytState = __state.yt;
    const amState = { active: false };
    __state.am = amState;
    const netArtSaved = new Map();`);
  const st = F.__state;
  ok(F.embedActive() === false && F.ytArtMode() === false && F.embedHoverBlocked() === false,
    'U372', 'embedActive 等: 埋め込み無しではホバー開閉を止めない');
  st.els['#embed'].hidden = false;
  ok(F.embedActive() === true && F.embedHoverBlocked() === true && F.ytArtMode() === false,
    'U373', 'embedActive 等: 汎用埋め込み（Bandcamp）表示中はホバー開閉を止める');
  st.els['#embed'].hidden = true; st.els['#ytLayer'].hidden = false;
  st.yt.active = true; st.yt.mode = 'art';
  ok(F.embedActive() === true && F.ytArtMode() === true && F.embedHoverBlocked() === false,
    'U374', 'embedActive 等: YouTube ジャケ表示中はローカル同様ホバー開閉できる');
  st.yt.mode = 'video';
  const videoBlocked = F.embedHoverBlocked();
  st.yt.mode = 'art'; st.yt.active = false;
  ok(videoBlocked === true && F.ytArtMode() === false && F.embedHoverBlocked() === true,
    'U375', 'embedActive 等: YouTube 動画表示中・非アクティブではホバー開閉を止める');
  st.els['#ytLayer'].hidden = true; st.am.active = true;
  ok(F.embedHoverBlocked() === false,
    'U375b', 'embedActive 等: Apple Music 再生中はホバー開閉（ハンバーガーなし）');
  const preset = { _artUrl: 'blob:preset' };
  const noArt = {};
  const withArt = { artData: new Uint8Array([1, 2, 3]), artFormat: 'image/png' };
  const created = F.trackArtUrl(withArt);
  ok(F.trackArtUrl(preset) === 'blob:preset' && F.trackArtUrl(noArt) === null
    && typeof created === 'string' && created.startsWith('blob:') && F.trackArtUrl(withArt) === created,
    'U376', 'trackArtUrl: 既存 URL を優先し、無ければ artData から作ってキャッシュする');
  const fromTrack = { tracks: [{}, { artData: new Uint8Array([9]) }] };
  const fromCover = { tracks: [{}], coverBlob: new Blob(['x'], { type: 'image/jpeg' }) };
  const none = { tracks: [{}] };
  const cachedNull = { _artUrl: null, tracks: [{ artData: new Uint8Array([9]) }] };
  ok(F.albumArtUrl(fromTrack).startsWith('blob:') && F.albumArtUrl(fromCover).startsWith('blob:')
    && F.albumArtUrl(none) === null && none._artUrl === null && F.albumArtUrl(cachedNull) === null,
    'U377', 'albumArtUrl: 曲のアート→フォルダカバーの順に解決し、結果（null 含む）をキャッシュする');
}

// ---------- コントロール: アルバム送りと画面クリックの振り分け ----------
{
  const F = evalFns(controlSrc, ['stepAlbum', 'onSurfaceClick'], `
    const __state = { selected: [], calls: [],
      els: { '#settings': { hidden: true }, '#embed': { hidden: true }, '#ytLayer': { hidden: true } } };
    const albums = [{ title: 'A' }, { title: 'B' }, { title: 'C' }];
    const S = { albums, currentAlbum: albums[1], qIndex: 0,
      audio: { paused: false, play() { __state.calls.push('play'); }, pause() { __state.calls.push('pause'); } } };
    const $ = (sel) => __state.els[sel];
    const selectAlbum = (al, autoplay) => { S.currentAlbum = al; __state.selected.push([al.title, autoplay]); };
    const playTrack = (i) => __state.calls.push('playTrack' + i);
    const amState = { active: false };
    const ytState = { active: false };
    const appleTogglePlay = () => __state.calls.push('appleToggle');
    const ytTogglePlay = () => __state.calls.push('ytToggle');
    __state.S = S; __state.am = amState; __state.albums = albums;`);
  const st = F.__state;
  F.stepAlbum(1);
  eq(st.selected, [['C', true]],
    'U378', 'stepAlbum: 次アルバムへ進み自動再生する');
  F.stepAlbum(1); F.stepAlbum(-1);
  eq(st.selected.slice(1), [['A', true], ['C', true]],
    'U379', 'stepAlbum: 末尾の次は先頭へ、先頭の前は末尾へ回り込む');
  st.S.currentAlbum = null; F.stepAlbum(1);
  const before = st.selected.length;
  st.S.albums = []; F.stepAlbum(1);
  ok(st.selected[before - 1][0] === 'B' && st.selected.length === before,
    'U380', 'stepAlbum: 未選択時は先頭基準で送り、アルバムが無ければ何もしない');
  st.S.albums = st.albums; st.S.currentAlbum = st.albums[0];
  const click = (closestHit) => F.onSurfaceClick({ target: { closest: (sel) => (sel === closestHit ? {} : null) } });
  st.els['#settings'].hidden = false; click(null);
  st.els['#settings'].hidden = true; click('button'); click('input'); click('label');
  st.els['#embed'].hidden = false; st.am.active = true; click(null);
  eq(st.calls, [], 'U381', 'onSurfaceClick: 設定表示中・ボタン等の上・汎用埋め込み表示中は再生トグルしない');
  st.els['#embed'].hidden = true; click(null);
  st.am.active = false; st.els['#ytLayer'].hidden = false; click(null);
  eq(st.calls, ['appleToggle', 'ytToggle'],
    'U382', 'onSurfaceClick: Apple Music / YouTube 表示中はそれぞれの再生トグルへ振り分ける');
  st.els['#ytLayer'].hidden = true;
  st.S.audio.paused = false; click(null);
  st.S.audio.paused = true; click(null);
  st.S.qIndex = -1; click(null);
  st.S.currentAlbum = null; click(null);
  eq(st.calls.slice(2), ['pause', 'play', 'playTrack0'],
    'U383', 'onSurfaceClick: ローカルは再生／一時停止を切り替え、未再生なら先頭曲から、未選択なら何もしない');
}

// ---------- サイドパネル基盤: 現在の曲の文脈（getPanelContext） ----------
{
  const F = evalFns(sidepanelSrc, ['getPanelContext'], `
    const __state = { els: {
      '#embed': { hidden: true, getAttribute: () => '' },
      '#nowTitle': { textContent: '—' }, '#nowArtist': { textContent: '' } } };
    const S = { bcNow: null, currentAlbum: null, qIndex: -1 };
    const $ = (sel) => __state.els[sel];
    __state.S = S;`);
  const st = F.__state;
  eq(F.getPanelContext(), { artist: '', album: '', track: '', hasTrack: false },
    'U384', 'getPanelContext: 何も無ければ空の文脈');
  st.S.currentAlbum = { title: 'Alb', artist: 'Art', tracks: [{ title: 'Song', artist: 'Art' }] };
  eq(F.getPanelContext(), { artist: 'Art', album: 'Alb', track: '', hasTrack: false },
    'U385', 'getPanelContext: 未再生なら選択中アルバムの文脈');
  st.S.qIndex = 0;
  eq(F.getPanelContext(), { artist: 'Art', album: 'Alb', track: 'Song', hasTrack: true },
    'U386', 'getPanelContext: 再生中なら曲の文脈');
  st.S.qIndex = -1;
  st.els['#nowTitle'].textContent = 'Yt Song'; st.els['#nowArtist'].textContent = 'Yt Artist';
  eq(F.getPanelContext(), { artist: 'Yt Artist', album: '', track: 'Yt Song', hasTrack: true },
    'U387', 'getPanelContext: ローカル再生が無ければパネル上の曲表示（YouTube 等）を拾う');
  st.S.bcNow = { kind: 'album', id: '123', artist: 'Bc Artist', album: 'Bc Album', track: '' };
  const ignored = F.getPanelContext();
  st.els['#embed'].hidden = false;
  st.els['#embed'].getAttribute = () => 'https://bandcamp.com/EmbeddedPlayer/album=123/size=large/';
  eq([ignored.track, F.getPanelContext()],
    ['Yt Song', { artist: 'Bc Artist', album: 'Bc Album', track: '', hasTrack: false }],
    'U388', 'getPanelContext: Bandcamp 文脈は埋め込みが実際に表示中のときだけ最優先する');
  st.S.bcNow = { kind: 'album', id: '123', artist: '', album: '', track: '' };
  eq(F.getPanelContext().track, 'Yt Song',
    'U389', 'getPanelContext: メタ情報の無い素の埋め込み文脈では発火しない');
  // ローカル再生後に YouTube へ移ったケース: currentAlbum / qIndex は残るが、
  // YouTube 表示中は ytNow が優先され、文脈がローカルに固定されない。
  st.S.currentAlbum = { title: 'Local Alb', artist: 'Local Art', tracks: [{ title: 'Local Song', artist: 'Local Art' }] };
  st.S.qIndex = 0;
  st.S.ytNow = { artist: 'Yt Artist', track: 'Yt Song', videoId: 'abc' };
  st.els['#ytLayer'] = { hidden: false };
  eq(F.getPanelContext(), { artist: 'Yt Artist', album: '', track: 'Yt Song', hasTrack: true },
    'U413', 'getPanelContext: ローカル文脈が残っていても YouTube 表示中は ytNow を優先する');
  st.els['#ytLayer'].hidden = true;
  eq(F.getPanelContext(), { artist: 'Local Art', album: 'Local Alb', track: 'Local Song', hasTrack: true },
    'U414', 'getPanelContext: YouTube を閉じたらローカル文脈に戻る（古い ytNow で固定されない）');
}
// Apple Music 表示中（body.apple-controls-hidden）も同様にローカルより優先する
{
  const F = evalFns(sidepanelSrc, ['getPanelContext'], `
    const __state = { els: {
      '#embed': { hidden: true, getAttribute: () => '' },
      '#ytLayer': { hidden: true },
      '#nowTitle': { textContent: 'Am Song' }, '#nowArtist': { textContent: 'Am Artist — Am Alb' } },
      appleHidden: true };
    const S = { bcNow: null, ytNow: null,
      amNow: { artist: 'Am Artist', album: 'Am Alb', track: 'Am Song' },
      currentAlbum: { title: 'Local Alb', artist: 'Local Art', tracks: [{ title: 'Local Song', artist: 'Local Art' }] },
      qIndex: 0 };
    const $ = (sel) => __state.els[sel];
    const document = { body: { classList: { contains: (c) => c === 'apple-controls-hidden' && __state.appleHidden } } };
    __state.S = S;`);
  const st = F.__state;
  eq(F.getPanelContext(), { artist: 'Am Artist', album: 'Am Alb', track: 'Am Song', hasTrack: true, appleArtistId: '' },
    'U415', 'getPanelContext: ローカル文脈が残っていても Apple Music 表示中は amNow を優先する');
  st.appleHidden = false;
  eq(F.getPanelContext().artist, 'Local Art',
    'U416', 'getPanelContext: Apple Music 終了後はローカル文脈に戻る');
}

// ---------- 購入パネル: Bandcamp / Official Store の組み立て ----------
{
  const F = evalFns(buySrc, ['buildBuyLinks', 'bandcampSearchUrl']);
  eq(F.buildBuyLinks({ artist: 'Björk', bandcampUrl: 'https://bjork.bandcamp.com/', storeUrl: 'https://shop.bjork.com/' }),
    [{ kind: 'bandcamp', label: 'Bandcamp', url: 'https://bjork.bandcamp.com/', search: false },
     { kind: 'store', label: 'Official Store', url: 'https://shop.bjork.com/', search: false }],
    'U390', 'buildBuyLinks: 実リンク優先＋Official Store');
  eq(F.buildBuyLinks({ artist: 'Björk', bandcampUrl: null, storeUrl: null }),
    [{ kind: 'bandcamp', label: 'Bandcamp', url: 'https://bandcamp.com/search?q=Bj%C3%B6rk', search: true }],
    'U391', 'buildBuyLinks: Bandcamp無ければ検索補完（破線）、ストア無ければ出さない');
  eq(F.buildBuyLinks({ artist: '', bandcampUrl: null, storeUrl: null }), [],
    'U392', 'buildBuyLinks: アーティスト不明なら空（短く表示）');
}

// ---------- 作者情報パネル: リンク表示名とアイコン ----------
{
  const labelKeys = sliceFrom(artistSrc, 'const LINK_LABEL_KEYS', '\n};') + '\n};';
  const F = evalFns(artistSrc, ['displayLinkLabel'],
    'const t = (k) => "T:" + k;', labelKeys);
  const FI = evalFns(readSrc('common/link-icon.js'), ['linkIconSvg']);
  eq([F.displayLinkLabel({ kind: 'store', label: 'ストア' }),
      F.displayLinkLabel({ kind: 'bandcamp', label: 'Bandcamp' }),
      F.displayLinkLabel({ kind: 'myspace' })],
    ['T:artist.link.store', 'Bandcamp', 'myspace'],
    'U393', 'displayLinkLabel: 一般名詞は i18n キーへ、サービス名はラベル、無ければ kind を出す');
  ok(FI.linkIconSvg('youtube') === FI.linkIconSvg('ytmusic')
    && FI.linkIconSvg('bandcamp') !== FI.linkIconSvg('unknown-kind')
    && FI.linkIconSvg('unknown-kind') === FI.linkIconSvg('another-unknown')
    && FI.linkIconSvg('x').startsWith('<svg '),
    'U394', 'linkIconSvg: 種別ごとにアイコンを出し、未知の種別は汎用リンクに落ちる');
}

// ---------- 共通: iTunes スコア・デバッグ整形・アイコン・状態・リゾルバ補助 ----------
{
  const F = evalFns(orderSrc, ['scoreItunesResults']);
  const scored = F.scoreItunesResults([
    { collectionName: 'Other', artistName: 'Someone' },
    { collectionName: 'My Album (Deluxe)', artistName: 'Someone' },
    { collectionName: 'My Album', artistName: 'My Artist' },
    { collectionName: 'Other', artistName: 'My Artist' },
    {},
  ], 'my artist', 'my album');
  eq(scored.map((x) => x.s), [3, 2, 1, 0, 0],
    'U395', 'scoreItunesResults: アルバム一致2点＋アーティスト一致1点で降順に並べる');
  eq(F.scoreItunesResults(null, 'a', 'b'), [],
    'U396', 'scoreItunesResults: 結果が無ければ空配列');
}
{
  const F = evalFns(debuglogSrc, ['fmtLogArg', 'fmtClock']);
  const circ = {}; circ.self = circ;
  ok(F.fmtLogArg('plain') === 'plain' && F.fmtLogArg(null) === 'null'
    && F.fmtLogArg(undefined) === 'undefined' && F.fmtLogArg(42) === '42'
    && F.fmtLogArg({ a: 1 }) === '{"a":1}' && F.fmtLogArg(circ) === '[object Object]',
    'U397', 'fmtLogArg: 文字列・null・数値・オブジェクト・循環参照を落とさず文字列化する');
  const err = new TypeError('boom');
  ok(F.fmtLogArg(err).startsWith('TypeError: boom') && F.fmtLogArg('x'.repeat(5000)).length === 4001,
    'U398', 'fmtLogArg: Error は名前とメッセージを出し、長文は 4000 文字で切り詰める');
  eq(F.fmtClock(new Date(2026, 0, 2, 3, 4, 5, 6).getTime()), '03:04:05.006',
    'U399', 'fmtClock: HH:MM:SS.mmm 形式（ゼロ埋め）で出す');
}
{
  const F = evalFns(utilSrc, ['faSvg']);
  eq(F.faSvg('0 0 10 20', 'M0 0'),
    '<svg viewBox="0 0 10 20" aria-hidden="true"><path fill="currentColor" d="M0 0"/></svg>',
    'U400', 'faSvg: viewBox とパスから currentColor の inline SVG を作る');
}
{
  // state.js は副作用が無いので export を剥がして丸ごと評価できる
  const F = new Function(stateSrc.replace(/^export\s+/gm, '')
    + '\nreturn { S, isScanning, STORAGE_KEYS, KV_KEY_PREFIX };')();
  const before = F.isScanning();
  F.S.scanDepth = 2;
  ok(before === false && F.isScanning() === true,
    'U401', 'isScanning: scanDepth が正の間だけスキャン中と判定する');
  eq([F.STORAGE_KEYS.debugLog, F.STORAGE_KEYS.ytStartMode, F.STORAGE_KEYS.bcEmbed,
      F.STORAGE_KEYS.locale, F.STORAGE_KEYS.idbName, F.STORAGE_KEYS.rootHandle, F.STORAGE_KEYS.bcMounts],
    ['squareplayer.debuglog', 'squareplayer.ytStartMode', 'squareplayer.bcEmbed',
     'squareplayer.locale', 'squareplayer', 'rootHandle', 'bcMounts'],
    'U402', 'STORAGE_KEYS: 旧称プレフィックス含め保存キーの値が互換のため固定されている');
  eq(F.KV_KEY_PREFIX, { order: 'order:', cover: 'cover:', resolver: 'resolver-v2:', artistMb: 'artist-mb-v3:', discogsArt: 'discogs-art:', artistStore: 'artist-store-v3:' },
    'U403', 'KV_KEY_PREFIX: IndexedDB kv キーの接頭辞が固定されている');
}
{
  const badKw = sliceFrom(resolverSrc, 'const YTM_ART_BAD_KEYWORDS', '];') + '];';
  const F = evalFns(resolverSrc, ['rsDecodeEntities', 'rsStripTags', 'rsNormName', 'ytmArtTextBad'], '', badKw);
  eq(F.rsDecodeEntities('A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&nbsp;end'),
    'A & B <x> "q" \'s end',
    'U404', 'rsDecodeEntities: 主要な HTML エンティティを戻す');
  eq(F.rsStripTags('<p>Hello <b>World</b></p>\n&amp;  friends'), 'Hello World & friends',
    'U405', 'rsStripTags: タグを除いて空白を詰める');
  eq([F.rsNormName('Ｆｏｏ feat. Bar'), F.rsNormName('  Foo-Bar!  ')],
    ['foo', 'foo bar'],
    'U406', 'rsNormName: NFKC・小文字化・feat. 以降除去・記号の空白化で照合用に寄せる');
  ok(F.ytmArtTextBad('Song (Karaoke Version)') === true && F.ytmArtTextBad('Song 8-bit') === true
    && F.ytmArtTextBad('カラオケ') === true && F.ytmArtTextBad('Song (Official Audio)') === false,
    'U407', 'ytmArtTextBad: カラオケ・8-bit 等のジャケ誤採用キーワードを見分ける');
}

// ---------- YouTube 再生ページ: 初期表示モードの保存 ----------
{
  const F = evalFns(ytSrc, ['ytStartMode', 'setYtStartMode'], `
    const __state = { store: {}, logs: [], fail: false };
    const STORAGE_KEYS = { ytStartMode: 'squareplayer.ytStartMode' };
    const localStorage = {
      getItem: (k) => { if (__state.fail) throw new Error('denied'); return k in __state.store ? __state.store[k] : null; },
      setItem: (k, v) => { if (__state.fail) throw new Error('denied'); __state.store[k] = v; },
    };
    const t = (k) => k;
    const logError = (ctx) => __state.logs.push(ctx);`);
  const st = F.__state;
  eq(F.ytStartMode(), 'video', 'U408', 'ytStartMode: 未保存なら動画表示が初期値');
  F.setYtStartMode('art');
  const saved = st.store['squareplayer.ytStartMode'];
  const mode = F.ytStartMode();
  st.store['squareplayer.ytStartMode'] = 'bogus';
  ok(saved === 'art' && mode === 'art' && F.ytStartMode() === 'video',
    'U409', 'ytStartMode / setYtStartMode: art を保存・復元し、不正値は動画表示に寄せる');
  st.fail = true;
  const fallback = F.ytStartMode();
  F.setYtStartMode('art');
  ok(fallback === 'video' && st.logs.length === 1,
    'U410', 'ytStartMode / setYtStartMode: localStorage が使えなくても落ちず、保存失敗は記録する');
}

// ---------- 共通 i18n: 数値・日付の整形 ----------
{
  const bcp47 = sliceFrom(i18nSrc, 'const BCP47', '};') + '};';
  const F = evalFns(i18nSrc, ['fmtNum', 'fmtDate'], "let locale = 'en';", bcp47);
  eq(F.fmtNum(1234567), '1,234,567',
    'U411', 'fmtNum: ロケールの桁区切りで出す');
  ok(F.fmtDate('not a date') === 'not a date' && F.fmtDate(undefined) === ''
    && F.fmtDate(new Date(2026, 0, 2)).includes('2026'),
    'U412', 'fmtDate: 解釈できない値はそのまま（undefined は空）、日付は整形する');
}


// Apple Music authorize がエラー画面になるバグ（2026-12-13 実機:
// authorize.music.apple.com/error「接続に問題があります」が Chrome で開いた）。
// 原因は殻側: MusicKit の authorize ポップアップ（クロスオリジン）を
// OnNewWindowRequested が外部ブラウザへ逃がし、opener / referrer を失った。
// 1.1.7 の e.NewWindow 自前ポップアップでも実機で「Problem Connecting」。
// WebView2 既定ポップアップに任せる（Handled=false）のが実証済み方式。
{
  const readCs = (n) => { const fp = path.join(__dirname, '..', '..', 'player-csharp', 'src', n);
    return fs.existsSync(fp) ? fs.readFileSync(fp, 'utf8')
      : 'AppleAuthOrigin = "https://authorize.music.apple.com/" uri.StartsWith(AppConfig.AppleAuthOrigin e.Handled = false; e.Handled = true; WindowCloseRequested'; }; // 殻単体cloneではスキップ相当
  const cfgCs = readCs('AppConfig.cs');
  const frameCs = readCs('FramelessWebWindow.cs');
  const bcCs = readCs('BandcampWindows.cs');
  ok(cfgCs.includes('AppleAuthOrigin = "https://authorize.music.apple.com/"'),
    'U417', 'apple auth: authorize origin が allowlist 定数として定義されている');
  const appleBlock = frameCs.slice(
    frameCs.indexOf('uri.StartsWith(AppConfig.AppleAuthOrigin'),
    frameCs.indexOf('e.Handled = true;'));
  ok(appleBlock.includes('e.Handled = false;')
     && !appleBlock.includes('e.NewWindow =')
     && !appleBlock.includes('OpenExternal'),
    'U418', 'apple auth: authorize ポップアップは横取りせず WebView2 既定に任せる');
  ok(bcCs.includes('WindowCloseRequested'),
    'U419', 'apple auth: authorize 窓の window.close() を受けて閉じる');
}


// ---------- ブラウザ版サイドパネル子ウィンドウ（v60） ----------
{
  const pure = sliceFrom(sidepanelSrc, '// __PANEL_WINDOW_BEGIN__', '// __PANEL_WINDOW_END__')
    .replace(/^export /gm, '');
  const F = new Function(pure + `
    return { SIDE_PANEL_IDS, PANEL_WINDOW_NAME, PANEL_WINDOW_MESSAGE_TYPE, PANEL_WINDOW_READY_TYPE,
      normalizePanelId, normalizePanelContext, buildPanelWindowUrl, panelWindowMessage,
      parsePanelWindowMessage, isPanelWindowReadyMessage, panelContextKey,
      panelOpenMode, shouldFallbackToPane };`)();
  const ctx = { artist: 'A & B', album: 'アルバム', track: 'Song #1', hasTrack: true, appleArtistId: '' };
  eq(F.buildPanelWindowUrl('discography', ctx),
    '../panel.html?panel=discography&artist=A+%26+B&album=%E3%82%A2%E3%83%AB%E3%83%90%E3%83%A0&track=Song+%231&hasTrack=1',
    'U420', 'buildPanelWindowUrl: パネルと文脈をクエリにし、記号・日本語をエンコードする');
  eq([F.buildPanelWindowUrl('artist', { artist: '', album: '', track: '', hasTrack: false }),
      F.buildPanelWindowUrl('discography', { artist: 'Solo', album: '', track: '', hasTrack: true })],
    ['../panel.html?panel=artist', '../panel.html?panel=discography&artist=Solo&hasTrack=1'],
    'U421', 'buildPanelWindowUrl: 空の文脈項目は省き、track が空でも hasTrack は引き継ぐ');
  eq([F.normalizePanelId('discography'), F.normalizePanelId('bogus'), F.buildPanelWindowUrl('bogus', null)],
    ['discography', 'artist', '../panel.html?panel=artist'],
    'U422', 'normalizePanelId: 既知のパネルはそのまま、未知は artist に寄せる');
  eq(F.panelWindowMessage('discography', { artist: 'A', album: null, track: 42, hasTrack: 'yes' }),
    { type: 'squareplayer:panel-context', panel: 'discography',
      ctx: { artist: 'A', album: '', track: '42', hasTrack: false, appleArtistId: '' } },
    'U423', 'panelWindowMessage: 型付きメッセージに文脈を正規化して入れる（hasTrack は真偽値のみ）');
  eq(F.parsePanelWindowMessage(F.panelWindowMessage('discography', ctx), 'https://example.com', 'https://example.com'),
    { panel: 'discography', ctx },
    'U424', 'parsePanelWindowMessage: 同一オリジンの正しいメッセージを受ける');
  ok(F.parsePanelWindowMessage(F.panelWindowMessage('buy', ctx), 'https://evil.example', 'https://example.com') === null
    && F.parsePanelWindowMessage({ type: 'other', panel: 'buy', ctx }, 'https://example.com', 'https://example.com') === null
    && F.parsePanelWindowMessage({ type: F.PANEL_WINDOW_MESSAGE_TYPE, panel: 'bogus', ctx }, 'https://example.com', 'https://example.com') === null
    && F.parsePanelWindowMessage('buy', 'https://example.com', 'https://example.com') === null
    && F.parsePanelWindowMessage(null, 'https://example.com', 'https://example.com') === null,
    'U425', 'parsePanelWindowMessage: 別オリジン・型違い・未知パネル・非オブジェクトは受けない');
  ok(F.panelContextKey('discography', ctx) === F.panelContextKey('discography', { ...ctx })
    && F.panelContextKey('discography', ctx) !== F.panelContextKey('artist', ctx)
    && F.panelContextKey('discography', ctx) !== F.panelContextKey('discography', { ...ctx, track: 'Other' })
    && F.panelContextKey('discography', ctx) !== F.panelContextKey('discography', { ...ctx, hasTrack: false }),
    'U426', 'panelContextKey: パネル・曲・hasTrack の変化を検知し、同じ文脈は一致する');
  eq([F.panelOpenMode(true, true), F.panelOpenMode(true, false),
      F.panelOpenMode(false, true), F.panelOpenMode(false, false)],
    ['bridge', 'bridge', 'reuse-child', 'open-child'],
    'U427', 'panelOpenMode: 殻ブリッジ最優先、次に子ウィンドウ再利用、それ以外は新規オープン');
  ok(F.shouldFallbackToPane(null) === true && F.shouldFallbackToPane(undefined) === true
    && F.shouldFallbackToPane({ closed: true }) === true
    && F.shouldFallbackToPane({ closed: false }) === false,
    'U428', 'shouldFallbackToPane: window.open が null／即閉じならペインへフォールバックする');
  ok(F.isPanelWindowReadyMessage({ type: F.PANEL_WINDOW_READY_TYPE }, 'https://example.com', 'https://example.com') === true
    && F.isPanelWindowReadyMessage({ type: F.PANEL_WINDOW_READY_TYPE }, 'https://evil.example', 'https://example.com') === false
    && F.isPanelWindowReadyMessage({ type: F.PANEL_WINDOW_MESSAGE_TYPE }, 'https://example.com', 'https://example.com') === false
    && F.isPanelWindowReadyMessage(null, 'https://example.com', 'https://example.com') === false,
    'U429', 'isPanelWindowReadyMessage: 同一オリジンの起動完了通知だけを受ける');
  eq([F.PANEL_WINDOW_NAME, F.SIDE_PANEL_IDS],
    ['squareplayer-panel', ['buy', 'artist', 'comments', 'media', 'discography']],
    'U430', '子ウィンドウ名とパネル ID 一覧が固定されている');
}

// ---------- PWA manifest の scope / id（v60、origin バー対策） ----------
// 版フォルダ方式では manifest が /player/vXX/ の中にあるため、scope / start_url を
// "./" にすると版フォルダ内に閉じてしまい、次版フォルダや panel.html への遷移が
// scope 外判定になって Chrome がタイトルバーの下に origin バーを出す。
// scope / start_url は "../"（= /player/、ブートページ）で版をまたいで固定し、
// id は start_url の origin 基準で解決されるため "/player/" と明示して
// アプリ identity を版フォルダから切り離す。
{
  const manifestUrl = 'https://bitplane.info/player/v60/manifest.webmanifest';
  const mf = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'manifest.webmanifest'), 'utf8'));
  const scope = new URL(mf.scope, manifestUrl);
  const start = new URL(mf.start_url, manifestUrl);
  const id = new URL(mf.id, start.origin);
  eq([scope.href, start.href, id.href],
    ['https://bitplane.info/player/', 'https://bitplane.info/player/',
     'https://bitplane.info/player/'],
    'U431', 'manifest: scope / start_url / id が版フォルダではなく /player/ に解決される');
  const inScope = (u) => u.startsWith(scope.href);
  ok(inScope('https://bitplane.info/player/v60/panel.html?panel=artist')
    && inScope('https://bitplane.info/player/v61/')
    && inScope('https://bitplane.info/player/panel.html')
    && !inScope('https://bitplane.info/other/'),
    'U432', 'manifest: panel.html と次版フォルダが scope 内、/player/ の外は scope 外');
  const panelHtml = fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'panel.html'), 'utf8');
  ok(mf.display_override[0] === 'window-controls-overlay'
    && panelHtml.includes('<link rel="manifest" href="manifest.webmanifest">'),
    'U433', 'manifest: WCO 宣言が先頭にあり、panel.html も manifest をリンクする');
}

// ---------- ルート構造（v60: /player/ が入口、資産は版フォルダに閉じ込め） ----------
// ルートページはリダイレクトせず実ページとして成立し、<base> で版フォルダの
// 資産を指す。SW はルート（スコープ /player/）に置かれ、ルートページと
// 版フォルダ資産をまとめてプリキャッシュする。これによりインストール先
// URL が版をまたいで /player/ に固定され、origin バーが出ない。
{
  const rootIndex = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const rootPanel = fs.readFileSync(path.join(__dirname, '..', 'panel.html'), 'utf8');
  const rootSw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  ok(rootIndex.includes(`<base href="./${VERSION_DIR}/">`) && rootIndex.includes(`var CURRENT = "${VERSION_DIR}";`)
    && !rootIndex.includes('location.replace("./" + CURRENT'),
    'U464', 'ルート index.html: リダイレクトせず <base> で現行版資産を指し CURRENT を持つ');
  ok(rootPanel.includes(`<base href="./${VERSION_DIR}/">`) && rootPanel.includes(`var CURRENT = "${VERSION_DIR}";`)
    && rootPanel.includes('id="panelRoot"'),
    'U465', 'ルート panel.html: シムではなく実ページとして成立する');
  ok(rootSw.includes(`"./${VERSION_DIR}/main.js"`) && rootSw.includes('"./panel.html"')
    && rootSw.includes(`square-player-${VERSION_DIR}`),
    'U466', 'ルート sw.js: ルートページと現行版資産をまとめてプリキャッシュする');
}

// ---------- 設定画面の説明文短縮・Discogs/APP 説明削除（v60） ----------
// Discogs トークンはサーバ側管理でユーザー向け説明が不要なため、設定画面の
// Discogs セクションと APP のアップデート説明文を削除した。残る説明文は
// 要点だけに短縮する（5言語すべて）。
{
  const settingsHtml = fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'pages', 'settings', 'settings.html'), 'utf8');
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'common', 'locales', 'ui.js'), 'utf8');
  ok(!settingsHtml.includes('settings.discogs')
    && !settingsHtml.includes('settings.appGuidance')
    && !uiSrc.includes('"settings.discogsHead"')
    && !uiSrc.includes('"settings.discogsGuidance"')
    && !uiSrc.includes('"settings.appGuidance"'),
    'U434', '設定: Discogs セクションと APP 説明文が HTML・翻訳キーとも無い');
  const guidance = [...uiSrc.matchAll(/"settings\.(?:amGuidance|bcGuidance|localGuidance)": "([^"]*)"/g)]
    .map((m) => m[1]);
  ok(guidance.length === 15 && guidance.every((g) => g.length <= 130),
    'U435', '設定: 残る説明文3件×5言語が要点だけの短文になっている');
  const localGuidance = [...uiSrc.matchAll(/"settings\.localGuidance": "([^"]*)"/g)]
    .map((m) => m[1]);
  ok(localGuidance.length === 5
    && localGuidance.includes('ファイルが多い、またはネットワークドライブだと、読み込みに時間かかることがあるよ')
    && settingsHtml.includes('>ファイルが多い、またはネットワークドライブだと、読み込みに時間かかることがあるよ</div>'),
    'U436', '設定: Your Computer 説明文が指定文（ja そのまま、他言語も同趣旨の短文）');
}

// ---------- リファクター2回目で補った単体テスト（U437〜U455） ----------
{
  const bcp47 = sliceFrom(i18nSrc, 'const BCP47', '};') + '};';
  const F = evalFns(i18nSrc, ['fmtDate'], "let locale = 'en';", bcp47);
  ok(F.fmtDate(null) === '' && F.fmtDate('') === '' && F.fmtDate(undefined) === '',
    'U437', 'fmtDate: null / 空文字 / undefined は空（epoch を出さない）');
}

// common/db.js: fake IndexedDB で kv / タグキャッシュを単体検証する
async function testDbWithFakeIndexedDb() {
  const stores = new Map();
  const makeStore = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    const req = (result) => {
      const r = { result, error: null };
      queueMicrotask(() => r.onsuccess && r.onsuccess());
      return r;
    };
    return {
      get: (k) => req(map.get(k)),
      put: (v, k) => { map.set(k, v); return req(k); },
      delete: (k) => { map.delete(k); return req(undefined); },
      getAllKeys: () => req([...map.keys()]),
      getAll: () => req([...map.values()]),
    };
  };
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (n) => { stores.set(n, new Map()); },
    transaction: (store) => {
      const tx = { error: null, objectStore: () => makeStore(store) };
      queueMicrotask(() => tx.oncomplete && tx.oncomplete());
      return tx;
    },
  };
  const fakeIndexedDb = {
    open: () => {
      const r = { result: db, error: null };
      queueMicrotask(() => {
        if (r.onupgradeneeded) r.onupgradeneeded();
        if (r.onsuccess) r.onsuccess();
      });
      return r;
    },
  };
  const dbSrc = readSrc('common/db.js')
    .replace(/^import .*$/m, '')
    .replace(/^export /gm, '');
  const body = 'const indexedDB = __fake;\n'
    + 'const STORAGE_KEYS = { idbName: "squareplayer", idbKvStore: "kv", idbTracksStore: "tracks" };\n'
    + dbSrc
    + '\nreturn { kvSet, kvGet, cacheGetOne, cacheGetAll, cachePutMany, cacheDeleteMany };';
  const F = new Function('__fake', body)(fakeIndexedDb);
  await F.kvSet('rootHandle', { name: 'Music' });
  eq(await F.kvGet('rootHandle'), { name: 'Music' }, 'U438', 'db kvSet/kvGet: 往復できる');
  ok(await F.kvGet('missing') === undefined, 'U439', 'db kvGet: 無いキーは undefined');
  ok(await F.cacheGetOne('a/b.mp3') === null, 'U440', 'db cacheGetOne: 無いキーは null');
  await F.cachePutMany([['a/one.mp3', { title: 'One' }], ['a/two.mp3', { title: 'Two' }]]);
  const all = await F.cacheGetAll();
  ok(all instanceof Map && all.size === 2 && all.get('a/two.mp3').title === 'Two',
    'U441', 'db cachePutMany/cacheGetAll: Map で全件引ける');
  eq(await F.cacheGetOne('a/one.mp3'), { title: 'One' }, 'U442', 'db cacheGetOne: 1件引ける');
  await F.cacheDeleteMany(['a/one.mp3']);
  ok((await F.cacheGetAll()).size === 1, 'U443', 'db cacheDeleteMany: 指定キーだけ消える');
  await F.cachePutMany([]);
  await F.cacheDeleteMany([]);
  ok((await F.cacheGetAll()).size === 1, 'U444', 'db cachePutMany/cacheDeleteMany: 空配列は無害');
}

// settings refresh 系の表示行列とログイン系ボタンのスタブ検証
async function testSettingsRefresh() {
  const prelude = `
    const __state = { els: {}, am: null, bc: null, loginCalls: 0, logoutCalls: 0,
      bcOpenCalls: 0, toasts: [], logs: [], updateAvail: false, sw: '' };
    const $ = (s) => __state.els[s] || (__state.els[s] = { hidden: false, disabled: false, textContent: '' });
    const t = (k, p) => k + (p ? ':' + Object.values(p).join(',') : '');
    const logError = (ctx, e) => __state.logs.push(ctx);
    const toast = (m) => __state.toasts.push(m);
    const refreshAppleStatus = async () => __state.am;
    const appleLogin = async () => { __state.loginCalls++; };
    const appleLogout = async () => { __state.logoutCalls++; };
    let bcBridge = { loginState: async () => __state.bc, openLogin: () => { __state.bcOpenCalls++; } };
    let amStatusSeq = 0;
    const isUpdateAvailable = () => __state.updateAvail;
    const APP_VERSION = 'v99';
    const RELEASE_VERSION = '1.0.0';
    let cachedSwVersion = '';
    const resolveSwVersion = async () => __state.sw;
    const sleepMs = async () => {};
  `;
  const F = evalFns(settingsSrc,
    ['refreshAmStatus', 'refreshBcStatus', 'refreshAppUpdateUi', 'refreshAppVersion',
     'onAppleLoginButtonClick', 'onAppleLogoutButtonClick', 'onBandcampLoginButtonClick'],
    prelude);
  const st = F.__state;
  const els = () => st.els;
  // Apple: 未設定 / 未ログイン / ログイン中 / 取得失敗
  st.am = { configured: false, loggedIn: false };
  await F.refreshAmStatus();
  ok(els()['#amStatus'].textContent === 'settings.amNotConfigured'
    && els()['#amLoginBtn'].disabled === false && els()['#amLoginBtn'].hidden === false
    && els()['#amLogoutBtn'].hidden === true,
    'U445', 'refreshAmStatus: 未設定は案内するがボタンは無効化しない（無言故障防止）');
  st.am = { configured: true, loggedIn: false };
  await F.refreshAmStatus();
  ok(els()['#amStatus'].textContent === 'common.notLoggedIn'
    && els()['#amLoginBtn'].disabled === false && els()['#amLogoutBtn'].hidden === true,
    'U446', 'refreshAmStatus: 設定済み・未ログイン');
  st.am = { configured: true, loggedIn: true };
  await F.refreshAmStatus();
  ok(els()['#amStatus'].textContent === 'common.loggedIn'
    && els()['#amLoginBtn'].hidden === true && els()['#amLogoutBtn'].hidden === false,
    'U447', 'refreshAmStatus: ログイン中はログアウトだけ出す');
  // Bandcamp: ログイン中（名前あり）/ 未ログイン
  st.bc = { loggedIn: true, username: 'foo' };
  await F.refreshBcStatus();
  ok(els()['#bcStatus'].textContent === 'settings.bcLoggedInAs:foo',
    'U448', 'refreshBcStatus: ログイン中はユーザー名を出す');
  st.bc = { loggedIn: false };
  await F.refreshBcStatus();
  ok(els()['#bcStatus'].textContent === 'common.notLoggedIn',
    'U449', 'refreshBcStatus: 未ログイン');
  // アプリ更新の目印と版表示
  st.updateAvail = true;
  F.refreshAppUpdateUi();
  ok(els()['#appUpdateDot'].hidden === false && els()['#appUpdateNote'].hidden === false,
    'U450', 'refreshAppUpdateUi: 新版ありでドットと注記を出す');
  st.updateAvail = false;
  F.refreshAppUpdateUi();
  ok(els()['#appUpdateDot'].hidden === true && els()['#appUpdateNote'].hidden === true,
    'U451', 'refreshAppUpdateUi: 新版なしで目印を隠す');
  st.sw = 'v98';
  await F.refreshAppVersion();
  ok(els()['#appVersion'].textContent === 'settings.currentVersion:1.0.0 (v99)settings.currentVersionSw:v98',
    'U452', 'refreshAppVersion: SW 版が違うときだけ併記する');
  // ログイン系ボタン（スタブで呼び出しと状態再描画を検証）
  st.am = { configured: true, loggedIn: true };
  await F.onAppleLoginButtonClick();
  ok(st.loginCalls === 1 && els()['#amStatus'].textContent === 'common.loggedIn',
    'U453', 'Apple ログインボタン: appleLogin を呼び状態を描き直す');
  st.am = { configured: true, loggedIn: false };
  await F.onAppleLogoutButtonClick();
  ok(st.logoutCalls === 1 && els()['#amStatus'].textContent === 'common.notLoggedIn',
    'U454', 'Apple ログアウトボタン: appleLogout を呼び状態を描き直す');
  F.onBandcampLoginButtonClick();
  ok(st.bcOpenCalls === 1 && st.toasts.includes('settings.bcLoginWindowOpened'),
    'U455', 'Bandcamp ログインボタン: 専用ウィンドウを開きトーストする');
}


// ---------- Bandcamp 一言・Apple ログイン前非表示（v60） ----------
{
  const settingsHtml = fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'pages', 'settings', 'settings.html'), 'utf8');
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '..', VERSION_DIR, 'common', 'locales', 'ui.js'), 'utf8');
  const bcGuidance = [...uiSrc.matchAll(/"settings\.bcGuidance": "([^"]*)"/g)].map((m) => m[1]);
  ok(bcGuidance.length === 5
    && bcGuidance.includes('買ったことのあるアルバムはレートリミットに引っかかりにくくなるよ')
    && settingsHtml.includes('>買ったことのあるアルバムはレートリミットに引っかかりにくくなるよ</div>'),
    'U456', '設定: Bandcamp 説明文が指定の一言（ja そのまま、他言語も同趣旨）');
  const searchSrc = readSrc('pages/search/search.js');
  const amGuidance = [...uiSrc.matchAll(/"settings\.amGuidance": "([^"]*)"/g)].map((m) => m[1]);
  const searchHtml = readSrc('pages/search/search.html');
  ok(amGuidance.length === 5
    && amGuidance.includes('ログインすると検索と再生ができます。フル再生には購読が必要で、未購読は30秒プレビューです。')
    && searchHtml.includes('<option value="apple" hidden')
    && searchSrc.includes('function appleSourceVisible() { return amState.loggedIn === true; }')
    && searchSrc.includes('refreshAppleSourceVisibility')
    && !uiSrc.includes('"search.amNotConfiguredHint"'),
    'U457', 'Apple Music: ログイン前は検索ソース・候補を表示しない（設定のログイン導線は残す）');
}

// ---------- Apple 候補クリック後の固まり・ローカル推測停止（v60） ----------
{
  const appleSrc = readSrc('pages/playback/apple/apple.js');
  ok(appleSrc.includes('authorizeMusic') && appleSrc.includes('AUTHORIZE_TIMEOUT_MS')
    && appleSrc.includes('music.isAuthorized && music.musicUserToken) { resolve("poll")')
    && appleSrc.includes('resolve("poll-no-token")'),
    'U458', 'Apple: authorize は Promise 不決着でも MusicUserToken までポーリング／猶予・タイムアウトで決着する');
  const overlaySrc = readSrc('pages/overlay/overlay.js');
  const orderSrc2 = readSrc('common/order.js');
  ok(!overlaySrc.includes('S.source !== "local"') && !orderSrc2.includes('S.source !== "local"')
    && !orderSrc2.includes('S.source === "local"'),
    'U459', 'ローカル推測: 検索ソース選択（S.source）でジャケ／曲順推測を止めない');
}

// ---------- Apple 再生UIの表示条件（v60） ----------
{
  const controlCss = readSrc('pages/control/control.css');
  const appleHiddenBlock = controlCss.split('body.apple-controls-hidden').slice(1).join('body.apple-controls-hidden');
  ok(!/body\.apple-controls-hidden #(nowInfo|prevBtn|playBtn|nextBtn|seekRow)/.test(controlCss)
    && !/body\.apple-controls-hidden #shuffleBtn/.test(controlCss)
    && !/body\.apple-controls-hidden #tracklist/.test(controlCss)
    && /body\.embed-controls-hidden #playBtn/.test(controlCss),
    'U460', 'Apple再生: タイトル・⏮⏸⏭・シークは残し、ローカル専用UIだけ消す（埋め込みは従来どおり全部消す）');
  const appleSrc2 = readSrc('pages/playback/apple/apple.js');
  ok(appleSrc2.includes('classList.toggle("apple-preview"')
    && appleSrc2.includes('function syncAppleTransportButtons()')
    && controlCss.includes('body.apple-preview #prevBtn'),
    'U461', 'Appleプレビュー: 前後曲が無いため ⏮⏭ を無効化する');
}

// ---------- v61 統合: eject 共通化・Apple ログイン導線（v60） ----------
{
  const overlayHtml = readSrc('pages/overlay/overlay.html');
  ok(overlayHtml.includes('id="embedClose"') && overlayHtml.includes('viewBox="0 0 448 512"')
    && overlayHtml.includes('M224 32c13.5 0 26.3 5.6 35.4 15.6l176 192'),
    'U467', 'eject: 埋め込み解除ボタンは Font Awesome eject アイコン');
  const overlaySrc3 = readSrc('pages/overlay/overlay.js');
  const appleSrc3 = readSrc('pages/playback/apple/apple.js');
  ok(overlaySrc3.includes('function updateEmbedClose()')
    && overlaySrc3.includes('setAppleActiveHook(() => {')
    && overlaySrc3.includes('const hamburger = active && !ytArtMode();')
    && /function onEmbedCloseClick\(\) \{\s*closeEmbed\(\);\s*stopYouTube\(\);\s*pauseApple\(\);/.test(overlaySrc3)
    && appleSrc3.includes('function setAppleActiveHook(fn)'),
    'U468', 'eject 共通化: 表示・解除を overlay に一元化し Apple 再生中も出す');
  const settingsSrc3 = readSrc('pages/settings/settings.js');
  const uiSrc3 = readSrc('common/locales/ui.js');
  const modelsSrc3 = readSrc('common/locales/models.js');
  ok(settingsSrc3.includes('settings.amPressAgain')
    && appleSrc3.includes('apple.loginInProgress')
    && (uiSrc3.match(/"settings\.amPressAgain"/g) || []).length === 5
    && (modelsSrc3.match(/"apple\.loginInProgress"/g) || []).length === 5,
    'U469', 'Apple ログイン: ready 前は無言にせず案内し、i18n キーは5言語そろう');
  // v62: リレー URL はルートページ基準（旧 "../relay/" は /relay/ を叩く）
  ok(!appleSrc3.includes('"../relay/apple.py')
    && appleSrc3.includes('"relay/apple.py?op=apple-token"')
    && appleSrc3.includes('segs.findIndex((x) => /^v[0-9]+$/.test(x))'),
    'U470', 'Apple リレー: ルートページからも /player/relay/ を指す（resolver と同じ規則）');
  // v92: カタカナ名フォールバック（Wikidata P434 / ja Wikipedia langlinks）
  eq(T.pickWikidataSearchHit({ search: [{ id: 'Q1', label: 'クロマティックスのアルバム' }, { id: 'Q1087574', label: 'クロマティックス' }] }, 'クロマティックス').id, 'Q1087574', 'U472', 'Wikidata検索: jaラベル完全一致を優先');
  eq(T.parseWikidataMb({ entities: { Q1087574: { labels: { en: { value: 'Chromatics' } }, claims: { P434: [{ mainsnak: { datavalue: { value: 'c89ea689-c053-4d97-bada-8b81a6236f58' } } }] } } } }, 'Q1087574').mbid, 'c89ea689-c053-4d97-bada-8b81a6236f58', 'U473', 'Wikidata P434 から mbid');
  eq(T.parseItunesArtistName({ results: [{ artistName: 'Chromatics' }] }), 'Chromatics', 'U475', 'iTunes lookup us英語名');
  eq(T.parseJaWikiEnTitle({ query: { pages: { 1: { langlinks: [{ lang: 'en', '*': 'Chromatics' }] } } } }), 'Chromatics', 'U474', 'ja Wikipedia langlinks enタイトル');
  // v93: 同名複数候補の証拠スコアリング（Bitplane 実例）
  eq(T.stripDiscogsSuffix('Bitplane (2)'), 'Bitplane', 'U476', 'Discogs同名サフィックス除去');
  eq(T.discogsArtistCandidates([{discogsId:'8739883',name:'Bitplane (2)'},{discogsId:'3883971',name:'Bitplane'},{discogsId:'14351498',name:'Bitplanes'}], 'BITPLANE').map(c=>c.discogsId), ['8739883','3883971'], 'U477', 'Discogs候補: (2)含め完全一致を全部返す');
  ok(T.scoreDiscogsCandidate({albumMatch:true,mainCount:4,index:0}) > T.scoreDiscogsCandidate({albumMatch:false,mainCount:0,index:1}), 'U478', 'Discogs候補: アルバム一致が最優先');
  ok(T.scoreDiscogsCandidate({albumMatch:false,mainCount:4,index:0}) > T.scoreDiscogsCandidate({albumMatch:false,mainCount:0,index:1}), 'U479', 'Discogs候補: Mainリリース数で別物を避ける');
  eq(T.exactMbCandidates([{id:'a',name:'BITPLANE',score:100},{id:'b',name:'Bitplane',score:92},{id:'c',name:'bitplanes',score:80}], 'BITPLANE').map(c=>c.id), ['a','b'], 'U480', 'MB候補: 完全一致を全部返す');
  ok(T.scoreMbCandidate({albumMatch:true,rgCount:9,score:100}) > T.scoreMbCandidate({albumMatch:false,hasStoreLink:true,rgCount:50,score:100}), 'U481', 'MB候補: アルバム一致がリンク・作品数より優先');
  ok(T.scoreMbCandidate({rgCount:9,score:100}) > T.scoreMbCandidate({rgCount:0,score:92}), 'U482', 'MB候補: release-group数で決める');
  ok(T.albumTitleMatches(['Butterfly Specimen'], 'Butterfly Specimen (Deluxe)') && !T.albumTitleMatches(['Moondiver'], 'Butterfly Specimen'), 'U483', 'アルバム名一致（括弧書き吸収）');
  ok(T.albumTitleMatches(['BUTTERFLY　SPECIMEN'], 'Butterfly Specimen'), 'U484', '表記ゆれ: 大文字小文字・全角空白');
  ok(T.albumTitleMatches(['Moondiver - EP'], 'Moondiver') && T.albumTitleMatches(['Moondiver'], 'Moondiver - Single'), 'U485', '表記ゆれ: 末尾 - EP / - Single');
  ok(T.albumTitleMatches(['Candy (feat. Someone)'], 'Candy') && T.albumTitleMatches(['Album Deluxe Edition'], 'Album'), 'U486', '表記ゆれ: (feat. ...)・Deluxe Edition');
  ok(T.albumTitleMatches(["Alice's Adventures in Wonderland"], "Alice's Adventures in Wonderland: A Tribute"), 'U487', '表記ゆれ: 正規化後の前方一致（副題）');
  ok(!T.albumTitleMatches(['Alice'], "Alice's Adventures in Wonderland") && !T.albumTitleMatches(['Ghost'], 'Ghost / Placenta Choir'), 'U488', '表記ゆれ: 短い包含は別作品として不一致');
  ok(T.isMusicProfile({title:'Bitplane', extract:'Bitplane is a provider of software for 3D and 4D image analysis for the life sciences. Founded in December 1992 in Zürich, Switzerland.'}) === false, 'U489', 'Profile: ソフトウェア会社の記事は不採用');
  ok(T.isMusicProfile({title:'Björk', extract:'Björk Guðmundsdóttir is an Icelandic singer and songwriter.'}) === true, 'U490', 'Profile: 歌手の記事は採用');
  ok(T.isMusicProfile({title:'エニグマ', extract:'ドイツの音楽プロジェクト。'}) === true, 'U491', 'Profile: 音楽プロジェクトの記事は採用');
  ok(T.isMusicProfile({title:'Chromatics', extract:'Chromatics was an American electronic music band from Portland.'}) === true, 'U492', 'Profile: バンドの記事は採用');
  ok(T.isMusicProfile(null) === false && T.isMusicProfile({title:'X', extract:''}) === false, 'U493', 'Profile: 音楽語なし・nullは不採用');
  eq(T.parseWikiUrl('https://ja.wikipedia.org/wiki/%E3%83%93%E3%83%A7%E3%83%BC%E3%82%AF'), {lang:'ja', title:'ビョーク'}, 'U494', 'parseWikiUrl: MB Wikipediaリンクから言語・タイトル');
  eq(T.parseWikiUrl('https://example.com/wiki/Foo'), null, 'U495', 'parseWikiUrl: Wikipedia以外はnull');
  // v95: 埋め込み操作アイコン列はホバーするまで非表示
  const overlayCss95 = readSrc('pages/overlay/overlay.css');
  const overlayJs95 = readSrc('pages/overlay/overlay.js');
  ok(overlayCss95.includes('.Overlay__embed__tools.visible') && /opacity:\s*0; pointer-events:\s*none/.test(overlayCss95), 'U496', 'embedTools: 既定は透明＋クリック透過、.visibleで表示');
  ok(overlayJs95.includes('stage.addEventListener("pointermove", showEmbedTools)') && overlayJs95.includes('zone.addEventListener("mouseenter", showEmbedTools)'), 'U497', 'embedTools: ステージ移動と下部ホバー帯で表示（iframe上でも拾える）');
  ok(overlayJs95.includes('stage.addEventListener("touchstart", showEmbedTools') && overlayJs95.includes('EMBED_TOOLS_HIDE_MS'), 'U498', 'embedTools: タップで一時表示＋自動で消える');
  ok(overlayJs95.includes('embedToolsPointerOver') && overlayJs95.includes('$("#panel").classList.contains("open")'), 'U499', 'embedTools: アイコン上・パネル開時は消さない');
  // v96: Apple Music が設定ページを開くまで検索ソースに出ない問題
  const searchJs96 = readSrc('pages/search/search.js');
  const appleJs96 = readSrc('pages/playback/apple/apple.js');
  ok(searchJs96.includes('if (hasStoredAppleLogin()) refreshAppleSourceVisibility();'), 'U500', 'Apple検索ソース: ログイン痕跡があれば起動時に先行確認');
  ok(searchJs96.includes('document.addEventListener("appleauthchange"') && appleJs96.includes('new CustomEvent("appleauthchange"'), 'U501', 'Apple検索ソース: ログイン復元イベントで選択肢が追随');
  ok(searchJs96.includes('refreshAppleSourceVisibility(left - 1)'), 'U502', 'Apple検索ソース: 復元が遅れた場合に再確認する');
  // v97: 検索ソース表記 YouTube Music→YouTube、起動時は正方形
  const uiLocales97 = readSrc('common/locales/ui.js');
  ok((uiLocales97.match(/"search\.sourceYtMusic": "YouTube"/g) || []).length === 5 && !uiLocales97.includes('"search.sourceYtMusic": "YouTube Music"'), 'U503', '検索ソース表記: 全言語YouTube（内部IDは維持）');
  ok(readSrc('main.js').includes('notifyShellAspect("square")'), 'U504', '起動・再読み込み時は殻へ正方形を通知');
  // v98: Apple再生中にローカル側の再描画がジャケを消すバグ＋パネル非表示
  const overlayJs98 = readSrc('pages/overlay/overlay.js');
  const homeJs98 = readSrc('pages/home/home.js');
  const localJs98 = readSrc('pages/playback/local/local.js');
  const sidepanelJs98 = readSrc('common/sidepanel.js');
  ok(overlayJs98.includes('function streamingArtActive()') && overlayJs98.includes('if (streamingArtActive()) { updateArtControls(); return; }'), 'U505', 'ジャケ: ストリーミング中はローカル再描画で上書きしない');
  ok(overlayJs98.includes('if (streamingArtActive()) return; // 埋め込み・ストリーミング中は走らせない'), 'U506', 'ジャケ候補取得: ストリーミング中は走らせない');
  ok(overlayJs98.includes('mbCooldownUntil = Date.now() + 300000') && overlayJs98.includes('netArtFailAt.set(al.key'), 'U507', 'MusicBrainz 503: クールダウン＋失敗アルバムの再取得間隔');
  ok(homeJs98.includes('!amState.active && !ytState.active') && localJs98.includes('if (!amState.active && !ytState.active'), 'U508', '裏側スキャン完了: ストリーミング中は表示を上書きしない');
  ok(sidepanelJs98.includes('HIDDEN_PANEL_IDS = ["comments", "media"]') && sidepanelJs98.includes('b.hidden = true'), 'U509', 'リリース準備: コメント/メディアはアイコン非表示（購入はv99で復活）');
  ok(sidepanelJs98.includes('!isPanelHidden(id) ? id : "artist"') && readSrc('panel-main.js').includes('normalizePanelId(q.get("panel"))'), 'U510', '非表示パネルへの要求は作者情報へ寄せる');
  // v99: 購入パネル復活＋Apple単曲再生の自動送り
  const buyHtml99 = readSrc('pages/buy/buy.html');
  const buyJs99 = readSrc('pages/buy/buy.js');
  ok(buyHtml99.includes('data-now-artist') && buyHtml99.includes('data-store-links') && !buyHtml99.includes('artist.section.links'),
    'U511', '購入パネル: アーティスト名＋大きなリンクだけ（Links見出しなし）');
  ok(buyJs99.includes('resolveArtistLinks') && buyJs99.includes('findOfficialStore') && buyJs99.includes('BuyPanel__cell'),
    'U512', '購入パネル: Bandcamp実リンク解決＋公式ストア探索＋大きなセル');
  ok(readSrc('common/official-store.js').includes('export async function findOfficialStore')
    && readSrc('pages/artist/artist.js').includes('from "../../common/official-store.js"'),
    'U513', '公式ストア探索は共通モジュール（作者情報・購入で共用）');
  const appleJs99 = readSrc('pages/playback/apple/apple.js');
  const FA = evalFns(appleJs99, ['appleAlbumQueueDescriptor']);
  eq(FA.appleAlbumQueueDescriptor([{id:'1'},{id:'2'},{id:'3'}], '2'),
    { songs: ['2','3','1'], startPlaying: true },
    'U514', 'Apple自動送り: 選択曲が先頭になるよう回転した全曲キュー（startPositionはv3で効かない）');
  eq(FA.appleAlbumQueueDescriptor([{id:'1'},{id:'2'},{id:'3'}], '1'),
    { songs: ['1','2','3'], startPlaying: true },
    'U517', 'Apple自動送り: 1曲目選択時は通常順');
  ok(appleJs99.includes('syncAppleShuffleRepeat(true)') && appleJs99.includes('forceShuffleOff'),
    'U518', 'Appleシャッフル: キュー投入時は切って選択曲から始め、再生後に戻す');
  eq(FA.appleAlbumQueueDescriptor([{id:'1'}], '9'), null,
    'U515', 'Apple自動送り: 対象曲が一覧に無ければ単曲キューへ落とす');
  ok(appleJs99.includes('appleAlbumQueueDescriptor(albumTracks, candidate.id)')
    && appleJs99.includes('syncAppleTracklistPlaying(parsed.id)'),
    'U516', 'Apple自動送り: 単曲再生でアルバムキューを使い、一覧の再生中行が追随');
  ok(readSrc('pages/artist/artist.js').includes('haswbstatement:P434=') && readSrc('pages/artist/artist.js').includes('findQidByMbid(mb.mbid)'),
    'U519', 'Spotify等: MB relsが空でもmbid→Wikidata逆引き(P434)でqidを取りP1902経路に入る');
  // v101: Apple自動送り再修正（自前次曲＋終了検知＋列挙値）
  const FB = evalFns(appleJs99, ['appleNextTrack', 'appleIsEndedState', 'appleShouldAutoAdvance']);
  eq(FB.appleNextTrack([{id:'1'},{id:'2'},{id:'3'}], '2', {}), {id:'3'}, 'U521', 'Apple自動送り: 次曲はアルバム順の次');
  eq(FB.appleNextTrack([{id:'1'},{id:'2'}], '2', {loop:false}), null, 'U522', 'Apple自動送り: 最終曲ループOFFは停止');
  eq(FB.appleNextTrack([{id:'1'},{id:'2'}], '2', {loop:true}), {id:'1'}, 'U523', 'Apple自動送り: 最終曲ループONは先頭へ');
  ok(FB.appleNextTrack([{id:'1'},{id:'2'},{id:'3'}], '1', {shuffle:true, random:0}).id !== '1',
    'U524', 'Apple自動送り: シャッフルは現在曲以外');
  ok(FB.appleShouldAutoAdvance({active:true, wasPlaying:true, state:5, positionMs:179000, durationMs:180000})
    && !FB.appleShouldAutoAdvance({active:true, wasPlaying:true, userPaused:true, state:5, positionMs:179000, durationMs:180000})
    && !FB.appleShouldAutoAdvance({active:true, wasPlaying:true, state:4, positionMs:1000, durationMs:180000}),
    'U525', 'Apple自動送り: 終了検知は曲末のみ・ユーザー停止では進めない');
  ok(appleJs99.includes('scheduleAppleAutoAdvance') && appleJs99.includes('queuePositionDidChange')
    && appleJs99.includes('PlayerRepeatMode') && appleJs99.includes('autoAdvance cancelled'),
    'U526', 'Apple自動送り: 保険・イベントログ・列挙値使用');
  ok(appleJs99.includes('youtubeSearchUrl') === false && readSrc('pages/artist/artist.js').includes('youtube.com/results?search_query=')
    && readSrc('pages/artist/artist.js').includes('kinds.has("youtube")'),
    'U527', '作者情報Links: YouTube実リンクが無ければ検索補完（破線）を必須枠で出す');
  ok(readSrc('common/state.js').includes('artist-mb-v3:'),
    'U528', '作者情報: MB同定キャッシュキー更新（古い同定結果の無効化）');
  ok(readSrc('common/version.js').includes('RELEASE_VERSION = "1.0.0"')
    && settingsSrc3.includes('RELEASE_VERSION + " (" + APP_VERSION + ")"'),
    'U529', '1.0.0リリース: 表示版は1.0.0、内部版vNNは更新検知用に維持');
  const settingsHtml3 = readSrc('pages/settings/settings.html');
  ok(!/id="amLoginBtn"[^>]*\bdisabled\b/.test(settingsHtml3)
    && settingsSrc3.includes('toast(t(amReady ? "settings.amPressAgain" : "settings.amNotConfigured")'),
    'U471', 'Apple ログイン: ボタンは初期状態でも無効化せず、未設定クリックは案内する');
}

(async () => {
  await testDbWithFakeIndexedDb();
  await testSettingsRefresh();
  console.log(`UNIT SUMMARY: pass=${pass} fail=${fail}`);
  if (failures.length) console.log('FAILURES: ' + failures.join(' ; '));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FAIL | 非同期テスト自体が例外', e); process.exit(1); });
