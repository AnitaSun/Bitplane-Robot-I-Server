// Bitplane Robot I テスト用フィクスチャ生成
// 最小構成の MP3（ID3v2.2 / v2.3 / v2.4 / タグ無し）を tests/fixtures/files/ に作る。
// 実行: node tests/fixtures/genmp3.js
const fs = require('fs');
const path = require('path');
const OUT = path.join(__dirname, 'files');
fs.mkdirSync(OUT, { recursive: true });

// ---- 共通: MPEG1 Layer III 128kbps フレーム（417 バイト）× n ----
function audioFrames(n) {
  const frame = Buffer.alloc(417);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x00;
  return Buffer.concat(Array.from({ length: n }, () => frame));
}
function syncsafe(size) {
  return Buffer.from([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
}
function id3Header(ver, bodySize) {
  const head = Buffer.alloc(10);
  head.write('ID3', 0, 'ascii');
  head[3] = ver; head[4] = 0x00; head[5] = 0x00;
  head.set(syncsafe(bodySize), 6);
  return head;
}
// ---- v2.3 / v2.4 テキストフレーム（ISO-8859-1） ----
function textFrame23(id, text, ver) {
  const body = Buffer.concat([Buffer.from([0x00]), Buffer.from(text, 'latin1')]);
  const h = Buffer.alloc(10);
  h.write(id, 0, 'ascii');
  if (ver === 4) h.set(syncsafe(body.length), 4); else h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}
function makeTagged(ver, tags, nFrames) {
  const frames = [];
  if (tags.title) frames.push(textFrame23('TIT2', tags.title, ver));
  if (tags.artist) frames.push(textFrame23('TPE1', tags.artist, ver));
  if (tags.album) frames.push(textFrame23('TALB', tags.album, ver));
  if (tags.track) frames.push(textFrame23('TRCK', String(tags.track), ver));
  if (tags.disc) frames.push(textFrame23('TPOS', String(tags.disc), ver));
  const body = Buffer.concat(frames);
  return Buffer.concat([id3Header(ver, body.length), body, audioFrames(nFrames)]);
}
// ---- v2.2 テキストフレーム（3文字ID＋3バイトサイズ） ----
function textFrame22(id3, text) {
  const body = Buffer.concat([Buffer.from([0x00]), Buffer.from(text, 'latin1')]);
  const h = Buffer.alloc(6);
  h.write(id3, 0, 'ascii');
  h[3] = (body.length >> 16) & 0xff; h[4] = (body.length >> 8) & 0xff; h[5] = body.length & 0xff;
  return Buffer.concat([h, body]);
}
function makeV22(tags, nFrames) {
  const frames = [];
  if (tags.title) frames.push(textFrame22('TT2', tags.title));
  if (tags.artist) frames.push(textFrame22('TP1', tags.artist));
  if (tags.album) frames.push(textFrame22('TAL', tags.album));
  if (tags.track) frames.push(textFrame22('TRK', String(tags.track)));
  const body = Buffer.concat(frames);
  return Buffer.concat([id3Header(2, body.length), body, audioFrames(nFrames)]);
}

const F = (name, buf) => { fs.writeFileSync(path.join(OUT, name), buf); console.log(name, buf.length); };
// 再生系テスト用は約5.2秒（200フレーム）、短いものは約1秒（40フレーム）
const LONG = 200, SHORT = 40;

// アルバムA: 正常なタグ・曲番号（3曲）
F('a1.mp3', makeTagged(3, { title: 'Alpha Song', artist: 'Test Artist', album: 'Test Album', track: 1 }, LONG));
F('a2.mp3', makeTagged(3, { title: 'Beta Song', artist: 'Test Artist', album: 'Test Album', track: 2 }, LONG));
F('a3.mp3', makeTagged(3, { title: 'Gamma Song', artist: 'Test Artist', album: 'Test Album', track: 3 }, LONG));
// アルバムB: 2曲（シャッフル決定性テスト用）
F('b1.mp3', makeTagged(3, { title: 'Delta Song', artist: 'Test Artist', album: 'Second Album', track: 1 }, LONG));
F('b2.mp3', makeTagged(3, { title: 'Epsilon Song', artist: 'Test Artist', album: 'Second Album', track: 2 }, LONG));
// 曲番号が重複してタグだけでは順序が決まらないアルバム（DB 順テスト用）
F('d1.mp3', makeTagged(3, { title: 'Song One', artist: 'Dup Artist', album: 'Dup Album', track: 1 }, SHORT));
F('d2.mp3', makeTagged(3, { title: 'Song Two', artist: 'Dup Artist', album: 'Dup Album', track: 1 }, SHORT));
// v2.2 / v2.4 タグ
F('v22.mp3', makeV22({ title: 'Old Song', artist: 'Old Artist', album: 'Old Album', track: 1 }, SHORT));
F('v24.mp3', makeTagged(4, { title: 'Future Song', artist: 'Future Artist', album: 'Future Album', track: 1 }, SHORT));
// コンピレーション: 曲ごとにアーティストが違い、明示アルバム名タグだけが共通
// （albumartist / compilation フラグ無し。検索の「アルバム全曲」導線テスト用）
F('c1.mp3', makeTagged(3, { title: 'Comp Song One', artist: 'Comp Artist A', album: 'Comp Album', track: 1 }, LONG));
F('c2.mp3', makeTagged(3, { title: 'Comp Song Two', artist: 'Comp Artist B', album: 'Comp Album', track: 2 }, LONG));
F('c3.mp3', makeTagged(3, { title: 'Comp Song Three', artist: 'Comp Artist C', album: 'Comp Album', track: 3 }, LONG));
// タグ無し（ファイル名フォールバック＋フォルダ単位アルバム用）
F('plain1.mp3', audioFrames(SHORT));
F('plain2.mp3', audioFrames(SHORT));
// フォルダカバー用 JPEG（1x1）
F('cover.jpg', Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==', 'base64'));
console.log('fixtures done');
