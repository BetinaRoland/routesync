# Privacy remediation plan

## Current status (checked against the remote repository)

The repository history has already been replaced: `main` is now a single commit, `data/import/` is gone and the seed script's emails are redacted. The sections below were written before that and are kept as a checklist. What still needs doing:

1. Make the repository private if it is still public (step 1 below).
2. Check forks and old clones. Anyone who copied the repository while the student file was public still has it. Ask GitHub Support to remove cached views and old commits.
3. Run the verification commands in step 4 against the new history.
4. Tell the college data owner, so they can decide whether notification is needed.
5. Keep the student files only in `data/private/`, which is git-ignored.

Do not run history-rewriting steps without your own approval.

## What the scan found (tracked files and all history)

| Finding | Where | Severity |
|---|---|---|
| 1,352 student names, roll numbers, departments, bus and boarding points | `data/import/students.csv`, added in commit `5738d42`. It is no longer tracked in this version (moved to `data/private/`, git-ignored), but it stays in history | High |
| Personal email addresses of the project owner and test accounts | `tools/seed_users.js` (history). Now read from `tools/seed_users.local.json` (git-ignored) | Medium |
| Firebase web API key | `lib/firebase_options.dart` | Low. It is an identifier, not a secret. Restrict it in Google Cloud Console (Credentials) to your app and use strict rules |
| `docs/students_sample.csv` | Invented names at example.com | None |
| Private keys, service-account files, tokens, passwords | None found (pattern scan of the working tree and `git log -p`) | None |

Generated files (`data/import_ready/students_roster.csv`, `student_mappings.csv`, `REVIEW_*.csv`, `data/source/`, `data/private/`, `data/import_runs/`) are in `.gitignore`.
The scan is pattern based. Run GitHub secret scanning too (Settings > Code security) and `gitleaks detect` for a second opinion.

## Steps

1. **Make the repository private first** (stops further copying while you fix history):
   `gh repo edit BetinaRoland/routesync --visibility private --accept-visibility-change-consequences`
2. **Back up before rewriting** (keep it offline, it still contains the data):
   `git clone --mirror https://github.com/BetinaRoland/routesync.git routesync-backup.git`
   `tar czf routesync-backup.tgz routesync-backup.git`
3. **Rewrite in a fresh clone** (needs `pip install git-filter-repo`):
   ```
   git clone https://github.com/BetinaRoland/routesync.git routesync-clean
   cd routesync-clean
   git filter-repo --invert-paths --path data/import/students.csv --path data/private/students.csv
   ```
   Then replace the personal addresses: put one `old==>new` line per address in `../replacements.txt`
   (for example `someone@gmail.com==>user@example.com`) and run `git filter-repo --replace-text ../replacements.txt`.
4. **Check the result** (every command should print nothing):
   `git log --all --name-only --format= | grep -i "students.csv"`
   `git grep -I -i "<an address you replaced>" $(git rev-list --all)`
5. **Publish the rewritten history** (this is the destructive step):
   `git remote add origin https://github.com/BetinaRoland/routesync.git`
   `git push --force --all` then `git push --force --tags`

## What force-pushing does

- Every commit after the first changed file gets a new ID. Old IDs stop matching.
- Open pull requests and branches built on old commits break.
- Anyone who already cloned or forked while the repository was public still has the data. A rewrite cannot recall it.
- GitHub may keep old commits reachable by their direct URL for a while. Ask GitHub Support to remove cached views and run garbage collection for the repository.
- Because student personal data was public, tell the college data owner so they can decide whether notification is needed.

## What collaborators must do afterwards

Delete their local clone and clone again. Do not merge or push old branches, since that would put the removed data back. Re-create any unmerged work as a patch on top of the new history.
