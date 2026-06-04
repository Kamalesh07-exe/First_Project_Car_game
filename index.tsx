import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState, useCallback } from "react";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "ESP32 Racer — Hardware-Controlled Car Racing" },
      { name: "description", content: "A web-based racing game controlled by an ESP32 joystick over WebSockets, with keyboard fallback." },
      { property: "og:title", content: "ESP32 Racer" },
      { property: "og:description", content: "Real-time car racing controlled by ESP32 hardware via WebSocket." },
    ],
  }),
  component: Index,
});

// ----- Game constants -----
const GAME_W = 420;
const GAME_H = 640;
const ROAD_LEFT = 60;
const ROAD_RIGHT = GAME_W - 60;
const PLAYER_W = 44;
const PLAYER_H = 78;
const ENEMY_W = 44;
const ENEMY_H = 78;

type Screen = "welcome" | "playing" | "gameover";
type ConnStatus = "disconnected" | "connecting" | "connected";

type Enemy = { x: number; y: number; speed: number; color: string };
type Particle = { x: number; y: number; vx: number; vy: number; life: number; color: string };

interface Controls {
  x: number; // -1 .. 1
  accelerate: boolean;
  brake: boolean;
}

function Index() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [screen, setScreen] = useState<Screen>("welcome");
  const [showInstructions, setShowInstructions] = useState(false);
  const [esp32Url, setEsp32Url] = useState("ws://192.168.1.50:81");
  const [connStatus, setConnStatus] = useState<ConnStatus>("disconnected");
  const [stats, setStats] = useState({ score: 0, distance: 0, speed: 0, level: 1 });
  const [finalStats, setFinalStats] = useState({ score: 0, distance: 0, time: 0 });
  const [highScore, setHighScore] = useState(0);

  const controlsRef = useRef<Controls>({ x: 0, accelerate: false, brake: false });
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);
  const screenRef = useRef<Screen>("welcome");
  const pausedRef = useRef(false);

  useEffect(() => { screenRef.current = screen; }, [screen]);

  // Load high score
  useEffect(() => {
    const hs = Number(localStorage.getItem("esp32-racer-highscore") || 0);
    setHighScore(hs);
  }, []);

  // Keyboard fallback
  useEffect(() => {
    const keys = new Set<string>();
    const update = () => {
      let x = 0;
      if (keys.has("ArrowLeft") || keys.has("a")) x -= 1;
      if (keys.has("ArrowRight") || keys.has("d")) x += 1;
      controlsRef.current.x = x;
      controlsRef.current.accelerate = keys.has("ArrowUp") || keys.has("w") || keys.has(" ");
      controlsRef.current.brake = keys.has("ArrowDown") || keys.has("s");
    };
    const down = (e: KeyboardEvent) => { keys.add(e.key); update(); };
    const up = (e: KeyboardEvent) => { keys.delete(e.key); update(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, []);

  // WebSocket connect
  const connect = useCallback((url: string) => {
    try { wsRef.current?.close(); } catch {}
    if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
    setConnStatus("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      setConnStatus("disconnected");
      return;
    }
    wsRef.current = ws;
    ws.onopen = () => setConnStatus("connected");
    ws.onclose = () => {
      setConnStatus("disconnected");
      // auto-reconnect
      reconnectRef.current = window.setTimeout(() => connect(url), 2500);
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
    ws.onmessage = (evt) => {
      try {
        const d = JSON.parse(evt.data);
        // joystick raw 0..4095, center ~2048
        const raw = typeof d.x === "number" ? d.x : 2048;
        const norm = Math.max(-1, Math.min(1, (raw - 2048) / 1800));
        // deadzone
        controlsRef.current.x = Math.abs(norm) < 0.12 ? 0 : norm;
        controlsRef.current.accelerate = !!d.accelerate;
        controlsRef.current.brake = !!d.brake;
      } catch {}
    };
  }, []);

  const disconnect = () => {
    if (reconnectRef.current) window.clearTimeout(reconnectRef.current);
    reconnectRef.current = null;
    try { wsRef.current?.close(); } catch {}
    wsRef.current = null;
    setConnStatus("disconnected");
  };

  useEffect(() => () => disconnect(), []);

  // ----- Main game loop -----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;

    const state = {
      player: { x: GAME_W / 2 - PLAYER_W / 2, y: GAME_H - 120, vx: 0 },
      enemies: [] as Enemy[],
      particles: [] as Particle[],
      roadOffset: 0,
      speed: 4,
      distance: 0,
      score: 0,
      startTime: performance.now(),
      spawnCooldown: 0,
      flashTime: 0,
    };

    const resetGame = () => {
      state.player.x = GAME_W / 2 - PLAYER_W / 2;
      state.player.vx = 0;
      state.enemies = [];
      state.particles = [];
      state.speed = 4;
      state.distance = 0;
      state.score = 0;
      state.startTime = performance.now();
      state.spawnCooldown = 0;
      state.flashTime = 0;
    };

    (window as any).__resetRacer = resetGame;

    let raf = 0;
    let lastT = performance.now();
    const enemyColors = ["#ef4444", "#3b82f6", "#a855f7", "#eab308", "#06b6d4", "#ec4899"];

    const loop = (t: number) => {
      const dt = Math.min(50, t - lastT) / 16.6667;
      lastT = t;

      const playing = screenRef.current === "playing" && !pausedRef.current;

      if (playing) {
        const c = controlsRef.current;
        const level = Math.min(4, 1 + Math.floor(state.distance / 2000));
        const maxSpeed = 8 + level * 2.5;
        if (c.accelerate) state.speed = Math.min(maxSpeed, state.speed + 0.15 * dt);
        else if (c.brake) state.speed = Math.max(2, state.speed - 0.3 * dt);
        else state.speed = Math.max(4, state.speed - 0.03 * dt);

        // steering
        state.player.vx = c.x * 7;
        state.player.x += state.player.vx * dt;
        if (state.player.x < ROAD_LEFT) state.player.x = ROAD_LEFT;
        if (state.player.x > ROAD_RIGHT - PLAYER_W) state.player.x = ROAD_RIGHT - PLAYER_W;

        state.roadOffset = (state.roadOffset + state.speed * dt) % 80;
        state.distance += state.speed * dt;
        state.score += state.speed * dt * 0.5;

        // spawn enemies
        state.spawnCooldown -= dt;
        const spawnRate = Math.max(18, 60 - level * 10);
        if (state.spawnCooldown <= 0) {
          state.spawnCooldown = spawnRate + Math.random() * 30;
          const lanes = 3;
          const laneW = (ROAD_RIGHT - ROAD_LEFT) / lanes;
          const lane = Math.floor(Math.random() * lanes);
          state.enemies.push({
            x: ROAD_LEFT + lane * laneW + laneW / 2 - ENEMY_W / 2,
            y: -ENEMY_H - 20,
            speed: 2 + Math.random() * 2 + level * 0.5,
            color: enemyColors[Math.floor(Math.random() * enemyColors.length)],
          });
        }

        // update enemies
        for (const e of state.enemies) e.y += (state.speed + e.speed) * dt;
        state.enemies = state.enemies.filter(e => {
          if (e.y > GAME_H + 50) { state.score += 50; return false; }
          return true;
        });

        // collisions
        for (const e of state.enemies) {
          if (
            state.player.x < e.x + ENEMY_W - 6 &&
            state.player.x + PLAYER_W - 6 > e.x &&
            state.player.y < e.y + ENEMY_H - 6 &&
            state.player.y + PLAYER_H - 6 > e.y
          ) {
            // crash
            for (let i = 0; i < 30; i++) {
              state.particles.push({
                x: state.player.x + PLAYER_W / 2,
                y: state.player.y + PLAYER_H / 2,
                vx: (Math.random() - 0.5) * 8,
                vy: (Math.random() - 0.5) * 8,
                life: 1,
                color: ["#fbbf24", "#ef4444", "#f97316"][Math.floor(Math.random() * 3)],
              });
            }
            const time = Math.floor((performance.now() - state.startTime) / 1000);
            const finalScore = Math.floor(state.score);
            const finalDist = Math.floor(state.distance);
            setFinalStats({ score: finalScore, distance: finalDist, time });
            const prev = Number(localStorage.getItem("esp32-racer-highscore") || 0);
            if (finalScore > prev) {
              localStorage.setItem("esp32-racer-highscore", String(finalScore));
              setHighScore(finalScore);
            }
            screenRef.current = "gameover";
            setScreen("gameover");
            break;
          }
        }

        // update HUD periodically
        if (Math.floor(t / 100) % 1 === 0) {
          setStats({
            score: Math.floor(state.score),
            distance: Math.floor(state.distance),
            speed: Math.floor(state.speed * 20),
            level,
          });
        }
      }

      // particles always tick
      for (const p of state.particles) {
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 0.2 * dt; p.life -= 0.02 * dt;
      }
      state.particles = state.particles.filter(p => p.life > 0);

      // ----- render -----
      // grass
      ctx.fillStyle = "#1a3a2a";
      ctx.fillRect(0, 0, GAME_W, GAME_H);
      // grass texture stripes
      ctx.fillStyle = "#16321f";
      for (let i = 0; i < 8; i++) {
        const y = ((i * 90 + state.roadOffset * 2) % (GAME_H + 90)) - 90;
        ctx.fillRect(0, y, ROAD_LEFT, 45);
        ctx.fillRect(ROAD_RIGHT, y, GAME_W - ROAD_RIGHT, 45);
      }

      // road
      ctx.fillStyle = "#2a2a30";
      ctx.fillRect(ROAD_LEFT, 0, ROAD_RIGHT - ROAD_LEFT, GAME_H);

      // road edges
      ctx.fillStyle = "#fbbf24";
      ctx.fillRect(ROAD_LEFT - 6, 0, 4, GAME_H);
      ctx.fillRect(ROAD_RIGHT + 2, 0, 4, GAME_H);

      // lane dashes
      ctx.fillStyle = "#f5f5f5";
      const laneCount = 2;
      for (let l = 1; l <= laneCount; l++) {
        const x = ROAD_LEFT + ((ROAD_RIGHT - ROAD_LEFT) / (laneCount + 1)) * l - 3;
        for (let i = -1; i < GAME_H / 60 + 2; i++) {
          const y = i * 60 + state.roadOffset;
          ctx.fillRect(x, y, 6, 30);
        }
      }

      // enemies
      for (const e of state.enemies) drawCar(ctx, e.x, e.y, e.color);

      // player shadow
      ctx.fillStyle = "rgba(0,0,0,0.4)";
      ctx.beginPath();
      ctx.ellipse(state.player.x + PLAYER_W / 2, state.player.y + PLAYER_H + 4, PLAYER_W / 2, 6, 0, 0, Math.PI * 2);
      ctx.fill();

      drawCar(ctx, state.player.x, state.player.y, "#f97316", true);

      // particles
      for (const p of state.particles) {
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
      }
      ctx.globalAlpha = 1;

      // speed lines effect
      if (playing && state.speed > 8) {
        ctx.strokeStyle = "rgba(255,255,255,0.15)";
        ctx.lineWidth = 1;
        for (let i = 0; i < 6; i++) {
          const x = ROAD_LEFT + Math.random() * (ROAD_RIGHT - ROAD_LEFT);
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, 40);
          ctx.stroke();
        }
      }

      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  const startGame = () => {
    (window as any).__resetRacer?.();
    pausedRef.current = false;
    setScreen("playing");
  };

  const togglePause = () => { pausedRef.current = !pausedRef.current; };

  // Touch controls for mobile
  const touchSteer = (x: number) => { controlsRef.current.x = x; };

  const statusColor =
    connStatus === "connected" ? "bg-accent" : connStatus === "connecting" ? "bg-speed" : "bg-destructive";

  return (
    <main className="min-h-screen flex flex-col items-center justify-center p-4">
      <header className="sr-only"><h1>ESP32 Racer</h1></header>

      <div className="relative" style={{ width: GAME_W, maxWidth: "100%" }}>
        {/* Game frame */}
        <div className="relative rounded-2xl overflow-hidden border border-border bg-card shadow-[var(--shadow-card)]">
          <canvas
            ref={canvasRef}
            width={GAME_W}
            height={GAME_H}
            className="block w-full h-auto"
            style={{ aspectRatio: `${GAME_W}/${GAME_H}` }}
          />

          {/* HUD */}
          {screen === "playing" && (
            <div className="absolute inset-0 pointer-events-none">
              <div className="absolute top-3 left-3 right-3 flex justify-between text-xs font-mono">
                <div className="bg-card/80 backdrop-blur px-3 py-2 rounded-lg border border-border">
                  <div className="text-muted-foreground">SCORE</div>
                  <div className="text-lg font-bold text-foreground">{stats.score}</div>
                </div>
                <div className="bg-card/80 backdrop-blur px-3 py-2 rounded-lg border border-border text-center">
                  <div className="text-muted-foreground">LEVEL</div>
                  <div className="text-lg font-bold text-primary">{stats.level}</div>
                </div>
                <div className="bg-card/80 backdrop-blur px-3 py-2 rounded-lg border border-border text-right">
                  <div className="text-muted-foreground">DIST</div>
                  <div className="text-lg font-bold text-foreground">{stats.distance}m</div>
                </div>
              </div>
              <div className="absolute bottom-3 left-3 bg-card/80 backdrop-blur px-3 py-2 rounded-lg border border-border font-mono">
                <div className="text-xs text-muted-foreground">SPEED</div>
                <div className="text-2xl font-bold" style={{ color: "var(--color-speed)" }}>{stats.speed}</div>
                <div className="text-[10px] text-muted-foreground">km/h</div>
              </div>
              <button
                onClick={togglePause}
                className="pointer-events-auto absolute bottom-3 right-3 bg-card/80 backdrop-blur px-4 py-2 rounded-lg border border-border text-sm font-semibold hover:bg-secondary transition"
              >
                ⏸ Pause
              </button>
            </div>
          )}

          {/* Welcome */}
          {screen === "welcome" && (
            <div className="absolute inset-0 bg-background/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
              <div className="text-xs font-mono tracking-[0.3em] text-primary mb-2">ESP32 × WEBSOCKET</div>
              <h2 className="text-5xl font-black mb-3 bg-gradient-to-r from-primary to-speed bg-clip-text text-transparent" style={{ backgroundImage: "var(--gradient-primary)", WebkitBackgroundClip: "text", color: "transparent" }}>
                NEON<br/>RACER
              </h2>
              <p className="text-sm text-muted-foreground mb-6 max-w-xs">
                Dodge traffic, climb levels, and beat your high score using your ESP32 hardware controller.
              </p>
              <button
                onClick={startGame}
                className="w-full max-w-xs py-4 rounded-xl font-bold text-lg text-primary-foreground animate-pulse-glow transition hover:scale-[1.02]"
                style={{ background: "var(--gradient-primary)" }}
              >
                ▶ START RACE
              </button>
              <button
                onClick={() => setShowInstructions(s => !s)}
                className="mt-3 text-sm text-muted-foreground underline hover:text-foreground"
              >
                {showInstructions ? "Hide" : "Show"} instructions
              </button>
              {showInstructions && (
                <div className="mt-4 text-left text-xs bg-card border border-border rounded-lg p-4 max-w-xs space-y-2">
                  <p><strong className="text-primary">Joystick X</strong> — steer left/right</p>
                  <p><strong className="text-primary">Button 1</strong> — accelerate</p>
                  <p><strong className="text-primary">Button 2</strong> — brake</p>
                  <p className="text-muted-foreground pt-1 border-t border-border">Keyboard fallback: Arrows / WASD, Space = accelerate.</p>
                </div>
              )}
              <div className="mt-4 text-xs text-muted-foreground">
                High Score: <span className="text-speed font-bold">{highScore}</span>
              </div>
            </div>
          )}

          {/* Game over */}
          {screen === "gameover" && (
            <div className="absolute inset-0 bg-background/90 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
              <div className="text-xs font-mono tracking-[0.3em] text-destructive mb-2">CRASHED</div>
              <h2 className="text-4xl font-black mb-6 text-foreground">GAME OVER</h2>
              <div className="grid grid-cols-3 gap-3 w-full max-w-xs mb-6">
                <Stat label="SCORE" value={finalStats.score} />
                <Stat label="DIST" value={`${finalStats.distance}m`} />
                <Stat label="TIME" value={`${finalStats.time}s`} />
              </div>
              <div className="text-sm text-muted-foreground mb-6">
                High Score: <span className="text-speed font-bold">{highScore}</span>
                {finalStats.score >= highScore && finalStats.score > 0 && (
                  <span className="ml-2 text-accent font-bold">★ NEW!</span>
                )}
              </div>
              <button
                onClick={startGame}
                className="w-full max-w-xs py-4 rounded-xl font-bold text-lg text-primary-foreground transition hover:scale-[1.02]"
                style={{ background: "var(--gradient-primary)" }}
              >
                ↻ RESTART
              </button>
              <button
                onClick={() => setScreen("welcome")}
                className="mt-2 text-sm text-muted-foreground underline hover:text-foreground"
              >
                Back to menu
              </button>
            </div>
          )}
        </div>

        {/* ESP32 connection panel */}
        <div className="mt-4 bg-card border border-border rounded-xl p-4">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full ${statusColor} ${connStatus !== "disconnected" ? "animate-pulse" : ""}`} />
              <span className="text-sm font-mono uppercase tracking-wider">
                ESP32: {connStatus}
              </span>
            </div>
            <a
              href="/esp32/esp32_controller.ino"
              download
              className="text-xs text-primary hover:underline"
            >
              ⬇ Arduino code
            </a>
          </div>
          <div className="flex gap-2">
            <input
              value={esp32Url}
              onChange={(e) => setEsp32Url(e.target.value)}
              placeholder="ws://192.168.x.x:81"
              className="flex-1 bg-input border border-border rounded-md px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
            />
            {connStatus === "disconnected" ? (
              <button
                onClick={() => connect(esp32Url)}
                className="px-4 py-2 rounded-md bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90"
              >
                Connect
              </button>
            ) : (
              <button
                onClick={disconnect}
                className="px-4 py-2 rounded-md bg-secondary text-secondary-foreground text-sm font-semibold hover:opacity-90"
              >
                Disconnect
              </button>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground mt-2">
            No ESP32? Use keyboard: Arrows/WASD to steer, Space to accelerate.
          </p>
        </div>

        {/* Mobile touch controls */}
        <div className="mt-3 grid grid-cols-4 gap-2 md:hidden">
          <TouchBtn label="◀" onDown={() => touchSteer(-1)} onUp={() => touchSteer(0)} />
          <TouchBtn label="▶" onDown={() => touchSteer(1)} onUp={() => touchSteer(0)} />
          <TouchBtn label="GAS" accent onDown={() => (controlsRef.current.accelerate = true)} onUp={() => (controlsRef.current.accelerate = false)} />
          <TouchBtn label="BRK" onDown={() => (controlsRef.current.brake = true)} onUp={() => (controlsRef.current.brake = false)} />
        </div>
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="bg-secondary border border-border rounded-lg p-3">
      <div className="text-[10px] text-muted-foreground font-mono">{label}</div>
      <div className="text-xl font-bold text-foreground">{value}</div>
    </div>
  );
}

function TouchBtn({ label, onDown, onUp, accent }: { label: string; onDown: () => void; onUp: () => void; accent?: boolean }) {
  return (
    <button
      onTouchStart={(e) => { e.preventDefault(); onDown(); }}
      onTouchEnd={(e) => { e.preventDefault(); onUp(); }}
      onMouseDown={onDown}
      onMouseUp={onUp}
      onMouseLeave={onUp}
      className={`py-4 rounded-lg font-bold text-lg border border-border select-none ${accent ? "bg-primary text-primary-foreground" : "bg-card text-foreground"}`}
    >
      {label}
    </button>
  );
}

function drawCar(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, isPlayer = false) {
  // body
  ctx.fillStyle = color;
  roundRect(ctx, x, y, PLAYER_W, PLAYER_H, 8);
  ctx.fill();
  // windshield
  ctx.fillStyle = "rgba(20,20,40,0.85)";
  roundRect(ctx, x + 6, y + 14, PLAYER_W - 12, 18, 3);
  ctx.fill();
  // rear window
  roundRect(ctx, x + 6, y + PLAYER_H - 28, PLAYER_W - 12, 14, 3);
  ctx.fill();
  // headlights
  ctx.fillStyle = isPlayer ? "#fef3c7" : "#fecaca";
  ctx.fillRect(x + 4, y + 4, 8, 4);
  ctx.fillRect(x + PLAYER_W - 12, y + 4, 8, 4);
  // wheels
  ctx.fillStyle = "#0a0a0a";
  ctx.fillRect(x - 3, y + 12, 5, 16);
  ctx.fillRect(x + PLAYER_W - 2, y + 12, 5, 16);
  ctx.fillRect(x - 3, y + PLAYER_H - 28, 5, 16);
  ctx.fillRect(x + PLAYER_W - 2, y + PLAYER_H - 28, 5, 16);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
