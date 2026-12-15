// Bitplane Robot I — アプリの版（単一の正）
// この定数が「いま動いている JS の版」。HTML フラグメント側にも同じ版の
// スタンプ（<!-- app-version: vXX -->、index.html / panel.html は meta）を持たせ、
// main.js が両者を突き合わせて「SW キャッシュの中で版が混ざっていないか」を
// 起動時に検証する（2026-12-05 の混在事故対策。UPDATES.md の v38 の節を参照）。
// リリース時は sw.js の CACHE 名と全フラグメントのスタンプを同じ版へ揃える
// （揃っていることはテストの静的チェックが担保する）。
export const APP_VERSION = "v103";

// 正式リリース版表記（2026-12-15 1.0.0）。APP_VERSION（vNN）は更新検知・
// 版フォルダ運用のための内部版で、ユーザー向け表示はこちらを使う。
export const RELEASE_VERSION = "1.0.0";
