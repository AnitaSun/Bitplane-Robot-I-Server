// Bitplane Robot I — Bandcamp ソースモデル
// 埋め込み URL の生成、アルバムページ／検索結果のパース（純粋関数）、マウント
// （永続登録）の管理と、パネルへ渡す再生文脈（S.bcNow）の保持を担う。
// 埋め込みは Artwork-only（minimal=true）形式で生成する: size=large の minimal は
// 350×350 の正方形（アートワーク＋再生ボタンのみ）になり、アプリの正方形を崩さない
// （通常形式は 350×470 で下に情報帯が付く。2026-12-03 ユーザーが minimal を発見し確定）。
// 背景は transparent=true でアプリ側のダーク基調に馴染ませ、bgcol は透過が効かない
// 環境向けの保険としてダークグレー（333333）を指定する。minimal ではリンク表示が
// ほぼ無いため linkcol は指定しない。
// ページ解決・キーワード検索の実 fetch は CORS の関係でブラウザ PWA からは
// 直接行えない。Electron 殻ではブリッジ（window.bandcampSession.resolveUrl /
// .search）、PWA では同 origin リレー（relay/bc-music.py / bc-search.py、
// resolver.js の fetchBandcampMusic / searchBandcampRelay）経由で取得する。
// パース系は common/bandcamp-parse.js（純粋関数。リゾルバと共用のため共通に
// 置いた）。ここではマウント管理と再生文脈だけを持つ。
import { kvGet, kvSet } from "../../../common/db.js";
import { S, STORAGE_KEYS } from "../../../common/state.js";
import { logError } from "../../../common/util.js";
import { t } from "../../../common/i18n.js";
import { bandcampEmbedUrl, bandcampEmbedId, bcArtworkUrl, parseTralbumPage, parseBandcampSearchResults, classifyBandcampInput, isBandcampPageUrl } from "../../../common/bandcamp-parse.js";

/* ===== マウント（永続登録） =====
   解決できたアルバムを IndexedDB の kv ストアに "bcMounts" として配列で保存する
   （DB のスキーマ変更なし。レコードは { kind, albumId, title, artist,
   artworkUrl, pageUrl, mountedAt }、同 kind+albumId は1件に重複排除する）。 */
const BC_MOUNTS_MAX = 100;
let bcMountsCache = null;

function validMount(x) {
return !!x && typeof x === "object" && !!x.albumId && !!x.title;
}

export async function loadBcMounts() {
if (bcMountsCache) return bcMountsCache;
let list = [];
try {
const raw = await kvGet(STORAGE_KEYS.bcMounts);
if (Array.isArray(raw)) list = raw.filter(validMount);
} catch (e) { logError(t("bandcamp.mountLoadFailed"), e); }
bcMountsCache = list;
return list;
}

export function cachedBcMounts() {
return bcMountsCache || [];
}

export async function saveBcMount(rec) {
const list = await loadBcMounts();
const key = (x) => x.kind + "=" + x.albumId;
const next = [rec].concat(list.filter((x) => key(x) !== key(rec))).slice(0, BC_MOUNTS_MAX);
bcMountsCache = next;
try { await kvSet(STORAGE_KEYS.bcMounts, next); } catch (e) { logError(t("bandcamp.mountSaveFailed"), e); }
return next;
}

export async function removeBcMount(kind, albumId) {
const list = await loadBcMounts();
const next = list.filter((x) => !(x.kind === kind && String(x.albumId) === String(albumId)));
bcMountsCache = next;
try { await kvSet(STORAGE_KEYS.bcMounts, next); } catch (e) { logError(t("bandcamp.mountDeleteFailed"), e); }
return next;
}

function findBcMount(kind, id) {
return cachedBcMounts().find((x) => x.kind === kind && String(x.albumId) === String(id)) || null;
}

// マウントから組み立てる埋め込み用テキスト（bandcampEmbedUrl への入力）
export function bcMountEmbedText(rec) {
return "https://bandcamp.com/EmbeddedPlayer/" + rec.kind + "=" + rec.albumId + "/";
}

/* ===== 再生文脈（S.bcNow） =====
   Bandcamp の埋め込みが表示されている間、そのアーティスト／アルバムをアプリの
   文脈として保持し、サイドパネル（作者情報・購入リンク）へ渡す。マウント経由
   では必ずメタ情報付きで設定する。素の埋め込み貼付では、マウント済みならその
   メタ情報を補い、無ければ ID のみの文脈になる（パネル側はメタ情報がある
   場合にだけこの文脈を使うので、素の埋め込みで文脈が化けることはない）。 */
export function setBcNowFromMount(rec) {
S.bcNow = {
kind: rec.kind, id: String(rec.albumId),
artist: rec.artist || "", album: rec.title || "", track: "",
artworkUrl: rec.artworkUrl || "", pageUrl: rec.pageUrl || "",
};
return S.bcNow;
}

export function applyBcEmbedContext(kind, id) {
const m = findBcMount(kind, id);
if (m) return setBcNowFromMount(m);
S.bcNow = { kind, id: String(id), artist: "", album: "", track: "", artworkUrl: "", pageUrl: "" };
return S.bcNow;
}

// 起動直後からマウント一覧と文脈補完が効くよう、先読みしておく
loadBcMounts().catch(() => {});

export { bandcampEmbedUrl, bandcampEmbedId, bcArtworkUrl, parseTralbumPage, parseBandcampSearchResults, classifyBandcampInput, isBandcampPageUrl };
