---
name: Weekly recap delivery decisions
description: Timezone interpretation and duplicate-avoidance tradeoff for weekly Slack rankings
---

- Interpret Monday 09:00 as Europe/Berlin local time (CET/CEST), with the preceding seven local days ending at that boundary.
  **Why:** This is a Berlin club's morning recap; DST should not shift its wall-clock delivery hour.
  **How to apply:** Preserve this boundary in future scheduling changes unless the user requests fixed UTC+1 or calendar-week totals.
- Favor avoiding duplicate Slack recaps over automatic retries after uncertain delivery.
  **Why:** A timeout may occur after Slack accepted a message; retrying can duplicate it.
  **How to apply:** An ambiguous or interrupted send requires investigation, not automatic claim deletion. Always-on hosting is necessary for punctual in-process scheduling; restart catch-up is recovery, not a timing guarantee.