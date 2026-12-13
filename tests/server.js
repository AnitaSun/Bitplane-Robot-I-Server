// Bitplane Robot I テスト用ローカルサーバ
// - PWA 本体（player-pwa ルート）を静的配信
// - tests/fixtures/files/ を /files/ で配信
// - iTunes Search / Lookup、MusicBrainz、Cover Art Archive の受け口（e2e 側の
//   webRequest リダイレクト先）。候補件数などは /setcount 等で切り替える
// - 外部ネットワークには一切依存しない（YouTube IFrame API だけはアプリ側が
//   実 CDN を読みに行くが、テストはその成否に依存しない設計にしてある）
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures', 'files');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.md': 'text/plain', '.json': 'application/json', '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg' };
const JPEG = fs.readFileSync(path.join(FIXTURES, 'cover.jpg'));
const BIGPNG = fs.readFileSync(path.join(__dirname, 'fixtures', 'tags', 'big.png'));

let candCount = 3;   // iTunes 検索（アート候補）の件数
let mbArt = false;   // MusicBrainz 経由のアート候補を返すか
let itunesOrder = false; // Lookup で DB 曲順（Song Two=1, Song One=2）を返すか
let bigArt = false;  // 候補画像を大きな PNG（リサイズ経路テスト用）にするか
let badArt = false;  // 候補画像 URL を 404 にする（画像取得失敗テスト用）
let stubFail = false; // スタブ API が 500 を返す（ネットワーク失敗テスト用）
let oldLm = false;   // アプリ資産に古い Last-Modified を付ける（P24: ヒューリスティック・キャッシュの再現）
let bcSearchMode = 'absent'; // 検索リレースタブの挙動（P30）: absent=404 / ok / challenge
let discogsMode = 'ok'; // Discogs リレースタブの挙動（P31）: ok / notoken
let youtubeMode = 'ok'; // YouTube リレースタブの挙動（P34）: ok / nokey
let ytmMode = 'none'; // YTM ジャケスタブの挙動（P36）: ok / none / unavailable
let mbBusy = 0;      // MB アーティスト検索が busy 応答を返す残り回数（P29）
let mbEmpty = false; // MB アーティスト検索が空を返す（P29: Discogs フォールバック）
let noCacheHdrs = false; // アプリ資産に Cache-Control: no-cache を付ける（P24/P25: 修正後のサーバ相当）
// ヒューリスティック鮮度（年齢の10%）がテスト中ずっと「新鮮」になるよう30日前で固定
const OLD_LM_DATE = new Date(Date.now() - 30 * 24 * 3600 * 1000).toUTCString();

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  res.setHeader('Access-Control-Allow-Origin', '*');
  // CORS プリフライト（Discogs スタブは Authorization ヘッダ付きで呼ばれる）
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, accept, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }
  const json = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

  if (p === '/setcount') { candCount = parseInt(u.searchParams.get('n') || '3', 10); res.writeHead(200); res.end('count=' + candCount); return; }
  if (p === '/setmb') { mbArt = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('mb=' + mbArt); return; }
  if (p === '/setorder') { itunesOrder = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('order=' + itunesOrder); return; }
  if (p === '/setbig') { bigArt = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('big=' + bigArt); return; }
  if (p === '/setbadart') { badArt = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('badart=' + badArt); return; }
  if (p === '/setfail') { stubFail = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('fail=' + stubFail); return; }
  if (p === '/setoldlm') { oldLm = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('oldlm=' + oldLm); return; }
  if (p === '/setbcsearch') { bcSearchMode = u.searchParams.get('mode') || 'absent'; res.writeHead(200); res.end('bcsearch=' + bcSearchMode); return; }
  if (p === '/setdiscogs') { discogsMode = u.searchParams.get('mode') || 'ok'; res.writeHead(200); res.end('discogs=' + discogsMode); return; }
  if (p === '/setyoutube') { youtubeMode = u.searchParams.get('mode') || 'ok'; res.writeHead(200); res.end('youtube=' + youtubeMode); return; }
  if (p === '/setytm') { ytmMode = u.searchParams.get('mode') || 'none'; res.writeHead(200); res.end('ytm=' + ytmMode); return; }
  if (p === '/setmbbusy') { mbBusy = parseInt(u.searchParams.get('n') || '0', 10); res.writeHead(200); res.end('mbbusy=' + mbBusy); return; }
  if (p === '/setmbempty') { mbEmpty = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('mbempty=' + mbEmpty); return; }
  if (p === '/setnocache') { noCacheHdrs = u.searchParams.get('on') === '1'; res.writeHead(200); res.end('nocache=' + noCacheHdrs); return; }
  if (stubFail && p.startsWith('/stub/')) { res.writeHead(500); res.end('stub error'); return; }

  // iTunes Search（entity=album）: アート候補。collectionId 付きで Lookup に進める形
  if (p === '/stub/itunes-search') {
    // P36: term にトラック名（Beta Song）が含まれる検索はアルバム候補ゼロ
    // （タイトル曲以外はアルバム名検索で当たらないことの再現）
    if ((u.searchParams.get('term') || '').includes('Beta Song')) { json({ resultCount: 0, results: [] }); return; }
    if (bigArt) {
      json({ resultCount: 1, results: [{ artistName: 'Test Artist', collectionName: 'Test Album', collectionId: 12345, trackCount: 3, artworkUrl100: `http://127.0.0.1:${server.address().port}/big.png` }] });
      return;
    }
    if (badArt) {
      json({ resultCount: 1, results: [{ artistName: 'Test Artist', collectionName: 'Test Album', collectionId: 12345, trackCount: 3, artworkUrl100: `http://127.0.0.1:${server.address().port}/missing-art.png` }] });
      return;
    }
    const results = [];
    for (let i = 0; i < candCount; i++) {
      results.push({
        artistName: 'Test Artist', collectionName: 'Test Album', collectionId: 12345, trackCount: 3,
        artworkUrl100: `http://127.0.0.1:${server.address().port}/cand/${i}/100x100bb.jpg`,
      });
    }
    json({ resultCount: results.length, results });
    return;
  }
  // iTunes Lookup（entity=song）: 曲順 DB
  if (p === '/stub/itunes-lookup') {
    const tracks = itunesOrder
      ? [
          { wrapperType: 'track', kind: 'song', trackName: 'Song One', discNumber: 1, trackNumber: 2 },
          { wrapperType: 'track', kind: 'song', trackName: 'Song Two', discNumber: 1, trackNumber: 1 },
        ]
      : [
          { wrapperType: 'track', kind: 'song', trackName: 'Alpha Song', discNumber: 1, trackNumber: 1 },
          { wrapperType: 'track', kind: 'song', trackName: 'Beta Song', discNumber: 1, trackNumber: 2 },
          { wrapperType: 'track', kind: 'song', trackName: 'Gamma Song', discNumber: 1, trackNumber: 3 },
        ];
    json({ resultCount: tracks.length + 1, results: [{ wrapperType: 'collection', collectionId: 12345 }, ...tracks] });
    return;
  }
  // MusicBrainz release-group 検索（アート候補・曲順の両方から呼ばれる）
  if (p === '/stub/mb-rg') { json({ 'release-groups': mbArt ? [{ id: 'rg-test-1' }] : [] }); return; }
  // MusicBrainz アーティスト検索／URL relations（リゾルバ層・P19 用）
  if (p === '/stub/mb-artist-search') {
    if (mbBusy > 0) { mbBusy--; json({ error: 'The MusicBrainz web server is currently busy. Please try again later.' }); return; }
    if (mbEmpty) { json({ artists: [] }); return; }
    json({ artists: [{ id: 'mb-test-1', name: 'Test Artist', score: 100 }] });
    return;
  }
  // Discogs アーティスト検索（P29: MB で同定できない場合のフォールバック用）
  if (p === '/stub/discogs-artist-search') {
    json({ pagination: { page: 1, pages: 1, per_page: 10, items: 1 }, results: [{ id: 555, type: 'artist', title: 'Test Artist' }] });
    return;
  }
  if (p === '/stub/mb-artist-rels') {
    json({ id: 'mb-test-1', name: 'Test Artist', relations: [
      { type: 'discogs', url: { resource: 'https://www.discogs.com/artist/999' } },
      { type: 'bandcamp', url: { resource: 'https://testartist.bandcamp.com/' } },
    ] });
    return;
  }
  // Discogs リリース一覧（公式ドキュメントの形。P19 用）
  if (p === '/stub/discogs-releases') {
    json({ pagination: { page: 1, pages: 1, per_page: 100, items: 2 }, releases: [
      { id: 101, title: 'Test Album', year: 2021, type: 'master', role: 'Main', thumb: '', resource_url: 'https://api.discogs.com/masters/101' },
      { id: 104, title: 'Vinyl Only EP', year: 2019, type: 'release', role: 'Main', thumb: '', resource_url: 'https://api.discogs.com/releases/104' },
    ] });
    return;
  }
  if (p === '/stub/mb-rg-detail') { json({ releases: [] }); return; }
  // PWA 用リレー（同 origin の /player/relay/bc-music.py）のスタブ（P21 用）。
  // 実リレーと同じく /music の HTML を JSON で返す（url の中身は見ない）
  if (p === '/relay/bc-music.py') {
    const html = '<ul class="music-grid">'
      + '<li data-item-id="album-111"><a href="/album/test-album"><img src="https://f4.bcbits.com/img/a0000000111_3.jpg"><p class="title">Test Album</p></a></li>'
      + '<li data-item-id="album-222"><a href="/album/bc-only-single"><img src="https://f4.bcbits.com/img/a0000000222_3.jpg"><p class="title">BC Only Single</p></a></li>'
      + '</ul>';
    json({ status: 'ok', html, cached: false });
    return;
  }
  // PWA 用キーワード検索リレー（同 origin の /player/relay/bc-search.py）のスタブ（P30 用）。
  // mode=ok では /music スタブと照合できる testartist の検索結果 HTML を返し、
  // mode=challenge では実リレーと同じく reason="challenge" を返す。
  // 既定（absent）は 404 で、P21/P29 等は従来どおりリゾルバ経路に落ちる。
  if (p === '/relay/bc-search.py') {
    if (bcSearchMode === 'ok') {
      const html = '<ul class="search-results"><li class="searchresult"><div class="result-info">'
        + '<div class="art"><a href="https://testartist.bandcamp.com/album/test-album"><img src="https://f4.bcbits.com/img/a0000000111_3.jpg"></a></div>'
        + '<div class="heading"><a href="https://testartist.bandcamp.com/album/test-album"><div class="itemtype">ALBUM</div><div class="title">Relay Search Album</div></a></div>'
        + '<div class="subhead">by <a href="https://testartist.bandcamp.com">Test Artist</a></div>'
        + '</div></li></ul>';
      json({ status: 'ok', html, cached: false });
    } else if (bcSearchMode === 'challenge') {
      json({ status: 'error', reason: 'challenge' });
    } else {
      res.writeHead(404); res.end('nf');
    }
    return;
  }
  // Discogs リレー（同 origin の /player/relay/discogs.py）のスタブ。
  // 実リレーと同じく Discogs の応答を {"status":"ok","json":...} で包んで
  // 返し、mode=notoken では reason="token-not-configured" を返す。
  // ペイロードは従来の /stub/discogs-* と同じ形。
  if (p === '/relay/discogs.py') {
    if (discogsMode === 'notoken') { json({ status: 'error', reason: 'token-not-configured' }); return; }
    const op = u.searchParams.get('op');
    if (op === 'search') {
      json({ status: 'ok', json: { pagination: { page: 1, pages: 1, per_page: 10, items: 1 }, results: [{ id: 555, type: 'artist', title: 'Test Artist' }] } });
    } else if (op === 'image') {
      // ジャケ正面（images[0]）高解像度 uri のスタブ（実リレーと同じ形）
      const id = u.searchParams.get('id') || '';
      json({ status: 'ok', json: { image: { uri: 'https://i.discogs.com/stub' + id + '/rs:fit/g:sm/q:90/h:600/w:600/cover.jpeg', uri150: 'https://i.discogs.com/stub' + id + '150.jpeg', width: 600, height: 600 } } });
    } else if (op === 'releases') {
      json({ status: 'ok', json: { pagination: { page: 1, pages: 1, per_page: 100, items: 2 }, releases: [
        { id: 101, title: 'Test Album', year: 2021, type: 'master', role: 'Main', thumb: '', resource_url: 'https://api.discogs.com/masters/101' },
        { id: 104, title: 'Vinyl Only EP', year: 2019, type: 'release', role: 'Main', thumb: '', resource_url: 'https://api.discogs.com/releases/104' },
      ] } });
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'error', reason: 'op' }));
    }
    return;
  }
  // YouTube 検索リレー（同 origin の /player/relay/youtube.py）のスタブ。
  // 実リレーと同じく Data API の応答を {"status":"ok","json":...} で包んで
  // 返し、mode=nokey では reason="key-not-configured" を返す（P34）。
  if (p === '/relay/youtube.py') {
    if (u.searchParams.get('op') === 'ytmsearch') {
      // ジャケ取得第1段（YouTube Music）のスタブ。mode は /setytm で切替。
      // ok ではカラオケ候補を先に返し、クライアントの照合で弾かれることも見る。
      if (ytmMode === 'unavailable') { json({ status: 'error', reason: 'ytmusic-unavailable' }); return; }
      if (ytmMode === 'ok') {
        json({ status: 'ok', json: [
          { title: 'Beta Song', artists: ['Karaoke Kings'], album: 'Beta Song (Karaoke Version)', albumId: 'MPREb_k', thumb: `http://127.0.0.1:${server.address().port}/ytmthumb-karaoke=w120-h120-l90-rj` },
          { title: 'Beta Song', artists: ['Test Artist'], album: 'Test Album', albumId: 'MPREb_x', thumb: `http://127.0.0.1:${server.address().port}/ytmthumb=w120-h120-l90-rj` },
        ] });
        return;
      }
      json({ status: 'ok', json: [
        { title: 'Beta Song', artists: ['Someone Else'], album: 'Other Album', albumId: 'MPREb_y', thumb: `http://127.0.0.1:${server.address().port}/ytmthumb=w120-h120-l90-rj` },
      ] });
      return;
    }
    if (youtubeMode === 'nokey') { json({ status: 'error', reason: 'key-not-configured' }); return; }
    if (u.searchParams.get('op') !== 'search') { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ status: 'error', reason: 'op' })); return; }
    json({ status: 'ok', json: { items: [
      { id: { kind: 'youtube#video', videoId: 'dQw4w9WgXcQ' }, snippet: { title: 'Fake Artist - Fake Song', channelTitle: 'Fake Artist', thumbnails: { default: { url: 'http://127.0.0.1/cand/1.jpg' } } } },
      { id: { kind: 'youtube#video', videoId: 'bbbbbbbbbbb' }, snippet: { title: 'Second &amp; Song', channelTitle: 'Second Artist', thumbnails: {} } },
    ] } });
    return;
  }
  if (p === '/stub/caa') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return; }
  // YTM ジャケ／動画サムネイルの受け先（実寸のある画像を返し、プレース
  // ホルダ誤判定や読み込みエラーの競合を避ける）
  if (p.startsWith('/ytmthumb') || p === '/stub/ytimg') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(BIGPNG); return; }
  if (p.startsWith('/cand/')) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); res.end(JPEG); return; }
  if (p.startsWith('/files/')) {
    const f = path.join(FIXTURES, p.slice(7));
    if (!f.startsWith(FIXTURES) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
    return;
  }
  if (p.startsWith('/tags/')) {
    const TAGS = path.join(__dirname, 'fixtures', 'tags');
    const f = path.join(TAGS, p.slice(6));
    if (!f.startsWith(TAGS) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
    return;
  }
  if (p === '/big.png') {
    const f = path.join(__dirname, 'fixtures', 'tags', 'big.png');
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(fs.readFileSync(f));
    return;
  }
  let file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  const hdrs = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' };
  // キャッシュ検証モード（P24/P25）: 実サーバの事故条件と修正後条件を再現する。
  // sw.js 自身は SW の更新チェック経路の対象なので oldLm の対象外にする
  if (noCacheHdrs) hdrs['Cache-Control'] = 'no-cache';
  else if (oldLm && !p.endsWith('/sw.js')) hdrs['Last-Modified'] = OLD_LM_DATE;
  res.writeHead(200, hdrs);
  res.end(fs.readFileSync(file));
});
const PORT = process.env.TEST_PORT ? parseInt(process.env.TEST_PORT, 10) : 8932;
server.listen(PORT, '127.0.0.1', () => console.log('test server on ' + PORT));
