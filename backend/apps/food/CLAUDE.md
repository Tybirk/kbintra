# Food System

The food system manages shared meals for the community: registrations, ticket trading, cooking team rotation, and billing.

## Key Design Dogmas

### Registrations are per-house, not per-user

One `MealRegistration` per house per date (DB unique constraint). All inhabitants of a house share the same registration. Anyone in the house can edit it.

### Preferences and registrations are separate concepts

`MealPreference` = mutable defaults (per house, per day-of-week). `MealRegistration` = concrete commitment for a specific date, immutable after deadline. Changing a preference does NOT retroactively change existing registrations.

### Virtual-to-materialized pattern

Pre-deadline: if a house has no registration for a date, the API returns a "virtual" registration computed from preferences (or system defaults). Post-deadline: missing registrations are materialized into real DB rows (frozen snapshots). A Huey periodic task (`materialize_week_registrations`) runs every Thursday at 00:30 to lock in next week. Views also materialize on-demand for post-deadline dates.

### Strict Wednesday 23:59:59 deadline

The deadline for next week's meals (Mon-Thu) is Wednesday 23:59:59 of the current week. Pre-deadline: all fields editable. Post-deadline: only `dining_option` and `seating_time` can change; portion counts are locked. Enforced in serializer validation, not just UI.

### Tickets are completely separate from registrations

Tickets are a secondary trading layer ("I don't need my portions, anyone want them?"). They do NOT modify registration counts. They only exist after the deadline (when registrations are locked). The stats endpoint deducts available tickets from totals for display purposes, but the registrations themselves are never changed.

### Anti-double-selling on tickets

When computing available portions for new ticket creation, both available AND claimed tickets count toward the limit. A claimed ticket still "uses" the portion (it belongs to the claimer now). Released tickets go back to available. This prevents overselling.

### Meat only on Wednesday

`adults_meat > 0` is only valid when day_of_week == 2 (Wednesday). Enforced in both `MealPreference` and `MealRegistration` serializers.

### Cooking happens Mon-Thu only

No meals on Friday, Saturday, or Sunday.

### Portion prices are date-versioned, never "current"

Prices live in the `MealPrice` table: each row is a price set with an `effective_from` date. **Every lookup is anchored to the meal date**, never to today — that is what keeps past cost reports, economy pages and ticket prices from silently changing when prices go up. Resolution lives in `pricing.py` (`get_prices(meal_date)`, or `get_price_schedule()` once when pricing many dates in a loop).

Current sets: 37/26/18 DKK from the beginning, 40/30/18 DKK from 2026-08-02 (adult meat / adult veg / child).

Food admins manage prices from the Admin tab on `/mad/admin`. A price set that has already taken effect cannot be edited or deleted (enforced in `MealPriceSerializer` and `MealPriceDetailView`); backdating a new set is rejected for the same reason. The frontend mirrors the resolution logic in `utils/priceCalculation.ts` and reads the schedule via `useMealPrices()`.

### Monthly cost reports only use post-deadline data

The admin cost endpoint materializes any missing registrations first, then calculates. This ensures billing accuracy — no one can change portions after the report is generated.

## Food Teams (Cooking Rotation)

### Cycle-based, not ad-hoc

Teams are planned in explicit `FoodTeamCycle` periods with status flow: `COLLECTING_WISHES` -> `GENERATING` -> `FINALIZED` -> `ARCHIVED`. Cannot regenerate once finalized without deleting teams first.

### The period announces itself at both ends

The two moments that matter to ~90 people used to pass in silence. Both now fan out through Huey, because each one touches every resident with an email and a push behind it and the admin should not wait for that inside their request:

- **Opening** — `POST cycles/` fires `notify_residents_of_new_cycle` (invitation or pause check, see below). `send_wish_deadline_reminders` then runs daily at 17:30 and nudges anyone who still owes a wish once the deadline is inside `WISH_REMINDER_LEAD_HOURS` (48h, wider than the task's own daily period so a deadline at any hour is caught). `FoodTeamCycle.wish_reminder_sent_at` guards it to one nudge per period, and is stamped even when nobody needed nudging — "has this period had its reminder?" must have exactly one answer.
- **Planning** — a real (non-dry-run) generation that saved teams fires `notify_food_team_plan_ready`, which tells each cook their own days in one message (`FOOD_TEAM_PLAN_READY`, "Dine maddage: …") rather than one per shift. It fires again on a regeneration after a reset, because the plan really did change. A dry run and a run that saved nothing announce nothing. Because a real run publishes the plan and closes the wish form, `generate-teams/` refuses it before the wish deadline unless the body carries `before_deadline: true`; the UI asks for that on the preview's approve button (see "Checking a plan before it is published").

Both hooks hang off the **views** (`POST cycles/`, `POST generate-teams/`), not off `TeamGenerator` or the model, so `seed_food_teams_test` and the Django shell stay silent — publishing a plan is a deliberate admin action, not a side effect of writing rows.

All three of these types plus `FOOD_TEAM_SHIFT_TAKEN` follow the `FOOD_TEAM_PAUSE_CHECK` precedent: **no preference toggle**, always in-app, email and push piggybacking on any channel the user already has on — literally any, via `NotificationPreference.has_any_email_channel()` / `has_any_push_channel()`, which read the toggles off the model. The hand-written lists those replaced had drifted: the e-mail one never covered the food toggles, so these announcements were unreachable by e-mail for anyone whose only e-mail was a madhold one. Each fires a handful of times a year, and each carries something the resident cannot find out any other way in time to act on it. Adding four more toggle triplets to the settings page would have bought noise, not control.

### Undoing a finalized cycle

`GET/POST cycles/<id>/reset-teams/` (food-admin) is the in-app escape from a plan the admin dislikes: POST deletes the cycle's teams in one transaction and sets it back to `COLLECTING_WISHES` so generation runs again; GET previews the same counts without touching anything (the confirmation modal needs them). **Refused once any cooking date is today or has passed** — people have cooked by then (or are in the kitchen right now), and deleting the teams would erase that history. It deletes this cycle's own teams and favours only, never another period's that shares a date. Deleting `FoodTeam` cascades to `FoodTeamMember` -> `TeamSwapRequest` + `SwapBroadcast`; `TeamFavour` does *not* cascade (it only holds `cycle` SET_NULL + a bare `origin_date`), so this cycle's favours are deleted explicitly. Wishes and the cycle row itself survive.

### Next-cycle planning (create form defaults)

`services/cycle_planning.py` centralises "what should the next period look like": **eligible cooks** = residents (`utils.residents()`: active *and* with a house) with `is_exempt_from_food_teams=False` and `is_child=False` (admin, test and shared accounts have no house); **suggested cooking days** = `eligible // 6` (teams target 6 and never go below it — leftovers overflow to 7 rather than opening a half-staffed day, so 89 cooks means 14 days, not 15); **dates** = the next Mon–Thu days skipping `ClosedFoodDay`s, continuing after the latest existing cycle so periods don't overlap, and never before `earliest_start_date()` (today + 3); **wish deadline** = a week out, but at the latest 23:59 two days before the first cooking day (`suggested_wish_deadline()`), so the plan can be generated and announced before day 1's 20:00 reminder the evening before. A date belongs to one period: creating or editing a cycle onto another cycle's dates (or teams) is refused, and the generator refuses to plan a date another period has a team on — `FoodTeam.date` is unique, so planning it used to delete that team silently. The generator also leaves out dates that are today or past, with a warning. `GET cycles/suggested/` (food-admin) returns `{eligible_count, suggested_day_count, name, cooking_dates, wish_deadline}` and the "Opret periode" modal auto-prefills (editable) from it. The seeder reuses the same helpers. Initial resident flags were seeded from the cooking team's roster in `users/migrations/0012_seed_food_team_flags.py`.

### Too few cooks shortens the period, it never thins the teams

The pool moves between cycle creation and generation — people set `is_unavailable` on their wish, or get exempted, after the admin picked the dates. So `TeamGenerator._trim_dates_to_capacity()` re-applies the `eligible // 6` rule at generation time and **drops dates from the end** until every remaining team can be full (overflowing to 7). Dropped dates are *not* closed food days and need no admin action: `cycle_planning.suggested_start_date()` starts the next period the day after this cycle's last cooking date, so the leftovers are simply the first dates of the next cycle. `save_teams()` therefore writes the trimmed list back to `cycle.cooking_dates` — without that the next cycle would skip past them.

Anyone whose wish covered *only* dropped dates is stood down for this cycle rather than forced onto a day they said they couldn't do; they're named in a warning and are first in line next period. The dropped dates come back in `TeamGenerationResult.dropped_dates` and the admin sees them in the result modal.

### Wish-based allocation

Users declare which dates they're available to cook. Without a usable wish we fall back to the weekdays they set as `default_cooking_days` on their profile ("ugedage jeg typisk kan lave mad") — a standing answer to the same question. Only someone who has said nothing at all counts as available on every date. It does shrink the pool the generator has to work with, which is the deliberate trade: a Tuesday person who forgot the deadline is better served by their own standing answer than by being treated as free every day. A wish with `is_unavailable=True` opts the user out of *that cycle* entirely (distinct from the permanent `is_exempt_from_food_teams`). The generator in `services/team_generator.py` assigns people to teams respecting constraints.

### Generator algorithm (ported from the `~/Desktop/madhold` CLI)

`services/team_generator.py` is a faithful port of the standalone scheduler. Key points:
- **Unit-based**: couples (two housemates both flagged `prefers_cooking_with_housemate`, scheduled on the *intersection* of their wishes) and singles go through one ordering — fewest options, then head-chefs first, then over-50 first — placing each on the least-filled valid date. This beats "couples first".
- Repair pipeline: swap-repair for unplaced people, overflow (team_size+1), then rebalance passes for over-50 and head-chefs.
- **Auto-escalation**: if anyone is unplaced, the whole assignment restarts with `max_old_per_day += 1` up to a ceiling (4). Tunable via class constants (`TEAM_SIZE`, `OVERFLOW`, `MAX_OLD_PER_DAY_START/CEILING`, `MAX_HEADCHEFS_PER_DAY`, `REBALANCE_ITERATIONS`).
- **Eligible pool** = `utils.food_team_pool()`: residents (active, with a house) who are
  not children (`utils.madhold_residents()`) and not on a pause — the same pool as `cycle_planning.eligible_food_team_count()`, the admin
  roster, the period-opening notice and the wish nudge. A resident who has moved out
  has no house (a handover, `apps/houses/handover.py`, takes it and later deactivates
  the account), and an admin or test account has none either; neither may be planned
  as a cook. Given the period's first cooking day (`food_team_pool(starting)`, also
  `madhold_residents(starting)`), the pool leaves out residents whose handover moves
  them out on or before it, so they get no wish invitation or nudge and don't count
  toward the day count. Someone who moves during the period stays in and is only
  planned before the day they move (`leaving_dates()`), with a warning in the result. A new resident starts with a
  pause that lifts itself after a month (`User.food_team_pause_until`).
- **A couple we can't pair up is split, not refused.** Only one housemate flagged, or
  no date they can both cook: both are scheduled separately and named in a warning the
  admin sees in the result modal. Two people's wishes overlapping is the lucky case,
  not the normal one, so a single pair of ticked boxes must not stop the plan for ~90
  people.
- **Refuses rather than quietly compromises**, but only for one thing: a final plan
  whose short teams could still have been filled from the surplus raises
  `SchedulingError` — that is a bug in the generator, not in the sign-ups. Nothing is
  saved and the cycle stays in `COLLECTING_WISHES`. Teams that are short because too
  few people signed up are an input problem and only warn.
- **`balance_team_sizes()`** evens a 7/5 split into 6/6 after placement. A 1-for-1
  switch can't fix that (it preserves both sizes), so it searches for a *chain* of
  wished-for moves (up to `MAX_MOVE_CHAIN`) ending on an under-full date; only the
  two ends change size. Couples are placed as a pair and are never moved singly.

### Children with an account

Some children have accounts, and some of them are adults by age (grown-up children
living at home), so the birthdate can't tell. `User.is_child` says it outright: a child
is never a cook, never invited to give wishes and never asked about a pause
(`utils.madhold_residents()` leaves them out; `food_team_pool()` builds on it). A food
admin sets it from Beboeroverblik (PATCH `admin/roster/<id>/` with `is_child`), or it can
be set in the Django admin under House. The roster still returns children, and the
overview lists them on their own, so the flag can be undone.

### Checking a plan before it is published

`generate-teams/` returns the plan itself in `teams` (date, then each cook's name, house
number and flags), on a dry run as well as a real one. "Generer hold" always runs a dry
run first and shows the plan in the result modal ("Forslag til hold"), with a CSV
download (semicolon-separated with a BOM, so Danish Excel opens it as columns). A dry run
saves nothing and notifies nobody. The plan is published only from that preview, with
"Godkend og send ud" ("Godkend før deadline og send ud" before the wish deadline, which
sends `before_deadline`). The result carries `plan_hash`, a fingerprint of who cooks on
which date; the approval sends it back, and the real run saves only if it still computes
that plan. The generator is deterministic, but someone can change a wish between preview
and approval: then nothing is saved and the response is the new plan with
`plan_changed: true`, shown again for approval. A request without `plan_hash` (the
Django shell, older clients) saves whatever it computes. More than
`TeamGenerator.MAX_COOKS_PER_HOUSE` (2) cooks from one house is a warning, not a
constraint. It usually means a child who isn't marked, so the warning and the
Beboeroverblik alert name everyone in that house.

### Team constraints

- Target 6 members per team (overflow to 7)
- Max 2 over-50 members per team (auto-escalates if needed)
- At least 1 head chef per team (max 3)
- No same-house members unless `prefers_cooking_with_housemate`

### Switching shifts (three mechanisms)

1. **Bytte (1:1 swap)** — `TeamSwapRequest`: accepting atomically swaps both memberships and cancels other pending requests *and open broadcasts* on either membership (a broadcast left open pointed at a membership that now held the other person, and accepting it moved them without asking). The status and both memberships are read inside the transaction (SQLite IMMEDIATE), so two accepts of requests on the same day can't both run on stale rows. Requests expire with their day: a request where either day is before today can't be created or accepted, isn't listed, and `can_accept` (true only for the target of a pending, unexpired request) drives the Accepter button and the Bytte badge. The target is notified when the request is created, and the requester when it is answered — a 1:1 bytte goes nowhere without the other person's answer, so a silent row in the Bytte tab was the same as no request. The answer notification takes the responder as an argument rather than reading `target_membership.user`: an accepted swap moves the users *between* the membership rows, so afterwards that field holds the requester.
2. **Overtag (takeover/favour)** — `POST teams/takeover/` reassigns a membership to the requester and records a `TeamFavour(creditor, debtor)` honour-system ledger ("you owe me one"). See `favours/` + `favours/<id>/settle/`.
   Pass `settle_favour_id` to go the *other* way and work off a favour you already owe: the shift still moves, but that debt is marked settled instead of a new one being minted in the taker's name (validated: only the debtor, and only against the creditor's own shift). `favours/<id>/repay-options/` lists the creditor's upcoming shifts for that picker, minus days the debtor already cooks.
   Taking a shift is **unilateral** — the other person only finds out afterwards — so the UI deliberately does *not* offer it beside every name on every team. It appears where someone has asked to be relieved (an incoming bytteanmodning) and in "Jeg skylder", where it settles up.
   Because it is unilateral it gets its own notification type, `FOOD_TEAM_SHIFT_TAKEN` ("Din maddag er overtaget"), which names the ledger consequence both ways round. It is deliberately **not** routed through `notify_food_swap_request`: that toggle is labelled for *requests* you may ignore, and this is a change to your own calendar that has already happened, so it has no opt-out.
3. **Broadcast bytteanmodning** — `SwapBroadcast`: the requester offers to take any of several dates; candidates (who indicated availability for the offered date via wish or `default_cooking_days`, and currently cook one of the requester's dates) are notified. First to accept performs an atomic swap — after re-checking inside the transaction that the sender still holds the day they offered (otherwise the broadcast is closed and the accept refused) and that neither day has passed. An open broadcast for a past day isn't listed. NOTE: JSONField `__contains`/`__overlap` lookups are unsupported on SQLite, so candidate matching filters in Python.

### Self-service & test tooling

- `my-food-profile/` (GET/PATCH) lets users set their own `can_be_head_chef`, `prefers_cooking_with_housemate`, `is_exempt_from_food_teams`, `default_cooking_days`, `food_team_pause_reason`.

### Over 50 comes from the birthdate, not from a second question

`User.is_over_50_effective` is what the generator and the admin roster read: the age from `User.birthdate` when we have one (107 of 109 residents do), and only otherwise the stored `is_over_50` flag. Nobody has to keep a second copy of their own age current, and nobody quietly ages out of the balancing rule. The profile page therefore only shows the "Jeg er over 50" switch to residents without a birthdate (`has_birthdate` on `my-food-profile/` says which), and PATCHing `is_over_50` for someone whose birthdate we know is rejected rather than silently ignored.

### Two ways of sitting out, and the reason for each

Deliberately separate, and the overview keeps them apart:
- **`User.is_exempt_from_food_teams`** — set on the person, lasts until they turn it off ("Jeg holder pause fra madhold"). Not framed as permanent: a season away uses the same switch.
- **`FoodTeamWish.is_unavailable`** — this period only, from the wish; resets with the cycle.

**One reason for both**, and it lives on the person: `User.food_team_pause_reason`. A reason stored on the wish would die with the cycle, so the organiser could never come back and ask whether the break is still needed — which is the whole point of recording it. Both the profile switch and the wish form write to this one field, and the wish form does it **in the same request as the wish** (`FoodTeamWishCreateUpdateSerializer`, write-only `pause_reason`, one transaction): the wish and the pause are one answer to one question, so the client is never asked to keep two calls in step. Submitting a wish with real dates is how someone says they are back, so it lifts `is_exempt_from_food_teams` and clears the reason — leaving the pause on would have the generator skip a person who just signed up while their wish sat there looking submitted. The wish remembers that it did (`FoodTeamWish.lifted_pause` + `lifted_pause_reason`), so correcting the same wish to "kan ikke" gives the pause and its reason back (a new reason sent with the correction wins). The wish form says so before you submit. `FoodTeamWish.comment` was removed (it was never non-empty).

### Wishing on behalf of the household

A household often settles its wishes at one kitchen table, so anyone may answer for the housemates who are asked themselves (`utils.wish_housemates`: same house, no children, not moved out by the period's start). `POST my-wish/` takes `for_user` (answer for that person instead of yourself) and `also_for` (the same answer for more of the household); everyone is saved in one transaction and each gets their own pause settled exactly as if they had submitted it. `GET my-wish/?for_user=` reads a housemate's wish, and `GET wish-household/` returns who you can answer for with `on_pause` and `has_wish`, so the form can say before submitting that a pause is lifted or an answer replaced. A housemate's pause *reason* is deliberately not returned: it is written for the madhold-ansvarlig.

When an admin opens a new period (`POST cycles/`), `tasks.notify_residents_of_new_cycle` splits the house in two. Everyone who is in gets `FOOD_TEAM_WISHES_OPEN` ("der er åbnet for madholdsønsker", linking to `/madhold/oensker`); everyone with a standing pause is asked whether it still holds instead (`FOOD_TEAM_PAUSE_CHECK` → `/madhold/profil`). Nobody gets both — the question depends on whether you are participating. Wishes opening is the last moment where either answer can still change the plan, and a pause set months ago is otherwise never revisited; doing nothing keeps the pause on.

`GET admin/roster/` (food-admin) returns `{cycle, residents}` where each resident carries both states with their reasons, plus `house_number` and `has_submitted_wish`. Wishes for the period are prefetched into serializer context, so the roster is two queries, not one per resident. The **Beboeroverblik** section at the top of the Admin tab renders it: holder pause / ikke med i denne periode / chefkokke / vil lave mad med medbeboer, The wish comment is only asked for when someone marks themselves out of the period — the date picker already says precisely when they can cook, so a free-text note about availability only repeats it.

The old `User.food_team_comment` was removed: it was labelled "til madhold-ansvarlig" but exposed only on `my-food-profile`, so its only reader was its author. It was empty for all 111 users.
- `python manage.py seed_food_teams_test` builds a 16-day cycle, optionally configures flags (`--headchef-pct`, `--couples`, etc.), simulates wishes (`--wish-pct 70`), and `--generate`s. Dev only.

### Today action box & team notifications

- `teams/today/` returns whether you're on today's team, the members, the recipe-folder URL, and per-dish recipe links (parsed from the week folder's spreadsheet — sheets `Ma1/Ti2/…`, dish name from cell C1 since cols A/B are hidden ingredient columns; see `services/recipe_sheets.py`).
- `teams/<id>/notify-takeaway/` and `teams/<id>/notify-leftovers/` (image upload supported) broadcast to the community, gated by the new notification preferences. A day-before reminder fires via a 20:00 periodic Huey task.
- **Take-away is collected at 17:30** (`constants.TAKEAWAY_STANDARD_TIME`), so "Takeaway er klar" is only news when the food is ready earlier. The team can announce ahead of time: `notify-takeaway/` takes an optional `ready_at` ("17:15"), stored on `FoodTeam.takeaway_ready_at`, and the notification says "Takeaway klar kl. 17:15 … kan hentes fra kl. 17:15". It goes out at once rather than at that time — people need the warning before the food is ready, and an immediate send keeps it to one notification with no scheduled task to lose. A time at or after 17:30 is refused (it tells nobody anything); a time already passed counts as "ready now". `teams/today/` returns `takeaway_ready_at` so the sent button reads "Takeaway klar kl. 17:15". The action box offers fixed choices, "Nu", 17:10, 17:15 and 17:20 (`utils/takeawayTime.ts`, only those still ahead); the API itself takes any time before 17:30.
- The madhold notification types in full: `FOOD_TEAM_REMINDER` (20:00 day before, cook + household) · `FOOD_TEAM_TAKEAWAY_READY` · `FOOD_TEAM_LEFTOVERS_READY` · `FOOD_TEAM_SWAP_REQUEST` (broadcast sent, 1:1 request sent, either answered) · `FOOD_TEAM_SHIFT_TAKEN` · `FOOD_TEAM_PLAN_READY` · `FOOD_TEAM_WISHES_OPEN` (period opened, and the pre-deadline nudge) · `FOOD_TEAM_PAUSE_CHECK`. Only the first four have preference toggles; see `apps/food/test_madhold_notifications.py` for what each one promises.

### The household, not just the cook

A shift is a household's evening, so both halves of it are told about it:
- Every team list is **upcoming-only** — `teams/`, `teams/my/` and `teams/housemates/`. A day that has been cooked is done with, and returning the history put the oldest maddag at the top of "Mine hold" and pushed the next one further down every period.
- `teams/housemates/` lists the upcoming teams the other residents of your house cook on. Days you cook together are left out — "Mine hold" already shows those, with both names on the card. The page merges these into the Mine hold list by date rather than heading a second list.
- Every team list (`teams/`, `teams/housemates/`) carries `members_preview`: the team member by member with name, house number, avatar, `is_own` and `is_housemate`. Mine hold and Alle hold both print the whole team as faces with names and no fold-out (it only ever held the same names), with your own house in bold — on a household day that bold name is what says why the day is listed at all. Each face links to `/profil/<id>`. `members_display` stays for the one place a single dimmed line is all that fits: the bytte date picker.
- The 20:00 reminder task notifies each cook and then the rest of each cook's house (`notify_food_team_housemate_reminder`, "Anna har madhold i morgen"). It reuses `FOOD_TEAM_REMINDER`, so one preference governs both, and it skips housemates who are on the team themselves — nobody gets two reminders for one evening.

Mine hold offers your maddage for your own calendar: `teams/my/ical/` is the same list as `teams/my/` as one .ics download, and `teams/<id>/ical/` is one of those days, behind the icon on its card (`services/team_calendar.py`). Every event runs 15:00-20:00 Danish time (`constants.FOOD_TEAM_CALENDAR_START/END`). It downloads the same way as the event .ics. It is a one-off file and not a subscription, so a day swapped later has to be corrected in the calendar by hand; the toast after the download says so.

Every card on Mine hold and Alle hold has "Skriv til madhold" (`useWriteTo` in the frontend): it opens the chat that has exactly that team already, or "Ny besked" with the team as recipients (passed as router state), so nothing is created until the first message is sent and a second tap doesn't start a second group chat. No backend: it is the ordinary conversation endpoint.

"Household" is the house (`utils.housemates_of`); that is the only grouping the app has, and what "min medbeboer" already meant here.

## Menus come from Google Drive

Google Drive is the **source of truth** for weekly menus. Cooking teams write menus as .docx files in a shared Drive folder. The app fetches and caches them via `services/drive_menu.py` (`DriveMenuCache` model, 12-hour TTL). The app never creates or edits menus — it only reads and displays them. Lookup is by ISO week number + year.

One refresh (the "Opdater fra Google Drive" button, the 4-hourly task, or a stale read) updates everything the app shows from a week's folder: the overview (`*_menu`), the per-day pages (`daily_front_pages`, parsed from the same .docx download) and the recipe spreadsheet (`recipe_sheets`, re-read with `force_refresh`). The last two used to be cached once and never re-read, so a dish changed in Drive stayed old on "Dagens forside" and "Ugens opskrifter" (uge 49, 2026).

## Stats are computed, not stored

`DailyRegistrationStatsView` computes totals on the fly: active registrations + virtual contributions (pre-deadline) - available tickets + claimed ticket adjustments. Bucketed by dining_option x seating_time.

## Key Files

| File | Purpose |
|------|---------|
| `models.py` | All 11 models |
| `serializers.py` | Validation logic, deadline enforcement |
| `views.py` | API endpoints (~1,460 lines) |
| `constants.py` | Day names, ticket sale cutoff |
| `pricing.py` | Date-anchored portion price resolution |
| `tasks.py` | Thursday materialization task |
| `services/team_generator.py` | Team generation algorithm |
| `services/drive_menu.py` | Google Drive menu fetching |
| `urls.py` | 20 URL patterns |
