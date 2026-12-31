<<<<<<< HEAD
# Daylog — Daily Task & Time Tracker

A clean, mobile-friendly personal tracker for planning daily tasks with time blocks, extending tasks when they run over, running live timers, writing end-of-day reflections, and keeping a permanent track record across days.

No build step, no backend server, no external dependencies — just HTML, CSS, and JavaScript.

---

## Features

- **Daily Task List:** Add tasks with planned duration presets (`15m`, `30m`, `1h`, `1.5h`, `2h`, or custom min/hr), category, and priority.
- **Extend Time Tracking:** Add `+15m`, `+30m`, `+45m`, `+1h`, `+2h`, or custom minutes with optional reasons (*Underestimated*, *Got blocked*, *Scope grew*, *Interruption*, *Deep focus*) and notes. Original planned time is always kept separate from extended time.
- **Live Timer:** Start/pause a countdown timer per task (persists across reloads, shows overtime, plays an optional chime + browser notification, and prompts *"Done or Extend?"* when time runs out).
- **End-of-Day Reflection:** Auto-saving note for how your day went, plus mood rating, key win, and tomorrow's top focus.
- **Roll Over Unfinished Tasks:** Move one task or all unfinished tasks to tomorrow in a single click.
- **Routine Templates:** Save recurring tasks and add them to any day instantly.
- **History & Track Record:** Interactive monthly calendar with completion shading and moods, full day preview, search, and mood/category filters.
- **Insights:** Streaks, completion rate, estimate accuracy, daily planned vs. extended hours chart, 12-week heatmap, time by category, extension reasons, and mood distribution.
- **Password Lock & Encryption (`unlock.html`):** Dedicated password setup & unlock page. Passwords are hashed locally with **PBKDF2-SHA256** (210,000 iterations, random salt) and used to encrypt your tasks, reflections, and sync token with **AES-256-GCM** — nothing sensitive is stored in this repository.
- **Sync & Backups:** Works offline in encrypted browser storage (`localStorage`), supports **end-to-end encrypted private GitHub Gist sync** across phone and laptop, plus 1-click JSON, CSV, and Markdown export.

---

## Privacy & Security

- **No API keys or passwords in source code:** This repository contains only the blank app files. No password, hash, token, or personal data is committed here.
- **First-time password setup:** The first time you open the app, `unlock.html` asks you to create your own password (or click **Generate strong password** privately in your browser). Save it in your password manager — because it is never stored online, there is no remote reset.
- **Encrypted at rest & in sync:** Your tasks, reflections, and GitHub token are encrypted with **AES-256-GCM** in `localStorage` and (by default) inside your private GitHub Gist.
- **External visitors:** Anyone else opening your GitHub Pages URL only sees an empty setup screen in their own browser — they can never see your data.
- **Auto-lock:** Daylog locks automatically when you close the tab or after your chosen inactivity timeout (default: 15 minutes). Click the padlock icon in the top bar to lock immediately.

---

## Deploy to GitHub Pages (Free)

1. Create a new repository on GitHub (e.g. `daylog`).
2. Upload or push the contents of this folder (`index.html`, `styles.css`, `app.js`, `.nojekyll`, `README.md`) to the `main` branch.
   ```bash
   git init
   git add .
   git commit -m "Initial commit: Daylog tracker"
   git branch -M main
   git remote add origin https://github.com/<your-username>/daylog.git
   git push -u origin main
   ```
3. On GitHub, go to **Settings → Pages**.
4. Under **Build and deployment**, select **Deploy from a branch**, choose **`main`** and **`/ (root)`**, then click **Save**.
5. After ~1 minute, your tracker will be live at `https://<your-username>.github.io/daylog/`.

---

## Keep Your History Synced Across Devices (Optional)

By default, every day is saved automatically inside your browser's `localStorage`. To sync your full track record between your laptop and phone for free:

1. On GitHub, go to **Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token**.
2. Give it a name (e.g. `Daylog Sync`) and check **only** the `gist` permission.
3. Open your deployed Daylog app → **Settings → GitHub Sync (Private Gist)**.
4. Paste your token, leave **Gist ID** blank, and click **Push to GitHub**.
   - Daylog automatically creates a **private** gist (`daylog-data.json`) and fills in the Gist ID.
5. Turn on **Auto-sync on changes** if you want edits saved to GitHub automatically.
6. On another device, paste the same token + Gist ID and click **Pull from GitHub**.

> Your token is stored strictly in your own browser's `localStorage` and is never uploaded to the gist or included in JSON backups.

---

## Local Usage

You can also open `index.html` directly in any browser without running a server.
=======
# Daily-tracker
Used for my 2027 plan 
>>>>>>> fb660a79e056a18d443369f2dd1842177c20328a
