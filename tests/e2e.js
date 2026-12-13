// Bitplane Robot I E2E テスト（ヘッドレス Electron）
// ローカルスタブサーバ（tests/server.js）越しに実コードを読み込み、フェイクの
// File System Access ハンドルでフォルダを差し替えて検証する。外部 API は
// webRequest リダイレクトでスタブ化し、ネットワークに依存しない。
// 実行: tests/run.js 経由（直接実行する場合は server.js を先に起動すること）
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'robot-e2e-')));
// VM の出口プロキシが MITM 証明書を使うため、ハーネス内だけ証明書検証を緩める
// （実機の Windows では通常の証明書で読み込める。アプリ本体の変更ではない）
app.commandLine.appendSwitch('ignore-certificate-errors');
// 既存フェーズは日本語 UI 前提のため、ブラウザ言語を ja に固定する
// （i18n の自動判定が en になって文言が変わるのを防ぐ。切替自体は P38 で検証）
app.commandLine.appendSwitch('lang', 'ja');
const PORT = process.env.TEST_PORT || '8932';
const BASE = `http://127.0.0.1:${PORT}/`;
const APP = BASE + 'v62/'; // アプリ本体は版フォルダ配信（ブートは介さず直接開く）

let pass = 0, fail = 0, knownFail = 0;
const failures = [];
let currentWin = null;
function log(ok, id, label, extra) {
  if (ok) { pass++; console.log(`PASS | ${id} | ${label}`); }
  else {
    fail++; failures.push(id + ' ' + label);
    console.log(`FAIL | ${id} | ${label}` + (extra !== undefined ? ' | ' + JSON.stringify(extra) : ''));
  }
}
// 既知のバグを再現するテスト用: 失敗しても fail には数えず KNOWN-FAIL として記録する
// （バグが直ったら PASS として報告されるので、解消に気づける）
function xlog(ok, id, label, extra) {
  if (ok) { pass++; console.log(`PASS | ${id} | ${label}（既知バグが解消している）`); }
  else { knownFail++; console.log(`KNOWN-FAIL | ${id} | ${label}` + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (win, code) => win.webContents.executeJavaScript(code);
async function waitFor(win, expr, timeout = 20000, label = '') {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { if (await js(win, expr)) return true; } catch (e) {}
    await sleep(300);
  }
  console.log('TIMEOUT waiting: ' + label + ' :: ' + expr);
  return false;
}
const disp = (win, sel) => js(win, `getComputedStyle(document.querySelector('${sel}')).display`);
const comp = (win, sel, prop) => js(win, `getComputedStyle(document.querySelector('${sel}')).${prop}`);
const txt = (win, sel) => js(win, `document.querySelector('${sel}').textContent`);
function setStub(pathQ) {
  return new Promise((res) => http.get(`http://127.0.0.1:${PORT}${pathQ}`, (r) => { r.resume(); r.on('end', res); }));
}
function addRedirects(ses) {
  ses.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('itunes.apple.com')) {
        cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      } else if (u.includes('musicbrainz.org')) {
        cb({ redirectURL: BASE + (u.includes('inc=releases') || u.includes('inc=recordings') ? 'stub/mb-rg-detail' : 'stub/mb-rg') });
      } else {
        cb({ redirectURL: BASE + 'stub/caa' });
      }
    }
  );
}
async function newWin(partition, opts = {}) {
  const ses = session.fromPartition(partition);
  if (typeof opts.redirects === 'function') opts.redirects(ses); else addRedirects(ses);
  const win = new BrowserWindow({
    width: 800, height: 780, show: true,
    webPreferences: { session: ses, autoplayPolicy: 'no-user-gesture-required' },
  });
  // v56 からブラウザ版サイドパネルは window.open で子ウィンドウを開く。
  // 既存フェーズは画面内ペイン前提で書かれているため、既定ではポップアップを
  // 拒否して「ブロック時フォールバック（ペイン表示）」の検証として使う。
  // 実子ウィンドウの検証は P40 が allowWindowOpen で明示的に許可する。
  if (!opts.allowWindowOpen) win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.__logs = [];
  win.webContents.on('console-message', (e, level, message) => { win.__logs.push(message); });
  currentWin = win;
  if (opts.ua) win.webContents.setUserAgent(opts.ua);
  // スマホ UA では読み込み直後に about.html へ location.replace されるため、
  // loadURL が ERR_ABORTED で reject されることがある（想定内なので握る）
  await win.loadURL(opts.url || APP).catch(() => {});
  await sleep(1600);
  return win;
}
// フェイクフォルダ（File System Access の疑似ハンドル）を注入する。
// spec: { name, files: [{src, name, delay?, mtime?}], dirs: [spec...], coverSrc? }
// メソッドは非 enumerable にして IndexedDB への structured clone を壊さない。
// 書き込み結果は window.__written[name] = {size, magic, hasApic} で観測できる。
function fakeDirJS(spec) {
  return `(async () => {
    const spec = ${JSON.stringify(spec)};
    window.__written = {};
    async function makeFileEntry(f) {
      const buf = await (await fetch(f.src)).arrayBuffer();
      let stored = buf;
      const e = { kind: 'file', name: f.name };
      Object.defineProperties(e, {
        getFile: { value: async () => { if (f.broken) throw new Error('unreadable file (test)'); if (f.delay) await new Promise((r) => setTimeout(r, f.delay)); return new File([stored], f.name, { type: 'audio/mpeg', lastModified: f.mtime || 1700000000000 }); } },
        requestPermission: { value: async () => (f.denyWrite ? 'denied' : 'granted') },
        queryPermission: { value: async () => 'granted' },
        createWritable: { value: async () => {
          const parts = [];
          return {
            write: async (d) => { parts.push(d instanceof Blob ? await d.arrayBuffer() : (d && d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d)); },
            close: async () => {
              stored = await new Blob(parts).arrayBuffer();
              const u8 = new Uint8Array(stored);
              const head = new TextDecoder('latin1').decode(u8.subarray(0, Math.min(u8.length, 300000)));
              window.__written[f.name] = { size: stored.byteLength, magic: String.fromCharCode(u8[0], u8[1], u8[2]), hasApic: head.includes('APIC') };
            },
            abort: async () => {}, seek: async () => {}, truncate: async () => {},
          };
        } },
      });
      return e;
    }
    async function makeDir(s) {
      const entries = [];
      for (const f of s.files || []) entries.push(await makeFileEntry(f));
      if (s.coverSrc) {
        const cb = await (await fetch(s.coverSrc)).arrayBuffer();
        const ce = { kind: 'file', name: 'cover.jpg' };
        Object.defineProperties(ce, {
          getFile: { value: async () => new File([cb], 'cover.jpg', { type: 'image/jpeg', lastModified: 1700000000000 }) },
          requestPermission: { value: async () => 'granted' },
          queryPermission: { value: async () => 'granted' },
        });
        entries.push(ce);
      }
      const dirEntries = [];
      for (const d of s.dirs || []) dirEntries.push(await makeDir(d));
      const dir = { kind: 'directory', name: s.name };
      Object.defineProperties(dir, {
        values: { value: async function* () { for (const e of entries) yield e; for (const d of dirEntries) yield d; } },
        getFileHandle: { value: async (n) => { const e = entries.find((x) => x.name === n); if (!e) throw new DOMException('nf', 'NotFoundError'); return e; } },
        getDirectoryHandle: { value: async (n) => { const d = dirEntries.find((x) => x.name === n); if (!d) throw new DOMException('nf', 'NotFoundError'); return d; } },
        requestPermission: { value: async () => 'granted' },
        queryPermission: { value: async () => 'granted' },
      });
      return dir;
    }
    const dir = await makeDir(spec);
    window.showDirectoryPicker = async () => dir;
    return true;
  })()`;
}
const IDB_COUNT = `new Promise((res, rej) => { const r = indexedDB.open('squareplayer', 2); r.onsuccess = () => { const rq = r.result.transaction('tracks').objectStore('tracks').count(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }; r.onerror = () => rej(r.error); })`;
const IDB_KEYS = `new Promise((res, rej) => { const r = indexedDB.open('squareplayer', 2); r.onsuccess = () => { const rq = r.result.transaction('tracks').objectStore('tracks').getAllKeys(); rq.onsuccess = () => res(JSON.stringify(rq.result)); rq.onerror = () => rej(rq.error); }; r.onerror = () => rej(r.error); })`;
const keySeq = (keys) => keys.map((k) => `document.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true }))`).join('; ') + '; true;';
const ALBUM_A = { name: 'DirA', files: [
  { src: '/files/a1.mp3', name: 'a1.mp3' }, { src: '/files/a2.mp3', name: 'a2.mp3' }, { src: '/files/a3.mp3', name: 'a3.mp3' },
] };
const ALBUM_B = { name: 'DirB', files: [
  { src: '/files/b1.mp3', name: 'b1.mp3' }, { src: '/files/b2.mp3', name: 'b2.mp3' },
] };

// ============ P1: シェル / デバッグ / IME（Electron UA） ============
async function phase1() {
  const win = await newWin('p1');
  log(await js(win, `document.documentElement.classList.contains('is-electron')`), 'E01', 'Electron UA で is-electron が付く');
  log((await comp(win, '#panel', 'paddingTop')) === '48px', 'E02', 'Electron: パネル上端オフセット 48px', await comp(win, '#panel', 'paddingTop'));
  log((await comp(win, '#settings', 'paddingTop')) === '48px', 'E03', 'Electron: 設定 上端オフセット 48px');
  log((await comp(win, '#dragBand', 'height')) === '40px' && (await comp(win, '#embedTools', 'bottom')) === '12px', 'E04', '上部ドラッグ帯 40px＋埋め込みアイコン列は下部（bottom 12px）');
  for (const [sel, id] of [['#embedClose', 'E05'], ['#artPrev', 'E06'], ['#artSave', 'E07'], ['#ytToggle', 'E08']]) {
    log((await disp(win, sel)) === 'none', id, `初期状態で ${sel} は隠れている`, await disp(win, sel));
  }
  log((await disp(win, '#artNext')) === 'none', 'E09', '初期状態で #artNext は隠れている');
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(!(await js(win, `document.querySelector('#panel').classList.contains('open')`)), 'E10', '空状態（未スキャン）ではホバーでパネルが開かない');
  // デバッグ画面
  await js(win, keySeq(['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']));
  log(await waitFor(win, `!document.querySelector('#debugPanel').hidden`, 5000, 'debug open'), 'E11', '↑↑↓↓ でデバッグ画面が開く');
  log(await waitFor(win, `document.querySelector('#debugSummary').textContent.includes('Version: page v62 / SW v62')`, 8000, 'version resolves'), 'E12', 'デバッグ要約にページの版と SW の版（どちらも v62）が併記される', await txt(win, '#debugSummary'));
  await js(win, `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#debugPanel').hidden`), 'E13', 'Escape でデバッグ画面が閉じる');
  // IME ガード
  await js(win, `for (const k of ['ArrowUp','ArrowUp','ArrowDown','ArrowDown']) document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, isComposing: true })); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#debugPanel').hidden`), 'E14', 'IME 変換中（isComposing）の ↑↑↓↓ では開かない');
  await js(win, `for (const k of ['ArrowUp','ArrowUp','ArrowDown','ArrowDown']) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', bubbles: true })); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#debugPanel').hidden`), 'E15', 'key=Process のキーでは開かない');
  await js(win, keySeq(['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']));
  await waitFor(win, `!document.querySelector('#debugPanel').hidden`, 5000, 'debug reopen');
  await js(win, `document.querySelector('#debugClear').click(); true;`);
  await sleep(300);
  log((await js(win, `document.querySelector('#debugLog').children.length`)) === 0, 'E16', 'デバッグのログクリアで一覧が空になる');
  await js(win, `document.querySelector('#debugClose').click(); true;`);
  win.close();
}

// ============ P2: スキャンとライブラリ ============
async function phase2() {
  const win = await newWin('p2');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'scan A'), 'E17', 'フォルダ選択でスキャンが完了しアルバムが表示される');
  const st = await txt(win, '#libStatus');
  log(/1 アルバム \/ 3 曲/.test(st) && st.includes('新規読み込み 3 件'), 'E18', 'スキャン結果テキスト（1アルバム/3曲・新規3件）', st);
  const rows = await js(win, `[...document.querySelectorAll('#tracklist > div')].map((r) => r.textContent)`);
  log(rows.length === 3 && rows[0].includes('Alpha Song') && rows[1].includes('Beta Song') && rows[2].includes('Gamma Song'), 'E19', 'トラックリストはタグ順（Alpha/Beta/Gamma）', rows);
  log(await js(win, `document.querySelector('#orderStatus').hidden`), 'E20', 'タグで曲順が決まるアルバムは曲順ステータスを出さない');
  log((await js(win, `document.querySelector('#noart').style.display`)) === 'none' && await js(win, `document.querySelector('#reconnectBtn').hidden`), 'E21', 'スキャン後は空状態が消え、再接続ボタンも出ない');
  log((await js(win, IDB_COUNT)) === 3, 'E22', 'タグキャッシュに3件保存される', await js(win, IDB_COUNT));
  return win;
}

// ============ P3: 再生コントロール（P2 のウィンドウで継続） ============
async function phase3(win) {
  const rowTitle = (i) => `document.querySelectorAll('#tracklist > div')[${i}].textContent`;
  await js(win, `document.querySelectorAll('#tracklist > div')[0].click(); true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 8000, 'play alpha'), 'E23', '行クリックで再生が始まる（nowTitle 更新）');
  log(await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 320 512')`, 8000, 'pause icon'), 'E24', '再生中はポーズアイコンになる');
  log(await waitFor(win, `document.querySelector('#curTime').textContent !== '0:00'`, 8000, 'curTime advances'), 'E25', '再生時間が進む');
  await js(win, `document.querySelector('#playBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 384 512')`, 5000, 'play icon'), 'E26', '再生ボタンで一時停止（プレイアイコンに戻る）');
  await js(win, `document.querySelector('#playBtn').click(); true;`);
  await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 320 512')`, 5000, 'pause icon again');
  // シーク
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 500; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(600);
  const cur = await txt(win, '#curTime'), dur = await txt(win, '#durTime');
  const toSec = (t) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };
  log(toSec(dur) >= 5 && toSec(cur) >= 2 && toSec(cur) <= 3, 'E27', 'シークで再生位置が約半分へ移る', { cur, dur });
  log(parseFloat(await js(win, `document.querySelector('#edgeFill').style.width`)) > 30, 'E28', '下端プログレスがシークに追随する', await js(win, `document.querySelector('#edgeFill').style.width`));
  // 次へ（シークバーにフォーカスを残したまま。2026-12-13 実機: フォーカス残留で
  // つまみ更新が止まり、曲切替後も終盤位置に凍っていた再現条件）
  await js(win, `{ const s = document.querySelector('#seek'); s.focus(); s.value = 800; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(300);
  await js(win, `document.querySelector('#nextBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Beta Song'`, 8000, 'next'), 'E29', '次へボタンで Beta Song');
  await sleep(800);
  const seekAfterNext = await js(win, `({ v: Number(document.querySelector('#seek').value), focused: document.activeElement === document.querySelector('#seek') })`);
  log(seekAfterNext.focused && seekAfterNext.v < 300, 'E29b', 'シーク後にフォーカスが残っていても曲切替でつまみが先頭付近へ戻る', seekAfterNext);
  // prev: 3秒超は頭出し、3秒未満は前曲
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 800; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(500);
  await js(win, `document.querySelector('#prevBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#curTime').textContent === '0:00' || document.querySelector('#curTime').textContent === '0:01'`, 5000, 'prev restart'), 'E30', 'prev（3秒超）は同じ曲の頭出し');
  log((await txt(win, '#nowTitle')) === 'Beta Song', 'E31', '頭出しでは曲は変わらない');
  await js(win, `document.querySelector('#prevBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 8000, 'prev to alpha'), 'E32', 'prev（3秒未満）は前曲へ');
  // 自動送り（Beta を末尾近くから再生 → Gamma へ。ギャップレスログも残る）
  await js(win, `document.querySelectorAll('#tracklist > div')[1].click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Beta Song'`, 8000, 'play beta');
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 900; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Gamma Song'`, 20000, 'auto advance'), 'E33', '曲の終わりで自動送りされる');
  log(win.__logs.some((m) => m.includes('gapless:')), 'E34', 'ギャップレス経路の診断ログが残る', win.__logs.filter((m) => m.includes('gapless')));
  // ループ OFF: 最終曲の終わりで止まる
  await js(win, `document.querySelector('#loopTgl').checked = false; true;`);
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 900; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(4000);
  log((await txt(win, '#nowTitle')) === 'Gamma Song', 'E35', 'ループ OFF では最終曲で自動送りしない');
  await js(win, `document.querySelector('#loopTgl').checked = true; true;`);
  // ループ ON: 最終曲の終わりで先頭へ戻る（OFF で止まった後なので再生を再開する）
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 900; s.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#playBtn').click(); } true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 12000, 'loop wrap'), 'E35b', 'ループ ON では最終曲の終わりで先頭曲へ戻る');
  // ジャケットクリックで再生/停止
  await js(win, `document.querySelector('#art').click(); true;`);
  await sleep(400);
  const iconAfterJacket = await js(win, `document.querySelector('#playBtn').innerHTML`);
  log(iconAfterJacket.includes('0 0 384 512') || iconAfterJacket.includes('0 0 320 512'), 'E36', 'ジャケットクリックが再生トグルとして働く（アイコンが切り替わる）');
}

// ============ P4: パネル / 設定 / 検索（P2 のウィンドウで継続） ============
async function phase4(win) {
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#panel').classList.contains('open')`), 'E37', 'ライブラリ表示中はホバーでパネルが開く');
  await js(win, `document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  log(!(await js(win, `document.querySelector('#panel').classList.contains('open')`)), 'E38', 'ステージから出るとパネルが即閉じる');
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); document.querySelector('#gearBtn').click(); true;`);
  await sleep(300);
  log(!(await js(win, `document.querySelector('#settings').hidden`)), 'E39', '歯車で設定が開く');
  await js(win, `document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  // 2026-12-10 仕様変更: 設定表示中でも、ステージからマウスが離れたら
  // 設定ごと閉じる（旧仕様「設定中は閉じない」は実機報告で廃止）
  log(await js(win, `document.querySelector('#settings').hidden`) && !(await js(win, `document.querySelector('#panel').classList.contains('open')`)),
    'E40', '設定表示中にステージからマウスが離れると、設定ごと閉じる');
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); document.querySelector('#gearBtn').click(); true;`);
  await sleep(300);
  await js(win, `document.querySelector('#settingsBack').click(); true;`);
  log(await js(win, `document.querySelector('#settings').hidden`), 'E41', 'Back で設定が閉じる');
  // 検索
  await js(win, `document.querySelector('#searchBtn').click(); true;`);
  await sleep(300);
  log(!(await js(win, `document.querySelector('#searchPane').hidden`)) && await js(win, `document.querySelector('#mainPane').hidden`), 'E42', '検索ボタンで検索ペインに切り替わる');
  await js(win, `{ const i = document.querySelector('#searchInput'); i.value = 'beta'; i.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(300);
  const res = await js(win, `document.querySelectorAll('#searchResults > div').length`);
  log(res === 1, 'E43', 'ローカル検索はタイトルで絞り込む（beta → 1件）', res);
  await js(win, `document.querySelectorAll('#searchResults > div')[0].click(); true;`);
  await sleep(500);
  log(await js(win, `document.querySelector('#searchPane').hidden`) && (await txt(win, '#nowTitle')) === 'Beta Song', 'E44', '検索結果クリックで再生しメインに戻る');
  await js(win, `document.querySelector('#searchBtn').click(); true;`);
  await js(win, `{ const i = document.querySelector('#searchInput'); i.value = 'zzz'; i.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(300);
  log((await txt(win, '#searchResults')).includes('見つかりませんでした'), 'E45', 'ヒットなしのヒント表示');
  await js(win, `{ const i = document.querySelector('#searchInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(300);
  log((await txt(win, '#searchResults')).includes('Your Computer のライブラリから検索します'), 'E46', '空クエリのヒント表示');
  await js(win, `document.querySelector('#searchBack').click(); true;`);
  win.close();
}

// ============ P5: シャッフル（2曲アルバムで決定的） ============
async function phase5() {
  const win = await newWin('p5');
  await js(win, fakeDirJS(ALBUM_B));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#albumName').textContent.includes('Second Album')`, 30000, 'scan B'), 'E47', 'アルバムBのスキャン');
  await js(win, `document.querySelectorAll('#tracklist > div')[0].click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Delta Song'`, 8000, 'play delta');
  await js(win, `document.querySelector('#shuffleTgl').checked = true; true;`);
  await js(win, `document.querySelector('#nextBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Epsilon Song'`, 8000, 'shuffle next'), 'E48', 'シャッフル次へは「今と違う曲」になる（2曲では決定的）');
  await js(win, `document.querySelector('#nextBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Delta Song'`, 8000, 'shuffle back'), 'E49', 'シャッフル次へでもう一方に戻る');
  // 自動送りでもシャッフルが効く（2曲ではもう一方へ決定的に移る）
  await js(win, `{ const s = document.querySelector('#seek'); s.value = 900; s.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Epsilon Song'`, 12000, 'shuffle auto'), 'E49b', 'シャッフル ON では曲の終わりでも今と違う曲へ自動送りされる');
  win.close();
}

// ============ P6: キャッシュ / 差分スキャン / 陳腐化掃除 ============
async function phase6() {
  const win = await newWin('p6');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#libStatus').textContent.includes('新規読み込み 3 件')`, 30000, 'p6 scan1');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('新規読み込み 0 件')`, 30000, 'p6 rescan'), 'E50', '再スキャンは全件キャッシュヒット（新規読み込み 0 件）', await txt(win, '#libStatus'));
  await js(win, fakeDirJS(ALBUM_B));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Second Album')`, 30000, 'p6 scan B');
  const keys = JSON.parse(await js(win, IDB_KEYS));
  log(keys.length === 2 && keys.every((k) => k.includes('b1.mp3') || k.includes('b2.mp3')), 'E51', '別フォルダのスキャンで旧キャッシュが掃除される', keys);
  const changedB = { name: 'DirB', files: [
    { src: '/files/a1.mp3', name: 'b1.mp3' }, { src: '/files/b2.mp3', name: 'b2.mp3' },
  ] };
  await js(win, fakeDirJS(changedB));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('新規読み込み 1 件')`, 30000, 'p6 changed'), 'E52', 'サイズが変わったファイルだけ読み直す（新規 1 件）', await txt(win, '#libStatus'));
  win.close();
}

// ============ P7: スキャン中の進捗・ホバー・200件フラッシュ ============
async function phase7() {
  const win = await newWin('p7');
  const files = [];
  for (let i = 0; i < 205; i++) {
    files.push({ src: '/files/plain1.mp3', name: `f${String(i).padStart(3, '0')}.mp3`, delay: i >= 200 ? 1500 : 0 });
  }
  await js(win, fakeDirJS({ name: 'BigDir', files }));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  let sawProgress = false, flushSeen = false, panelOpened = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    const st = await js(win, `({ empty: document.querySelector('#libStatusEmpty').textContent, emptyHidden: document.querySelector('#libStatusEmpty').hidden, final: document.querySelector('#libStatus').textContent })`).catch(() => null);
    if (!st) { await sleep(400); continue; }
    if (!st.emptyHidden && st.empty.includes('読み込み中')) {
      sawProgress = true;
      if (!panelOpened) {
        await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
        await sleep(250);
        panelOpened = await js(win, `document.querySelector('#panel').classList.contains('open')`);
      }
    }
    const count = await js(win, IDB_COUNT).catch(() => 0);
    if (count >= 200 && !st.final.includes('アルバム')) flushSeen = true;
    if (st.final.includes('205 曲')) break;
    await sleep(400);
  }
  log(sawProgress, 'E53', '初回スキャン中、空状態画面にも進捗が出る');
  log(panelOpened, 'E54', 'スキャン中は空状態でもホバーでパネルが開く');
  log(flushSeen, 'E55', 'キャッシュは200件ごとに途中保存される（完了前に200件到達）');
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('1 アルバム / 205 曲')`, 30000, 'p7 done'), 'E56', '205曲のスキャンが完了する', await txt(win, '#libStatus'));
  // 検索結果の上限（60件）: 205曲すべてに一致するクエリでも 60 行まで
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); document.querySelector('#searchBtn').click(); true;`);
  await sleep(300);
  await js(win, `{ const i = document.querySelector('#searchInput'); i.value = 'f'; i.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(400);
  log((await js(win, `document.querySelectorAll('#searchResults > div').length`)) === 60, 'E110', '検索結果は60件で打ち止めになる', await js(win, `document.querySelectorAll('#searchResults > div').length`));
  win.close();
}

// ============ P8: ネットアート候補 / 曲順 DB ============
async function phase8() {
  const win = await newWin('p8');
  // タグ無しファイルはサブフォルダに入れる（ルート直下だとアルバムキーが "folder:" に
  // 衝突する既知バグ E109 の影響を受けるため、ここではサブフォルダで分離する）
  const artDir = (subName, names) => ({ name: 'ArtRoot', dirs: [{ name: subName, files: names.map((n) => ({ src: '/files/plain1.mp3', name: n })) }] });
  await setStub('/setcount?n=3'); await setStub('/setmb?on=0'); await setStub('/setorder?on=0');
  await js(win, fakeDirJS(artDir('ArtA', ['x1.mp3', 'x2.mp3'])));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `getComputedStyle(document.querySelector('#artNext')).display === 'flex'`, 30000, 'cands shown'), 'E57', '候補3件で ‹ › が表示される');
  log((await disp(win, '#artSave')) !== 'none', 'E58', '候補があると Save ボタンも表示される');
  const src0 = await js(win, `document.querySelector('#art').src`);
  log(src0.includes('/cand/0/'), 'E59', '最初の候補がジャケに表示される', src0);
  await js(win, `document.querySelector('#artNext').click(); true;`);
  await sleep(400);
  log((await js(win, `document.querySelector('#art').src`)).includes('/cand/1/'), 'E60', '› で次の候補へ');
  await js(win, `document.querySelector('#artPrev').click(); document.querySelector('#artPrev').click(); true;`);
  await sleep(400);
  log((await js(win, `document.querySelector('#art').src`)).includes('/cand/2/'), 'E61', '‹ は末尾へ回り込む');
  await js(win, `document.querySelector('#gearBtn').click(); true;`);
  await sleep(300);
  log((await disp(win, '#artNext')) === 'none', 'E62', '設定表示中は候補 ‹ › が隠れる');
  await js(win, `document.querySelector('#settingsBack').click(); true;`);
  await sleep(300);
  log((await disp(win, '#artNext')) === 'flex', 'E63', '設定を閉じると候補 ‹ › が戻る');
  await js(win, `document.querySelector('#artSave').click(); true;`);
  log(await waitFor(win, `getComputedStyle(document.querySelector('#artNext')).display === 'none' && getComputedStyle(document.querySelector('#artSave')).display === 'none'`, 30000, 'saved'), 'E64', 'Save 完了で候補UIが消える');
  const w = await js(win, `window.__written`);
  log(w && w['x1.mp3'] && w['x1.mp3'].hasApic && w['x1.mp3'].magic === 'ID3' && w['x2.mp3'] && w['x2.mp3'].hasApic, 'E65', 'Save で全曲の mp3 に APIC が書き込まれる', w);
  // 候補1件: Save のみ
  await setStub('/setcount?n=1');
  await js(win, fakeDirJS(artDir('ArtOne', ['y1.mp3', 'y2.mp3'])));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `getComputedStyle(document.querySelector('#artSave')).display !== 'none'`, 30000, 'one cand'), 'E66', '候補1件で Save が表示される');
  log((await disp(win, '#artNext')) === 'none' && (await disp(win, '#artPrev')) === 'none', 'E67', '候補1件では ‹ › は出ない');
  // 候補0件: 両方なし＋曲順未取得
  await setStub('/setcount?n=0');
  await js(win, fakeDirJS(artDir('ArtZero', ['z1.mp3', 'z2.mp3'])));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('ArtZero')`, 30000, 'zero scan');
  await sleep(3500);
  log((await disp(win, '#artNext')) === 'none' && (await disp(win, '#artSave')) === 'none', 'E68', '候補0件では候補UIは一切出ない');
  log(await waitFor(win, `document.querySelector('#orderStatus').textContent.includes('曲順未取得')`, 20000, 'order none'), 'E69', 'DB にも無いアルバムは「曲順未取得」表示になる');
  // DB 曲順: タグ重複アルバムを Lookup の順で並べ替える
  await setStub('/setcount?n=3'); await setStub('/setorder?on=1');
  await js(win, fakeDirJS({ name: 'DirDup', files: [{ src: '/files/d1.mp3', name: 'd1.mp3' }, { src: '/files/d2.mp3', name: 'd2.mp3' }] }));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelectorAll('#tracklist > div')[0].textContent.includes('Song Two')`, 30000, 'db order'), 'E70', 'タグで決まらない曲順は DB の順（Song Two → Song One）になる');
  log(await js(win, `document.querySelector('#orderStatus').hidden`), 'E71', 'DB で決まれば曲順ステータスは消える');
  win.close();

  // 既知バグ E109: タグ無し・ルート直下のアルバムはキーが "folder:"（ルート相対パス）に
  // なるため、別のルートフォルダを選んでも netArtSaved / 曲順メモリが衝突し、
  // 2つ目のフォルダでは候補取得が「保存済み」と誤判定されて走らない。
  const win2 = await newWin('p8b');
  const rootDir = (dirName, names) => ({ name: dirName, files: names.map((n) => ({ src: '/files/plain1.mp3', name: n })) });
  await setStub('/setcount?n=3'); await setStub('/setmb?on=0'); await setStub('/setorder?on=0');
  await js(win2, fakeDirJS(rootDir('RootOne', ['r1.mp3', 'r2.mp3'])));
  await js(win2, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win2, `getComputedStyle(document.querySelector('#artSave')).display !== 'none'`, 30000, 'bug109 first save visible');
  await js(win2, `document.querySelector('#artSave').click(); true;`);
  await waitFor(win2, `getComputedStyle(document.querySelector('#artSave')).display === 'none'`, 30000, 'bug109 saved');
  await js(win2, fakeDirJS(rootDir('RootTwo', ['r3.mp3', 'r4.mp3'])));
  await js(win2, `document.querySelector('#pickBtn').click(); true;`);
  await sleep(4000);
  xlog((await disp(win2, '#artSave')) !== 'none', 'E109', '別ルートのタグ無しアルバムでも候補取得が走る（アルバムキー "folder:" 衝突バグ）');
  win2.close();
}

// ============ P9: 埋め込み（Bandcamp / YouTube）と Apple Music URL 入力 ============
async function phase9() {
  const win = await newWin('p9');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p9 scan');
  const enter = async (srcVal, text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = '${srcVal}'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  // Bandcamp 埋め込み（汎用埋め込みレイヤの開閉）
  await enter('bandcamp', 'https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/');
  log(await waitFor(win, `!document.querySelector('#embed').hidden`, 8000, 'bandcamp embed open'), 'E72', 'Bandcamp EmbeddedPlayer URL で埋め込みが開く');
  log((await disp(win, '#embedClose')) === 'flex', 'E73', '埋め込み中は切替ボタンが表示状態になる');
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 2, y: 400 }); // ステージ外へ退避（:hover を確実に外す）
  await sleep(600);
  log((await comp(win, '#embedClose', 'opacity')) === '1', 'E74', '切替アイコンは下部中央に常時表示（ホバー不要）', await comp(win, '#embedClose', 'opacity'));
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  log(await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'bandcamp embed closed'), 'E75', '切替ボタンで埋め込みが閉じる');
  log((await disp(win, '#embedClose')) === 'none', 'E76', '閉じると切替ボタンも隠れる');
  // Apple Music 未ログイン時は選択肢自体が無く、強制選択しても
  // Your Computer へ戻るため、URL 入力でも Apple Music の案内は出ない
  await enter('apple', 'https://example.com/track/abc');
  await sleep(600);
  log((await js(win, `document.querySelector('#searchSrc').value`)) === 'local'
    && !(await txt(win, '#toast')).includes('Apple Music'), 'E77', 'Apple Music 未ログイン時は強制選択・URL入力でも表示されない');
  // Bandcamp: 通常 URL は案内、EmbeddedPlayer は開く
  await enter('bandcamp', 'https://artist.bandcamp.com/album/some-album');
  await sleep(600);
  log((await txt(win, '#toast')).includes('EmbeddedPlayer'), 'E78', 'Bandcamp 通常 URL は埋め込み用 URL の案内になる');
  await enter('bandcamp', 'https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/');
  log(await waitFor(win, `!document.querySelector('#embed').hidden`, 8000, 'bandcamp open'), 'E79', 'Bandcamp EmbeddedPlayer URL で埋め込みが開く');
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'bandcamp closed');
  // YouTube
  await enter('ytmusic', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  log(await waitFor(win, `!document.querySelector('#ytLayer').hidden`, 10000, 'yt open'), 'E80', 'YouTube URL で YouTube レイヤが開く');
  log((await disp(win, '#embedClose')) === 'flex', 'E81', 'YouTube 中も切替ボタンが表示状態になる');
  log(!(await js(win, `document.querySelector('#ytToggle').hidden`)) && (await js(win, `document.querySelector('#ytToggle').getAttribute('aria-label')`)) === 'ジャケを表示' && (await js(win, `document.body.classList.contains('yt-video-mode')`)), 'E82', 'YouTube 中はジャケ/動画トグル（image アイコン）が出て動画モード（16:9 ステージ）になる');
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 400, y: 390 });
  await sleep(700);
  log((await comp(win, '#embedClose', 'opacity')) === '1', 'E83', '切替アイコンは常時表示のまま');
  await js(win, `document.querySelector('#ytToggle').click(); true;`);
  await sleep(300);
  log((await js(win, `document.querySelector('#ytToggle').getAttribute('aria-label')`)) === '動画を表示' && (await js(win, `document.querySelector('#ytVideo').style.visibility`)) === 'hidden' && !(await js(win, `document.body.classList.contains('yt-video-mode')`)), 'E84', 'トグルでジャケ表示へ（video アイコン・正方形ステージ・動画は visibility で隠れ音は続く）');
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  log(await waitFor(win, `document.querySelector('#ytLayer').hidden`, 8000, 'yt closed'), 'E85', '切替ボタンで YouTube が閉じる');
  log((await disp(win, '#embedClose')) === 'none' && await js(win, `document.querySelector('#ytToggle').hidden`), 'E86', 'YouTube を閉じると両ボタンとも隠れる');
  // YouTube 不正入力（v42〜: 素のテキストはキーワード検索になるため、
  // 読み取れない「URL らしい入力」で検証する。browse/MPREb は解決不可）
  await enter('ytmusic', 'https://music.youtube.com/browse/MPREb_abc123');
  await sleep(600);
  log((await txt(win, '#toast')).includes('読み取れませんでした'), 'E87', 'YouTube で読み取れない URL はトーストで案内される');
  // IME 変換中の Enter では確定しない
  await js(win, `{ const i = document.querySelector('#searchInput'); i.value = 'https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/';
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })); } true;`);
  await sleep(600);
  log(await js(win, `document.querySelector('#embed').hidden`), 'E88', 'IME 変換確定の Enter では埋め込みが開かない');
  // ローカル再生で埋め込みが閉じる
  await enter('bandcamp', 'https://bandcamp.com/EmbeddedPlayer/album=123456/size=large/');
  await waitFor(win, `!document.querySelector('#embed').hidden`, 8000, 'bandcamp embed reopen');
  await js(win, `document.querySelector('#searchBack').click(); document.querySelectorAll('#tracklist > div')[0].click(); true;`);
  log(await waitFor(win, `document.querySelector('#embed').hidden`, 8000, 'local play closes embed'), 'E89', 'ローカル再生を始めると埋め込みが閉じる');
  win.close();
}

// ============ P10: 設定の保存・復元 ============
async function phase10() {
  const win = await newWin('p10');
  await js(win, `document.querySelector('#gearBtn').click(); true;`);
  await sleep(300);
  await js(win, `document.querySelector('#ytArtFirstTgl').click(); true;`);
  await sleep(300);
  log((await js(win, `localStorage.getItem('squareplayer.ytStartMode')`)) === 'art', 'E90', 'YouTube ジャケ開始トグルが localStorage に保存される');
  await js(win, `document.querySelector('#shuffleTgl').click(); true;`);
  await js(win, `document.querySelector('#loopTgl').click(); true;`); // loop を OFF にしてみる
  await win.loadURL(APP);
  await sleep(1300);
  log(await js(win, `document.querySelector('#ytArtFirstTgl').checked`), 'E91', '再読み込み後もジャケ開始トグルが復元される');
  log(!(await js(win, `document.querySelector('#shuffleTgl').checked`)) && await js(win, `document.querySelector('#loopTgl').checked`), 'E92', 'Random/Loop トグルは保存されない（既定値に戻る）');
  // 設定画面の整理（v49）＋ Bandcamp ログイン復活（v51）: SOURCE ラジオは無く、
  // Apple Music / Bandcamp ログイン欄は残る。ソース切替は検索 Select で完結する。
  // ブラウザ版（ブリッジ無し）では Bandcamp ボタンは無効＋アプリ版のみの表示
  await js(win, `document.querySelector('#gearBtn').click(); true;`);
  await sleep(300);
  log(await js(win, `!document.querySelector('#srcList') && !document.querySelector('input[name="src"]') && !!document.querySelector('#bcLoginBtn') && document.querySelector('#bcLoginBtn').disabled && document.querySelector('#bcStatus').textContent.includes('アプリ版でのみ') && !!document.querySelector('#amLoginBtn')`), 'E93b', '設定に SOURCE ラジオは無く、Bandcamp ログイン欄は復活（ブラウザ版は無効＋アプリ版のみ表示）、Apple Music ログイン欄も残る');
  await js(win, `{ const s = document.querySelector('#searchSrc'); s.value = 'apple'; s.dispatchEvent(new Event('change', { bubbles: true })); } true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#searchSrc option[value="apple"]').hidden && document.querySelector('#searchSrc').value === 'local'`), 'E93', 'Apple Music 未ログイン時は検索ソースの選択肢を表示せず、強制選択しても Your Computer へ戻る');
  // Loop / Random Play は設定画面からコントロールパネルへ移設・アイコン化（v52）:
  // ⏭ の右に並び、設定画面には無く、ON/OFF が色で分かり、埋め込み時は一緒に隠れる
  log(await js(win, `(() => { const n = document.querySelector('#nextBtn'), sh = document.querySelector('#shuffleBtn'), lp = document.querySelector('#loopBtn');
    return !!sh && !!lp && n.compareDocumentPosition(sh) & Node.DOCUMENT_POSITION_FOLLOWING && sh.compareDocumentPosition(lp) & Node.DOCUMENT_POSITION_FOLLOWING
      && !document.querySelector('#settings #shuffleTgl') && !document.querySelector('#settings #loopTgl')
      && sh.title === 'Random Play' && lp.title === 'Loop' && sh.getAttribute('aria-label') === 'Random Play' && lp.getAttribute('aria-label') === 'Loop'
      && !!sh.querySelector('svg') && !!lp.querySelector('svg'); })()`), 'E318', 'Loop/Random Play アイコンが ⏭ の右に並び、設定画面には無く、aria-label/title を保持する');
  log(await js(win, `(() => { const sh = document.querySelector('#shuffleBtn'), lp = document.querySelector('#loopBtn');
    const off = getComputedStyle(sh).color, on = getComputedStyle(lp).color;
    document.body.classList.add('embed-controls-hidden');
    const hidden = getComputedStyle(sh).display === 'none' && getComputedStyle(lp).display === 'none';
    document.body.classList.remove('embed-controls-hidden');
    return off !== on && hidden; })()`), 'E318b', 'Loop ON / Random OFF で色が違い、埋め込み時は一緒に隠れる');
  log(await js(win, `(() => { document.body.classList.add('apple-controls-hidden');
    const disp = (id) => getComputedStyle(document.querySelector(id)).display;
    const ok = disp('#nowInfo') !== 'none' && disp('#prevBtn') !== 'none' && disp('#playBtn') !== 'none'
      && disp('#nextBtn') !== 'none' && disp('#seekRow') !== 'none'
      && disp('#shuffleBtn') === 'none' && disp('#loopBtn') === 'none' && disp('#albumBar') === 'none';
    document.body.classList.remove('apple-controls-hidden'); return ok; })()`), 'E318c', 'Apple Music 再生時はタイトル・⏮⏸⏭・シークを残し、ローカル専用UIだけ隠れる');
  await js(win, `document.querySelector('#searchBtn').click(); true;`);
  await sleep(300);
  log((await js(win, `document.querySelector('#searchInput').placeholder`)) === '曲名・アーティストで検索', 'E94', 'Apple Music 未ログイン時は検索が Your Computer のままになる');
  // テスト環境では Apple Music 未ログイン想定: 検索側には Apple Music を
  // 一切出さず、設定側は「未設定（サーバ側）」＋ボタン無効（ログイン導線は残る）
  log(await js(win, `!document.querySelector('#searchResults').textContent.includes('Apple Music')`), 'E94b', 'Apple Music 未ログイン時は検索側にヒント・候補を出さない', await txt(win, '#searchResults'));
  log(await js(win, `!document.querySelector('.Search__am__login')`), 'E94c', 'Apple Music 未設定時は検索側にログインボタンを出さない');
  log(await waitFor(win, `document.querySelector('#amStatus').textContent === '未設定（サーバ側）'  && !document.querySelector('#amLoginBtn').disabled`, 8000, 'apple settings unconfigured'), 'E94d', '設定側は「未設定（サーバ側）」表示でログインボタンは無効化されない（押すと案内）');
  win.close();
}

// ============ P11: UA バリエーション ============
async function phase11() {
  const UA_BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const win = await newWin('p11a', { ua: UA_BROWSER });
  log(!(await js(win, `document.documentElement.classList.contains('is-electron')`)), 'E95', 'ブラウザ UA では is-electron が付かない');
  log((await comp(win, '#panel', 'paddingTop')) === '48px', 'E96', 'ブラウザでもドラッグ帯ぶんパネル上端オフセット 48px（v46〜常時）', await comp(win, '#panel', 'paddingTop'));
  log((await comp(win, '#settings', 'paddingTop')) === '48px', 'E97', 'ブラウザでも設定 上端オフセット 48px');
  log((await comp(win, '#dragBand', 'height')) === '40px' && (await comp(win, '#embedTools', 'bottom')) === '12px', 'E98', 'ブラウザでも上部ドラッグ帯 40px＋アイコン列は下部');
  win.close();
  const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const wPhone = await newWin('p11b', { ua: UA_IPHONE });
  log((await js(wPhone, `location.pathname`)).endsWith('/about.html'), 'E99', 'iPhone UA は案内ページへリダイレクト');
  wPhone.close();
  const UA_ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const wAnd = await newWin('p11c', { ua: UA_ANDROID_PHONE });
  log((await js(wAnd, `location.pathname`)).endsWith('/about.html'), 'E100', 'Android スマホ UA（Mobile 含む）も案内ページへ');
  wAnd.close();
  const UA_ANDROID_TAB = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const wTab = await newWin('p11d', { ua: UA_ANDROID_TAB });
  log((await js(wTab, `location.pathname`)).endsWith('/v62/'), 'E101', 'Android タブレット UA（Mobile 無し）はリダイレクトされない', await js(wTab, `location.pathname`));
  wTab.close();
  const wPc = await newWin('p11e', { ua: UA_IPHONE, url: BASE + '?pc=1' });
  log(!((await js(wPc, `location.pathname`)).endsWith('/about.html')), 'E102', '?pc=1 付きではスマホ UA でもリダイレクトされない');
  wPc.close();
}

// ============ P12: 再接続フロー ============
async function phase12() {
  const win = await newWin('p12');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p12 scan');
  await win.loadURL(APP);
  await sleep(1500);
  log((await txt(win, '#folderName')).includes('再接続待ち'), 'E103', '再読み込み後は「再接続待ち」表示になる', await txt(win, '#folderName'));
  log(!(await js(win, `document.querySelector('#reconnectBtn').hidden`)), 'E104', '再接続ボタンが表示される');
  win.close();
}

// ============ P13: フォルダカバー / サブフォルダ / フォルダ単位アルバム ============
async function phase13() {
  const win = await newWin('p13');
  const spec = {
    name: 'RootDir',
    files: [{ src: '/files/a1.mp3', name: 'a1.mp3' }],
    coverSrc: null,
    dirs: [{ name: 'Sub', files: [
      { src: '/files/plain1.mp3', name: 's1.mp3' }, { src: '/files/plain2.mp3', name: 's2.mp3' },
    ], coverSrc: '/files/cover.jpg' }],
  };
  await setStub('/setcount?n=0'); await setStub('/setmb?on=0');
  await js(win, fakeDirJS(spec));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('2 アルバム / 3 曲')`, 30000, 'p13 scan'), 'E105', 'サブフォルダも再帰走査され、フォルダ単位のアルバムができる', await txt(win, '#libStatus'));
  // アルバム切替で Sub（フォルダカバー付き）へ
  await js(win, `document.querySelector('#albumNext').click(); true;`);
  await sleep(600);
  const name1 = await txt(win, '#albumName');
  await js(win, `document.querySelector('#albumNext').click(); true;`);
  await sleep(600);
  const name2 = await txt(win, '#albumName');
  log(name1 !== name2 && (name1.includes('Sub') || name2.includes('Sub')), 'E106', 'アルバム前後ボタンで2つのアルバムを行き来できる', { name1, name2 });
  // Sub 側が選択されている状態で、カバー画像が表示されること
  if (!(await txt(win, '#albumName')).includes('Sub')) { await js(win, `document.querySelector('#albumNext').click(); true;`); await sleep(600); }
  const artSrc = await js(win, `document.querySelector('#art').src`);
  log((await js(win, `document.querySelector('#art').style.display`)) === 'block' && artSrc.startsWith('blob:'), 'E107', 'フォルダの cover.jpg がジャケとして表示される', artSrc.slice(0, 30));
  log((await disp(win, '#artSave')) === 'none', 'E108', 'ローカルにジャケがあるアルバムは候補取得しない');
  win.close();
}

// ============ P14: ボタンの押下可能性（遮蔽チェック）＋実マウスクリック ============
// 中心の観点: 「それぞれのボタンが押せるか（他の要素に遮られない・帯に食われない）、
// 押した結果が想定どおりか」。elementFromPoint で中心点のヒットを確認し、
// 主要ボタンは sendInputEvent の実クリックでも挙動を見る。
async function hitTest(win, sel) {
  return js(win, `(() => { const el = document.querySelector('${sel}'); if (!el) return { ok: false, why: 'missing' };
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return { ok: false, why: 'zero-size' };
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { ok: hit === el || el.contains(hit), hit: hit ? (hit.id || hit.className || hit.tagName) : null, top: r.top }; })()`);
}
async function realClick(win, sel, fracX) {
  const r = await js(win, `(() => { const el = document.querySelector('${sel}'); const b = el.getBoundingClientRect(); return { x: b.left + b.width * ${fracX || 0.5}, y: b.top + b.height / 2 }; })()`);
  const x = Math.round(r.x), y = Math.round(r.y);
  win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
  await sleep(150);
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  await sleep(300);
}
async function phase14() {
  const win = await newWin('p14');
  await js(win, fakeDirJS(ALBUM_A));
  let h = await hitTest(win, '#pickBtnEmpty');
  log(h.ok, 'E111', '空状態の「フォルダを選ぶ」が遮蔽されていない', h);
  await realClick(win, '#pickBtnEmpty');
  log(await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'real click scan'), 'E112', '実マウスクリックでもフォルダ選択→スキャンが始まる');
  // パネルを開く（実マウス移動）
  const stageC = await js(win, `(() => { const b = document.querySelector('#stage').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(stageC.x), y: Math.round(stageC.y) });
  await sleep(400);
  for (const [sel, id, label] of [
    ['#gearBtn', 'E113', '歯車ボタン'], ['#searchBtn', 'E114', '検索ボタン'],
    ['#playBtn', 'E115', '再生ボタン'], ['#prevBtn', 'E116', '前へボタン'], ['#nextBtn', 'E117', '次へボタン'],
    ['#seek', 'E118', 'シークバー'], ['#albumPrev', 'E119', 'アルバム前ボタン'], ['#albumNext', 'E120', 'アルバム次ボタン'],
    ['#tracklist > div', 'E121', 'トラックリストの行'],
  ]) {
    h = await hitTest(win, sel);
    log(h.ok, id, `${label}（${sel}）が遮蔽されていない`, h);
  }
  const seekTop = (await hitTest(win, '#seek')).top;
  log(seekTop >= 40, 'E122', 'Electron: シークバーがドラッグ帯（上端40px）の下にある', { seekTop });
  const gearTop = (await hitTest(win, '#gearBtn')).top;
  log(gearTop >= 40, 'E123', 'Electron: 歯車ボタンもドラッグ帯の下にある', { gearTop });
  // 実クリック: 行 → 再生、再生ボタン → 一時停止、シーク 25% 地点
  await realClick(win, '#tracklist > div');
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 8000, 'real click row'), 'E124', '実クリックで行を選ぶと再生が始まる');
  await realClick(win, '#playBtn');
  log(await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 384 512')`, 5000, 'real click pause'), 'E125', '実クリックで一時停止する');
  await realClick(win, '#playBtn');
  await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 320 512')`, 5000, 'real click resume');
  await realClick(win, '#seek', 0.25);
  await sleep(500);
  const cur = await txt(win, '#curTime');
  const toSec = (t) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };
  log(toSec(cur) >= 0 && toSec(cur) <= 2, 'E126', 'シークバーの25%地点の実クリックで再生位置が約25%へ移る', { cur });
  // 設定: 実クリックで開く＋トグルのスライダ
  await realClick(win, '#gearBtn');
  await sleep(300);
  log(!(await js(win, `document.querySelector('#settings').hidden`)), 'E127', '実クリックで設定が開く');
  h = await hitTest(win, '#settingsBack');
  log(h.ok, 'E128', '設定の Back が遮蔽されていない', h);
  h = await hitTest(win, '#pickBtn');
  log(h.ok, 'E129', '設定の「フォルダを選ぶ」が遮蔽されていない', h);
  h = await hitTest(win, '#ytArtFirstTgl + span');
  log(h.ok, 'E130', 'トグルのスライダ部分が押せる', h);
  await realClick(win, '#ytArtFirstTgl + span');
  log(await js(win, `document.querySelector('#ytArtFirstTgl').checked`), 'E131', 'スライダの実クリックでトグルが切り替わる');
  await realClick(win, '#settingsBack');
  // 検索: 実クリックで開く＋入力欄にフォーカス
  await realClick(win, '#searchBtn');
  await sleep(300);
  log(!(await js(win, `document.querySelector('#searchPane').hidden`)), 'E132', '実クリックで検索が開く');
  h = await hitTest(win, '#searchInput');
  log(h.ok, 'E133', '検索入力欄が遮蔽されていない', h);
  await realClick(win, '#searchInput');
  log((await js(win, `document.activeElement.id`)) === 'searchInput', 'E134', '入力欄の実クリックでフォーカスが入る');
  h = await hitTest(win, '#searchBack');
  log(h.ok, 'E135', '検索の Back が遮蔽されていない', h);
  await realClick(win, '#searchBack');
  win.close();
  // 候補ボタンと埋め込み切替ボタンの実クリック
  const win2 = await newWin('p14b');
  const artDir = { name: 'ArtRoot', dirs: [{ name: 'ArtA', files: [{ src: '/files/plain1.mp3', name: 'x1.mp3' }, { src: '/files/plain1.mp3', name: 'x2.mp3' }] }] };
  await setStub('/setcount?n=3'); await setStub('/setmb?on=0'); await setStub('/setorder?on=0');
  await js(win2, fakeDirJS(artDir));
  await js(win2, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win2, `getComputedStyle(document.querySelector('#artNext')).display === 'flex'`, 30000, 'p14b cands');
  const sc2 = await js(win2, `(() => { const b = document.querySelector('#stage').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  win2.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(sc2.x), y: Math.round(sc2.y) });
  await sleep(400);
  h = await hitTest(win2, '#artNext');
  log(h.ok, 'E136', '候補 › が遮蔽されていない', h);
  h = await hitTest(win2, '#artSave');
  log(h.ok, 'E137', '候補 Save が遮蔽されていない', h);
  h = await hitTest(win2, '#artPrev');
  log(h.ok, 'E138', '候補 ‹ が遮蔽されていない', h);
  await realClick(win2, '#artNext');
  log((await js(win2, `document.querySelector('#art').src`)).includes('/cand/1/'), 'E139', '› の実クリックで次の候補へ切り替わる');
  // YouTube を開いて切替ボタンを実クリック
  await js(win2, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'ytmusic'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  await waitFor(win2, `!document.querySelector('#ytLayer').hidden`, 10000, 'p14b yt open');
  const ec = await js(win2, `(() => { const b = document.querySelector('#embedClose').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  win2.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(ec.x), y: Math.round(ec.y) });
  await sleep(600);
  h = await hitTest(win2, '#embedClose');
  log(h.ok, 'E140', 'ホバー中は埋め込み切替ボタンが押せる位置にある', h);
  await realClick(win2, '#embedClose');
  log(await waitFor(win2, `document.querySelector('#ytLayer').hidden`, 8000, 'real click embedClose'), 'E141', '切替ボタンの実クリックで YouTube が閉じる');
  win2.close();
}

// ============ P15: フォルダ選択のバリデーション ============
async function phase15() {
  const win = await newWin('p15');
  // picker キャンセル: 状態が変わらず落ちない
  await js(win, `window.showDirectoryPicker = async () => { throw new DOMException('cancel', 'AbortError'); }; true;`);
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await sleep(700);
  log((await js(win, `document.querySelector('#noart').style.display`)) !== 'none' && !(await txt(win, '#libStatusEmpty')).includes('読み込み中'), 'E142', 'picker キャンセルでは状態が変わらず、エラーにもならない');
  // picker 未対応ブラウザ相当
  await js(win, `window.showDirectoryPicker = undefined; true;`);
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await sleep(400);
  log((await txt(win, '#toast')).includes('未対応'), 'E143', 'フォルダ選択に未対応の環境ではトーストで案内される', await txt(win, '#toast'));
  // 空フォルダ
  await js(win, fakeDirJS({ name: 'EmptyDir', files: [] }));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('0 アルバム / 0 曲')`, 20000, 'empty scan'), 'E144', '空フォルダでもスキャンが完了する（0アルバム/0曲）', await txt(win, '#libStatus'));
  // 対象外ファイルは無視・大文字拡張子は対象
  await js(win, fakeDirJS({ name: 'MixDir', files: [
    { src: '/files/cover.jpg', name: 'notes.txt' }, { src: '/files/cover.jpg', name: 'pic.png' },
    { src: '/files/a1.mp3', name: 'UP.MP3' },
  ] }));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('1 アルバム / 1 曲')`, 30000, 'mix scan'), 'E145', '対象外ファイル（txt/png）は無視され、大文字拡張子 .MP3 は読まれる', await txt(win, '#libStatus'));
  // 読めないファイルが混ざっても残りを読んで完了すること
  await js(win, fakeDirJS({ name: 'BrokenDir', files: [
    { src: '/files/a2.mp3', name: 'broken.mp3', broken: true }, { src: '/files/a1.mp3', name: 'a1.mp3' },
  ] }));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  const brokenDone = await waitFor(win, `document.querySelector('#libStatus').textContent.includes('2 曲')`, 30000, 'broken scan');
  const brokenRows = await js(win, `document.querySelectorAll('#tracklist > div').length`);
  xlog(brokenDone && brokenRows === 1, 'E146', '読めないファイルがあっても残りを読んでスキャンが完了する', { brokenDone, brokenRows });
  log(win.__logs.some((m) => m.includes('broken.mp3')), 'E164', '読めないファイルはデバッグログにエラーとして残る', win.__logs.filter((m) => m.includes('broken')).slice(-2));
  // 深い階層
  await js(win, fakeDirJS({ name: 'DeepRoot', dirs: [{ name: 'L1', dirs: [{ name: 'L2', files: [{ src: '/files/b1.mp3', name: 'deep.mp3' }] }] }] }));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('1 アルバム / 1 曲')`, 30000, 'deep scan'), 'E147', '3階層下のファイルも走査される');
  // 同名ファイルが別フォルダにあっても別々に数える
  await js(win, fakeDirJS({ name: 'SameRoot', dirs: [
    { name: 'X', files: [{ src: '/files/a1.mp3', name: 'same.mp3' }] },
    { name: 'Y', files: [{ src: '/files/b1.mp3', name: 'same.mp3' }] },
  ] }));
  await js(win, `document.querySelector('#pickBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('2 アルバム / 2 曲')`, 30000, 'same scan'), 'E148', '同名ファイルでもフォルダが違えば別トラックとして数える');
  win.close();
}

// ============ P16: タグ表示クラスタ（ブラウザ実描画） ============
async function phase16() {
  const win = await newWin('p16a');
  const tagFiles = ['t23_utf16bom.mp3', 't23_sjis.mp3', 't_broken.mp3', 't_truncated.mp3', 't_notitle.mp3', 't_apic_png.mp3']
    .map((n) => ({ src: '/tags/' + n, name: n }));
  await setStub('/setcount?n=0'); await setStub('/setmb?on=0');
  await js(win, fakeDirJS({ name: 'TagDir', files: tagFiles }));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('6 曲')`, 30000, 'tag scan'), 'E149', 'タグ検証用6ファイルのスキャンが完了する', await txt(win, '#libStatus'));
  // 全アルバムを巡回して曲名を集める
  const seen = [];
  for (let i = 0; i < 5; i++) {
    const album = await txt(win, '#albumName');
    const rows = await js(win, `[...document.querySelectorAll('#tracklist > div')].map((r) => r.textContent)`);
    seen.push({ album, rows });
    await js(win, `document.querySelector('#albumNext').click(); true;`);
    await sleep(500);
  }
  const allRows = seen.flatMap((s) => s.rows).join('\n');
  log(allRows.includes('タイトル曲'), 'E150', 'UTF-16(BOM) の日本語タイトルが画面でも化けず表示される');
  log(!allRows.includes('\u0083') && allRows.includes('タイトル曲'), 'E151', 'SJIS バイト列のタイトルは化けずに表示される（v54 の SJIS 復号）');
  log(allRows.includes('Broken') && allRows.includes('t_truncated'), 'E152', '壊れた/切れたタグの曲はファイル名にフォールバックして並ぶ');
  log(allRows.includes('t_notitle'), 'E153', 'タイトル欠落の曲はファイル名にフォールバックする');
  // 埋め込み PNG アート: TagDir アルバムの Png Song を選ぶとジャケに出る
  for (let i = 0; i < 5; i++) {
    if ((await txt(win, '#albumName')).includes('TagDir')) break;
    await js(win, `document.querySelector('#albumNext').click(); true;`);
    await sleep(500);
  }
  await js(win, `[...document.querySelectorAll('#tracklist > div')].find((r) => r.textContent.includes('Png Song')).click(); true;`);
  await sleep(800);
  const artSrc = await js(win, `document.querySelector('#art').src`);
  log(artSrc.startsWith('blob:') && (await js(win, `document.querySelector('#art').style.display`)) === 'block', 'E154', '埋め込み PNG アートがジャケとして表示される', artSrc.slice(0, 24));
  win.close();

  // 大きな候補画像のリサイズ経路（6.75MB PNG → 2MB 制限で JPEG 化）
  const win2 = await newWin('p16b');
  await setStub('/setcount?n=3'); await setStub('/setbig?on=1');
  await js(win2, fakeDirJS({ name: 'BigRoot', dirs: [{ name: 'BigSub', files: [{ src: '/files/plain1.mp3', name: 'big1.mp3' }] }] }));
  await js(win2, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win2, `getComputedStyle(document.querySelector('#artSave')).display !== 'none'`, 30000, 'big cand');
  await js(win2, `document.querySelector('#artSave').click(); true;`);
  log(await waitFor(win2, `window.__written && window.__written['big1.mp3']`, 30000, 'big written'), 'E155', '大きな候補画像でも保存が完了する');
  const bw = await js(win2, `window.__written['big1.mp3']`);
  log(bw && bw.hasApic && bw.size < 2.5 * 1024 * 1024, 'E156', '6.75MB の候補画像は 2MB 制限に合わせてリサイズされて埋め込まれる', bw);
  await setStub('/setbig?on=0');
  win2.close();

  // UTF-16 アルバムへの埋め込み→再スキャンのラウンドトリップ（画面表示で化けない）
  const win3 = await newWin('p16c');
  await setStub('/setcount?n=3'); await setStub('/setmb?on=0');
  await js(win3, fakeDirJS({ name: 'U16', files: [{ src: '/tags/t23_utf16bom.mp3', name: 't23_utf16bom.mp3' }] }));
  await js(win3, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win3, `document.querySelectorAll('#tracklist > div').length === 1`, 30000, 'u16 scan');
  log((await js(win3, `document.querySelector('#tracklist > div').textContent`)).includes('タイトル曲'), 'E157', 'UTF-16 アルバムの曲名が表示される');
  await waitFor(win3, `getComputedStyle(document.querySelector('#artSave')).display !== 'none'`, 30000, 'u16 cands');
  await js(win3, `document.querySelector('#artSave').click(); true;`);
  await waitFor(win3, `getComputedStyle(document.querySelector('#artSave')).display === 'none'`, 30000, 'u16 saved');
  await js(win3, `document.querySelector('#pickBtn').click(); true;`); // 同じ picker のまま再スキャン（書き込み済みバイトを読む）
  await waitFor(win3, `document.querySelector('#libStatus').textContent.includes('新規読み込み 1 件')`, 30000, 'u16 rescan');
  log((await js(win3, `document.querySelector('#tracklist > div').textContent`)).includes('タイトル曲'), 'E158', '埋め込み後の再読み込みでも日本語タイトルが化けない');
  win3.close();

  // 候補取得のネットワーク失敗: スキャンは完了するが、現行では失敗が無言（報告対象）
  const win4 = await newWin('p16d');
  await setStub('/setfail?on=1');
  await js(win4, fakeDirJS({ name: 'FailRoot', dirs: [{ name: 'FSub', files: [{ src: '/files/plain1.mp3', name: 'f1.mp3' }] }] }));
  await js(win4, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win4, `document.querySelector('#libStatus').textContent.includes('1 曲')`, 30000, 'fail scan'), 'E159', '候補取得が失敗してもスキャン自体は完了する');
  await sleep(2500);
  xlog(!(await js(win4, `document.querySelector('#toast').hidden`)), 'E160', '候補取得の失敗がユーザーに知らされる（現行は無言 catch）');
  await setStub('/setfail?on=0');
  win4.close();

  // 書き込み許可が得られない: 失敗が件数つきで報告され、Save は残って再試行できる
  const win5 = await newWin('p16e');
  await setStub('/setcount?n=3'); await setStub('/setmb?on=0');
  await js(win5, fakeDirJS({ name: 'WRoot', dirs: [{ name: 'WSub', files: [
    { src: '/files/plain1.mp3', name: 'w1.mp3', denyWrite: true }, { src: '/files/plain2.mp3', name: 'w2.mp3', denyWrite: true },
  ] }] }));
  await js(win5, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win5, `getComputedStyle(document.querySelector('#artSave')).display !== 'none'`, 30000, 'deny cands');
  await js(win5, `document.querySelector('#artSave').click(); true;`);
  log(await waitFor(win5, `document.querySelector('#toast').textContent.includes('失敗 2曲')`, 30000, 'deny toast'), 'E161', '書き込み失敗は失敗件数つきでトースト報告される', await txt(win5, '#toast'));
  log((await disp(win5, '#artSave')) !== 'none', 'E162', '全曲失敗のときは Save が残り再試行できる');
  win5.close();

  // 候補画像が読み込めない（404）場合: その候補は表示時点で自動的に外され、候補UIは消える
  const win6 = await newWin('p16f');
  await setStub('/setbadart?on=1');
  await js(win6, fakeDirJS({ name: 'BRoot', dirs: [{ name: 'BSub', files: [{ src: '/files/plain1.mp3', name: 'bb1.mp3' }] }] }));
  await js(win6, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win6, `document.querySelector('#albumName').textContent.includes('BSub')`, 30000, 'badart scan');
  await sleep(5000); // 候補取得→画像エラー→候補除外が済むまで待つ
  log((await disp(win6, '#artSave')) === 'none' && (await disp(win6, '#artNext')) === 'none', 'E163', '読み込めない候補画像は自動で外され、候補UIは出ない');
  await setStub('/setbadart?on=0');
  win6.close();
}

// ============ P17: 空状態から検索への導線 ============
// フォルダ未選択の空状態でも Search（各ソース）の存在が伝わり、たどり着けること。
// あわせて、空状態ではホバーだけではパネルが開かない従来ガードの回帰も見る。
async function phase17() {
  const win = await newWin('p17');
  let h = await hitTest(win, '#searchBtnEmpty');
  log(h.ok, 'E165', '空状態の検索導線が遮蔽されていない', h);
  log(!(await txt(win, '#searchBtnEmpty')).includes('Apple Music') && (await txt(win, '#searchBtnEmpty')).includes('Bandcamp'), 'E166', '検索導線の文言は Apple Music 未ログイン表示を含まない');
  // ホバー（ステージ中央へのマウス移動）だけではパネルは開かない
  const stageC = await js(win, `(() => { const b = document.querySelector('#stage').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(stageC.x), y: Math.round(stageC.y) });
  await sleep(400);
  log(!(await js(win, `document.querySelector('#panel').classList.contains('open')`)), 'E167', '空状態ではホバーだけではパネルが開かない（従来ガード維持）');
  // 導線の実クリックで検索ペインが開き、パネルも開く
  await realClick(win, '#searchBtnEmpty');
  await sleep(300);
  log(!(await js(win, `document.querySelector('#searchPane').hidden`)) && await js(win, `document.querySelector('#mainPane').hidden`), 'E168', '空状態の導線クリックで検索ペインに切り替わる');
  log(await js(win, `document.querySelector('#panel').classList.contains('open')`), 'E169', '空状態からでも明示クリックではパネルが開く');
  log((await js(win, `document.querySelector('#searchSrc').value`)) === 'ytmusic', 'E170', '空状態からの検索はストリーミング側（YouTube Music）で開く');
  // Back でメインに戻る
  await realClick(win, '#searchBack');
  await sleep(300);
  log(await js(win, `document.querySelector('#searchPane').hidden`) && !(await js(win, `document.querySelector('#mainPane').hidden`)), 'E171', '検索の Back でメインに戻る');
  win.close();
}

// ============ P18: Bandcamp マウント（検索→候補→マウント→文脈→永続） ============
// 殻のブリッジ（window.bandcampSession）はスタブを注入して検証する。search.js は
// ブリッジを呼び出し時に遅延参照するため、読み込み後の差し替えが効く。
// 実ブリッジ（Electron 殻 0.6.0）の実ページ解決は殻側のヘッドレス検証で担保する。
async function phase18() {
  const win = await newWin('p18');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p18 scan');
  await js(win, `window.bandcampSession = {
    resolveUrl: async (url) => ({ status: 'ok', album: { kind: 'album', albumId: '2736428761', title: 'Alice, Through The Looking-Glass', artist: 'Bitplane', artworkUrl: 'https://f4.bcbits.com/img/a1152851468_10.jpg', pageUrl: url } }),
    search: async (q) => ({ status: 'ok', results: [{ kind: 'album', title: 'Alice, Through The Looking-Glass', artist: 'Bitplane', url: 'https://bitplane.bandcamp.com/album/alice-through-the-looking-glass-and-what-she-found-there-a-tribute-to-queen-ii', artUrl: 'https://f4.bcbits.com/img/a1152851468_3.jpg' }] }),
    loginState: async () => ({ loggedIn: false }),
    owns: async () => ({ status: 'unknown' }),
    openLogin: () => {},
  }; true;`);
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  const rowWith = (t) => `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('${t}'))`;
  // キーワード検索 → 候補が出る
  await enter('Alice Bitplane');
  log(await waitFor(win, rowWith('Alice'), 10000, 'bc candidates'), 'E172', 'Bandcamp キーワード検索で候補アルバムが並ぶ');
  // 候補クリック → 解決→マウント→ minimal 埋め込みで開く
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=2736428761')`, 10000, 'mount embed'), 'E173', '候補を選ぶと解決→マウント→埋め込みが開く');
  log(((await js(win, `localStorage.getItem('squareplayer.bcEmbed')`)) || '').includes('2736428761'), 'E174', 'bcEmbed にマウント対象が記録される（所有チェック連携）');
  // 作者情報パネルに文脈が渡る（「再生中の曲はありません」にならない）
  await js(win, `document.querySelector('#artistPanelBtn').click(); true;`);
  log(await waitFor(win, `document.querySelector('#pane-artist [data-now]') && document.querySelector('#pane-artist [data-now]').textContent.includes('Bitplane') && document.querySelector('#pane-artist [data-now]').textContent.includes('Alice')`, 10000, 'artist ctx'), 'E175', '作者情報パネルにマウントのアーティスト文脈が渡る');
  // アルバムページ URL の貼付でも解決→マウント→再生できる
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'embed closed');
  await enter('https://bitplane.bandcamp.com/album/alice-through-the-looking-glass-and-what-she-found-there-a-tribute-to-queen-ii');
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=2736428761')`, 10000, 'page url mount'), 'E176', 'アルバムページ URL の貼付で解決→マウント→埋め込みが開く');
  // リロード後もマウント一覧が残る（IndexedDB 永続）
  await win.webContents.reload();
  await sleep(2500);
  await js(win, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true })); } true;`);
  log(await waitFor(win, rowWith('Alice'), 10000, 'mounts persist'), 'E177', 'リロード後もマウント済み一覧が残る');
  // マウント行クリックで再び開く
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=2736428761')`, 10000, 'mount replay'), 'E178', 'マウント行を選ぶと埋め込みで開く');
  // マウント解除で一覧から消える
  await js(win, `document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true })); true;`);
  await waitFor(win, `!!document.querySelector('#searchResults .Search__bc__del')`, 10000, 'del btn');
  await js(win, `document.querySelector('#searchResults .Search__bc__del').click(); true;`);
  log(await waitFor(win, `![...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Alice'))`, 10000, 'mount removed'), 'E179', 'マウント解除で一覧から消える');
  win.close();
}

// ============ P19: ディスコグラフィパネル（リゾルバ §13） ============
// MusicBrainz（アーティスト検索／relations）は webRequest リダイレクトで、
// Discogs は同 origin リレー（/relay/discogs.py）のスタブで、Bandcamp
// /music 列挙は殻ブリッジのスタブで検証する。実 Discogs（サーバ側の
// 実トークン）・実ブリッジの /music 取得は手動確認 M9 の担当。
async function phase19() {
  const win = await newWin('p19');
  // 設定画面に Discogs トークンの入力欄が無いこと（トークンはサーバ側管理）
  await js(win, `document.querySelector('#gearBtn').click(); true;`);
  await sleep(200);
  log((await js(win, `!document.querySelector('#discogsToken') && !document.querySelector('#discogsTokenSave') && ![...document.querySelectorAll('.Settings__head__label')].some(e => e.textContent === 'Discogs')`)) === true,
    'E180', '設定画面に Discogs セクションもトークン入力欄も無い（v57 で削除）');
  await js(win, `document.querySelector('#settingsBack').click(); true;`);
  // このセッションだけ MB アーティスト系の受け口を差し替える
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('/ws/2/artist/?query=')) cb({ redirectURL: BASE + 'stub/mb-artist-search' });
      else if (u.includes('musicbrainz.org')) cb({ redirectURL: BASE + (u.includes('inc=url-rels') ? 'stub/mb-artist-rels' : (u.includes('inc=releases') || u.includes('inc=recordings') ? 'stub/mb-rg-detail' : 'stub/mb-rg')) });
      else if (u.includes('itunes.apple.com')) cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      else if (u.includes('i.discogs.com')) cb({ redirectURL: BASE + 'stub/caa' });
      else cb({ redirectURL: BASE + 'stub/caa' });
    }
  );
  // Bandcamp 殻ブリッジのスタブ（/music 列挙は fetchMusicPage が担う）
  await js(win, `window.bandcampSession = {
    fetchMusicPage: async (url) => ({ status: 'ok', items: [
      { kind: 'album', albumId: '111', title: 'Test Album', artworkUrl: '', pageUrl: 'https://testartist.bandcamp.com/album/test-album' },
      { kind: 'album', albumId: '222', title: 'BC Only Single', artworkUrl: '', pageUrl: 'https://testartist.bandcamp.com/album/bc-only-single' },
    ] }),
    resolveUrl: async (url) => ({ status: 'error', reason: 'parse' }),
    search: async (q) => ({ status: 'ok', results: [] }),
    loginState: async () => ({ loggedIn: false }),
    owns: async () => ({ status: 'unknown' }),
    openLogin: () => {},
  }; true;`);
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p19 scan');
  await js(win, `document.querySelector('#tracklist > div').click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p19 play');
  // パネルを開くと MB→Discogs/Bandcamp が解決され、マージ済みグリッドが出る
  await js(win, `document.querySelector('#discographyPanelBtn').click(); true;`);
  const cellWith = (t) => `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].some(c => c.getAttribute('data-title') === '${t}')`;
  log(await waitFor(win, cellWith('Test Album'), 15000, 'disco merged cell'), 'E181', 'ディスコグラフィ: Bandcamp と Discogs がマージされたセルが出る');
  log(await waitFor(win, cellWith('Vinyl Only EP') + ' && ' + cellWith('BC Only Single'), 5000, 'disco both sources'), 'E182', 'ディスコグラフィ: Discogs のみ／Bandcamp のみのセルも並ぶ');
  const merged = await js(win, `(() => { const c = [...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].find(x => x.getAttribute('data-title') === 'Test Album'); if (!c) return null; const a = c.querySelector('a.DiscographyPanel__chip'); return { text: c.textContent, href: a ? a.href : '' }; })()`);
  log(!!merged && merged.text.includes('2021') && merged.text.includes('Bandcamp') && merged.href === 'https://www.discogs.com/master/101', 'E183', 'ディスコグラフィ: マージセルに年・Bandcamp チップ・Discogs リンクが付く', merged);
  // Discogs セルのジャケが高解像度 uri（images[0]、h:600）に差し替わる
  log(await waitFor(win, `(() => { const c = [...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].find(x => x.getAttribute('data-title') === 'Vinyl Only EP'); const img = c && c.querySelector('img.DiscographyPanel__art'); return !!img && img.src.includes('i.discogs.com/stub104') && img.src.includes('h:600'); })()`, 15000, 'disco hi-res art'),
    'E319', 'ディスコグラフィ: Discogs セルのジャケが images[0] の高解像度 uri に差し替わる');
  // Bandcamp セルをクリック → マウントして埋め込みが開く
  await js(win, `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].find(x => x.getAttribute('data-title') === 'Test Album').click(); true;`);
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=111')`, 10000, 'disco play'), 'E184', 'ディスコグラフィ: Bandcamp セルのクリックでマウント→埋め込みが開く');
  log(((await js(win, `localStorage.getItem('squareplayer.bcEmbed')`)) || '').includes('111'), 'E185', 'ディスコグラフィ: bcEmbed にマウント対象が記録される');
  // Discogs のみのセルは Discogs ページを開く
  await js(win, `window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; document.querySelector('#discographyPanelBtn').click(); true;`);
  await waitFor(win, cellWith('Vinyl Only EP'), 15000, 'disco reopen');
  await js(win, `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].find(x => x.getAttribute('data-title') === 'Vinyl Only EP').click(); true;`);
  await sleep(300);
  log((await js(win, `window.__opened.includes('https://www.discogs.com/release/104')`)) === true, 'E186', 'ディスコグラフィ: Discogs のみのセルは Discogs ページを開く');
  win.close();
}

// ============ P20: アプリ更新（検知＋強制リロード） ============
// sw.js を v63 に差し替えて registration.update() を呼ぶことで「サーバに新版が
// 出た」状態を実物で作り、再生中の検知（目印＋トースト＋常駐バナー・自動
// リロードなし・再生継続）と、強制リロードで実際に新版へ切り替わることを
// 検証する。終了時に sw.js は必ず元の内容へ戻す（finally で担保）。
// 再生中でないときの自動リロードと、キャッシュの混在修復は P24 / P25 が担う。
async function phase20() {
  const swPath = path.join(__dirname, '..', 'sw.js'); // ルート SW（スコープ /）
  const swOrig = fs.readFileSync(swPath, 'utf8');
  const win = await newWin('p20');
  try {
    // E187: 設定画面に更新ボタンと現在のバージョンが出る（目印はまだ無い）
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `(document.querySelector('#appVersion') || { textContent: '' }).textContent.includes('v62')`, 10000, 'app version label'), 'E187', '設定画面に「アプリを最新版に更新」ボタンと現在のバージョン（v62）が出る',
      await txt(win, '#appVersion'));
    log((await js(win, `document.querySelector('#appUpdateDot').hidden && document.querySelector('#appUpdateNote').hidden`)) === true,
      'E188', '新版が無い間は目印（ドット）と注記が出ない');
    await js(win, `document.querySelector('#settingsBack').click(); true;`);
    // 再生を開始する（検知で再生が中断されないことの検証用。Loop 既定 ON で回り続ける）
    await js(win, fakeDirJS(ALBUM_A));
    await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
    await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p20 scan');
    await js(win, `document.querySelector('#tracklist > div').click(); true;`);
    await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p20 play');
    // 再生中は #playBtn が pause アイコンになる（デッキの play/pause イベント連動）。
    // audio 要素は DOM に出ない実装のため、判定はこのアイコンで行う
    const PLAYING = `document.querySelector('#playBtn').innerHTML.includes('M48 64C21.5')`;
    await waitFor(win, PLAYING, 10000, 'p20 playing');
    await js(win, `window.__p20mark = 1; true;`);
    // サーバ側に新版（v63）が出た状態を作り、ページ側から更新チェックをかける
    fs.writeFileSync(swPath, swOrig.replace('square-player-v62', 'square-player-v63'));
    await js(win, `(async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); return true; })()`);
    // E189: 検知される（トースト＋目印）。再生中なので自動リロードはされず、再生も続いている
    log(await waitFor(win, `!document.querySelector('#appUpdateDot').hidden && !document.querySelector('#appUpdateNote').hidden`, 25000, 'update detected'), 'E189', '新版が検知され、設定のボタンに目印と注記が出る');
    log(await waitFor(win, `!document.querySelector('#updateBanner').hidden`, 10000, 'update banner'), 'E189b', '再生中の検知では常駐バナーが出る（探さなくてよい場所で知らせる）');
    log(((await txt(win, '#toast')) || '').includes('新しいバージョンがあります'), 'E190', '新版の検知がトーストでも一度知らされる', await txt(win, '#toast'));
    log((await js(win, `window.__p20mark`)) === 1, 'E191', '新版を検知しても自動リロードされない（ページは旧版のまま）');
    log(await waitFor(win, PLAYING + ` && ['Alpha Song', 'Beta Song', 'Gamma Song'].includes(document.querySelector('#nowTitle').textContent)`, 8000, 'playback continues'), 'E192', '新版を検知しても再生が中断されない（pause アイコンのまま・同アルバム内）');
    // E193: 強制リロードで実際に新版 SW へ切り替わる（キャッシュは v63 のみ）
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    await sleep(300);
    await js(win, `document.querySelector('#appUpdateBtn').click(); true;`);
    log(await waitFor(win, `typeof window.__p20mark === 'undefined' && !!document.querySelector('#appVersion')`, 25000, 'force reload'), 'E193', '「アプリを最新版に更新」でページが読み直される');
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `(document.querySelector('#appVersion') || { textContent: '' }).textContent.includes('SW: v63')`, 15000, 'now v63'), 'E194', '強制リロード後は新しい SW（v63）が有効になっている', await txt(win, '#appVersion'));
    log(await waitFor(win, `(async () => JSON.stringify(await caches.keys()) === JSON.stringify(['square-player-v63']))()`, 20000, 'p20 caches v63 only'), 'E195', '強制リロード後のキャッシュは新版のみ', await js(win, `caches.keys()`));
    // E196: sw.js を元に戻し、もう一度強制リロードすると v62 に戻る（往復できる）
    fs.writeFileSync(swPath, swOrig);
    await js(win, `window.__p20mark2 = 1; true;`);
    await js(win, `document.querySelector('#appUpdateBtn').click(); true;`);
    await waitFor(win, `typeof window.__p20mark2 === 'undefined' && !!document.querySelector('#appVersion')`, 25000, 'force reload back');
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `(document.querySelector('#appVersion') || { textContent: '' }).textContent.includes('v62')`, 15000, 'back to v62'), 'E196', 'sw.js を戻して強制リロードすると v62 に戻る', await txt(win, '#appVersion'));
    log(await waitFor(win, `(async () => JSON.stringify(await caches.keys()) === JSON.stringify(['square-player-v62']))()`, 20000, 'p20 caches v62 only'), 'E197', '戻した後のキャッシュは v62 のみ', await js(win, `caches.keys()`));
  } finally {
    fs.writeFileSync(swPath, swOrig);
  }
  win.close();
}

// ============ P21: PWA の Bandcamp 制限撤廃（リゾルバ経路＋同 origin リレー） ============
// ブリッジ（window.bandcampSession）を注入しない素の PWA 状態で、Search の
// キーワード検索がリゾルバ経路（MusicBrainz 同定→/music 列挙）で候補を出し、
// ディスコグラフィパネルもリレー経由で Bandcamp 列挙できることを検証する。
// MB は P19 と同じ webRequest リダイレクト、Discogs と /music 列挙は
// テストサーバのリレースタブ（/relay/discogs.py・/relay/bc-music.py）が
// 担う。実リレーの live 検証は
// デプロイ時の curl 確認（UPDATES.md に記録）が担当。
async function phase21() {
  const win = await newWin('p21');
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('/ws/2/artist/?query=')) cb({ redirectURL: BASE + 'stub/mb-artist-search' });
      else if (u.includes('musicbrainz.org')) cb({ redirectURL: BASE + (u.includes('inc=url-rels') ? 'stub/mb-artist-rels' : (u.includes('inc=releases') || u.includes('inc=recordings') ? 'stub/mb-rg-detail' : 'stub/mb-rg')) });
      else if (u.includes('itunes.apple.com')) cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      else if (u.includes('i.discogs.com')) cb({ redirectURL: BASE + 'stub/caa' });
      else cb({ redirectURL: BASE + 'stub/caa' });
    }
  );
  // ブリッジが無いこと（＝PWA 経路であること）の確認
  log((await js(win, `typeof window.bandcampSession === 'undefined'`)) === true, 'E198', 'P21 は殻ブリッジなし（PWA 経路）で検証する');
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  // 「検索結果」ラベルの後ろにある候補行だけを対象にする JS 式（マウント済み行と区別する）
  const candRow = (t) => `(() => { const box = document.querySelector('#searchResults'); let inCand = false; for (const el of box.children) { if (el.classList.contains('Search__bc__label')) { inCand = el.textContent.includes('検索結果'); continue; } if (inCand && el.classList.contains('Search__results__row') && el.textContent.includes('${t}')) return true; } return false; })()`;
  const clickCand = (t) => `(() => { const box = document.querySelector('#searchResults'); let inCand = false; for (const el of box.children) { if (el.classList.contains('Search__bc__label')) { inCand = el.textContent.includes('検索結果'); continue; } if (inCand && el.classList.contains('Search__results__row') && el.textContent.includes('${t}')) { el.click(); return true; } } return false; })()`;
  // E199: ブリッジが無くても placeholder とヒントがキーワード検索の案内になる
  await js(win, `document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true })); true;`);
  log((await js(win, `document.querySelector('#searchInput').placeholder`)).includes('アーティスト名・アルバム名で検索')
    && (await txt(win, '#searchResults')).includes('キーワードで検索すると'),
    'E199', 'PWA でも Bandcamp の入力欄がキーワード検索の案内になる', await js(win, `document.querySelector('#searchInput').placeholder`));
  // E200: キーワード（アーティスト名）→ リゾルバ経路で候補が出る
  await enter('Test Artist');
  log(await waitFor(win, candRow('BC Only Single'), 20000, 'resolver candidates'), 'E200', 'PWA のキーワード検索がリゾルバ経路で候補を出す');
  // E201/E202: 候補クリック → ページ解決なしで直接マウント → 埋め込みが開く
  await js(win, clickCand('Test Album'));
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=111')`, 10000, 'resolver mount embed'), 'E201', 'リゾルバ候補を選ぶと直接マウント→埋め込みが開く');
  log(((await js(win, `localStorage.getItem('squareplayer.bcEmbed')`)) || '').includes('111'), 'E202', 'リゾルバ経路のマウントでも bcEmbed に記録される');
  // E203: アルバムページ URL の貼付 → リレーの /music 列挙と照合してマウントできる
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'embed closed p21');
  await enter('https://testartist.bandcamp.com/album/test-album');
  log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=111')`, 15000, 'relay page-url mount'), 'E203', 'PWA でアルバムページ URL を貼るとリレー照合でマウント→埋め込みが開く');
  // E204: カスタムドメインのページ URL は照合できないため従来の案内トーストになる
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'embed closed p21 b');
  await enter('https://music.example.com/album/some-album');
  log(await waitFor(win, `(document.querySelector('#toast') || { textContent: '' }).textContent.includes('EmbeddedPlayer')`, 8000, 'custom domain guidance'), 'E204', 'カスタムドメインのページ URL は埋め込み用 URL の案内になる');
  // E205: ディスコグラフィパネルも PWA ではリレー経由で Bandcamp 列挙できる
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p21 scan');
  await js(win, `document.querySelector('#tracklist > div').click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p21 play');
  await js(win, `document.querySelector('#discographyPanelBtn').click(); true;`);
  log(await waitFor(win, `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].some(c => c.getAttribute('data-title') === 'BC Only Single')`, 20000, 'disco via relay'), 'E205', 'ディスコグラフィ: PWA でもリレー経由で Bandcamp セルが出る');
  win.close();
}

// ============ P22: 埋め込み表示中のパネル出し分け（2026-12-05 新仕様） ============
// 埋め込み（Bandcamp マウント等）の再生中はパネルをホバーで開かず、下部中央の
// ハンバーガーアイコンでだけ開く。パネルはホバー離脱で閉じず、
// 同じ席の閉じるアイコンでだけ閉じる。ローカル再生時は従来どおり
// ホバー開閉になることを、モード切替まで含めて検証する。
// 注意: ハーネスの sendInputEvent は OS 入力と違い、読み込み済み cross-origin
// iframe の上でも親ドキュメントへ pointermove が届いてしまう（実機の Chromium
// 入力経路では届かない＝実機バグの再現はハーネスではできない）。ここでは
// 新仕様の状態遷移とヒットテスト（elementFromPoint）を合格条件にする。
async function phase22() {
  const win = await newWin('p22');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p22 scan');
  const panelOpen = () => js(win, `document.querySelector('#panel').classList.contains('open')`);
  // ローカル（埋め込みなし）: 従来どおりホバーで開く＆専用ボタンは出ない
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(await panelOpen(), 'E206', 'ローカル再生時はホバーでパネルが開く（従来どおり）');
  log((await js(win, `!document.querySelector('#panelHideBtn') && document.querySelector('#panelShowBtn').hidden`)) === true,
    'E207', 'ローカル再生時はハンバーガーアイコンが出ない');
  await js(win, `document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  // Bandcamp マウント（P18 と同じスタブブリッジ＋手順）
  await js(win, `window.bandcampSession = {
    resolveUrl: async (url) => ({ status: 'ok', album: { kind: 'album', albumId: '2736428761', title: 'Alice', artist: 'Bitplane', artworkUrl: '', pageUrl: url } }),
    search: async (q) => ({ status: 'ok', results: [{ kind: 'album', title: 'Alice', artist: 'Bitplane', url: 'https://bitplane.bandcamp.com/album/alice', artUrl: '' }] }),
    loginState: async () => ({ loggedIn: false }), owns: async () => ({ status: 'unknown' }), openLogin: () => {},
  }; true;`);
  await js(win, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'Alice Bitplane';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Alice'))`, 10000, 'p22 candidates');
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
  await waitFor(win, `!document.querySelector('#embed').hidden`, 10000, 'p22 embed open');
  await sleep(500);
  log(!(await panelOpen()), 'E208', '埋め込み: マウント直後はパネルが開いていない（いきなり表示しない）');
  let h = await hitTest(win, '#panelShowBtn');
  log((await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true && h.ok, 'E209', '埋め込み: 下部中央のハンバーガーアイコンが出て遮蔽されていない', h);
  h = await hitTest(win, '#embed');
  log(h.ok, 'E210', '埋め込み: パネルが閉じている間はステージ中央のヒットが iframe（埋め込みを操作できる）', h);
  // 埋め込み上部バー（左タイトル／右 download・share）のヒットが iframe に届くこと。
  // ページ側 #dragBand が全幅で残ると上部一帯のクリックを食う（2026-12-13 実機動画）
  const topHits = () => js(win, `(() => { const r = document.querySelector('#stage').getBoundingClientRect();
    const at = (x, y) => { const el = document.elementFromPoint(r.left + x, r.top + y); return el ? (el.id || el.className) : null; };
    return { left: at(40, 16), right: at(r.width - 40, 16), center: at(r.width / 2, 16), seek: at(40, 95) }; })()`);
  let th = await topHits();
  log(th.left === 'embed' && th.right === 'embed' && th.center === 'dragBand',
    'E210b', '埋め込み: 上部バー左右（タイトル/download・share）のヒットが iframe、中央だけドラッグ帯', th);
  // ホバー系のイベントでは開かない（合成イベントで開閉ハンドラを直接叩く）
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    document.querySelector('#stage').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    document.querySelector('#hoverZone').dispatchEvent(new MouseEvent('mouseenter')); true;`);
  await sleep(300);
  log(!(await panelOpen()), 'E211', '埋め込み: ホバー（pointermove / hoverZone）ではパネルが開かない');
  // 表示ボタンの実クリックで開く
  await realClick(win, '#panelShowBtn');
  log(await panelOpen(), 'E212', '埋め込み: 「コントロールパネルを表示」の実クリックでパネルが開く');
  log((await js(win, `['#nowInfo','#prevBtn','#playBtn','#nextBtn','#seekRow','#albumBar','#tracklist'].every(s => getComputedStyle(document.querySelector(s)).display === 'none') && getComputedStyle(document.querySelector('#panelBtns')).display !== 'none' && getComputedStyle(document.querySelector('#gearBtn')).display !== 'none'`)) === true,
    'E212b', '埋め込み: ローカル用コントロール（タイトル/⏮⏸⏭/シーク/アルバムバー）は消え、パネルボタン行と⚙は残る');
  th = await topHits();
  log(th.left === 'embed' && th.right === 'embed' && th.seek === 'embed',
    'E212c', '埋め込み: パネル表示中も上部バーとシークバー位置のヒットが iframe（パネル空き領域は透過）', th);
  // パネル表示中はボタン類が遮蔽されず、実クリックが効く
  h = await hitTest(win, '#buyPanelBtn');
  log(h.ok, 'E213a', '埋め込み: パネル表示中は「購入リンク」ボタンが遮蔽されていない', h);
  await realClick(win, '#buyPanelBtn');
  log(await waitFor(win, `!document.querySelector('#pane-buy').hidden`, 8000, 'p22 buy pane'), 'E213', '埋め込み: パネル表示中の実クリックで購入リンクペインが開く');
  await js(win, `document.querySelector('#pane-buy .SidePanel__back__button').click(); true;`);
  await sleep(300);
  // パネル表示中にホバー離脱（mouseleave）しても閉じない
  await js(win, `document.querySelector('#panel').dispatchEvent(new MouseEvent('mouseleave'));
    document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  log(await panelOpen(), 'E214', '埋め込み: パネル表示中にマウスが離れてもパネルは閉じない');
  // 閉じるアイコンでパネルだけ閉じ、埋め込みは残る＆表示ボタンが戻る
  log((await js(win, `!document.querySelector('#panelHideBtn') && !document.querySelector('#panelCloseBtn').hidden`)) === true, 'E215a', '埋め込み: 「埋め込みに戻る」は無く、閉じるアイコンが出ている');
  await realClick(win, '#panelCloseBtn');
  log(!(await panelOpen())
    && (await js(win, `!document.querySelector('#embed').hidden`)) === true
    && (await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true,
    'E215', '埋め込み: 閉じるアイコンでパネルだけ閉じ、埋め込みと表示ボタンが残る');
  // 埋め込み自体を閉じると表示ボタンも消える
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'p22 embed closed');
  log((await js(win, `document.querySelector('#panelShowBtn').hidden && !document.querySelector('#panelHideBtn')`)) === true,
    'E216', '埋め込みを閉じると専用ボタンが両方消える');
  // ローカル仕様に戻る: ホバーで開く
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(await panelOpen(), 'E217', '埋め込みを閉じた後はホバーでパネルが開く（ローカル仕様に戻る）');
  win.close();
}

// ============ P23: 埋め込み時のボタン行列（ヒットテスト＋実クリック） ============
// お兄ちゃんの必須要件（2026-12-05）: 各ボタンについて「UI の最前面から実際に
// 押せるか（elementFromPoint で最前面がボタン自身）」と「実マウス相当の入力で
// 期待どおり動くか」を検証する。対象は埋め込みを「表示しただけ（再生操作なし）」
// の状態 — 仕様の条件は「埋め込み再生時」ではなく「埋め込み時」。
async function phase23() {
  const win = await newWin('p23');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p23 scan');
  await js(win, `window.bandcampSession = {
    resolveUrl: async (url) => ({ status: 'ok', album: { kind: 'album', albumId: '2736428761', title: 'Alice', artist: 'Bitplane', artworkUrl: '', pageUrl: url } }),
    search: async (q) => ({ status: 'ok', results: [{ kind: 'album', title: 'Alice', artist: 'Bitplane', url: 'https://bitplane.bandcamp.com/album/alice', artUrl: '' }] }),
    loginState: async () => ({ loggedIn: false }), owns: async () => ({ status: 'unknown' }), openLogin: () => {},
  }; true;`);
  await js(win, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'Alice Bitplane';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Alice'))`, 10000, 'p23 candidates');
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
  await waitFor(win, `!document.querySelector('#embed').hidden`, 10000, 'p23 embed open');
  await sleep(500);
  const panelOpen = () => js(win, `document.querySelector('#panel').classList.contains('open')`);
  // E218/E219: 埋め込み表示中（再生していない）でも表示ボタンが最前面で押せ、パネルが開く
  let h = await hitTest(win, '#panelShowBtn');
  log((await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true && h.ok,
    'E218', '埋め込み時（未再生）: 「コントロールパネルを表示」が出て遮蔽されていない', h);
  await realClick(win, '#panelShowBtn');
  log(await panelOpen(), 'E219', '埋め込み時（未再生）: 表示ボタンの実クリックでパネルが開く');
  // E317: パネルボタン行はアイコン化（v50）。テキストは無く、aria-label/title に
  // 名称を保持し、アイコン高さは左上の⚙よりタイプスケール1段上（20px対16px）
  const iconInfo = await js(win, `(() => {
    const btns = [...document.querySelectorAll('#panelBtns .Control__panels__button')];
    const gearH = document.querySelector('#gearBtn svg').getBoundingClientRect().height;
    return {
      count: btns.length,
      allSvg: btns.every(b => b.querySelector('svg path')),
      noText: btns.every(b => b.textContent.trim() === ''),
      labels: btns.map(b => b.getAttribute('aria-label') + '/' + b.title),
      heights: btns.map(b => Math.round(b.querySelector('svg').getBoundingClientRect().height)),
      gearH: Math.round(gearH),
      noFrame: btns.every(b => { const cs = getComputedStyle(b); return cs.backgroundColor === 'rgba(0, 0, 0, 0)' && cs.borderTopWidth === '0px'; }),
      sizes: btns.map(b => { const r = b.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); }),
    };
  })()`);
  log(iconInfo.count === 5 && iconInfo.allSvg && iconInfo.noText
    && iconInfo.labels.join(',') === '購入リンク/購入リンク,作者情報/作者情報,コメント/コメント,メディア/メディア,ディスコグラフィ/ディスコグラフィ'
    && iconInfo.gearH === 16 && iconInfo.heights.every(h => h === 20)
    && iconInfo.noFrame && new Set(iconInfo.sizes).size === 1,
    'E317', 'パネルボタン行がアイコン化され（背景・枠なし、大きさ統一）、名称は aria-label/title、サイズは⚙の1段上（20px）', iconInfo);
  // E220〜E229: 5つのパネルボタンを1つずつ、最前面チェック＋実クリックで開く
  let n = 220;
  for (const [btn, id, label] of [
    ['#buyPanelBtn', 'buy', '購入リンク'], ['#artistPanelBtn', 'artist', '作者情報'],
    ['#commentsPanelBtn', 'comments', 'コメント'], ['#mediaPanelBtn', 'media', 'メディア'],
    ['#discographyPanelBtn', 'discography', 'ディスコグラフィ'],
  ]) {
    h = await hitTest(win, btn);
    log(h.ok, 'E' + n, `埋め込み時: パネル表示中の「${label}」ボタンが遮蔽されていない`, h); n++;
    await realClick(win, btn);
    log(await waitFor(win, `!document.querySelector('#pane-${id}').hidden`, 8000, 'p23 pane ' + id),
      'E' + n, `埋め込み時: 「${label}」の実クリックでペインが開く`); n++;
    await js(win, `document.querySelector('#pane-${id} .SidePanel__back__button').click(); true;`);
    await sleep(300);
  }
  // E230/E231: 閉じるアイコンも最前面で押せ、パネルだけ閉じて埋め込みが残る
  h = await hitTest(win, '#panelCloseBtn');
  log(h.ok, 'E230', '埋め込み時: 閉じるアイコンボタンが遮蔽されていない', h);
  await realClick(win, '#panelCloseBtn');
  log(!(await panelOpen())
    && (await js(win, `!document.querySelector('#embed').hidden`)) === true
    && (await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true,
    'E231', '埋め込み時: 閉じるアイコンの実クリックでパネルだけ閉じ、埋め込みと表示ボタンが残る');
  // E232/E233: ⇄（embedClose）は下部中央のアイコン列にあり、右上のウィンドウ操作ゾーン
  // （88×40px）と重ならず、最前面で押せて埋め込みが閉じる
  const ec = await js(win, `(() => { const b = document.querySelector('#embedClose'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(ec.x), y: Math.round(ec.y) });
  await sleep(400);
  h = await hitTest(win, '#embedClose');
  const geo = await js(win, `(() => { const s = document.querySelector('#stage').getBoundingClientRect(); const r = document.querySelector('#embedClose').getBoundingClientRect();
    return { cx: r.left + r.width / 2, stageCx: s.left + s.width / 2, bottomGap: s.bottom - r.bottom, inWinZone: r.right > s.right - 88 && r.top < s.top + 40 }; })()`);
  log(h.ok && Math.abs(geo.cx - geo.stageCx) < 60 && geo.bottomGap < 30 && !geo.inWinZone, 'E232',
    '埋め込み時: ⇄ は下部中央のアイコン列にあり最前面で押せて、右上のウィンドウ操作ゾーンと重ならない', { h, geo });
  await realClick(win, '#embedClose');
  log(await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'p23 embed closed'),
    'E233', '埋め込み時: ⇄ の実クリックで埋め込みが閉じる');
  // E234〜E236: 設定セクション（Discogs・アプリ）が現行コードで描画され、更新ボタンが押せる
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  await realClick(win, '#gearBtn');
  log(await waitFor(win, `!document.querySelector('#settings').hidden`, 5000, 'p23 settings'),
    'E234', '歯車の実クリックで設定が開く');
  log((await js(win, `![...document.querySelectorAll('.Settings__head__label')].some(e => e.textContent === 'Discogs') && !document.querySelector('#discogsToken') && !!document.querySelector('#amLoginBtn')`)) === true,
    'E235', '設定に Discogs セクションは無く、Apple Music ログイン欄がある（現行フラグメントで描画されている）');
  await js(win, `document.querySelector('#appUpdateBtn').scrollIntoView({ block: 'center' }); true;`);
  await sleep(300);
  h = await hitTest(win, '#appUpdateBtn');
  log(h.ok && ((await txt(win, '#appVersion')) || '').includes('v62'),
    'E236', '設定にアプリセクションがあり、更新ボタンが（スクロールして）最前面で押せて、版表示が v62', h);
  await js(win, `document.querySelector('#settingsBack').click(); true;`);
  win.close();
}

// ============ P24: キャッシュ整合（毒性再現→検証付きインストール→自動配信） ============
// 実機事故の条件を再現する: サーバが Cache-Control を送らず Last-Modified が
// 古い（ヒューリスティック鮮度が長い）状態で初回ロードし、HTTP キャッシュを
// 「新鮮な古い応答」で満たしてから新版を出す。現行版の SW は cache:"reload" ＋
// ハッシュ検証でインストールするため、毒された HTTP キャッシュに影響されず
// 新版キャッシュの中身が単一の版で揃うこと、そして検知後の自動配信
// （手が空いていれば自動リロード／再生中はバナー、バナーのボタンで更新）を検証する。
async function phase24() {
  const { execFileSync } = require('child_process');
  const root = path.join(__dirname, '..', 'v62');
  const relFiles = ['sw.js', 'index.html', 'panel.html', 'common/version.js',
    'pages/home/home.html', 'pages/control/control.html', 'pages/search/search.html', 'pages/overlay/overlay.html', 'pages/settings/settings.html',
    'pages/playback/local/local.html', 'pages/playback/youtube/youtube.html', 'pages/playback/bandcamp/bandcamp.html', 'pages/playback/apple/apple.html',
    'pages/buy/buy.html', 'pages/artist/artist.html', 'pages/comments/comments.html',
    'pages/media/media.html', 'pages/discography/discography.html'];
  const originals = {};
  for (const f of relFiles) originals[f] = fs.readFileSync(path.join(root, f), 'utf8');
  const rootFiles = ['index.html', 'panel.html', 'sw.js'];
  const rootOriginals = {};
  for (const f of rootFiles) rootOriginals[f] = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const bump = (from, to) => {
    for (const f of relFiles) fs.writeFileSync(path.join(root, f), fs.readFileSync(path.join(root, f), 'utf8').split(from).join(to));
    execFileSync('node', [path.join(__dirname, '..', 'tools', 'gen-sw-manifest.js'), 'v62'], { stdio: 'pipe' });
    // ルートページ／ルート SW も新版として再生成する（実リリース相当）
    execFileSync('node', [path.join(__dirname, '..', 'tools', 'gen-root.js'), 'v62', to], { stdio: 'pipe' });
  };
  const restore = () => {
    for (const f of relFiles) fs.writeFileSync(path.join(root, f), originals[f]);
    for (const f of rootFiles) fs.writeFileSync(path.join(__dirname, '..', f), rootOriginals[f]);
  };
  await setStub('/setoldlm?on=1');
  const win = await newWin('p24');
  try {
    log(await waitFor(win, `(async () => (await caches.keys()).includes('square-player-v62'))()`, 30000, 'p24 sw v62'),
      'E237', '古い Last-Modified 環境でも初回インストールが完了し、キャッシュは v62 のみ',
      await js(win, `caches.keys()`));
    // 再生開始（検知中は「手が離せない」側の検証用）
    await js(win, fakeDirJS(ALBUM_A));
    await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
    await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p24 scan');
    await js(win, `document.querySelector('#tracklist > div').click(); true;`);
    const PLAYING = `document.querySelector('#playBtn').innerHTML.includes('M48 64C21.5')`;
    await waitFor(win, PLAYING, 10000, 'p24 playing');
    await js(win, `window.__p24mark = 1; true;`);
    // v63 をリリースする（ディスク差し替え＋マニフェスト再生成）
    bump('v62', 'v63');
    await js(win, `(async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); return true; })()`);
    log(await waitFor(win, `(async () => (await caches.keys()).includes('square-player-v63'))()`, 30000, 'p24 sw v63'),
      'E238a', '新版 SW のインストールが完了する');
    // E238: 毒された HTTP キャッシュがあっても、新版キャッシュの中身は新しい版で揃う
    // （キャッシュ名の出現ではなく、インストール完了後に中身が揃うまで待って判定する）
    log(await waitFor(win, `(async () => { const c = await caches.open('square-player-v63'); const r = await c.match(new URL('pages/settings/settings.html', document.baseURI).href); if (!r) return false; const t = await r.text(); return t.includes('app-version: v63'); })()`, 20000, 'p24 cache content v63'),
      'E238', '新版キャッシュ内の settings.html は v63 のスタンプを持つ（HTTP キャッシュの毒が混入しない）');
    // E239: 再生中の検知ではバナーが出て、自動リロードはされず、再生が続く
    log(await waitFor(win, `!document.querySelector('#updateBanner').hidden`, 15000, 'p24 banner'),
      'E239a', '再生中に新版を検知すると常駐バナーが出る');
    log((await js(win, `window.__p24mark`)) === 1 && (await js(win, PLAYING)) === true,
      'E239', '再生中は自動リロードされず、再生が続いている');
    // 修正後のサーバ相当（no-cache）に戻し、再生を止めてフォーカスで再評価 → 自動リロード
    await setStub('/setoldlm?on=0');
    await setStub('/setnocache?on=1');
    await js(win, `document.querySelector('#playBtn').click(); true;`);
    await waitFor(win, `document.querySelector('#playBtn').innerHTML.includes('M73 39c')`, 8000, 'p24 paused');
    await js(win, `window.dispatchEvent(new Event('focus')); true;`);
    log(await waitFor(win, `typeof window.__p24mark === 'undefined'`, 30000, 'p24 auto reload'),
      'E240a', '手が空いたら（停止＋フォーカス）自動で読み直される（更新ボタンを探さなくてよい）');
    log(await waitFor(win, `document.querySelector('meta[name="app-version"]').content === 'v63'`, 15000, 'p24 now v63'),
      'E240b', '自動リロード後は文書の版が v63 で揃う');
    // 毒環境では強制更新の着地ページが「モジュールだけ旧版」の混在になり得て、
    // その場合は整合性チェックが自動修復（もう1回読み直し）する。修復の
    // 読み直しが終わってページが安定するまで待ってから次へ進む
    await waitFor(win, `window.__appReady === true`, 20000, 'p24 settled 1');
    await sleep(2000);
    await waitFor(win, `window.__appReady === true`, 20000, 'p24 settled 2');
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `(document.querySelector('#appVersion') || { textContent: '' }).textContent.includes('v63')`, 15000, 'p24 version label v63')
      && await waitFor(win, `(async () => JSON.stringify(await caches.keys()) === JSON.stringify(['square-player-v63']))()`, 20000, 'p24 caches v63 only'),
      'E240', '自動リロード後: 版表示が v63、キャッシュは v63 のみ', await js(win, `caches.keys()`));
    await js(win, `document.querySelector('#settingsBack').click(); true;`);
    // 第2サイクル: 埋め込み表示中（＝手が離せない）に v64 を検知 → バナーのボタンで更新
    await js(win, `window.bandcampSession = {
      resolveUrl: async (url) => ({ status: 'ok', album: { kind: 'album', albumId: '2736428761', title: 'Alice', artist: 'Bitplane', artworkUrl: '', pageUrl: url } }),
      search: async (q) => ({ status: 'ok', results: [{ kind: 'album', title: 'Alice', artist: 'Bitplane', url: 'https://bitplane.bandcamp.com/album/alice', artUrl: '' }] }),
      loginState: async () => ({ loggedIn: false }), owns: async () => ({ status: 'unknown' }), openLogin: () => {},
    }; true;`);
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = 'Alice Bitplane';
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
    await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Alice'))`, 10000, 'p24 candidates');
    await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
    await waitFor(win, `!document.querySelector('#embed').hidden`, 10000, 'p24 embed open');
    await js(win, `window.__p24mark2 = 1; true;`);
    bump('v63', 'v64');
    await js(win, `(async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); return true; })()`);
    log(await waitFor(win, `!document.querySelector('#updateBanner').hidden`, 25000, 'p24 banner v64')
      && (await js(win, `window.__p24mark2`)) === 1,
      'E241', '埋め込み表示中に新版を検知しても自動リロードされず、バナーが出る',
      await js(win, `(async () => ({ mark: window.__p24mark2, banner: !document.querySelector('#updateBanner').hidden, embed: !document.querySelector('#embed').hidden, path: location.pathname, sess: JSON.stringify(sessionStorage), caches: await caches.keys(), ctrl: navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL }))()`));
    await realClick(win, '#updateBannerBtn');
    log(await waitFor(win, `typeof window.__p24mark2 === 'undefined'`, 30000, 'p24 banner reload'),
      'E242a', 'バナーの「今すぐ更新」の実クリックで読み直される');
    log(await waitFor(win, `document.querySelector('meta[name="app-version"]').content === 'v64'`, 15000, 'p24 now v64')
      && await waitFor(win, `(async () => JSON.stringify(await caches.keys()) === JSON.stringify(['square-player-v64']))()`, 20000, 'p24 caches v64 only'),
      'E242', 'バナー経由の更新後: 文書の版が v64、キャッシュは v64 のみ', await js(win, `caches.keys()`));
  } finally {
    restore();
    await setStub('/setoldlm?on=0');
    await setStub('/setnocache?on=0');
  }
  win.close();
}

// ============ P25: 版混在の自己修復（毒キャッシュ→検知→自動修復→ループなし） ============
// 実機で起きた「SW は新しいのにフラグメントが古い」を、SW キャッシュ内の
// settings.html のスタンプだけを書き換えて再現する。起動時の整合性チェックが
// 検知し、自動修復（全キャッシュ破棄＋読み直し）で版が揃うことを検証する。
async function phase25() {
  await setStub('/setnocache?on=1');
  const win = await newWin('p25');
  try {
    await waitFor(win, `(async () => (await caches.keys()).includes('square-player-v62'))()`, 30000, 'p25 sw v62');
    await js(win, `(async () => { const c = await caches.open('square-player-v62'); const url = new URL('pages/settings/settings.html', location.href).href;
      const r = await c.match(url); const t = await r.text();
      await c.put(url, new Response(t.replace('app-version: v62', 'app-version: v33'), { headers: { 'Content-Type': 'text/html' } })); return true; })()`);
    await js(win, `location.reload(); true;`);
    log(await waitFor(win, `(async () => { const ks = await caches.keys(); if (!ks.includes('square-player-v62')) return false; const c = await caches.open('square-player-v62'); const r = await c.match(new URL('pages/settings/settings.html', document.baseURI).href); if (!r) return false; const t = await r.text(); return t.includes('app-version: v62'); })()`, 40000, 'p25 healed'),
      'E243', '混在を検知して自動修復し、キャッシュ内フラグメントの版が SW と揃う');
    await js(win, `window.__p25mark = 1; true;`);
    await sleep(4000);
    log((await js(win, `window.__p25mark`)) === 1, 'E244', '修復後は自動リロードが繰り返されない（ループしない）');
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `!document.querySelector('#settings').hidden && !!document.querySelector('#amLoginBtn')`, 8000, 'p25 settings ok'),
      'E245', '修復後も設定画面が開ける');
  } finally {
    await setStub('/setnocache?on=0');
  }
  win.close();
}

// ============ P26: マニフェスト検証（原子性）と起動失敗の画面表示 ============
// (1) 資産を1つでも改変してマニフェストとズレた新版は、インストール検証で
//     弾かれて有効化されない（旧版が動き続ける）こと。
// (2) キャッシュ内の overlay.js を export の無い旧版相当に差し替えると
//     main.js の初期化が失敗し、コンソールでなく画面に「版が混在しています」
//     と出ること。その修復ボタンで実際に直ること。
async function phase26() {
  const root = path.join(__dirname, '..', 'v62');
  const swPath = path.join(__dirname, '..', 'sw.js'); // ルート SW
  const cssPath = path.join(root, 'common', 'common.css'); // v55 リファクターで css/ から移設
  const swOrig = fs.readFileSync(swPath, 'utf8');
  const cssOrig = fs.readFileSync(cssPath, 'utf8');
  const win = await newWin('p26a');
  try {
    await waitFor(win, `(async () => (await caches.keys()).includes('square-player-v62'))()`, 30000, 'p26 sw v62');
    fs.writeFileSync(cssPath, cssOrig + '\n/* tampered for manifest test */\n');
    fs.writeFileSync(swPath, swOrig.replace('square-player-v62', 'square-player-v63'));
    await js(win, `(async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); return true; })()`);
    await waitFor(win, `(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r && !r.installing && !r.waiting; })()`, 30000, 'p26 install settled');
    await sleep(1000);
    log(JSON.stringify(await js(win, `caches.keys()`)) === JSON.stringify(['square-player-v62']),
      'E246', 'マニフェストとズレた新版はインストール検証で弾かれ、キャッシュは旧版のみのまま', await js(win, `caches.keys()`));
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    log(await waitFor(win, `(document.querySelector('#appVersion') || { textContent: '' }).textContent.includes('v62')`, 10000, 'p26 still v62')
      && (await js(win, `document.querySelector('#updateBanner').hidden`)) === true,
      'E247', '弾かれた新版は有効化されず、旧版（v62）がそのまま動き続ける', await txt(win, '#appVersion'));
  } finally {
    fs.writeFileSync(swPath, swOrig);
    fs.writeFileSync(cssPath, cssOrig);
  }
  win.close();
  // (2) 起動失敗の画面表示と修復
  await setStub('/setnocache?on=1');
  const win2 = await newWin('p26b');
  try {
    await waitFor(win2, `(async () => (await caches.keys()).includes('square-player-v62'))()`, 30000, 'p26b sw v62');
    await js(win2, `(async () => { const c = await caches.open('square-player-v62');
      await c.put(new URL('pages/overlay/overlay.js', location.href).href, new Response('export {};', { headers: { 'Content-Type': 'text/javascript' } })); return true; })()`);
    await js(win2, `location.reload(); true;`);
    log(await waitFor(win2, `!document.querySelector('#bootError').hidden`, 30000, 'p26 boot error shown'),
      'E248a', 'モジュール混在で初期化が失敗すると、画面に起動エラー表示が出る（コンソールだけではない）');
    log((await js(win2, `!document.querySelector('#bootError').hidden`)) === true && ((await txt(win2, '#bootError')) || '').includes('混在'),
      'E248', '起動エラー表示が「版が混在しています」と伝える', await txt(win2, '#bootError'));
    await realClick(win2, '#bootError .Common__boot__button');
    log(await waitFor(win2, `window.__appReady === true`, 40000, 'p26 repaired boot'),
      'E249', '起動エラー表示の「更新して読み直す」で修復され、アプリが正常に起動する');
  } finally {
    await setStub('/setnocache?on=0');
  }
  win2.close();
}

// ============ P27: ルートページ（/player/ が入口、資産は版フォルダ） ============
// 安定 URL（/）はリダイレクトせず、そのままアプリとして起動すること
// （資産は <base> 経由で版フォルダから読む）。殻が開く /panel.html?panel=...
// もルートの実ページとして起動し、URL が版フォルダへ移らないこと。
async function phase27() {
  const win = await newWin('p27a', { url: BASE });
  log(await waitFor(win, `location.pathname === '/' && window.__appReady === true`, 30000, 'p27 boot'),
    'E250', 'ルートページ（/）がリダイレクトせずアプリとして起動する', await js(win, `location.pathname`));
  win.close();
  const win2 = await newWin('p27b', { url: BASE + 'panel.html?panel=buy' });
  log(await waitFor(win2, `location.pathname === '/panel.html' && location.search.includes('panel=buy') && window.__appReady === true`, 30000, 'p27 panel root'),
    'E251', 'ルート panel.html がクエリを引き継いだままパネルとして起動する', await js(win2, `location.pathname + location.search`));
  win2.close();
}

// ============ P28: 埋め込み時の「コントロールパネルを閉じる」ボタン ============
// 実機指摘（2026-12-09）: 「表示」ボタンでパネルを開いても、閉じるボタンが
// 無いように見える。開く操作と対になる #panelCloseBtn（下部中央・同じ席）が、
// パネル表示中だけ出て、実クリックでパネルだけ閉じられることを検証する。
async function phase28() {
  const win = await newWin('p28');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p28 scan');
  const panelOpen = () => js(win, `document.querySelector('#panel').classList.contains('open')`);
  await js(win, `window.bandcampSession = {
    resolveUrl: async (url) => ({ status: 'ok', album: { kind: 'album', albumId: '2736428761', title: 'Alice', artist: 'Bitplane', artworkUrl: '', pageUrl: url } }),
    search: async (q) => ({ status: 'ok', results: [{ kind: 'album', title: 'Alice', artist: 'Bitplane', url: 'https://bitplane.bandcamp.com/album/alice', artUrl: '' }] }),
    loginState: async () => ({ loggedIn: false }), owns: async () => ({ status: 'unknown' }), openLogin: () => {},
  }; true;`);
  await js(win, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'Alice Bitplane';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Alice'))`, 10000, 'p28 candidates');
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Alice')).click(); true;`);
  await waitFor(win, `!document.querySelector('#embed').hidden`, 10000, 'p28 embed open');
  await sleep(500);
  log((await js(win, `document.querySelector('#panelCloseBtn').hidden`)) === true,
    'E252', '埋め込み: パネルが閉じている間は「閉じる」ボタンは出ない');
  await realClick(win, '#panelShowBtn');
  log(await panelOpen(), 'E253', '埋め込み: 「表示」ボタンでパネルが開く（P28 前提）');
  const h = await hitTest(win, '#panelCloseBtn');
  log((await js(win, `!document.querySelector('#panelCloseBtn').hidden`)) === true && h.ok,
    'E254', '埋め込み: パネル表示中は下部中央に「コントロールパネルを閉じる」が出て遮蔽されていない', h);
  log((await js(win, `document.querySelector('#panelShowBtn').hidden`)) === true,
    'E255', '埋め込み: パネル表示中は「表示」ボタンが隠れる（開く/閉じるが対で切替わる）');
  await realClick(win, '#panelCloseBtn');
  log(!(await panelOpen())
    && (await js(win, `!document.querySelector('#embed').hidden`)) === true
    && (await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true
    && (await js(win, `document.querySelector('#panelCloseBtn').hidden`)) === true,
    'E256', '埋め込み: 「閉じる」の実クリックでパネルだけ閉じ、埋め込みと「表示」ボタンが戻る');
  win.close();
}

// ============ P29: MB 混雑リトライ＋Discogs 直接検索フォールバック ============
// 実機（2026-12-09）で MB が busy 応答を返し「アーティスト特定不可」と誤表示
// された件への対策。スタブで busy を注入し、(1) 1回だけならリトライで候補が
// 出ること、(2) 尽きたら「混雑しています」の正直なトーストになること、
// (3) MB が空を返す場合は Discogs 検索の完全一致でディスコグラフィが
// Discogs 単独でも成立することを検証する。
async function phase29() {
  const win = await newWin('p29');
  // Discogs 検索フォールバックはリレー経由（サーバ側スタブが応答する）
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('/ws/2/artist/?query=')) cb({ redirectURL: BASE + 'stub/mb-artist-search' });
      else if (u.includes('musicbrainz.org')) cb({ redirectURL: BASE + (u.includes('inc=url-rels') ? 'stub/mb-artist-rels' : 'stub/mb-rg') });
      else if (u.includes('itunes.apple.com')) cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      else if (u.includes('i.discogs.com')) cb({ redirectURL: BASE + 'stub/caa' });
      else cb({ redirectURL: BASE + 'stub/caa' });
    }
  );
  const candRow = (t) => `(() => { const box = document.querySelector('#searchResults'); let inCand = false; for (const el of box.children) { if (el.classList.contains('Search__bc__label')) { inCand = el.textContent.includes('検索結果'); continue; } if (inCand && el.classList.contains('Search__results__row') && el.textContent.includes('${t}')) return true; } return false; })()`;
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  try {
    // (3) MB が空 → Discogs 検索の完全一致でディスコグラフィが成立する
    await setStub('/setmbempty?on=1');
    await js(win, fakeDirJS(ALBUM_A));
    await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
    await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p29 scan');
    await js(win, `document.querySelector('#tracklist > div').click(); true;`);
    await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p29 play');
    await js(win, `document.querySelector('#discographyPanelBtn').click(); true;`);
    log(await waitFor(win, `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].some(c => c.getAttribute('data-title') === 'Vinyl Only EP')`, 20000, 'disco via discogs fallback'),
      'E257', 'MB が空でも Discogs 検索フォールバックでディスコグラフィが出る（特定不可にならない）');
    await setStub('/setmbempty?on=0');
    // (1) busy が1回だけならリトライで候補が出る
    await setStub('/setmbbusy?n=1');
    await enter('Test Artist');
    log(await waitFor(win, candRow('BC Only Single'), 25000, 'candidates after busy retry'),
      'E258', 'MB が1回 busy でもリトライでリゾルバ候補が出る');
    // (2) busy が尽きない場合は「混雑しています」の正直なトーストになる
    await setStub('/setmbbusy?n=99');
    await enter('Busy Artist');
    log(await waitFor(win, `(document.querySelector('#toast') || { textContent: '' }).textContent.includes('混雑しています')`, 25000, 'busy toast'),
      'E259', 'MB の busy が続く場合は「MusicBrainz が混雑しています」と正直に伝える（特定不可と誤表示しない）');
  } finally {
    await setStub('/setmbbusy?n=0');
    await setStub('/setmbempty?on=0');
  }
  win.close();
}

// ============ P30: PWA のキーワード検索リレー（bc-search.py） ============
// 実機（2026-12-09）で、MusicBrainz に Bandcamp リレーションが無いアーティスト
// は PWA で候補が一切出ず静かに行き止まることが判明。PWA でも Bandcamp 本体の
// キーワード検索を使えるよう、同 origin リレー（bc-search.py）経由の検索を
// 第1段にし、リレー不在時は従来のリゾルバ経路に落ちることを検証する。
// あわせて、失敗理由がブラウザの console に残る（切り分け可能）ことも見る。
async function phase30() {
  const win = await newWin('p30');
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('/ws/2/artist/?query=')) cb({ redirectURL: BASE + 'stub/mb-artist-search' });
      else if (u.includes('musicbrainz.org')) cb({ redirectURL: BASE + (u.includes('inc=url-rels') ? 'stub/mb-artist-rels' : 'stub/mb-rg') });
      else if (u.includes('itunes.apple.com')) cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      else if (u.includes('i.discogs.com')) cb({ redirectURL: BASE + 'stub/caa' });
      else cb({ redirectURL: BASE + 'stub/caa' });
    }
  );
  log((await js(win, `typeof window.bandcampSession === 'undefined'`)) === true, 'E260', 'P30 は殻ブリッジなし（PWA 経路）で検証する');
  const candRow = (t) => `(() => { const box = document.querySelector('#searchResults'); let inCand = false; for (const el of box.children) { if (el.classList.contains('Search__bc__label')) { inCand = el.textContent.includes('検索結果'); continue; } if (inCand && el.classList.contains('Search__results__row') && el.textContent.includes('${t}')) return true; } return false; })()`;
  const clickCand = (t) => `(() => { const box = document.querySelector('#searchResults'); let inCand = false; for (const el of box.children) { if (el.classList.contains('Search__bc__label')) { inCand = el.textContent.includes('検索結果'); continue; } if (inCand && el.classList.contains('Search__results__row') && el.textContent.includes('${t}')) { el.click(); return true; } } return false; })()`;
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'bandcamp'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  try {
    // E261: リレー検索（第1段）で候補が出る（MB に Bandcamp 登録が無くても成立する経路）
    await setStub('/setbcsearch?mode=ok');
    await enter('anything');
    log(await waitFor(win, candRow('Relay Search Album'), 15000, 'relay search candidates'), 'E261', 'PWA のキーワード検索がリレー経由で候補を出す');
    // E262: リレー候補（albumId なし）のクリック → /music 列挙と照合してマウント→埋め込みが開く
    await js(win, clickCand('Relay Search Album'));
    log(await waitFor(win, `!document.querySelector('#embed').hidden && document.querySelector('#embed').src.includes('album=111')`, 15000, 'relay candidate mount'),
      'E262', 'リレー検索の候補を選ぶと /music 照合でマウント→埋め込みが開く');
    await js(win, `document.querySelector('#embedClose').click(); true;`);
    await waitFor(win, `document.querySelector('#embed').hidden`, 5000, 'embed closed p30');
    // E263: リレーがチャレンジで、リゾルバ経路も成立しない場合は「チャレンジ」と正直に伝える
    await setStub('/setbcsearch?mode=challenge');
    await setStub('/setmbempty?on=1');
    await enter('Unknown Artist');
    log(await waitFor(win, `(document.querySelector('#toast') || { textContent: '' }).textContent.includes('チャレンジ')`, 20000, 'challenge toast'),
      'E263', 'リレーがチャレンジで止まった場合はその旨をトーストで伝える（静かに行き止まらない）');
    // E264: 失敗理由がブラウザの console（console-message）に残る
    log(win.__logs.some((m) => m.includes('[Bitplane Robot I]') && m.includes('challenge')), 'E264', '検索失敗の理由が console に残る（切り分け可能）',
      win.__logs.filter((m) => m.includes('challenge')));
    await setStub('/setmbempty?on=0');
    // E265: リレーが無い（404）配信では従来のリゾルバ経路にフォールバックして候補が出る
    await setStub('/setbcsearch?mode=absent');
    await enter('Test Artist');
    log(await waitFor(win, candRow('BC Only Single'), 20000, 'resolver fallback candidates'), 'E265', 'リレー不在時はリゾルバ経路にフォールバックして候補が出る');
  } finally {
    await setStub('/setbcsearch?mode=absent');
    await setStub('/setmbempty?on=0');
  }
  win.close();
}

// ============ P31: 設定のマウスアウト＋Discogs サーバ側トークン ============
// 実機報告（2026-12-10）: 設定画面だけがマウスアウトで閉じず残り続けた。
// 原因は closePanel の「設定中は閉じない」抑止が、ウィンドウ離脱の経路
// まで塞いでいたこと。離脱時は設定ごと閉じ、ステージ内の移動では閉じ
// ないことを検証する。あわせて Discogs トークンのサーバ側化（リレー
// 経由・設定画面の入力欄廃止、未設定時は正直に表示）も検証する。
async function phase31() {
  const win = await newWin('p31');
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.discogs.com/*'] },
    (details, cb) => {
      const u = details.url;
      if (u.includes('/ws/2/artist/?query=')) cb({ redirectURL: BASE + 'stub/mb-artist-search' });
      else if (u.includes('musicbrainz.org')) cb({ redirectURL: BASE + (u.includes('inc=url-rels') ? 'stub/mb-artist-rels' : 'stub/mb-rg') });
      else if (u.includes('itunes.apple.com')) cb({ redirectURL: BASE + (u.includes('/lookup') ? 'stub/itunes-lookup' : 'stub/itunes-search') });
      else if (u.includes('i.discogs.com')) cb({ redirectURL: BASE + 'stub/caa' });
      else cb({ redirectURL: BASE + 'stub/caa' });
    }
  );
  try {
    // E266: 設定を開いてステージからマウスアウト → 設定が閉じる
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    await waitFor(win, `!document.querySelector('#settings').hidden`, 5000, 'p31 settings open 1');
    await js(win, `document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
    log(await waitFor(win, `document.querySelector('#settings').hidden && !document.querySelector('#panel').classList.contains('open')`, 5000, 'p31 settings closed by stage leave'),
      'E266', '設定を開いたままステージからマウスアウトすると、設定とパネルが閉じる');
    // E267: ウィンドウ自体からポインタが出た場合も設定が閉じる
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    await waitFor(win, `!document.querySelector('#settings').hidden`, 5000, 'p31 settings open 2');
    await js(win, `window.dispatchEvent(new MouseEvent('mouseout')); true;`);
    log(await waitFor(win, `document.querySelector('#settings').hidden`, 5000, 'p31 settings closed by window out'),
      'E267', '設定を開いたままウィンドウ外へマウスアウトしても設定が閉じる');
    // E268: ステージ内のポインタ移動では設定は閉じない（過剰に閉じない）
    await js(win, `document.querySelector('#gearBtn').click(); true;`);
    await waitFor(win, `!document.querySelector('#settings').hidden`, 5000, 'p31 settings open 3');
    await js(win, `document.querySelector('#panel').dispatchEvent(new MouseEvent('mouseleave')); document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
    await sleep(300);
    log((await js(win, `!document.querySelector('#settings').hidden`)) === true,
      'E268', 'ステージ内のポインタ移動では設定は閉じない');
    await js(win, `document.querySelector('#settingsBack').click(); true;`);
    // E269: サーバ側トークン未設定ではディスコグラフィにその旨が出る
    await setStub('/setdiscogs?mode=notoken');
    await js(win, fakeDirJS(ALBUM_A));
    await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
    await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p31 scan');
    await js(win, `document.querySelector('#tracklist > div').click(); true;`);
    await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p31 play');
    await js(win, `document.querySelector('#discographyPanelBtn').click(); true;`);
    log(await waitFor(win, `[...document.querySelectorAll('#pane-discography .SidePanel__note__text')].some(e => e.textContent.includes('サーバ側のトークン設定が必要ですが、まだ設定されていません'))`, 20000, 'notoken note'),
      'E269', 'サーバ側トークン未設定ではディスコグラフィにその旨が正直に表示される');
    // E270: トークン未設定でも Bandcamp 側の作品一覧は表示される
    log(await waitFor(win, `[...document.querySelectorAll('#pane-discography .DiscographyPanel__cell')].some(c => c.getAttribute('data-title') === 'BC Only Single')`, 10000, 'bc cells without discogs'),
      'E270', 'トークン未設定でも Bandcamp の作品一覧は表示される');
  } finally {
    await setStub('/setdiscogs?mode=ok');
  }
  win.close();
}

// ============ P32: 版フォルダ切替への追随（ブート照合・ブート経由更新・移行 SW） ============
// 実機不具合（2026-12-10）: ブートの CURRENT が v39→v40 と進んでも、
// トレイ常駐のページ（v38）が自フォルダしか見ず、更新ボタンを押しても
// 現フォルダを再読み込みするだけで新版へ移行できなかった。v42 の対策を
// 検証する: (1) ブート照合でフォルダ切替を検知する (2) 強制更新はブート
// 経由で現行版フォルダへ着地する (3) 旧コードのままのクライアントは
// 移行 SW（自フォルダ sw.js の差し替え）で現行版へ救済される。
async function phase32() {
  const bootPath = path.join(__dirname, '..', 'index.html');
  const bootOrig = fs.readFileSync(bootPath, 'utf8');
  const win = await newWin('p32a');
  try {
    // 再生を開始する（検知が「手が離せない」側＝バナー経路になる状態）
    await js(win, fakeDirJS(ALBUM_A));
    await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
    await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p32 scan');
    await js(win, `document.querySelector('#tracklist > div').click(); true;`);
    await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 10000, 'p32 play');
    // 「現行版が自フォルダと違うフォルダ（v42）になった」世界を作り、
    // フォーカスで再チェックをかける（起動時の照合は v62 同士で不発）
    fs.writeFileSync(bootPath, bootOrig.replace('CURRENT = "v62"', 'CURRENT = "v42"'));
    await js(win, `window.dispatchEvent(new Event('focus')); true;`);
    log(await waitFor(win, `!document.querySelector('#appUpdateDot').hidden`, 20000, 'p32 boot detect'),
      'E271', 'ブート照合で自フォルダと違う現行版が検知され、設定の目印が出る');
    log(await waitFor(win, `!document.querySelector('#updateBanner').hidden`, 10000, 'p32 banner'),
      'E272', '再生中のフォルダ切替検知では常駐バナーで知らせる（自動で読み直さない）');
    await realClick(win, '#updateBannerBtn');
    log(await waitFor(win, `location.pathname === '/' && window.__appReady === true`, 30000, 'p32 landed'),
      'E273', 'バナーの更新でルートページ（/）へ着地して起動する', await js(win, `location.pathname`));
  } finally {
    fs.writeFileSync(bootPath, bootOrig);
    win.close();
  }
  // (3) 旧コード（v42）のページ: 自フォルダの sw.js が移行 SW に差し替わると、
  // update() を拾った時点でブート経由で現行版（v62）へ遷移する
  const sw40Path = path.join(__dirname, '..', 'v42', 'sw.js');
  const sw40Orig = fs.readFileSync(sw40Path, 'utf8');
  const migSw = fs.readFileSync(path.join(__dirname, '..', 'tools', 'migration-sw-folder.js'), 'utf8');
  const win2 = await newWin('p32b', { url: BASE + 'v42/' });
  try {
    await waitFor(win2, `window.__appReady === true`, 30000, 'p32 old ready');
    fs.writeFileSync(sw40Path, migSw);
    await js(win2, `(async () => { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); return true; })()`);
    log(await waitFor(win2, `location.pathname === '/' && window.__appReady === true`, 30000, 'p32 migrated'),
      'E274', '旧版フォルダのページは移行 SW でルートページ（現行版 v62）へ救済される', await js(win2, `location.pathname`));
  } finally {
    fs.writeFileSync(sw40Path, sw40Orig);
    win2.close();
  }
}

// ============ P33: YouTube Music の URL 埋め込み（v42 マイルストーン1） ============
// 実 IFrame API の代わりに偽 YT.Player を注入し、(1) list つき曲 URL が
// cuePlaylist で読み込まれ、プレイリスト内の曲位置から再生されること、
// (2) アルバム URL（list のみ）が先頭から再生されることを検証する。
async function phase33() {
  const win = await newWin('p33');
  await js(win, `
    window.__ytCalls = [];
    window.YT = {
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      Player: class {
        constructor(id, opts) { this.__opts = opts; setTimeout(() => opts.events.onReady(), 0); }
        loadVideoById(id) { window.__ytCalls.push(['loadVideoById', id]); }
        cuePlaylist(o) { window.__ytCalls.push(['cuePlaylist', o.list]); setTimeout(() => this.__opts.events.onStateChange({ data: 5, target: this }), 0); }
        playVideoAt(i) { window.__ytCalls.push(['playVideoAt', i]); }
        playVideo() { window.__ytCalls.push(['playVideo']); }
        pauseVideo() {}
        stopVideo() {}
        getPlayerState() { return 2; }
        getPlaylist() { return ['aaaaaaaaaaa', 'dQw4w9WgXcQ', 'bbbbbbbbbbb']; }
        getVideoData() { return { video_id: 'dQw4w9WgXcQ', title: 'Fake Artist - Fake Song', author: 'Fake Artist' }; }
      }
    }; true;`);
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'ytmusic'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  await enter('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_testAlbum1');
  log(await waitFor(win, `!document.querySelector('#ytLayer').hidden`, 8000, 'p33 yt open'), 'E275', 'YouTube Music の曲 URL（list つき）で YouTube レイヤが開く');
  log(await waitFor(win, `window.__ytCalls.some(c => c[0] === 'cuePlaylist' && c[1] === 'OLAK5uy_testAlbum1')`, 8000, 'p33 cue'), 'E276', 'list は cuePlaylist でプレイリストとして読み込まれる');
  log(await waitFor(win, `window.__ytCalls.some(c => c[0] === 'playVideoAt' && c[1] === 1)`, 8000, 'p33 playAt'), 'E277', '曲位置を解決してプレイリストの2曲目から再生される');
  await js(win, `document.querySelector('#embedClose').click(); window.__ytCalls = []; true;`);
  await waitFor(win, `document.querySelector('#ytLayer').hidden`, 8000, 'p33 closed');
  await enter('https://music.youtube.com/playlist?list=OLAK5uy_testAlbum1');
  log(await waitFor(win, `window.__ytCalls.some(c => c[0] === 'cuePlaylist' && c[1] === 'OLAK5uy_testAlbum1')`, 8000, 'p33 cue2'), 'E278', 'アルバム URL（list のみ）も cuePlaylist で読み込まれる');
  log(await waitFor(win, `window.__ytCalls.some(c => c[0] === 'playVideoAt' && c[1] === 0)`, 8000, 'p33 playAt0'), 'E279', 'アルバム URL は先頭曲から再生される');
  win.close();
}

// ============ P34: YouTube キーワード検索（v42 マイルストーン2） ============
// リレースタブ（/relay/youtube.py）越しに、(1) キーワードで候補が出ること、
// (2) 候補クリックで埋め込み再生が始まり検索ペインが閉じること、
// (3) キー未設定（mode=nokey）では正直なトーストが出ることを検証する。
async function phase34() {
  const win = await newWin('p34');
  await js(win, `
    window.__ytCalls = [];
    window.YT = {
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      Player: class {
        constructor(id, opts) { this.__opts = opts; setTimeout(() => opts.events.onReady(), 0); }
        loadVideoById(id) { window.__ytCalls.push(['loadVideoById', id]); }
        cuePlaylist(o) { window.__ytCalls.push(['cuePlaylist', o.list]); }
        playVideoAt(i) { window.__ytCalls.push(['playVideoAt', i]); }
        playVideo() {}
        pauseVideo() {}
        stopVideo() {}
        getPlayerState() { return 2; }
        getVideoData() { return { video_id: 'dQw4w9WgXcQ', title: 'Fake Artist - Fake Song', author: 'Fake Artist' }; }
      }
    }; true;`);
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'ytmusic'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  await setStub('/setyoutube?mode=ok');
  await enter('Fake Artist');
  log(await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Fake Song'))`, 10000, 'p34 candidates'),
    'E280', 'キーワード検索で YouTube 候補が表示される（リレー経由）');
  log(await waitFor(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].some(r => r.textContent.includes('Second & Song'))`, 5000, 'p34 entity'),
    'E281', '候補タイトルは HTML エンティティがデコードされて表示される');
  await js(win, `[...document.querySelectorAll('#searchResults .Search__results__row')].find(r => r.textContent.includes('Fake Song')).click(); true;`);
  log(await waitFor(win, `window.__ytCalls.some(c => c[0] === 'loadVideoById' && c[1] === 'dQw4w9WgXcQ')`, 8000, 'p34 play'),
    'E282', '候補クリックで埋め込み再生が始まる');
  log(await waitFor(win, `document.querySelector('#searchPane').hidden`, 5000, 'p34 pane closed'),
    'E283', '候補クリックで検索ペインが閉じてメインに戻る');
  await setStub('/setyoutube?mode=nokey');
  await enter('Another Query');
  log(await waitFor(win, `(document.querySelector('#toast').textContent || '').includes('API キー')`, 10000, 'p34 nokey toast'),
    'E284', 'キー未設定では「サーバ側の API キー設定がまだ」と正直に表示される');
  await setStub('/setyoutube?mode=ok');
  win.close();
}

// ============ P35: YouTube 埋め込み中のパネル出し分け＋ステージ合成（v46 共通化） ============
// 実機バグ（2026-12-10）: YouTube は埋め込み共通レイヤの対象外だったため、
// (1) 開始時にパネルが閉じず、ホバー開閉も効いて、パネルボタンが動画の上に
// 重なって押せなかった。(2) 背面にジャケが全面（cover）で敷かれ、正方形
// ジャケが上下にはみ出して見えた。v46 で overlay.js の embedActive() と
// syncEmbedUi() を YouTube にも適用し、ステージ合成を二層構造（黒ベース＋
// iframe の箱、ジャケは contain）に統一したことを検証する。汎用埋め込みの
// 合格条件（P22）と同じく、状態遷移とヒットテストで判定する（実 IFrame
// API の代わりに偽 YT.Player を使う。P33 と同じ）。
async function phase35() {
  const win = await newWin('p35');
  await js(win, `
    window.__ytCalls = [];
    window.YT = {
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      Player: class {
        constructor(id, opts) { this.__opts = opts; setTimeout(() => opts.events.onReady(), 0); }
        loadVideoById(id) { window.__ytCalls.push(['loadVideoById', id]); }
        cuePlaylist(o) { window.__ytCalls.push(['cuePlaylist', o.list]); setTimeout(() => this.__opts.events.onStateChange({ data: 5, target: this }), 0); }
        playVideoAt(i) { window.__ytCalls.push(['playVideoAt', i]); }
        playVideo() { window.__ytCalls.push(['playVideo']); }
        pauseVideo() {}
        stopVideo() {}
        getPlayerState() { return 2; }
        getPlaylist() { return ['aaaaaaaaaaa', 'dQw4w9WgXcQ', 'bbbbbbbbbbb']; }
        getVideoData() { return { video_id: 'dQw4w9WgXcQ', title: 'Fake Artist - Fake Song', author: 'Fake Artist' }; }
      }
    }; true;`);
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p35 scan');
  const panelOpen = () => js(win, `document.querySelector('#panel').classList.contains('open')`);
  await js(win, `{ document.querySelector('#searchBtn').click();
    const s = document.querySelector('#searchSrc'); s.value = 'ytmusic'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_testAlbum1';
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  log(await waitFor(win, `!document.querySelector('#ytLayer').hidden`, 8000, 'p35 yt open'), 'E285', 'YouTube: 曲 URL で YouTube レイヤが開く');
  await sleep(500);
  log(!(await panelOpen()), 'E286', 'YouTube: 開始直後はパネルが開いていない（検索ペインごと閉じる）');
  let h = await hitTest(win, '#panelShowBtn');
  log((await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true && h.ok,
    'E287', 'YouTube: 下部中央のハンバーガーアイコンが出て遮蔽されていない', h);
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    document.querySelector('#stage').dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    document.querySelector('#hoverZone').dispatchEvent(new MouseEvent('mouseenter')); true;`);
  await sleep(300);
  log(!(await panelOpen()), 'E288', 'YouTube: ホバー（pointermove / hoverZone）ではパネルが開かない');
  await realClick(win, '#panelShowBtn');
  log(await panelOpen(), 'E289', 'YouTube: 「コントロールパネルを表示」の実クリックでパネルが開く');
  log((await js(win, `!document.querySelector('#panelCloseBtn').hidden && document.querySelector('#panelShowBtn').hidden`)) === true,
    'E290', 'YouTube: パネル表示中は下部中央が「コントロールパネルを閉じる」に切り替わる');
  h = await hitTest(win, '#buyPanelBtn');
  log(h.ok, 'E291', 'YouTube: パネル表示中は「購入リンク」ボタンが遮蔽されていない', h);
  await realClick(win, '#buyPanelBtn');
  log(await waitFor(win, `!document.querySelector('#pane-buy').hidden`, 8000, 'p35 buy pane'),
    'E292', 'YouTube: パネル表示中の実クリックで購入リンクペインが開く');
  await js(win, `document.querySelector('#pane-buy .SidePanel__back__button').click(); true;`);
  await sleep(300);
  await js(win, `document.querySelector('#panel').dispatchEvent(new MouseEvent('mouseleave'));
    document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  log(await panelOpen(), 'E293', 'YouTube: パネル表示中にマウスが離れてもパネルは閉じない');
  log((await js(win, `!document.querySelector('#panelHideBtn') && !document.querySelector('#panelCloseBtn').hidden`)) === true,
    'E294', 'YouTube: 閉じるアイコンは無く、閉じるアイコンが出ている');
  await realClick(win, '#panelCloseBtn');
  log(!(await panelOpen())
    && (await js(win, `!document.querySelector('#ytLayer').hidden`)) === true
    && (await js(win, `!document.querySelector('#panelShowBtn').hidden`)) === true,
    'E295', 'YouTube: 閉じるアイコンでパネルだけ閉じ、YouTube と表示アイコンが残る');
  await realClick(win, '#panelShowBtn');
  log(await panelOpen(), 'E296', 'YouTube: 再度「コントロールパネルを表示」の実クリックでパネルが開く');
  h = await hitTest(win, '#panelCloseBtn');
  log((await js(win, `!document.querySelector('#panelCloseBtn').hidden`)) === true && h.ok,
    'E297', 'YouTube: 「コントロールパネルを閉じる」ボタンが出て遮蔽されていない', h);
  await realClick(win, '#panelCloseBtn');
  log(!(await panelOpen()) && (await js(win, `!document.querySelector('#ytLayer').hidden`)) === true,
    'E298', 'YouTube: 「コントロールパネルを閉じる」の実クリックでパネルだけ閉じ、YouTube が残る');
  // ステージ合成（二層構造）: ジャケは cover（正方形切り取り）、ベースは黒、動画モードで背面に敷かない
  log((await js(win, `getComputedStyle(document.querySelector('#ytArt')).objectFit`)) === 'cover',
    'E299', 'YouTube: ジャケは正方形に cover 切り取りで表示');
  await sleep(1500); // ジャケ候補の取得が終わるまで待っても動画モードでは背面に出ないこと
  log((await js(win, `getComputedStyle(document.querySelector('#ytLayer')).backgroundColor`)) === 'rgb(0, 0, 0)'
    && (await js(win, `document.querySelector('#ytArt').style.display`)) === 'none',
    'E300', 'YouTube: ベースは黒で、動画モードでは背面にジャケを敷かない');
  await realClick(win, '#ytToggle');
  log((await js(win, `getComputedStyle(document.querySelector('#ytVideo')).visibility`)) === 'hidden',
    'E301', 'YouTube: 切替ボタンで動画が隠れてジャケ表示モードになる');
  // ジャケ表示中はローカル同様ホバー開閉（2026-12-13 お兄ちゃん指示）
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(await panelOpen(), 'E301b', 'YouTube ジャケ表示: マウスオーバーでコントロールパネルが開く');
  log((await js(win, `['#nowInfo','#prevBtn','#playBtn','#nextBtn','#seekRow','#albumBar'].every(s => getComputedStyle(document.querySelector(s)).display === 'none') && getComputedStyle(document.querySelector('#panelBtns')).display !== 'none'`)) === true,
    'E301c', 'YouTube ジャケ表示: ローカル用コントロールは消え、パネルボタン行は残る');
  h = await hitTest(win, '#ytToggle');
  log(h.ok, 'E301d', 'YouTube ジャケ表示: パネル表示中でも下部中央アイコン（動画表示）が遮蔽されていない', h);
  await js(win, `document.querySelector('#panel').dispatchEvent(new MouseEvent('mouseleave'));
    document.querySelector('#stage').dispatchEvent(new MouseEvent('mouseleave')); true;`);
  await sleep(300);
  log(!(await panelOpen()), 'E301e', 'YouTube ジャケ表示: マウスアウトでコントロールパネルが閉じる');
  await realClick(win, '#ytToggle');
  log((await js(win, `getComputedStyle(document.querySelector('#ytVideo')).visibility`)) === 'visible',
    'E302', 'YouTube: 切替ボタンで動画表示モードに戻る');
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#ytLayer').hidden`, 5000, 'p35 yt closed');
  log((await js(win, `document.querySelector('#panelShowBtn').hidden && !document.querySelector('#panelHideBtn') && document.querySelector('#panelCloseBtn').hidden`)) === true,
    'E303', 'YouTube を閉じると専用ボタンがすべて消える');
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  log(await panelOpen(), 'E304', 'YouTube を閉じた後はホバーでパネルが開く（ローカル仕様に戻る）');
  win.close();
}

// ============ P36: YouTube ジャケ取得の2段構え（v45） ============
// 2026-12-10 お兄ちゃん決定: 第1段は YouTube Music の公式ジャケ
// （リレー経由、曲・アーティストの厳密照合でカラオケ等を弾く）、取れ
// なければ第2段として動画自身のサムネイル（maxres → sd → hq）を正方形
// に切り取って出す。MusicBrainz / iTunes 探索はしない。i.ytimg.com は
// 実寸画像のスタブへリダイレクトし、読み込み結果の競合を避ける。
async function phase36() {
  const searched = [];
  const handler = (ses) => {
    ses.webRequest.onBeforeRequest(
      { urls: ['https://itunes.apple.com/*', 'https://musicbrainz.org/*', 'https://coverartarchive.org/*', 'https://i.ytimg.com/*'] },
      (details, cb) => {
        if (details.url.includes('i.ytimg.com')) { cb({ redirectURL: BASE + 'stub/ytimg' }); return; }
        searched.push(details.url);
        cb({});
      }
    );
  };
  const win = await newWin('p36', { redirects: handler });
  await js(win, `
    window.__vd = { video_id: 'dQw4w9WgXcQ', title: 'Test Artist - Beta Song', author: 'Test Artist - Topic' };
    window.YT = {
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      Player: class {
        constructor(id, opts) { this.__opts = opts; setTimeout(() => opts.events.onReady(), 0); }
        loadVideoById(id) { setTimeout(() => this.__opts.events.onStateChange({ data: 1, target: this }), 0); }
        cuePlaylist(o) {}
        playVideoAt(i) {}
        playVideo() {}
        pauseVideo() {}
        stopVideo() {}
        getPlayerState() { return 2; }
        getVideoData() { return window.__vd; }
      }
    }; true;`);
  const enter = async (text) => {
    await js(win, `{ document.querySelector('#searchBtn').click();
      const s = document.querySelector('#searchSrc'); s.value = 'ytmusic'; s.dispatchEvent(new Event('change', { bubbles: true }));
      const i = document.querySelector('#searchInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } true;`);
  };
  const artSrc = () => js(win, `document.querySelector('#ytArt').getAttribute('src')`);
  // 第1段: YTM の公式ジャケが採用される（カラオケ候補は照合で弾かれる）
  await setStub('/setytm?mode=ok');
  await enter('https://music.youtube.com/watch?v=dQw4w9WgXcQ');
  log(await waitFor(win, `!document.querySelector('#ytLayer').hidden`, 8000, 'p36 yt open'), 'E305', 'YouTube レイヤが開く（P36 前提）');
  log(await waitFor(win, `(document.querySelector('#ytArt').getAttribute('src') || '').includes('/ytmthumb=w1200-h1200')`, 10000, 'p36 ytm art'),
    'E306', '第1段: YouTube Music のジャケ（高解像度化済み）が採用される');
  log(await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Beta Song'`, 5000, 'p36 title'),
    'E307', '曲名表示はタイトルから推定したトラック名のまま');
  await sleep(1200);
  log(searched.length === 0, 'E308', 'iTunes / MusicBrainz / CoverArtArchive への探索リクエストが出ない', searched);
  // 第2段: YTM が使えない場合は動画サムネイルへフォールバック
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#ytLayer').hidden`, 8000, 'p36 closed');
  await setStub('/setytm?mode=unavailable');
  await js(win, `window.__vd = { video_id: 'eeeeeeeeeee', title: 'Test Artist - Beta Song', author: 'Test Artist - Topic' }; true;`);
  await enter('https://music.youtube.com/watch?v=eeeeeeeeeee');
  log(await waitFor(win, `(document.querySelector('#ytArt').getAttribute('src') || '') === 'https://i.ytimg.com/vi/eeeeeeeeeee/maxresdefault.jpg'`, 8000, 'p36 fallback maxres'),
    'E309', '第2段: YTM が使えなければ動画サムネイル（maxres）になる');
  await js(win, `document.querySelector('#ytArt').dispatchEvent(new Event('error')); true;`);
  log((await artSrc()) === 'https://i.ytimg.com/vi/eeeeeeeeeee/sddefault.jpg',
    'E310', 'サムネイル読み込みエラーで sddefault へ落ちる');
  await js(win, `document.querySelector('#ytArt').dispatchEvent(new Event('error')); true;`);
  log((await artSrc()) === 'https://i.ytimg.com/vi/eeeeeeeeeee/hqdefault.jpg',
    'E311', 'さらにエラーで hqdefault へ落ちる');
  // maxres のプレースホルダ（120x90）が返ったら次候補へ進む
  await js(win, `document.querySelector('#embedClose').click(); true;`);
  await waitFor(win, `document.querySelector('#ytLayer').hidden`, 8000, 'p36 closed2');
  await setStub('/setytm?mode=none');
  await js(win, `window.__vd = { video_id: 'fffffffffff', title: 'Test Artist - Beta Song', author: 'Test Artist - Topic' }; true;`);
  await enter('https://music.youtube.com/watch?v=fffffffffff');
  await waitFor(win, `(document.querySelector('#ytArt').getAttribute('src') || '').includes('maxresdefault')`, 8000, 'p36 thumb3');
  await js(win, `{ const img = document.querySelector('#ytArt');
    Object.defineProperty(img, 'naturalWidth', { value: 120, configurable: true });
    img.dispatchEvent(new Event('load'));
    const s = img.getAttribute('src');
    delete img.naturalWidth;
    s; }`);
  log((await artSrc()) === 'https://i.ytimg.com/vi/fffffffffff/sddefault.jpg',
    'E312', 'maxres のプレースホルダ（幅120）が返ったら sddefault へ進む');
  await setStub('/setytm?mode=none');
  win.close();
}

// ============ P37: コンピレーション（明示アルバム名タグで束ねる） ============
async function phase37() {
  const win = await newWin('p37');
  await js(win, fakeDirJS({ name: 'DirComp', files: [
    { src: '/files/c1.mp3', name: 'c1.mp3' }, { src: '/files/c2.mp3', name: 'c2.mp3' }, { src: '/files/c3.mp3', name: 'c3.mp3' },
  ] }));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  log(await waitFor(win, `document.querySelector('#libStatus').textContent.includes('3 曲')`, 30000, 'scan comp'),
    'E313', 'コンピ（アーティスト違い・同一アルバム名タグ）をスキャンできる', await txt(win, '#libStatus'));
  await js(win, `document.querySelector('#searchBtn').click(); true;`);
  await sleep(300);
  await js(win, `{ const s = document.querySelector('#searchSrc'); s.value = 'local'; s.dispatchEvent(new Event('change', { bubbles: true }));
    const i = document.querySelector('#searchInput'); i.value = 'comp song two'; i.dispatchEvent(new Event('input', { bubbles: true })); } true;`);
  await sleep(300);
  const btn = await js(win, `(() => { const b = document.querySelector('.Search__results__albumBtn'); return b ? b.textContent : null; })()`);
  log(btn === 'アルバム全3曲', 'E314', '検索ヒットに「アルバム全3曲」導線が出る（明示アルバム名タグで集計）', btn);
  await js(win, `document.querySelector('.Search__results__albumBtn').click(); true;`);
  await sleep(600);
  const rows = await js(win, `[...document.querySelectorAll('#tracklist > div')].map((r) => r.textContent)`);
  log(rows.length === 3 && rows[0].includes('Comp Song One') && rows[1].includes('Comp Song Two') && rows[2].includes('Comp Song Three'),
    'E315', '「アルバム全曲」でコンピの全曲が1アルバムとして表示される', rows);
  log((await txt(win, '#albumName')).includes('Various Artists') && (await txt(win, '#nowTitle')) === 'Comp Song Two',
    'E316', 'Various Artists 表示で、検索で当たった曲から再生が始まる', await txt(win, '#albumName'));
  win.close();
}


// ============ P38: i18n（5言語切替） ============
async function phase38() {
  const win = await newWin('p38');
  const setLocale = async (v) => {
    await js(win, `{ const s = document.querySelector('#localeSel'); s.value = '${v}'; s.dispatchEvent(new Event('change', { bubbles: true })); } true;`);
    await sleep(300);
  };
  log((await js(win, `document.querySelectorAll('#localeSel option').length`)) === 6,
    'E326', '設定に言語切替（Auto＋5言語）がある');
  await setLocale('es');
  log((await js(win, `document.documentElement.lang`)) === 'es'
    && (await txt(win, '#settings .Settings__head__label')).length > 0
    && (await js(win, `document.querySelector('#searchInput').placeholder`)).includes('Buscar'),
    'E327', 'Español に切り替えると html lang・検索プレースホルダが追随する',
    await js(win, `document.querySelector('#searchInput').placeholder`));
  log((await js(win, `localStorage.getItem('squareplayer.locale')`)) === 'es',
    'E328', '言語設定が保存される');
  await setLocale('ko');
  log((await js(win, `document.documentElement.lang`)) === 'ko'
    && (await js(win, `document.querySelector('#artistPanelBtn').title`)).includes('아티스트'),
    'E329', '한국어 に切り替えるとパネルボタンの title が追随する',
    await js(win, `document.querySelector('#artistPanelBtn').title`));
  await setLocale('zh-Hans');
  log((await js(win, `document.documentElement.lang`)) === 'zh-Hans'
    && (await js(win, `document.querySelector('#artistPanelBtn').title`)).includes('艺术家'),
    'E330', '简体中文 に切り替えるとパネルボタンの title が追随する',
    await js(win, `document.querySelector('#artistPanelBtn').title`));
  await setLocale('en');
  log((await js(win, `document.querySelector('#searchInput').placeholder`)).includes('Search')
    && (await js(win, `document.querySelector('#gearBtn').title`)) === 'Settings',
    'E331', 'English に切り替えるとプレースホルダと設定 title が追随する');
  await setLocale('ja');
  log((await js(win, `document.querySelector('#gearBtn').title`)) === '設定',
    'E332', '日本語に戻せる');
  win.close();
}



// ============ P39: シェルパネル（コメント／メディア／購入）の文脈と Back、デバッグコピー ============
// 機能棚卸し（2026-12-13）で薄かった箇所: P23 は埋め込み時のペイン開閉（押せること）を
// 見るが、ローカル再生中の「現在の曲」文脈が各シェルパネルへ渡ることと、Back で
// メインへ戻ることの断言が無かった。debugCopy は手動確認（M6）だけだったので、
// clipboard をスタブしてコピー内容とトーストを検証する。
async function phase39() {
  const win = await newWin('p39');
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p39 scan');
  await js(win, `document.querySelectorAll('#tracklist > div')[0].click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 8000, 'p39 play');
  await js(win, `document.querySelector('#stage').dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); true;`);
  await sleep(300);
  // コメントパネル: 現在の曲の文脈が渡り、Back でメインへ戻る
  await js(win, `document.querySelector('#commentsPanelBtn').click(); true;`);
  await sleep(300);
  log(await js(win, `!document.querySelector('#pane-comments').hidden
      && document.querySelector('#mainPane').hidden
      && document.querySelector('#pane-comments [data-now]').textContent.includes('Alpha Song')`),
    'E333', 'コメントパネルに現在の曲の文脈が表示され、メインが隠れる');
  await js(win, `document.querySelector('#pane-comments .SidePanel__back__button').click(); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#pane-comments').hidden
      && !document.querySelector('#mainPane').hidden`),
    'E334', 'コメントパネルの Back でメインへ戻る');
  // メディアパネル: 同上＋準備中ノート
  await js(win, `document.querySelector('#mediaPanelBtn').click(); true;`);
  await sleep(300);
  log(await js(win, `!document.querySelector('#pane-media').hidden
      && document.querySelector('#pane-media [data-now]').textContent.includes('Alpha Song')
      && document.querySelector('#pane-media').textContent.includes('準備中')`),
    'E335', 'メディアパネルに現在の曲の文脈と準備中ノートが表示される');
  await js(win, `document.querySelector('#pane-media .SidePanel__back__button').click(); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#pane-media').hidden
      && !document.querySelector('#mainPane').hidden`),
    'E336', 'メディアパネルの Back でメインへ戻る');
  // 購入パネル: 文脈表示。ブラウザ版（殻ブリッジ無し）では所有チェック欄は空のまま
  await js(win, `document.querySelector('#buyPanelBtn').click(); true;`);
  await sleep(300);
  log(await js(win, `!document.querySelector('#pane-buy').hidden
      && document.querySelector('#pane-buy [data-now]').textContent.includes('Alpha Song')
      && document.querySelector('#pane-buy [data-bc]').textContent === ''`),
    'E337', '購入パネルに現在の曲の文脈が表示され、ブリッジ無しでは所有チェック欄は空');
  await js(win, `document.querySelector('#pane-buy .SidePanel__back__button').click(); true;`);
  await sleep(300);
  log(await js(win, `document.querySelector('#pane-buy').hidden
      && !document.querySelector('#mainPane').hidden`),
    'E338', '購入パネルの Back でメインへ戻る');
  // デバッグコピー: clipboard をスタブして内容を捕捉する
  await js(win, keySeq(['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown']));
  await waitFor(win, `!document.querySelector('#debugPanel').hidden`, 5000, 'p39 debug open');
  await js(win, `window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async (t) => { window.__copied = t; } } }); true;`);
  await js(win, `document.querySelector('#debugCopy').click(); true;`);
  await sleep(500);
  const copied = await js(win, `window.__copied`);
  log(typeof copied === 'string' && copied.includes('v62') && copied.includes('session start'),
    'E339', 'デバッグコピーで版とセッションログを含むテキストがクリップボードへ渡る',
    typeof copied === 'string' ? copied.slice(0, 120) : copied);
  log(await js(win, `!document.querySelector('#toast').hidden
      && document.querySelector('#toast').textContent.length > 0`),
    'E340', 'デバッグコピー後にトーストで知らせる', await txt(win, '#toast'));
  win.close();
}


// ============ P40: ブラウザ版サイドパネル子ウィンドウ（v62） ============
// 殻ブリッジの無い環境でパネルボタンを押すと window.open の名前付き
// ウィンドウが開き、別パネルへの切替と曲変更への文脈追随が postMessage で
// 行われること、Back で閉じて開き直せることを実ウィンドウで検証する。
// ポップアップ拒否時のペインフォールバックは既存フェーズ（P18/P19/P22/
// P23/P35/P39）が担う（newWin の既定 deny）。
async function phase40() {
  const win = await newWin('p40', { allowWindowOpen: true });
  const children = [];
  win.webContents.on('did-create-window', (cw) => { children.push(cw); });
  const waitChild = async (n) => {
    for (let i = 0; i < 50 && children.length < n; i++) await sleep(200);
    return children[n - 1] || null;
  };
  await js(win, fakeDirJS(ALBUM_A));
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await waitFor(win, `document.querySelector('#albumName').textContent.includes('Test Album')`, 30000, 'p40 scan');
  await js(win, `document.querySelectorAll('#tracklist > div')[0].click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Alpha Song'`, 8000, 'p40 play');
  // 作者情報ボタン → 子ウィンドウが開き、現在の曲の文脈で表示される
  await js(win, `document.querySelector('#artistPanelBtn').click(); true;`);
  const child = await waitChild(1);
  log(!!child && await waitFor(child, `window.__appReady === true
      && document.querySelector('#pane-artist') && !document.querySelector('#pane-artist').hidden
      && document.querySelector('#pane-artist [data-now]').textContent.includes('Alpha Song')`,
    15000, 'p40 child artist'),
    'E341', 'ブラウザ版: パネルボタンで子ウィンドウが開き、現在の曲の文脈で作者情報が出る');
  log(await js(win, `document.querySelector('#pane-artist').hidden && !document.querySelector('#mainPane').hidden`),
    'E342', 'ブラウザ版: 子ウィンドウ表示中はメイン側にペインを出さない');
  // 別パネルボタン → 同じ子ウィンドウの中で切り替わる（新規ウィンドウは増えない）
  await js(win, `document.querySelector('#buyPanelBtn').click(); true;`);
  log(children.length === 1 && await waitFor(child, `document.querySelector('#pane-buy')
      && !document.querySelector('#pane-buy').hidden
      && document.querySelector('#pane-artist').hidden
      && document.querySelector('#pane-buy [data-now]').textContent.includes('Alpha Song')`,
    10000, 'p40 switch buy'),
    'E343', 'ブラウザ版: 別パネルボタンで同じ子ウィンドウの中身が切り替わる');
  // 曲を変える → 開いたまま文脈が追随する（メイン側ポーリング＋postMessage）
  await js(win, `document.querySelectorAll('#tracklist > div')[1].click(); true;`);
  await waitFor(win, `document.querySelector('#nowTitle').textContent === 'Beta Song'`, 8000, 'p40 next track');
  log(await waitFor(child, `document.querySelector('#pane-buy [data-now]').textContent.includes('Beta Song')`,
    10000, 'p40 ctx follow'),
    'E344', 'ブラウザ版: 子ウィンドウを開いたまま曲を変えると文脈が追随する');
  // 一度開いたパネルへ戻る（ペイン再訪でも描画先が生きていること）
  await js(win, `document.querySelector('#artistPanelBtn').click(); true;`);
  log(await waitFor(child, `!document.querySelector('#pane-artist').hidden
      && document.querySelector('#pane-buy').hidden
      && document.querySelector('#pane-artist [data-now]').textContent.includes('Beta Song')`,
    10000, 'p40 switch back'),
    'E345', 'ブラウザ版: 一度開いたパネルへ戻っても最新の文脈で描き直される');
  // Back で子ウィンドウが閉じる
  await js(child, `document.querySelector('#pane-artist .SidePanel__back__button').click(); true;`);
  let closed = false;
  for (let i = 0; i < 25 && !closed; i++) { closed = child.isDestroyed(); if (!closed) await sleep(200); }
  log(closed, 'E346', 'ブラウザ版: 子ウィンドウの Back で閉じる');
  // 閉じた後に開き直せる（参照が掃除されていること）
  await js(win, `document.querySelector('#mediaPanelBtn').click(); true;`);
  const child2 = await waitChild(2);
  log(!!child2 && await waitFor(child2, `window.__appReady === true
      && document.querySelector('#pane-media') && !document.querySelector('#pane-media').hidden
      && document.querySelector('#pane-media [data-now]').textContent.includes('Beta Song')`,
    15000, 'p40 reopen media'),
    'E347', 'ブラウザ版: 子ウィンドウを閉じた後に開き直せる');
  if (child2 && !child2.isDestroyed()) child2.close();
  win.close();
}


// ============ main ============
app.whenReady().then(async () => {
  const phases = [
    ['P1', phase1], ['P2+P3+P4', async () => { const w = await phase2(); await phase3(w); await phase4(w); }],
    ['P5', phase5], ['P6', phase6], ['P7', phase7], ['P8', phase8], ['P9', phase9],
    ['P10', phase10], ['P11', phase11], ['P12', phase12], ['P13', phase13],
    ['P14', phase14], ['P15', phase15], ['P16', phase16], ['P17', phase17], ['P18', phase18],
    ['P19', phase19], ['P20', phase20], ['P21', phase21], ['P22', phase22],
    ['P23', phase23], ['P24', phase24], ['P25', phase25], ['P26', phase26], ['P27', phase27], ['P28', phase28], ['P29', phase29], ['P30', phase30], ['P31', phase31], ['P32', phase32], ['P33', phase33], ['P34', phase34], ['P35', phase35], ['P36', phase36], ['P37', phase37], ['P38', phase38], ['P39', phase39], ['P40', phase40],
  ];
  // PHASES=P24,P25 のように絞って実行できる（切り分け用。通常は全フェーズ）
  const only = (process.env.PHASES || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const [name, fn] of phases) {
    if (only.length && !only.includes(name)) continue;
    try { await fn(); } catch (e) {
      fail++; failures.push(name + ' phase error');
      console.log(`FAIL | ${name} | フェーズ実行中に例外: ${e && e.stack || e}`);
      if (currentWin && currentWin.__logs) console.log('PAGE LOGS (tail): ' + currentWin.__logs.slice(-8).join(' || '));
    }
  }
  console.log(`E2E SUMMARY: pass=${pass} fail=${fail} knownFail=${knownFail}`);
  if (failures.length) console.log('FAILURES: ' + failures.join(' ; '));
  app.exit(fail ? 1 : 0);
});
