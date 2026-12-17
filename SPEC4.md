# Alip: paying expense by expense (fourth build, client only)

shared.js already implements the rules (final for this build; do not edit it; report problems):
- `Alip.tripTabs(state)[pid].meals` entries now carry `paid`, `left` and `settled` for that person and expense, and the
  tab carries `credit` (money paid beyond everything owed). A payment marked for an expense pays that expense first;
  unmarked payments and leftovers pay the oldest unpaid expenses first.
- `payAdd` takes an optional `meal` (expense id): the payment is marked for that expense.
- `claim` takes optional `parts: [{meal, amount}]` whose amounts must add up to `amount`. `claimConfirm` then creates one
  payment per part, each marked for its expense (payment ids are the claim id plus a two-character suffix).
- Deleting an expense keeps money already paid for it on the person's tab.
Old payments and claims without these fields keep working.

## Friend: My tab
- Each expense row shows its state: "Paid" in the paid colour with a small check when `settled`; "₱X left of ₱Y" when
  partly paid; otherwise just the amount as now.
- Unpaid rows are selectable with a real checkbox control at the left of the row (44px target; the row itself still
  opens nothing). Everything unpaid starts ticked. A "Select all / Clear" text button sits above the list when there are
  two or more unpaid expenses.
- The pay card's main button follows the selection: "I have sent ₱X" where X is the sum of `left` for ticked rows;
  "Paying cash" uses the same selection. Both send `claim` with `amount: X` and `parts` (one per ticked expense with
  its `left`). With nothing ticked both buttons are disabled and a line says "Tick what you are paying for."
- The hero still shows the whole balance. When some but not all is ticked, a line under the pay buttons reads
  "₱Z stays on your tab." where Z is the rest.
- Waiting state names what was claimed: "Waiting for <payer> to confirm ₱X for <first expense name>" plus
  "and N more" when there are several. Expenses inside an open claim show "Waiting for <payer>" instead of a checkbox.
- Selection is view state only (a module-level set of expense ids per trip, defaulting to all unpaid); it must survive
  re-renders and live updates, drop ids that become settled or disappear, and include newly added unpaid expenses.

## Owner: a person's page
- "What it is for" lists each expense with the same state text, and each unpaid one has a "Mark paid" button. Tapping it
  opens the two choices inline on that row: "GCash" and "Cash" (and a small "Cancel"); choosing one sends `payAdd` with
  `meal`, `amount: left`, that method. The row then shows "Paid".
- The claim card lists what the claim is for when it has parts ("for Dine, Fare, Pier to hotel"). Confirm and
  Not received work as now.
- "Record a payment" (any amount, GCash or cash) stays for money that is not for one expense; add the hint
  "It pays the oldest expenses first."
- Payments list: a payment marked for an expense shows that expense's name ("GCash, Dec 18, for Dine").
- When the person has `credit` above zero the page says "<Name> has paid ₱X more than they owe." as now for negative balances.

## Owner: an expense screen
- Under the people grid or tally, a compact "Paid so far" line: "3 of 8 have paid this" with the count of people whose
  entry for this expense is settled, out of people with a share above zero (the payer excluded). No controls here.

## Reminders and summary text
- "Remind <name>" and the per-person part of "Remind everyone" list only unpaid expenses with what is left on each,
  then the total left. "Share summary" keeps the whole picture: per person, what is left and "paid" when square.

Keep every existing behaviour, the design system, the polish details (pressed states, pops, haptics, view transitions
only on navigation, in-button Copied state, reduced motion), CSP rules and esc() on all data.
