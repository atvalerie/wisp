---
anchors: [src/core/snapshots.ts#SNAPSHOT_LIMITS, src/core/snapshots.ts#Snapshots.scan, src/core/snapshots.ts#Snapshots.exclude]
date: 2026-12-24
---
# A snapshot leaves out what git ignores, files over 10 MB, and folders that are too big

What the folder's .gitignore files ignore is left out, and .git is never saved. A file over 10 MB is
left out and never put back. A folder of more than 20 000 files or 500 MB, or one git takes more than
5 s to list, is not saved at all: that prompt shows "files not saved", and the folder is not looked at
again for 10 minutes. The newest 100 prompts of a session keep their files, `git gc --auto` runs every
25 snapshots, and deleting the session removes its snapshots. wisp's data folder inside the session's
folder, as in a session at home, is never saved. **Why:** a home folder or a `node_modules` without a
.gitignore would otherwise copy gigabytes and hold up every prompt. 10 MB passes source and assets.
