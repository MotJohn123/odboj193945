import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = await readFile(resolve(root, "navrh_hry.md"), "utf8");

function requiredMatch(regex, input, label) {
  const match = input.match(regex);
  if (!match) throw new Error(`Ve zdroji chybí část: ${label}`);
  return match[1].trim();
}

function removeMarkdownBullet(line) {
  return line.replace(/^\s*(?:•|o|-)\s*/, "").trim();
}

const roleStart = source.indexOf("Role 1 —");
const scoreStart = source.indexOf("Osobní skóre linie");
if (roleStart < 0 || scoreStart < 0) throw new Error("Nelze najít sekci rolí.");
const roleText = source.slice(roleStart, scoreStart);
const roleChunks = roleText.split(/(?=Role [1-5] —)/).filter((part) => /^Role [1-5] —/.test(part));
if (roleChunks.length !== 5) throw new Error(`Očekáváno 5 rolí, nalezeno ${roleChunks.length}.`);

const roles = roleChunks.map((part) => {
  const id = Number(requiredMatch(/^Role ([1-5]) —/m, part, "číslo role"));
  const title = requiredMatch(/^Role [1-5] — (.+)$/m, part, `název role ${id}`);
  const blocks = [...part.matchAll(/^\s*•\s*(1\.–3\. kolo|1\.–6\. kolo|4\.–6\. kolo(?: \(štafeta\))?):\s*(.+)$/gm)];
  const firstLabel = blocks[0]?.[2];
  if (!firstLabel) throw new Error(`Chybí označení první generace role ${id}.`);
  const firstChunkStart = blocks[0].index;
  const secondBlock = blocks[1];
  const firstSection = part.slice(firstChunkStart, secondBlock?.index ?? part.length);
  const secondSection = secondBlock ? part.slice(secondBlock.index) : "";
  const firstCard = requiredMatch(/^\s*o\s*Text na kartu:\s*(.+)$/m, firstSection, `karta první generace role ${id}`);
  const firstFate = firstSection.match(/^\s*o\s*Přechod po 3\. kole:\s*(.+)$/m)?.[1]?.trim() ?? "";
  const firstEpilog = firstSection.match(/^\s*o\s*Epilog(?: \(obě generace\))?:\s*(.+)$/m)?.[1]?.trim() ?? "";
  const secondLabel = secondBlock?.[2] ?? "";
  const secondCard = secondSection
    ? secondSection.match(/^\s*o\s*Text na kartu:\s*(.+)$/m)?.[1]?.trim() ?? ""
    : "";
  const sourceNote = part.match(/^\s*o\s*Pramen \/ obrázek:\s*(.+)$/m)?.[1]?.trim() ?? "";
  const secondEpilog = secondSection
    ? secondSection.match(/^\s*o\s*Epilog(?: \(obě generace\))?:\s*(.+)$/m)?.[1]?.trim() ?? ""
    : "";
  return {
    id,
    title,
    first: { label: firstLabel.trim(), card: firstCard, fateAfterRound3: firstFate },
    second: { label: secondLabel.trim(), card: secondCard },
    sourceNote,
    epilog: [firstEpilog, secondEpilog].filter(Boolean).join(" "),
  };
});

const roundsText = source.slice(source.indexOf("4. Kompletní texty šesti kol"));
const roundChunks = [...roundsText.matchAll(/(?:^|\n)([1-6])\. kolo:\s*(.+?)(?=(?:\n[1-6]\. kolo:|\n5\. Odkrytí, epilog|$))/gs)];
if (roundChunks.length !== 6) throw new Error(`Očekáváno 6 kol, nalezeno ${roundChunks.length}.`);

function parseRoleTexts(section, label) {
  const headers = [...section.matchAll(/^\s*•\s*Role\s+([1-5])(?:\s*\([^)]*\))?:\s*/gm)];
  const output = {};
  for (let index = 0; index < headers.length; index += 1) {
    const header = headers[index];
    const start = header.index + header[0].length;
    const end = headers[index + 1]?.index ?? section.length;
    output[Number(header[1])] = section.slice(start, end).trim();
  }
  if (!Object.keys(output).length) throw new Error(`Nelze načíst ${label}.`);
  return output;
}

const rounds = roundChunks.map((match) => {
  const number = Number(match[1]);
  const chunk = match[2].trim();
  const titleLine = chunk.split("\n")[0];
  const title = titleLine.replace(/^\([^)]*min\)\s*/, "").trim();
  const publicSituation = requiredMatch(/Veřejná situace na mobilu:\s*([\s\S]*?)(?=\nTajný rámeček)/, chunk, `veřejná situace ${number}`);
  const secretSection = requiredMatch(/Tajný rámeček „Pouze pro tvé oči“:\s*([\s\S]*?)(?=\nVolby)/, chunk, `tajné pokyny ${number}`);
  const choiceSection = requiredMatch(/\nVolby[^:\n]*:\s*([\s\S]*?)(?=\nSpolečný komentář)/, chunk, `volby ${number}`);
  const commentary = requiredMatch(/(?:Společný komentář po odhlasování:|Společný komentář a PŘECHOD NA 2\. GENERACI \(na konci 3\. kola\):)\s*([\s\S]*?)(?=\nSoukromá zpětná vazba)/, chunk, `komentář ${number}`);
  const secretInstructions = parseRoleTexts(secretSection, `tajné pokyny ${number}`);
  const choices = [...choiceSection.matchAll(/^\s*•\s*\(([ABC])\)\s*(.+)$/gm)].map((item) => ({
    id: item[1],
    text: item[2].trim(),
    effects: [...item[2].matchAll(/\(([^()]*(?:\([^)]*\)[^()]*)?)\)\s*$/g)].map((effect) => effect[1]),
  }));
  if (choices.length !== 3) throw new Error(`Kolo ${number}: očekávány 3 volby, nalezeno ${choices.length}.`);
  const privateSection = requiredMatch(/Soukromá zpětná vazba na mobilu:\s*([\s\S]*)$/, chunk, `zpětná vazba ${number}`);
  const feedback = {};
  const roleBlocks = [...privateSection.matchAll(/^\s*•\s*Role\s+([1-5])(?:\s*\([^)]*\))?:\s*/gm)];
  for (let index = 0; index < roleBlocks.length; index += 1) {
    const entry = roleBlocks[index];
    const start = entry.index + entry[0].length;
    const end = roleBlocks[index + 1]?.index ?? privateSection.length;
    const roleFeedback = privateSection.slice(start, end);
    const lines = [...roleFeedback.matchAll(/^\s*o\s*(?:Za volbu ([ABC]) \(\+1 bod\)|Jinou volbou \(0 bodů\)):\s*(.+)$/gm)];
    feedback[Number(entry[1])] = Object.fromEntries(lines.map((line) => [line[1] ?? "other", line[2].trim()]));
  }
  return {
    number,
    title,
    publicSituation,
    secretInstructions,
    choices: choices.map((choice) => ({
      ...choice,
      effects: choice.effects[0] ?? "",
    })),
    commentary: commentary.trim(),
    feedback,
  };
});

const scoreHeader = source.indexOf("Role\t1. kolo");
if (scoreHeader < 0) throw new Error("Chybí tabulka osobních cílů.");
const targetRows = source.slice(scoreHeader).split(/\r?\n/).slice(1, 6);
const targets = targetRows.map((row) => {
  const columns = row.split("\t");
  return { role: Number(requiredMatch(/^Role ([1-5])/, columns[0], "role v tabulce cílů")), choices: columns.slice(1, 7) };
});
if (targets.length !== 5 || targets.some((row) => row.choices.length !== 6)) {
  throw new Error("Tabulka osobních cílů nemá očekávaný tvar.");
}

const endingSection = source.slice(source.indexOf("5. Odkrytí, epilog a bleskové uzavření"));
const endingRows = endingSection.split(/\r?\n/).map((line) => line.split("\t")).filter((columns) => /^[0-6]–[0-6] bod(?:ů|y)$/.test(columns[0] ?? "")).map((columns) => ({
  score: columns[0].trim(),
  title: columns[1].trim(),
  text: columns[2].trim(),
}));
if (endingRows.length !== 3) throw new Error(`Očekávány 3 závěrečné karty, nalezeno ${endingRows.length}.`);

const output = {
  source: "navrh_hry.md",
  roles,
  rounds,
  targets,
  endings: endingRows,
  generalRules: {
    labels: requiredMatch(/Přednastavené štítky důvodu \(povinný klik při každém hlasování\):\s*([^\r\n]+)/, source, "štítky hlasování")
      .split(" – ").map(removeMarkdownBullet),
    transitionText: rounds[2].commentary,
  },
};

const privatePath = resolve(root, "supabase/functions/_shared/content.json");
const publicPath = resolve(root, "public/game-content.json");
await mkdir(dirname(privatePath), { recursive: true });
await mkdir(dirname(publicPath), { recursive: true });
await writeFile(privatePath, `${JSON.stringify(output, null, 2)}\n`, "utf8");
await writeFile(publicPath, `${JSON.stringify({
  rounds: rounds.map(({ number, title, publicSituation, choices, commentary }) => ({
    number, title, publicSituation, choices, commentary,
  })),
})}\n`, "utf8");
console.log(`Vygenerováno: ${roles.length} rolí, ${rounds.length} kol, ${targets.length} cílových řádků, ${endingRows.length} epilogových karet.`);
