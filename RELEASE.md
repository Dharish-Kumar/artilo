# Releasing, versions and recovery

## Version numbers
The version is in `public/version.json` (shown in the account menu). It has three parts, **MAJOR.MINOR.PATCH**:
- **Patch** (1.2.0 → 1.2.1): a small fix.
- **Minor** (1.2.1 → 1.3.0): a new feature.
- **Major** (1.3.0 → 2.0.0): a big change that changes how people use the app.

When a new version goes live, anyone with the app open sees "A new version of the app is available" with a **Refresh now** button.

## One-time setup: keep the code in Git (version history)
1. Install Git (Windows: <https://git-scm.com>, which also gives you **Git Bash** to run the scripts).
2. Create a **private** repository on GitHub (or your company's Git server). Keep it private: `config.js` holds your project settings.
3. In this folder, with your `public/js/config.js` in place:
   ```
   git init
   git add -A
   git commit -m "Version 1.2.0"
   git tag -a v1.2.0 -m "Help & feedback, app guide, 30-day deleted requests, auto sign-out"
   git branch -M main
   git remote add origin https://github.com/<your-org>/<repo>.git
   git push -u origin main --follow-tags
   ```
From then on every release is saved with its tag, so you can always see or go back to any version.

## Every release
1. Try the change on a preview address first (optional, recommended):
   ```
   scripts/preview.sh
   ```
   This gives a temporary address for 7 days and does not touch the live site.
   **It uses the live database and Drive folders**, so name test requests clearly ("TEST – …") and delete them afterwards.
   First time only: add the preview address to Firebase → Authentication → Settings → Authorized domains, and to your Google OAuth client's Authorized JavaScript origins.
2. Commit your changes: `git add -A && git commit -m "what changed"`
3. Release:
   ```
   scripts/release.sh 1.2.1 "What changed, in one line"
   ```
   It updates `version.json`, adds the heading to `CHANGES.md`, commits and tags the release, deploys the site **and** the Firestore rules and indexes, and pushes to GitHub.
4. Do the short check below on the live site.

Without the script (for example on Windows without Git Bash): edit `public/version.json`, add a heading to `CHANGES.md`, then run
`firebase deploy --only hosting,firestore:rules,firestore:indexes -m "v1.2.1"`.

## Check after each release (5 minutes)
- Sign in. The account menu shows the new version.
- Raise a test request, start work, upload one small test folder, check the email, then delete the request.
- Open Help & feedback and send a test message. As an admin, check that it appears on the Feedback page.

## Something went wrong: roll back
- **Website:** Firebase console → Hosting → *Release history* → on the previous release, ⋮ → **Roll back**. It takes effect in about a minute.
- **Firestore rules** aren't rolled back by that. Put the previous rules back from Git and deploy them:
  ```
  git checkout v1.2.0 -- firestore.rules
  firebase deploy --only firestore:rules
  ```
- Then fix the problem and release a new patch version.

## Backups (do this once)
Turn on scheduled Firestore backups: Google Cloud console → Firestore → your database → **Disaster recovery** → create a daily backup schedule (keep backups for several weeks).
Drive files are protected by Drive itself; limit who can permanently delete in the shared drive (Manager role only).

## Testing the security rules (before deploying rule changes)
Use the Firebase emulator on your computer: `firebase emulators:start --only firestore,auth,hosting`, then open the app at the address it prints and try each role.
