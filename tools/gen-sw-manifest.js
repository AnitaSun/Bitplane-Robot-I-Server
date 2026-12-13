// 版フォルダ内 sw.js の資産マニフェスト（ASSET_HASHES）を再生成する。
// 使い方: node tools/gen-sw-manifest.js [版フォルダ名]
//   例: node tools/gen-sw-manifest.js v38
// 対象フォルダの sw.js の SHELL 一覧を読み、各ファイルの SHA-256 を計算して
// /* ASSET_MANIFEST:BEGIN */ 〜 /* ASSET_MANIFEST:END */ の間を書き換える。
// 版フォルダ内のファイルを変更したら、デプロイ前に必ず実行すること
// （マニフェストが古いと SW のインストール検証が失敗し、その版が有効化されない）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const ver = process.argv[2] || 'v38';
const appDir = path.join(ROOT, ver);
const swPath = path.join(appDir, 'sw.js');
const sw = fs.readFileSync(swPath, 'utf8');

const m = sw.match(/const SHELL = \[([\s\S]*?)\];/);
if (!m) { console.error('SHELL が見つかりません: ' + swPath); process.exit(1); }
const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);

const hashes = {};
for (const entry of entries) {
  const rel = entry.replace(/^\.\//, '') || 'index.html'; // "./" は index.html として配信される
  const file = path.join(appDir, rel);
  const buf = fs.readFileSync(file);
  hashes[entry] = crypto.createHash('sha256').update(buf).digest('hex');
}

const block = '/* ASSET_MANIFEST:BEGIN （tools/gen-sw-manifest.js が生成。手で編集しない） */\n'
  + 'const ASSET_HASHES = {\n'
  + Object.entries(hashes).map(([k, v]) => `  "${k}": "${v}",`).join('\n')
  + '\n};\n/* ASSET_MANIFEST:END */';

let out;
if (/\/\* ASSET_MANIFEST:BEGIN[\s\S]*?\/\* ASSET_MANIFEST:END \*\//.test(sw)) {
  out = sw.replace(/\/\* ASSET_MANIFEST:BEGIN[\s\S]*?\/\* ASSET_MANIFEST:END \*\//, block);
} else {
  out = sw.replace(/(const CACHE = "[^"]+";\n)/, '$1' + block + '\n');
}
fs.writeFileSync(swPath, out);
console.log(`manifest updated for ${ver}: ${entries.length} assets`);
