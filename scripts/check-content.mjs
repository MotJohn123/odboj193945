import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = await readFile(resolve(root, "navrh_hry.md"), "utf8");
const content = JSON.parse(await readFile(resolve(root, "supabase/functions/_shared/content.json"), "utf8"));
const publicContent = JSON.parse(await readFile(resolve(root, "public/game-content.json"), "utf8"));
const migration = await readFile(resolve(root, "supabase/migrations/202612300001_game.sql"), "utf8");
const texts = [];

for (const role of content.roles) {
  texts.push(role.title, role.first.label, role.first.card, role.first.fateAfterRound3,
    role.second.label, role.second.card, role.sourceNote, role.epilog);
}
for (const round of content.rounds) {
  texts.push(round.title, round.publicSituation, round.commentary);
  for (const instruction of Object.values(round.secretInstructions)) texts.push(instruction);
  for (const choice of round.choices) texts.push(choice.text, choice.effects);
  for (const roleFeedback of Object.values(round.feedback)) {
    texts.push(...Object.values(roleFeedback));
  }
}
for (const ending of content.endings) texts.push(ending.score, ending.title, ending.text);
texts.push(...content.generalRules.labels, content.generalRules.transitionText);

const missing = texts.filter((text) => text && !source.includes(text));
const publicKeys = Object.keys(publicContent);
const leakedSections = ["secretInstructions", "feedback", "targets", "roles", "endings"]
  .filter((key) => publicKeys.includes(key));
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

if (missing.length || leakedSections.length || targetRows.join("|") !== expectedTargets.join("|") || !effectsMatch) {
  console.error("Kontrola obsahu selhala.");
  for (const text of missing) console.error(`Text není doslovně ve zdroji: ${text}`);
  for (const key of leakedSections) console.error(`Soukromá sekce uniká do veřejného JSON: ${key}`);
  if (targetRows.join("|") !== expectedTargets.join("|")) console.error("Cíle rolí v SQL neodpovídají zdrojové tabulce.");
  if (!effectsMatch) console.error("Změny ukazatelů v SQL neodpovídají volbám ve zdroji.");
  process.exitCode = 1;
} else {
  console.log(`OK — ${texts.filter(Boolean).length} textových položek odpovídá doslovně zdroji.`);
  console.log("OK — cíle osobních linií a všechny změny ukazatelů odpovídají zdrojové tabulce a volbám.");
  console.log("OK — veřejný JSON neobsahuje role, tajné pokyny, osobní zpětnou vazbu ani cílové volby.");
}
