// ID3 書き込みラウンドトリップ（アプリ自前ライター buildTaggedFile → music-metadata 再読み込み）
// 実行: node tests/write.test.js（run.js からも呼ばれる）
import { parseBuffer } from 'music-metadata';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'v60', 'common', 'id3.js'), 'utf8');
function sliceBetween(a, b) {
  const i = SRC.indexOf(a), j = SRC.indexOf(b);
  if (i < 0 || j < 0 || j <= i) throw new Error('slice markers not found: ' + a);
  return SRC.slice(i, j);
}
// アプリの ID3 読み書きブロックをそのまま取り出して評価する（マーカーは tests/unit.js と同じ）
const id3src = sliceBetween('// ---------- 【共通】ID3v2 の読み書き', '// ---------- /ID3v2 の読み書き ----------');
const api = new Function(id3src + '\nreturn { parseId3v2, buildTaggedFile };')();

let pass = 0, fail = 0;
const failures = [];
function log(name, ok, extra) {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; failures.push(name); console.log('FAIL', name, extra || ''); }
}
const TDIR = path.join(HERE, 'fixtures', 'tags');
const FDIR = path.join(HERE, 'fixtures', 'files');
const read = (d, n) => fs.readFileSync(path.join(d, n));
const JPEG = read(FDIR, 'cover.jpg');
const JP = { title: 'タイトル曲', artist: 'アーティスト名', album: 'アルバム名' };
const IMG = { bytes: new Uint8Array(read(FDIR, 'cover.jpg')), mime: 'image/jpeg' };
async function reread(buf) {
  return parseBuffer(new Uint8Array(buf), { mimeType: 'audio/mpeg' });
}

// W01: タグなしファイル + 日本語メタ → 埋め込み → 再読み込みで一致（ライターの UTF-16 経路）
{
  const plain = read(FDIR, 'plain1.mp3');
  const out = api.buildTaggedFile(plain, IMG, { title: JP.title, artist: JP.artist, album: JP.album, trackNo: 5 });
  const m = await reread(out);
  log('W01 タグなし+日本語: title/artist/album が化けず一致', m.common.title === JP.title && m.common.artist === JP.artist && m.common.album === JP.album, JSON.stringify(m.common.title));
  log('W02 タグなし+日本語: アートが入り、TRCK は書かれない（現行仕様として固定）', m.common.track.no === null && (m.common.picture || []).length === 1 && m.common.picture[0].data.length === JPEG.length);
}
// W03: v2.3 UTF-16 ファイルへ埋め込み → 日本語が壊れない
{
  const src = read(TDIR, 't23_utf16bom.mp3');
  const out = api.buildTaggedFile(src, IMG, JP);
  const m = await reread(out);
  log('W03 v2.3 UTF-16へ埋め込み後も日本語一致', m.common.title === JP.title && m.common.artist === JP.artist && m.common.album === JP.album, JSON.stringify(m.common.title));
  log('W04 v2.3 UTF-16: 既存 TRCK=2 が保持される', m.common.track.no === 2);
}
// W05: 既存の他フレーム保持（TCON / TPE2）
{
  const tagged = read(TDIR, 't_frames.mp3'); // TCON=Rock / TPE2=Album Artist を含む
  const before = await reread(tagged);
  const out = api.buildTaggedFile(tagged, IMG, { title: 'Frame Song', artist: 'Frame Artist', album: 'Frame Album', trackNo: 1 });
  const after = await reread(out);
  log('W05 既存フレーム保持: genre が埋め込み後も一致', JSON.stringify(before.common.genre) === JSON.stringify(after.common.genre) && (after.common.genre || []).includes('Rock'), JSON.stringify(after.common.genre));
  const frames = api.parseId3v2(new Uint8Array(out)).frames.map((f) => f.id);
  log('W06 既存フレーム保持: TPE2 が残り、APIC は1つだけ', frames.includes('TPE2') && frames.filter((x) => x === 'APIC').length === 1, frames.join(','));
}
// W07: v2.2 → v2.3 へアップグレードして再読み込みできる
{
  const src = read(TDIR, 't22_utf16.mp3');
  const out = api.buildTaggedFile(src, IMG, JP);
  const parsed = api.parseId3v2(new Uint8Array(out));
  const m = await reread(out);
  const srcParsed = api.parseId3v2(new Uint8Array(src));
  log('W07 v2.2→v2.3アップグレード: 元の解析で upgradedFrom=2、出力は version=3', srcParsed.upgradedFrom === 2 && parsed.version === 3, `src=${srcParsed.upgradedFrom} out=${parsed.version}`);
  log('W08 v2.2アップグレード後も日本語タイトル一致', m.common.title === JP.title);
}
// W09: v2.4 は v2.4 のまま
{
  const src = read(TDIR, 't24_utf8.mp3');
  const out = api.buildTaggedFile(src, IMG, JP);
  const parsed = api.parseId3v2(new Uint8Array(out));
  const m = await reread(out);
  log('W09 v2.4は維持され日本語一致', parsed.version === 4 && m.common.title === JP.title);
}
// W10: 既存 APIC が複数あっても、書き込み後は新しい1枚に置き換わる
{
  const src = read(TDIR, 't_apic_multi.mp3');
  const out = api.buildTaggedFile(src, IMG, { title: 'Multi Song' });
  const m = await reread(out);
  log('W10 既存APIC複数 → 書き込み後は1枚に置換', (m.common.picture || []).length === 1 && m.common.picture[0].data.length === JPEG.length);
}
// W11: 触らないテキストフレームの生バイトが保持される
{
  const src = read(TDIR, 't23_utf16bom.mp3');
  const beforeFrames = api.parseId3v2(new Uint8Array(src)).frames;
  const out = api.buildTaggedFile(src, IMG, JP);
  const afterFrames = api.parseId3v2(new Uint8Array(out)).frames;
  const b = beforeFrames.find((f) => f.id === 'TALB');
  const a = afterFrames.find((f) => f.id === 'TALB');
  log('W11 TALB フレームの生バイトがそのまま保持される', !!a && !!b && Buffer.from(a.raw).equals(Buffer.from(b.raw)));
}
console.log(`WRITE SUMMARY: pass=${pass} fail=${fail}`);
if (failures.length) console.log('FAILURES:', failures.join(' | '));
process.exit(fail ? 1 : 0);
