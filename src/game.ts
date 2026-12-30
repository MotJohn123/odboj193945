import type { Round } from "./types";

export type ChoiceId = "A" | "B" | "C";
export type MetricName = "Utajení" | "Spojení" | "Morálka" | "Bezpečí";
export type Metrics = Record<MetricName, number>;

export interface RoundPhaseDurations {
  reading: number;
  discussion: number;
  voting: number;
  result: number;
}

export interface GamePhaseDurations {
  intro: number;
  round1: RoundPhaseDurations;
  round: RoundPhaseDurations;
  epilogue: number;
  closing: number;
}

export const defaultPhaseDurations: GamePhaseDurations = {
  intro: 180,
  round1: { reading: 60, discussion: 120, voting: 60, result: 60 },
  round: { reading: 60, discussion: 150, voting: 60, result: 90 },
  epilogue: 180,
  closing: 240,
};

export interface Vote {
  playerId: string;
  choice: ChoiceId;
  label: string;
  reflection?: string;
}

export interface RoundResult {
  winner: ChoiceId | null;
  counts: Record<ChoiceId, number>;
  metrics: Metrics;
  disagreement: number;
  notice: string;
}

export const initialMetrics: Metrics = {
  Utajení: 5,
  Spojení: 5,
  Morálka: 5,
  Bezpečí: 5,
};

const metricKeys: Record<string, MetricName> = {
  Utajení: "Utajení",
  Spojení: "Spojení",
  Morálka: "Morálka",
  Bezpečí: "Bezpečí",
};

export function clampMetric(value: number): number {
  return Math.max(0, Math.min(10, value));
}

export function applyEffects(metrics: Metrics, effects: string): Metrics {
  const updated = { ...metrics };
  for (const change of effects.split(",")) {
    const match = change.trim().match(/^(Utajení|Spojení|Morálka|Bezpečí(?: civilistů)?)\s*([+−-])\s*(\d+)$/);
    if (!match) throw new Error(`Neplatná změna ukazatele: ${change.trim()}`);
    const key = metricKeys[match[1].replace(" civilistů", "")];
    if (!key) continue;
    const amount = Number(match[3]) * (match[2] === "+" ? 1 : -1);
    updated[key] = clampMetric(updated[key] + amount);
  }
  return updated;
}

export function resolveRound(
  round: Round,
  metrics: Metrics,
  votes: Vote[],
  agreedChoice: ChoiceId,
): RoundResult {
  const counts: Record<ChoiceId, number> = { A: 0, B: 0, C: 0 };
  for (const vote of votes) counts[vote.choice] += 1;
  const max = Math.max(counts.A, counts.B, counts.C);
  const winners = (["A", "B", "C"] as const).filter((choice) => counts[choice] === max && max > 0);

  if (winners.length !== 1) {
    return {
      winner: null,
      counts,
      metrics: {
        ...metrics,
        Morálka: clampMetric(metrics.Morálka - 1),
        Spojení: clampMetric(metrics.Spojení - 1),
      },
      disagreement: votes.filter((vote) => vote.choice !== agreedChoice).length,
      notice: "Buňka se neshodla",
    };
  }

  const winner = winners[0];
  const chosen = round.choices.find((choice) => choice.id === winner);
  if (!chosen) throw new Error(`Chybí volba ${winner} v kole ${round.number}.`);
  const disagreement = votes.filter((vote) => vote.choice !== agreedChoice).length;
  return {
    winner,
    counts,
    metrics: applyEffects(metrics, chosen.effects),
    disagreement,
    notice: disagreement
      ? `${disagreement} hlasů šlo mimo domluvenou linii`
      : "",
  };
}

export function isValidVote(
  choice: ChoiceId,
  label: string,
  roundNumber: number,
  reflection: string,
): boolean {
  if (!["A", "B", "C"].includes(choice)) return false;
  if (!["Dohodnuté rozhodnutí s ostatními členy", "Vlastní rozhodnutí proti dohodnutému cíli."].includes(label)) return false;
  if (roundNumber === 3 && (!reflection.trim() || reflection.trim().length > 80)) return false;
  return true;
}

export function assignRoles(playerCount: number): number[] {
  if (playerCount !== 4 && playerCount !== 5) {
    throw new Error("Buňka musí mít přesně 4 nebo 5 hráčů.");
  }
  return playerCount === 4 ? [1, 2, 3, 4] : [1, 2, 3, 4, 5];
}

export function partitionIntoCells(playerCount: number): number[] | null {
  if (playerCount < 4) return null;
  const solve = (remaining: number): number[] | null => {
    if (remaining === 0) return [];
    for (const size of [5, 4]) {
      if (remaining >= size) {
        const rest = solve(remaining - size);
        if (rest) return [size, ...rest];
      }
    }
    return null;
  };
  return solve(playerCount);
}

export function targetForRole(roleId: number, roundNumber: number, targets: Array<{ role: number; choices: string[] }>): ChoiceId {
  const target = targets.find((row) => row.role === roleId)?.choices[roundNumber - 1];
  if (target !== "A" && target !== "B" && target !== "C") {
    throw new Error(`Chybí cílová volba pro roli ${roleId}, kolo ${roundNumber}.`);
  }
  return target;
}

export function getPhaseDurations(
  roundNumber: number,
  testMode: boolean,
  configured: GamePhaseDurations = defaultPhaseDurations,
): RoundPhaseDurations {
  const phases = roundNumber === 1 ? configured.round1 : configured.round;
  if (!testMode) return { ...phases };
  return {
    reading: Math.max(2, Math.round(phases.reading * 0.03)),
    discussion: Math.max(2, Math.round(phases.discussion * 0.03)),
    voting: Math.max(2, Math.round(phases.voting * 0.03)),
    result: Math.max(2, Math.round(phases.result * 0.03)),
  };
}
