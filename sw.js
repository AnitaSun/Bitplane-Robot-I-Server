// /player/sw.js — ルート Service Worker（スコープ /player/）。
// tools/gen-root.js が v103/sw.js から生成する。手で編集しない。
// ルートページ（./ と ./panel.html）と版フォルダ資産（./v103/...）を
// まとめてプリキャッシュし、ハッシュ検証を通った版だけを有効化する。
const CACHE = "square-player-v103";
/* ASSET_MANIFEST:BEGIN （tools/gen-root.js が生成。手で編集しない） */
const ASSET_HASHES = {
  "./": "0ba1b29968e70c5a26f0a24fd53521223a431d42d1808518eea3ac6addea9d9d",
  "./index.html": "0ba1b29968e70c5a26f0a24fd53521223a431d42d1808518eea3ac6addea9d9d",
  "./panel.html": "c9ca4483e94c223871cc8010b95da7432b8ea8ee614d4b5b57605dde7a74c3a9",
  "./v103/manifest.webmanifest": "4a078ec1c6d18c7811d3e58baf9c40df5c0c0d3ecc06c3bb133eb528827118c1",
  "./v103/about.html": "dc1e5570e02547a14efa19979493f61d8499a19d9b14cb3082f72b966105a432",
  "./v103/common/common.css": "ec548b5ba4b9f961e87d0ebc2cd9a2f720e3c679c2f51488cf9d1ed2b26349fd",
  "./v103/pages/home/home.css": "340948e3b5eae04d7d06e3f8a7ccc2331d0d147d50ca8b281b7513ea33df0d8e",
  "./v103/pages/playback/local/local.css": "de1d5b88ce594876d2216e62c25e08d53d9a588715e325e9fcab66fc2c4cda3a",
  "./v103/pages/playback/youtube/youtube.css": "b0ca4aa6945f7efa61a6edcdb6fb393c44a58d33cbe05167f68727982ab6afdc",
  "./v103/pages/playback/bandcamp/bandcamp.css": "a651b1acc9cf746d3b5bcba6b39e37c7d494c0442fc1f222d00af5864b0a85c6",
  "./v103/pages/playback/apple/apple.css": "78d69053b1cd45d2be1a8f5bd863a4f1fcb0b3f5c161f85c52b8ae02b6d2a862",
  "./v103/pages/overlay/overlay.css": "80be8a9b3eb795dba8abce48b8afdb3200e12136bd8d57168f49e1d09b0380cc",
  "./v103/pages/control/control.css": "1efb39e80db25de05a51093bc84fd6fd892ced8a511862582e15bf16c669c12d",
  "./v103/pages/search/search.css": "f7e754788d882810ee541fb9d95a6366972488afff86a490dc4e80df23a87328",
  "./v103/pages/settings/settings.css": "f05dfd523f0417059908c5296ac63318562691628cd6885e72e3c9fd19f0dab1",
  "./v103/common/sidepanel.css": "f5cc866b23f03dc3ba1e3d1798952ae71a8ace00e89c5db85166aab60e16deaf",
  "./v103/pages/buy/buy.css": "ded8b07a797899fbcaeffde7658f5b728864025c06da1e31724bc78ac51c94bb",
  "./v103/pages/artist/artist.css": "46266650aeaa4f6222a8197c2f7c1936eec161b4e8c4439a8866a0c3f05092a5",
  "./v103/pages/comments/comments.css": "1b69cbf9b2a0584217dd662283908e2d596fb78bec6967a59b0d341b551a8139",
  "./v103/pages/media/media.css": "2f8c909bf84e316c40aa86eab65b5e50a908caf55a91d0a3218c86d412ff41c9",
  "./v103/pages/discography/discography.css": "af1058240f7d33e8f1973a44955525dda7a763c9feb58ea58967dbce82041621",
  "./v103/main.js": "aa28fac10761a4131d11c45a1258e43c6e80be77dfb9b30c7d0dbfbd98211ad5",
  "./v103/panel-main.js": "4f2ee89ed955999c8ebb40dfe525832e4f28723259e4132e66f667be55edbf46",
  "./v103/common/state.js": "34fdb5b49b77234c7010ccbb352054eb9c3608e36b2b3697ed065808263e92c3",
  "./v103/common/util.js": "cdd6e1f534bbe6ab0e9a83f3e56d7df66ddc6f2747645177184ef72643f65746",
  "./v103/common/debuglog.js": "67bab53ca230b7d6d34bb761bc5b52bf59ab6093c5379a789a0512ae8f14e13e",
  "./v103/common/db.js": "dc6dfd05858b85e2a04c136ff9ae70eee6bea6f785eca713e7b898b40f4c7585",
  "./v103/common/order.js": "9e6c1752cb79322a18f4ac9258cf5f72e1b2b1261b9b2ac97bf029336e3d5c34",
  "./v103/common/id3.js": "eecc4f1ec2e9bb3c58e311d79cbcfe1e2f6248833d9713d9f42d5ae1c85be10b",
  "./v103/common/sidepanel.js": "84c034c6eb9ec8979d1a48fba49f315b06d4ccbfb6ddc26f83695580b5e49e23",
  "./v103/common/resolver.js": "effbddbedfa7f51a98b108627df9dcdb099fadeac5849a7e0fcef3b53d1f584e",
  "./v103/common/link-icon.js": "8d8157e63a458ac189cad0fa0973f0d6a6cf636d6908299fc753fbc5b67064e6",
  "./v103/common/official-store.js": "231bcbc346199354d2c5cafc6385ae3490f3cb10249f8d6f6df04bf4318285ec",
  "./v103/common/bandcamp-parse.js": "6b98d0a93329dd668457433a42364f33c93f52229234a50af57d4f7fcf53d4c9",
  "./v103/common/appupdate.js": "6f379e1bda4aac6d9e63d241614d6b66ae1da0e7676a74f107f3a1902daccc55",
  "./v103/common/version.js": "6ff2f202ef3251c6d30351f96edb3a50195ad8edd3d7285b8699aeac58e94923",
  "./v103/common/i18n.js": "996c9b7ef32ea9332bc6e97d5d1dac6ee852f2e1e3cff8dd2eb0e48fd51a9bc8",
  "./v103/common/locales/ui.js": "eed9fac49da867fbc2ddd8e8d159e727c80a7cd59634e419a9ae5d3de1f4ce5d",
  "./v103/common/locales/models.js": "50f64554af88e583ef173dcd3499dc770839ab7d65d1d4f56d0c6b36ddfbec18",
  "./v103/common/locales/panels.js": "2652fb8043fa3e11ed34b94052700d555b56d3a2fe6a88b776db72389957d555",
  "./v103/pages/home/home.html": "f81e8569df6a62e9b6ed35ba5bfc4d89a9642e35813c323ae4edfcd9f5bc253f",
  "./v103/pages/home/home.js": "a1f4c39a844299743b56db1fdeb3b0eb67c0c93fe5912e3bf32b031fd8add864",
  "./v103/pages/playback/local/local.html": "d200074da6e4903db6e9852d7dedc2a52a9c17eacd1d502b6735193a1e601b0b",
  "./v103/pages/playback/local/local.js": "a7535d1cb68d12792fc1eb74825f3e70762e0520deff61202f903c1d97c13d6b",
  "./v103/pages/playback/youtube/youtube.html": "e70776d8cfa173960f8095ee49437553826bacea44df354709cde80de5ae9944",
  "./v103/pages/playback/youtube/youtube.js": "e2633ea4116e293abe78463bb1c92a49bc99efc879dc26821d2cf15ae559742b",
  "./v103/pages/playback/bandcamp/bandcamp.html": "49f16b33f5babe22c979f93f91a1bb239aa9f0d3fef272c0439b0eeed43fbc35",
  "./v103/pages/playback/bandcamp/bandcamp.js": "aedb22b1cd71de6f87a5d9d2a8b09183c8c6ae55f748ad01c5afa8cb7eb1ac11",
  "./v103/pages/playback/apple/apple.html": "40af63d1b67b7542e9581928fa36737c94abc193f459975c97f0b4439f0dd633",
  "./v103/pages/playback/apple/apple.js": "a842de9815bd63ddbf98e8e7b8585057cb149406dc7a875bef3acf028723267f",
  "./v103/pages/overlay/overlay.html": "19f26072edd696f8bc890edad7aff614688eab6e0423d0305d6b9fa44ee7b53b",
  "./v103/pages/overlay/overlay.js": "7b66f1ce3ddf41eae7744d3d0719255f80a887a516e63a3c78031f3a05cc62be",
  "./v103/pages/control/control.html": "4ef4429b199cd7354f6351d0383f19e5d959f838836095ec2b4040551a1836c5",
  "./v103/pages/control/control.js": "671103c740cd5feb854bea7a15befe4f60ae26da3dee9c169d9ef7b08cd5d6a9",
  "./v103/pages/search/search.html": "3d4c02db86109af9a93efd8244f2feeff42113f09924a25617bb4902ef31d1e1",
  "./v103/pages/search/search.js": "6050d70d2262fe6bfaafd24eaafa0eedc0b851e71183e80be30ae0a39a3ec065",
  "./v103/pages/settings/settings.html": "1d5205f006e4a33a3706fe1b2a602f87e4c268e495cbc7874493ccde76fc7c07",
  "./v103/pages/settings/settings.js": "7820f7597a9d94a97649b71e6000c0e140002ea88883f37497c0264fea118c11",
  "./v103/pages/buy/buy.html": "e03c4bef00f24079a27fcca7e1db365984b8273f7d1b4e3dd4f02702461b1f06",
  "./v103/pages/buy/buy.js": "f8ea21e25fe7106fc2cb5ad3439aa6b4a433431209a7ff5192aa27f53ec9f187",
  "./v103/pages/artist/artist.html": "5d430898567dc9c1cf99260a6a3dd57bd993766ac5ec4500695ee283cc1805f0",
  "./v103/pages/artist/artist.js": "f07ae0607ae2a6532abf97a3763fc633faf445cf0cc889ed8decd02f9906443e",
  "./v103/pages/comments/comments.html": "5e978b87d810d297fa18af4b2a1ce41ab4fed412b319f1b6d73d17ad9ac63485",
  "./v103/pages/comments/comments.js": "56008b7df9ee72f1803be12190cd700c4cedde65a95675c2065ff3749a130cf6",
  "./v103/pages/media/media.html": "0d9334b37399e8a1adfdec2b86141e1f4a511ef555b9c31012c82f4c639a56b5",
  "./v103/pages/media/media.js": "6c0682ee9f2d5ad2fbeea3e386bd542a841bdcad02cf0830834fcc398b02d229",
  "./v103/pages/discography/discography.html": "c49bf0214be4d86c4035fcbbd406a55b5683421cc6076caf78353a2e69f5632d",
  "./v103/pages/discography/discography.js": "f0c922d04e4d0b243d0e7a7b060d0653a54d954f55f5e456511691414a21262c",
};
/* ASSET_MANIFEST:END */
const SHELL = [
  "./",
  "./index.html",
  "./panel.html",
  "./v103/manifest.webmanifest",
  "./v103/about.html",
  "./v103/common/common.css",
  "./v103/pages/home/home.css",
  "./v103/pages/playback/local/local.css",
  "./v103/pages/playback/youtube/youtube.css",
  "./v103/pages/playback/bandcamp/bandcamp.css",
  "./v103/pages/playback/apple/apple.css",
  "./v103/pages/overlay/overlay.css",
  "./v103/pages/control/control.css",
  "./v103/pages/search/search.css",
  "./v103/pages/settings/settings.css",
  "./v103/common/sidepanel.css",
  "./v103/pages/buy/buy.css",
  "./v103/pages/artist/artist.css",
  "./v103/pages/comments/comments.css",
  "./v103/pages/media/media.css",
  "./v103/pages/discography/discography.css",
  "./v103/main.js",
  "./v103/panel-main.js",
  "./v103/common/state.js",
  "./v103/common/util.js",
  "./v103/common/debuglog.js",
  "./v103/common/db.js",
  "./v103/common/order.js",
  "./v103/common/id3.js",
  "./v103/common/sidepanel.js",
  "./v103/common/resolver.js",
  "./v103/common/link-icon.js",
  "./v103/common/official-store.js",
  "./v103/common/bandcamp-parse.js",
  "./v103/common/appupdate.js",
  "./v103/common/version.js",
  "./v103/common/i18n.js",
  "./v103/common/locales/ui.js",
  "./v103/common/locales/models.js",
  "./v103/common/locales/panels.js",
  "./v103/pages/home/home.html",
  "./v103/pages/home/home.js",
  "./v103/pages/playback/local/local.html",
  "./v103/pages/playback/local/local.js",
  "./v103/pages/playback/youtube/youtube.html",
  "./v103/pages/playback/youtube/youtube.js",
  "./v103/pages/playback/bandcamp/bandcamp.html",
  "./v103/pages/playback/bandcamp/bandcamp.js",
  "./v103/pages/playback/apple/apple.html",
  "./v103/pages/playback/apple/apple.js",
  "./v103/pages/overlay/overlay.html",
  "./v103/pages/overlay/overlay.js",
  "./v103/pages/control/control.html",
  "./v103/pages/control/control.js",
  "./v103/pages/search/search.html",
  "./v103/pages/search/search.js",
  "./v103/pages/settings/settings.html",
  "./v103/pages/settings/settings.js",
  "./v103/pages/buy/buy.html",
  "./v103/pages/buy/buy.js",
  "./v103/pages/artist/artist.html",
  "./v103/pages/artist/artist.js",
  "./v103/pages/comments/comments.html",
  "./v103/pages/comments/comments.js",
  "./v103/pages/media/media.html",
  "./v103/pages/media/media.js",
  "./v103/pages/discography/discography.html",
  "./v103/pages/discography/discography.js",
];
self.addEventListener("install", (e) => {
  // プリキャッシュは「検証してから、全部まとめて」入れる（原子的な版切替）。
  //
  // 事故の経緯（2026-12-05 実機）: 旧実装は通常の fetch で addAll していたため、
  // サーバが Cache-Control を送らない環境では Chromium のヒューリスティック・
  // キャッシュ（鮮度＝ファイル年齢の10%）が「まだ新鮮」と判定した古い応答を、
  // 新しい版の SW キャッシュにファイルごとにバラバラに焼き込んでしまった。
  // SW は v37 なのに settings.html は v33 以前、main.js は新版なのに
  // overlay.js は旧版（export 不一致で初期化ごと失敗）という混在が起き、
  // 再起動しても直らなかった。
  //
  // 対策は2段構え:
  //  1. 全資産を cache: "reload" で HTTP キャッシュを迂回して取り直す
  //  2. ASSET_HASHES（版マニフェスト）と SHA-256 を照合し、1つでもズレたら
  //     キャッシュを捨ててインストール自体を失敗させる。有効化されるのは
  //     「全資産が単一の版で揃った」場合だけになるため、混在した版が
  //     ユーザーの画面に届くことは構造的に無くなる（旧版が動き続ける）。
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      const items = await Promise.all(SHELL.map(async (u) => {
        const req = new Request(u, { cache: "reload" });
        const res = await fetch(req);
        if (!res.ok) throw new Error("precache fetch failed: " + u + " (HTTP " + res.status + ")");
        const buf = await res.arrayBuffer();
        const digest = await crypto.subtle.digest("SHA-256", buf);
        const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
        const expected = ASSET_HASHES[u];
        if (expected && hex !== expected) throw new Error("precache hash mismatch: " + u);
        return [req, new Response(buf, { status: res.status, headers: res.headers })];
      }));
      for (const [req, res] of items) await cache.put(req, res);
    } catch (err) {
      await caches.delete(CACHE);
      throw err;
    }
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});
