# Job postings API (dashboard ↔ portals)

See, edit and print one job posting of any portal from the dashboard's Ads tab.

Reads and saves run inside that portal's own code (`bridge/portal-bridge.js` → the portal's
`lib/remote-postings.js`), never as direct database writes. The portal validates the edit, applies its own
publish lock, saves it through the same function as its own "Edit posting" form, and writes its audit log.

## Who can do what
- See and print: everyone who can sign in to the dashboard.
- Edit: one person. That is the account named as editor (`docs/ACCOUNTS.md`), or while there is none, the team sign-in name in
  `POSTING_EDITOR` (in the dashboard's `.env`). Neither set, or more than one name = nobody.

## What can be edited
Pay, hours, description, requirements, benefits, skills, category, job type, work arrangement, experience, education,
languages, audiences, vacancies, NOC code, application email, link and closing date. The title only while the posting has
never been published. Company, operating name, work locations and the posted date are shown, not edited.
Job Bank copies are read only. Nothing here publishes, pays, pauses or cancels a posting.

## GET /api/postings/:key/:id
`:key` is the portal key from `portals.js`, `:id` the posting's `id` from `/api/data`.
```json
{ "available": true, "canEdit": true,
  "printUrl": "https://<portal>/jobs/<slug>?print=1",
  "posting": { "id": 1, "public_id": "…", "status": "active", "company": "…", "legal_name": "…", "locations": ["…"],
               "published_at": "2026-12-01", "updated_at": "…", "locked": true, "read_only": null,
               "editable": ["salary_min", "…"], "values": { "salary_min": "21.18", "…": "…" }, "options": { "category": [["key", "Name"]] } } }
```
`available: false` means the portal does not have `lib/remote-postings.js` yet. `printUrl` is `null` unless the posting is
public: the print layout is the portal's own public page, and `?print=1` opens its print dialog.

## POST /api/postings/:key/:id
Same rules as every other POST: JSON, `X-Dashboard: 1`, same origin.
Body: `{ "changes": { "salary_max": "25.00" }, "seenAt": "<posting.updated_at>" }` with only the fields being changed.
- `200 { changed: ["salary_max"], posting, printUrl }`
- `400` a field is not valid (`errors` maps field → message); nothing is saved
- `403` not an editor, a locked field, or a read-only posting
- `409` the posting changed after it was opened (`seenAt` no longer matches)

Every save and refusal is one line in `data/postings-audit.jsonl` (who, portal, posting, field names). The portal's own audit
log also keeps the earlier values of the fields that changed.
