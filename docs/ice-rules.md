# How IceBuddy combines ice reports

Plain-language rules for the lake average, the map blend, pins and thin spots. The code is `stats()`, `spotOf()` and `drawSpots()` in `src/main.js`; `supabase/functions/notify-alerts` uses the same averaging for alerts.

## Which reports are used
- The date picker sets which reports count: Current ice (last 30 days, the default), Last 24 hours, Last 7 days, This winter, Last winter, All dates, or picked dates.
- Hidden reports (removed by a moderator, or 3+ "looks fake" with more fakes than vouches) never count.

## Trust (multiplies everything below)
- Confirmed (more vouches than disputes): x1.25.
- Normal: x1.
- Disputed (more disputes than vouches): x0.5.
- Flagged by the server: x0.25.
  - Outlier: at least 3 other people reported on the lake in the 72 h before, and this one is more than max(4 in, 50%) off their median. The flag stops counting once 2 more reports agree with it (rule 2).
  - Burst: more than 10 reports in 10 minutes from one person. One vouch clears it.

## 1. Growth: newer reports replace older ones
- An older report fades only behind a **newer report at least about as thick** (no more than 1 in thinner).
- How fast it fades depends on its thickness, because thin ice grows fastest (Stefan's law). The time constant is 6.7 h per inch, from 12 h to 96 h. So a 2 in reading is about an inch out of date in ~13 h, and a 12 in reading in ~80 h.
- Each additional newer, thicker report (at least 12 h newer) halves an old report's weight again. Three newer 18 in reports wipe out older 12 in reports quickly.
- Reports from the same outing count equally.
- A **newer thinner report never replaces an older thick one**. Ice rarely thins until it starts breaking up, so a thin report after thick ice is treated as a possible bad reading or a local thin spot (rules 2 and 3).
- The app never guesses ice thicker than someone measured. It has no past temperatures, and guessing too thick is the dangerous mistake.

## 2. Odd ones out count less until others agree
- Each report is compared with the rest of the lake, leaving out the reports that agree with it. The rest's average is allowed to grow with time (at a fast but possible rate).
- If a report is more than **max(3 in, 30%)** away from that, thinner or thicker, it counts **x0.25**.
- It counts fully once **2 more reports** (3 in all) within **max(2 in, 20%)** of it are made within 48 h of it, anywhere on the lake, or once someone vouches for it.
- Example: a lake at 10 in gets one 5 in report, and the average moves to about 9.7 in. If two more reports of 4.5–5.5 in come in, the average drops to about 8 in.

## 3. Thin spots on the map
- Every report **under 4 in**, and every odd thin report (rule 2), gets a solid dot about **25 yd across** at its spot, in its thickness colour. The dot never gets smaller than a few pixels, so it shows at every zoom level, even statewide.
- A single report's dot is solid at first and fades over about a day (time constant 24 h).
- When **3 or more reports within 150 m** agree within max(2 in, 20%) inside 72 h, the dot gets a halo and stays bright about 3 times longer (time constant 72 h).
- **Newer, thicker reports within 150 m** clear it. With as many of them as the spot has reports (up to 3), it drops to faint. Fewer of them fade it part way.

## Map blend and pins
- The blend colours each spot from nearby reports using the same rules, but a report only gives way to newer reports **within 2 km**. A new report at one end of a big lake doesn't erase an old one at the other end.
- How solid the blend looks depends on how recent the reports near it are.
- Pins: the newest are drawn on top and win taps. Pins replaced by a newer report within 2 km shrink and fade. Thin spots (rule 3) that nothing has cleared are the exception: their pins stay full size with the number showing and are drawn on top, so thin ice is never the faintest pin. Flagged or disputed pins get a dashed amber ring.
- When a lake's reports are 8 in or more apart, the list and the lake card show the range (3–12 in) in place of the average, which moves to the lake card's last line. The lake gets no single color on the map, its small dot takes the thinnest report's color, and sorting by thickness goes by the thinnest report.
- Zoom: under 7.8 shows lake averages, 7.8–10.1 the blend, over 10.1 individual readings. Thin spot dots show at all of them.
- A lake with no report in 4 days is marked "Stale".

## Editing a report

The poster can edit their own report (thickness, snow, ice type, note, photo) from its pin. The lake, spot and time can't change; to move a report, delete it and post again. An edited report shows "edited". A new thickness clears earlier "I saw this too" votes and is checked again for being far off the rest of the lake; "Doesn't match" votes stay. Flags, vote counts and hiding stay server-only. See supabase/migrations/20261212_edit_own_reports.sql.
