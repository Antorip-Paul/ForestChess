/* ============================================================
   Forest Chess — Game Logic
   ============================================================
   This is the single JavaScript file that drives the entire app.
   It is intentionally written as simple functions (one job each)
   so a beginner can read it top-to-bottom in an interview.

   Flow:
     1) user picks White or Black on the menu
     2) start the AI worker  (UCI engine)
     3) initialize the board (chess.js + chessboard.js)
     4) if AI is WHITE, ask it for the first move
     5) user drags pieces -> validate via chess.js -> send to AI
     6) AI responds -> play its move -> loop until checkmate/draw
   ============================================================ */

/* ---------- Helpers ---------- */

// Convert a move object returned by chess.js to the standard algebraic
// notation string we use everywhere (e.g. "e2e4", "e7e8q").
function moveToUci(move) {
  return move.from + move.to + (move.promotion || '');
}

// Send a UCI command to the engine (always as a single string).
function sendUci(cmd) {
  engineWorker.postMessage(cmd);
}

// Convert a UCI string (e.g. "e2e4") into a square pair the chessboard.js
// move() API understands: { from: 'e2', to: 'e4', ... }.
function uciToSquares(uci) {
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

/* ---------- State ---------- */

// 'chess' = new Chess() — game state (turn, FEN, history, endgame checks)
// 'board' = the chessboard.js widget — visual rendering and drag/drop
// 'engineWorker' = Web Worker running the chess engine (UCI)
const chess = new Chess();
let board = null;
let engineWorker = null;

// Track the human's side: 'w' or 'b'
let humanColor = 'w';

// Track whose turn it is from JS perspective so we don't accidentally let the
// human drag during the AI's thinking time.
let isAiThinking = false;

// Track the currently selected square (when user clicks a legal piece to move)
let selectedSquare = null;

// Track piece images directory for chessboard.js
const pieceImageBase = 'assets/chesspieces/wikipedia/';

// Reference to the right & left panels & overlays (filled later)
const menuOverlay   = document.getElementById('menuOverlay');
const gameoverOverlay = document.getElementById('gameoverOverlay');
const engineStatusEl = document.getElementById('engineStatus');
const promotionOverlay = document.getElementById('promotionOverlay');
const promotionChoices = document.getElementById('promotionChoices');

// State for the promotion modal.
// When the user drags a pawn to the back rank we hold their (from,to) here,
// pop up the modal, and only commit the move AFTER they choose a piece.
// This avoids the previous behaviour of silently promoting to a queen.
let pendingPromotion = null; // { from, target }

// The four pieces you can promote to, in display order.
const PROMOTION_PIECES = ['q', 'r', 'b', 'n'];
const PROMOTION_LABELS = { q: 'Queen', r: 'Rook', b: 'Bishop', n: 'Knight' };

/* ============================================================
   AI ENGINE — Web Worker bootstrap
   ============================================================ */

// The chess engine is a pure JavaScript file (forest-engine.js).
// It detects the Worker environment and exposes UCI through postMessage.
// We start it once when the page loads so it's ready by the time the user
// picks a side and clicks "Start Game".

function startEngine() {
  // Create the worker from the engine file
  engineWorker = new Worker('chess-ai/forest-engine.js');

  // Whenever the engine sends a message back to us, route it through
  // handleEngineMessage().
  engineWorker.onmessage = handleEngineMessage;

  // If the worker fails to load or crashes, show an error in the UI
  // (e.g. if the file is blocked due to CSP or missing CORS).
  engineWorker.onerror = function (err) {
    console.error('Engine worker error:', err);
    setEngineStatus('error', 'Engine failed to load');
  };

  // Standard UCI handshake. Order matters:
  //   - "uci"           -> engine replies with id + "uciok"
  //   - "isready"       -> engine replies with "readyok" once initialized
  //   - "ucinewgame"    -> resets internal state for a new game
  //   - "setoption name Hash value 64" -> 64MB hash (good for 2400-2500 elo strength)
  sendUci('uci');
  sendUci('setoption name Hash value 64');
  sendUci('isready');

  setEngineStatus('loading', 'Loading engine…');
}

// Handle a line of UCI output from the engine.
// UCI responses come in many forms:
//   "uciok" / "readyok"
//   "id name ForestChess 7.0"
//   "info depth 12 score cp 35 pv e2e4 e7e5 ..."
//   "bestmove e2e4"   <-- this is the move we ultimately want
function handleEngineMessage(event) {
  const line = String(event.data);

  // First-time handshake
  if (line === 'uciok') {
    setEngineStatus('loading', 'Initializing engine…');
  }
  if (line === 'readyok') {
    setEngineStatus('ready', 'Engine ready');
  }

  // The engine finished thinking — apply its move.
  if (line.startsWith('bestmove')) {
    const parts = line.split(' ');
    const move = parts[1]; // e.g. "e7e5"
    makeAIMove(move);
  }
}

// Small helper to update the engine pill in the header.
function setEngineStatus(kind, label) {
  engineStatusEl.classList.remove('loading', 'ready', 'error');
  engineStatusEl.classList.add(kind);
  engineStatusEl.querySelector('.label').textContent = label;
}

/* ============================================================
   ASK ENGINE FOR A MOVE
   ============================================================ */

// Build the standard UCI "position" command.
// We could use FEN, but PGN-style "position startpos moves e2e4 e7e5 ..."
// is shorter and equivalent for the starting position.
function askEngineForMove() {
  isAiThinking = true;
  showThinkingBar(true);
  setStatus('AI thinking…', 'thinking');

  // Always reset the engine's internal state for a new game first.
  // The engine requires this — otherwise it returns the error
  // "First send a "u" command for New Game!".
  sendUci('ucinewgame');

  // Build the standard UCI "position" command.
  // We could use FEN, but PGN-style "position startpos moves e2e4 e7e5 ..."
  // is shorter and equivalent for the starting position.
  const moves = chess.history({ verbose: true }); // verbose: true → objects with from/to/promotion
  let cmd = 'position startpos';
  if (moves.length > 0) {
    cmd += ' moves';
    for (let i = 0; i < moves.length; i++) {
      cmd += ' ' + moveToUci(moves[i]);
    }
  }
  sendUci(cmd);

  // 5 seconds per move = ~2400-2500 elo on this engine.
  sendUci('go movetime 5000');
}

/* ============================================================
   BOARD INITIALIZATION
   ============================================================ */

// Set up the chessboard.js widget. Called once when the user clicks "Start".
function initializeGame() {
  const config = {
    pieceTheme: pieceImageBase + '{piece}.png',
    orientation: humanColor === 'w' ? 'white' : 'black',
    position: 'start',
    showNotation: true,

    // Prevent the user from picking up pieces on the AI's turn.
    // Returning true means: "this drag is allowed."
    onDragStart: onDragStart,

    // Called when the user drops a piece on a square.
    // 'source' is e.g. "e2", 'target' is e.g. "e4", 'piece' is e.g. "wP".
    onDrop: makePlayerMove,

    // After a piece lands (a legal or illegal move), we ALWAYS want
    // the board to reflect the chess.js FEN — that's our source of truth.
    onSnapEnd: updateBoard,

    // When the board changes for any reason (engine moved, etc), redraw highlights.
    onChange: refreshHighlights,
  };

  board = Chessboard('board', config);

  // Auto-fit board to current container (responsive).
  window.addEventListener('resize', () => board.resize());
}

/* ============================================================
   HUMAN MOVE HANDLING
   ============================================================ */

// chessboard.js asks us: "is this drag allowed?"
// Return false to immediately snap the piece back.
function onDragStart(source, piece /*, position, orientation */) {
  // Lock board if AI is thinking or game is over
  if (isAiThinking || chess.game_over()) return false;

  // Only allow the human's color to be dragged
  if (
    (humanColor === 'w' && piece.startsWith('b')) ||
    (humanColor === 'b' && piece.startsWith('w'))
  ) {
    return false;
  }
  return true;
}

// Called when the user drops a piece on a square.
// 'source' is e.g. "e2", 'target' is e.g. "e4", 'piece' is e.g. "wP".
function makePlayerMove(source, target /*, piece, newPos, oldPos, orientation */) {
  // If this is a pawn promotion we'll pop the modal and let the user pick.
  // We still must NOT call chess.move() yet, otherwise chess.js will refuse
  // (promotion is mandatory) or default to a queen (silently).
  if (isPawnPromotion(source, target)) {
    // Stash the move and pop the modal for the user.
    pendingPromotion = { from: source, target: target };
    showPromotionModal();
    // chessboard.js expects a truthy result to "accept" the drop, so we tell
    // it everything's fine — the actual chess.js move happens after they pick.
    // (The piece stays visually where they dropped it until they choose.)
    return true;
  }

  // See if the move is legal. chess.js requires a single object for our
  // purposes; for non-promotion moves we don't pass `promotion`.
  let move = null;
  try {
    move = chess.move({ from: source, to: target });
  } catch (e) {
    move = null;
  }

  // Illegal move → snap back to the original FEN.
  if (move === null) return 'snapback';

  // Legal move → mark this square for visual highlighting, then update UI.
  selectedSquare = source; // remember so we can highlight until next click
  onHumanMoved(move);
  return true; // accept the drop
}

// Decide whether a (source -> target) move is a pawn reaching the back rank.
// chess.js refuses a pawn move without a `promotion` field when this is true,
// so this is the same condition we use to know the modal should pop up.
function isPawnPromotion(source, target) {
  // We don't even need to call chess.moves() — checking the piece type plus
  // the destination rank is enough and a touch cheaper.
  const piece = chess.get(source);
  if (!piece || piece.type !== 'p') return false;
  const lastRank = (piece.color === 'w') ? '8' : '1';
  return target[1] === lastRank;
}

/* ============================================================
   PROMOTION MODAL
   ============================================================ */

// Build the four buttons and show the modal. Safe to call multiple times —
// clears any previous buttons first.
function showPromotionModal() {
  // Color of the piece to render depends on the moving pawn. We pull it from
  // the pending move's source square so the icons match the player's side.
  // For the very first render before any pendingPromotion is set, fall back
  // to the human colour (covers only the unlikely race in DEV).
  const color = humanColor; // we're always the one promoting
  promotionChoices.innerHTML = '';

  for (const piece of PROMOTION_PIECES) {
    const btn = document.createElement('button');
    btn.className = 'promotion-choice';
    btn.type = 'button';
    btn.title = 'Promote to ' + PROMOTION_LABELS[piece];
    btn.setAttribute('data-piece', piece);

    const img = document.createElement('img');
    // chess.js uses lowercase q/r/b/n; our piece image filenames are e.g.
    // "wQ.png" so we prefix with the colour letter.
    img.src = pieceImageBase + color + piece.toUpperCase() + '.png';
    img.alt = PROMOTION_LABELS[piece];
    btn.appendChild(img);

    btn.addEventListener('click', () => {
      finishPromotion(piece);
    });

    promotionChoices.appendChild(btn);
  }

  promotionOverlay.style.display = 'flex';

  // Allow ESC to dismiss (cancels the move — chessboard.js has already
  // visibly moved the piece to the back rank, so we just snap it back).
  document.addEventListener('keydown', escCancelPromotion);
}

// User pressed ESC while the modal was open: cancel the move so it snaps back.
function escCancelPromotion(e) {
  if (e.key === 'Escape') cancelPromotion();
}

// Tear the modal down without committing any move. The drag-drop piece
// already shown on the back rank is reverted via chessboard.js.
function cancelPromotion() {
  promotionOverlay.style.display = 'none';
  pendingPromotion = null;
  // Snap visual pieces back to the underlying FEN (the modal appearing kept
  // the piece on the back rank visually for the editor; sync the widget now).
  board.position(chess.fen());
  document.removeEventListener('keydown', escCancelPromotion);
}

// Called when the user picks Q/R/B/N. Plays the move with their chosen
// promotion piece, updates UI, and hands off to the engine for the reply.
function finishPromotion(piece) {
  // Tidy up the modal FIRST so a stray click during animation can't double-fire.
  promotionOverlay.style.display = 'none';
  document.removeEventListener('keydown', escCancelPromotion);

  if (!pendingPromotion) return; // defensive
  const { from, target } = pendingPromotion;
  pendingPromotion = null;

  // Apply the move with the chosen promotion letter.
  let move = null;
  try {
    move = chess.move({
      from: from,
      to:   target,
      promotion: piece, // 'q' | 'r' | 'b' | 'n'
    });
  } catch (e) {
    move = null;
  }

  if (move === null) {
    // Should be impossible — we only show the modal when this is legal.
    console.warn('Promotion move was rejected by chess.js:', from, target, piece);
    board.position(chess.fen());
    return;
  }

  // Re-render the board so the new piece appears *after* the animation finishes
  // and update everything (history, status, highlights).
  board.position(chess.fen());
  selectedSquare = from;
  onHumanMoved(move);
}

// Called by chessboard.js immediately after a piece is snapped into place.
// We reset the visual position from chess.js to keep our UI in sync.
function updateBoard() {
  board.position(chess.fen());
}

// Called AFTER a successful human move. Updates panels, history, then asks
// the engine to reply.
function onHumanMoved(move) {
  updateStatus();
  updateHistory();

  // Did the human just end the game?
  if (chess.game_over()) {
    showGameOver();
    return;
  }

  // Otherwise ask the engine for its reply.
  askEngineForMove();
}

/* ============================================================
   ENGINE MOVE HANDLING
   ============================================================ */

// Receive the engine's chosen move (UCI string like "e7e5") and play it
// on the board.
function makeAIMove(uci) {
  isAiThinking = false;
  showThinkingBar(false);

  // Avoid crashes if engine somehow returns "0000" or unknown
  if (!uci || uci.length < 4) return;

  const move = chess.move({
    from: uci.slice(0, 2),
    to: uci.slice(2, 4),
    promotion: uci.length > 4 ? uci[4] : 'q',
  });

  if (move === null) {
    console.warn('Engine sent illegal move:', uci, 'FEN=', chess.fen());
    return;
  }

  // Animate the engine's move so the user can see what happened.
  board.move(uci.slice(0, 2) + '-' + uci.slice(2, 4));

  selectedSquare = uci.slice(0, 2); // highlight the engine's "from" square
  updateStatus();
  updateHistory();

  if (chess.game_over()) {
    showGameOver();
  }
}

/* ============================================================
   UI: STATUS / PLAYER ROWS
   ============================================================ */

// Update the central status text and the dot indicator.
// Also flips which side is marked "active" in the player list.
function updateStatus() {
  const turn = chess.turn(); // 'w' or 'b'
  const inCheck = chess.in_check();
  let text;

  if (inCheck) {
    text = (turn === 'w' ? 'White' : 'Black') + ' is in check!';
  } else {
    text = (turn === 'w' ? 'White' : 'Black') + ' to move';
  }

  // If it's the AI's turn, show a friendly "AI thinking…" message
  if ((turn === 'w' && humanColor === 'b') ||
      (turn === 'b' && humanColor === 'w')) {
    if (isAiThinking) text = 'AI thinking…';
  }

  setStatus(text, inCheck ? 'check' : '');

  // Update the active player row
  document.getElementById('playerWhite').classList.toggle('active', turn === 'w');
  document.getElementById('playerBlack').classList.toggle('active', turn === 'b');

  document.getElementById('playerWhite').classList.toggle('ai', humanColor === 'b');
  document.getElementById('playerBlack').classList.toggle('ai', humanColor === 'w');
}

function setStatus(text, kind) {
  const statusEl = document.getElementById('statusText');
  statusEl.textContent = text;
  if (kind === 'check') {
    statusEl.classList.add('check-warning');
  } else {
    statusEl.classList.remove('check-warning');
  }
  const dot = document.getElementById('statusDot');
  dot.className = 'status-dot';
  if (kind === 'check') dot.classList.add('done');
  if (text === 'AI thinking…') dot.classList.add('thinking');
}

function showThinkingBar(on) {
  document.getElementById('thinkingBar').classList.toggle('active', on);
}

/* ============================================================
   UI: MOVE HISTORY
   ============================================================ */

// Render the list of moves (in pairs like "1. e4 e5  2. Nf3 Nc6 …").
function updateHistory() {
  const history = chess.history({ verbose: true });
  const list = document.getElementById('historyList');
  list.innerHTML = '';

  // Walk moves in pairs (white move, black reply).
  for (let i = 0; i < history.length; i += 2) {
    const whiteMove = history[i];
    const blackMove = history[i + 1];
    const moveNum = Math.floor(i / 2) + 1;

    const numDiv = document.createElement('div');
    numDiv.className = 'num';
    numDiv.textContent = moveNum + '.';
    list.appendChild(numDiv);

    const pair = document.createElement('div');
    pair.className = 'pair';

    const whiteSpan = document.createElement('span');
    whiteSpan.className = 'move';
    whiteSpan.textContent = sanOf(whiteMove);
    if (!blackMove) whiteSpan.classList.add('latest');
    pair.appendChild(whiteSpan);

    if (blackMove) {
      const blackSpan = document.createElement('span');
      blackSpan.className = 'move latest';
      blackSpan.textContent = sanOf(blackMove);
      pair.appendChild(blackSpan);
    }
    list.appendChild(pair);
  }

  // Auto-scroll to bottom so the latest move is visible.
  const wrapper = document.querySelector('.history-wrapper');
  wrapper.scrollTop = wrapper.scrollHeight;

  // Side panel: captured pieces
  updateCaptured();
}

// Standard Algebraic Notation helper — chess.js already formats this for us
// when we use verbose move objects.
function sanOf(move) { return move.san; }

// Show a small row of captured pieces (by both sides).
function updateCaptured() {
  const history = chess.history({ verbose: true });
  let capturedByWhite = []; // pieces black lost
  let capturedByBlack = []; // pieces white lost

  for (const m of history) {
    if (m.captured) {
      const pieceCode = (m.color === 'w' ? 'b' : 'w') + m.captured.toUpperCase();
      if (m.color === 'w') capturedByBlack.push(pieceCode);
      else capturedByWhite.push(pieceCode);
    }
  }

  document.getElementById('capturedWhite').innerHTML =
    capturedByWhite.map(p => `<img src="${pieceImageBase}${p}.png" alt="">`).join('');
  document.getElementById('capturedBlack').innerHTML =
    capturedByBlack.map(p => `<img src="${pieceImageBase}${p}.png" alt="">`).join('');
}

/* ============================================================
   UI: SQUARE HIGHLIGHTS
   ============================================================ */

// Draw on top of the chessboard the legal-move dots, selected-square mark,
// and last-move tint. We listen for the board's "onChange" callback.
// (This is purely visual — chess.js is still the source of truth.)
function refreshHighlights() {
  const squares = document.querySelectorAll('#board .square-55d63');
  if (!squares) return;

  // Clear all custom highlights first
  squares.forEach(sq => {
    sq.classList.remove('highlight-selected', 'last-move', 'check-square');
    // remove any dot/capture overlay children
    const wraps = sq.querySelectorAll('.move-dot, .move-capture');
    wraps.forEach(w => w.remove());
  });

  // 1) Selected square + legal targets
  if (selectedSquare) {
    const selEl = getSquareEl(selectedSquare);
    if (selEl) selEl.classList.add('highlight-selected');

    const moves = chess.moves({ square: selectedSquare, verbose: true });
    for (const m of moves) {
      const targetEl = getSquareEl(m.to);
      if (!targetEl) continue;
      // Empty target -> small dot
      // Captured piece -> ring (capture)
      if (m.captured) {
        const ring = document.createElement('div');
        ring.className = 'move-capture';
        targetEl.appendChild(ring);
      } else {
        const dot = document.createElement('div');
        dot.className = 'move-dot';
        targetEl.appendChild(dot);
      }
    }
  }

  // 2) Last move tint
  const history = chess.history({ verbose: true });
  const last = history[history.length - 1];
  if (last) {
    const fromEl = getSquareEl(last.from);
    const toEl = getSquareEl(last.to);
    if (fromEl) fromEl.classList.add('last-move');
    if (toEl)   toEl.classList.add('last-move');
  }

  // 3) If the side to move is in check, mark the king's square red
  if (chess.in_check()) {
    const turn = chess.turn();
    // pick the square name where the king of `turn` lives
    const boardMap = chess.board(); // 8x8, [0][0] = a8
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = boardMap[r][f];
        if (piece && piece.type === 'k' && piece.color === turn) {
          const fileChar = String.fromCharCode(97 + f); // a-h
          const rankChar = String(8 - r);               // 1-8
          const kingSq = fileChar + rankChar;
          const kingEl = getSquareEl(kingSq);
          if (kingEl) kingEl.classList.add('check-square');
        }
      }
    }
  }
}

// Find the DOM element representing a square (e.g. "e4").
// chessboard.js marks them with [data-square].
function getSquareEl(sq) {
  return document.querySelector(`#board .square-55d63[data-square="${sq}"]`);
}

// Allow click-click movement too: click a piece -> show its moves; click a
// highlighted square -> play the move.
document.addEventListener('click', (e) => {
  const sq = e.target.closest('.square-55d63');
  if (!sq) return;
  if (isAiThinking || chess.game_over()) return;
  const sqName = sq.getAttribute('data-square');
  if (!sqName) return;
  const piece = chess.get(sqName);

  // First click: select a piece if it belongs to the human
  if (selectedSquare === null) {
    if (!piece) return;
    if (!isHumanPiece(piece)) return;
    selectedSquare = sqName;
    refreshHighlights();
    return;
  }

  // Same square -> deselect
  if (selectedSquare === sqName) {
    selectedSquare = null;
    refreshHighlights();
    return;
  }

  // If this move would be a pawn promotion, defer the actual chess.js call
  // to the modal (matching the drag-and-drop behaviour).
  if (isPawnPromotion(selectedSquare, sqName)) {
    pendingPromotion = { from: selectedSquare, target: sqName };
    showPromotionModal();
    // We don't clear selectedSquare yet; finishPromotion() will handle it.
    return;
  }

  // Try to make a move
  const move = chess.move({ from: selectedSquare, to: sqName });
  if (move) {
    board.position(chess.fen());
    selectedSquare = sqName; // will be cleared/replaced on next refresh
    onHumanMoved(move);
  } else {
    // Clicked elsewhere — try to start a new selection
    selectedSquare = (piece && isHumanPiece(piece)) ? sqName : null;
    refreshHighlights();
  }
});

function isHumanPiece(piece) {
  return piece && piece.color === humanColor;
}

/* ============================================================
   GAME OVER
   ============================================================ */

// Figure out why the game ended and show a friendly modal.
function showGameOver() {
  let title, reason, icon = '★';

  if (chess.in_checkmate()) {
    // The side to move just got mated — so the OPPOSITE side wins.
    const winner = chess.turn() === 'w' ? 'Black' : 'White';
    const youWon = (winner === 'White' && humanColor === 'w') ||
                   (winner === 'Black' && humanColor === 'b');
    title = youWon ? 'You win!' : winner + ' wins';
    reason = 'Checkmate';
    icon = youWon ? '♔' : '♚';
  } else if (chess.in_stalemate()) {
    title = 'Draw';
    reason = 'Stalemate';
  } else if (chess.in_threefold_repetition()) {
    title = 'Draw';
    reason = 'Threefold repetition';
  } else if (chess.insufficient_material()) {
    title = 'Draw';
    reason = 'Insufficient material';
  } else if (chess.in_draw()) {
    // catches 50-move rule and other draw conditions
    title = 'Draw';
    reason = '50-move rule';
  } else {
    title = 'Game Over';
    reason = '';
  }

  document.getElementById('gameoverTitle').textContent = title;
  document.getElementById('statusText').textContent = title;
  document.getElementById('gameoverReason').textContent = reason;
  document.getElementById('gameoverIcon').textContent = icon;
  setTimeout(() => {
    gameoverOverlay.style.display = 'flex';
  }, 3000);
}

/* ============================================================
   PGN EXPORT
   ============================================================ */

// Download the current game as a .pgn file using chess.js's built-in
// PGN serializer. Triggers an automatic browser download.
function exportPGN() {
  const pgn = chess.pgn();
  // Tiny heads-up if there's nothing to save
  if (!pgn || pgn.trim().length === 0) {
    alert('No moves to export yet.');
    return;
  }

  const blob = new Blob([pgn], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'game.pgn';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* ============================================================
   NEW GAME
   ============================================================ */

// Reset everything and let the user pick a side again.
function startNewGame() {
  chess.reset();
  isAiThinking = false;
  selectedSquare = null;

  // Clean up any half-open promotion modal so a stale "from" square doesn't
  // haunt the new game.
  pendingPromotion = null;
  promotionOverlay.style.display = 'none';
  document.removeEventListener('keydown', escCancelPromotion);

  gameoverOverlay.style.display = 'none';

  // Clear UI lists
  document.getElementById('historyList').innerHTML = '';
  document.getElementById('capturedWhite').innerHTML = '';
  document.getElementById('capturedBlack').innerHTML = '';

  // Show the menu again so they can choose a side
  menuOverlay.style.display = 'flex';
}

/* ============================================================
   MENU + WIRED EVENTS
   ============================================================ */

// On DOM ready, start the engine in the background.
document.addEventListener('DOMContentLoaded', () => {
  startEngine();
});

// --- Color pick buttons ---
document.querySelectorAll('.color-option').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.color-option').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
  });
});

// --- Start Game button ---
document.getElementById('startGameBtn').addEventListener('click', () => {
  const picked = document.querySelector('.color-option.selected');
  humanColor = picked.getAttribute('data-color') === 'white' ? 'w' : 'b';
  // Tag human/AI labels in the player panel
  document.getElementById('whiteLabel').textContent = humanColor === 'w' ? 'You' : 'Engine';
  document.getElementById('blackLabel').textContent = humanColor === 'b' ? 'You' : 'Engine';

  // Hide the menu and reveal the app
  menuOverlay.style.display = 'none';
  document.getElementById('app').style.display = '';

  // Build the board
  initializeGame();
  updateStatus();
  updateHistory();

  // If the AI plays White, it must move first.
  if (humanColor === 'b') {
    askEngineForMove();
  }
});

// --- New Game button (top bar) ---
document.getElementById('newGameBtn').addEventListener('click', startNewGame);

// --- New Game button (game-over modal) ---
document.getElementById('newGameBtn2').addEventListener('click', startNewGame);

// --- Export PGN buttons ---
document.getElementById('exportBtn').addEventListener('click', exportPGN);
document.getElementById('exportBtn2').addEventListener('click', exportPGN);

// --- Flip board button ---
document.getElementById('flipBtn').addEventListener('click', () => {
  board.flip();
});