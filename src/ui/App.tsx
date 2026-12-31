import { useCallback, useEffect, useMemo, useState } from "react";
import {
  cloudReady,
  createRoomAsAdmin,
  hasSupabaseSession,
  privateContent,
  randomRoomCode,
  randomSecret,
  readApiResponse,
  requireSupabase,
  rpc,
  subscribeToRoom,
  type GameState,
  type HostState,
  type PlayerAssignment,
} from "../lib/backend";
import {
  assignRoles,
  defaultPhaseDurations,
  initialMetrics,
  partitionIntoCells,
  type ChoiceId,
  type GamePhaseDurations,
  type Metrics,
  type RoundPhaseDurations,
} from "../game";
import type { Round } from "../types";

interface PublicRound {
  number: number;
  title: string;
  image: string;
  publicSituation: string;
  choices: Array<Pick<Round["choices"][number], "id" | "text">>;
  commentary: string;
}

interface PlayerPrivate {
  role: {
    id: number;
    title: string;
    image: string;
    label: string;
    card: string;
    secretInfo: string;
    firstLabel: string;
    secondLabel: string | null;
    sourceNote: string;
  };
  secretInstruction: string;
  personalScore: number | null;
  personalFeedback: string;
  generationTransition: {
    fate: string;
    nextLabel: string;
    nextCard: string;
    nextImage: string;
    nextSecretInfo: string;
    sharedText: string;
  } | null;
  epilogue: {
    text: string;
    general: boolean;
    links: Array<{ label: string; url: string }>;
    label: string;
    endingText: string;
  } | null;
}

interface RoomCredentials {
  code: string;
  secret: string;
  id: string;
  testMode: boolean;
}

interface StudentCredentials {
  code: string;
  roomId: string;
}

const hostStorageKey = "odboj-host-room";
const studentStorageKey = "odboj-student-room";
const isAdminRoute = window.location.pathname.replace(/\/+$/, "") === "/admin";
const metricNames = ["Utajení", "Spojení", "Morálka", "Bezpečí"] as const;
const phaseNames: Record<string, string> = {
  setup: "Příprava",
  intro: "Start a role",
  reading: "Čtení situace",
  discussion: "Diskuze",
  voting: "Tajné hlasování",
  result: "Výsledek",
  epilogue: "Odkrytí a epilog",
  done: "Hotovo",
  paused: "Pauza",
};

function usePublicRounds() {
  const [rounds, setRounds] = useState<PublicRound[]>([]);
  useEffect(() => {
    fetch("/game-content.json")
      .then((response) => {
        if (!response.ok) throw new Error("Nepodařilo se načíst veřejný herní obsah.");
        return response.json();
      })
      .then((data: { rounds: PublicRound[] }) => setRounds(data.rounds))
      .catch(() => setRounds([]));
  }, []);
  return rounds;
}

function makeAutoAssignments(players: HostState["players"]): PlayerAssignment[] {
  const sizes = partitionIntoCells(players.length);
  if (!sizes) throw new Error("Počet připojených žáků nelze rozdělit do buněk po 4–5.");
  const assignments: PlayerAssignment[] = [];
  let offset = 0;
  sizes.forEach((size, cellIndex) => {
    const cell = `Buňka ${cellIndex + 1}`;
    const ids = assignRoles(size);
    for (let seat = 0; seat < size; seat += 1) {
      assignments.push({ user_id: players[offset + seat].id, cell, role: ids[seat] });
    }
    offset += size;
  });
  return assignments;
}

function remainingSeconds(endsAt: string | null, now: number) {
  if (!endsAt) return null;
  return Math.max(0, Math.ceil((new Date(endsAt).getTime() - now) / 1000));
}

function serverOffset(serverNow: string) {
  const parsed = Date.parse(serverNow);
  if (!Number.isFinite(parsed)) throw new Error("Server neposlal platný čas hry.");
  return parsed - Date.now();
}

function formatTime(seconds: number | null) {
  if (seconds === null) return "—";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function shortError(error: unknown) {
  return error instanceof Error ? error.message : "Operaci se nepodařilo dokončit.";
}

export function App() {
  const rounds = usePublicRounds();
  const [mode, setMode] = useState<"home" | "teacher" | "student">("home");
  const [adminStatus, setAdminStatus] = useState<"checking" | "locked" | "authorized">("checking");
  const [adminPassword, setAdminPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [student, setStudent] = useState<StudentCredentials | null>(null);
  const [joinCode, setJoinCode] = useState("");
  const [host, setHost] = useState<RoomCredentials | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [hostState, setHostState] = useState<HostState | null>(null);
  const [privateData, setPrivateData] = useState<PlayerPrivate | null>(null);
  const [draft, setDraft] = useState<PlayerAssignment[]>([]);
  const [testMode, setTestMode] = useState(false);
  const [phaseDurations, setPhaseDurations] = useState<GamePhaseDurations>(() => ({
    ...defaultPhaseDurations,
    round1: { ...defaultPhaseDurations.round1 },
    round: { ...defaultPhaseDurations.round },
  }));
  const [now, setNow] = useState(Date.now());
  const [serverTimeOffset, setServerTimeOffset] = useState(0);

  const loadStudent = useCallback(async () => {
    const state = await rpc<GameState>("get_game_state");
    setServerTimeOffset(serverOffset(state.room.serverNow));
    setGame(state);
    const response = await privateContent<PlayerPrivate | { pending: true }>(state.room.round);
    setPrivateData("pending" in response ? null : response);
    return state;
  }, []);

  const loadHost = useCallback(async (credentials = host) => {
    if (!credentials) return;
    const state = await rpc<HostState>("host_get_state", {
      p_code: credentials.code,
      p_secret: credentials.secret,
    });
    setServerTimeOffset(serverOffset(state.room.serverNow));
    setHostState(state);
    setDraft((current) => {
      if (current.length || !state.players.length || state.players.some((player) => !player.cellId || !player.role)) return current;
      const labelsById = new Map(state.cells.map((cell) => [cell.id, cell.label]));
      return state.players.map((player) => ({
        user_id: player.id,
        cell: labelsById.get(player.cellId!) ?? "",
        role: player.role!,
      }));
    });
    return state;
  }, [host]);

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      if (isAdminRoute) {
        try {
          const response = await fetch("/api/admin-session", { credentials: "same-origin" });
          const result = await readApiResponse<{ authenticated?: boolean }>(response);
          if (!active) return;
          if (result.authenticated) {
            setAdminStatus("authorized");
            setMode("teacher");
            const savedHost = sessionStorage.getItem(hostStorageKey);
            if (savedHost) {
              try {
                setHost(JSON.parse(savedHost) as RoomCredentials);
              } catch {
                sessionStorage.removeItem(hostStorageKey);
              }
            }
          } else {
            setAdminStatus("locked");
          }
        } catch (issue) {
          if (active) {
            setAdminStatus("locked");
            setError(shortError(issue));
          }
        }
        return;
      }

      const savedStudent = sessionStorage.getItem(studentStorageKey);
      if (savedStudent) {
        let previous: Partial<StudentCredentials>;
        try {
          previous = JSON.parse(savedStudent) as Partial<StudentCredentials>;
        } catch {
          sessionStorage.removeItem(studentStorageKey);
          return;
        }
        if (await hasSupabaseSession() && typeof previous.code === "string" && typeof previous.roomId === "string") {
          const credentials = { code: previous.code, roomId: previous.roomId };
          setStudent(credentials);
          sessionStorage.setItem(studentStorageKey, JSON.stringify(credentials));
          setMode("student");
        } else {
          sessionStorage.removeItem(studentStorageKey);
        }
      }
    };
    void restoreSession().catch((issue) => {
      if (active) setError(shortError(issue));
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (mode !== "student" || !student) return;
    let active = true;
    let refreshing = false;
    let timer = 0;
    let retryDelay = 5000;
    let lastPrivateKey = "";
    const refresh = async () => {
      if (!active || refreshing) return;
      refreshing = true;
      try {
        const state = await rpc<GameState>("get_game_state");
        if (!active) return;
        setServerTimeOffset(serverOffset(state.room.serverNow));
        setGame(state);
        const privateKey = `${state.room.round}:${state.room.phase}`;
        if (privateKey !== lastPrivateKey) {
          setPrivateData(null);
          const secrets = await privateContent<PlayerPrivate | { pending: true }>(state.room.round);
          if (active) {
            setPrivateData("pending" in secrets ? null : secrets);
            lastPrivateKey = privateKey;
          }
        }
        if (active) setError("");
        retryDelay = 5000;
      } catch (issue) {
        if (active) {
          setError(shortError(issue));
          retryDelay = Math.min(retryDelay * 2, 30000);
        }
      } finally {
        refreshing = false;
        if (active) timer = window.setTimeout(() => void refresh(), retryDelay);
      }
    };
    void refresh();
    let unsubscribe: (() => void) | undefined;
    if (student.roomId) unsubscribe = subscribeToRoom(student.roomId, () => {
      if (refreshing) return;
      window.clearTimeout(timer);
      void refresh();
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [mode, student, rounds.length]);

  useEffect(() => {
    if (mode !== "teacher" || !host) return;
    let active = true;
    const refresh = async () => {
      try {
        const state = await loadHost(host);
        if (active && state) setError("");
      } catch (issue) {
        if (active) setError(shortError(issue));
      }
    };
    void refresh();
    const poll = window.setInterval(() => void refresh(), 2000);
    return () => {
      active = false;
      window.clearInterval(poll);
    };
  }, [mode, host, loadHost]);

  const run = async (action: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (issue) {
      setError(shortError(issue));
    } finally {
      setBusy(false);
    }
  };

  const loginAdmin = (password: string) => run(async () => {
    const response = await fetch("/api/admin-session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const result = await readApiResponse<{ authenticated?: boolean }>(response);
    if (!result.authenticated) throw new Error("Učitelské přihlášení se nezdařilo.");
    setAdminStatus("authorized");
    setAdminPassword("");
    setMode("teacher");
  });

  const logoutAdmin = async () => {
    const response = await fetch("/api/admin-session", {
      method: "DELETE",
      credentials: "same-origin",
    });
    await readApiResponse<{ authenticated: boolean }>(response);
    sessionStorage.removeItem(hostStorageKey);
    setHost(null);
    setHostState(null);
    setAdminStatus("locked");
    setMode("home");
  };

  const createRoom = async (isTest: boolean) => run(async () => {
    const code = randomRoomCode();
    const secret = randomSecret();
    const created = await createRoomAsAdmin<{ id: string; code: string }>(code, secret, isTest, phaseDurations);
    const credentials = { id: created.id, code: created.code, secret, testMode: isTest };
    setHost(credentials);
    setHostState(null);
    setMode("teacher");
    sessionStorage.setItem(hostStorageKey, JSON.stringify(credentials));
  });

  const joinRoom = async (code: string) => run(async () => {
    await requireSupabase();
    const joined = await rpc<{ room_id: string; code: string }>("join_room", {
      p_code: code.trim().toUpperCase(),
    });
    const credentials = { code: joined.code, roomId: joined.room_id };
    setStudent(credentials);
    setMode("student");
    sessionStorage.setItem(studentStorageKey, JSON.stringify(credentials));
  });

  const updateAssignment = (userId: string, field: "cell" | "role", value: string) => {
    setDraft((current) => current.map((entry) => entry.user_id === userId
      ? { ...entry, [field]: field === "role" ? Number(value) : value }
      : entry));
  };

  const autoAssign = () => {
    if (!hostState) return;
    try {
      setDraft(makeAutoAssignments(hostState.players));
      setError("");
    } catch (issue) {
      setError(shortError(issue));
    }
  };

  const saveAssignments = async () => {
    if (!host) throw new Error("Chybí učitelská relace.");
    await rpc("host_assign_players", {
      p_code: host.code,
      p_secret: host.secret,
      p_assignments: draft,
    });
    await loadHost(host);
  };

  const hostAction = async (action: string, seconds = 0, question = "", cellLabel = "") => {
    if (!host) throw new Error("Chybí učitelská relace.");
    await rpc("host_action", {
      p_code: host.code,
      p_secret: host.secret,
      p_action: action,
      p_seconds: seconds,
      p_question: question,
      p_cell_label: cellLabel,
    });
    if (action === "delete") {
      sessionStorage.removeItem(hostStorageKey);
      setHost(null);
      setHostState(null);
      setMode("home");
      return;
    }
    await loadHost(host);
  };

  if (mode === "teacher" && host) {
    return (
      <main className="shell">
        <Header />
        {error && <ErrorBanner message={error} />}
        {hostState
          ? <TeacherDashboard
              room={host}
              state={hostState}
              serverTimeOffset={serverTimeOffset}
              busy={busy}
              draft={draft}
              onAutoAssign={autoAssign}
              onUpdateAssignment={updateAssignment}
              onSaveAssignments={() => run(saveAssignments)}
              onStart={() => run(async () => {
                if (!host.testMode) {
                  await rpc("host_assign_players", {
                    p_code: host.code,
                    p_secret: host.secret,
                    p_assignments: draft,
                  });
                }
                await rpc("host_start", { p_code: host.code, p_secret: host.secret });
                await loadHost(host);
              })}
              onAction={(action, seconds, question, cell) => run(() => hostAction(action, seconds, question, cell))}
              onSeedTest={(count) => run(async () => {
                await rpc("host_seed_test_cell", {
                  p_code: host.code,
                  p_secret: host.secret,
                  p_player_count: count,
                });
                await loadHost(host);
              })}
              onExit={() => {
                void run(logoutAdmin);
              }}
            />
          : <LoadingPanel message="Načítám učitelskou místnost…" />}
      </main>
    );
  }

  if (mode === "student" && student) {
    return (
      <main className="shell">
        <Header />
        {error && <ErrorBanner message={error} />}
        {!game
          ? <LoadingPanel message="Obnovuji roli a stav hry ze serveru…" />
          : <PlayerScreen
              game={game}
              privateData={privateData}
              rounds={rounds}
              now={now}
              serverTimeOffset={serverTimeOffset}
              busy={busy}
              onAgree={(choice) => run(async () => {
                await rpc("set_agreed_choice", { p_choice: choice });
                await loadStudent();
              })}
              onVote={(choice, reflection) => run(async () => {
                await rpc("submit_vote", {
                  p_choice: choice,
                  p_reflection: reflection,
                });
                await loadStudent();
              })}
              onExit={() => {
                sessionStorage.removeItem(studentStorageKey);
                setStudent(null);
                setGame(null);
                setPrivateData(null);
                setMode("home");
              }}
            />}
      </main>
    );
  }

  if (isAdminRoute) {
    if (adminStatus === "checking") {
      return <main className="shell"><Header /><LoadingPanel message="Ověřuji učitelské přihlášení…" /></main>;
    }
    if (adminStatus !== "authorized") {
      return (
        <main className="shell">
          <Header />
          {error && <ErrorBanner message={error} />}
          <section className="panel admin-login">
            <div className="eyebrow">Učitelská část · /admin</div>
            <h1>Učitelský přístup</h1>
            <p>Vstup je určen pouze učiteli.</p>
            <form onSubmit={(event) => {
              event.preventDefault();
              void loginAdmin(adminPassword);
            }}>
              <label>Heslo
                <input
                  type="password"
                  value={adminPassword}
                  onChange={(event) => setAdminPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
              </label>
              <button className="button primary wide" disabled={busy}>
                {busy ? "Ověřuji…" : "Přihlásit"}
              </button>
            </form>
          </section>
          <a className="admin-back-link" href="/">Zpět na žákovskou stránku</a>
        </main>
      );
    }

    return (
      <main className="shell">
        <Header />
        {error && <ErrorBanner message={error} />}
        <section className="panel admin-create">
          <div className="screen-heading">
            <div><div className="eyebrow">Učitelská část</div><h1>Nová místnost</h1></div>
            <button className="button secondary" onClick={() => void run(logoutAdmin)}>Odhlásit</button>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={testMode} onChange={(event) => setTestMode(event.target.checked)} />
            <span><strong>Zkušební režim</strong><small>Zkrácené časy a simulovaní hráči; nepoužívat pro ostrou hodinu.</small></span>
          </label>
          <TimerSettings value={phaseDurations} onChange={setPhaseDurations} disabled={busy} />
          {!cloudReady && <div className="notice notice-warn">Aplikace není připojena k Supabase. Správce musí doplnit nastavení prostředí Vercelu.</div>}
          <button className="button primary wide" disabled={busy || !cloudReady} onClick={() => void createRoom(testMode)}>
            {busy ? "Zakládám…" : "Založit místnost"}
          </button>
        </section>
      </main>
    );
  }

  return (
    <main className="shell home-shell">
      <Header />
      {error && <ErrorBanner message={error} />}
      <section className="hero">
        <div className="eyebrow">Výuková hra · 1939–1945</div>
        <h1>Domácí odboj nebyl jeden hlas.</h1>
        <p>Společná rozhodnutí, tajné volby a skutečné osudy lidí v odboji.</p>
        <form className="join-code-form" onSubmit={(event) => {
          event.preventDefault();
          void joinRoom(joinCode);
        }}>
          <label htmlFor="room-code">Kód místnosti</label>
          <input
            id="room-code"
            value={joinCode}
            onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
            disabled={busy || !cloudReady}
            autoCapitalize="characters"
            autoComplete="off"
            maxLength={6}
            minLength={6}
            pattern="[A-Z0-9]{6}"
            placeholder="Zadej šestimístný kód"
            required
          />
          <p className="hint">Zadej kód a potvrď klávesou Enter.</p>
        </form>
        {!cloudReady && (
          <div className="notice notice-warn">
            Aplikace zatím není připojena k Supabase. Pro spuštění hry musí správce nejdřív provést nastavení podle návodu v README.
          </div>
        )}
      </section>
      <section className="home-foot">
        <span>6 kol</span><span>45 minut</span><span>Buňky po 4–5</span><span>Bez účtů a e-mailů</span>
      </section>
    </main>
  );
}

function Header() {
  return (
    <header className="topbar">
      <div className="brand-mark" aria-hidden="true">O</div>
      <div><strong>Odboj v buňce</strong><span>Výuková hra 1939–1945</span></div>
    </header>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return <div className="error-banner" role="alert">{message}</div>;
}

function LoadingPanel({ message }: { message: string }) {
  return <section className="panel loading-panel"><span className="loader" />{message}</section>;
}

function TimerSettings({
  value, onChange, disabled,
}: {
  value: GamePhaseDurations;
  onChange: (durations: GamePhaseDurations) => void;
  disabled: boolean;
}) {
  const phases: Array<{ key: keyof RoundPhaseDurations; label: string }> = [
    { key: "reading", label: "Čtení" },
    { key: "discussion", label: "Diskuze" },
    { key: "voting", label: "Tajné hlasování" },
    { key: "result", label: "Výsledek" },
  ];
  const changeRound = (round: "round1" | "round", phase: keyof RoundPhaseDurations, rawMinutes: string) => {
    const minutes = Number(rawMinutes);
    if (!Number.isFinite(minutes) || minutes < 0.5 || minutes > 60) return;
    onChange({
      ...value,
      [round]: { ...value[round], [phase]: Math.round(minutes * 60) },
    });
  };
  const minuteField = (label: string, seconds: number, update: (raw: string) => void) => (
    <TimerMinuteField key={label} label={label} seconds={seconds} onChange={update} disabled={disabled} />
  );
  const roundFields = (title: string, round: "round1" | "round") => (
    <fieldset className="timer-group" key={round}>
      <legend>{title}</legend>
      {phases.map(({ key, label }) => minuteField(
        label,
        value[round][key],
        (raw) => changeRound(round, key, raw),
      ))}
    </fieldset>
  );

  return (
    <section className="timer-settings" aria-label="Nastavení časů hry">
      <div>
        <h2>Časy fází</h2>
        <p className="hint">Nastav délky v minutách (po půl minutě). Ve zkušebním režimu se časy automaticky zkrátí.</p>
      </div>
      <div className="timer-settings-grid">
        <fieldset className="timer-group">
          <legend>Začátek</legend>
          {minuteField("Start a role", value.intro, (raw) => {
            const minutes = Number(raw);
            if (Number.isFinite(minutes) && minutes >= 0.5 && minutes <= 60) {
              onChange({ ...value, intro: Math.round(minutes * 60) });
            }
          })}
        </fieldset>
        {roundFields("1. kolo", "round1")}
        {roundFields("2.–6. kolo", "round")}
      </div>
    </section>
  );
}

function TimerMinuteField({
  label, seconds, onChange, disabled,
}: {
  label: string;
  seconds: number;
  onChange: (raw: string) => void;
  disabled: boolean;
}) {
  const [minutes, setMinutes] = useState(String(seconds / 60));
  useEffect(() => setMinutes(String(seconds / 60)), [seconds]);
  return (
    <label className="timer-setting">
      <span>{label}</span>
      <span className="timer-input-wrap">
        <input
          type="number"
          min="0.5"
          max="60"
          step="0.5"
          value={minutes}
          disabled={disabled}
          onChange={(event) => {
            setMinutes(event.target.value);
            onChange(event.target.value);
          }}
          onBlur={() => {
            const value = Number(minutes);
            if (!Number.isFinite(value) || value < 0.5 || value > 60) setMinutes(String(seconds / 60));
          }}
        />
        <small>min</small>
      </span>
    </label>
  );
}

function TeacherDashboard({
  room, state, serverTimeOffset, busy, draft, onAutoAssign, onUpdateAssignment, onSaveAssignments, onStart, onAction, onSeedTest, onExit,
}: {
  room: RoomCredentials;
  state: HostState;
  serverTimeOffset: number;
  busy: boolean;
  draft: PlayerAssignment[];
  onAutoAssign: () => void;
  onUpdateAssignment: (userId: string, field: "cell" | "role", value: string) => void;
  onSaveAssignments: () => void;
  onStart: () => void;
  onAction: (action: string, seconds?: number, question?: string, cellLabel?: string) => void;
  onSeedTest: (count: number) => void;
  onExit: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const cellOptions = [...new Set(draft.map((entry) => entry.cell))];
  const duration = remainingSeconds(state.room.phaseEndsAt, now + serverTimeOffset);
  const autoPossible = Boolean(partitionIntoCells(state.players.length));
  const cellErrors = useMemo(() => validateAssignments(draft), [draft]);

  return (
    <>
      <div className="screen-heading">
        <div><div className="eyebrow">Učitelská místnost</div><h1>Kód <span className="room-code">{room.code}</span></h1></div>
        <button className="button secondary" onClick={onExit}>Odhlásit</button>
      </div>
      {room.testMode && <div className="notice notice-warn">ZKUŠEBNÍ REŽIM · zkrácené časy a simulovaní hráči</div>}
      {state.room.state === "setup" ? (
        <section className="panel">
          <div className="section-title"><div><div className="eyebrow">Připojení třídy</div><h2>Čekající hráči <span className="count-pill">{state.players.length}</span></h2></div><button className="button secondary" onClick={() => void navigator.clipboard?.writeText(room.code)}>Kopírovat kód</button></div>
          {room.testMode ? (
            <div className="test-seed">
              <p>Vytvořte zkušební buňku se simulovanými hráči.</p>
              <div className="button-row">
                <button className="button secondary" disabled={busy || state.players.length > 0} onClick={() => onSeedTest(4)}>Simulovat 4 hráče</button>
                <button className="button secondary" disabled={busy || state.players.length > 0} onClick={() => onSeedTest(5)}>Simulovat 5 hráčů</button>
                <button className="button primary" disabled={busy || state.players.length === 0} onClick={onStart}>Spustit hru</button>
              </div>
            </div>
          ) : (
            <>
              {state.players.length === 0 && <p className="empty-state">Žáci se připojí pouze kódem {room.code}; seznam zůstává anonymní.</p>}
              <div className="button-row">
                <button className="button secondary" disabled={!autoPossible} onClick={onAutoAssign}>Automaticky rozdělit</button>
                <button className="button secondary" disabled={!draft.length} onClick={onSaveAssignments}>Uložit rozdělení</button>
                <button className="button primary" disabled={busy || !state.players.length || Boolean(cellErrors)} onClick={onStart}>Spustit hru</button>
              </div>
              {state.players.length > 0 && !autoPossible && <p className="notice notice-warn">Aktuální počet žáků nejde rozdělit do skupin po 4–5. Hru lze spustit po změně počtu hráčů.</p>}
              {state.players.length > 0 && cellErrors && <p className="hint">{cellErrors}</p>}
              {state.players.length > 0 && <div className="roster-table">
                <div className="roster-head"><span>Hráč</span><span>Buňka</span><span>Role</span><span>Stav</span></div>
                {state.players.map((player, index) => {
                  const assignment = draft.find((item) => item.user_id === player.id)
                    ?? { user_id: player.id, cell: "", role: 1 };
                  return (
                    <div className="roster-row" key={player.id}>
                      <strong>Hráč {index + 1}</strong>
                      <select value={assignment.cell} onChange={(event) => onUpdateAssignment(player.id, "cell", event.target.value)}>
                        <option value="">—</option>
                        {cellOptions.map((cell) => <option key={cell}>{cell}</option>)}
                      </select>
                      <select value={assignment.role} onChange={(event) => onUpdateAssignment(player.id, "role", event.target.value)}>
                        {[1,2,3,4,5].map((role) => <option value={role} key={role}>Role {role}</option>)}
                      </select>
                      <span className={player.connected ? "online" : "offline"}>{player.connected ? "Připojen/a" : "Odpojen/a"}</span>
                    </div>
                  );
                })}
              </div>}
              {state.players.length > 0 && <p className="hint">Přesun provedete změnou buňky. Buňka se 4 hráči nesmí mít roli 5.</p>}
            </>
          )}
        </section>
      ) : (
        <>
          <section className="panel phase-control">
            <div><div className="eyebrow">Právě probíhá · kolo {state.room.round || "—"}</div><h2>{phaseNames[state.room.phase] ?? state.room.phase}</h2></div>
            <div className="timer-large">{formatTime(duration)}</div>
            <div className="button-row">
              {state.room.state === "paused"
                ? <button className="button primary" onClick={() => onAction("resume")}>Pokračovat</button>
                : <button className="button secondary" onClick={() => onAction("pause")}>Pauza</button>}
              <button className="button secondary" onClick={() => onAction("extend", 30)}>+30 s</button>
              <button className="button primary" disabled={busy || state.room.state === "paused"} onClick={() => onAction("advance")}>Další fáze</button>
            </div>
          </section>
          <section className="cell-grid">
            {state.cells.map((cell) => {
              const members = state.players.filter((player) => player.cellId === cell.id);
              const unvoted = members.filter((player) => !player.hasVoted);
              return (
                <article className="panel cell-panel" key={cell.id}>
                  <div className="section-title"><div><div className="eyebrow">{cell.label}</div><h2>{members.length} hráčů</h2></div><span className="agreement-chip">{cell.agreed ? `Domluva ${cell.agreed}` : "Bez domluvy"}</span></div>
                  <MetricBars metrics={cell.metrics as Metrics} />
                  {state.room.phase === "voting" && <p className="voting-status">{unvoted.length} hráčů ještě nehlasovalo</p>}
                  <div className="live-roster">{members.map((player, index) => <div key={player.id}>
                    <span className={player.connected ? "online" : "offline"}>{player.connected ? "●" : "○"}</span>
                    <span>Hráč {index + 1}</span>
                    {state.room.phase === "voting" && <small>{player.hasVoted ? "hlas odeslán" : "čeká na hlas"}</small>}
                  </div>)}</div>
                  {cell.rounds.length > 0 && <TrustTable rounds={cell.rounds} />}
                  <OralQuestionForm label={cell.label} value={cell.question ?? ""} busy={busy} onSave={(question) => onAction("question", 0, question, cell.label)} />
                </article>
              );
            })}
          </section>
          {state.reflections.length > 0 && (
            <section className="panel">
              <div className="eyebrow">Kolo 3 · anonymní věty</div><h2>Proč pomoci, nebo odmítnout</h2>
              <div className="reflection-list">{state.reflections.map((entry, index) => <blockquote key={`${entry.cell}-${index}`}><span>{entry.cell}</span>{entry.text}</blockquote>)}</div>
            </section>
          )}
        </>
      )}
      {state.room.canDelete && (
        <section className="panel delete-panel">
          <h2>Smazat data místnosti</h2>
          <p>Po hodině od založení lze odstranit místnost, hráčské záznamy, hlasy i souhrny.</p>
          <button className="button danger" disabled={busy} onClick={() => onAction("delete")}>Smazat všechna data</button>
        </section>
      )}
      <div className="teacher-footer"><span>Server řídí čas a fázi; stránky lze obnovit bez ztráty role.</span></div>
    </>
  );
}

function validateAssignments(assignments: PlayerAssignment[]) {
  if (!assignments.length) return "Nejdřív automaticky rozděl nebo ručně přiřaď hráče.";
  if (assignments.some((entry) => !entry.cell)) return "Každý hráč musí být přiřazen do buňky.";
  const groups = new Map<string, PlayerAssignment[]>();
  for (const entry of assignments) groups.set(entry.cell, [...(groups.get(entry.cell) ?? []), entry]);
  for (const [cell, players] of groups) {
    if (players.length < 4 || players.length > 5) return `${cell} musí mít 4–5 hráčů.`;
    if (new Set(players.map((entry) => entry.role)).size !== players.length) return `${cell} má přiřazenou stejnou roli vícekrát.`;
    if (players.length === 4 && players.some((entry) => entry.role === 5)) return `${cell} má čtyři hráče, role 5 se nepoužívá.`;
  }
  return "";
}

function OralQuestionForm({ label, value, busy, onSave }: {
  label: string;
  value: string;
  busy: boolean;
  onSave: (question: string) => void;
}) {
  const [question, setQuestion] = useState(value);
  useEffect(() => setQuestion(value), [value]);
  return (
    <form className="oral-form" onSubmit={(event) => {
      event.preventDefault();
      if (question.trim()) onSave(question.trim());
    }}>
      <label>Ústní otázka pro {label}<input maxLength={500} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Zadá učitel" /></label>
      <button className="button small secondary" disabled={busy || !question.trim()}>Uložit</button>
    </form>
  );
}

function PlayerScreen({ game, privateData, rounds, now, serverTimeOffset, busy, onAgree, onVote, onExit }: {
  game: GameState;
  privateData: PlayerPrivate | null;
  rounds: PublicRound[];
  now: number;
  serverTimeOffset: number;
  busy: boolean;
  onAgree: (choice: ChoiceId) => void;
  onVote: (choice: ChoiceId, reflection: string) => void;
  onExit: () => void;
}) {
  const [choice, setChoice] = useState<ChoiceId | "">("");
  const [reflection, setReflection] = useState("");
  const [copied, setCopied] = useState(false);
  const round = rounds.find((entry) => entry.number === game.room.round);
  const seconds = remainingSeconds(game.room.phaseEndsAt, now + serverTimeOffset);
  const discussionTotal = game.room.round === 1
    ? game.room.phaseDurations.round1.discussion
    : game.room.phaseDurations.round.discussion;
  const discussionAlert = game.room.round > 1 && game.room.phase === "discussion"
    && seconds !== null && discussionTotal - seconds >= 120;

  useEffect(() => {
    setChoice("");
    setReflection("");
  }, [game.room.round, game.room.phase]);

  if (game.room.state === "setup") {
    return <section className="panel wait-panel"><div className="eyebrow">Místnost {game.room.code}</div><h1>Čekáme na učitele</h1><p>Jsi připojen/a do hry. Učitel právě rozděluje buňky a role.</p><PlayerRoster members={game.members} /></section>;
  }
  if (game.room.state === "paused") {
    return <section className="panel wait-panel"><div className="eyebrow">Hra pozastavena</div><h1>Počkej na pokyn učitele</h1><RoleCard data={privateData} /><PlayerRoster members={game.members} /></section>;
  }
  if (game.room.phase === "intro" || game.room.round === 0) {
    return (
      <section className="panel intro-screen">
        <div className="screen-heading"><div><div className="eyebrow">Místnost {game.room.code}</div><h1>Start a role</h1></div><Timer seconds={seconds} /></div>
        <RoleCard data={privateData} />
        {privateData?.role.secretInfo && <div className="private-box"><div className="private-label">Tajná informace</div><p>{privateData.role.secretInfo}</p></div>}
        <p className="hint">Veřejné informace přečti své buňce. Tajné informace a pokyny si nech pro sebe.</p>
        <PlayerRoster members={game.members} />
      </section>
    );
  }
  if (game.room.phase === "epilogue" || game.room.phase === "done") {
    return <FinalScreen game={game} privateData={privateData} copied={copied} onCopy={async () => {
      await navigator.clipboard.writeText(`Místnost ${game.room.code} · ${game.cell?.label ?? ""}`);
      setCopied(true);
    }} onExit={onExit} />;
  }
  if (!round || !privateData || !game.cell) {
    return <LoadingPanel message="Načítám hru a soukromou kartu…" />;
  }
  const locked = game.room.phase === "reading";
  const result = game.cell.current_result;
  return (
    <>
      <div className="player-head">
        <div><div className="eyebrow">{game.cell.label}</div><h1>Kolo {round.number}</h1></div>
        <div className="timer-box"><span>{phaseNames[game.room.phase] ?? game.room.phase}</span><Timer seconds={seconds} /></div>
      </div>
      {game.room.testMode && <div className="notice notice-warn">ZKUŠEBNÍ REŽIM</div>}
      {discussionAlert && <div className="timer-progress is-red" aria-label="Zbývá méně než 30 sekund" />}
      {!discussionAlert && game.room.phase === "discussion" && <div className="timer-progress" />}
      <section className="artifact-placeholder" aria-label={`Fotografie kola ${round.number}`}>
        <img className="round-photo" src={round.image} alt={`Fotografie ke kolu ${round.number}: ${round.title}`} />
      </section>
      <section className="panel">
        <div className="eyebrow">{round.title}</div>
        <h2>Veřejná situace</h2>
        <p className="story-text">{round.publicSituation}</p>
      </section>
      <section className="panel">
        <div className="eyebrow">Společné ukazatele buňky</div>
        <MetricBars metrics={game.cell.metrics as Metrics} />
      </section>
      <section className="private-box">
        <div className="private-label"><span className="lock-icon" aria-hidden="true">▣</span> Pouze pro tvé oči</div>
        <RoleCard data={privateData} compact />
        {privateData.role.secretInfo && <p><strong>Tajný cíl role:</strong> {privateData.role.secretInfo}</p>}
        <p><strong>Tajný pokyn kola:</strong> {privateData.secretInstruction}</p>
      </section>

      {game.room.phase === "discussion" && (
        <section className="panel">
          <div className="section-title"><div><div className="eyebrow">Diskuze</div><h2>Na čem se buňka domluvila?</h2></div><Timer seconds={seconds} alert={discussionAlert} /></div>
          <p>Domluvenou volbu může před zahájením hlasování zapsat kterýkoli člen.</p>
          <ChoiceList choices={round.choices} disabled={locked} selected={game.cell.agreed_choice as ChoiceId | null} onSelect={onAgree} compact />
          <PlayerRoster members={game.members} />
        </section>
      )}

      {game.room.phase === "voting" && (
        <section className="panel">
          <div className="eyebrow">Tajné hlasování</div>
          <h2>Vyber vlastní rozhodnutí</h2>
          <p className="hint">Domluvená volba buňky: <strong>{game.cell.agreed_choice ?? "nezapsána"}</strong>. Tvůj hlas uvidíš jen ty.</p>
          {choice && game.cell.agreed_choice && (
            <p className={choice === game.cell.agreed_choice ? "notice notice-success" : "notice notice-warn"}>
              {choice === game.cell.agreed_choice
                ? "Vybíráš domluvenou volbu buňky."
                : "Tato volba jde proti domluvě buňky."}
            </p>
          )}
          {game.hasVoted ? (
            <div className="notice notice-success">Hlas je uložen. Většina se počítá až po uzavření hlasování.</div>
          ) : (
            <form onSubmit={(event) => {
              event.preventDefault();
              if (choice) onVote(choice, reflection);
            }}>
              <ChoiceList choices={round.choices} disabled={false} selected={choice || null} onSelect={(value) => setChoice(value)} />
              {round.number === 3 && <label>Proč bys žádosti o úkryt vyhověl/a, nebo ji odmítl/a? <span className="char-count">{reflection.length}/80</span>
                <textarea maxLength={80} rows={3} value={reflection} onChange={(event) => setReflection(event.target.value)} required placeholder="Jedna věta, nejvýše 80 znaků" />
              </label>}
              <button className="button primary wide" disabled={busy || !game.cell.agreed_choice || !choice || (round.number === 3 && !reflection.trim())}>Odeslat tajný hlas</button>
            </form>
          )}
        </section>
      )}

      {game.room.phase === "result" && result && (
        <>
          <section className="panel result-panel">
            <div className="eyebrow">Anonymní výsledek buňky</div>
            <h2>{result.winner ? `Většina zvolila ${result.winner}` : "Buňka se neshodla"}</h2>
            {result.notice && <p className={result.notice === "Buňka se neshodla" ? "notice notice-warn" : "notice"}>{result.notice}</p>}
            <div className="vote-counts">{(["A", "B", "C"] as const).map((id) => <div key={id}><strong>{id}</strong><span>{result.counts[id]}</span><small>hlasů</small></div>)}</div>
            <MetricBars
              metrics={game.cell.metrics as Metrics}
              previousMetrics={game.rounds.find((entry) => entry.round_number === game.room.round - 1)?.metrics ?? initialMetrics}
            />
            <h3>Společný komentář</h3><p className="story-text">{round.commentary}</p>
            {privateData.personalFeedback && <div className="personal-feedback"><div className="eyebrow">Soukromá zpětná vazba</div><p>{privateData.personalFeedback}</p></div>}
          </section>
          {privateData.generationTransition && (
            <section className="panel transition-panel">
              <div className="eyebrow">Přechod na 2. generaci</div>
              {privateData.generationTransition.fate && <p><strong>Osud první generace:</strong> {privateData.generationTransition.fate}</p>}
              <img className="transition-role-photo" src={privateData.generationTransition.nextImage} alt={`Fotografie: ${privateData.generationTransition.nextLabel}`} />
              <h3>{privateData.generationTransition.nextLabel}</h3>
              <p>{privateData.generationTransition.nextCard}</p>
              {privateData.generationTransition.nextSecretInfo && <p><strong>Tajná informace nové role:</strong> {privateData.generationTransition.nextSecretInfo}</p>}
            </section>
          )}
        </>
      )}
      <div className="screen-foot"><span>Role a tajné hlasy jsou soukromé.</span><button className="text-button" onClick={onExit}>Odpojit se</button></div>
    </>
  );
}

function RoleCard({ data, compact = false }: { data: PlayerPrivate | null; compact?: boolean }) {
  if (!data) return <div className="role-card"><span>Role bude přidělena učitelem.</span></div>;
  return (
    <div className={`role-card${compact ? " compact" : ""}`}>
      {!compact && <img className="role-photo" src={data.role.image} alt={`Fotografie: ${data.role.label}`} />}
      <div className="role-card-top"><span className="role-badge">Role {data.role.id}</span><div><div className="eyebrow">{data.role.title}</div><h2>{data.role.label}</h2></div></div>
      <p><strong>Přečti buňce:</strong> {data.role.card}</p>
      {data.role.sourceNote && <p className="source-note">Pramen / obrázek: {data.role.sourceNote}</p>}
    </div>
  );
}

function PlayerRoster({ members }: { members: GameState["members"] }) {
  return <div className="member-list">{members.map((member) => <span key={member.seat} className={member.connected ? "member online" : "member offline"}><i />Hráč {member.seat}</span>)}</div>;
}

function Timer({ seconds, alert = false }: { seconds: number | null; alert?: boolean }) {
  return <span className={`timer${alert ? " timer-alert" : ""}`}>{formatTime(seconds)}</span>;
}

function ChoiceList({ choices, disabled, selected, onSelect, compact = false }: {
  choices: Array<Pick<Round["choices"][number], "id" | "text">>;
  disabled: boolean;
  selected: ChoiceId | null;
  onSelect: (choice: ChoiceId) => void;
  compact?: boolean;
}) {
  return (
    <div className={`choice-list${compact ? " compact" : ""}`}>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className={`choice-card${selected === choice.id ? " selected" : ""}`}
          disabled={disabled}
          onClick={() => onSelect(choice.id)}
        >
          <span className="choice-letter">{choice.id}</span>
          <span className="choice-copy">{choice.text}</span>
          {selected === choice.id && <span className="choice-mark">Vybráno</span>}
        </button>
      ))}
    </div>
  );
}

function MetricBars({ metrics, previousMetrics }: { metrics: Metrics; previousMetrics?: Partial<Metrics> }) {
  return (
    <div className="metric-list">
      {previousMetrics && <p className="metric-change-caption">Změna oproti předchozímu stavu</p>}
      {metricNames.map((name) => {
        const value = metrics[name] ?? 5;
        const change = previousMetrics ? value - (previousMetrics[name] ?? 5) : null;
        const level = value <= 3 ? "low" : value <= 6 ? "medium" : "high";
        const changeLabel = change === null ? null : change > 0 ? `+${change}` : change < 0 ? `−${Math.abs(change)}` : "0";
        const changeClass = change === null || change === 0 ? "is-steady" : change > 0 ? "is-up" : "is-down";
        return <div className={`metric-row${change === null ? "" : " has-delta"}`} key={name}>
          <span>{name === "Bezpečí" ? "Bezpečí civilistů" : name}</span>
          <div className={`metric-track is-${level}`} role="progressbar" aria-valuemin={0} aria-valuemax={10} aria-valuenow={value} aria-label={name}>
            <i style={{ width: `${value * 10}%` }} />
          </div>
          <strong>{value}/10</strong>
          {changeLabel !== null && <small className={`metric-delta ${changeClass}`} aria-label={`Změna oproti předchozímu stavu: ${changeLabel === "0" ? "beze změny" : changeLabel}`}>
            {changeLabel === "0" ? "±0" : changeLabel}
          </small>}
        </div>;
      })}
    </div>
  );
}

function TrustTable({ rounds }: { rounds: GameState["rounds"] }) {
  return (
    <div className="table-scroll">
      <table className="trust-table">
        <thead><tr><th>Kolo</th><th>Domluva</th><th>A</th><th>B</th><th>C</th></tr></thead>
        <tbody>{rounds.map((row) => <tr key={row.round_number}>
          <th>{row.round_number}</th><td>{row.agreed_choice ?? "—"}</td>
          <td>{row.counts.A}</td><td>{row.counts.B}</td><td>{row.counts.C}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}

function FinalScreen({ game, privateData, copied, onCopy, onExit }: {
  game: GameState;
  privateData: PlayerPrivate | null;
  copied: boolean;
  onCopy: () => void;
  onExit: () => void;
}) {
  const epilogueLinks = privateData?.epilogue?.links ?? [];
  return (
    <div className="final-page">
      <div className="player-head">
        <div><div className="eyebrow">{game.cell?.label}</div><h1>Odkrytí a epilog</h1></div>
      </div>
      <section className="panel">
        <div className="eyebrow">Veřejný souhrn buňky</div><h2>Tabulka důvěry</h2>
        <p>Domluvená volba a anonymní počty tajných hlasů v jednotlivých kolech.</p>
        <TrustTable rounds={game.rounds} />
      </section>
      <section className="panel account-of-history">
        <div className="eyebrow">Skutečné osudy postav</div><h2>Účet dějin</h2>
        {privateData?.epilogue?.general && <div className="notice notice-warn">Obecný epilog podle zdroje; nejde o individuální životopis archetypální postavy.</div>}
        {privateData?.role?.image && <img className="epilogue-role-photo" src={privateData.role.image} alt={`Fotografie: ${privateData.role.label}`} />}
        {privateData?.role?.firstLabel && <h3>{privateData.role.firstLabel}</h3>}
        {privateData?.role?.secondLabel && <h3>{privateData.role.secondLabel}</h3>}
        {privateData?.epilogue?.text && <p>{privateData.epilogue.text}</p>}
        {!privateData?.epilogue?.text && <p>Text osudu pro tuto roli není v návrhu uveden.</p>}
        {epilogueLinks.length > 0 && (
          <div className="epilogue-links" aria-label="Další zdroje">
            {epilogueLinks.map((link) => (
              <a className="button secondary" href={link.url} key={link.url} target="_blank" rel="noopener noreferrer">
                {link.label}
              </a>
            ))}
          </div>
        )}
      </section>
      {game.room.oralQuestion && <section className="panel oral-question"><div className="eyebrow">Otázka učitele pro buňku</div><h2>{game.room.oralQuestion}</h2></section>}
      <section className="panel metric-summary"><div className="eyebrow">Stav buňky na konci hry</div><MetricBars metrics={game.cell?.metrics as Metrics ?? { Utajení: 5, Spojení: 5, Morálka: 5, Bezpečí: 5 }} /></section>
      <section className="panel"><div className="eyebrow">Společné body buňky</div><h2>{game.cell?.score_points ?? 0} bodů</h2><p>Body se přičítají na začátku každého kola podle stavu ukazatelů.</p></section>
      <div className="button-row final-actions">
        <button className="button secondary" onClick={() => window.print()}>Tisk / uložit jako PDF</button>
        <button className="button secondary" onClick={() => void onCopy()}>{copied ? "Kód zkopírován" : "Zkopírovat kód místnosti"}</button>
        <button className="button primary" onClick={onExit}>Zpět na úvod</button>
      </div>
      {privateData?.epilogue?.label && (
        <section className="personal-ending">
          <div className="eyebrow">Osobní skóre linie · {privateData.personalScore}/6</div>
          <h2>{privateData.epilogue.label}</h2>
          <p>{privateData.epilogue.endingText}</p>
        </section>
      )}
    </div>
  );
}
