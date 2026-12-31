import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = async (path) => JSON.parse(await readFile(resolve(root, path), "utf8"));
const [roleData, rounds, epilogueData, generalRules] = await Promise.all([
  readJson("data/roles.json"),
  readJson("data/rounds.json"),
  readJson("data/epilogues.json"),
  readJson("data/game-text.json"),
]);

if (roleData.roles.length !== 5 || rounds.length !== 6) {
  throw new Error("Obsah musí mít pět rolí a šest kol.");
}
const imagePathPattern = /^\/images\/(?:roles|rounds)\/[a-z0-9._-]+\.png$/i;
for (const imagePath of [
  ...roleData.roles.flatMap((role) => [
    role.first.image,
    ...(role.second.label ? [role.second.image] : []),
  ]),
  ...rounds.map((round) => round.image),
]) {
  if (typeof imagePath !== "string" || !imagePathPattern.test(imagePath) || imagePath.includes("..")) {
    throw new Error(`Neplatná cesta k fotografii: ${imagePath}`);
  }
  await access(resolve(root, "public", imagePath.slice(1)));
}
for (const role of epilogueData.roles) {
  if (!Array.isArray(role.links)) throw new Error(`Chybí odkazy epilogu role ${role.id}.`);
  for (const link of role.links) {
    let url;
    try {
      url = new URL(link.url);
    } catch {
      throw new Error(`Neplatná adresa odkazu v epilogu role ${role.id}: ${link.url}`);
    }
    if (!link.label?.trim() || !["http:", "https:"].includes(url.protocol)) {
      throw new Error(`Odkaz epilogu role ${role.id} musí mít popisek a adresu http nebo https.`);
    }
  }
}
if (rounds.some((round) => round.choices.length !== 3
  || Object.keys(round.secretInstructions).length !== 5
  || Object.keys(round.feedback).length !== 5)) {
  throw new Error("Každé kolo musí mít tři volby a soukromé texty pro všech pět rolí.");
}

const roles = roleData.roles.map((role) => {
  const ending = epilogueData.roles.find((entry) => entry.id === role.id);
  if (!ending) throw new Error(`Chybí epilog role ${role.id}.`);
  if (role.second.label && role.second.image === role.first.image) {
    throw new Error(`Role ${role.id} mění generaci, ale používá stejnou fotografii.`);
  }
  return {
    ...role,
    epilog: ending.text,
    epilogueGeneral: ending.general,
    epilogueLinks: ending.links,
  };
});

const privateContent = {
  source: "data/",
  roles,
  rounds,
  targets: roleData.targets,
  endings: epilogueData.endings,
  generalRules,
};
const choiceWording = (choice) => {
  const effectSuffix = ` (${choice.effects})`;
  return choice.text.endsWith(effectSuffix)
    ? choice.text.slice(0, -effectSuffix.length).trim()
    : choice.text;
};
const privatePath = resolve(root, "supabase/functions/_shared/content.json");
const publicPath = resolve(root, "public/game-content.json");

await mkdir(dirname(privatePath), { recursive: true });
await mkdir(dirname(publicPath), { recursive: true });
await writeFile(privatePath, `${JSON.stringify(privateContent, null, 2)}\n`, "utf8");
await writeFile(publicPath, `${JSON.stringify({
  rounds: rounds.map(({ number, title, image, publicSituation, choices, commentary }) => ({
    number,
    title,
    image,
    publicSituation,
    choices: choices.map((choice) => ({ id: choice.id, text: choiceWording(choice) })),
    commentary,
  })),
})}\n`, "utf8");
console.log(`Vygenerováno: ${roles.length} rolí, ${rounds.length} kol a ${epilogueData.endings.length} závěrečných karet.`);
