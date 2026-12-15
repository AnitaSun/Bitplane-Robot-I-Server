// Bitplane Robot I — リンクアイコン（作者情報・購入パネル共用）
// リンクアイコン: 外部画像に依存しないインライン SVG（24x24、currentColor）。
// 各サービスの判別できるマーク／モノグラムを単色で描く。
export function linkIconSvg(kind) {
  const open = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">';
  switch (kind) {
    case "bandcamp": // 斜めの帯（Bandcamp の "b" の旗形）
      return open + '<path d="M3.6 17.6 9.9 6.4h10.5l-6.3 11.2z" fill="currentColor"/></svg>';
    case "apple": // 音符
      return open + '<path d="M9 18.5V6l10-2v11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="6.5" cy="18.5" r="2.8" fill="currentColor"/><circle cx="16.5" cy="15.5" r="2.8" fill="currentColor"/></svg>';
    case "wikipedia": // セリフ体の W
      return open + '<text x="12" y="17.5" text-anchor="middle" font-size="15" font-weight="700" fill="currentColor" font-family="Georgia, \'Times New Roman\', serif">W</text></svg>';
    case "youtube":
    case "ytmusic": // 丸角の枠＋再生三角
      return open + '<rect x="3" y="6" width="18" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10.4 9.7v4.6l4.2-2.3z" fill="currentColor"/></svg>';
    case "x": // ✕ の字形
      return open + '<path d="M4.5 4.5l15 15M19.5 4.5l-15 15" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
    case "instagram": // 丸角の正方形＋レンズ
      return open + '<rect x="4" y="4" width="16" height="16" rx="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3.6" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="16.9" cy="7.1" r="1.3" fill="currentColor"/></svg>';
    case "musicbrainz": // M の字形
      return open + '<text x="12" y="17.5" text-anchor="middle" font-size="14" font-weight="700" fill="currentColor">M</text></svg>';
    case "discogs": // レコード盤
      return open + '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/></svg>';
    case "spotify": // 弧3本
      return open + '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M7.5 10.2c3-0.9 6.2-0.7 9 0.7M8 13c2.5-0.7 5-0.5 7.3 0.6M8.6 15.6c2-0.5 3.9-0.4 5.7 0.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    case "facebook": // f の字形
      return open + '<text x="12" y="18.5" text-anchor="middle" font-size="17" font-weight="700" fill="currentColor">f</text></svg>';
    case "web": // 地球儀
      return open + '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.9 5.2 3.9 8.5s-1.3 6.1-3.9 8.5c-2.6-2.4-3.9-5.2-3.9-8.5s1.3-6.1 3.9-8.5z" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
    case "store": // 買い物袋
      return open + '<path d="M5.2 8h13.6l-1.1 11.2A1.8 1.8 0 0 1 15.9 21H8.1a1.8 1.8 0 0 1-1.8-1.8L5.2 8z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M9 10.5V6.8a3 3 0 0 1 6 0v3.7" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
    case "live": // チケット
      return open + '<path d="M4 9V7a1.5 1.5 0 0 1 1.5-1.5h13A1.5 1.5 0 0 1 20 7v2a2.5 2.5 0 0 0 0 5v2a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16v-2a2.5 2.5 0 0 0 0-5z" fill="none" stroke="currentColor" stroke-width="1.7"/><line x1="14" y1="7.5" x2="14" y2="16.5" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 2.2"/></svg>';
    case "soundcloud": // 雲
      return open + '<path d="M7.2 18.5a3.8 3.8 0 0 1-.5-7.55A5.6 5.6 0 0 1 17.6 9.6a4.4 4.4 0 0 1 1 8.65z" fill="currentColor" transform="translate(0.6 0.4)"/></svg>';
    default: // 汎用リンク
      return open + '<path d="M10.2 13.8a4 4 0 0 0 5.6 0l2.8-2.8a4 4 0 1 0-5.6-5.6l-1.4 1.4M13.8 10.2a4 4 0 0 0-5.6 0l-2.8 2.8a4 4 0 1 0 5.6 5.6l1.4-1.4" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
  }
}
