// Bitplane Robot I テスト一括実行
//   node tests/run.js          … 単体（Node）＋ E2E（ヘッドレス Electron）を全部実行
//   node tests/run.js --unit   … 単体のみ
//   node tests/run.js --e2e    … E2E のみ
// E2E はローカルスタブサーバを自動で起動し、xvfb 上の Electron で実コードを検証する。
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const HERE = __dirname;
// 対象版フォルダ: ブート index.html の CURRENT から導出する（版繰り上げ時に
// テスト側の版リテラルを直さなくて済むように）。未デプロイ版の検証など、
// ブートと違う版を回したいときは PLAYER_VERSION=vXX で上書きする
const VERSION_DIR = process.env.PLAYER_VERSION || (() => {
  const boot = fs.readFileSync(path.join(HERE, '..', 'index.html'), 'utf8');
  const m = boot.match(/var CURRENT = "(v\d+)"/);
  if (!m) throw new Error('ブート index.html から CURRENT を読めません');
  return m[1];
})();
const PORT = process.env.TEST_PORT || '8932';
const ELECTRON = process.env.ELECTRON_BIN || path.join(HERE, '..', '..', 'player-electron', 'node_modules', '.bin', 'electron');

function run(cmd, args, env = {}, timeoutMs = 600000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: 'inherit' });
    const timer = setTimeout(() => { p.kill('SIGKILL'); resolve(124); }, timeoutMs);
    p.on('close', (code) => { clearTimeout(timer); resolve(code == null ? 1 : code); });
    p.on('error', () => { clearTimeout(timer); resolve(1); });
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitServer() {
  const http = require('http');
  for (let i = 0; i < 50; i++) {
    const ok = await new Promise((res) => {
      const rq = http.get(`http://127.0.0.1:${PORT}/${VERSION_DIR}/manifest.webmanifest`, (r) => { r.resume(); res(r.statusCode === 200); });
      rq.on('error', () => res(false));
    });
    if (ok) return true;
    await wait(300);
  }
  return false;
}

(async () => {
  const onlyUnit = process.argv.includes('--unit');
  const onlyE2e = process.argv.includes('--e2e');
  let unitCode = 0, e2eCode = 0;

  if (!onlyE2e) {
    console.log('===== UNIT (node) =====');
    unitCode = await run(process.execPath, [path.join(HERE, 'unit.js')], {}, 120000);
    if (unitCode === 0) {
      console.log('===== TAG (node / music-metadata) =====');
      unitCode = await run(process.execPath, [path.join(HERE, 'tag.test.js')], {}, 120000);
    }
    if (unitCode === 0) {
      console.log('===== WRITE (node / round-trip) =====');
      unitCode = await run(process.execPath, [path.join(HERE, 'write.test.js')], {}, 120000);
    }
    if (unitCode === 0) {
      console.log('===== APPLE UNIT (node) =====');
      unitCode = await run(process.execPath,
        [path.join(HERE, '..', VERSION_DIR, 'tests', 'apple-unit.js')], {}, 120000);
    }
    if (unitCode === 0) {
      console.log('===== RELAY (python3) =====');
      unitCode = await run('python3', [path.join(HERE, 'relay.test.py')], {}, 120000);
    }
  }
  if (!onlyUnit) {
    console.log('===== E2E (headless electron) =====');
    if (!fs.existsSync(ELECTRON)) {
      console.log('Electron バイナリが見つかりません: ' + ELECTRON + '（ELECTRON_BIN で指定可能）');
      process.exit(1);
    }
    const server = spawn(process.execPath, [path.join(HERE, 'server.js')], {
      env: { ...process.env, TEST_PORT: PORT }, stdio: 'inherit',
    });
    try {
      if (!(await waitServer())) { console.log('テストサーバが起動しませんでした'); process.exit(1); }
      e2eCode = await run('xvfb-run', ['-a', ELECTRON, '--no-sandbox', '--disable-gpu', path.join(HERE, 'e2e.js')],
        { TEST_PORT: PORT, ELECTRON_DISABLE_SANDBOX: '1' }, 900000);
    } finally {
      server.kill('SIGKILL');
    }
  }
  console.log(`TOTAL: unit=${unitCode === 0 ? 'PASS' : 'FAIL'} e2e=${onlyUnit ? '-' : (e2eCode === 0 ? 'PASS' : 'FAIL')}`);
  process.exit(unitCode || e2eCode ? 1 : 0);
})();
