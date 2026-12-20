# Re-record the demo video

Instructions for an AI coding agent. Follow them when the pr-xray UI has changed and `docs/demo.mp4` and `docs/demo.gif` need to show the new screens.

The video is not a screen recording. A script opens the real app in headless Chrome, clicks through it on a fixed timeline, saves one screenshot per frame and encodes them. If the UI only changed its looks, running the script again is enough. If elements moved or were renamed, fix the timeline in `stage.js` first.

## You need

- Google Chrome. For another Chrome path, set `CHROME`.
- On macOS: the Xcode command line tools (`swiftc`). Elsewhere: an ffmpeg with libx264, given as `FFMPEG=/path/to/ffmpeg`. One without installing anything: `uv run --no-project --with imageio-ffmpeg python -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"`.
- Node.js 22 or newer.
- `claude` or `codex`, logged in. The answers in the video are real and use the user's plan.
- About 2 GB of free disk space during the render.

Don't add ffmpeg or npm packages to the project for this.

## Steps

1. **Build the app**, or the video shows the old UI:

   ```sh
   npm install
   npm run build
   ```

2. **Render stills** (about a minute), one or two per scene:

   ```sh
   node scripts/demo-video/record.mjs --stills 2,4.4,7.9,10,13,17.5,19.4,22,23.8,27
   ```

3. **Open `.demo/video/grid.png` and look at it.** Stills run left to right, top to bottom. Compare them with the scene table and the checklist below.

4. **Fix `stage.js`** and repeat steps 2 and 3 until every still is right. The script stops with `ACT <seconds>` when a click target is missing. That number is the `at(...)` step that failed.

5. **Render everything** (about 5 minutes, so run it in the background):

   ```sh
   node scripts/demo-video/record.mjs
   ```

   This replaces `docs/demo.mp4` and `docs/demo.gif`.

6. **Check the result.** Open the MP4 for the user. Keep it under 10 MB, GitHub's upload limit for videos on free accounts, and the GIF at about 5 MB so the README loads fast. The GIF shows only the app part; `GIF` in `stage.js` sets where it starts and ends.

7. **Update the main `README.md`** if the features shown changed: the GIF's alt text.

8. **Tell the user about the inline player.** If the README plays the video from a `github.com/user-attachments` link, that copy is still the old one. Only the user can replace it, by dragging the new `docs/demo.mp4` into the README editor on github.com.
9. **Check the website.** `docs/index.html` is the landing page on GitHub Pages and plays `docs/demo.mp4`. Its preview pictures, `docs/site/poster.jpg` (second 17.5) and `docs/site/og.jpg` (second 4.45), are frames from the video, so replace them if those screens changed. Its length is in the text too ("28 seconds").
10. **Re-export the demo review.** `docs/demo/index.html` is the same review as a read-only page that website visitors can click through. Write it again from the video's data, so it has the same summaries and the saved question:

    ```sh
    XDG_CACHE_HOME=$PWD/.demo/video/cache node skills/pr-xray/app/pr-xray.mjs main..factory/retry-charges --repo .demo/shop --static docs/demo/index.html
    ```

Don't commit unless the user asks.

## Scenes

`T` in `stage.js` holds the start time of each scene. Move one and everything inside that scene moves with it.

| Starts | `T` | What is on screen | Caption |
| --- | --- | --- | --- |
| 0 s | | A wall of diff code, then an x-ray beam that dims the boring lines | AI wrote 600 lines. You can't read them all. / X-ray the pull request. See what matters. |
| 4.9 s | `app` | The app tilts into view | |
| 6.9 s | `side` | Zoom on the important files | Important code first. |
| 8.9 s | `boring` | Zoom on the boring summary | Boring code: one line. |
| 10.9 s | `why` | Zoom on "Why this file was changed" above `session.ts` | Why did this file change? Right above the code. |
| 15.6 s | `hov` | Point at the session change; its card opens | Point at a change. See why it was made. |
| 18.4 s | `ask` | Click "Ask about this change", type a question, read the answer | Ask about it. |
| 24.2 s | `end` | Logo and install command | |

**Keep the story.** The demo change says it retries failed payments, but it also extends login sessions and the commit message never mentions that. pr-xray catches it. That is why the video stays on `session.ts`.

## What to change in `stage.js`

| Function | What it does |
| --- | --- |
| `at(t, fn)` | Runs `fn` once at second `t`. Clicks and measurements go here. |
| `q(selector, text)` | Finds an element in the app, optionally by the text it contains |
| `R(element, pad)` | Its position in the app |
| `cam(t, duration, look(rect, zoom, dy))` | Moves the camera to a rectangle. `FULL` shows the whole app. |
| `cur(t, duration, x, y)` | Moves the mouse pointer |
| `clicks.push(t)` | Draws the click ring. The real click is a separate `.click()` in an `at`. |
| `spot(from, to, rect)` | Dims everything outside the rectangle |
| `typing(t, duration, getInput, text)` | Types into a field |
| `caps` | Captions: start, end, big line, small line, and `1` to put them on the right |

- The app is laid out at 1440 × 810. Zoom 1.33 fills the frame, and 1.6 to 2.5 is good for reading.
- **Renamed class or button:** find the new name in `web/src/components/` and update the selector.
- **Measure when you need it.** Call `R(q(...))` inside the `at` that uses it, after the element exists.
- **New feature:** add a start time to `T`, shift the later scenes and `DUR`, then add its `at` steps, a caption and a row in the table above.
- **Changed API routes:** `record.mjs` answers `/threads` and `/ask` from saved answers. Keep it in line with `src/server/routes.ts`.

To change the questions, edit `QUESTION` in `record.mjs` **and** the typed text in `stage.js` so they match, then run with `--fresh`.

## Checklist for the stills

- [ ] The app shows the new UI
- [ ] No caption covers what the scene is about
- [ ] The pointer is on the thing being clicked
- [ ] No loading text, empty panel or leftover hover card
- [ ] Text in each zoomed scene is easy to read at GIF size (800 px wide)
- [ ] The AI answers fit the captions. If not, run with `--fresh`, or delete `.demo/video` to redo the summaries too.
- [ ] Captions are true for what is on screen

## Rules

- Show the real app. Don't fake screens or rewrite the AI's answers. Shortening the wait for them is fine.
- Keep holds still. A camera that drifts slowly makes the GIF much bigger.
- Use the app's own colors, fonts and sharp corners in captions. They are copied into `stage.html` from `web/src/assets/tokens.css`, so update them if the theme changes.
- GIF too big? Change the `gif` settings in `record.mjs`: fewer frames first, then a smaller width. Raising the colour number (9) above about 12 leaves ghost lines.

## Files

| File | Job |
| --- | --- |
| `record.mjs` | Starts the app and Chrome, gets the answers, saves frames, runs the encoder |
| `stage.html` | Styles for captions, intro, pointer and end card |
| `stage.js` | The timeline |
| `encode.swift` | Frames to MP4 and GIF on macOS (ffmpeg does it elsewhere) |
| `grid.swift` | Stills to one image on macOS |

Working files go to `.demo/video`, which git ignores. It has its own app data, so the user's own reviews are not touched.
