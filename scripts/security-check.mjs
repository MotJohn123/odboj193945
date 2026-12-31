import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const sql = await readFile(resolve(root, "supabase/migrations/202612300001_game.sql"), "utf8");
const edge = await readFile(resolve(root, "supabase/functions/private-content/index.ts"), "utf8");
const frontend = await readFile(resolve(root, "src/lib/backend.ts"), "utf8");
const app = await readFile(resolve(root, "src/ui/App.tsx"), "utf8");
const database = await readFile(resolve(root, "supabase/migrations/202612300001_game.sql"), "utf8");
const viteConfig = await readFile(resolve(root, "vite.config.ts"), "utf8");
const adminMigration = await readFile(resolve(root, "supabase/migrations/202612300002_admin_create.sql"), "utf8");
const playerMigration = await readFile(resolve(root, "supabase/migrations/202612300003_anonymous_players_and_timers.sql"), "utf8");
const privateContentMigration = await readFile(resolve(root, "supabase/migrations/202612310001_private_content_session.sql"), "utf8");
const groupFlowMigration = await readFile(resolve(root, "supabase/migrations/202612310002_group_scoring_and_content_flow.sql"), "utf8");
const adminSession = await readFile(resolve(root, "api/admin-session.js"), "utf8");
const adminCreateRoom = await readFile(resolve(root, "api/admin-create-room.js"), "utf8");
const adminAuth = await readFile(resolve(root, "lib/admin-auth.js"), "utf8");
const vercelConfig = JSON.parse(await readFile(resolve(root, "vercel.json"), "utf8"));
const privateContent = JSON.parse(await readFile(resolve(root, "supabase/functions/_shared/content.json"), "utf8"));
const publicContent = JSON.parse(await readFile(resolve(root, "public/game-content.json"), "utf8"));
const privateTexts = [
  ...privateContent.roles.flatMap((role) => [
    role.first.label, role.first.publicInfo, role.first.secretInfo,
    role.second.label, role.second.publicInfo, role.second.secretInfo,
    role.sourceNote, role.epilog,
  ]),
  ...privateContent.rounds.flatMap((round) => [
    ...Object.values(round.secretInstructions),
    ...Object.values(round.feedback).flatMap((feedback) => Object.values(feedback)),
  ]),
].filter(Boolean);

async function readBundleText(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const files = await Promise.all(entries.map((entry) => entry.isDirectory()
    ? readBundleText(resolve(folder, entry.name))
    : readFile(resolve(folder, entry.name), "utf8")));
  return files.join("\n");
}

const bundleText = await readBundleText(resolve(root, "dist"));

const checks = [
  ["Soukromá karta je čitelná jen vlastním hráčem", /on public\.player_private\s+for select using \(user_id = auth\.uid\(\)\)/i.test(sql)],
  ["Body role se přidělují podle vítězné volby buňky", /target\.choice = winner/.test(groupFlowMigration) && /personal_score = least\(6, pp\.personal_score \+ 1\)/.test(groupFlowMigration)],
  ["Body buňky se počítají z ukazatelů při začátku každého kola", /when value::integer = 0 then -2/.test(groupFlowMigration) && /when value::integer <= 3 then -1/.test(groupFlowMigration) && /when value::integer >= 9 then 2/.test(groupFlowMigration) && /when value::integer >= 6 then 1/.test(groupFlowMigration) && (groupFlowMigration.match(/score_points = score_points \+ public\.score_cell_metrics\(metrics\)/g) ?? []).length === 2],
  ["Hlasovací tabulka nemá přímé čtení", /on public\.game_votes\s+for select using \(false\)/i.test(sql)],
  ["Soukromý endpoint ověřuje přihlášeného uživatele", /auth\.getUser\(\)/.test(edge)],
  ["Endpoint načítá soukromá data přes ověřenou relaci", /\.rpc\("get_private_content_state"\)/.test(edge) && /auth\.getUser\(\)/.test(edge)],
  ["Private-content CORS povoluje Supabase SDK hlavičku x-client-info", /Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type"/.test(edge)],
  ["Obnovení stránky načte relaci a znovu získá serverový stav", /sessionStorage\.getItem\(studentStorageKey\)/.test(app) && /rpc<GameState>\("get_game_state"\)/.test(app)],
  ["Fáze a čas jsou uchované na serveru", /phase_ends_at/.test(database) && /clock_timestamp\(\)/.test(database) && /advance_room/.test(database)],
  ["Frontend neimportuje serverový obsah rolí", !/content\.json|secretInstructions|targets/.test(frontend)],
  ["Frontend nepoužívá service-role klíč", !/SERVICE_ROLE|service_role/i.test(frontend)],
  ["Vývojový server zakazuje zdrojové a soukromé soubory", /navrh_hry\.md/.test(viteConfig) && /supabase\/functions\/_shared\/content\.json/.test(viteConfig) && /data\/\*\*/.test(viteConfig)],
  ["Založení místnosti je povolené pouze serverové service-role funkci", /revoke all on function public\.create_room[^;]+from public, anon, authenticated/i.test(adminMigration) && /grant execute on function public\.create_room[^;]+to service_role/i.test(adminMigration) && /auth\.role\(\)[\s\S]*service_role/.test(adminMigration)],
  ["Učitelské heslo ověřuje server a relace používá podepsanou HttpOnly cookie", /checkAdminPassword/.test(adminSession) && /createAdminSession/.test(adminSession) && /HttpOnly/.test(adminAuth)],
  ["API pro založení místnosti ověřuje učitelskou relaci", /isAdminSessionValid\(request\)/.test(adminCreateRoom) && /SUPABASE_SERVICE_ROLE_KEY/.test(adminCreateRoom)],
  ["API přijímá aktuální nastavení herních fází bez epilogu a uzavření", /validRounds\(phaseDurations\.round1\).*validRounds\(phaseDurations\.round\)/s.test(adminCreateRoom) && !/phaseDurations\.(epilogue|closing)/.test(adminCreateRoom)],
  ["Supabase secret key se neposílá jako Bearer JWT", /serviceRoleKey\.startsWith\("sb_secret_"\)/.test(adminCreateRoom) && /headers\.Authorization = `Bearer \$\{serviceRoleKey\}`/.test(adminCreateRoom)],
  ["Vercel přepisuje /admin na aplikaci", vercelConfig.rewrites.some((rewrite) => rewrite.source === "/admin" && rewrite.destination === "/index.html")],
  ["Hlavní stránka nenabízí učitelský vstup", !/Jsem učitel\s*\/\s*učitelka/.test(app)],
  ["Žákovský vstup nevyžaduje ani nepoužívá přezdívku", !/nickname|p_nickname|Přezdívka/.test(app) && /join_room", \{\s*p_code:/.test(app)],
  ["Databáze ukládá hráče bez nicknames", /drop column nickname/i.test(playerMigration) && /create function public\.join_room\(p_code text\)/i.test(playerMigration)],
  ["Anonymní přihlášení je oddělené pro každou kartu", /storage: window\.sessionStorage/.test(frontend)],
  ["Realtime nevyvolává smyčku přes heartbeat hráče", !/table: "player_public"/.test(frontend) && /window\.setTimeout\(\(\) => void refresh\(\), retryDelay\)/.test(app)],
  ["Tajný endpoint čte jen vlastní stav přes omezenou RPC", /get_private_content_state/.test(edge) && /get_private_content_state\(\)/.test(privateContentMigration) && /auth\.uid\(\)/.test(privateContentMigration) && /grant execute on function public\.get_private_content_state\(\) to authenticated/i.test(privateContentMigration) && !/SUPABASE_SERVICE_ROLE_KEY|from\("player_private"\)/.test(edge)],
  ["Učitelem nastavené časy řídí serverové termíny fází", /phase_durations jsonb/.test(playerMigration) && /configured_phase_seconds/.test(playerMigration) && /set_configured_phase_deadline/.test(playerMigration) && /p_phase_durations/.test(adminCreateRoom)],
  ["Veřejný obsah neobsahuje tajné sekce", !["secretInstructions", "feedback", "targets", "roles", "endings"].some((key) => key in publicContent)],
  ["Veřejné volby neodhalují změny ukazatelů", publicContent.rounds.every((round) => round.choices.every((choice) => !("effects" in choice)))],
  ["Hlasování nevyžaduje ani neukládá důvodový štítek", /drop column if exists reason_label/i.test(groupFlowMigration) && !/p_reason|insert into public\.game_votes[^;]*reason_label/i.test(groupFlowMigration) && !/reason-field|Povinný štítek důvodu/.test(app)],
  ["Epilog se zobrazí po posledním kole bez závěrečné časované fáze", /round_number = 6 then[\s\S]*phase = 'done', state = 'done'/.test(groupFlowMigration) && !/Bleskové uzavření|minuteField\("Odkrytí a epilog"/.test(app)],
  ["Produkční bundle neobsahuje soukromé texty rolí", !privateTexts.some((text) => bundleText.includes(text))],
];

for (const [label, passed] of checks) console.log(`${passed ? "OK" : "CHYBA"} — ${label}`);
if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
