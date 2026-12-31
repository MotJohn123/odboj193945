import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import content from "../_shared/content.json" with { type: "json" };

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Metoda není podporována." }, 405);

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Chybí hráčská relace." }, 401);
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) return json({ error: "Server není správně nakonfigurovaný." }, 500);

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) return json({ error: "Hráčská relace není platná." }, 401);

  const { data: playerState, error: stateError } = await userClient.rpc("get_private_content_state");
  if (stateError) {
    return json({ error: stateError.message }, stateError.code === "P0001" ? 403 : 500);
  }
  if (!playerState) return json({ error: "Soukromý stav hráče není dostupný." }, 500);
  if (playerState.role_id === null) return json({ pending: true });

  const role = content.roles.find((entry) => entry.id === playerState.role_id);
  const activeRound = Math.max(1, playerState.round_number);
  const round = content.rounds.find((entry) => entry.number === activeRound);
  if (!role || !round) return json({ error: "Soukromý herní obsah není úplný." }, 500);

  const generation = playerState.round_number >= 4 && role.second.label ? role.second : role.first;
  const ownSecret = playerState.round_number > 0 ? round.secretInstructions[String(role.id)] : "";
  const personalFeedback = playerState.phase === "result"
    ? round.feedback[String(role.id)]?.[playerState.winning_choice] ?? round.feedback[String(role.id)]?.other ?? ""
    : "";
  const targetEnding = content.endings.find((ending) => {
    const [min, max] = ending.score.match(/\d+/g)!.map(Number);
    return playerState.personal_score >= min && playerState.personal_score <= max;
  });

  return json({
    role: {
      id: role.id,
      title: role.title,
      image: generation.image,
      label: generation.label,
      card: generation.publicInfo,
      secretInfo: generation.secretInfo,
      firstLabel: role.first.label,
      secondLabel: role.second.label || null,
      sourceNote: role.sourceNote,
    },
    secretInstruction: ownSecret,
    personalScore: ["epilogue", "closing", "done"].includes(playerState.phase)
      ? playerState.personal_score
      : null,
    personalFeedback,
    generationTransition: playerState.round_number === 3 && playerState.phase === "result"
      ? {
          fate: role.first.fateAfterRound3,
          nextLabel: role.second.label || role.first.label,
          nextCard: role.second.publicInfo || role.first.publicInfo,
          nextImage: role.second.image || role.first.image,
          nextSecretInfo: role.second.secretInfo || role.first.secretInfo,
          sharedText: content.generalRules.transitionText,
        }
      : null,
    epilogue: ["epilogue", "closing", "done"].includes(playerState.phase)
      ? {
          text: role.epilog,
          general: role.epilogueGeneral,
          links: role.epilogueLinks,
          label: targetEnding?.title ?? "",
          endingText: targetEnding?.text ?? "",
        }
      : null,
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
