// /player/sw.js — ルート Service Worker（スコープ /player/）。
// tools/gen-root.js が v62/sw.js から生成する。手で編集しない。
// ルートページ（./ と ./panel.html）と版フォルダ資産（./v62/...）を
// まとめてプリキャッシュし、ハッシュ検証を通った版だけを有効化する。
const CACHE = "square-player-v62";
/* ASSET_MANIFEST:BEGIN （tools/gen-root.js が生成。手で編集しない） */
const ASSET_HASHES = {
  "./": "aa14d0d7070605f4711b141c219e85a9aae6932509935b0e7585b5ded35ec711",
  "./index.html": "aa14d0d7070605f4711b141c219e85a9aae6932509935b0e7585b5ded35ec711",
  "./panel.html": "6c96f1d90c233efad976bdb3cca043f56dd10fcb590deda4c00f0548d47ae1ab",
  "./v62/manifest.webmanifest": "4a078ec1c6d18c7811d3e58baf9c40df5c0c0d3ecc06c3bb133eb528827118c1",
  "./v62/icon-192.png": "d97dc4c4285e6aac95910399d429170aa2a3374e53793e467077e4edb6126c75",
  "./v62/icon-512.png": "3c3917fc7650227dc94750f7cfdb4d08dc81ee631c1d0bf37ad3058c1a13d0f7",
  "./v62/about.html": "dc1e5570e02547a14efa19979493f61d8499a19d9b14cb3082f72b966105a432",
  "./v62/screenshot.png": "4855ce2151a8e1421f9fb40663cff848746645cf86418fb283cf63fcd040ccdd",
  "./v62/common/common.css": "ec548b5ba4b9f961e87d0ebc2cd9a2f720e3c679c2f51488cf9d1ed2b26349fd",
  "./v62/pages/home/home.css": "340948e3b5eae04d7d06e3f8a7ccc2331d0d147d50ca8b281b7513ea33df0d8e",
  "./v62/pages/playback/local/local.css": "de1d5b88ce594876d2216e62c25e08d53d9a588715e325e9fcab66fc2c4cda3a",
  "./v62/pages/playback/youtube/youtube.css": "b0ca4aa6945f7efa61a6edcdb6fb393c44a58d33cbe05167f68727982ab6afdc",
  "./v62/pages/playback/bandcamp/bandcamp.css": "a651b1acc9cf746d3b5bcba6b39e37c7d494c0442fc1f222d00af5864b0a85c6",
  "./v62/pages/playback/apple/apple.css": "78d69053b1cd45d2be1a8f5bd863a4f1fcb0b3f5c161f85c52b8ae02b6d2a862",
  "./v62/pages/overlay/overlay.css": "bef842a43f61808ba055bc0cb016205c9fafe22b81672cc28bfb4b47daa5a325",
  "./v62/pages/control/control.css": "c983d97f7bdac5d84a744e6505f2271112d5a39d74ca29827c0bbae93ba78e3e",
  "./v62/pages/search/search.css": "f7e754788d882810ee541fb9d95a6366972488afff86a490dc4e80df23a87328",
  "./v62/pages/settings/settings.css": "f05dfd523f0417059908c5296ac63318562691628cd6885e72e3c9fd19f0dab1",
  "./v62/common/sidepanel.css": "f5cc866b23f03dc3ba1e3d1798952ae71a8ace00e89c5db85166aab60e16deaf",
  "./v62/pages/buy/buy.css": "e9ced8ad906e7713f9aa3fba4e7188b37f1d97b39a99a1d621aa34063ebd04a3",
  "./v62/pages/artist/artist.css": "15b0ea11db81fca4945210b817f7bff55707a36a13671833394f3b0d245d9495",
  "./v62/pages/comments/comments.css": "1b69cbf9b2a0584217dd662283908e2d596fb78bec6967a59b0d341b551a8139",
  "./v62/pages/media/media.css": "2f8c909bf84e316c40aa86eab65b5e50a908caf55a91d0a3218c86d412ff41c9",
  "./v62/pages/discography/discography.css": "af1058240f7d33e8f1973a44955525dda7a763c9feb58ea58967dbce82041621",
  "./v62/main.js": "42a6c3370f52b4a361234fc46598b1fc00cba0c76e3b270a254291a6fbc6b216",
  "./v62/panel-main.js": "75122a289988a5fd61cbd44f58d1145c4ed882ad18d24a9858e0679e08353597",
  "./v62/common/state.js": "ccbe4e0c79e433284bb9123db146e058b6cc3b3c3bbcbff3a4374e794510cc01",
  "./v62/common/util.js": "ddb7905221690e2698727dae01900a75c88de32119b94e09cb85bfee3d0c7748",
  "./v62/common/debuglog.js": "67bab53ca230b7d6d34bb761bc5b52bf59ab6093c5379a789a0512ae8f14e13e",
  "./v62/common/db.js": "dc6dfd05858b85e2a04c136ff9ae70eee6bea6f785eca713e7b898b40f4c7585",
  "./v62/common/order.js": "9e6c1752cb79322a18f4ac9258cf5f72e1b2b1261b9b2ac97bf029336e3d5c34",
  "./v62/common/id3.js": "eecc4f1ec2e9bb3c58e311d79cbcfe1e2f6248833d9713d9f42d5ae1c85be10b",
  "./v62/common/sidepanel.js": "6f9f849cc410450edbc4eaa696635af83edab2781a5eaac755a62c8d314e4578",
  "./v62/common/resolver.js": "7e6678c245b94c7aea89feef6fcbb6fe8ecf7a00f9a272eb508b8401395672e3",
  "./v62/common/bandcamp-parse.js": "6b98d0a93329dd668457433a42364f33c93f52229234a50af57d4f7fcf53d4c9",
  "./v62/common/appupdate.js": "6f379e1bda4aac6d9e63d241614d6b66ae1da0e7676a74f107f3a1902daccc55",
  "./v62/common/version.js": "0ec6057b4bdab4d9a1397625d1342178a6cb06c33bcf75f0d9f6c443ba49cac5",
  "./v62/common/i18n.js": "996c9b7ef32ea9332bc6e97d5d1dac6ee852f2e1e3cff8dd2eb0e48fd51a9bc8",
  "./v62/common/locales/ui.js": "61c7f9876809a1af22cfff9200e50f642a7f57fbd37fa78afe6801e26c21669b",
  "./v62/common/locales/models.js": "50f64554af88e583ef173dcd3499dc770839ab7d65d1d4f56d0c6b36ddfbec18",
  "./v62/common/locales/panels.js": "b5a0d070cdf782ac775e4cbe4c67369cebaacb7c0d5f2bb7b4e54762b76e74af",
  "./v62/pages/home/home.html": "776dc4fc23d07c7bcf0399c94467e1bbb2df9a991f2c7173f392a47b4f3f161c",
  "./v62/pages/home/home.js": "29249844c4bcd53faa91f8090216a2659c7d811c43e3f4e3db7e2d3be53776d7",
  "./v62/pages/playback/local/local.html": "9fc992bf5f85bc1b4162b44f62de23bc10c4d958c79903dffaa0a7d80b44eb50",
  "./v62/pages/playback/local/local.js": "05c158673be5639111e0705fdd458e2a3e3d6d4a3910e20bfde282e0c75fa287",
  "./v62/pages/playback/youtube/youtube.html": "37fc4669a0aff68887bdbfb7a2ee66db58990c4286ca2ebc264c1c06785092c0",
  "./v62/pages/playback/youtube/youtube.js": "e2633ea4116e293abe78463bb1c92a49bc99efc879dc26821d2cf15ae559742b",
  "./v62/pages/playback/bandcamp/bandcamp.html": "f8eb8f401c0555e77cb9fb348857b076d55ecaa6034667e21c52649eda92cb1f",
  "./v62/pages/playback/bandcamp/bandcamp.js": "aedb22b1cd71de6f87a5d9d2a8b09183c8c6ae55f748ad01c5afa8cb7eb1ac11",
  "./v62/pages/playback/apple/apple.html": "638aa61dd5082836c19f6d8c5c03e065c5b2509ef8ee5f3ede93326dcf8e5a62",
  "./v62/pages/playback/apple/apple.js": "7da6fa11af613679a181ebffb39cdc3977a74209c35da2692a07b4b846119151",
  "./v62/pages/overlay/overlay.html": "489391292026a5cba09ef8dc4ce00a5475f0204ad297791e72f4a517531fc929",
  "./v62/pages/overlay/overlay.js": "8f9c75dd36b241528c5c98cae42f80b7163a8722c6aa3269606c622852df8211",
  "./v62/pages/control/control.html": "926db9e515f4e0bfdd94d30bf07579c2bf4a89f5f9dabb609a0e8cea6e89deb5",
  "./v62/pages/control/control.js": "671103c740cd5feb854bea7a15befe4f60ae26da3dee9c169d9ef7b08cd5d6a9",
  "./v62/pages/search/search.html": "df2b09b6fe9dc986a88145fb076cbd61773f0a0d78a517cc4524c062879daa94",
  "./v62/pages/search/search.js": "67be0cf64a3212bdeec0f459c9e7a43b16ad7010738345849eaca3570b942896",
  "./v62/pages/settings/settings.html": "fb5f7500cdfb9a8e51f3a50a747ba939884c109aaadc17d5d48851eeb56ac77c",
  "./v62/pages/settings/settings.js": "1cdd80a1663f00c3127eeb9aa9f82f05f80fac7e6a956479d0a236d74ee9ec81",
  "./v62/pages/buy/buy.html": "344af49aff8fcb26ed1ac5fe73a4fd52ffe5d2df1da343af6c7df49bdba03a0f",
  "./v62/pages/buy/buy.js": "d2b99e96cd6555ada9313e70b8e161479b4713072128a0f1f350983195ed584f",
  "./v62/pages/artist/artist.html": "253501500e315f7e763d3cb5848e88fb0636d69fe4fd0dd907cc4482440394b7",
  "./v62/pages/artist/artist.js": "6ba83b4b4230086345878c7106d5fb8f4db9ff4b2ebca63fba3d3b0a461159f0",
  "./v62/pages/comments/comments.html": "c923acc03c5924fa2dab7fc347a401d62f0478a0025da49e5858ce9b601883b3",
  "./v62/pages/comments/comments.js": "56008b7df9ee72f1803be12190cd700c4cedde65a95675c2065ff3749a130cf6",
  "./v62/pages/media/media.html": "dfe09cde8085a13a427ce83cd479e57eb5138f37b0042dd7b43b76e4c63ddf6b",
  "./v62/pages/media/media.js": "6c0682ee9f2d5ad2fbeea3e386bd542a841bdcad02cf0830834fcc398b02d229",
  "./v62/pages/discography/discography.html": "a76437b86d4c0da5b4669e854e88baa54a6b9f184169e1a5627173efb4ddcb3f",
  "./v62/pages/discography/discography.js": "b80ec869dab1c98f83e1eb1af1fe5fee2840210b0c152e253ebc7889d7a604bc",
};
/* ASSET_MANIFEST:END */
const SHELL = [
  "./",
  "./index.html",
  "./panel.html",
  "./v62/manifest.webmanifest",
  "./v62/icon-192.png",
  "./v62/icon-512.png",
  "./v62/about.html",
  "./v62/screenshot.png",
  "./v62/common/common.css",
  "./v62/pages/home/home.css",
  "./v62/pages/playback/local/local.css",
  "./v62/pages/playback/youtube/youtube.css",
  "./v62/pages/playback/bandcamp/bandcamp.css",
  "./v62/pages/playback/apple/apple.css",
  "./v62/pages/overlay/overlay.css",
  "./v62/pages/control/control.css",
  "./v62/pages/search/search.css",
  "./v62/pages/settings/settings.css",
  "./v62/common/sidepanel.css",
  "./v62/pages/buy/buy.css",
  "./v62/pages/artist/artist.css",
  "./v62/pages/comments/comments.css",
  "./v62/pages/media/media.css",
  "./v62/pages/discography/discography.css",
  "./v62/main.js",
  "./v62/panel-main.js",
  "./v62/common/state.js",
  "./v62/common/util.js",
  "./v62/common/debuglog.js",
  "./v62/common/db.js",
  "./v62/common/order.js",
  "./v62/common/id3.js",
  "./v62/common/sidepanel.js",
  "./v62/common/resolver.js",
  "./v62/common/bandcamp-parse.js",
  "./v62/common/appupdate.js",
  "./v62/common/version.js",
  "./v62/common/i18n.js",
  "./v62/common/locales/ui.js",
  "./v62/common/locales/models.js",
  "./v62/common/locales/panels.js",
  "./v62/pages/home/home.html",
  "./v62/pages/home/home.js",
  "./v62/pages/playback/local/local.html",
  "./v62/pages/playback/local/local.js",
  "./v62/pages/playback/youtube/youtube.html",
  "./v62/pages/playback/youtube/youtube.js",
  "./v62/pages/playback/bandcamp/bandcamp.html",
  "./v62/pages/playback/bandcamp/bandcamp.js",
  "./v62/pages/playback/apple/apple.html",
  "./v62/pages/playback/apple/apple.js",
  "./v62/pages/overlay/overlay.html",
  "./v62/pages/overlay/overlay.js",
  "./v62/pages/control/control.html",
  "./v62/pages/control/control.js",
  "./v62/pages/search/search.html",
  "./v62/pages/search/search.js",
  "./v62/pages/settings/settings.html",
  "./v62/pages/settings/settings.js",
  "./v62/pages/buy/buy.html",
  "./v62/pages/buy/buy.js",
  "./v62/pages/artist/artist.html",
  "./v62/pages/artist/artist.js",
  "./v62/pages/comments/comments.html",
  "./v62/pages/comments/comments.js",
  "./v62/pages/media/media.html",
  "./v62/pages/media/media.js",
  "./v62/pages/discography/discography.html",
  "./v62/pages/discography/discography.js",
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
