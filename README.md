# Best Notes

A handwriting notes app for iPad and Apple Pencil. It runs as a web app you add to your
Home Screen: full screen, works offline, no App Store, no subscription.

## Install on your iPad
1. Open the app's web address in **Safari** (it must be Safari).
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Open Best Notes from the Home Screen icon from now on.

Your notes are stored **only on that iPad** (in the Home Screen app's own storage).
Deleting the Home Screen icon deletes the notes, so don't remove it.

## Using it
- **Apple Pencil writes, fingers scroll.** A mouse or trackpad also writes.
- **Toolbar:** drag it by its grip (or any empty spot). Push it against a wall to dock it:
  left/right walls make it vertical, top/bottom make it horizontal. Drop it mid-screen to float.
- **Sizes:** tap a dot to pick it; tap the selected dot again to change it; **+** adds a preset (up to 5 per tool).
- **Colours:** three quick colours per tool; tap the selected one again to change it.
- **Page:** the page icon (top right) switches white/black paper and blank/lined/dotted.
- **Undo/redo:** top right, or Cmd-Z / Shift-Cmd-Z with a keyboard.

## Files
| Path | What it does |
|---|---|
| `index.html` | App shell |
| `css/app.css` | All styling (light and dark) |
| `js/app.js` | Start-up and screen navigation |
| `js/library.js` | Home screen folders and the notes inside a folder |
| `js/editor.js` | Note pages, Pencil input, eraser, undo/redo, saving |
| `js/toolbar.js` | The floating toolbar, docking, size presets and colours |
| `js/ink.js` | Pen, fountain pen, pencil, marker and highlighter rendering; paper |
| `js/db.js` | On-device storage (IndexedDB) |
| `js/vendor/perfect-freehand.js` | Pressure-sensitive stroke shapes (MIT licence) |
| `sw.js` | Offline support. **Bump `VERSION` whenever you change any file.** |

## Hosting (free)
Any static host works. GitHub Pages: put these files in a repository, then
Settings → Pages → Deploy from a branch → `main` / root. The address will be
`https://<username>.github.io/<repository>/`.
