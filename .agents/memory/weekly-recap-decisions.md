---
name: Weekly recap delivery decisions
description: Timezone interpretation and duplicate-avoidance tradeoff for weekly Slack rankings
---

- Interpret Monday 09:00 as Europe/Berlin local time (CET/CEST), with the preceding seven local days ending at that boundary.
  **Why:** This is a Berlin club's morning recap; DST should not shift its wall-clock delivery hour.
  **How to apply:** Preserve this boundary in future scheduling changes unless the user requests fixed UTC+1 or calendar-week totals.
- Favor avoiding duplicate Slack recaps over automatic retries after uncertain delivery.
  **Why:** A timeout may occur after Slack accepted a message; retrying can duplicate it.
  **How to apply:** An ambiguous or interrupted send requires investigation, not automatic claim deletion. Restart catch-up is recovery, not a timing guarantee.
- Leaderboard test sends must use production-connected athlete data, not development accounts.
  **Why:** The user explicitly clarified that fresh generation from development feeds does not validate the intended production leaderboard.
  **How to apply:** Generate through a protected production execution path; do not substitute development data or export production OAuth credentials. Keep test sends separate from official weekly claims.
- Keep the existing Autoscale hosting; occasional scheduling delays are acceptable.
  **Why:** The user explicitly rejected an additional $10/month for marginal timing reliability, given satisfactory observed run delivery.
  **How to apply:** Do not recommend Reserved VM solely to guarantee Monday delivery. Retain catch-up behavior and revisit hosting only if actual delays become unacceptable to the user.