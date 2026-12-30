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
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !anonKey || !serviceKey) return json({ error: "Server není správně nakonfigurovaný." }, 500);

  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) return json({ error: "Hráčská relace není platná." }, 401);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: player, error: playerError } = await admin
    .from("player_public")
    .select("room_id")
    .eq("user_id", userData.user.id)
    .single();
  if (playerError || !player) return json({ error: "Hráč není přiřazen k místnosti." }, 403);

  const [{ data: privatePlayer, error: privateError }, { data: room, error: roomError }] = await Promise.all([
    admin.from("player_private").select("role_id,personal_score").eq("user_id", userData.user.id).single(),
    admin.from("game_rooms").select("round_number,phase").eq("id", player.room_id).single(),
  ]);
  if (privateError || roomError || !privatePlayer || room?.round_number === undefined) {
    return json({ error: "Soukromá karta zatím není dostupná." }, 409);
  }
  if (privatePlayer.role_id === null) return json({ pending: true });

  const role = content.roles.find((entry) => entry.id === privatePlayer.role_id);
  const activeRound = Math.max(1, room.round_number);
  const round = content.rounds.find((entry) => entry.number === activeRound);
  if (!role || !round) return json({ error: "Soukromý herní obsah není úplný." }, 500);

  const { data: vote, error: voteError } = await admin
    .from("game_votes")
    .select("choice")
    .eq("user_id", userData.user.id)
    .eq("round_number", activeRound)
    .maybeSingle();
  if (voteError) return json({ error: "Nepodařilo se načíst tvoje hlasování." }, 500);

  const generation = room.round_number >= 4 && role.second.label ? role.second : role.first;
  const ownSecret = room.round_number > 0 ? round.secretInstructions[String(role.id)] : "";
  const personalFeedback = room.phase === "result" && vote
    ? round.feedback[String(role.id)]?.[vote.choice] ?? round.feedback[String(role.id)]?.other ?? ""
    : "";
  const targetEnding = content.endings.find((ending) => {
    const [min, max] = ending.score.match(/\d+/g)!.map(Number);
    return privatePlayer.personal_score >= min && privatePlayer.personal_score <= max;
  });

  return json({
    role: {
      id: role.id,
      title: role.title,
      label: generation.label,
      card: generation.card,
      firstLabel: role.first.label,
      secondLabel: role.second.label || null,
      sourceNote: role.sourceNote,
    },
    secretInstruction: ownSecret,
    personalScore: room.phase === "epilogue" || room.phase === "closing" || room.phase === "done"
      ? privatePlayer.personal_score
      : null,
    personalFeedback,
    generationTransition: room.round_number === 3 && room.phase === "result"
      ? {
          fate: role.first.fateAfterRound3,
          nextLabel: role.second.label || role.first.label,
          nextCard: role.second.card || role.first.card,
          sharedText: content.generalRules.transitionText,
        }
      : null,
    epilogue: ["epilogue", "closing", "done"].includes(room.phase)
      ? {
          text: role.epilog,
          general: role.id === 2 || role.id === 5,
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
