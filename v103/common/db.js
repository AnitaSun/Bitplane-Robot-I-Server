// Bitplane Robot I — IndexedDB（フォルダハンドル＋タグキャッシュ）
// DB 名・ストア名は state.js の STORAGE_KEYS に一元管理（値は互換のため固定）。
import { STORAGE_KEYS } from "./state.js";

function idbOpen() {
return new Promise((res, rej) => {
const r = indexedDB.open(STORAGE_KEYS.idbName, 2);
r.onupgradeneeded = () => {
const db = r.result;
if (!db.objectStoreNames.contains(STORAGE_KEYS.idbKvStore)) db.createObjectStore(STORAGE_KEYS.idbKvStore);
if (!db.objectStoreNames.contains(STORAGE_KEYS.idbTracksStore)) db.createObjectStore(STORAGE_KEYS.idbTracksStore);
};
r.onsuccess = () => res(r.result);
r.onerror = () => rej(r.error);
});
}
// 1件取得（無ければ undefined）
async function idbGetOne(store, key) {
const db = await idbOpen();
return new Promise((res, rej) => {
const rq = db.transaction(store).objectStore(store).get(key);
rq.onsuccess = () => res(rq.result);
rq.onerror = () => rej(rq.error);
});
}
// 書き込みトランザクション（fn にストアを渡し、完了で解決する）
async function idbWrite(store, fn) {
const db = await idbOpen();
return new Promise((res, rej) => {
const tx = db.transaction(store, "readwrite");
fn(tx.objectStore(store));
tx.oncomplete = res; tx.onerror = () => rej(tx.error);
});
}
export async function kvSet(k, v) {
return idbWrite(STORAGE_KEYS.idbKvStore, (st) => st.put(v, k));
}
export async function kvGet(k) {
return idbGetOne(STORAGE_KEYS.idbKvStore, k);
}
// タグキャッシュ: key = ルートからの相対パス, value = {size, mtime, title, artist, album, trackNo, discNo, duration, art:{data,format}|null}
// discNo は後から追加した項目。discNo === undefined の旧レコードは「ディスク番号が未取得」として
// scan 時に1回だけ再パースする（移行措置。書き戻されれば次回からは通常のキャッシュヒットになる）。
export async function cacheGetOne(key) {
return (await idbGetOne(STORAGE_KEYS.idbTracksStore, key)) || null;
}
export async function cacheGetAll() {
const db = await idbOpen();
return new Promise((res, rej) => {
const st = db.transaction(STORAGE_KEYS.idbTracksStore).objectStore(STORAGE_KEYS.idbTracksStore);
const krq = st.getAllKeys();
krq.onsuccess = () => {
const vrq = st.getAll();
vrq.onsuccess = () => {
const map = new Map();
krq.result.forEach((k, i) => map.set(k, vrq.result[i]));
res(map);
};
vrq.onerror = () => rej(vrq.error);
};
krq.onerror = () => rej(krq.error);
});
}
export async function cachePutMany(entries) {
if (!entries.length) return Promise.resolve();
return idbWrite(STORAGE_KEYS.idbTracksStore, (st) => {
for (const [k, v] of entries) st.put(v, k);
});
}
export async function cacheDeleteMany(keys) {
if (!keys.length) return Promise.resolve();
return idbWrite(STORAGE_KEYS.idbTracksStore, (st) => {
for (const k of keys) st.delete(k);
});
}
