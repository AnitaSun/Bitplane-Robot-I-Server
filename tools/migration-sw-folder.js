// 移行用 Service Worker（版フォルダ → 次の版フォルダへの移行専用）。
//
// 背景: 〜v40 のアプリ内更新は「自フォルダの SW 更新検知」と「現フォルダ
// URL の再読み込み」しか持たず、ブートページの CURRENT 切替で公開された
// 新版フォルダへは構造的に移行できなかった（2026-12-10 実機報告: 更新
// ボタンを押しても v38 のまま）。修正は v41 の appupdate.js に入ったが、
// 旧コードのまま残っているクライアントは自力では v41 に到達できない。
// そこで、旧版フォルダの sw.js（旧 SW の更新チェック先）をこのファイルで
// 置き換えて救済する。旧アーキテクチャ移行時のルート /player/sw.js
// （移行用 SW）と同型のパターンだが、遷移方法が1点違う:
//   WindowClient.navigate() はスコープ外（親のブートページ）へ直接は
//   遷移できないため、activate では自 URL へ navigate して再読み込みを
//   起こし、その navigation を fetch ハンドラがブートページへの
//   リダイレクト応答で受ける（リダイレクト先はスコープ外でもよい）。
// 救済先フォルダが万一このフォルダ自身だった場合のループは、mig=1 を
// 付けた遷移を素通しすることで断ち切る（ブートは検索文字列を現行版
// フォルダへそのまま引き継ぐ）。
//
// 設置先（サーバ側のみ。ローカルの旧版フォルダは原本として保持する）:
//   /player/v38/sw.js, /player/v39/sw.js, /player/v40/sw.js（両 origin）
// 解除はブートページ側の掃除（CURRENT 外フォルダの登録解除）が行う。
// 移行が済んだクライアントには二度と関係しない。
self.addEventListener("install", (e) => {
  e.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    await self.clients.claim();
    const wins = await self.clients.matchAll({ type: "window" });
    // 自 URL への navigate で再読み込みを起こす（実際の遷移先は fetch
    // ハンドラのリダイレクトが決める）。ページ側の自動更新が割り込む
    // 前（900ms の遅延がある）に発行されるため、競合しない。
    // ⚠ navigate の完了を waitUntil 内で待ってはいけない: 遷移の確定が
    // SW の活性化完了に依存するため循環待ちになり、遷移が数秒〜数十秒
    // 固まる（実測で切り分け済み）。発行だけして活性化を終えること。
    for (const c of wins) c.navigate(c.url).catch(() => {});
  })());
});
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return; // 画面遷移以外は素通し
  const url = new URL(e.request.url);
  if (url.searchParams.has("mig")) return; // 救済済みの遷移は素通し（ループ防止）
  const scopePath = new URL(self.registration.scope).pathname;
  const rel = url.pathname.slice(scopePath.length); // ""（index）か "panel.html" 等
  const target = new URL(rel, new URL("../", self.registration.scope));
  target.search = url.search;
  target.searchParams.set("mig", "1");
  e.respondWith(Response.redirect(target.href, 302));
});
