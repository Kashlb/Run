# Run — Wellness Tracker

Food journal, activity log, habits, check-ins and label/barcode scanning. Static site (GitHub Pages) plus Supabase. No build step, no paid services.

## Setup notes
- Supabase dashboard → Authentication → URL Configuration → add `https://kashlb.github.io/Run/` to **Redirect URLs** (needed for confirmation and password-reset emails).
- Database: tables `run_user_data` and `run_ids`, private storage bucket `run-photos`, all protected by Row Level Security.
- `run_user_data_backup_20261222` is a copy of the data from before this version. Delete it once you are happy.
- The key in `app.js` is Supabase's publishable key, which is meant to be public. Never add a `service_role` or secret key.
- When you change app files, bump `CACHE` in `sw.js`.

## Tests
    node --test tests/core.test.js
    python3 tests/e2e.py      # needs Playwright, Pillow and tesseract; uses a stand-in for Supabase
