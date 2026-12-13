// ID3 タグ検証クラスタ用フィクスチャ生成
// 形式・文字コード・壊れたタグ・埋め込みアートの組み合わせを tests/fixtures/tags/ に作る。
// 実行: node tests/fixtures/gen-tags.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const iconv = require('iconv-lite');
const OUT = path.join(__dirname, 'tags');
fs.mkdirSync(OUT, { recursive: true });

function audioFrames(n) {
  const frame = Buffer.alloc(417);
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x00;
  return Buffer.concat(Array.from({ length: n }, () => frame));
}
function syncsafe(size) { return Buffer.from([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]); }
function id3Header(ver, bodySize) {
  const h = Buffer.alloc(10);
  h.write('ID3', 0, 'ascii'); h[3] = ver; h[4] = 0; h[5] = 0;
  h.set(syncsafe(bodySize), 6);
  return h;
}
// テキストフレーム本文（encoding: 0=latin1, 1=UTF-16 BOM, 2=UTF-16BE, 3=UTF-8）
function textBody(enc, text) {
  if (enc === 0) return Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
  if (enc === 1) {
    const le = iconv.encode(text, 'utf16le');
    return Buffer.concat([Buffer.from([1, 0xff, 0xfe]), le]);
  }
  if (enc === 2) return Buffer.concat([Buffer.from([2]), iconv.encode(text, 'utf16be')]);
  return Buffer.concat([Buffer.from([3]), Buffer.from(text, 'utf8')]);
}
function frame23(id, body, ver) {
  const h = Buffer.alloc(10);
  h.write(id, 0, 'ascii');
  if (ver === 4) h.set(syncsafe(body.length), 4); else h.writeUInt32BE(body.length, 4);
  return Buffer.concat([h, body]);
}
function tagged(ver, frames, nFrames = 40) {
  const body = Buffer.concat(frames);
  return Buffer.concat([id3Header(ver, body.length), body, audioFrames(nFrames)]);
}
function frame22(id3, body) {
  const h = Buffer.alloc(6);
  h.write(id3, 0, 'ascii');
  h[3] = (body.length >> 16) & 0xff; h[4] = (body.length >> 8) & 0xff; h[5] = body.length & 0xff;
  return Buffer.concat([h, body]);
}
const JPEG = fs.readFileSync(path.join(__dirname, 'files', 'cover.jpg'));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
function apic(mime, picType, imgBytes, ver) {
  const body = Buffer.concat([
    Buffer.from([0]), Buffer.from(mime, 'latin1'), Buffer.from([0, picType, 0]), imgBytes,
  ]);
  return frame23('APIC', body, ver);
}
const JP = { title: 'タイトル曲', artist: 'アーティスト名', album: 'アルバム名' };
const F = (name, buf) => { fs.writeFileSync(path.join(OUT, name), buf); console.log(name, buf.length); };

// 文字コード系
F('t23_utf16bom.mp3', tagged(3, [frame23('TIT2', textBody(1, JP.title), 3), frame23('TPE1', textBody(1, JP.artist), 3), frame23('TALB', textBody(1, JP.album), 3), frame23('TRCK', textBody(0, '2'), 3)]));
F('t23_utf16be.mp3', tagged(3, [frame23('TIT2', textBody(2, JP.title), 3), frame23('TPE1', textBody(2, JP.artist), 3), frame23('TALB', textBody(2, JP.album), 3)]));
F('t24_utf8.mp3', tagged(4, [frame23('TIT2', textBody(3, JP.title), 4), frame23('TPE1', textBody(3, JP.artist), 4), frame23('TALB', textBody(3, JP.album), 4)]));
F('t23_utf8.mp3', tagged(3, [frame23('TIT2', textBody(3, JP.title), 3), frame23('TPE1', textBody(3, JP.artist), 3), frame23('TALB', textBody(3, JP.album), 3)]));
F('t23_latin1.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Café del Mar'), 3), frame23('TPE1', textBody(0, 'Artïst Ü'), 3), frame23('TALB', textBody(0, 'Albüm'), 3)]));
{
  // フレーム宣言は ISO-8859-1 だが中身は Shift-JIS（往年の日本語タグの化けパターン）
  const sjis = (s) => Buffer.concat([Buffer.from([0]), iconv.encode(s, 'shift_jis')]);
  F('t23_sjis.mp3', tagged(3, [frame23('TIT2', sjis(JP.title), 3), frame23('TPE1', sjis(JP.artist), 3), frame23('TALB', sjis(JP.album), 3)]));
}
F('t22_utf16.mp3', (() => {
  const frames = [frame22('TT2', textBody(1, JP.title)), frame22('TP1', textBody(1, JP.artist)), frame22('TAL', textBody(1, JP.album))];
  const body = Buffer.concat(frames);
  return Buffer.concat([id3Header(2, body.length), body, audioFrames(40)]);
})());
// ID3v1 のみ（末尾128バイト）
{
  const v1 = Buffer.alloc(128);
  v1.write('TAG', 0, 'ascii');
  v1.write('V1 Title', 3, 'latin1');
  v1.write('V1 Artist', 33, 'latin1');
  v1.write('V1 Album', 63, 'latin1');
  v1.write('1999', 93, 'latin1');
  v1[127] = 17; // genre: Rock
  F('t1only.mp3', Buffer.concat([audioFrames(40), v1]));
}
// 壊れたタグ系
{
  // フレームサイズが実データより巨大
  const body = frame23('TIT2', textBody(0, 'Broken'), 3);
  const bad = Buffer.from(body); bad.writeUInt32BE(999999, 4);
  F('t_broken.mp3', Buffer.concat([id3Header(3, body.length), bad, audioFrames(40)]));
  // タグの途中でファイルが切れている
  const full = tagged(3, [frame23('TIT2', textBody(1, JP.title), 3), frame23('TPE1', textBody(1, JP.artist), 3)]);
  F('t_truncated.mp3', full.subarray(0, 30));
  // ヘッダのタグサイズがファイル全体より大きい
  const body2 = frame23('TIT2', textBody(0, 'Overrun'), 3);
  const h = id3Header(3, body2.length); h.set(syncsafe(500000), 6);
  F('t_overrun.mp3', Buffer.concat([h, body2, audioFrames(40)]));
}
// 欠落・表記揺れ
F('t_frames.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Frame Song'), 3), frame23('TPE1', textBody(0, 'Frame Artist'), 3), frame23('TALB', textBody(0, 'Frame Album'), 3), frame23('TCON', textBody(0, 'Rock'), 3), frame23('TPE2', textBody(0, 'Album Artist'), 3), frame23('TRCK', textBody(0, '1'), 3)]));
F('t_notitle.mp3', tagged(3, [frame23('TPE1', textBody(0, 'Only Artist'), 3), frame23('TALB', textBody(0, 'Only Album'), 3)]));
F('t_trackfmt.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Fmt Song'), 3), frame23('TPE1', textBody(0, 'Fmt Artist'), 3), frame23('TALB', textBody(0, 'Fmt Album'), 3), frame23('TRCK', textBody(0, '3/12'), 3), frame23('TPOS', textBody(0, '1/2'), 3)]));
// 埋め込みアート系
F('t_apic_png.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Png Song'), 3), apic('image/png', 3, PNG, 3)]));
F('t_apic_multi.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Multi Song'), 3), apic('image/jpeg', 3, JPEG, 3), apic('image/png', 4, PNG, 3)]));
{
  const bigImg = Buffer.concat([JPEG, Buffer.alloc(100 * 1024, 7)]);
  F('t_apic_big.mp3', tagged(3, [frame23('TIT2', textBody(0, 'Big Song'), 3), apic('image/jpeg', 3, bigImg, 3)]));
}
// 大きな候補画像（リサイズ経路テスト用）: ノイズ PNG 約1500x1500（非圧縮に近い）
{
  const W = 1500, H = 1500;
  const raw = Buffer.alloc(H * (1 + W * 3));
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8 & 0xff;
  for (let i = 0; i < raw.length; i++) raw[i] = (i % (1 + W * 3) === 0) ? 0 : rnd();
  const crcTable = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0)),
  ]);
  F('big.png', png);
}
console.log('tag fixtures done');
