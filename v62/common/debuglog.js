// Bitplane Robot I — デバッグログ収集（隠しデバッグ画面用）
// console.* と window のエラーをインメモリのリングバッファに集める。
// 元のコンソール出力はそのまま維持する（ラップは記録だけを足す）ので、
// 既存の console 出力（再生中パス・埋め込みエラー・曲順まわり）が二重化・欠落することはない。
// 直近分は localStorage にも残し、再起動後も前回セッションのログが見られるようにする。
// このモジュールは他のどのモジュールよりも先に評価されなければならない
// （main.js が最初に import する）。state.js だけはキー定数のために先に
// 評価されるが、副作用を持たないので順序に影響しない。
import { STORAGE_KEYS } from "./state.js";

export const DEBUG_LOG_MAX = 300;
export const debugLog = []; // {ts, level, text}（古い順）
let debugOpen = false;
let debugPersistTimer = null;
let renderHook = null; // デバッグ画面の再描画（settings.js が登録する）

export function isDebugOpen() { return debugOpen;}
export function setDebugOpen(v) { debugOpen =!!v;}
export function setDebugRenderHook(fn) { renderHook = fn;}

function fmtLogArg(a) {
let s;
if (a instanceof Error) s = (a.name? a.name + ": ": "") + (a.message || String(a)) + (a.stack? "\n" + a.stack: "");
else if (typeof a === "string") s = a;
else if (a === null || a === undefined) s = String(a);
else {
try { s = JSON.stringify(a);} catch (e) { s = String(a);}
if (typeof s!== "string") s = String(a);
}
return s.length > 4000? s.slice(0, 4000) + "…": s;
}
export function fmtClock(ts) {
const d = new Date(ts);
return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
}
export function persistDebugLog() {
clearTimeout(debugPersistTimer);
debugPersistTimer = setTimeout(() => {
try { localStorage.setItem(STORAGE_KEYS.debugLog, JSON.stringify(debugLog));}
catch (e) {
// 容量超過時は直近100件だけでも残す
try { localStorage.setItem(STORAGE_KEYS.debugLog, JSON.stringify(debugLog.slice(-100)));} catch (e2) {}
}
}, 800);
}
function pushDebugLog(level, args) {
debugLog.push({ ts: Date.now(), level, text: args.map(fmtLogArg).join(" ")});
while (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
persistDebugLog();
if (debugOpen && renderHook) renderHook();
}
// 前回セッションのログを復元する（このセッションのエントリより前に並ぶ）
try {
const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.debugLog) || "[]");
if (Array.isArray(saved)) {
for (const e of saved) {
if (e && typeof e.text === "string") debugLog.push({ ts: e.ts || 0, level: e.level || "log", text: e.text});
}
while (debugLog.length > DEBUG_LOG_MAX) debugLog.shift();
}
} catch (e) {}
for (const lv of ["log", "info", "warn", "error"]) {
const orig = console[lv]? console[lv].bind(console): () => {};
console[lv] = (...args) => { try { pushDebugLog(lv, args);} catch (e) {} orig(...args);};
}
window.addEventListener("error", (e) => {
try { pushDebugLog("error", [`${e.message || "error"}${e.filename? ` (${e.filename}:${e.lineno || 0})`: ""}`]);} catch (err) {}
});
window.addEventListener("unhandledrejection", (e) => {
try { pushDebugLog("error", ["unhandledrejection: " + fmtLogArg(e.reason)]);} catch (err) {}
});
console.log("[Bitplane Robot I] session start: " + new Date().toString());
