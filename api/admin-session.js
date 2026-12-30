import {
  adminAuthConfigured,
  checkAdminPassword,
  createAdminSession,
  isAdminSessionValid,
  sendJson,
  sessionCookie,
} from "../lib/admin-auth.js";

export default function handler(request, response) {
  if (request.method === "GET") {
    if (!adminAuthConfigured()) {
      return sendJson(response, 503, { error: "Učitelský přístup není na serveru nakonfigurován." });
    }
    return sendJson(response, 200, { authenticated: isAdminSessionValid(request) });
  }
  if (request.method === "DELETE") {
    response.setHeader("Set-Cookie", sessionCookie("", 0));
    return sendJson(response, 200, { authenticated: false });
  }
  if (request.method !== "POST") {
    response.setHeader("Allow", "GET, POST, DELETE");
    return sendJson(response, 405, { error: "Nepodporovaná metoda." });
  }

  if (!adminAuthConfigured()) {
    return sendJson(response, 503, { error: "Učitelský přístup není na serveru nakonfigurován." });
  }
  if (!checkAdminPassword(request.body?.password)) {
    return sendJson(response, 401, { error: "Nesprávné heslo." });
  }

  response.setHeader("Set-Cookie", sessionCookie(createAdminSession()));
  return sendJson(response, 200, { authenticated: true });
}
