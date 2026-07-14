# 🌲 Forest Chess

A modern, browser-only chess game where you play against a strong AI engine that runs entirely in your browser.

## ✨ Features

- **Play as White or Black** — pick your side on the start menu
- **Strong AI opponent** — a chess engine running in a Web Worker, configured for ~2400–2500 ELO strength
- **Modern nature theme** — wooden-board aesthetic on a soft green background
- **Full chess rules** — check, checkmate, stalemate, threefold repetition, insufficient material, 50-move rule
- **Move history** — paired notation (1. e4 e5  2. Nf3 Nc6 …)
- **Legal-move highlights** — drag pieces, or click-to-move
- **PGN export** — download any game with one click
- **New Game / Flip Board / Resizable** controls
- **Responsive** — works on desktop, tablet, and mobile

## 📚 Libraries Used

| Library | Why |
| --- | --- |
| **[chess.js](https://github.com/jhlywa/chess.js)** | Handles **all** chess rules so we don't have to. Generates FEN, validates moves, detects check / checkmate / stalemate / threefold / 50-move / insufficient material, formats PGN. |
| **[chessboard.js](https://chessboardjs.com/)** | The visual board UI — renders the squares and pieces, handles drag-and-drop, animations, snap-back on illegal moves, and resize. |
| **[jQuery](https://jquery.com/)** | Required by chessboard.js internally. |
| **Custom Forest Chess Engine** | A pure, custom JavaScript chess engine. Runs inside a Web Worker so the UI stays responsive while it "thinks." Communicates via the standard **UCI protocol**. |


## 🚀 How to Run Locally

Because the chess engine is loaded as a `Web Worker`, **browsers require the page to be served over HTTP** — modern browsers refuse to load workers from `file://` URLs.

The simplest way:

```bash
# From inside this project folder:
python3 -m http.server 8000
```

Then open <http://localhost:8000> in any modern browser (Chrome / Firefox / Edge / Safari).

*Made by Antorip Paul with AI assistance.*