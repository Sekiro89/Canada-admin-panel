# Named sign-ins

People outside the team can get their own sign-in: a username chosen for them, and a password only they know.
The team's sign-in, checked by the web server, stays as it is.

## What the person does
1. Opens the link they were sent. It shows their username and asks for a new password, twice.
2. Presses "Save and sign in" and is in the dashboard.
3. Next time, opens the dashboard and signs in with that username and password. They stay signed in for 14 days.

A link works once and for 7 days. Opening it does not use it up, so a chat app loading it for a preview does no harm; saving a
password does. A new link replaces the one before. Forgotten password: send a new link. The old password works until the new
one is saved, and saving it signs the person out everywhere else.

## Who can do what
| | Overview, People, Ads | See and print a posting | Change a posting | Pricing, Settings |
|---|---|---|---|---|
| account | yes | yes | no | no |
| account named as editor | yes | yes | yes | no |
| team | yes | yes | the name in `POSTING_EDITOR`, while no account is the editor | yes |

Every new account starts as see and print. Only one person can change postings: naming an account as editor takes it from
whoever had it before, team or account, at once.

## Commands
In the dashboard's folder, as the user the dashboard runs as:
```
node scripts/account.js add <username>               create an account and print its link
node scripts/account.js link <username>              print a new link
node scripts/account.js editor <username>            make this account the one that can change postings
node scripts/account.js editor --none                no account can; back to the team name in POSTING_EDITOR
node scripts/account.js off <username>               stop the account and sign it out everywhere
node scripts/account.js on <username>
node scripts/account.js list
```
No restart is needed after any of these. A username is not case sensitive.

## Switching it on
Without `ACCOUNTS=on` nothing in the dashboard changes. Keep this order: the dashboard has to guard itself before the web
server lets anyone past.

1. In the dashboard's `.env`, add these two lines, then restart the dashboard:
   ```
   ACCOUNTS=on
   DASHBOARD_URL=https://dashboard.example
   ```
2. On the server, check that the dashboard now turns away a visitor with no sign-in. This must print `401`; if it prints
   anything else, stop here.
   ```
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/api/data
   ```
3. Save a copy of the web server's settings file. In the dashboard's block, make the sign-in list apply only to requests that
   carry a name and password. The names and hashes in the list stay the same:
   ```
   @team header Authorization *
   basic_auth @team {
       ...the same lines as now...
   }
   ```
   (Older versions call it `basicauth`; keep the word that is there.) Check the file, then reload the web server.
4. From another computer, check both of these. If either is different, put the saved copy back and reload.
   ```
   curl -s -o /dev/null -w '%{http_code}\n' https://dashboard.example/api/data                       # 401
   curl -s -o /dev/null -w '%{http_code}\n' -u made-up:made-up https://dashboard.example/api/data    # 401
   ```
5. Sign in once as the team: open the dashboard, press "Team sign-in", and use the same name and password as before. That
   browser then asks the way it always did.
6. Create the account with `add`, and send its link.

Going back: put the web server's old settings back first, then remove `ACCOUNTS=on` and restart.

## How it is kept
- `data/accounts.json` holds usernames, which one is the editor, and hashes (passwords with scrypt; links and sessions with SHA-256). A password
  or link cannot be read back from it. `data/` is not in the repository.
- `data/accounts-audit.jsonl` has one line for each account created, link made, password set, sign-in and refused sign-in.
- In the postings logs an account shows as `account:<username>`, so it cannot be mistaken for a team name.
- Ten sign-in tries from one address in 15 minutes, then a wait.
- The dashboard trusts the name in an `Authorization` header because the web server has checked it. Never let the web server
  pass such a request on unchecked.

## Tests
`npm test` (no packages or database needed).
