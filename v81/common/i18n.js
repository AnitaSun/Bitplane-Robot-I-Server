// Bitplane Robot I — i18n（English / Spanish / 日本語 / 한국어 / 简体字）
// UI 文言は言語リソース（common/locales/*.js）に分離し、コード側はキーで引く。
// 言語の決定は「設定の手動切替（保存）＞ ブラウザ言語の自動判定」の順で、既定は自動。
// コンテンツ側（Wikipedia 要約など）も getLocale() に追随させ、
// その言語の記事が無ければ英語等へフォールバックする。
import { MESSAGES_UI } from "./locales/ui.js";
import { MESSAGES_MODELS } from "./locales/models.js";
import { MESSAGES_PANELS } from "./locales/panels.js";
import { STORAGE_KEYS } from "./state.js";

// __I18N_BEGIN__
// ---------- 純粋関数（単体テスト対象。DOM / localStorage に触れない） ----------
// 対応言語。zh は簡体字（zh-Hans）に寄せる（繁体字の文言は持たない）。
const LOCALES = ["en", "es", "ja", "ko", "zh-Hans"];
const MESSAGES = {};
for (const loc of LOCALES) {
  MESSAGES[loc] = Object.assign({},
    MESSAGES_UI[loc], MESSAGES_MODELS[loc], MESSAGES_PANELS[loc]);
}
// ブラウザ言語タグ（"es-MX" / "zh-TW" 等）を対応言語へ寄せる。対応外は null。
function normalizeLocaleTag(tag) {
  const base = String(tag || "").toLowerCase().split("-")[0];
  if (base === "zh") return "zh-Hans";
  return LOCALES.includes(base) ? base : null;
}
// 設定値（"auto" | 対応言語）とブラウザ言語リストから表示言語を決める。
// 手動設定が対応言語ならそれを優先。自動なら言語リストの先頭から
// 対応言語に当たるものを探し、どれも対応外なら en（国際既定）。
function resolveLocale(pref, navLangs) {
  if (LOCALES.includes(pref)) return pref;
  for (const l of navLangs || []) {
    const loc = normalizeLocaleTag(l);
    if (loc) return loc;
  }
  return "en";
}
// {name} 形式のパラメータ置換。params.count がある場合は複数形を引く:
// en / es は key_one（count===1）/ key_other、それ以外（ja / ko / zh-Hans）は
// key そのもの。キーが無ければ en → ja の順にフォールバックし、それも
// 無ければキー自体を返す（文言欠けで UI が空白になるより、キー名が見える方が直せる）。
function formatMessage(messages, locale, key, params) {
  const pick = (dict) => {
    if (!dict) return undefined;
    if (params && typeof params.count === "number" && (locale === "en" || locale === "es")) {
      const pk = key + (params.count === 1 ? "_one" : "_other");
      if (dict[pk] !== undefined) return dict[pk];
    }
    return dict[key];
  };
  let s = pick(messages[locale]);
  if (s === undefined) s = pick(messages.en);
  if (s === undefined) s = pick(messages.ja);
  if (s === undefined) return key;
  if (params) {
    s = s.replace(/\{(\w+)\}/g, (m, name) =>
      params[name] === undefined ? m : String(params[name]));
  }
  return s;
}
// Wikipedia 等コンテンツ側の言語優先順: UI 言語を先に、英語、次いで日本語へ
// フォールバックする（重複は除く）。zh-Hans は Wikipedia の zh（簡体表示）に寄せる。
function wikiLangOrder(locale) {
  const first = locale === "zh-Hans" ? "zh" : locale;
  const order = [];
  for (const l of [first, "en", "ja"]) if (!order.includes(l)) order.push(l);
  return order;
}
// __I18N_END__

const BCP47 = { en: "en-US", es: "es-ES", ja: "ja-JP", ko: "ko-KR", "zh-Hans": "zh-Hans" };
let localePref = "auto";
try {
  const saved = localStorage.getItem(STORAGE_KEYS.locale);
  if (saved === "auto" || LOCALES.includes(saved)) localePref = saved;
} catch (e) { /* 読めなければ自動 */ }
const navLangs = () =>
  (typeof navigator !== "undefined" ? (navigator.languages || [navigator.language]) : []);
let locale = resolveLocale(localePref, navLangs());

export function getLocale() { return locale; }
export function getLocalePref() { return localePref; }
export function t(key, params) { return formatMessage(MESSAGES, locale, key, params); }
// 件数などの数値表示はロケールの桁区切りに追随させる
export function fmtNum(n) {
  try { return new Intl.NumberFormat(BCP47[locale] || "en-US").format(n); }
  catch (e) { return String(n); }
}
// 日付表示（最新情報の日付など、Date として解釈できるものだけ整形する）
export function fmtDate(value) {
  if (value == null || value === "") return "";
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d.getTime())) return String(value == null ? "" : value);
  try {
    return new Intl.DateTimeFormat(BCP47[locale] || "en-US",
      { year: "numeric", month: "short", day: "numeric" }).format(d);
  } catch (e) { return String(value); }
}
export { wikiLangOrder };

// 静的 HTML の文言を現在の言語へ差し替える。
// data-i18n（本文）/ data-i18n-title / data-i18n-aria-label /
// data-i18n-placeholder / data-i18n-alt に対応。HTML 側の初期テキストは
// ja のフォールバックとして残してある（モジュールが死んでも読める）。
export function applyI18n(root) {
  const scope = root || document;
  scope.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.getAttribute("data-i18n"));
  });
  for (const [attr, target] of [
    ["data-i18n-title", "title"],
    ["data-i18n-aria-label", "aria-label"],
    ["data-i18n-placeholder", "placeholder"],
    ["data-i18n-alt", "alt"],
  ]) {
    scope.querySelectorAll("[" + attr + "]").forEach((el) => {
      el.setAttribute(target, t(el.getAttribute(attr)));
    });
  }
  if (scope === document) document.documentElement.lang = locale;
}

// 設定画面の手動切替。保存して静的文言を差し替え、動的表示を持つ
// モジュールへ localechange で知らせる（再描画は各モジュール側）。
export function setLocalePref(pref) {
  localePref = LOCALES.includes(pref) ? pref : "auto";
  try { localStorage.setItem(STORAGE_KEYS.locale, localePref); } catch (e) { /* 保存できなくても表示は切り替える */ }
  locale = resolveLocale(localePref, navLangs());
  applyI18n(document);
  document.dispatchEvent(new CustomEvent("localechange", { detail: { locale } }));
}
