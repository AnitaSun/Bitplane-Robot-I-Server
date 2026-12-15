// /player/sw.js — ルート Service Worker（スコープ /player/）。
// tools/gen-root.js が v81/sw.js から生成する。手で編集しない。
// ルートページ（./ と ./panel.html）と版フォルダ資産（./v81/...）を
// まとめてプリキャッシュし、ハッシュ検証を通った版だけを有効化する。
const CACHE = "square-player-v81";
/* ASSET_MANIFEST:BEGIN （tools/gen-root.js が生成。手で編集しない） */
const ASSET_HASHES = {
  "./": "d65ec691a61c550015a7714c6236b98c7abdafba02efd50a3c0cb95a9ad30c3d",
  "./index.html": "d65ec691a61c550015a7714c6236b98c7abdafba02efd50a3c0cb95a9ad30c3d",
  "./panel.html": "72562cb061ebc5721bf46538ca9857d6eba43a4c9d91a6b511b2c004830d1d6e",
  "./v81/manifest.webmanifest": "4a078ec1c6d18c7811d3e58baf9c40df5c0c0d3ecc06c3bb133eb528827118c1",
  "./v81/icon-192.png": "d97dc4c4285e6aac95910399d429170aa2a3374e53793e467077e4edb6126c75",
  "./v81/icon-512.png": "3c3917fc7650227dc94750f7cfdb4d08dc81ee631c1d0bf37ad3058c1a13d0f7",
  "./v81/about.html": "dc1e5570e02547a14efa19979493f61d8499a19d9b14cb3082f72b966105a432",
  "./v81/screenshot.png": "4855ce2151a8e1421f9fb40663cff848746645cf86418fb283cf63fcd040ccdd",
  "./v81/common/common.css": "ec548b5ba4b9f961e87d0ebc2cd9a2f720e3c679c2f51488cf9d1ed2b26349fd",
  "./v81/pages/home/home.css": "340948e3b5eae04d7d06e3f8a7ccc2331d0d147d50ca8b281b7513ea33df0d8e",
  "./v81/pages/playback/local/local.css": "de1d5b88ce594876d2216e62c25e08d53d9a588715e325e9fcab66fc2c4cda3a",
  "./v81/pages/playback/youtube/youtube.css": "b0ca4aa6945f7efa61a6edcdb6fb393c44a58d33cbe05167f68727982ab6afdc",
  "./v81/pages/playback/bandcamp/bandcamp.css": "a651b1acc9cf746d3b5bcba6b39e37c7d494c0442fc1f222d00af5864b0a85c6",
  "./v81/pages/playback/apple/apple.css": "78d69053b1cd45d2be1a8f5bd863a4f1fcb0b3f5c161f85c52b8ae02b6d2a862",
  "./v81/pages/overlay/overlay.css": "bef842a43f61808ba055bc0cb016205c9fafe22b81672cc28bfb4b47daa5a325",
  "./v81/pages/control/control.css": "1efb39e80db25de05a51093bc84fd6fd892ced8a511862582e15bf16c669c12d",
  "./v81/pages/search/search.css": "f7e754788d882810ee541fb9d95a6366972488afff86a490dc4e80df23a87328",
  "./v81/pages/settings/settings.css": "f05dfd523f0417059908c5296ac63318562691628cd6885e72e3c9fd19f0dab1",
  "./v81/common/sidepanel.css": "f5cc866b23f03dc3ba1e3d1798952ae71a8ace00e89c5db85166aab60e16deaf",
  "./v81/pages/buy/buy.css": "e9ced8ad906e7713f9aa3fba4e7188b37f1d97b39a99a1d621aa34063ebd04a3",
  "./v81/pages/artist/artist.css": "15b0ea11db81fca4945210b817f7bff55707a36a13671833394f3b0d245d9495",
  "./v81/pages/comments/comments.css": "1b69cbf9b2a0584217dd662283908e2d596fb78bec6967a59b0d341b551a8139",
  "./v81/pages/media/media.css": "2f8c909bf84e316c40aa86eab65b5e50a908caf55a91d0a3218c86d412ff41c9",
  "./v81/pages/discography/discography.css": "af1058240f7d33e8f1973a44955525dda7a763c9feb58ea58967dbce82041621",
  "./v81/main.js": "42a6c3370f52b4a361234fc46598b1fc00cba0c76e3b270a254291a6fbc6b216",
  "./v81/panel-main.js": "75122a289988a5fd61cbd44f58d1145c4ed882ad18d24a9858e0679e08353597",
  "./v81/common/state.js": "f041122960da7198a28c4faf734b7a174997cff3004d72f327b4696d595b57b5",
  "./v81/common/util.js": "ea7221733c8109e731c2b21c43eb7e2bc71990fecdb1dbeac8e39fea5777eca9",
  "./v81/common/debuglog.js": "67bab53ca230b7d6d34bb761bc5b52bf59ab6093c5379a789a0512ae8f14e13e",
  "./v81/common/db.js": "dc6dfd05858b85e2a04c136ff9ae70eee6bea6f785eca713e7b898b40f4c7585",
  "./v81/common/order.js": "9e6c1752cb79322a18f4ac9258cf5f72e1b2b1261b9b2ac97bf029336e3d5c34",
  "./v81/common/id3.js": "eecc4f1ec2e9bb3c58e311d79cbcfe1e2f6248833d9713d9f42d5ae1c85be10b",
  "./v81/common/sidepanel.js": "6f9f849cc410450edbc4eaa696635af83edab2781a5eaac755a62c8d314e4578",
  "./v81/common/resolver.js": "7e6678c245b94c7aea89feef6fcbb6fe8ecf7a00f9a272eb508b8401395672e3",
  "./v81/common/bandcamp-parse.js": "6b98d0a93329dd668457433a42364f33c93f52229234a50af57d4f7fcf53d4c9",
  "./v81/common/appupdate.js": "6f379e1bda4aac6d9e63d241614d6b66ae1da0e7676a74f107f3a1902daccc55",
  "./v81/common/version.js": "087cf2492f04014775038da3db97a5dfeedb76318d3dec6418aa54ed3b82f54b",
  "./v81/common/i18n.js": "996c9b7ef32ea9332bc6e97d5d1dac6ee852f2e1e3cff8dd2eb0e48fd51a9bc8",
  "./v81/common/locales/ui.js": "61c7f9876809a1af22cfff9200e50f642a7f57fbd37fa78afe6801e26c21669b",
  "./v81/common/locales/models.js": "50f64554af88e583ef173dcd3499dc770839ab7d65d1d4f56d0c6b36ddfbec18",
  "./v81/common/locales/panels.js": "b5a0d070cdf782ac775e4cbe4c67369cebaacb7c0d5f2bb7b4e54762b76e74af",
  "./v81/pages/home/home.html": "0a9beecdf117ed3c2965b152ab73416bf8e164258b4ac337ed0bef4178ab60d2",
  "./v81/pages/home/home.js": "29249844c4bcd53faa91f8090216a2659c7d811c43e3f4e3db7e2d3be53776d7",
  "./v81/pages/playback/local/local.html": "10c82fcebbca3e15c680374945abe7c57d52ed3e5d313af8782f924c74a45a5f",
  "./v81/pages/playback/local/local.js": "05c158673be5639111e0705fdd458e2a3e3d6d4a3910e20bfde282e0c75fa287",
  "./v81/pages/playback/youtube/youtube.html": "e26f5d06c3bdf9499f8e0fd3f7faacff170bc117ae5332a2853ebe8d92c2e3a3",
  "./v81/pages/playback/youtube/youtube.js": "e2633ea4116e293abe78463bb1c92a49bc99efc879dc26821d2cf15ae559742b",
  "./v81/pages/playback/bandcamp/bandcamp.html": "76284ec8dc6487ee5a2a82cc78ff97e2e6a1b138397624a2ceb6648b2976d5da",
  "./v81/pages/playback/bandcamp/bandcamp.js": "aedb22b1cd71de6f87a5d9d2a8b09183c8c6ae55f748ad01c5afa8cb7eb1ac11",
  "./v81/pages/playback/apple/apple.html": "721d0efc885d4973e837d6b81f21ae3b91fed12ead5b8642f07b3cc3efff8df7",
  "./v81/pages/playback/apple/apple.js": "3d53c30ae9a38ebc026917568a3ade82fac6de3218e8857d4f153a2cdb16ae18",
  "./v81/pages/overlay/overlay.html": "c242fdb4b67ef439f25c87868bb3a8402a924a63c02423b32bbbd146d8238944",
  "./v81/pages/overlay/overlay.js": "d86897d8ddc5c0774503a667db2dfbdfba8ef5daf39e72125a67dfd4f4c6795a",
  "./v81/pages/control/control.html": "fc6a1aa52f88ca7c7205e43b0150eec050048c12e415cbf977fc8f8824def9af",
  "./v81/pages/control/control.js": "671103c740cd5feb854bea7a15befe4f60ae26da3dee9c169d9ef7b08cd5d6a9",
  "./v81/pages/search/search.html": "8c65eda94554720e837ffd182633717edc8f6a305db913d28e688753d9dda61d",
  "./v81/pages/search/search.js": "67be0cf64a3212bdeec0f459c9e7a43b16ad7010738345849eaca3570b942896",
  "./v81/pages/settings/settings.html": "5e97402666f9088fe5001d91f16d69b216399a2786c06059e257447e334dd57b",
  "./v81/pages/settings/settings.js": "1cdd80a1663f00c3127eeb9aa9f82f05f80fac7e6a956479d0a236d74ee9ec81",
  "./v81/pages/buy/buy.html": "7364a3a9bfdac187f2c5e3e005c0faed23f00ec3e533ab5124f527e9128e4830",
  "./v81/pages/buy/buy.js": "d2b99e96cd6555ada9313e70b8e161479b4713072128a0f1f350983195ed584f",
  "./v81/pages/artist/artist.html": "d258e7ffee612ba455b861bc17ab03641f67737268bf8e9d76a96b3411c0b671",
  "./v81/pages/artist/artist.js": "6ba83b4b4230086345878c7106d5fb8f4db9ff4b2ebca63fba3d3b0a461159f0",
  "./v81/pages/comments/comments.html": "5517fd7988036751ba9751bd81376eeb46e86cd293205aa10fbd10f4b78e3955",
  "./v81/pages/comments/comments.js": "56008b7df9ee72f1803be12190cd700c4cedde65a95675c2065ff3749a130cf6",
  "./v81/pages/media/media.html": "b9bf878f41db5b5ec6c1be9837f1b25f5624c8c70f96836d5b1f659f7cbfe5b6",
  "./v81/pages/media/media.js": "6c0682ee9f2d5ad2fbeea3e386bd542a841bdcad02cf0830834fcc398b02d229",
  "./v81/pages/discography/discography.html": "481575aa0ed3d009f94a52ed47aefb4daaeede7444b4087afe324d18caf4a31e",
  "./v81/pages/discography/discography.js": "b80ec869dab1c98f83e1eb1af1fe5fee2840210b0c152e253ebc7889d7a604bc",
};
/* ASSET_MANIFEST:END */
const SHELL = [
  "./",
  "./index.html",
  "./panel.html",
  "./v81/manifest.webmanifest",
  "./v81/icon-192.png",
  "./v81/icon-512.png",
  "./v81/about.html",
  "./v81/screenshot.png",
  "./v81/common/common.css",
  "./v81/pages/home/home.css",
  "./v81/pages/playback/local/local.css",
  "./v81/pages/playback/youtube/youtube.css",
  "./v81/pages/playback/bandcamp/bandcamp.css",
  "./v81/pages/playback/apple/apple.css",
  "./v81/pages/overlay/overlay.css",
  "./v81/pages/control/control.css",
  "./v81/pages/search/search.css",
  "./v81/pages/settings/settings.css",
  "./v81/common/sidepanel.css",
  "./v81/pages/buy/buy.css",
  "./v81/pages/artist/artist.css",
  "./v81/pages/comments/comments.css",
  "./v81/pages/media/media.css",
  "./v81/pages/discography/discography.css",
  "./v81/main.js",
  "./v81/panel-main.js",
  "./v81/common/state.js",
  "./v81/common/util.js",
  "./v81/common/debuglog.js",
  "./v81/common/db.js",
  "./v81/common/order.js",
  "./v81/common/id3.js",
  "./v81/common/sidepanel.js",
  "./v81/common/resolver.js",
  "./v81/common/bandcamp-parse.js",
  "./v81/common/appupdate.js",
  "./v81/common/version.js",
  "./v81/common/i18n.js",
  "./v81/common/locales/ui.js",
  "./v81/common/locales/models.js",
  "./v81/common/locales/panels.js",
  "./v81/pages/home/home.html",
  "./v81/pages/home/home.js",
  "./v81/pages/playback/local/local.html",
  "./v81/pages/playback/local/local.js",
  "./v81/pages/playback/youtube/youtube.html",
  "./v81/pages/playback/youtube/youtube.js",
  "./v81/pages/playback/bandcamp/bandcamp.html",
  "./v81/pages/playback/bandcamp/bandcamp.js",
  "./v81/pages/playback/apple/apple.html",
  "./v81/pages/playback/apple/apple.js",
  "./v81/pages/overlay/overlay.html",
  "./v81/pages/overlay/overlay.js",
  "./v81/pages/control/control.html",
  "./v81/pages/control/control.js",
  "./v81/pages/search/search.html",
  "./v81/pages/search/search.js",
  "./v81/pages/settings/settings.html",
  "./v81/pages/settings/settings.js",
  "./v81/pages/buy/buy.html",
  "./v81/pages/buy/buy.js",
  "./v81/pages/artist/artist.html",
  "./v81/pages/artist/artist.js",
  "./v81/pages/comments/comments.html",
  "./v81/pages/comments/comments.js",
  "./v81/pages/media/media.html",
  "./v81/pages/media/media.js",
  "./v81/pages/discography/discography.html",
  "./v81/pages/discography/discography.js",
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
