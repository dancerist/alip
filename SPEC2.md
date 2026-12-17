# Alip redesign: spec for the second build

Read SPEC.md first; everything there still holds unless this file changes it. `shared.js` is final for this build
(do not edit it; report problems). The approved design is in `design/*.dc.html` (reference only, never shipped):
open each file and copy its inline styles and structure. They are static mockups of one state each; you build the
real, data-driven screens in the same visual language.

## Decisions already made by the owner
- Logo: the "peso p" wordmark, `ali` + a `p` crossed by two short bars (markup in design/Home.dc.html). App icon: the p alone.
- Colour, light theme: ground #F2F4F8, surface #FFFFFF, ink #131A3A, muted text #5A6282, line #E6E9F2,
  brand yellow #FFD60A (text on yellow is always ink #131A3A), ballpen #2B45E0 (links, tally marks, "needs you" notes),
  owes #D7263D, paid #0F7B55, zero/disabled figure #7F88A8.
  Dark theme (prefers-color-scheme): ground #0E1330, surface #1A2147, ink #EEF1FF, muted #A7B0D6, line #2A3366,
  yellow unchanged with ink-navy text, ballpen #8FA3FF, owes #FF6B7D, paid #4FD1A1, zero #6F7AA6. Use CSS variables.
- Type: Bricolage Grotesque only, self-hosted: `public/fonts/bricolage-latin.woff2` and `bricolage-latin-ext.woff2`
  (variable, weight 200 to 800; the peso sign is in the latin-ext file). No Google Fonts link any more.
  Amounts: weight 800, letter-spacing -0.03em to -0.04em, tabular numerals in lists.
- People get a tint by position in the trip's people list, cycling:
  #FFE1BF, #FFD3CF, #E4DAFB, #CFEFDF, #FFF0A8, #D5E4FF (the payer gets #F2F4F8). Initial in ink on the tint. Same in dark theme.
- Plain English everywhere, sentence case, no all-caps labels, no em-dash asides. The word "meal" disappears from the
  interface: it is an "expense". (The state key stays `meals`.)

## Expenses and kinds (shared.js: KINDS, MODES, DEFAULT_MODE, normalize)
Every expense has `kind` (dine, fare, tickets, stay, groceries, other) and `mode`:
- `items`: menu and tally (design/Tally.dc.html, design/FriendTally.dc.html). Tap a card to add one; minus button to remove.
  Shared items stay: a card that toggles "Had some".
- `even`: one total, tick who shares it (design/Fare.dc.html). Fields `evenTotal`, `evenAmong` (empty = everyone).
- `head`: one price a head, tick who went. Same screen as even, but the amount field is "Price a head" (`headPrice`),
  the grid shows that price under each ticked person, and the bar shows the total (price x people).
- `custom`: an amount per person typed by hand (`custom` map, sent whole with `mealSet`).
Kind picker: design/AddExpense.dc.html. Labels: Dine, Fare, Tickets, Stay, Groceries, Something else. Choosing a kind
creates the expense (`mealAdd` with `kind`; default name = the label, "Expense" for other) and opens its screen.
The owner can switch mode on any expense with a segmented control that offers the modes that make sense:
dine and groceries: Tally items / Split evenly; fare, stay, other: Split evenly / Set amounts; tickets: Price a head / Set amounts.
Question wording per kind on the people grid: fare "Who rode?", tickets "Who went?", stay "Who stayed?", others "Who shares it?".
"Scan receipt" appears in the design but is NOT built in this round: leave it out entirely, do not ship a dead button.
Bill check (what you paid, service charge, shortfall) stays for `items` mode only, restyled as a card.
Expense list (owner "Expenses" tab, friend "Expenses" tab): one row per expense with its kind icon in a tinted square
(icons and tints in design/AddExpense.dc.html and design/FriendTab.dc.html), name, date, a status
("3 still to fill in" for items mode) and total.

## Owner home (design/Home.dc.html)
Yellow hero: "<N> friends owe you" + amount, progress bar of money back, two buttons: "Remind everyone", "Share summary".
List "Still owes" sorted by balance, then one collapsed row for people who are square. Tapping a person opens their
detail: breakdown per expense, payments, record a payment (amount + GCash/cash), "Remind <name>", remove payment.
A person with an open claim shows "Says they sent ₱X. Check GCash." in ballpen blue on their row, and their detail
opens with a card: "<Name> says they sent ₱X by GCash" with "Confirm, I got it" (`claimConfirm`) and "Not received"
(`claimDismiss`).
Bottom tab bar: People, Expenses, centre yellow plus (add expense), Trip. (No separate Payments tab.)
Trip tab keeps: trip name, people, payer, GCash name/number/QR, friend link, owner link, other trips, delete trip.

## Friend view (design/FriendTab.dc.html, design/FriendTally.dc.html)
"Who are you?" picker as now, restyled with tints. Tabs: My tab, Expenses.
My tab: yellow hero "You owe <payer>" + amount; pay card with QR, name, number, "Copy number"; buttons
"I have sent ₱X" (`claim`, method gcash, amount = balance) and "Paying cash" (`claim`, method cash).
After claiming: the pay card shows "Waiting for <payer> to confirm ₱X" with "Undo" (`claimCancel`).
When the balance is 0: hero reads "You are all square with <payer>." in the paid colour treatment.
Then the expense rows with kind icons and the total. Friend never sees owner controls (same rule as SPEC.md).

## Remind and share (client only)
"Remind everyone": builds a plain-text message listing each person who still owes and the amount, the GCash name and
number if set, and the friend link. "Remind <name>": the same for one person. "Share summary": the full who-owes list
including who has paid. Use `navigator.share({text})` when available, else clipboard, else the fallback textarea
that already exists. Toast says what happened ("Copied the reminder.").

## Install to home screen
- `public/manifest.webmanifest`: name Alip, short_name Alip, display standalone, background_color #F2F4F8,
  theme_color #FFD60A, icons 192 and 512 (purpose any) plus a 512 maskable. NO start_url and no scope, so the page
  being viewed is what gets installed.
- `public/icons/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png` (180): yellow #FFD60A
  background, the peso p in ink, rendered from HTML with the real font via Playwright (chromium is preinstalled;
  load the woff2 from public/fonts with a file:// @font-face). Maskable: glyph inside the centre 60 percent.
- index.html: manifest link, theme-color meta (light and dark), apple-touch-icon, apple-mobile-web-app-capable,
  apple-mobile-web-app-title.
- `public/sw.js`: caches the app shell (index.html, app.css, app.js, shared.js, fonts, icons) so the app opens
  offline; cache-first for fonts and icons, network-first falling back to cache for the shell; never caches /api/.
  Versioned cache name, old caches deleted on activate. Registered from app.js only on https or localhost.
- Trip tab, owner and friend: a card "Put Alip on your home screen" with short steps for iPhone (Share, then Add to
  Home Screen) and Android (menu, then Install app or Add to Home screen). On Android/desktop Chrome use the
  `beforeinstallprompt` event to show an "Install" button instead of the steps. Hide the card when already running
  standalone (`display-mode: standalone` or `navigator.standalone`).
- iPhone keeps home-screen apps in separate storage, so the owner key would be lost. Before showing the iPhone steps
  to an owner, put the key back in the address (`#k=<key>`) so the installed app starts with it, and say so in one
  line ("Keep this page open while you add it."). On start the existing `#k=` handling stores it again. For a friend,
  add `#me=<personId>` the same way and honour it on load. Strip both from the address again when the card is closed.

## Server changes
- Static files: serve every file under `public/` (built into an exact path map at startup; no user input ever joins a
  filesystem path), with correct content types for woff2, png, webmanifest (application/manifest+json), js, css, html, txt.
  Fonts and icons: `cache-control: public, max-age=31536000, immutable`. Everything else `no-cache` as now.
  `/sw.js` must be served from the root with `service-worker-allowed` not needed and `cache-control: no-cache`.
- CSP: `default-src 'self'; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; manifest-src 'self';
  worker-src 'self'; connect-src 'self'; frame-ancestors 'none'`.
- Stored states from the first version have no `claims`, `kind`, `headPrice` or `custom`: call `Alip.normalize(state)`
  on every state read from the database before using or returning it.
- Dockerfile already copies `public/`; make sure nothing else is needed. `design/` and SPEC files stay out of the image.

## Compatibility
The live site has real trips. A browser may run the old app.js against the new server for a moment, and old stored
states must load: nothing in the API paths or existing op shapes changes.

## Someone chipped in (added after a real case)
The payer was short on a fare and a friend covered part of it. That is a payment from that friend, so it comes off
their tab. On every expense screen (owner only) add an action "Someone chipped in": pick a person, enter the amount,
and it sends `payAdd` with method `cash` and `note: "Chipped in for <expense name>"`. Payments with a note show the note
instead of "Cash" in the owner's person detail and on the friend's tab. If a payment takes someone below zero, their
row and their tab say "<Payer> owes you ₱X" (friend) / "You owe <name> ₱X" (owner) in ballpen blue, and they are left
out of the "friends owe you" count and total.
