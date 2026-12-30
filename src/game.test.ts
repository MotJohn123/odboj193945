import { describe, expect, it } from "vitest";
import content from "../supabase/functions/_shared/content.json";
import {
  applyEffects,
  assignRoles,
  defaultPhaseDurations,
  initialMetrics,
  isValidVote,
  getPhaseDurations,
  partitionIntoCells,
  resolveRound,
  targetForRole,
} from "./game";
import type { Round } from "./types";

const sampleRound: Round = {
  number: 1,
  title: "Testovací kolo",
  publicSituation: "",
  secretInstructions: {},
  choices: [
    { id: "A", text: "A", effects: "Spojení +2, Morálka +1, Utajení −2" },
    { id: "B", text: "B", effects: "Utajení +1, Morálka +1, Spojení −1" },
    { id: "C", text: "C", effects: "Utajení +2, Bezpečí +1, Morálka −2, Spojení −1" },
  ],
  commentary: "",
  feedback: {},
};

describe("pravidla hry", () => {
  it("přidělí čtyři role bez role 5 a pět hráčů se všemi rolemi", () => {
    expect(assignRoles(4)).toEqual([1, 2, 3, 4]);
    expect(assignRoles(5)).toEqual([1, 2, 3, 4, 5]);
    expect(() => assignRoles(3)).toThrow();
    expect(() => assignRoles(6)).toThrow();
  });

  it("rozdělí pouze do čtveřic a pětic a odmítne neřešitelné počty", () => {
    expect(partitionIntoCells(9)).toEqual([5, 4]);
    expect(partitionIntoCells(10)).toEqual([5, 5]);
    expect(partitionIntoCells(11)).toBeNull();
    expect(partitionIntoCells(6)).toBeNull();
  });

  it("při remíze nevybere vítěze a změní pouze Morálku a Spojení", () => {
    const result = resolveRound(sampleRound, initialMetrics, [
      { playerId: "a", choice: "A", label: content.generalRules.labels[0] },
      { playerId: "b", choice: "B", label: content.generalRules.labels[0] },
      { playerId: "c", choice: "A", label: content.generalRules.labels[0] },
      { playerId: "d", choice: "B", label: content.generalRules.labels[0] },
    ], "A");
    expect(result.winner).toBeNull();
    expect(result.notice).toBe("Buňka se neshodla");
    expect(result.metrics).toEqual({ ...initialMetrics, Morálka: 4, Spojení: 4 });
    expect(result.counts).toEqual({ A: 2, B: 2, C: 0 });
  });

  it("ukazatele nepřekročí meze 0 a 10", () => {
    expect(applyEffects({
      Utajení: 1, Spojení: 9, Morálka: 10, Bezpečí: 0,
    }, "Spojení +2, Morálka +1, Utajení −2")).toEqual({
      Utajení: 0, Spojení: 10, Morálka: 10, Bezpečí: 0,
    });
    const result = resolveRound(sampleRound, {
      Utajení: 0, Spojení: 0, Morálka: 0, Bezpečí: 10,
    }, [{ playerId: "x", choice: "C", label: content.generalRules.labels[0] }], "C");
    expect(result.metrics).toEqual({ Utajení: 2, Spojení: 0, Morálka: 0, Bezpečí: 10 });
  });

  it("nepočítá chybějící hlas do většiny", () => {
    const votes = [
      { playerId: "a", choice: "B" as const, label: content.generalRules.labels[0] },
      { playerId: "b", choice: "B" as const, label: content.generalRules.labels[0] },
      { playerId: "c", choice: "A" as const, label: content.generalRules.labels[0] },
    ];
    const result = resolveRound(sampleRound, initialMetrics, votes, "B");
    expect(result.counts).toEqual({ A: 1, B: 2, C: 0 });
  });

  it("vyžaduje oba štítky a ve 3. kole větu do 80 znaků", () => {
    expect(isValidVote("A", content.generalRules.labels[0], 3, "Pomohl bych.")).toBe(true);
    expect(isValidVote("A", content.generalRules.labels[0], 3, "")).toBe(false);
    expect(isValidVote("A", content.generalRules.labels[1], 3, "x".repeat(81))).toBe(false);
    expect(isValidVote("B", "jiný štítek", 1, "")).toBe(false);
  });

  it("časování odpovídá 45 minutám a cíle osobních linií čte z tabulky", () => {
    const first = getPhaseDurations(1, false);
    const standard = getPhaseDurations(2, false);
    expect(Object.values(first).reduce((sum, duration) => sum + duration, 0)).toBe(300);
    expect(Object.values(standard).reduce((sum, duration) => sum + duration, 0)).toBe(360);
    expect(targetForRole(4, 3, content.targets)).toBe("A");
    const total = 180 + 300 + 5 * 360 + 180 + 240;
    expect(total).toBe(45 * 60);
  });

  it("použije nastavené časy fází a zkrátí je ve zkušebním režimu", () => {
    const configured = {
      ...defaultPhaseDurations,
      intro: 300,
      round1: { ...defaultPhaseDurations.round1, discussion: 180 },
      round: { ...defaultPhaseDurations.round, result: 120 },
    };
    expect(getPhaseDurations(1, false, configured).discussion).toBe(180);
    expect(getPhaseDurations(2, false, configured).result).toBe(120);
    expect(getPhaseDurations(1, true, configured).discussion).toBe(5);
  });

  it("ve zdroji je všech šest kol, pět rolí a úplná matice osobních cílů", () => {
    expect(content.rounds).toHaveLength(6);
    expect(content.roles).toHaveLength(5);
    expect(content.targets).toHaveLength(5);
    expect(content.rounds.every((round) => round.choices.length === 3)).toBe(true);
    expect(content.rounds.every((round) => Object.keys(round.secretInstructions).length === 5)).toBe(true);
  });
});
