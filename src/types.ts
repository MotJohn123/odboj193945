export interface Role {
  id: number;
  title: string;
  first: { label: string; publicInfo: string; secretInfo: string; fateAfterRound3: string; image: string };
  second: { label: string; publicInfo: string; secretInfo: string; image: string };
  epilog: string;
  epilogueLinks: Array<{ label: string; url: string }>;
}

export interface Choice {
  id: "A" | "B" | "C";
  text: string;
}

export interface ChoiceWithEffects extends Choice {
  effects: string;
}

export interface Round {
  number: number;
  title: string;
  image: string;
  publicSituation: string;
  secretInstructions: Record<number, string>;
  choices: ChoiceWithEffects[];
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
