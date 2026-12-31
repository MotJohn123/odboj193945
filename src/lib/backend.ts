import { createClient, FunctionsHttpError, type SupabaseClient } from "@supabase/supabase-js";
import type { GamePhaseDurations } from "../game";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const cloudReady = Boolean(supabaseUrl && supabaseKey);
export const supabase: SupabaseClient | null = cloudReady
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storage: window.sessionStorage,
      },
    })
  : null;

export async function requireSupabase() {
  if (!supabase) throw new Error("Chybí nastavení Supabase. Řiď se návodem pro učitele.");
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  if (!data.session) {
    const result = await supabase.auth.signInAnonymously();
    if (result.error) throw result.error;
  }
  return supabase;
}

export async function hasSupabaseSession() {
  if (!supabase) return false;
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return Boolean(data.session);
}

export async function rpc<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  const client = await requireSupabase();
  const { data, error } = await client.rpc(name, args);
  if (error) {
    const message = [error.code, error.message, error.details, error.hint]
      .filter((part): part is string => Boolean(part))
      .join(" — ");
    throw new Error(message);
  }
  return data as T;
}

export async function createRoomAsAdmin<T>(
  code: string,
  secret: string,
  testMode: boolean,
  phaseDurations: GamePhaseDurations,
): Promise<T> {
  const response = await fetch("/api/admin-create-room", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, secret, testMode, phaseDurations }),
  });
  return readApiResponse<T>(response);
}

export async function readApiResponse<T>(response: Response): Promise<T> {
  let result: { error?: string } & T;
  try {
    result = await response.json() as { error?: string } & T;
  } catch {
    throw new Error("Serverové API není dostupné. Při místním běhu použijte `npx vercel dev`.");
  }
  if (!response.ok) throw new Error(result.error ?? "Požadavek na server selhal.");
  return result;
}

export async function privateContent<T>(round: number): Promise<T> {
  const client = await requireSupabase();
  const { data, error } = await client.functions.invoke("private-content", {
    body: { round },
  });
  if (error instanceof FunctionsHttpError && error.context instanceof Response) {
    const response = error.context;
    const body = await response.clone().json().catch(() => null) as { error?: unknown } | null;
    if (typeof body?.error === "string") throw new Error(`${body.error} (${response.status})`);
    throw new Error(`${error.message} (${response.status})`);
  }
  if (error) throw new Error(error.message);
  if (data?.error) throw new Error(data.error);
  return data as T;
}

export function subscribeToRoom(roomId: string, changed: () => void) {
  if (!supabase) return () => undefined;
  const channel = supabase
    .channel(`room-${roomId}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "game_cells" }, changed)
    .on("postgres_changes", { event: "*", schema: "public", table: "cell_rounds" }, changed)
    .subscribe();
  return () => {
    void supabase?.removeChannel(channel);
  };
}

export function randomRoomCode() {
  const symbols = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const random = new Uint8Array(6);
  crypto.getRandomValues(random);
  return Array.from(random, (value) => symbols[value % symbols.length]).join("");
}

export function randomSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export interface PlayerAssignment {
  user_id: string;
  cell: string;
  role: number;
}

export interface GameState {
  room: {
    code: string;
    state: string;
    phase: string;
    round: number;
    phaseEndsAt: string | null;
    serverNow: string;
    testMode: boolean;
    phaseDurations: GamePhaseDurations;
    oralQuestion: string | null;
  };
  me: { id: string; cellId: string | null; roleId: number | null };
  cell: {
    id: string;
    label: string;
    metrics: Record<string, number>;
    score_points: number;
    agreed_choice: string | null;
    current_result: {
      counts: Record<"A" | "B" | "C", number>;
      winner: "A" | "B" | "C" | null;
      agreed: "A" | "B" | "C" | null;
      disagreement: number;
      notice: string;
    } | null;
  } | null;
  members: Array<{ seat: number; connected: boolean }>;
  rounds: Array<{
    round_number: number;
    agreed_choice: string | null;
    counts: Record<"A" | "B" | "C", number>;
    winner: "A" | "B" | "C" | null;
    metrics: Record<string, number>;
    notice: string;
  }>;
  myVote: { choice: "A" | "B" | "C"; reflection: string } | null;
  hasVoted: boolean;
}

export interface HostState {
  room: {
    code: string;
    state: string;
    phase: string;
    round: number;
    phaseEndsAt: string | null;
    serverNow: string;
    testMode: boolean;
    canDelete: boolean;
  };
  players: Array<{
    id: string;
    cellId: string | null;
    role: number | null;
    connected: boolean;
    hasVoted: boolean;
  }>;
  cells: Array<{
    id: string;
    label: string;
    metrics: Record<string, number>;
    agreed: string | null;
    result: {
      counts: Record<"A" | "B" | "C", number>;
      winner: "A" | "B" | "C" | null;
      agreed: "A" | "B" | "C" | null;
      disagreement: number;
      notice: string;
    } | null;
    question: string | null;
    rounds: GameState["rounds"];
  }>;
  reflections: Array<{ cell: string; text: string }>;
}
