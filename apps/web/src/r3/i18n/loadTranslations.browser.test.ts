import { getCurrentMessages, initializeGT, msg } from "gt-react/testing";
import { expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../../i18n/locales";
import { withR3Translations } from "../i18n";

const expectedCopy = {
  en: ["Mention suggestions", "Restoring SinaBot", "Welcome to SinaBot"],
  de: ["Erwähnungsvorschläge", "SinaBot wird wiederhergestellt", "Willkommen bei SinaBot"],
  es: ["Sugerencias de menciones", "Restaurando SinaBot", "Te damos la bienvenida a SinaBot"],
  fr: ["Suggestions de mentions", "Restauration de SinaBot", "Bienvenue dans SinaBot"],
  ja: ["メンションの候補", "SinaBot を復元中", "SinaBot へようこそ"],
  ko: ["멘션 추천", "SinaBot 복원 중", "SinaBot에 오신 것을 환영합니다"],
  pl: ["Sugestie wzmianek", "Przywracanie SinaBot", "Witaj w SinaBot"],
  "pt-BR": ["Sugestões de menção", "Restaurando o SinaBot", "Boas-vindas ao SinaBot"],
  ru: ["Варианты упоминаний", "Восстановление SinaBot", "Добро пожаловать в SinaBot"],
  sv: ["Förslag på omnämnanden", "Återställer SinaBot", "Välkommen till SinaBot"],
  zh: ["提及建议", "正在恢复 SinaBot", "欢迎使用 SinaBot"],
};

it("resolves SinaBot copy through GT in every supported locale", async () => {
  expect(Object.keys(expectedCopy)).toEqual(SUPPORTED_LOCALES);
  await using stack = new AsyncDisposableStack();
  stack.defer(() => initializeGT());
  // The merge the app's loadTranslations runs: upstream's catalog plus the R3 overlay.
  // Loading the catalogs one at a time outlasts the test timeout on a busy machine.
  const entries = await Promise.all(
    Object.entries(expectedCopy).map(
      async ([locale, expected]): Promise<{
        locale: string;
        expected: readonly string[];
        catalog: Record<string, unknown>;
      }> => ({
        locale,
        expected,
        catalog:
          locale === DEFAULT_LOCALE
            ? {}
            : await withR3Translations(locale, import(`../../i18n/translations/${locale}.json`)),
      }),
    ),
  );
  for (const { locale, expected, catalog } of entries) {
    initializeGT({ defaultLocale: "en", locale, translations: { [locale]: catalog } });
    expect([
      getCurrentMessages()(msg`Mention suggestions`),
      getCurrentMessages()(msg`Restoring SinaBot`),
      getCurrentMessages()(msg`Welcome to ${{ app: "SinaBot" }}`),
    ]).toEqual(expected);
  }
});
