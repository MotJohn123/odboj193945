import { isAdminSessionValid, sendJson } from "../lib/admin-auth.js";

export default async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return sendJson(response, 405, { error: "Nepodporovaná metoda." });
  }
  if (!isAdminSessionValid(request)) {
    return sendJson(response, 401, { error: "Nejdřív se přihlaste jako učitel." });
  }

  const { code, secret, testMode, phaseDurations } = request.body ?? {};
  const validDuration = (value) => Number.isInteger(value) && value >= 30 && value <= 3600;
  const validRounds = (round) => round && ["reading", "discussion", "voting", "result"]
    .every((phase) => validDuration(round[phase]));
  if (typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code)
    || typeof secret !== "string" || secret.length < 32
    || typeof testMode !== "boolean"
    || !phaseDurations || !validDuration(phaseDurations.intro)
    || !validRounds(phaseDurations.round1) || !validRounds(phaseDurations.round)
    || !validDuration(phaseDurations.epilogue) || !validDuration(phaseDurations.closing)) {
    return sendJson(response, 400, { error: "Neplatné údaje pro založení místnosti." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return sendJson(response, 503, { error: "Serverové připojení k Supabase není nakonfigurováno." });
  }

  const headers = {
    apikey: serviceRoleKey,
    "Content-Type": "application/json",
  };
  if (!serviceRoleKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${serviceRoleKey}`;
  }

  let result;
  try {
    result = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/create_room`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        p_code: code,
        p_host_secret: secret,
        p_test_mode: testMode,
        p_phase_durations: phaseDurations,
      }),
    });
  } catch {
    return sendJson(response, 502, { error: "Nepodařilo se spojit se Supabase." });
  }

  const text = await result.text();
  if (!result.ok) {
    const contentType = result.headers.get("content-type") ?? "";
    let detail = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (contentType.includes("application/json")) {
      try {
        const error = JSON.parse(text);
        detail = [error.message, error.details, error.hint]
          .filter((value) => typeof value === "string" && value.trim())
          .join(" — ") || detail;
      } catch {
        detail = text.trim();
      }
    }
    const suffix = detail ? `: ${detail.slice(0, 400)}` : "";
    return sendJson(response, 502, { error: `Supabase odmítl založení místnosti (${result.status})${suffix}` });
  }

  try {
    return sendJson(response, 200, JSON.parse(text));
  } catch {
    return sendJson(response, 502, { error: "Supabase vrátil odpověď, kterou nelze zpracovat." });
  }
}
