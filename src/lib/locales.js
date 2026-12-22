/*
  Supported languages and URL helpers for the localized pages.

  English lives at the app root (`/`); the other languages get their own
  indexable URLs (\`/zh/\`, \`/ms/\`, \`/ta/\`).
*/
export const BASE = import.meta.env.BASE_URL.replace(/\/+$/, '');

export const LANGS = [
  { code: 'en', label: "English", short: "EN", htmlLang: 'en', dir: 'ltr', prefix: '', hreflang: 'en', ogLocale: 'en_US' },
  { code: 'zh', label: "中文", short: "ZH", htmlLang: 'zh', dir: 'ltr', prefix: 'zh', hreflang: 'zh', ogLocale: 'zh_CN' },
  { code: 'ms', label: "Bahasa Melayu", short: "MS", htmlLang: 'ms', dir: 'ltr', prefix: 'ms', hreflang: 'ms', ogLocale: 'ms_MY' },
  { code: 'ta', label: "தமிழ்", short: "TA", htmlLang: 'ta', dir: 'ltr', prefix: 'ta', hreflang: 'ta', ogLocale: 'ta_IN' },
];

/** Non-English locales (the ones that need prefixed routes). */
export const PREFIXED_LOCALES = LANGS.filter((l) => l.prefix !== '');

export function localeOf(lang) {
  return LANGS.find((l) => l.code === lang) ?? LANGS[0];
}

/** App-relative path for a language: '/' for English, '/zh' for Chinese. */
export function localizedPath(lang) {
  const locale = localeOf(lang);
  return locale.prefix ? `/${locale.prefix}` : '/';
}

/** Site href for a language, including the deploy base path. */
export function localizedHref(lang) {
  const path = localizedPath(lang);
  return path === '/' ? `${BASE}/` : `${BASE}${path}/`;
}
