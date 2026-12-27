# Murdoko, version 3

A web app that installs on a phone or tablet. Plain HTML, CSS and JavaScript, with no third-party packages, no accounts, no keys and no server. Photos are read on the device and never uploaded. Each saved puzzle keeps a flattened picture of its map in the browser's own storage.

This code was generated with Claude. It needs human review and testing before anyone relies on it.

## Files

- `scan.js`: finds and reads the grid (also runs as a background worker)
- `app.js`: screens, board, undo, saving. The puzzle record is described at the top.
- `sw.js`: offline support. Raise the number in `CACHE` whenever a file changes, or devices keep the old version.

## Installing

Host this folder at any https address, open it on the device, then choose Install app or Add to Home screen. Opening `index.html` from a folder works for a quick look, but it cannot be installed or used as a proper app that way.

## Scan accuracy

The colour map is found first. A notes grid of the same size on the page is used to check blocked squares and rooms.

- Real castle page (12 x 12, map and notes grid): all blocked squares and room borders correct.
- The same photo cropped to the colour map alone: right size, 8 of 144 squares and 14 border segments wrong.
- 24 tilted, bent, dimmed or blurred copies of that page: right size on all 24. On 20, every blocked square was right. One had 2 wrong. The 3 heavily blurred ones had 17 to 22 wrong.

These are the images the scan was developed on, so expect new pages to do somewhat worse.

## Left for later

Manual builder, puzzle design, clues and rule warnings. The record already stores areas (rooms), occupiable objects and placements.
