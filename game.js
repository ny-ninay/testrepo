(() => {
  "use strict";

  /* ---------- constants ---------- */

  const SIZE = 640;
  const GRID = 21;
  const CELL = SIZE / GRID;
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const OVERSCAN = 20;
  const GOLD_TTL = 7000;
  const GOLD_CHANCE = 0.08; // chance for a new food to be golden
  const GOLD_MIN_GAP = 5; // regular apples required before another golden one
  const SHAKE_TIME = 320;
  const BEST_KEY = "neonSnake.best";
  const SOUND_KEY = "neonSnake.sound";

  const COLORS = {
    mint: "#5cf2c7",
    blue: "#37a2ff",
    pink: "#ff5d7a",
    gold: "#ffd75e",
  };

  const DIRECTIONS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };

  // Latin keys plus the same physical keys in the Russian layout.
  const KEY_DIRECTIONS = {
    arrowup: "up",
    arrowdown: "down",
    arrowleft: "left",
    arrowright: "right",
    w: "up",
    s: "down",
    a: "left",
    d: "right",
    ц: "up",
    ы: "down",
    ф: "left",
    в: "right",
  };

  /* ---------- DOM ---------- */

  const canvas = document.getElementById("board");
  const stage = document.getElementById("stage");
  const ctx = canvas && canvas.getContext("2d");
  const scoreEl = document.getElementById("score");
  const bestEl = document.getElementById("best");
  const overlay = document.getElementById("overlay");
  const overlayTitle = document.getElementById("overlayTitle");
  const overlayText = document.getElementById("overlayText");
  const playBtn = document.getElementById("playBtn");
  const soundBtn = document.getElementById("soundBtn");

  if (!canvas || !stage || !ctx || !scoreEl || !bestEl || !overlay ||
      !overlayTitle || !overlayText || !playBtn || !soundBtn) {
    return;
  }

  canvas.width = Math.round(SIZE * DPR);
  canvas.height = Math.round(SIZE * DPR);

  /* ---------- persistence ---------- */

  function readStore(key, fallback) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage can be unavailable on file:// — the game still works */
    }
  }

  const storedBest = Number.parseInt(readStore(BEST_KEY, "0"), 10);

  /* ---------- state ---------- */

  let state = "menu"; // menu | playing | paused | over
  let snake = [];
  let before = [];
  let dir = { x: DIRECTIONS.right.x, y: DIRECTIONS.right.y };
  let queue = [];
  let food = null;
  let sinceGold = 0; // foods spawned since the last golden apple
  let score = 0;
  let best = Number.isFinite(storedBest) && storedBest > 0 ? storedBest : 0;
  let soundOn = readStore(SOUND_KEY, "1") !== "0";
  let acc = 0;
  let lastTime = null;
  let particles = [];
  let shakeLeft = 0;
  let audioCtx = null;

  /* ---------- helpers ---------- */

  function cloneCells(cells) {
    return cells.map((cell) => ({ x: cell.x, y: cell.y }));
  }

  function tickDuration() {
    return Math.max(68, 150 - score * 3);
  }

  /* ---------- audio ---------- */

  function ensureAudio() {
    if (!soundOn) return null;
    try {
      if (!audioCtx) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) return null;
        audioCtx = new AudioCtor();
      }
      if (audioCtx.state === "suspended") {
        const resumed = audioCtx.resume();
        if (resumed && typeof resumed.catch === "function") {
          resumed.catch(() => {});
        }
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function beep(freq, duration, type = "sine", volume = 0.05, delay = 0) {
    if (!soundOn) return;
    try {
      const ac = ensureAudio();
      if (!ac) return;

      const start = ac.currentTime + delay;
      const osc = ac.createOscillator();
      const gain = ac.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(start);
      osc.stop(start + duration + 0.03);
    } catch {
      /* audio is best-effort */
    }
  }

  /* ---------- UI ---------- */

  function updateSoundButton() {
    soundBtn.textContent = soundOn ? "🔊" : "🔇";
    soundBtn.setAttribute("aria-pressed", String(soundOn));
    soundBtn.setAttribute("aria-label", soundOn ? "Выключить звук" : "Включить звук");
  }

  function showOverlay(title, text, button) {
    overlayTitle.textContent = title;
    overlayText.innerHTML = text;
    playBtn.textContent = button;
    overlay.classList.remove("hidden");
  }

  function hideOverlay() {
    overlay.classList.add("hidden");
  }

  /* ---------- food ---------- */

  function spawnFood(forceApple = false) {
    const occupied = new Set(snake.map((cell) => `${cell.x},${cell.y}`));
    const free = [];

    for (let y = 0; y < GRID; y++) {
      for (let x = 0; x < GRID; x++) {
        if (!occupied.has(`${x},${y}`)) free.push({ x, y });
      }
    }

    if (!free.length) {
      food = null;
      return;
    }

    const cell = free[Math.floor(Math.random() * free.length)];
    const isGold =
      !forceApple &&
      sinceGold >= GOLD_MIN_GAP &&
      Math.random() < GOLD_CHANCE;

    sinceGold = isGold ? 0 : sinceGold + 1;

    food = {
      x: cell.x,
      y: cell.y,
      type: isGold ? "gold" : "apple",
      ttl: isGold ? GOLD_TTL : 0,
    };
  }

  function updateFood(dt) {
    if (!food || food.type !== "gold") return;

    food.ttl -= dt;
    if (food.ttl <= 0) {
      // The golden apple turns into a regular one in place.
      food.type = "apple";
      food.ttl = 0;
    }
  }

  /* ---------- particles / shake ---------- */

  function spawnBurst(gridX, gridY, color, count = 18, power = 1) {
    const cx = gridX * CELL + CELL / 2;
    const cy = gridY * CELL + CELL / 2;

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = (40 + Math.random() * 150) * power;
      particles.push({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 1,
        decay: 1.4 + Math.random() * 1.6,
        size: 1.5 + Math.random() * 2.8,
        color,
      });
    }
  }

  function updateParticles(dt) {
    if (!particles.length) return;

    const seconds = dt / 1000;
    const drag = Math.pow(0.94, dt / 16.67);

    for (const particle of particles) {
      particle.x += particle.vx * seconds;
      particle.y += particle.vy * seconds;
      particle.vx *= drag;
      particle.vy *= drag;
      particle.life -= particle.decay * seconds;
    }

    particles = particles.filter((particle) => particle.life > 0);
  }

  function updateShake(dt) {
    if (shakeLeft > 0) shakeLeft = Math.max(0, shakeLeft - dt);
  }

  /* ---------- game rules ---------- */

  function resetGame(initialDir = DIRECTIONS.right) {
    const center = Math.floor(GRID / 2);
    const startDir = { x: initialDir.x, y: initialDir.y };

    snake = [];
    for (let i = 0; i < 4; i++) {
      snake.push({
        x: center - startDir.x * i,
        y: center - startDir.y * i,
      });
    }

    dir = startDir;
    before = cloneCells(snake);
    queue = [];
    score = 0;
    acc = 0;
    particles = [];
    shakeLeft = 0;
    food = null;
    sinceGold = 0;

    scoreEl.textContent = "0";
    bestEl.textContent = String(best);
    spawnFood(true); // the first apple is always a regular one
  }

  function startGame(initialDir = DIRECTIONS.right) {
    ensureAudio();
    resetGame(initialDir);
    state = "playing";
    acc = 0;
    lastTime = null;
    hideOverlay();
    beep(520, 0.12, "sine", 0.06);
  }

  function pauseGame() {
    if (state !== "playing") return;
    state = "paused";
    acc = 0;
    beep(360, 0.1, "sine", 0.05);
    showOverlay("Пауза", "Продолжайте, когда будете готовы.", "Продолжить");
  }

  function resumeGame() {
    if (state !== "paused") return;
    state = "playing";
    acc = 0;
    lastTime = null;
    hideOverlay();
    ensureAudio();
    beep(520, 0.08, "sine", 0.04);
  }

  function togglePause() {
    if (state === "playing") pauseGame();
    else if (state === "paused") resumeGame();
    else startGame();
  }

  function addScore(points) {
    score += points;
    scoreEl.textContent = String(score);

    if (score > best) {
      best = score;
      bestEl.textContent = String(best);
      writeStore(BEST_KEY, String(best));
    }
  }

  function eatFood() {
    if (!food) return;

    const { x, y, type } = food;
    const isGold = type === "gold";

    addScore(isGold ? 5 : 1);
    spawnBurst(
      x,
      y,
      isGold ? COLORS.gold : COLORS.pink,
      isGold ? 28 : 18,
      isGold ? 1.25 : 1
    );

    if (isGold) {
      beep(900, 0.1, "triangle", 0.07);
      beep(1220, 0.12, "triangle", 0.06, 0.08);
    } else {
      beep(640, 0.09, "triangle", 0.07);
    }

    spawnFood(false);
  }

  function die() {
    if (state !== "playing") return;

    state = "over";
    acc = 0;
    shakeLeft = SHAKE_TIME;

    spawnBurst(snake[0].x, snake[0].y, COLORS.pink, 26, 1.35);
    beep(300, 0.18, "sawtooth", 0.06);
    beep(180, 0.3, "sawtooth", 0.06, 0.14);

    try {
      // Avoid a console warning when there was no real user gesture yet.
      const active = navigator.userActivation
        ? navigator.userActivation.hasBeenActive
        : true;
      if (active && navigator.vibrate) navigator.vibrate(120);
    } catch {
      /* vibration is optional */
    }

    if (score > best) {
      best = score;
      bestEl.textContent = String(best);
      writeStore(BEST_KEY, String(best));
    }

    showOverlay(
      "Игра окончена",
      `Счёт: <b>${score}</b> · Рекорд: <b>${best}</b><br>Попробуйте ещё раз!`,
      "Ещё раз"
    );
  }

  function stepGame() {
    if (queue.length) dir = queue.shift();

    const head = snake[0];
    const nx = head.x + dir.x;
    const ny = head.y + dir.y;

    if (nx < 0 || ny < 0 || nx >= GRID || ny >= GRID) {
      die();
      return;
    }

    const growing = !!food && food.x === nx && food.y === ny;

    // When not growing, the old tail cell frees up on this same tick.
    const limit = growing ? snake.length : snake.length - 1;
    for (let i = 0; i < limit; i++) {
      if (snake[i].x === nx && snake[i].y === ny) {
        die();
        return;
      }
    }

    snake.unshift({ x: nx, y: ny });

    if (growing) {
      eatFood();
    } else {
      snake.pop();
    }
  }

  function queueTurn(directionName) {
    const next = DIRECTIONS[directionName];
    if (!next) return;

    const base = queue.length ? queue[queue.length - 1] : dir;
    if (next.x === base.x && next.y === base.y) return;
    if (next.x === -base.x && next.y === -base.y) return;
    if (queue.length >= 2) return;

    queue.push(next);
  }

  /* ---------- rendering ---------- */

  function snakePoints(t) {
    const points = [];
    const fallback = before.length ? before[before.length - 1] : null;

    for (let i = 0; i < snake.length; i++) {
      const cell = snake[i];
      // Segment i eases from the previous cell of the segment ahead of it
      // (the head reuses the old head). The fallback covers a grown tail.
      const source = (i === 0 ? before[0] : before[i - 1]) || fallback || cell;
      points.push({
        x: (source.x + (cell.x - source.x) * t) * CELL + CELL / 2,
        y: (source.y + (cell.y - source.y) * t) * CELL + CELL / 2,
      });
    }

    return points;
  }

  function drawBackground() {
    const gradient = ctx.createLinearGradient(0, 0, SIZE, SIZE);
    gradient.addColorStop(0, "#0a1524");
    gradient.addColorStop(0.55, "#070c16");
    gradient.addColorStop(1, "#04070d");
    ctx.fillStyle = gradient;
    ctx.fillRect(-OVERSCAN, -OVERSCAN, SIZE + OVERSCAN * 2, SIZE + OVERSCAN * 2);

    const glow = ctx.createRadialGradient(
      SIZE * 0.5,
      SIZE * 0.42,
      0,
      SIZE * 0.5,
      SIZE * 0.5,
      SIZE * 0.68
    );
    glow.addColorStop(0, "rgba(55, 162, 255, 0.10)");
    glow.addColorStop(0.55, "rgba(92, 242, 199, 0.035)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(-OVERSCAN, -OVERSCAN, SIZE + OVERSCAN * 2, SIZE + OVERSCAN * 2);
  }

  function drawGrid() {
    ctx.save();
    ctx.strokeStyle = "rgba(120, 255, 220, 0.05)";
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let i = 1; i < GRID; i++) {
      const offset = i * CELL;
      ctx.moveTo(offset, 0);
      ctx.lineTo(offset, SIZE);
      ctx.moveTo(0, offset);
      ctx.lineTo(SIZE, offset);
    }

    ctx.stroke();

    ctx.strokeStyle = "rgba(120, 255, 220, 0.12)";
    ctx.strokeRect(0.5, 0.5, SIZE - 1, SIZE - 1);
    ctx.restore();
  }

  function drawFood() {
    if (!food) return;

    const cx = food.x * CELL + CELL / 2;
    const cy = food.y * CELL + CELL / 2;
    const pulse = 1 + Math.sin(performance.now() / 260) * 0.07;
    const radius = CELL * 0.3 * pulse;
    const isGold = food.type === "gold";
    const color = isGold ? COLORS.gold : COLORS.pink;
    const highlight = isGold ? "#fff6cc" : "#ffd0da";

    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = isGold ? 24 : 18;

    const gradient = ctx.createRadialGradient(
      cx - radius * 0.32,
      cy - radius * 0.32,
      radius * 0.08,
      cx,
      cy,
      radius
    );
    gradient.addColorStop(0, "#ffffff");
    gradient.addColorStop(0.32, highlight);
    gradient.addColorStop(0.72, color);
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");

    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (!isGold) return;

    const fraction = Math.max(0, Math.min(1, food.ttl / GOLD_TTL));

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineWidth = 3;

    ctx.beginPath();
    ctx.arc(cx, cy, CELL * 0.45, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(255, 215, 94, 0.16)";
    ctx.stroke();

    if (fraction > 0) {
      ctx.beginPath();
      ctx.arc(
        cx,
        cy,
        CELL * 0.45,
        -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * fraction
      );
      ctx.strokeStyle = COLORS.gold;
      ctx.shadowColor = COLORS.gold;
      ctx.shadowBlur = 10;
      ctx.stroke();
    }

    ctx.restore();
  }

  function strokePolyline(points) {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);

    if (points.length === 1) {
      ctx.lineTo(points[0].x + 0.01, points[0].y);
    } else {
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
    }

    ctx.stroke();
  }

  function drawHead(point) {
    const radius = CELL * 0.4;

    ctx.save();
    ctx.shadowColor = "rgba(200, 255, 240, 0.9)";
    ctx.shadowBlur = 18;

    const gradient = ctx.createRadialGradient(
      point.x - radius * 0.32,
      point.y - radius * 0.32,
      radius * 0.1,
      point.x,
      point.y,
      radius
    );
    gradient.addColorStop(0, "#f2fffb");
    gradient.addColorStop(0.5, COLORS.mint);
    gradient.addColorStop(1, "#2cc9a2");

    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const perpX = -dir.y;
    const perpY = dir.x;
    const side = CELL * 0.15;
    const forward = CELL * 0.12;
    const eyeRadius = CELL * 0.075;

    ctx.fillStyle = "#04121a";
    for (let sign = -1; sign <= 1; sign += 2) {
      const eyeX = point.x + dir.x * forward + perpX * side * sign;
      const eyeY = point.y + dir.y * forward + perpY * side * sign;

      ctx.beginPath();
      ctx.arc(eyeX, eyeY, eyeRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawSnake(t) {
    if (!snake.length) return;

    const points = snakePoints(t);
    const head = points[0];
    const tail = points[points.length - 1];

    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    let endX = tail.x;
    let endY = tail.y;
    if (head.x === endX && head.y === endY) endX += 1;

    const gradient = ctx.createLinearGradient(head.x, head.y, endX, endY);
    gradient.addColorStop(0, COLORS.mint);
    gradient.addColorStop(1, COLORS.blue);

    ctx.shadowColor = "rgba(92, 242, 199, 0.55)";
    ctx.shadowBlur = 18;
    ctx.strokeStyle = gradient;
    ctx.lineWidth = CELL * 0.78;
    strokePolyline(points);

    // A thinner glossy highlight down the middle of the body.
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = CELL * 0.26;
    strokePolyline(points);
    ctx.restore();

    drawHead(head);
  }

  function drawParticles() {
    if (!particles.length) return;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    for (const particle of particles) {
      ctx.globalAlpha = Math.max(0, Math.min(1, particle.life));
      ctx.fillStyle = particle.color;
      ctx.beginPath();
      ctx.arc(
        particle.x,
        particle.y,
        particle.size * (0.35 + particle.life * 0.65),
        0,
        Math.PI * 2
      );
      ctx.fill();
    }

    ctx.restore();
  }

  function draw() {
    const t = state === "playing" ? Math.min(1, acc / tickDuration()) : 1;

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.save();

    if (shakeLeft > 0) {
      const strength = (shakeLeft / SHAKE_TIME) * 12;
      ctx.translate(
        (Math.random() * 2 - 1) * strength,
        (Math.random() * 2 - 1) * strength
      );
    }

    drawBackground();
    drawGrid();
    drawFood();
    drawSnake(t);
    drawParticles();
    ctx.restore();
  }

  /* ---------- main loop ---------- */

  function frame(now) {
    requestAnimationFrame(frame);

    if (lastTime === null) lastTime = now;
    let dt = now - lastTime;
    lastTime = now;
    dt = Math.min(100, Math.max(0, dt));

    if (state === "playing") {
      updateFood(dt);
      acc += dt;

      let steps = 0;
      while (state === "playing" && acc >= tickDuration() && steps < 4) {
        acc -= tickDuration();
        before = cloneCells(snake);
        stepGame();
        steps++;
      }
    }

    if (state !== "paused") {
      updateParticles(dt);
      updateShake(dt);
    }

    draw();
  }

  /* ---------- input ---------- */

  function handleDirection(directionName) {
    if (state === "playing") queueTurn(directionName);
  }

  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const key = event.key.toLowerCase();
    const directionName = KEY_DIRECTIONS[key];

    if (directionName) {
      event.preventDefault();
      ensureAudio();
      if (!event.repeat) handleDirection(directionName);
      return;
    }

    const isSpace = event.code === "Space" || key === " ";
    const isPause = isSpace || key === "p" || key === "з";

    if (isPause) {
      // Let a focused sound button handle its own Space activation.
      if (isSpace && event.target === soundBtn) return;
      event.preventDefault();
      ensureAudio();
      if (!event.repeat) togglePause();
      return;
    }

    if (key === "r" || key === "к") {
      event.preventDefault();
      ensureAudio();
      if (!event.repeat) startGame();
      return;
    }

    if (key === "m" || key === "ь") {
      event.preventDefault();
      if (!event.repeat) toggleSound();
    }
  });

  let touchStart = null;

  stage.addEventListener(
    "touchstart",
    (event) => {
      if (event.touches.length !== 1) {
        touchStart = null;
        return;
      }

      const touch = event.touches[0];
      touchStart = { x: touch.clientX, y: touch.clientY };
      ensureAudio();
    },
    { passive: true }
  );

  stage.addEventListener(
    "touchmove",
    (event) => {
      event.preventDefault();
    },
    { passive: false }
  );

  stage.addEventListener(
    "touchend",
    (event) => {
      if (!touchStart) return;

      const touch = event.changedTouches[0];
      const dx = touch.clientX - touchStart.x;
      const dy = touch.clientY - touchStart.y;
      touchStart = null;

      if (Math.hypot(dx, dy) < 24) return;

      const directionName =
        Math.abs(dx) > Math.abs(dy)
          ? dx > 0
            ? "right"
            : "left"
          : dy > 0
            ? "down"
            : "up";

      ensureAudio();

      if (state === "menu" || state === "over") {
        // Orient the fresh snake opposite to the swipe so the gesture holds.
        startGame(DIRECTIONS[directionName]);
      } else if (state === "playing") {
        queueTurn(directionName);
      }
    },
    { passive: true }
  );

  stage.addEventListener("touchcancel", () => {
    touchStart = null;
  });

  function toggleSound() {
    soundOn = !soundOn;
    writeStore(SOUND_KEY, soundOn ? "1" : "0");
    updateSoundButton();

    if (soundOn) {
      ensureAudio();
      beep(660, 0.08, "triangle", 0.05);
    }
  }

  playBtn.addEventListener("click", () => {
    if (state === "paused") resumeGame();
    else if (state === "menu" || state === "over") startGame();
  });

  soundBtn.addEventListener("click", toggleSound);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && state === "playing") pauseGame();
  });

  /* ---------- boot ---------- */

  updateSoundButton();
  bestEl.textContent = String(best);
  state = "menu";
  resetGame();
  showOverlay(
    "Neon Snake",
    "Стрелки / WASD или свайп по полю.<br>Собирайте яблоки и не врезайтесь.",
    "Играть"
  );

  draw();
  requestAnimationFrame(frame);
})();
