import { msg, useMessages } from "gt-react";
import { createElement } from "react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SUPPORTED_LOCALES } from "../../i18n/locales";

const previousCopy = {
  en: ["Mention suggestions", "Restoring R3 Code", "Welcome to R3 Code"],
  de: ["Erwähnungsvorschläge", "R3 Code wird wiederhergestellt", "Willkommen bei R3 Code"],
  es: ["Sugerencias de menciones", "Restaurando R3 Code", "Te damos la bienvenida a R3 Code"],
  fr: ["Suggestions de mentions", "Restauration de R3 Code", "Bienvenue dans R3 Code"],
  ja: ["メンションの候補", "R3 Code を復元中", "R3 Code へようこそ"],
  ko: ["멘션 추천", "R3 Code 복원 중", "R3 Code에 오신 것을 환영합니다"],
  pl: ["Sugestie wzmianek", "Przywracanie R3 Code", "Witaj w R3 Code"],
  "pt-BR": ["Sugestões de menção", "Restaurando o R3 Code", "Boas-vindas ao R3 Code"],
  ru: ["Варианты упоминаний", "Восстановление R3 Code", "Добро пожаловать в R3 Code"],
  sv: ["Förslag på omnämnanden", "Återställer R3 Code", "Välkommen till R3 Code"],
  zh: ["提及建议", "正在恢复 R3 Code", "欢迎使用 R3 Code"],
};

function PreviousCopy() {
  const resolve = useMessages();
  return createElement(
    "div",
    null,
    [
      resolve(msg`Mention suggestions`),
      resolve(msg`Restoring R3 Code`),
      resolve(msg`Welcome to ${{ app: "R3 Code" }}`),
    ].join("\n"),
  );
}

expect(Object.keys(previousCopy)).toEqual(SUPPORTED_LOCALES);
it.each(Object.entries(previousCopy))("renders R3 copy in %s", async (locale, expected) => {
  await using screen = await render(createElement(PreviousCopy), { locale, router: false });
  expect(screen.container.textContent?.split("\n")).toEqual(expected);
});
