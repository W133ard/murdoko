# Murdoko, stage one

A web app that installs on a phone or tablet. Plain HTML, CSS and JavaScript, with no third-party packages, no accounts, no keys and no server. Photos are read on the device and never uploaded. Each saved puzzle keeps a flattened picture of its map in the browser's own storage.

This code was generated with Claude. It needs human review and testing before anyone relies on it.

## Files

- `scan.js`: finds and reads the grid (also runs as a background worker)
- `app.js`: screens, board, undo, saving. The puzzle record is described at the top.
- `sw.js`: offline support. Raise the number in `CACHE` whenever a file changes, or devices keep the old version.

## Installing

Host this folder at any https address, open it on the device, then choose Install app or Add to Home screen. Opening `index.html` from a folder works for a quick look, but it cannot be installed or used as a proper app that way.

## Scan accuracy

- Real 12 x 12 page with a notes grid (one photo): all 144 squares and every area border correct.
- 48 altered images (24 tilts, bends, dimming and blurs of that photo, 24 computer-drawn grids from 4 x 4 to 12 x 12): 42 came out at the right size, and 41 of those had every blocked square right (the other had 2 wrong). Five of the six failures were the heavily blurred images.
- Illustrated map alone: the corners usually need setting by hand, and blocked squares are a guess that must be checked.

## Left for later

Manual builder, puzzle design, clues and rule warnings. The record already stores areas (from heavy borders), occupiable objects and placements.
