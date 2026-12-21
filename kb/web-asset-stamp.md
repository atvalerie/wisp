---
anchors: [src/web/build.ts#buildWeb, src/relay/static.ts#serveStatic]
date: 2026-12-21
---
# The page loads its script and style with a stamp of their content

The built `index.html` asks for `app.js?v=<stamp>` and `app.css?v=<stamp>`, the stamp a hash
of both files. Both servers look files up by path, so the stamp only changes the cache key.
**Why:** the script and style are cached for an hour and the page never is, so after a deploy
a phone ran the new page with the old script. **Rules out:** hashed file names, which every
place naming `app.js` would have to follow.
