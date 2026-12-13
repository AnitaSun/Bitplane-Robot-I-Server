// スモーク: ヘッドレス Electron で実再生が進むか
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'robot-smoke-')));
app.commandLine.appendSwitch('ignore-certificate-errors');
const BASE = 'http://127.0.0.1:8932/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (win, code) => win.webContents.executeJavaScript(code);

function fakeDirJS() {
  return `(async () => {
    const files = [['/files/a1.mp3', 'a1.mp3'], ['/files/a2.mp3', 'a2.mp3']];
    const entries = [];
    for (const [src, name] of files) {
      const buf = await (await fetch(src)).arrayBuffer();
      const e = { kind: 'file', name };
      Object.defineProperties(e, {
        getFile: { value: async () => new File([buf], name, { type: 'audio/mpeg', lastModified: 1700000000000 }) },
        requestPermission: { value: async () => 'granted' },
        queryPermission: { value: async () => 'granted' },
      });
      entries.push(e);
    }
    const dir = { kind: 'directory', name: 'SmokeDir' };
    Object.defineProperties(dir, {
      values: { value: async function* () { for (const e of entries) yield e; } },
      getFileHandle: { value: async (n) => { throw new DOMException('nf', 'NotFoundError'); } },
      requestPermission: { value: async () => 'granted' },
      queryPermission: { value: async () => 'granted' },
    });
    window.showDirectoryPicker = async () => dir;
    return true;
  })()`;
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('smoke');
  const win = new BrowserWindow({ width: 800, height: 700, show: true, webPreferences: { session: ses, autoplayPolicy: 'no-user-gesture-required' } });
  win.webContents.on('console-message', (e, level, msg) => console.log('PAGE:', msg));
  await win.loadURL(BASE);
  await sleep(1500);
  await js(win, fakeDirJS());
  await js(win, `document.querySelector('#pickBtnEmpty').click(); true;`);
  await sleep(4000);
  console.log('albumName:', await js(win, `document.querySelector('#albumName').textContent`));
  console.log('libStatus:', await js(win, `document.querySelector('#libStatus').textContent`));
  await js(win, `document.querySelectorAll('.MainPanel__tracklist__row')[0].click(); true;`);
  await sleep(1500);
  console.log('nowTitle:', await js(win, `document.querySelector('#nowTitle').textContent`));
  console.log('curTime@1.5s:', await js(win, `document.querySelector('#curTime').textContent`));
  console.log('playBtn is pause icon:', await js(win, `document.querySelector('#playBtn').innerHTML.includes('0 0 320 512')`));
  await sleep(2000);
  console.log('curTime@3.5s:', await js(win, `document.querySelector('#curTime').textContent`));
  console.log('durTime:', await js(win, `document.querySelector('#durTime').textContent`));
  console.log('edgeFill:', await js(win, `document.querySelector('#edgeFill').style.width`));
  app.exit(0);
});
