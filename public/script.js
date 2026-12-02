// Constants
const MINE_DENSITY = 0.2;
const DEBOUNCE_DELAY = 600;
const CELL_FLAG = "&#9873;";
const CELL_MINE = "💣";
const MAX_COLS = 10;
const MAX_ROWS = 10;
const EXTRA_CELLS = 2; // Number of extra cells around the visible area

// Game State
let board = {};
// Cache of adjacent-mine counts, keyed the same way as `board`. Mine
// placement is deterministic per gameSeed and never changes once
// generated, so a cell's adjacent-mine count is safe to compute once
// and reuse instead of recalculating on every render (drag/resize/etc.
// call calculateAdjacentMines for every visible revealed cell each frame).
let adjacentMinesCache = {};
let offsetX = 0;
let offsetY = 0;
let currentZoom = 1;
let cellSize = calculateCellSize();
let startingPosition = null;
let lastRevealedPosition = { row: 0, col: 0 };

let score = 0;
let gameSeed = Math.random() * 10000;

const REGION_SIZE = 10;

let gameOver = false;
let isDragging = false;
let startDragX = 0;
let startDragY = 0;
let panX = 0;
let panY = 0;
let hasDragged = false;
let rafPending = false;
let isSubmitting = false;
let inputMode = "mine"; // "mine" or "flag" // Track submission state
let activeTouchCell = null;

// Debounced Functions
const debouncedSaveGameState = debounce(saveGameState, DEBOUNCE_DELAY);

// Event Listeners
document.addEventListener("keydown", handleKeyEvents);
window.addEventListener("resize", onResize);
document.addEventListener("DOMContentLoaded", onDOMContentLoaded);

// Initialize Firebase

const db = firebase.firestore();

firebase.auth().signInAnonymously().catch(console.error);

// --- Cross-device board sync (Google sign-in, shared games-7e2c4 project) ---
// Separate named app instance -- the default app above is this game's own
// infinisweeper-19103 project (anonymous auth + the public leaderboard),
// untouched. This is purely an optional identity layer: signed-out play
// keeps working exactly as before via the existing localStorage save.
const accountApp = firebase.initializeApp({
  apiKey: 'AIzaSyA_VXg8asalt0D9PItb7JjfDZZ16CZdBlw',
  authDomain: 'games-7e2c4.firebaseapp.com',
  projectId: 'games-7e2c4',
  storageBucket: 'games-7e2c4.firebasestorage.app',
  messagingSenderId: '672139906513',
  appId: '1:672139906513:web:b237739890977bdb1724f0',
}, 'games-7e2c4');
const accountAuth = accountApp.auth();
const accountDb = accountApp.firestore();
const googleProvider = new firebase.auth.GoogleAuthProvider();

let cloudSyncUser = null;

// Validate gamestate structure to ensure type safety after JSON parsing.
// Returns true if valid, false otherwise.
function _isValidGameState(state) {
  if (!state || typeof state !== 'object') return false;
  if (typeof state.board !== 'object' || !state.board) return false;
  if (typeof state.offsetX !== 'number' || typeof state.offsetY !== 'number') return false;
  if (state.startingPosition && typeof state.startingPosition !== 'object') return false;
  if (state.lastRevealedPosition && typeof state.lastRevealedPosition !== 'object') return false;
  if (typeof state.score !== 'number' || state.score < 0) return false;
  if (typeof state.gameOver !== 'boolean') return false;
  if (typeof state.gameSeed !== 'number') return false;
  return true;
}

async function pushGameStateToCloud() {
  if (!cloudSyncUser) return;
  const state = localStorage.getItem("minesweeperGameState");
  if (!state) return;
  try {
    await accountDb.collection('savedGames').doc(cloudSyncUser.uid).set({
      gameState: state,
      updatedAt: firebase.firestore.Timestamp.now(),
    });
  } catch (e) {
    console.warn('[cloud-save] push failed:', e);
  }
}
const debouncedPushGameStateToCloud = debounce(pushGameStateToCloud, DEBOUNCE_DELAY);

// Pulled once right after sign-in -- replaces whatever's currently on
// screen with the last board saved from ANY device, matching how signing
// in on the other Hackatoa games resumes your account rather than the
// browser you happen to be sitting at.
async function pullGameStateFromCloud() {
  if (!cloudSyncUser) return;
  try {
    const doc = await accountDb.collection('savedGames').doc(cloudSyncUser.uid).get();
    if (!doc.exists) return;
    const { gameState } = doc.data();
    if (!gameState) return;
    const parsed = JSON.parse(gameState);
    if (!_isValidGameState(parsed)) {
      console.warn('[cloud-save] pull failed: invalid gamestate structure');
      return;
    }
    localStorage.setItem("minesweeperGameState", gameState);
    board = parsed.board;
    offsetX = parsed.offsetX;
    offsetY = parsed.offsetY;
    startingPosition = parsed.startingPosition;
    lastRevealedPosition = parsed.lastRevealedPosition;
    score = parsed.score;
    gameOver = parsed.gameOver;
    gameSeed = parsed.gameSeed || Math.random() * 10000;
    updateBoardView();
    document.getElementById("score-overlay").textContent = `Score: ${score}`;
    showToast("Loaded your saved board from another device.");
  } catch (e) {
    console.warn('[cloud-save] pull failed:', e);
  }
}

function updateSignInButton() {
  const btn = document.getElementById('signin-btn');
  if (!btn) return;
  // Labels come from the (localized) page markup so /es/, /fr/, … keep their
  // translations; the English strings are only a fallback.
  if (btn.dataset.labelOut === undefined) {
    btn.dataset.labelOut = btn.textContent.trim() || 'Sign in';
    btn.dataset.titleOut = btn.title || 'Sign in with Google to sync your board across devices';
  }
  const pageText = (id, fallback) => {
    const el = document.getElementById(id);
    return (el && el.textContent.trim()) || fallback;
  };
  if (cloudSyncUser) {
    const name = cloudSyncUser.displayName || cloudSyncUser.email || '';
    btn.textContent = pageText('signin-label-in', 'Signed in');
    btn.title = pageText('signin-title-in', 'Signed in as {name} — your board syncs across devices. Click to sign out.').replace('{name}', name);
  } else {
    btn.textContent = btn.dataset.labelOut;
    btn.title = btn.dataset.titleOut;
  }
}

accountAuth.onAuthStateChanged(async (user) => {
  cloudSyncUser = user;
  updateSignInButton();
  if (user) await pullGameStateFromCloud();
});

window.toggleCloudSignIn = async function () {
  if (cloudSyncUser) {
    await accountAuth.signOut();
    return;
  }
  try {
    await accountAuth.signInWithPopup(googleProvider);
  } catch (e) {
    console.warn('[cloud-save] sign-in failed:', e);
    showToast('Sign-in failed or was cancelled.');
  }
};

// Function to calculate cell size
function calculateCellSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return Math.max(
    20,
    Math.min(width / MAX_COLS, height / MAX_ROWS) * currentZoom,
  );
}

// Main Functions
function createBoard() {
  const { rows, cols } = getViewportSize();
  const boardContainer = document.getElementById("board");
  boardContainer.innerHTML = "";
  boardContainer.style.gridTemplateColumns = `repeat(${cols}, ${cellSize}px)`;
  boardContainer.style.gridTemplateRows = `repeat(${rows}, ${cellSize}px)`;
  boardContainer.style.top = `-${EXTRA_CELLS * (cellSize + 1)}px`;
  boardContainer.style.left = `-${EXTRA_CELLS * (cellSize + 1)}px`;

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const row = offsetY + i - EXTRA_CELLS;
      const col = offsetX + j - EXTRA_CELLS;
      const cell = createCellElement(row, col);
      boardContainer.appendChild(cell);
    }
  }
}

function initializeBoard() {
  resetGameState();
  const { rows, cols } = getViewportSize();
  offsetX = Math.floor(-cols / 2);
  offsetY = Math.floor(-rows / 2);
  startingPosition = {
    row: Math.floor(rows / 2) + offsetY,
    col: Math.floor(cols / 2) + offsetX,
  };

  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const row = offsetY + i - EXTRA_CELLS;
      const col = offsetX + j - EXTRA_CELLS;
      if (!board[`${row},${col}`]) {
        board[`${row},${col}`] = createCell(row, col);
      }
    }
  }

  revealInitialZeros();
  updateBoardView();
  saveGameState();
}

function resetGameState() {
  cellSize = calculateCellSize();
  board = {};
  adjacentMinesCache = {};
  gameSeed = Math.random() * 10000;
  score = 0;
  gameOver = false;
  startingPosition = null;
  lastRevealedPosition = { row: 0, col: 0 };
  document.getElementById("score-overlay").textContent = `Score: ${score}`;
  document.getElementById("toast").style.display = "none";
}

function pseudoRandom(x, y) {
  // Optimized pseudo-random hash using integer arithmetic
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.floor(gameSeed * 1000000);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h >>> 0) / 4294967296.0;
}

function createCell(row, col) {
  const isMine = pseudoRandom(row, col) < MINE_DENSITY;
  return { isMine, isRevealed: false, isFlagged: false, isVisited: false };
}

function revealInitialZeros() {
  const { rows, cols } = getViewportSize();
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const row = offsetY + i - EXTRA_CELLS;
      const col = offsetX + j - EXTRA_CELLS;
      const key = `${row},${col}`;
      if (!board[key]) {
        board[key] = createCell(row, col);
      }
      if (
        !board[key].isMine &&
        !board[key].isRevealed &&
        calculateAdjacentMines(row, col) === 0
      ) {
        revealAdjacentZeros(row, col, true);
      }
    }
  }
}

function revealCell(row, col, directClick = true) {
  if (
    gameOver ||
    !board[`${row},${col}`] ||
    board[`${row},${col}`].isRevealed ||
    board[`${row},${col}`].isFlagged
  )
    return;

  const cell = document.getElementById(`cell_${row}_${col}`);
  if (cell) {
    board[`${row},${col}`].isRevealed = true;
    cell.classList.add("revealed");

    if (!board[`${row},${col}`].isMine) {
      if (directClick) {
        score += 1; // +1 point for every safely revealed space
        if (window.SFX) SFX.play("reveal");

        document.getElementById("score-overlay").textContent = `Score: ${score}`;
      }
    }

    if (board[`${row},${col}`].isMine) {
      cell.classList.add("mine");
      cell.innerHTML = CELL_MINE;
      gameOver = true;
      if (window.SFX) SFX.play("boom");
      showToast("Game Over! You hit a mine.");
    } else {
      const adjacentMines = calculateAdjacentMines(row, col);
      cell.innerHTML = adjacentMines > 0 ? adjacentMines : "";
      if (adjacentMines === 0) revealAdjacentZeros(row, col, false);
    }

    if (!startingPosition) startingPosition = { row, col };
    lastRevealedPosition = { row, col };

    saveGameState();
  }
}

function revealAdjacentZeros(row, col, isAutoDiscover = false) {
  const queue = [{ row, col }];
  const visited = new Set([`${row},${col}`]);
  const cellsToUpdate = [];

  while (queue.length > 0) {
    const { row, col } = queue.shift();
    const key = `${row},${col}`;
    if (!board[key]) {
      board[key] = createCell(row, col);
    }
    if (board[key].isMine || board[key].isRevealed) continue;

    board[key].isRevealed = true;
    if (!isAutoDiscover) { score += 1; }

    const adjacentMines = calculateAdjacentMines(row, col);
    cellsToUpdate.push({ row, col, adjacentMines });

    if (adjacentMines === 0) {
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const newRow = row + di;
          const newCol = col + dj;
          const newKey = `${newRow},${newCol}`;

          if ((di !== 0 || dj !== 0) && !visited.has(newKey)) {
            queue.push({ row: newRow, col: newCol });
            visited.add(newKey);
          }
        }
      }
    }
  }

  cellsToUpdate.forEach(({ row, col, adjacentMines }) => {
    const cell = document.getElementById(`cell_${row}_${col}`);
    if (cell) {
      cell.classList.add("revealed");
      cell.textContent = adjacentMines > 0 ? adjacentMines : "";
    }
  });

  document.getElementById("score-overlay").textContent = `Score: ${score}`;
}

function toggleFlag(row, col) {
  if (gameOver || !board[`${row},${col}`]) return;
  const cell = document.getElementById(`cell_${row}_${col}`);
  if (cell && !board[`${row},${col}`].isRevealed) {
    board[`${row},${col}`].isFlagged = !board[`${row},${col}`].isFlagged;
    if (window.SFX) SFX.play("flag");
    cell.innerHTML = board[`${row},${col}`].isFlagged ? CELL_FLAG : "";
    if (board[`${row},${col}`].isFlagged) {
      cell.classList.add("flagged");
    } else {
      cell.classList.remove("flagged");
    }
  }
  debouncedSaveGameState();
}

// Keyboard play: while the board itself has focus, the cell at the center
// of the viewport is the target (highlighted via .kbd-target). Panning keys
// slide the board under it; Space/Enter reveals it and F flags it.
function getKeyboardTarget() {
  const { rows, cols } = getViewportSize();
  return {
    row: offsetY + Math.floor(rows / 2) - EXTRA_CELLS,
    col: offsetX + Math.floor(cols / 2) - EXTRA_CELLS,
  };
}

function handleBoardActionKey(key) {
  const { row, col } = getKeyboardTarget();
  const keyId = `${row},${col}`;
  if (!board[keyId]) board[keyId] = createCell(row, col);
  if (key === "f") {
    toggleFlag(row, col);
  } else if (!board[keyId].isFlagged) {
    if (!startingPosition) startingPosition = { row, col };
    revealCell(row, col);
  }
}

// Keyboard zoom: + / = zooms in, - / _ zooms out (numpad too). Ignored while
// typing in a field or with Ctrl/Cmd/Alt held, so browser zoom (Ctrl +/-) and
// the username box keep working. Pure so it can be unit-tested in isolation.
function _zoomKeyDirection(event) {
  if (event.ctrlKey || event.metaKey || event.altKey) return 0;
  const t = event.target;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return 0;
  if (event.key === "+" || event.key === "=") return 1;
  if (event.key === "-" || event.key === "_") return -1;
  return 0;
}

function handleKeyEvents(event) {
  // Zoom stays available after game over, e.g. to frame the board for Export PNG.
  const zoomDir = _zoomKeyDirection(event);
  if (zoomDir) {
    event.preventDefault();
    if (zoomDir > 0) zoomIn();
    else zoomOut();
    return;
  }

  if (gameOver) return;

  const key = event.key;
  let moved = false;

  if (
    document.activeElement &&
    document.activeElement.id === "board" &&
    (key === " " || key === "Enter" || key === "f")
  ) {
    event.preventDefault();
    handleBoardActionKey(key);
    return;
  }

  switch (key) {
    case "ArrowUp":
    case "w":
      offsetY--;
      moved = true;
      break;
    case "ArrowDown":
    case "s":
      offsetY++;
      moved = true;
      break;
    case "ArrowLeft":
    case "a":
      offsetX--;
      moved = true;
      break;
    case "ArrowRight":
    case "d":
      offsetX++;
      moved = true;
      break;
    case "c":
      if (startingPosition) moveToCenter(startingPosition);
      break;
    case "l":
      moveToCenter(lastRevealedPosition);
      break;
  }

  if (moved) {
    revealInitialZeros();
    updateBoardView();
  }
}

function moveToCenter(position) {
  const { rows, cols } = getViewportSize();
  if (position) {
    offsetX = position.col - Math.floor(cols / 2) + EXTRA_CELLS;
    offsetY = position.row - Math.floor(rows / 2) + EXTRA_CELLS;
  }
  updateBoardView();
}

function incrementScore() {
  if (gameOver) return;
  score++;
  document.getElementById("score-overlay").textContent = `Score: ${score}`;
  debouncedSaveGameState();
}

function updateBoardView() {
  const { rows, cols } = getViewportSize();
  const boardContainer = document.getElementById("board");

  const expectedChildrenCount = rows * cols;
  const canReuse = boardContainer.children.length === expectedChildrenCount;

  if (!canReuse) {
    boardContainer.innerHTML = "";
    boardContainer.style.gridTemplateColumns = `repeat(${cols}, ${cellSize}px)`;
    boardContainer.style.gridTemplateRows = `repeat(${rows}, ${cellSize}px)`;
    boardContainer.style.top = `-${EXTRA_CELLS * (cellSize + 1)}px`;
    boardContainer.style.left = `-${EXTRA_CELLS * (cellSize + 1)}px`;
  }

  boardContainer.style.transform = `translate(${panX}px, ${panY}px)`;

  let childIndex = 0;
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const row = offsetY + i - EXTRA_CELLS;
      const col = offsetX + j - EXTRA_CELLS;

      if (canReuse) {
        const cell = boardContainer.children[childIndex++];
        updateCellElement(cell, row, col);
      } else {
        const cell = createCellElement(row, col);
        boardContainer.appendChild(cell);
      }
    }
  }
  // updateCellElement resets className, so re-mark the keyboard target.
  const target =
    boardContainer.children[Math.floor(rows / 2) * cols + Math.floor(cols / 2)];
  if (target) target.classList.add("kbd-target");
}

// Every cell that has ever been on screen lives in `board`, but an untouched
// cell is fully reproducible from gameSeed via createCell(). Only persist
// cells whose state differs from that default (revealed/flagged, or a mine
// layout that doesn't match the seed, e.g. legacy seedless saves), so the
// save stays proportional to what was played instead of to how far the
// player panned. Missing cells are regenerated lazily on load, as before.
function serializeBoard() {
  const saved = {};
  for (const key in board) {
    const cell = board[key];
    if (cell.isRevealed || cell.isFlagged || cell.isVisited) {
      saved[key] = cell;
      continue;
    }
    const comma = key.indexOf(",");
    const row = +key.slice(0, comma);
    const col = +key.slice(comma + 1);
    if (cell.isMine !== (pseudoRandom(row, col) < MINE_DENSITY)) saved[key] = cell;
  }
  return saved;
}

function saveGameState() {
  const gameState = {
    board: serializeBoard(),
    offsetX,
    offsetY,
    startingPosition,
    lastRevealedPosition,
    score,
    gameOver,
    gameSeed,
  };
  localStorage.setItem("minesweeperGameState", JSON.stringify(gameState));
  debouncedPushGameStateToCloud();
}

function loadGameState() {
  const savedState = localStorage.getItem("minesweeperGameState");
  if (savedState) {
    let gameState;
    try {
      gameState = JSON.parse(savedState);
    } catch (e) {
      console.error("Corrupted saved game state, resetting:", e);
      localStorage.removeItem("minesweeperGameState");
      return false;
    }
    if (!_isValidGameState(gameState)) {
      console.error("Invalid game state structure, resetting");
      localStorage.removeItem("minesweeperGameState");
      return false;
    }
    board = gameState.board;
    offsetX = gameState.offsetX;
    offsetY = gameState.offsetY;
    startingPosition = gameState.startingPosition;
    lastRevealedPosition = gameState.lastRevealedPosition;
    score = gameState.score;
    gameOver = gameState.gameOver;
    gameSeed = gameState.gameSeed || Math.random() * 10000;

    updateBoardView();
    document.getElementById("score-overlay").textContent = `Score: ${score}`;
    if (gameOver) showToast("Game Over! You hit a mine.");
    return true;
  }
  return false;
}

function getSaveGameState() {
  const state = localStorage.getItem("minesweeperGameState");
  if (!state) console.error("No saved game state found in localStorage");
  return state || null;
}

function getScore() {
  return score;
}

function getUsername() {
  return document.getElementById("username").value.trim();
}

// Personal best: the highest score this browser has reached, kept locally
// (never sent anywhere). Pure so it can be unit-tested in isolation.
const BEST_SCORE_KEY = "minesweeperBestScore";
function _nextBestScore(current, storedBest) {
  const prev = Number.isFinite(storedBest) && storedBest > 0 ? Math.floor(storedBest) : 0;
  return current > prev ? { best: current, isNew: true } : { best: prev, isNew: false };
}

function showBestScore(toast) {
  let stored = 0;
  try { stored = parseInt(localStorage.getItem(BEST_SCORE_KEY), 10); } catch (e) {}
  const { best, isNew } = _nextBestScore(score, stored);
  if (isNew) {
    try { localStorage.setItem(BEST_SCORE_KEY, String(best)); } catch (e) {}
  }
  if (best <= 0) return;
  const tplId = isNew ? "best-score-new-text" : "best-score-text";
  const tpl = document.getElementById(tplId);
  const fallback = isNew ? "New personal best: {best}!" : "Personal best: {best}";
  const line = document.createElement("div");
  line.className = "best-score" + (isNew ? " best-score-new" : "");
  line.textContent = (tpl ? tpl.textContent : fallback).replace("{best}", best);
  toast.appendChild(line);
}

// Share score: a button in the game-over toast that hands a short brag line
// to the native share sheet (mobile) or copies it to the clipboard. Text comes
// from the page's hidden template so it's localized. Pure helper for tests.
function _shareScoreText(template, score, url) {
  const t = template || "I revealed {score} safe cells in Infinisweeper — can you beat it? {url}";
  return t.replace("{score}", score).replace("{url}", url).trim();
}

function _tplText(id, fallback) {
  const el = document.getElementById(id);
  return el ? el.textContent : fallback;
}

function addShareScoreButton(toast) {
  if (score <= 0) return;
  const canonical = document.querySelector('link[rel="canonical"]');
  const url = canonical ? canonical.href : location.origin + "/";
  const text = _shareScoreText(_tplText("share-score-text", ""), score, url);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "share-score-btn";
  const label = _tplText("share-score-label", "Share score");
  btn.textContent = label;
  const flash = (msg) => {
    btn.textContent = msg;
    setTimeout(() => { btn.textContent = label; }, 2000);
  };
  btn.addEventListener("click", async () => {
    // Prefer the native share sheet on touch devices; desktop gets a copy.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ text }); return; } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      flash(_tplText("share-score-copied", "Copied!"));
    } catch (e) {
      window.prompt(label, text);
    }
  });
  toast.appendChild(btn);
}

// The cookie notice (#ck-notice) is pinned to the bottom of the viewport with a
// huge z-index, so it would cover the game-over toast and score form. While
// it's open, --ck-lift (used in styles.css) raises them above it; it resets
// once the notice is dismissed (the notice emits `cookie-consent` just before
// removing itself, hence the setTimeout).
function updateCookieNoticeLift() {
  const notice = document.getElementById("ck-notice");
  document.documentElement.style.setProperty(
    "--ck-lift",
    notice ? `${window.innerHeight - notice.getBoundingClientRect().top}px` : "0px",
  );
}
document.addEventListener("cookie-consent", () =>
  setTimeout(updateCookieNoticeLift, 0),
);
window.addEventListener("resize", updateCookieNoticeLift);

function showToast(message) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.style.display = "block";
  updateCookieNoticeLift();

  if (gameOver && message.includes("Game Over!")) {
    showBestScore(toast);
    addShareScoreButton(toast);
    document.getElementById("submit-score").style.display = "block";
    const usernameInput = document.getElementById("username");
    if (usernameInput) {
      const savedUsername = localStorage.getItem("minesweeperUsername");
      if (savedUsername) {
        usernameInput.value = savedUsername;
      }
    }
    const submitBtn = document.getElementById("submit-score-button");
    if (submitBtn) {
      submitBtn.addEventListener("click", submitScore);
    }
  }
}

function hideToast() {
  document.getElementById("toast").style.display = "none";
  document.getElementById("submit-score").style.display = "none";

  // reset submit-score div content in case it was changed by submitScore
  document.getElementById("submit-score").innerHTML = `
      <input type="text" id="username" placeholder="Enter your username" aria-label="Enter your username" />
      <button id="submit-score-button">Submit Score</button>
      <button id="export-png-btn-gameover" class="export-png-btn" onclick="exportMapPNG()">Export PNG</button>
  `;
}

// html2canvas (~200KB) is only needed for "Export PNG", so it's fetched on
// first use instead of as a render-blocking <script> in <head> on every load.
const HTML2CANVAS_SRC =
  "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js";
// Subresource Integrity: the browser refuses the script if the CDN copy changes.
const HTML2CANVAS_SRI =
  "sha512-BNaRQnYJYiPSqHHDb58B0yaPfCu+Wgds8Gp/gU33kqBtgNS4tSPHuGibyoeqMV/TJlSKda6FXzoEyYGjTe+vXA==";
let html2canvasPromise = null;

function loadHtml2Canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (!html2canvasPromise) {
    html2canvasPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = HTML2CANVAS_SRC;
      script.integrity = HTML2CANVAS_SRI;
      script.crossOrigin = "anonymous";
      script.onload = () => resolve(window.html2canvas);
      script.onerror = () => {
        html2canvasPromise = null; // allow a retry on the next click
        script.remove();
        reject(new Error("Failed to load html2canvas"));
      };
      document.head.appendChild(script);
    });
  }
  return html2canvasPromise;
}

async function exportMapPNG() {
  let minRow = Infinity,
    maxRow = -Infinity,
    minCol = Infinity,
    maxCol = -Infinity;
  const padding = 3;

  for (const key in board) {
    if (board[key].isRevealed || board[key].isFlagged) {
      const [r, c] = key.split(",").map(Number);
      if (r < minRow) minRow = r;
      if (r > maxRow) maxRow = r;
      if (c < minCol) minCol = c;
      if (c > maxCol) maxCol = c;
    }
  }

  if (minRow === Infinity) return; // Nothing played yet

  minRow -= padding;
  maxRow += padding;
  minCol -= padding;
  maxCol += padding;

  const rows = maxRow - minRow + 1;
  const cols = maxCol - minCol + 1;

  // Create a temporary off-screen container
  const tempContainer = document.createElement("div");
  tempContainer.style.position = "absolute";
  tempContainer.style.top = "-9999px";
  tempContainer.style.left = "-9999px";
  tempContainer.style.width = `${cols * (cellSize + 1)}px`;
  tempContainer.style.height = `${rows * (cellSize + 1)}px`;
  tempContainer.style.backgroundColor = "#3e2723";
  document.body.appendChild(tempContainer);

  for (let r = minRow; r <= maxRow; r++) {
    for (let c = minCol; c <= maxCol; c++) {
      let cellData = board[`${r},${c}`];
      if (!cellData) {
        cellData = createCell(r, c);
      }

      const cell = document.createElement("div");
      cell.classList.add("cell");
      cell.style.top = `${(r - minRow) * (cellSize + 1)}px`;
      cell.style.left = `${(c - minCol) * (cellSize + 1)}px`;
      cell.style.width = `${cellSize}px`;

      cell.style.height = `${cellSize}px`;

      // UI border for region
      if (c % REGION_SIZE === REGION_SIZE - 1 || c % REGION_SIZE === -1) {
        cell.classList.add("region-border-right");
      }
      if (r % REGION_SIZE === REGION_SIZE - 1 || r % REGION_SIZE === -1) {
        cell.classList.add("region-border-bottom");
      }

      cell.style.position = "absolute";
      tempContainer.appendChild(cell);

      if (cellData.isRevealed) {
        cell.classList.add("revealed");
        if (cellData.isMine) {
          cell.classList.add("mine");
          cell.innerHTML = CELL_MINE;
        } else {
          const adjacentMines = calculateAdjacentMines(r, c);
          cell.innerHTML = adjacentMines > 0 ? adjacentMines : "";
        }
      } else if (cellData.isFlagged) {
        cell.classList.add("flagged");
        cell.innerHTML = CELL_FLAG;
      }
    }
  }

  try {
    const html2canvas = await loadHtml2Canvas();
    const canvas = await html2canvas(tempContainer, {
      width: cols * (cellSize + 1),
      height: rows * (cellSize + 1),
    });

    const image = canvas.toDataURL("image/png");
    const link = document.createElement("a");
    link.href = image;
    link.download = `minesweeper-map-score-${score}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch (error) {
    console.error("Error exporting map:", error);
  } finally {
    document.body.removeChild(tempContainer);
  }
}

function restartGame() {
  // Guard an in-progress board against a stray click on the HUD Restart
  // button (it sits right next to Leaderboard). No prompt once the game is
  // over or before anything has been revealed. Text is localized in the page.
  if (!gameOver && score > 0) {
    const msg = document.getElementById("restart-confirm-text");
    if (!window.confirm(msg ? msg.textContent : "Restart? Your current board and score will be lost.")) return;
  }
  hideToast();
  localStorage.removeItem("minesweeperGameState");
  initializeBoard();
}

function getViewportSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const cols = Math.floor(width / cellSize) + EXTRA_CELLS * 2;
  const rows = Math.floor(height / cellSize) + EXTRA_CELLS * 2;
  return { rows, cols };
}

function isInBounds(row, col) {
  return board[`${row},${col}`] !== undefined;
}

function calculateAdjacentMines(row, col) {
  const key = `${row},${col}`;
  const cached = adjacentMinesCache[key];
  if (cached !== undefined) return cached;

  let adjacentMines = 0;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      if (di === 0 && dj === 0) continue;
      const neighborRow = row + di;
      const neighborCol = col + dj;
      const neighborKey = `${neighborRow},${neighborCol}`;
      if (!board[neighborKey]) {
        board[neighborKey] = createCell(neighborRow, neighborCol);
      }
      if (board[neighborKey].isMine) {
        adjacentMines++;
      }
    }
  }
  adjacentMinesCache[key] = adjacentMines;
  return adjacentMines;
}

// Text a cell shows for CELL_FLAG once parsed (U+2691), so it can be compared
// against textContent without going through innerHTML.
const CELL_FLAG_TEXT = "\u2691";

function updateCellElement(cell, row, col) {
  cell.id = `cell_${row}_${col}`;
  cell.dataset.row = row;
  cell.dataset.col = col;

  // This runs for every visible cell on every drag frame / key move, and most
  // cells keep the same size, class and content between frames (unrevealed
  // blanks, same-number neighbours). Only touch the DOM when something
  // actually changes: re-assigning innerHTML discards and re-parses the
  // cell's children, and every style/class write dirties style recalc.
  const size = `${cellSize}px`;
  if (cell.style.width !== size) cell.style.width = size;
  if (cell.style.height !== size) cell.style.height = size;

  const key = `${row},${col}`;
  let cellData = board[key];
  if (!cellData) cellData = board[key] = createCell(row, col);

  let className = "cell";
  let text = "";
  if (cellData.isRevealed) {
    if (cellData.isMine) {
      className = "cell revealed mine";
      text = CELL_MINE;
    } else {
      className = "cell revealed";
      const adjacentMines = calculateAdjacentMines(row, col);
      text = adjacentMines > 0 ? String(adjacentMines) : "";
    }
  } else if (cellData.isFlagged) {
    className = "cell flagged";
    text = CELL_FLAG_TEXT;
  }

  if (cell.className !== className) cell.className = className;
  if (cell.textContent !== text) cell.textContent = text;
}

function createCellElement(row, col) {
  const cell = document.createElement("div");
  updateCellElement(cell, row, col);
  return cell;
}

function handleCellClick(row, col) {
  lastRevealedPosition = { row, col };
  saveGameState();
  if (calculateAdjacentMines(row, col) === 0) {
    revealAdjacentZeros(row, col, false);
  } else {
    revealCell(row, col);
  }
  updateBoardView();
}

function handleCellRightClick(event, row, col) {
  event.preventDefault();
  toggleFlag(row, col);
}

// Name filter. Two tiers so ordinary names aren't rejected (Hello, Skillz,
// Classic, Passion...): unambiguous slurs/profanity match anywhere in the
// name; short words that live inside lots of innocent ones (ass, hell, kill,
// sex...) only match as a whole word. Leetspeak (h3ll, @ss) is folded first.
const _BAD_SUBSTRINGS = ["nigger","nigga","faggot","chink","tranny","kike","cunt","fuck","shit","bitch","whore","pussy","porn","retard","asshole","dickhead","hitler"];
const _BAD_WORDS = new Set(["ass","hell","damn","crap","sex","sexy","kill","murder","rape","naked","nude","dick","cock","slut","twat","piss","spic","bastard","nazi"]);
const _LEET = { "0":"o","1":"i","3":"e","4":"a","5":"s","7":"t","@":"a","$":"s","!":"i" };

function _cleanName(name) {
  if (!name) return "";
  // Collapse whitespace, strip non-printable characters, then trim/limit
  // length so the result always satisfies the firestore.rules name check
  // (printable ASCII, 1-40 chars, no leading/trailing space).
  return name
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

function _isBadName(name) {
  if (!name) return false;
  // Split camelCase ("HellBoy" -> "Hell Boy") before lowercasing
  const lower = name.toLowerCase();
  const fold = (str) => str.replace(/[013457@$!]/g, (c) => _LEET[c]);
  const folded = fold(lower);
  if (_BAD_SUBSTRINGS.some((w) => folded.replace(/[^a-z]/g, "").includes(w))) return true;
  // Whole-word check on the plain, leet-folded and camelCase-split forms
  // ("ass123", "h3ll", "HellBoy"; the unsplit form still catches "HeLL")
  const spaced = fold(name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
  const tokens = [lower, folded, spaced].flatMap((x) => x.split(/[^a-z]+/)).filter(Boolean);
  return tokens.some((t) => _BAD_WORDS.has(t) || (t.endsWith("s") && _BAD_WORDS.has(t.slice(0, -1))) || (t.endsWith("es") && _BAD_WORDS.has(t.slice(0, -2))));
}

async function submitScore() {
  if (isSubmitting) return;
  isSubmitting = true;

  const rawName = getUsername();
  const username = _cleanName(rawName);

  if (!username) {
    document.getElementById("submit-score").innerHTML = `<p style="color:#e57373;font-weight:bold;">Please enter a username.</p>
      <input type="text" id="username" placeholder="Enter your username" aria-label="Enter your username" />
      <button id="submit-score-button" onclick="submitScore()">Submit Score</button>`;
    document.getElementById("username").focus(); // re-render dropped focus
    isSubmitting = false;
    return;
  }

  if (_isBadName(username)) {
    document.getElementById("submit-score").innerHTML = `<p style="color:#e57373;font-weight:bold;">That name isn't allowed. Please choose another.</p>
      <input type="text" id="username" placeholder="Enter your username" aria-label="Enter your username" />
      <button id="submit-score-button" onclick="submitScore()">Submit Score</button>`;
    document.getElementById("username").focus(); // re-render dropped focus
    isSubmitting = false;
    return;
  }

  localStorage.setItem("minesweeperUsername", username);

  const uid = firebase.auth().currentUser.uid;
  const gamestate = getSaveGameState();

  // Check for duplicate: same user submitting the exact same game
  let alreadyExists = false;
  try {
    const existing = await db.collection("leaderboard")
      .where("uid", "==", uid)
      .where("gamestate", "==", gamestate)
      .limit(1)
      .get();
    alreadyExists = !existing.empty;
  } catch (e) {
    console.warn("Duplicate check failed, proceeding:", e);
  }

  if (alreadyExists) {
    isSubmitting = false;
    document.getElementById("submit-score").innerHTML = `<p style="margin-bottom:10px;font-weight:bold;">This game was already submitted!</p>
      <button onclick="restartGame()">Restart</button>
      <button onclick="gotoLeaderboard()">View Leaderboard</button>`;
    return;
  }

  db.collection("leaderboard")
    .add({
      uid,
      name: username,
      score: getScore(),
      date: firebase.firestore.FieldValue.serverTimestamp(),
      gamestate,
    })
    .then(() => {
      isSubmitting = false;
      if (window.SFX) SFX.play("win");
      document.getElementById("submit-score").innerHTML = `<p style="margin-bottom:10px; font-weight:bold;">Score submitted successfully!</p>
        <button onclick="restartGame()">Restart</button>
        <button onclick="gotoLeaderboard()">View Leaderboard</button>`;
    })
    .catch((error) => {
      console.error("Error adding document: ", error);
      showToast("Failed to submit score.");
      isSubmitting = false;
    });
}

function gotoLeaderboard() {
  window.location.href = "/leaderboard";
}

// Debounce function
function debounce(func, delay) {
  let timeout;
  return function (...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func.apply(this, args), delay);
  };
}

// Handle window resize
function onResize() {
  cellSize = calculateCellSize();
  updateBoardView();
}

// Handle DOMContentLoaded event
function onDOMContentLoaded() {
  const gameLoaded = loadGameState();
  if (!gameLoaded) initializeBoard();

  // The help tooltip opens on hover/focus. WCAG 1.4.13: let Escape dismiss it
  // without moving the pointer or focus; it re-arms once both leave.
  const infoArea = document.querySelector(".info-area");
  if (infoArea) {
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") infoArea.classList.add("dismissed");
    });
    const rearm = () => {
      if (!infoArea.matches(":hover") && !infoArea.contains(document.activeElement)) {
        infoArea.classList.remove("dismissed");
      }
    };
    infoArea.addEventListener("mouseleave", rearm);
    infoArea.addEventListener("focusout", () => setTimeout(rearm, 0));
  }

  // Let Enter in the username field submit the score. Delegated on the
  // container because submitScore()/hideToast() re-render its innerHTML.
  document.getElementById("submit-score").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.id === "username") {
      e.preventDefault();
      submitScore();
    }
  });

  // Advertise the zoom shortcuts to assistive tech on the on-screen buttons.
  document.querySelectorAll("#zoom-controls button").forEach((btn, i) => {
    btn.setAttribute("aria-keyshortcuts", i === 0 ? "+" : "-");
  });

  const boardContainer = document.getElementById("board");
  boardContainer.addEventListener("click", (e) => {
    if (hasDragged) {
      return;
    }
    const cell = e.target.closest(".cell");
    if (cell) {
      const row = parseInt(cell.dataset.row);
      const col = parseInt(cell.dataset.col);

      if (inputMode === "flag") {
        toggleFlag(row, col);
      } else {
        if (!startingPosition) {
          startingPosition = { row, col };
        }
        if (!board[`${row},${col}`]) {
          board[`${row},${col}`] = createCell(row, col);
        }
        if (!board[`${row},${col}`].isFlagged) {
          revealCell(row, col);
        }
      }
    }
  });
  boardContainer.addEventListener("contextmenu", (e) => {
    e.preventDefault(); // Prevent default immediately
  });

  boardContainer.addEventListener("mouseup", (e) => {
    if (e.button === 2) {
      // Right click
      if (hasDragged) {
        return; // Ignore right-click action if it was a drag
      }
      const cell = e.target.closest(".cell");
      if (cell) {
        handleCellRightClick(
          e,
          parseInt(cell.dataset.row),
          parseInt(cell.dataset.col),
        );
      }
    }
  });

  // Drag logic
  boardContainer.addEventListener("mousedown", (e) => {
    if (e.button === 0 || e.button === 2) {
      // Left or Right click
      isDragging = true;
      hasDragged = false;
      startDragX = e.clientX;
      startDragY = e.clientY;
    }
  });

  let initialTouchX = 0;
  let initialTouchY = 0;

  boardContainer.addEventListener(
    "touchstart",
    (e) => {
      // preventDefault() here is critical for Firefox and Samsung Internet:
      // Without it, Firefox decides at touchstart whether to allow scroll/pan,
      // and even a subsequent e.preventDefault() in touchmove may be ignored.
      // It also means synthetic click events won't fire — tap logic is handled
      // in the touchend listener below instead.
      e.preventDefault();

      if (e.touches.length === 1) {
        isDragging = true;
        hasDragged = false;
        startDragX = e.touches[0].clientX;
        startDragY = e.touches[0].clientY;
        initialTouchX = startDragX;
        initialTouchY = startDragY;

        const cell = e.target.closest(".cell");
        if (cell) {
          activeTouchCell = cell;
          // Long press removed in favour of mode toggle
        }
      }
    },
    { passive: false },
  );

  document.addEventListener("mousemove", handleMove);
  document.addEventListener("touchmove", handleMove, { passive: false });

  function handleMove(e) {
    if (!isDragging) return;

    // Prevent default scrolling on mobile when dragging board
    if (e.type === "touchmove") e.preventDefault();

    let clientX, clientY;
    if (e.type === "touchmove") {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;

      // Clear long press if they moved too much from initial touch
      const totalDx = clientX - initialTouchX;
      const totalDy = clientY - initialTouchY;
      if (Math.abs(totalDx) > 5 || Math.abs(totalDy) > 5) {
        if (activeTouchCell && activeTouchCell.longPressTimer) {
          clearTimeout(activeTouchCell.longPressTimer);
          activeTouchCell.longPressTimer = null;
        }
      }
    } else {
      clientX = e.clientX;
      clientY = e.clientY;
    }

    const dx = clientX - startDragX;
    const dy = clientY - startDragY;

    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      hasDragged = true;
    }

    panX += dx;
    panY += dy;

    startDragX = clientX;
    startDragY = clientY;

    const effectiveCellSize = cellSize + 1; // 1px gap
    let moved = false;

    if (Math.abs(panX) >= effectiveCellSize) {
      const shiftCols = Math.trunc(panX / effectiveCellSize);
      offsetX -= shiftCols;
      panX -= shiftCols * effectiveCellSize;
      moved = true;
    }
    if (Math.abs(panY) >= effectiveCellSize) {
      const shiftRows = Math.trunc(panY / effectiveCellSize);
      offsetY -= shiftRows;
      panY -= shiftRows * effectiveCellSize;
      moved = true;
    }

    // Always apply the sub-cell transform immediately for smooth visual feedback
    document.getElementById("board").style.transform =
      `translate(${panX}px, ${panY}px)`;

    // Batch the expensive DOM rebuild into a single rAF per frame
    if (moved && !rafPending) {
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        revealInitialZeros();
        updateBoardView();
      });
    }
  }

  document.addEventListener("mouseup", (e) => {
    if (e.button === 0 || e.button === 2) {
      isDragging = false;
      if (hasDragged) {
        // Small timeout to clear drag state after mouseup to prevent click/flag triggers
        setTimeout(() => (hasDragged = false), 50);
      }
    }
  });

  document.addEventListener("touchend", (e) => {
    isDragging = false;
    if (activeTouchCell && activeTouchCell.longPressTimer) {
      clearTimeout(activeTouchCell.longPressTimer);
      activeTouchCell.longPressTimer = null;
    }

    // Because touchstart calls e.preventDefault(), the browser never fires a
    // synthetic click event for taps on the board.  We replicate the click
    // handler logic here so taps still reveal / flag cells on all browsers.
    if (!hasDragged && activeTouchCell) {
      const cell = activeTouchCell;
      const row = parseInt(cell.dataset.row);
      const col = parseInt(cell.dataset.col);
      if (inputMode === "flag") {
        toggleFlag(row, col);
      } else {
        if (!startingPosition) startingPosition = { row, col };
        if (!board[`${row},${col}`]) board[`${row},${col}`] = createCell(row, col);
        if (!board[`${row},${col}`].isFlagged) revealCell(row, col);
      }
    }

    activeTouchCell = null;
    // Mirror the mouse behaviour: keep hasDragged true briefly so a stray
    // touchend can't re-trigger a click, then clear it.
    if (hasDragged) {
      setTimeout(() => (hasDragged = false), 50);
    } else {
      hasDragged = false;
    }
  });

  document.addEventListener("touchcancel", (e) => {
    isDragging = false;
    hasDragged = false;
    if (activeTouchCell && activeTouchCell.longPressTimer) {
      clearTimeout(activeTouchCell.longPressTimer);
      activeTouchCell.longPressTimer = null;
    }
    activeTouchCell = null;
  });
}

function zoomIn() {
  currentZoom *= 1.2;
  onResize();
}

function zoomOut() {
  currentZoom /= 1.2;
  onResize();
}

function toggleMode() {
  const btn = document.getElementById("mode-toggle-btn");
  btn.textContent = "";
  if (inputMode === "mine") {
    inputMode = "flag";
    btn.textContent = "🚩";
  } else {
    inputMode = "mine";
    const span = document.createElement("span");
    span.className = "flag-x";
    span.textContent = "🚩";
    btn.appendChild(span);
  }
  // Expose the current mode to assistive tech: the button's only visual cue
  // (plain flag vs crossed-out flag) is an emoji, which screen readers can't
  // interpret as on/off. Pressed = flag mode.
  btn.setAttribute("aria-pressed", inputMode === "flag" ? "true" : "false");
}
