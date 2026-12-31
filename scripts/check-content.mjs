import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));
const [roleData, rounds, epilogueData, generalRules, content, publicContent] = await Promise.all([
  readJson("data/roles.json"),
  readJson("data/rounds.json"),
  readJson("data/epilogues.json"),
  readJson("data/game-text.json"),
  readJson("supabase/functions/_shared/content.json"),
  readJson("public/game-content.json"),
]);
const migration = await readFile(resolve(root, "supabase/migrations/202612300001_game.sql"), "utf8");

const expectedContent = {
  source: "data/",
  roles: roleData.roles.map((role) => {
    const ending = epilogueData.roles.find((entry) => entry.id === role.id);
    return {
      ...role,
      epilog: ending.text,
      epilogueGeneral: ending.general,
      epilogueLinks: ending.links,
    };
  }),
  rounds,
  targets: roleData.targets,
  endings: epilogueData.endings,
  generalRules,
};
const expectedPublicContent = {
  rounds: rounds.map(({ number, title, image, publicSituation, choices, commentary }) => ({
    number,
    title,
    image,
    publicSituation,
    choices: choices.map((choice) => {
      const effectSuffix = ` (${choice.effects})`;
      return {
        id: choice.id,
        text: choice.text.endsWith(effectSuffix)
          ? choice.text.slice(0, -effectSuffix.length).trim()
          : choice.text,
      };
    }),
    commentary,
  })),
};
const publicHasEffects = publicContent.rounds.some((round) =>
  round.choices.some((choice) => "effects" in choice));
const effectTextLeaked = content.rounds.some((round) =>
  round.choices.some((choice) => publicContent.rounds
    .find((publicRound) => publicRound.number === round.number)?.choices
    .some((publicChoice) => publicChoice.text.includes(choice.effects))));
const targetRows = [...migration.matchAll(/\((\d+),(\d+),'([ABC])'\)/g)]
  .map((match) => `${match[1]}:${match[2]}:${match[3]}`).sort();
const expectedTargets = content.targets.flatMap((role) => role.choices.map((choice, index) =>
  `${role.role}:${index + 1}:${choice}`)).sort();
const effectBlock = migration.match(/effects := case round_number([\s\S]*?)\n  end;/)?.[1] ?? "";
const sqlEffects = new Map();
for (const [, roundNumber, choicesBlock] of effectBlock.matchAll(/when (\d+) then jsonb_build_object\(([\s\S]*?)\)/g)) {
  for (const [, choice, effects] of choicesBlock.matchAll(/'([ABC])','([^']+)'/g)) {
    sqlEffects.set(`${roundNumber}:${choice}`, effects);
  }
}
const effectsMatch = content.rounds.every((round) => round.choices.every((choice) =>
  sqlEffects.get(`${round.number}:${choice.id}`) === choice.effects));
const contentMatchesSources = JSON.stringify(content) === JSON.stringify(expectedContent);
const publicMatchesSources = JSON.stringify(publicContent) === JSON.stringify(expectedPublicContent);
const roleCardsComplete = content.roles.every((role) =>
  role.first.publicInfo && role.first.secretInfo && role.first.image && role.second
  && (role.second.publicInfo === "" || (role.second.secretInfo && role.second.image)));

if (!contentMatchesSources || !publicMatchesSources || publicHasEffects || effectTextLeaked || !roleCardsComplete
  || targetRows.join("|") !== expectedTargets.join("|") || !effectsMatch) {
  console.error("Kontrola obsahu selhala.");
  if (!contentMatchesSources) console.error("Soukromý herní obsah neodpovídá zdrojovým JSON souborům.");
  if (!publicMatchesSources) console.error("Veřejný herní obsah neodpovídá zdrojovým JSON souborům.");
  if (publicHasEffects) console.error("Změny ukazatelů unikají do veřejného JSON.");
  if (effectTextLeaked) console.error("Text změny ukazatele je součástí veřejného textu volby.");
  if (!roleCardsComplete) console.error("Role musí mít veřejné informace a oddělené soukromé pokyny.");
  if (targetRows.join("|") !== expectedTargets.join("|")) console.error("Cíle rolí v SQL neodpovídají zdrojové tabulce.");
  if (!effectsMatch) console.error("Změny ukazatelů v SQL neodpovídají volbám ve zdroji.");
  process.exitCode = 1;
} else {
  console.log("OK — generované JSON soubory odpovídají editovatelným zdrojům v data/.");
  console.log("OK — soukromé role, zpětná vazba, cíle a změny ukazatelů nejsou ve veřejném JSON.");
  console.log("OK — cíle osobních linií a všechny změny ukazatelů odpovídají SQL.");
}
