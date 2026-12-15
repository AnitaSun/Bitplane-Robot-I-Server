// Bitplane Robot I — 【共通】ID3v2 の読み書き（モジュール）
// ---------- 【共通】ID3v2 の読み書き（APIC 差し替え／タグ無しは v2.3 を新規作成／v2.2 以前は書き込み時に v2.3 へアップグレード） ----------
function readU32(u8, o) { return ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0; }
function readSyncsafe(u8, o) { return ((u8[o] & 0x7f) << 21) | ((u8[o + 1] & 0x7f) << 14) | ((u8[o + 2] & 0x7f) << 7) | (u8[o + 3] & 0x7f); }
function writeU32(u8, o, v) { u8[o] = (v >>> 24) & 0xff; u8[o + 1] = (v >>> 16) & 0xff; u8[o + 2] = (v >>> 8) & 0xff; u8[o + 3] = v & 0xff; }
function writeSyncsafe(u8, o, v) { u8[o] = (v >>> 21) & 0x7f; u8[o + 1] = (v >>> 14) & 0x7f; u8[o + 2] = (v >>> 7) & 0x7f; u8[o + 3] = v & 0x7f; }
function asciiBytes(s) { const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0x7f; return a; }
function utf16leBomBytes(s) {
  const a = new Uint8Array(2 + s.length * 2);
  a[0] = 0xff; a[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a[2 + i * 2] = c & 0xff; a[3 + i * 2] = (c >> 8) & 0xff; }
  return a;
}
function wrapFrame(id, body, version) {
  const out = new Uint8Array(10 + body.length);
  out.set(asciiBytes(id), 0);
  if (version === 3) writeU32(out, 4, body.length); else writeSyncsafe(out, 4, body.length);
  out.set(body, 10);
  return out;
}
function buildTextFrame(id, text) {
  const str = utf16leBomBytes(text);
  const body = new Uint8Array(1 + str.length);
  body[0] = 1; // UTF-16 with BOM
  body.set(str, 1);
  return wrapFrame(id, body, 3);
}
function buildApicFrame(imgBytes, mime, version) {
  const mimeB = asciiBytes(mime);
  const body = new Uint8Array(1 + mimeB.length + 1 + 1 + 1 + imgBytes.length);
  let o = 0;
  body[o++] = 0; // 説明文の文字コード（ISO-8859-1、説明は空）
  body.set(mimeB, o); o += mimeB.length;
  body[o++] = 0; // MIME 終端
  body[o++] = 3; // picture type: front cover
  body[o++] = 0; // 説明文の終端
  body.set(imgBytes, o);
  return wrapFrame("APIC", body, version);
}
// ID3v2.2（および同一形式の v2.0 / v2.1）→ v2.3 のフレームID対応表。
// 本文の形式が v2.3 と互換なものだけを載せる。PIC は新しい APIC に置き換えるため変換しない。
// RVA は v2.3 の RVAD とフィールド順が異なるため、CRM は v2.3 に対応フレームが無いため、いずれも変換せず破棄する（parseId3v22 内で warn を出す）。
const ID3V22_TO_V23 = {
  BUF: "RBUF", CNT: "PCNT", COM: "COMM", CRA: "AENC", EQU: "EQUA", ETC: "ETCO",
  GEO: "GEOB", IPL: "IPLS", MCI: "MCDI", MLL: "MLLT", POP: "POPM", REV: "RVRB",
  SLT: "SYLT", STC: "SYTC",
  TAL: "TALB", TBP: "TBPM", TCM: "TCOM", TCO: "TCON", TCR: "TCOP", TDA: "TDAT",
  TDY: "TDLY", TEN: "TENC", TFT: "TFLT", TIM: "TIME", TKE: "TKEY", TLA: "TLAN",
  TLE: "TLEN", TMT: "TMED", TOA: "TOPE", TOF: "TOFN", TOL: "TOLY", TOR: "TORY",
  TOT: "TOAL", TP1: "TPE1", TP2: "TPE2", TP3: "TPE3", TP4: "TPE4", TPA: "TPOS",
  TPB: "TPUB", TRC: "TSRC", TRD: "TRDA", TRK: "TRCK", TSI: "TSIZ", TSS: "TSSE",
  TT1: "TIT1", TT2: "TIT2", TT3: "TIT3", TXT: "TEXT", TXX: "TXXX", TYE: "TYER",
  UFI: "UFID", ULT: "USLT",
  WAF: "WOAF", WAR: "WOAR", WAS: "WOAS", WCM: "WCOM", WCP: "WCOP", WPB: "WPUB", WXX: "WXXX",
};
// v2.2 の非同期化（unsynchronisation）を解除する: 0xFF の直後（次のバイトの最上位ビットが立つ場合等）に挿入された 0x00 を取り除く
function removeId3Unsync(u8) {
  const out = [];
  for (let i = 0; i < u8.length; i++) {
    out.push(u8[i]);
    if (u8[i] === 0xff && i + 2 < u8.length && u8[i + 1] === 0x00 && (u8[i + 2] & 0x80 || u8[i + 2] === 0x00)) i++; // 挿入された 0x00 を読み飛ばす
  }
  return new Uint8Array(out);
}
// v2.2 の LNK 本文は参照先フレームIDが3文字なので、4文字に変換した本文を返す（変換できなければ null）
function convertLnkBody(body) {
  if (body.length < 3) return null;
  const ref4 = ID3V22_TO_V23[String.fromCharCode(body[0], body[1], body[2])];
  if (!ref4) return null;
  const out = new Uint8Array(body.length + 1);
  out.set(asciiBytes(ref4), 0);
  out.set(body.subarray(3), 4);
  return out;
}
// ID3v2.2 以前（フレームヘッダは3文字ID＋3バイトサイズ）を解析し、v2.3 フレーム列に正規化して返す。
// 書き込み時はこの正規化結果から v2.3 タグを新規に書き出す（＝書き込み時に v2.3 へアップグレードされる）。
function parseId3v22(u8, ver, flags, end) {
  if (flags & 0x40) throw new Error("unsupported ID3v2.2 compression"); // 圧縮タグは安全のため触らない
  let body = u8.subarray(10, end);
  if (flags & 0x80) body = removeId3Unsync(body); // 非同期化が掛かっている場合は解除してから読む
  const frames = [];
  let pos = 0;
  while (pos + 6 <= body.length) {
    const id3 = String.fromCharCode(body[pos], body[pos + 1], body[pos + 2]);
    if (!/^[A-Z0-9]{3}$/.test(id3)) break; // ここから先はパディング
    const fsize = (body[pos + 3] << 16) | (body[pos + 4] << 8) | body[pos + 5];
    if (pos + 6 + fsize > body.length) throw new Error("bad frame size");
    const fbody = body.slice(pos + 6, pos + 6 + fsize);
    pos += 6 + fsize;
    if (id3 === "PIC") continue; // 旧画像フレームは新しい APIC に置き換えるので変換しない
    if (id3 === "LNK") {
      const lb = convertLnkBody(fbody);
      if (lb) { frames.push({ id: "LINK", raw: wrapFrame("LINK", lb, 3) }); continue; }
      console.warn(`[Bitplane Robot I] ID3v2.2 フレーム LNK は参照先を変換できないため破棄します`);
      continue;
    }
    const id4 = ID3V22_TO_V23[id3];
    if (!id4) { console.warn(`[Bitplane Robot I] ID3v2.2 フレーム ${id3} は v2.3 へ変換できないため破棄します`); continue; }
    frames.push({ id: id4, raw: wrapFrame(id4, fbody, 3) }); // テキスト系の本文（エンコーディングバイト＋本文）はそのまま流用できる
  }
  return { version: 3, frames, audioStart: end, upgradedFrom: ver };
}
// 既存タグを解析する。タグ無しは null、解析できない形式は例外（安全のため書き込まない）
function parseId3v2(u8) {
  if (u8.length < 10 || u8[0] !== 0x49 || u8[1] !== 0x44 || u8[2] !== 0x33) return null;
  const ver = u8[3];
  if (ver !== 0 && ver !== 1 && ver !== 2 && ver !== 3 && ver !== 4) throw new Error(`unsupported ID3 version: 2.${ver}`);
  const flags = u8[5];
  const tagBodySize = readSyncsafe(u8, 6);
  const end = 10 + tagBodySize;
  if (end > u8.length) throw new Error("tag size overrun");
  if (ver <= 2) return parseId3v22(u8, ver, flags, end); // v2.2 以前は v2.3 形式に正規化して返す
  let pos = 10;
  if (flags & 0x40) { // 拡張ヘッダ
    if (pos + 4 > end) throw new Error("bad extended header");
    pos += ver === 3 ? 4 + readU32(u8, pos) : readSyncsafe(u8, pos);
  }
  const frames = [];
  while (pos + 10 <= end) {
    const id = String.fromCharCode(u8[pos], u8[pos + 1], u8[pos + 2], u8[pos + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break; // ここから先はパディング
    const fsize = ver === 3 ? readU32(u8, pos + 4) : readSyncsafe(u8, pos + 4);
    if (fsize < 0 || pos + 10 + fsize > end) throw new Error("bad frame size");
    frames.push({ id, raw: u8.slice(pos, pos + 10 + fsize) });
    pos += 10 + fsize;
  }
  let audioStart = end;
  if (flags & 0x10) audioStart += 10; // v2.4 フッタ
  return { version: ver, frames, audioStart };
}
function buildTaggedFile(origBuf, img, tr) {
  const u8 = new Uint8Array(origBuf);
  const parsed = parseId3v2(u8); // 解析不能なら例外 → その曲は失敗扱い
  let version, frameList, audioStart;
  if (parsed) {
    version = parsed.version;
    frameList = parsed.frames.filter((f) => f.id !== "APIC").map((f) => f.raw); // 既存 APIC は差し替え
    audioStart = parsed.audioStart;
  } else {
    version = 3;
    frameList = [];
    if (tr.title) frameList.push(buildTextFrame("TIT2", tr.title));
    if (tr.artist) frameList.push(buildTextFrame("TPE1", tr.artist));
    if (tr.album) frameList.push(buildTextFrame("TALB", tr.album));
    audioStart = 0;
  }
  frameList.push(buildApicFrame(img.bytes, img.mime, version));
  const framesSize = frameList.reduce((s, f) => s + f.length, 0);
  const padding = 1024;
  const out = new Uint8Array(10 + framesSize + padding + (u8.length - audioStart));
  out[0] = 0x49; out[1] = 0x44; out[2] = 0x33; // "ID3"
  out[3] = version; out[4] = 0; out[5] = 0;
  writeSyncsafe(out, 6, framesSize + padding);
  let o = 10;
  for (const f of frameList) { out.set(f, o); o += f.length; }
  o += padding; // ゼロ埋め
  out.set(u8.subarray(audioStart), o);
  return out;
}
// ---------- /ID3v2 の読み書き ----------

export { parseId3v2, buildTaggedFile };
