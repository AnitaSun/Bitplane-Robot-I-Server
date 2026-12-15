// Bitplane Robot I — 公式ストア探索（作者情報・購入パネル共用）
import { storeRelayEndpoint } from "./resolver.js";
import { kvGet, kvSet } from "./db.js";
import { KV_KEY_PREFIX } from "./state.js";

function normStoreArtistName(s) {
  return String(s || "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}
// 公式ストア積極探索: store リンクが無ければ relay/store.py に候補
// （store./shop. サブドメイン等）を実地検証させ、見つかれば返す。
// 結果は kv キャッシュ（当たれば30日、外れは7日）。
const STORE_HIT_CACHE_MS = 30 * 24 * 3600 * 1000;
const STORE_MISS_CACHE_MS = 24 * 3600 * 1000; // 外れは1日（桜子判定が夜に付くため、長く握らない）
export async function findOfficialStore(artist, web) {
  const cacheKey = KV_KEY_PREFIX.artistStore + normStoreArtistName(artist);
  try {
    const cached = await kvGet(cacheKey);
    if (cached && cached.at) {
      const ttl = cached.url ? STORE_HIT_CACHE_MS : STORE_MISS_CACHE_MS;
      if (Date.now() - cached.at < ttl) return cached.url || null;
    }
  } catch (e) { /* キャッシュが読めなくても探索は続ける */ }
  const endpoint = storeRelayEndpoint(location.href, artist, web);
  if (!endpoint) return null;
  const r = await fetch(endpoint);
  if (!r.ok) return null;
  const j = await r.json();
  const url = (j && j.status === "ok" && j.store && j.store.url) || null;
  try { await kvSet(cacheKey, { url, at: Date.now() }); } catch (e) { /* 保存失敗は不問 */ }
  return url;
}
