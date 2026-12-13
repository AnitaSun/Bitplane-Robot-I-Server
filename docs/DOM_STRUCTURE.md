# Bitplane Robot I — DOM 構成（現行構造）

> 2026-12-13 リファクター2回目（v57）時点で現行構造に更新した。
> 旧構造（html/ css/ js/ panels/ 分散、v27〜v54）の経緯は UPDATES.md と
> REFACTOR.md に残す。本文書は現行の実態だけを示す。

## 1. ファイル構成（ページ単位）

各ページに `<name>.html` / `<name>.js` / `<name>.css` が必ずある。
共通は `common/` に分ける。起動はルートの `main.js` / `panel-main.js`。

```
vXX/                        版フォルダ（アプリ本体の完全なツリー）
├─ index.html               シェル（#stage / #toast / #updateBanner / #bootError の置き場＋CSSリンク列）
├─ panel.html               サイドパネル単独表示ページ（#panelRoot / #bootError）
├─ about.html               スマホ向け案内
├─ main.js                  起動: フラグメント配置 → 機能モジュール読み込み → 初期化
├─ panel-main.js            パネル単独表示の起動（殻／ブラウザ子ウィンドウ共用）
├─ sw.js                    CACHE = square-player-vXX、SHELL 全資産＋ASSET_HASHES 検証
├─ common/                  共通 js / css
│  ├─ common.css            :root 変数・土台・[hidden]・トースト・バナー・起動エラー
│  ├─ sidepanel.css         サイドパネルのホスト側クローム
│  ├─ state.js              共有状態 S と永続化キー（STORAGE_KEYS / KV_KEY_PREFIX）
│  ├─ util.js               $ / ログ / トースト / 書式 / アイコン / IME 判定 / escMbQuery
│  ├─ debuglog.js           デバッグログ収集（最初に評価される）
│  ├─ db.js                 IndexedDB（kv / タグキャッシュ）
│  ├─ order.js              曲順の決定・記憶・外部DB取得（再描画はフック経由）
│  ├─ resolver.js           リゾルバ層（MB / Discogs / Bandcamp / YouTube リレー）
│  ├─ bandcamp-parse.js     Bandcamp パーサ純粋関数（再生ページとリゾルバ共用）
│  ├─ id3.js                ID3v2 の読み書き
│  ├─ sidepanel.js          サイドパネル基盤（登録・文脈・子ウィンドウ・ペイン表示）
│  ├─ appupdate.js          SW 版解決・更新検知・版混在修復
│  ├─ i18n.js / locales/    言語解決・文言整形・5言語リソース（ui / models / panels）
│  └─ version.js            APP_VERSION（版スタンプの正）
├─ pages/
│  ├─ home/                 最初のページ（#jacket / 空状態）
│  ├─ playback/local/       再生: Your Computer（#tracklist）
│  ├─ playback/youtube/     再生: YouTube（#ytLayer）
│  ├─ playback/bandcamp/    再生: Bandcamp（#embed、マウント管理）
│  ├─ playback/apple/       再生: Apple Music（専用DOMなし。html/css は器）
│  ├─ overlay/              上からかぶさるUI（ドラッグ帯・下部アイコン列・候補ボタン）
│  ├─ control/              ハンバーガーで開くコントロール（#panel / #mainPane）
│  ├─ settings/             設定（#settings / #debugPanel）
│  ├─ search/               検索（#searchPane）
│  └─ buy/ artist/ comments/ media/ discography/   右パネル5件
└─ tests/                   版フォルダ内単体（apple-unit）
```

依存の向き: `pages → common` と `pages → pages`（実行時呼び出しのみ）。
`common → pages` の逆依存は作らない（曲順の再描画は control が登録する
フック、Bandcamp パーサは common に置くことで解消済み）。

## 2. DOM 構造（main.js 配置後）

index.html はシェルだけを持ち、main.js がフラグメントを配置する。
#stage 直下の並びは「home → control → bandcamp → overlay → youtube →
apple（空）→ settings」で、重なりは z-index で決まる。

```
body
└─ div（id なし）
   ├─ #stage (.Top__stage__frame) ← 正方形の寸法を持つ
   │  ├─ #jacket (.Top__jacket__box) [home] ジャケ表示領域
   │  │  ├─ #art (img) ジャケット画像
   │  │  ├─ #noart 空状態（#pickBtnEmpty / #reconnectBtn / #searchBtnEmpty / #libStatusEmpty）
   │  │  └─ #edgeProgress > #edgeFill 下端プログレス
   │  ├─ #panel (.Control__panel__box) [control]
   │  │  ├─ #mainPane
   │  │  │  ├─ .Control__controls__row（#gearBtn / #searchBtn / #nowInfo / #prevBtn / #playBtn / #nextBtn / #shuffleBtn / #loopBtn）
   │  │  │  ├─ #seekRow（#curTime / #seek / #durTime）
   │  │  │  ├─ #albumBar（#albumPrev / #albumName / #albumNext）
   │  │  │  ├─ #orderStatus (hidden) 曲順の出所表示
   │  │  │  ├─ #panelBtns パネルボタン行（購入/作者/コメント/メディア/ディスコグラフィ）
   │  │  │  └─ #tracklist [playback/local] 曲の行（JS 生成）
   │  │  ├─ #searchPane [search] (hidden)
   │  │  │  ├─ .Search__bar__row（#searchBack / #searchSrc / #searchInput）
   │  │  │  └─ #searchResults 結果の行（JS 生成）
   │  │  └─ #pane-buy / #pane-artist / #pane-comments / #pane-media /
   │  │     #pane-discography (hidden) 右パネル5件（ポップアップブロック時のペイン表示）
   │  ├─ #embed (iframe, hidden) [playback/bandcamp] Bandcamp 埋め込み
   │  ├─ #dragBand / #embedTools / #hoverZone / #artPrev / #artNext / #artSave [overlay]
   │  │     #embedTools 内: #panelShowBtn / #panelCloseBtn / #embedClose / #ytToggle（下部中央アイコン列）
   │  ├─ #ytLayer (hidden) [playback/youtube]（#ytArt / #ytVideo > #ytFrame）
   │  ├─ #settings (hidden) [settings]
   │  │     言語 / YouTubeジャケ開始 / Apple Music ログイン / Bandcamp ログイン /
   │  │     Discogs 説明 / Your Computer（#pickBtn / #folderName / #libStatus / #syncStatus）/
   │  │     アプリ更新（#appUpdateBtn / #appVersion）
   │  └─ #debugPanel (hidden) [settings]（#debugCopy / #debugClear / #debugClose / #debugSummary / #debugLog）
   ├─ #toast (hidden)
   ├─ #updateBanner (hidden) 新版検知の常駐バナー
   └─ #bootError (hidden) 起動失敗（版混在）表示。ウォッチドッグが表示・修復する
```

- `hidden` 属性の表示制御は common.css の `[hidden] { display: none !important; }`
  が全体で担う。個別の `[hidden]` 上書きは置かない。
- ジャケット面クリック（onSurfaceClick）は #jacket / #ytLayer / #hoverZone の
  3要素に同じハンドラを登録する（#ytLayer と #hoverZone が #jacket の外にあるため）。

## 3. サイドパネル

- ホスト基盤は `common/sidepanel.js`。各パネルは `registerSidePanel(id, { onShow, onHide })`
  で登録し、ホストが開閉・Back・現在曲の文脈（{ artist, album, title, track, hasTrack }）を担う。
- 表示経路は3つ:
  1. C# 殻: ブリッジ（window.panelWindow）経由の子ウィンドウ（panel.html）
  2. ブラウザ: window.open の名前付き子ウィンドウ（panel.html。postMessage で
     パネル切替・文脈追随。同一オリジン＋型＋既知パネルIDのみ受理）
  3. ポップアップブロック時: #panel 内のペイン表示（フォールバック）
- panel.html（panel-main.js）では、一度開いたペインを DOM に残して表示だけ
  切り替える（各パネル JS が import 時に掴んだペイン要素を再利用するため）。
  Back はウィンドウを閉じる。

## 4. 配信レイアウト（版フォルダ方式）

```
/player/            安定 URL。アプリ資産は置かない
├─ index.html       ブート（CURRENT の版フォルダへ誘導。noscript も同じ版を指す）
├─ panel.html       パネル単独表示への誘導シム（クエリ引き継ぎ）
├─ sw.js            移行用 SW（旧方式の SW を掃除してブートへ誘導）
├─ relay/           PWA 用リレー（全版で共有。relay_common.py を含む）
└─ vXX/             アプリ本体の完全なツリー（§1・§2 の実体）
```

版を上げるときは新フォルダを丸ごと置き、ブートとシムの CURRENT と
noscript リンクをセットで差し替える。旧フォルダは残置する。

内部識別子は互換のため不変（IndexedDB 名 "squareplayer"、localStorage の
"squareplayer." 接頭辞、SW キャッシュ接頭辞 "square-player-"、子ウィンドウ名
"squareplayer-panel"）。改名するなら移行コードとセットで。
