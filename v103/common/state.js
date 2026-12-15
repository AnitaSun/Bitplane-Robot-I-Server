// Bitplane Robot I — 共有状態
// ES モジュールの import バインディングはインポータ側から再代入できないため、
// 複数モジュールから読み書きされる共有状態はこの S オブジェクトに一元管理する。
// モジュール固有の状態（デッキ列、YouTube 状態など）は各モジュールが保持し、
// 必要なものだけ export する。
export const S = {
albums: [], // {key,title,artist,coverBlob,tracks:[...]}
currentAlbum: null,
qIndex: -1, // 再生中トラックのインデックス（未再生は -1）
source: "local", // 選択中のソース: local / apple / ytmusic / bandcamp
rootHandle: null, // ルートフォルダの FileSystemDirectoryHandle
scanDepth: 0, // スキャン実行中カウンタ
audio: null, // アクティブな再生デッキ（pages/playback/local が設定する）
seekScrubbing: false, // シークバーをポインタでドラッグ中か（pages/control が設定。フォーカス残留でつまみ更新が止まらないよう activeElement では判定しない）
bcNow: null, // Bandcamp の埋め込み／マウント表示中の文脈 {kind,id,artist,album,track,artworkUrl,pageUrl}（pages/playback/bandcamp が設定する）
ytNow: null, // YouTube 再生中の文脈 {artist,track,videoId}（pages/playback/youtube が設定し、終了時に消す）
amNow: null, // Apple Music 再生中の文脈 {kind,id,artist,album,track,artworkUrl,pageUrl}（pages/playback/apple が設定し、終了時に消す）
};

// スキャン実行中かどうか（openPanel の空状態ガードの例外判定と、空状態への進捗表示に使う）
export const isScanning = () => S.scanDepth > 0;

// ---------- 永続化キー（localStorage / sessionStorage / IndexedDB） ----------
// 保存先の名前はここに一元管理する。**値は絶対に変えないこと**: 旧称
// "squareplayer" プレフィックスも含め、既存ユーザーの保存データとの互換の
// ため意図的に残している（改名するなら移行コードとセットで）。
export const STORAGE_KEYS = {
// localStorage
debugLog: "squareplayer.debuglog", // デバッグログの直近分（debuglog.js）
ytStartMode: "squareplayer.ytStartMode", // YouTube 初期表示モード（pages/playback/youtube）
bcEmbed: "squareplayer.bcEmbed", // Bandcamp 埋め込み文脈（search / buy / discography）
locale: "squareplayer.locale", // UI 言語の手動選択（i18n.js）
// sessionStorage（アプリ更新まわり。appupdate.js）
appUpdateDismissedFor: "appupdate.dismissedFor",
appUpdateAutoReloadedFor: "appupdate.autoReloadedFor",
appUpdateHealedFor: "appupdate.healedFor",
// IndexedDB（DB 名とオブジェクトストア名。db.js）
idbName: "squareplayer",
idbKvStore: "kv",
idbTracksStore: "tracks",
// IndexedDB kv ストアの固定キー
rootHandle: "rootHandle", // ルートフォルダの FileSystemDirectoryHandle（pages/playback/local）
bcMounts: "bcMounts", // Bandcamp マウント一覧（pages/playback/bandcamp）
};
// IndexedDB kv ストアのキー接頭辞（後ろに対象の識別子が付く）
export const KV_KEY_PREFIX = {
order: "order:", // 曲順メモリ: order:<albumKey>（order.js）
cover: "cover:", // フォルダカバー画像: cover:<folderPath>/<fileName>（pages/playback/local）
resolver: "resolver-v2:", // v97 同名誤同定キャッシュ無効化
artistMb: "artist-mb-v3:", // 作者情報の MB 同定: artist-mb:<正規化名>（pages/artist） // 解決済みリンク: resolver:<正規化アーティスト名>（resolver.js）
discogsArt: "discogs-art:",
artistStore: "artist-store-v3:", // 公式ストア探索結果: artist-store:<正規化名>（pages/artist） // Discogs ジャケ: discogs-art:<type>:<id>（resolver.js）
};
