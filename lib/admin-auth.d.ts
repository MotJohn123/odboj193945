export const adminCookieName: string;
export const adminSessionDuration: number;
export function adminAuthConfigured(): boolean;
export function checkAdminPassword(password: unknown): boolean;
export function createAdminSession(): string;
export function isAdminSessionValid(request: { headers: { cookie?: string } }): boolean;
export function sessionCookie(value: string, maxAge?: number): string;
export function sendJson(
  response: { statusCode: number; setHeader(name: string, value: string): void; end(body: string): void },
  status: number,
  body: unknown,
): void;
