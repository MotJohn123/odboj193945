export interface Role {
  id: number;
  title: string;
  first: { label: string; card: string; fateAfterRound3: string };
  second: { label: string; card: string };
  epilog: string;
}

export interface Choice {
  id: "A" | "B" | "C";
  text: string;
  effects: string;
}

export interface Round {
  number: number;
  title: string;
  publicSituation: string;
  secretInstructions: Record<number, string>;
  choices: Choice[];
  commentary: string;
  feedback: Record<number, Record<string, string>>;
}

export interface GameContent {
  source: string;
  roles: Role[];
  rounds: Round[];
  targets: Array<{ role: number; choices: string[] }>;
  endings: Array<{ score: string; title: string; text: string }>;
  generalRules: { labels: string[]; transitionText: string };
}
