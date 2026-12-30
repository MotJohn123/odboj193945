import { isAdminSessionValid, sendJson } from "../lib/admin-auth.js";

export default async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return sendJson(response, 405, { error: "Nepodporovaná metoda." });
  }
  if (!isAdminSessionValid(request)) {
    return sendJson(response, 401, { error: "Nejdřív se přihlaste jako učitel." });
  }

  const { code, secret, testMode } = request.body ?? {};
  if (typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code)
    || typeof secret !== "string" || secret.length < 32
    || typeof testMode !== "boolean") {
    return sendJson(response, 400, { error: "Neplatné údaje pro založení místnosti." });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return sendJson(response, 503, { error: "Serverové připojení k Supabase není nakonfigurováno." });
  }

  try {
    const result = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/create_room`, {
      method: "POST",
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_code: code,
        p_host_secret: secret,
        p_test_mode: testMode,
      }),
    });
    const text = await result.text();
    if (!result.ok) {
      return sendJson(response, 502, { error: `Supabase odmítl založení místnosti (${result.status}).` });
    }
    return sendJson(response, 200, JSON.parse(text));
  } catch {
    return sendJson(response, 502, { error: "Nepodařilo se spojit se Supabase." });
  }
}
