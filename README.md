# Daylog — Daily Task & Time Tracker

A clean, mobile-friendly personal tracker for planning daily tasks with time blocks, extending tasks when they run over, running live timers, writing end-of-day reflections, and keeping a permanent track record synced in real time across your laptop and phone.

Powered by **Firebase Authentication (Email/Password)** and **Cloud Firestore (cloud-only)** — zero build step, zero task data saved in browser `localStorage`, and zero API keys committed to this repository.

---

## Features

- **Daily Task List:** Planned duration presets (`15m`, `30m`, `1h`, `1.5h`, `2h`) or custom `min`/`hr`, category, and priority.
- **Extend Time Tracking:** Add `+15m`, `+30m`, `+45m`, `+1h`, `+2h`, or custom minutes with optional reasons and notes. Original planned time stays separate from extended time.
- **Live Timer:** Start/pause a countdown timer per task with overtime warning, optional chime & notification, and a *"Done or Extend?"* prompt.
- **End-of-Day Reflection:** Auto-saving note for how your day went, mood picker, key win, and tomorrow's top focus.
- **Roll Over Unfinished Tasks:** Move one or all unfinished tasks to tomorrow in one click.
- **Routine Templates:** Save recurring tasks and add them to any day instantly.
- **History & Insights:** Monthly calendar, day detail preview, search/filters, streaks, completion rate, estimate accuracy, stacked daily hours chart, 12-week heatmap, category & extension breakdowns, and mood distribution.
- **Cloud-Only Real-Time Sync:** Every day is stored as a separate Firestore document under `users/{uid}/days/{YYYY-MM-DD}`. Edits sync live between your laptop and phone.
- **Exports:** 1-click JSON backup/restore, CSV spreadsheet, and Markdown journal export.

---

## Privacy & Security

- **No keys or passwords in GitHub:** This public repo contains only the blank app files. On first visit per device, you paste your own `firebaseConfig` inside `unlock.html`.
- **Cloud-only:** Zero tasks, reflections, templates, or history are stored in `localStorage`.
- **Strict access control:** Your Firestore Security Rules lock reads and writes exclusively to your single Firebase User UID.
- **Password reset & change:** Built directly into `unlock.html` and **Settings → Account & Cloud Sync**.

---

## Setting Up on a New Device (e.g. Your Phone)

1. On your laptop, open Daylog → **Settings → Account & Cloud Sync → Copy Firebase config for phone**.
2. Open your GitHub Pages URL on your phone.
3. Paste the config once → click **Connect Firebase**.
4. Sign in with your Firebase email and password — all your days load live!
