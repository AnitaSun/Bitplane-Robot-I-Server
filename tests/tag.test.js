// ID3 タグ読み取りクラスタ（Node / music-metadata 11.12.3 = アプリが使うのと同じ版）
// 現行挙動を正として固定する。化け系は「現行＝化ける」を固定し、TEST_PLAN/報告で別記する。
// 実行: node tests/tag.test.js（run.js からも呼ばれる）
import { parseBuffer } from 'music-metadata';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'tags');
let pass = 0, fail = 0;
const failures = [];
function log(name, ok, extra) {
  if (ok) { pass++; console.log('PASS', name); }
  else { fail++; failures.push(name); console.log('FAIL', name, extra || ''); }
}
async function parse(name) {
  const buf = fs.readFileSync(path.join(DIR, name));
  return parseBuffer(new Uint8Array(buf), { mimeType: 'audio/mpeg' });
}
const JP = { title: 'タイトル曲', artist: 'アーティスト名', album: 'アルバム名' };

// --- 文字コード ---
{
  const m = await parse('t23_utf16bom.mp3');
  log('G01 v2.3 UTF-16(BOM有) 日本語が正しく読める', m.common.title === JP.title && m.common.artist === JP.artist && m.common.album === JP.album);
  log('G02 v2.3 UTF-16 TRCK=2 が読める', m.common.track.no === 2);
}
{
  const m = await parse('t24_utf8.mp3');
  log('G03 v2.4 UTF-8 日本語が正しく読める', m.common.title === JP.title && m.common.artist === JP.artist && m.common.album === JP.album);
}
{
  const m = await parse('t23_utf8.mp3');
  log('G04 v2.3 + encoding3(UTF-8) 日本語が正しく読める', m.common.title === JP.title && m.common.album === JP.album);
}
{
  const m = await parse('t23_latin1.mp3');
  log('G05 v2.3 ISO-8859-1 ラテン文字が正しく読める', m.common.title === 'Café del Mar' && m.common.artist === 'Artïst Ü' && m.common.album === 'Albüm');
}
{
  const m = await parse('t22_utf16.mp3');
  log('G06 v2.2 UTF-16 日本語が正しく読める', m.common.title === JP.title && m.common.artist === JP.artist);
}
{
  // 現行挙動の固定: SJIS バイト列は latin1 として解釈され化ける（仕様として怪しい点・報告別記）
  const m = await parse('t23_sjis.mp3');
  const t = m.common.title || '';
  log('G07 v2.3 SJISバイト列は現行では化ける（0x83 0x5E… で始まる）', t !== JP.title && t.charCodeAt(0) === 0x83 && t.charCodeAt(1) === 0x5e);
}
{
  // 現行挙動の固定: encoding 2 (UTF-16BE・BOMなし) は現行では化ける（仕様として怪しい点・報告別記）
  const m = await parse('t23_utf16be.mp3');
  const t = m.common.title || '';
  log('G08 v2.3 encoding2(UTF-16BE)は現行では化ける', t !== JP.title && t.length === JP.title.length && t.length > 0);
}
// --- 形式 ---
{
  const m = await parse('t1only.mp3');
  log('G09 ID3v1のみ: title/artist/album が読める', m.common.title === 'V1 Title' && m.common.artist === 'V1 Artist' && m.common.album === 'V1 Album');
}
{
  const m = await parse('t_notitle.mp3');
  log('G10 TIT2欠落: title は undefined（アプリ側でファイル名にフォールバック）', m.common.title === undefined && m.common.artist === 'Only Artist' && m.common.album === 'Only Album');
}
{
  const m = await parse('t_trackfmt.mp3');
  log('G11 TRCK "3/12" / TPOS "1/2" の解釈', m.common.track.no === 3 && m.common.track.of === 12 && m.common.disk.no === 1 && m.common.disk.of === 2);
}
// --- 壊れたタグ（例外で落ちないこと） ---
for (const [name, id] of [['t_broken.mp3', 'G12'], ['t_overrun.mp3', 'G13'], ['t_truncated.mp3', 'G14']]) {
  let threw = false, m = null;
  try { m = await parse(name); } catch (e) { threw = true; }
  log(`${id} ${name}: パースが例外を投げず結果を返す`, !threw && !!m);
}
{
  const m = await parse('t_broken.mp3');
  log('G15 フレームサイズ異常でも読めるフレームは読む (title=Broken)', m.common.title === 'Broken');
}
// --- 埋め込みアート抽出 ---
{
  const m = await parse('t_apic_png.mp3');
  const p = (m.common.picture || [])[0];
  log('G16 APIC PNG が抽出できる', !!p && p.format === 'image/png' && p.data.length === 70);
}
{
  const m = await parse('t_apic_multi.mp3');
  const pics = m.common.picture || [];
  log('G17 APIC複数: 先頭が front (jpeg)、2枚目が back (png)', pics.length === 2 && pics[0].format === 'image/jpeg' && pics[1].format === 'image/png');
}
{
  const m = await parse('t_apic_big.mp3');
  const p = (m.common.picture || [])[0];
  log('G18 APIC 100KB超でも抽出できる', !!p && p.data.length > 100 * 1024);
}
console.log(`TAG SUMMARY: pass=${pass} fail=${fail}`);
if (failures.length) console.log('FAILURES:', failures.join(' | '));
process.exit(fail ? 1 : 0);
