# Murdoko, version 13

Photograph a printed grid deduction puzzle, then solve it on your phone or tablet. Place a letter and Murdoko crosses out the rest of its row and column for you.

It is free, with no account and no adverts. Photos of puzzles and clues are read on your device and are not uploaded. No puzzles are included: you bring your own book.

**Open the app:** <https://w133ard.github.io/murdoko/>

## Install it on Android

1. Open the link above in Chrome.
2. Tap the three-dot menu at the top right.
3. Tap **Add to Home screen** or **Install app**. The wording depends on your version of Chrome.
4. Confirm, then open Murdoko from its icon.

It works offline once it has been opened with a connection. Reading clue pages needs one more download, described under Clues. It does not come from the Play Store, so there is nothing to download from there.

To update, open the app while you are online, then close and reopen it. The version number is at the bottom of the home screen.

## How to use it

**1. Scan the puzzle.** Tap **Take a photo** or **Choose a photo**. Get the whole colour map in the frame, flat and in focus. If the page also has a small notes grid, include it, as it makes the scan more accurate.

**2. Check the grid.** Red lines should sit on the printed lines, and blue lines should follow the rooms. If a row or column is missing or extra, use **+** or **−**. If the lines are off, drag the four corners. Then tap **Use this grid**.

**3. Solve it.**

| Tool | What it does |
| --- | --- |
| **Place** | Pick a letter, then tap its square. The rest of the row and column is crossed out. |
| **Note** | Pencil a letter into squares where that person might be. |
| **Cross ×** | Tap or drag over squares nobody can be in. |
| **Fix grid** | Correct anything the scan got wrong. |

If you only know someone's row or column, tap the slot at the right of the row or above the column. **Undo** and **Redo** are at the top.

### Clues

Reading clues is optional and off until you turn it on.

1. Tap **Clues**, then turn on **Show clues while I solve**.
2. Photograph the page with the clues, or choose a photo you already have. You can also type the clues in.
3. Check each name and clue, and correct anything it misread.
4. While solving, pick a letter and tap the yellow **?** to see that person's clue.

The first time you read a clue page, the app downloads a text reader of up to 7 MB, so you may want to be on Wi-Fi. After that it works offline. It reads English only.

### Stone Age puzzles

Some puzzles have task squares: squares with a thick coloured border and an icon, where only someone with the matching task can stand. This is off unless you turn it on, and other puzzles are not affected.

1. After taking the photo, turn on **Stone Age puzzle** on the Check the grid screen. For a blank grid, tick the same option when you choose its size.
2. Compare the task squares it found with the page. To correct them, tap **Fix grid**, then **Task squares**.
3. Under the letters, set how many people have each task. The puzzle tells you this.
4. When you work out someone's task, pick their letter and choose it under **Task for**. Task squares that person cannot use are shaded, and the ones that match are lit up.

Placing someone on a task square gives them that task. Murdoko stops you putting the wrong person there, but it does not work out the answer. If you forgot to turn it on, use **Stone Age tasks** in **Fix grid**, then add the squares by hand.

### Rooms

- Tap a room in the list to pick it out on the map, see how many squares are free, and give it a name.
- A room can be in separate pieces, such as sea with a boat across it. Murdoko may ask whether two areas are the same room. You can also join them yourself under **Fix grid**, **Rooms**.

### Grids that are not square

A grid 6 across by 5 down has 5 people, and one column stays empty. Murdoko sets the number of letters to match. Use **Letters** to change them.

## Your puzzles and photos

- Puzzles are saved in your browser, on that device only. They do not move between devices, and clearing the browser's data for the site deletes them.
- Clues are saved with their puzzle. The photo of the clue page is not kept.
- The last 5 scan photos of puzzle grids are kept on the device, so that a scan that went wrong can be looked into. Nothing is sent unless you choose **Save or share**. Check what else is in a photo before you share it.

## Known limits

- Scans can be wrong, most often on blurred, very dark or very bright photos, or without the notes grid. Check the grid before you start.
- Clue reading makes mistakes too, so compare the clues with the page.
- Task squares were developed from one printed page, which shows two of the five colours on a map. The others were tested on altered copies of photos. Pale borders on a pale floor are the most likely to be missed.
- The scan was developed on a small number of pages, so new ones may do worse.
- Murdoko does not check your answer or tell you who did it.

## For developers

Plain HTML, CSS and JavaScript, with no build step, no keys and no server code. The only third-party software is the text reader for clues, which is included here and not loaded from another site.

| File | Purpose |
| --- | --- |
| `index.html`, `style.css` | Page and styles |
| `app.js` | Screens, board, undo and saving. The puzzle record is described at the top. |
| `scan.js` | Finds and reads the grid, in a background worker |
| `clues.js` | Reads clue pages, in a background worker |
| `tesseract-lib.js`, `tesseract-core.wasm` | Text reader: tesseract-wasm 0.11.0 (BSD 2-Clause), containing Tesseract 5.3.0 (Apache 2.0) |
| `reader-english.txt` | English reading data from tessdata_fast (Apache 2.0) |
| `LICENCES.txt` | Licences for the text reader. Keep it with any copy of the app. |
| `sw.js` | Offline support |
| `manifest.webmanifest`, `icon-*.png` | Installing to the home screen |

To host your own copy, put these files together at any https address. With each release, raise the number in `CACHE` in `sw.js` and the version shown in `index.html`.

This code was generated with Claude. It needs review and testing by a competent person before anyone relies on it, and it comes with no guarantee.
