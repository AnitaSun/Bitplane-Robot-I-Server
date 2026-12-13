// /player/ ルートの3ファイル（index.html / panel.html / sw.js）を、
// 版フォルダ（/player/vXX/）の実ページから生成する。
// 使い方: node tools/gen-root.js [版フォルダ名] [版ラベル]
//   例: node tools/gen-root.js v60
//       node tools/gen-root.js v60 v61   … E2E の版上げシミュレーション用
//                                        （フォルダはそのまま、スタンプだけ次版）
//
// 構造（2026-12-13、origin バー対策の本丸）:
//   - 入口 URL は /player/ と /player/panel.html で固定し、リダイレクトしない
//     （リダイレクト先の版フォルダをインストールすると、版切替のたびに
//     scope 外判定で origin バーが出る）。
//   - 資産（js/css/フラグメント/manifest/アイコン）は全部版フォルダに
//     閉じ込め、ルートページは <base href="./vXX/"> でそれらを指す。
//     ページの URL は /player/ のまま、相対解決だけ版フォルダ基準になる。
//   - Service Worker だけは scope の都合でルート（/player/sw.js）に置き、
//     ルートページ＋版フォルダ資産をまとめてプリキャッシュする。
//   - ルートページには var CURRENT = "vXX"; を埋め込む（appupdate.js の
//     版照合と tests/run.js の対象版導出が読む）。
// 版フォルダ側の index.html / panel.html / sw.js を変更したら、
// gen-sw-manifest.js の後に必ずこれも実行すること。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const folder = process.argv[2] || 'v60';
const label = process.argv[3] || folder;
const appDir = path.join(ROOT, folder);

function genPage(name) {
  let html = fs.readFileSync(path.join(appDir, name), 'utf8');
  if (label !== folder) html = html.split(folder).join(label);
  const marker = '<meta charset="utf-8">\n';
  if (!html.includes(marker)) { console.error('charset meta が見つかりません: ' + name); process.exit(1); }
  const head = marker
    + '<!-- このページは tools/gen-root.js が ' + folder + '/' + name + ' から生成する。手で編集しない。\n'
    + '     入口 URL は /player/ で固定し、資産は <base> 経由で版フォルダに閉じ込める。 -->\n'
    + '<base href="./' + folder + '/">\n'
    + '<script>var CURRENT = "' + label + '";</script>\n';
  return html.replace(marker, head);
}

const indexHtml = genPage('index.html');
const panelHtml = genPage('panel.html');
fs.writeFileSync(path.join(ROOT, 'index.html'), indexHtml);
fs.writeFileSync(path.join(ROOT, 'panel.html'), panelHtml);

// ルート SW: 版フォルダ sw.js の SHELL / ASSET_HASHES を、ルート基準の
// パス（./ = ルートページ、./panel.html、残りは ./vXX/...）へ写す。
const sw = fs.readFileSync(path.join(appDir, 'sw.js'), 'utf8');
const shellM = sw.match(/const SHELL = \[([\s\S]*?)\];/);
if (!shellM) { console.error('SHELL が見つかりません: ' + folder + '/sw.js'); process.exit(1); }
const entries = [...shellM[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);

const rootEntries = [];
const hashes = {};
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
for (const entry of entries) {
  const rel = entry.replace(/^\.\//, '');
  let rootEntry, buf;
  if (rel === '' || rel === 'index.html') {
    rootEntry = entry; buf = Buffer.from(indexHtml);
  } else if (rel === 'panel.html') {
    rootEntry = entry; buf = Buffer.from(panelHtml);
  } else {
    rootEntry = './' + folder + '/' + rel;
    buf = fs.readFileSync(path.join(appDir, rel));
  }
  if (hashes[rootEntry]) continue; // SHELL 内の重複（bandcamp-parse.js 等）を畳む
  rootEntries.push(rootEntry);
  hashes[rootEntry] = sha(buf);
}

let out = sw;
// 版ラベルがフォルダ名と違う場合（E2E シミュレーション）も、資産パス
// （./vXX/...）はフォルダのまま。差し替えるのはキャッシュ名だけ
if (label !== folder) out = out.replace('square-player-' + folder, 'square-player-' + label);
out = out.replace(/\/\* ASSET_MANIFEST:BEGIN[\s\S]*?\/\* ASSET_MANIFEST:END \*\//,
  '/* ASSET_MANIFEST:BEGIN （tools/gen-root.js が生成。手で編集しない） */\n'
  + 'const ASSET_HASHES = {\n'
  + Object.entries(hashes).map(([k, v]) => `  "${k}": "${v}",`).join('\n')
  + '\n};\n/* ASSET_MANIFEST:END */');
out = out.replace(/const SHELL = \[[\s\S]*?\];/,
  'const SHELL = [\n' + rootEntries.map((e) => `  "${e}",`).join('\n') + '\n];');
out = '// /player/sw.js — ルート Service Worker（スコープ /player/）。\n'
  + '// tools/gen-root.js が ' + folder + '/sw.js から生成する。手で編集しない。\n'
  + '// ルートページ（./ と ./panel.html）と版フォルダ資産（./' + folder + '/...）を\n'
  + '// まとめてプリキャッシュし、ハッシュ検証を通った版だけを有効化する。\n'
  + out;
fs.writeFileSync(path.join(ROOT, 'sw.js'), out);
console.log(`root pages + sw generated for ${folder} (${label}): ${rootEntries.length} assets`);
