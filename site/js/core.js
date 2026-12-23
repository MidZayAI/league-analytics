/* App state, data loading, routing and identity helpers (logos, franchise colors, headshots). */

// Short explanations shown behind the ⓘ buttons
const GLOSSARY = {
  winprob: 'Chance to win from 10,000 simulations of the rest of the week: each player\'s projected average, chance to play, and the games cap.',
  proj: 'Projected final score (average of the simulations) and the range most finishes land in (10th–90th percentile).',
  cap: 'Weekly games cap = 38 games per 7 NBA game days, rounded. Games past the cap don\'t count (league rule: never cross it). In a bye week (no matchups) nothing counts and there’s no cap to fill; advice switches to the next week with games.',
  agreedCap: 'When ESPN\'s cap can\'t be changed, the league can agree on a lower one for a week; the site then projects and grades with the agreed cap and tags any team that goes over it.',
  start: 'How often this game makes the lineup in the simulations, given the remaining cap and better options that day.',
  upset: 'Upset: the winner had under a 35% chance before the week started.',
  luckhub: 'Total luck, in wins = player luck + schedule luck. Player luck: points gained or lost to injuries and rest and to players beating or missing their projections, turned into wins by how many more (or fewer) teams your score beat because of it. Schedule luck: your actual result minus the share of the league your score beat that week (losing with the 2nd-best score is bad schedule luck). The chip ranks a team\u2019s luck per week against every team-season since 2021-22 (50 = typical). Health luck is a separate, fuller look at injuries (long injuries counted all the way through, even after a drop) and isn\u2019t added in. Luck explains what happened; it isn\u2019t a truer record. Across past seasons, taking player luck out of the first half predicted the second half no better than the real scores did.',
  playerluck: 'Player luck: points gained or lost to injuries/rest and to players beating or missing their projections, as a percentile of every week since 2022 (50 = average; schedule not included). In wins, that luck is how many more or fewer teams your score beats: about what the table shows, more when scores are bunched near yours (then you’ll see a Timely luck tag). It describes what happened: some of it is our projections being off about a player, so don’t read it as the team’s true level.',
  healthOutlook: 'Each player on today’s rosters is simulated game by game for the rest of the regular season. New absences start at a rate set by how much he has missed this season and in past seasons; each one lasts a length drawn from real NBA absences since 2022. Players out right now finish their current absence first (the longer it has run, the longer it tends to last). The cost each week is the best lineups under the games cap with everyone healthy minus with who’s available. Calibrated so the league as a whole loses about as much as past seasons did after this point. Dropped players don’t count here; pickups and trades will change it.',
  health: 'Health luck: what missed games cost each team, compared with what a roster like theirs normally loses. Injury cost = the week-start roster’s best lineups under the games cap with everyone healthy, minus with who actually played. A missed game costs the player\u2019s points minus the next-best option\u2019s, because the cap game goes to someone else on the roster, or to a replacement-level free agent when the roster runs out (the same rule as Who played; every season was redone this way on Dec 22, 2026). Long = absences inside a run of 3+ straight missed games; short = rest days and knocks. Unlike Who played (which only counts surprises each week), a long injury counts the whole way through, and a player who got hurt keeps counting for the team that had him until he plays again, even if they dropped or traded him. Not counted: players picked up while already hurt, and players out from day 1 (known at the draft). Normal = each player’s sit rate over the two previous seasons. The chip is a percentile vs every team-season since 2022-23 over the same number of weeks (50 = typical). Wins = how many results your injury luck (minus your opponent’s that week) likely flipped.',
  matchupluck: 'Matchup luck: your result (win = 1, loss = 0) minus the share of the league your score would have beaten that week. +0.9 W = won with a score most teams beat; −0.9 W = lost with a score that beat almost everyone.',
  badbeat: 'Bad beat: lost while scoring in the top half of the league that week.',
  flipped: 'Hot/cold flip: with every player at his season average, the other team would have won.',
  coachloss: 'Coaching loss: the team\'s own best possible lineup (same players, same cap) would have won.',
  breakdown: 'Pregame expected (every cap game filled) → availability (who played: a missed game costs his points minus the next-best option) → roster moves → lineup & cap → breakouts (season level vs. expectation) → hot/cold (week-to-week swings). Always adds up to the real score.',
  sofar: 'How this week\u2019s score happened, from what was expected to the scoreboard. Expected = each game\u2019s pre-game projection (DraftKings line, Sleeper and our model, calibrated to how players actually scored) \u00d7 the chance he started. Weeks before the betting lines were collected (before Oct 29, 2026, and every earlier season) use our projection model instead: each player\u2019s form up to that morning, nothing later. Expected assumes every cap game gets used, by a replacement-level free agent if the roster runs out. Mid-week it covers only the cap games used so far; games still open keep their value. Then: who played (injuries and rest), where a missed game costs his points minus the next-best option\u2019s, since the cap game goes to someone else (a 61-point star out, with 30 as the next-best option, is \u221231, not \u221261; every past week was redone this way on Dec 22, 2026, so older shared images show different numbers); pickups, judged against a replacement-level free agent that week (about the 105th-120th best player); lineup & cap choices; unused cap games, each costing what that free agent would have scored; and points vs projection in the games that counted. A tag on vs projection says how that total happened (one-man heater or slump, spread across the roster, or a big game hidden by the rest); it’s flavor only, since luck and wins use the total. The luck percentile combines who played and vs projection: 50 = an average week, under 15 = very unlucky, over 85 = very lucky. Still playing = games in progress, moved into the steps when final. The bars show where each step ranks among every team-week since 2021-22 (per game): luck steps say how lucky, decision steps how good.',
  odds: '10,000 simulations of the rest of the season: every remaining game played from each roster’s projected strength, this week’s game from the live forecast, then the playoff bracket. Ties in the standings use head-to-head record, then points for. Clinched/Eliminated are exact math, not simulations.',
  yardstick: 'How big is a number: every \u201cpts a week\u201d on the site is a team\u2019s edge over the league average, held over a season. In this league about 620 points over a season buy one extra win, so +50 pts a week \u2248 +1 win a season, +25 \u2248 half a win, and +100 \u2248 2 wins. Season point totals read the same way: +300 \u2248 half a win. Hover or tap a number for its win chance vs an average team, extra games\u2019 worth a week and where it ranks among every team-season since 2021-22.',
  power: 'Power score = who wins from here: expected points per week over the next 4 weeks, as a gap to the league average. Six ingredients, each a gap to the league average and weighted by how well it predicted the next 4 weeks in league history: Talent (current roster at full strength, rest-of-season projections), Health (what current injuries take off), Scoring (points per game counted this season \u00d7 the cap), Form (last 3 weeks), Manager (Decisions vs a typical manager in the same spots) and Schedule (next 4 weeks\u2019 games, caps and injury returns vs the team\u2019s average week; counts in full). Movement shows the two ingredients that changed most in the last week. Playoff weeks = expected points per playoff week (those weeks\u2019 games and caps, injured players returning). Grades come from the chance the score beats each other team in a typical week (A = wins about 70%+ of matchups, C = about 50%, F = under 30%). Management grade ranks four things within the league: lineup efficiency (actual vs best possible), bad starts (counting a player while a benched teammate who played, eligible for the slot, was projected 8+ points better that morning), waiver points above replacement per week, and droppable players (3+ points per game below the best free agent and worth 5+ points a week under the cap).',
  projections: 'What each player was projected for, using only what was known beforehand. Since Oct 29, 2026 it is a blend of DraftKings player props (turned into fantasy points), Sleeper\u2019s projection and our own model, scaled so rostered players score what it says on average. Earlier weeks and seasons use our model alone, as of the start of each week: the average of two formulas (season form, and recent minutes \u00d7 scoring rate), centered using the other seasons\u2019 results. On Dec 13, 2026 every past week and season was redone this way, so older shared images may show slightly different numbers. Average miss = how far off a typical game was, either way; one NBA game swings a lot, so 11\u201312 points is normal. Beat % near 50 means the projections aren\u2019t tilted high or low.',
  variance: 'Boom/bust = how much a team’s weekly score swings around its own pregame expectation, compared with the league’s typical team that season (1.0× = average, 1.5× = half again as swingy). Underdog / favorite = games where the pregame win chance was under 45% / over 55% (the site’s backtested pregame model; early seasons and a few weeks use an estimate from both teams’ pregame expected points). Wins vs odds = actual wins minus the wins the pregame odds expected, over every regular-season game: plus means results beat the odds. Underdogs want swings, favorites don’t: a swingy favorite loses more often than it should.',
  depth: 'Top 2 share = share of the team’s counted points (regular season) scored by its two highest-scoring players. Short-handed weeks = weeks one of its top 3 scorers missed 2+ of his NBA team’s games while on the roster (injury, rest or suspension). Per cap game = points ÷ that week’s games cap, so empty cap games count against you. Drop = short-handed weeks vs full-strength weeks: a small drop means the bench and the waiver wire covered for the stars.',
  process: 'Process (across) = your lineup and cap calls judged with only the projections known before each week: points per counted game you gained or lost vs starting the highest-projected games (the Lineup & cap step in the week breakdown, no hindsight). Results (up) = the Coaching Rating: share of the hindsight-best lineup you actually scored. Dashed lines = league average. Top right = good calls that paid off; bottom right = good calls, bad breaks (the right players sat or flopped); top left = lucky breaks; bottom left = rough. Regular season.',
  oppSplit: 'Split of what your opponents scored vs the league average that week. Roster strength = their pregame expected score (who they had, chance to play, the games cap) vs the league average pregame expectation that week. Their luck = everything after the week started: injuries, hot and cold games, breakouts and their lineup calls, vs how the whole league did against its own expectations that week. The two add up to the total. Regular-season weeks with a pregame expectation.',
  elo: 'Elo: every franchise (owner) starts at 1500 and trades points with each opponent after every game: beat a higher-rated team and you gain more, lose to a lower-rated one and you drop more. Bigger win margins (vs that season\u2019s typical margin) move ratings more, and favourites gain less for expected wins. Regular season plus playoff games where both teams were still trying. Each new season every rating moves a third of the way back to 1500, since rosters reset at the draft. About 1600 = clearly strong, 1400 = clearly weak.',
  tend: 'How this owner runs a team. Adds = waiver and free-agent pickups after opening night, per week. Kept 2+ weeks = share of those adds still on the roster two weeks later (streamers score low). Trades = trades the owner was part of. Reaction: ESPN doesn\u2019t keep old injury tags, so a player \u201cgoing down\u201d = one of the team\u2019s top 8 scorers missing 2+ straight NBA games while rostered; reaction = days until the team\u2019s next add (none within 14 days = no move). Heavy streamers look quick because they add constantly. Picks cut = own draft picks dropped within 4 weeks of opening night. From picks = share of counted points scored by the owner\u2019s own draft picks. Ranks are among owners that season (or all owners, all seasons).',
  sticky: 'Year-to-year stickiness: for every owner who managed back-to-back complete seasons, compare their percentile on a stat one season with the next (Pearson r). Near 1 = the same owners finish high every year, so it reflects skill or habits. Near 0 = it resets each season, so one good year says little about the next (mostly luck, or rosters that change). Negative = high one year, low the next. Uses adjusted percentiles (win % is raw), regular season, and skips teams that stopped managing. Whiskers = a 90% range for r: with only about 25 season pairs, anything whose range crosses 0 can’t be told apart from noise. Talent can look negative because rosters reset at the draft.',
  report: 'Each grade is a percentile against every team-season since 2021-22 (teams that stopped managing left out): A = top 15%, B = next 25%, C = middle 25%, D = next 20%, F = bottom 15%. Only skills get letters: Process (lineup and cap calls judged on the projections you had), Coaching (share of the hindsight-best lineup), Depth (how well you scored when a top-3 player missed games), Elo (rating vs every season-end rating) and Injury response (how often you added someone within 3 days of a top scorer going down). Overall = the average of those percentiles. Luck rows use luck words instead, and style rows are neither good nor bad. During a season the numbers are so far, so they move a lot early on.',
  streamLive: 'This week’s best add/drop, judged in playoff odds (title odds once your playoff spot is settled). This week = how much the added points raise your win chance × what a win is worth to you right now. Rest of season = the points the dropped player would still count for you over a waiver pickup, in full if a rival claims him (league history: about half of good drops) and only a few days’ worth if nobody does, since you can re-add him after waivers. Rival grabs him = what he’d add to the team most likely to claim him, as your odds. If someone sits = if a shaky player misses his next game, the best extra move then and whether it’s worth it. Coin flip = under 1 point of playoff odds either way. Free add = an injured player can move to an open IR slot, so no one is dropped. Only games that haven’t started count, and a waiver claim can’t play until the day after it clears.',
  stream: 'Should you drop a player to stream someone with more games? Streaming adds points this week; dropping costs the points he’d still have counted toward your cap the rest of the season, above what a waiver pickup would. In a close week a point now and a point later are worth about the same, so stream when this week’s gain beats that long-run cost. Lopsided weeks barely move, so they rarely justify a drop. Who’s safe to drop compares every player with the waiver wire right now (the 3rd-best healthy free agent, a level you can count on finding). Claims come from league history: how often a dropped player this good was picked up by another team within a week, weighted toward this season (14-man rosters, thinner wire).',
  comps: 'Finished team-seasons whose numbers look most like this one. Style compares how a team plays: swings, reliance on its top 2, adds per week, how long adds stick, trades (pro-rated for a season in progress), early cuts of its own picks, points from its own picks and cap use. Skill compares how well a team is run: talent, decisions, pickups, lineup & cap, unused games and process. Style + skill blends the two, half and half. Each stat is a percentile vs every finished team-season; % similar = 1 - gap / twice the typical gap, so 50% is a typical pair of teams and 75%+ is very close. With only ~35 finished team-seasons, 70%+ is a strong match.',
  explorer: 'Every team-season since 2021-22 with every stat on the site. Each cell shows the value and its percentile: vs every finished team-season (All-time) or vs that season only (Within season). Blue = good or lucky, red = bad or unlucky; violet = style (more, not better). Pick a preset, swap any column with its ▾, add columns with +, and tap a column name to sort. Tick up to 3 rows to compare them. The address bar always holds your current view: Copy link to share it, and this device remembers the last one. Per-week stats are points per week; teams that stopped managing are hidden unless you show them.',
  ranks: 'Regular season / With playoffs / Playoffs only: playoff weeks count only if the team was still in the title race, or (in a consolation game) still used 90%+ of the games cap; give-up weeks never count. In playoff weeks, all-play and schedule luck compare only against teams still trying. Playoffs only ranks each playoff run against every other one (about 30 since 2021-22, so it is noisy; one-week runs are hidden unless you show them). Arrows show how far a percentile moved vs the regular season alone. Every team-season (or team-week) since 2021-22, scored with the week breakdown. Each number is a percentile from 0 to 100 (50 = typical), per game played so short and long seasons compare fairly. Who played and vs projection are luck; Roster moves and Lineup & cap are decisions. All-time compares with every row on record. Adjusted removes each season\u2019s league average first, so a season where everyone had injuries (or where projections ran hot, like 2021-22 with no prior season to learn from) doesn\u2019t count for or against anyone. Small numbers under each percentile are the points behind it. Talent = proven roster strength (each week, the best possible lineup from players who actually played, valued at their season averages, vs that season\u2019s average); Luck = wins gained or lost to injuries, hot/cold games and the schedule; teams that stopped managing (3+ weeks with 15+ empty cap games) are hidden by default and never used as the comparison; Scoring = all-play (share of teams their scores would beat); Schedule = wins vs what those scores earned. Tap a team-season for its report, including the playoff run.',
  swings: 'Win chance: at the start of each day, the chance each team wins the week, from the score so far, games left under the cap, that day\u2019s rosters and each player\u2019s form up to then (nothing that happened later). Teams given 30% have won about 30% of the time. Sunday morning = the start of the matchup\u2019s last day. Drama blends how much the chances moved, how close it was on Sunday morning and how often the lead flipped, then ranks it against every matchup on record (90 = more dramatic than 90% of them). Clutch grade = wins above what the Sunday-morning chances expected, per matchup, graded against every team-season on record (A = top 15%, F = bottom 15%); a short record is pulled toward average so a lucky week or two can\u2019t make an A. A lead change = the favorite flipped (crossing 50% by more than 2 points). Each day\u2019s recap shows a team\u2019s points that counted, its best and worst counted game vs what was expected that morning, and regulars who sat.',
  injuries: 'Injuries: chances to play come from what’s been reported (ESPN’s fantasy news). A game-day status uses how often players with it played this season (doubtful 4%, questionable 50%, probable 86%). A reported timeline uses when players with one actually returned, about twice as late as stated, so “back Dec 26 – Jan 9” is the middle half of those returns. With no news, it goes by how often players out that long have returned. When a key teammate is likely to sit, players who historically gain from his absence get a boost — half of their measured with/without-him gain, which tested best against later games. Teammates with no history together (trades, signings, rookies) get an estimate from position and role: a same-position backup gains most.',
  waivers: 'Waiver wire: free agents ranked by projected fantasy points per game he plays (the games cap makes per-game quality what counts), in this league’s ESPN points scoring, over his games still to come this week and next. Each game blends our model (scoring rate × recent minutes, his season average and any teammate who is out), Sleeper’s projection for that game and the DraftKings lines, which count most once posted, about a day ahead. Free agents are then pulled down slightly, because the best-looking of 200 tend to be a little over-projected. “Rank by” re-ranks the list by any single source; players that source doesn’t cover go to the bottom. “split” = Vegas, Sleeper and our stats model are 6+ points apart. Typical game = where about half his games should land (checked on this season). Injured players likely to miss most games are listed separately as stashes. “Compare with my team” shows the per-game gain over your weakest healthy player, by the same source.',
  today: 'Today: free agents ranked only by DraftKings player props for today’s game (points, rebounds, assists, steals, blocks, threes), turned into fantasy points with this league’s scoring. Books re-price within hours of injury news or role changes, so this reacts faster than any season-average model. Turnovers and shooting aren’t priced, so they come from Sleeper’s projection for the game, scaled to the points line. “Since open” = how much the line-implied points moved since the line first came out. Pick your team for a start/sit list of your own players today.',
  longterm: 'Long-term: FP per game = FP per minute × minutes, projected separately and learned from five seasons of NBA game logs. Temporary bumps (a star teammate out short-term, hot streaks) are stripped out; ramp-ups, rookie growth and teammates out long-term are built in. Upside is calibrated so about 1 in 4 similar players reached it. Backtested on 2024-25 and 2025-26: rest-of-season error ~5.0 FP/g vs ~6-7 for season average.',
  draft: 'Draft grades: every player is ranked by total fantasy points over the season (his whole season, whichever team he ended up on). Spots gained = where he was drafted minus where he ranks: picked 37th, playing like the 9th-best player = +28. A hit is a pick that outperformed its draft spot. A player who barely mattered counts as replacement level instead of a huge negative. Letter grades are on points, not spots: each pick’s points above replacement vs what that draft slot usually produces (so a late-round miss costs what it really cost), per week, compared with every draft in league history (A = top 15%, F = bottom 15%). WAR details: points above a replacement-level player while on the drafting team, turned into wins. Waiver wire: pickups include players added before the season who weren’t drafted. Points that counted in the lineup from pickups, above what a replacement-level player (roughly the best free agent available) would have given in those same games, with replacement measured over the same weeks he was used (each matchup week ± one week). Verdicts: Big win = +100 or more, Helped = +25, Wash = within 25, Hurt = −25 or worse. A swung week = his edge over replacement that week was bigger than the final margin. Ones that got away = players a team dropped, with every game they’ve played since (any team) vs replacement. “Paid off” = pickups that beat replacement level; “played like #N” = his points per game while on your roster vs every regular that season. Waiver grades use points above replacement only, per week, compared with every team-season on record: filling a cap game with a replacement-level player is neutral, and a pickup who plays below replacement counts against you. “Cap games filled” = games only pickups could fill (shown for context, no credit); cap games left empty are counted under Unused games in Roster build. Roster build: every counted point by how the player got there (drafted, picked up, traded for); value = points above replacement in every counted game minus a replacement player’s points for each cap game left empty.',
  eliminated: 'Eliminated weeks: once a team is out of the title race (the consolation games, whether it lost in the playoffs or missed them) it usually stops setting lineups. Teams still alive use 99% of the games cap in the playoffs; eliminated teams about 75%. So an eliminated team’s week counts only if it still used 90% or more of the cap (about 1 in 5 do). Weeks that don’t count stay visible, tagged, but are left out of records, clutch grades, superlatives, percentiles and the head-to-head playoff record, and the whole matchup is skipped when either side gave up. Trades and pickups are judged in those weeks “as if on a contender”: every NBA game the player played vs a replacement-level player.',
  tradeGrades: 'Trade grades: every side of every trade since 2021-22, ranked against each other (A+ = top 3%, F = bottom). What counts is points that counted in your started lineup: the players you got plus whoever filled the roster spot, minus what the players you gave scored for the team that got them. Total = all of it, regular season and playoffs. Reg. season = per week, so early and late trades compare fairly. Playoffs = as if on a contender: the players’ NBA points in the playoff weeks vs a replacement-level player, so it’s fair whether or not the team was still alive (counted points are shown too, for weeks the team was still in the title race). On the day = how it looked when it happened: each player\u2019s projection that morning times his remaining games, so a low \u201con the day\u201d with a high total means it turned out better than it looked. Wins added = net points \u00f7 points per win that season. One-sided = players went only one way (the rest of the deal may have been a later move).',
  offerOwners: 'Built only from offers ESPN lets this site see in full (mostly ones involving the site\u2019s own team), so it undercounts teams that rarely deal with it. Sent / Received = offers made and received. Sent \u2713 = offers sent that were accepted; Said yes = offers received that were accepted. Lowball rate = share of offers sent labeled Fishing, Lowball or Insulting. Avg serious = average seriousness of offers sent (0\u2013100). Typical reply = median time to accept or decline an offer received; Fastest no = quickest decline. Hidden no\u2019s = declines ESPN shows without any details (offers between other teams). Best / worst no = the declined, ignored or withdrawn offer that would have hurt or helped most in hindsight.',
  offers: 'Trade offers come from ESPN\u2019s transaction log, which keeps every proposal and how it ended. ESPN only lets this site see full details for offers involving its own team (and a few others), so other teams\u2019 offers are mostly missing. Value on the day = each player\u2019s projection that morning times his remaining games (playoffs included), above a replacement-level free agent, so a throw-in worth less than a waiver pickup counts as nothing. Tilt = (value the sender gets \u2212 value he gives) \u00f7 both: Real offer \u2264 10%, Worth a look \u2264 20%, Fishing \u2264 35%, Lowball \u2264 55%, Insulting beyond; Overpay = tilted 20%+ toward the team receiving it. Seriousness (0\u2013100) starts from fairness, +10 if the talks continued (a counter or a new offer), \u221210 for an instant no (declined within 10 minutes), \u22125 if ignored until it expired. Tags: Persistent = asked for the same player in 3+ separate negotiations; Injury dump = offered a player who\u2019d missed his last 3+ games; Second thoughts = withdrawn within 15 minutes. Hindsight = what the players really scored from that day on (regular season + playoffs as if on a contender) above replacement, from the receiving team\u2019s side. Negotiations = offers between the same two teams within 3 days of each other that share a player; Counteroffer = the other side answered with its own offer, Sweetened = the same sender offered more, Re-send = about the same offer again, Revised = withdrawn and replaced within 30 minutes.',
  trades: 'Trade analyzer: real trades are found on ESPN (accepted, in review or processed) and measured exactly: the rest of the season is simulated with rosters before vs after, using the same random numbers, so the change in playoff and title odds is the trade alone. Value is cap-aware: with a weekly games cap, two good players can be worth less than one great one because they compete for the same cap games. Players are valued at their rest-of-season FP/g (temporary bumps removed). The builder estimates any what-if instantly from the same numbers.',
  lineup: 'Best lineup: every remaining game this week is worth (chance he plays × projected points), using the same per-game projection as the waiver wire and win odds. An exact solver picks which games to start: each starter fills one slot he’s eligible for (PG, SG, SF, PF, C, G, F, 3 UTIL), and total starts never exceed the games left under this week’s cap. It saves cap games for better days instead of starting everyone early. The pickup is the free agent whose add (dropping one of your weakest healthy players) raises this plan the most.',
  sourcecard: 'Every source is graded on the same games, using the last numbers it had before tip-off, against what the player scored. Only games he played count. “Too close to call” = once you allow for luck (95% range, resampling players), the gap to the best source could be zero. Our model was rebuilt on Dec 13, 2026, so earlier games are re-run through today’s version using only what was known before each game, without its boost for injured teammates. ESPN is its preseason projection; the season average is his average before that game. Updates with every data refresh.',
  projblend: 'Per-game projection: our model (scoring rate × recent minutes, his season average, plus a boost when a key teammate is out), Sleeper’s projection for that game, and DraftKings player props when posted (points, rebounds, assists, steals, blocks, threes, turned into fantasy points with this league’s scoring). Only our model gets the teammate boost: Sleeper and the lines already include it. The weights are re-fit as games are graded.',
  stakes: 'Odds if this week’s game is won vs. lost, from the same 10,000 season simulations (the live matchup forecast decides this week). The gap is how much this game matters.',
  rooting: 'For every other game this week: how much your playoff odds move depending on who wins. Root for the team listed; the number is the swing in percentage points.',
  seedgrid: 'Chance of finishing at each seed. Darker = more likely. Seeds 1-2 get a first-round bye; 1-6 make the playoffs.',
  playerproj: 'PTS = points that counted so far this week. EXP = what the model expected from those same games (his projected average per game; a game in progress counts in proportion to how much has been played). Green = beating it, red = below. "~N more" = expected points still to come (rest of a live game + upcoming starts under the cap).',
};

const SILHOUETTE = "data:image/svg+xml," + encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' fill='#2c2c2a'/>" +
  "<circle cx='20' cy='15' r='7' fill='#6f6e69'/><path d='M6 40c2-9 8-13 14-13s12 4 14 13z' fill='#6f6e69'/></svg>");

const POLL_MS = 2 * 60 * 1000;  // how often an open page checks for a new refresh

/* Alpine getters re-run on every read: a template that reads one 20 ms getter in 80 cells costs
   1.6 s. memo(key, deps, fn) returns the last result while every dep is the same (===). Read the
   deps through `this` inside the getter so Alpine still tracks them. Kept outside Alpine's
   reactive state so caching never triggers a re-render. */
/* Loaded data files are read-only, so keep Alpine from wrapping them in reactive proxies: reads
   through a proxy are ~10x slower and every one registers a dependency. Reassigning the whole
   file (this.history = newFile) still re-renders; editing inside it would not. */
function rawData(x) {
  if (x && typeof x === 'object' && Object.isExtensible(x)) Object.defineProperty(x, '__v_skip', { value: true });
  return x;
}
const MEMO = new Map();
function memo(key, deps, fn) {
  const hit = MEMO.get(key);
  if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.val;
  const val = fn();
  MEMO.set(key, { deps, val });
  return val;
}

// Five sections, organized by the question you came with. Each section's views show as one row of
// pills (SUBNAV); a few views still have a second row (SUBSUB) until they're merged in later stages.
const SECTIONS = [
  { id: 'live', label: 'This week', short: 'Week', icon: 'M3 12h4l3-8 4 16 3-8h4' },
  { id: 'league', label: 'League', icon: 'M4 20V10M10 20V4M16 20v-7M22 20H2' },
  { id: 'teams', label: 'Teams', icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9c1-4 4-6 7-6s6 2 7 6' },
  { id: 'players', label: 'Players', icon: 'M12 2.5c.8 3.6 5.5 5.6 5.5 11a5.5 5.5 0 0 1-11 0c0-2.2 1-3.6 2.2-4.8.2 1.8.9 2.8 2 3.3.6-3.2-.6-5.6 1.3-9.5zM8 22h8' },
  { id: 'moves', label: 'Moves', icon: 'M7 4v16M7 4 3 8M7 4l4 4M17 20V4M17 20l-4-4M17 20l4-4' },
  { id: 'history', label: 'Records', icon: 'M12 8v4l3 2M21 12a9 9 0 1 1-3-6.7M21 4v4h-4' },
];
const SUBNAV = {
  league: [
    { id: 'standings', label: 'Standings', href: '#/league/standings', pages: ['standings'] },
    { id: 'race', label: 'Playoff race', href: '#/league/race', pages: ['race'] },
    { id: 'power', label: 'Power rankings', href: '#/league/power', pages: ['power'] },
    { id: 'luck', label: 'Luck', href: '#/league/luck', pages: ['luck'] },
    { id: 'health', label: 'Health', href: '#/league/health', pages: ['health'] },
    { id: 'coaching', label: 'Coaching & style', href: '#/league/coaching', pages: ['coaching'] },
    { id: 'stats', label: 'Stats table', href: '#/stats', pages: ['stats'] },
  ],
  moves: [
    { id: 'waivers', label: 'Waiver wire', href: '#/moves/waivers', pages: ['waivers'] },
    { id: 'trades', label: 'Trade analyzer', href: '#/moves/trades', pages: ['trades'] },
    { id: 'draft', label: 'Draft grades', href: '#/moves/draft', pages: ['draft'] },
  ],
  history: [
    { id: 'franchises', label: 'All-time', href: '#/history', pages: ['franchises'] },
    { id: 'swings', label: 'Swings & comebacks', href: '#/history/swings', pages: ['swings'] },
  ],
};
// second row of pills inside a view, until those pages are merged (later stages)
const SUBSUB = {
};
// one plain line under the pills: the question each view answers
const TEAM_TABS = [{ id: 'overview', label: 'Overview' }, { id: 'manager', label: 'Manager' }, { id: 'history', label: 'History' }];
const PAGE_LEDE = {
  matchups: 'Every matchup this week: live scores, win chances and what is left to play.',
  h2h: 'One matchup in full: how the week unfolded, who scored, and what luck and injuries did.',
  standings: 'Who is on top: records, points, and the same table through luck, expected wins, coaching and the games cap.',
  race: 'Who makes the playoffs: each team’s odds, what they need, and the projected bracket.',
  power: 'Who is actually best right now, not just whose record is best.',
  luck: 'Who has been lucky and who hasn’t, in wins: injuries and hot or cold players, plus the schedule. Then how much luck matters here, and every team and week ranked.',
  health: 'What injuries cost each team, compared with what a roster like theirs normally loses.',
  stats: 'Every team-season in one sortable table: pick columns, filter, and compare any two.',
  coaching: 'Who gets the most out of their roster: lineup calls, points left on the bench, games cap use, and how steady or streaky each team is.',
  team: 'One team in three tabs: this season (Overview), how they manage (Manager), and their record over time (History).',
  players: 'Every NBA player this season, rostered or not: who’s best, who’s hot or cold, and who is beating his projection.',
  comps: 'Which past team-seasons each team plays most like.',
  waivers: 'Who to pick up: the best free agents for the rest of this week and beyond, the injury report, and whether to drop someone to stream, one tab each.',
  streaming: 'Is it worth dropping a player for someone with more games this week? What this league’s history says.',
  trades: 'Judge any trade: what each side gets now and for the rest of the season.',
  draft: 'How each draft and each pickup turned out.',
  franchises: 'Every champion, all-time ratings and records, head-to-head results and the record book. Jump to a part below.',
  swings: 'The biggest comebacks and collapses: weeks where the win chance swung the most.',
};
// Ctrl+K finder: stats and terms -> where they live (definitions come from GLOSSARY where there is one)
const FIND_TERMS = [
  ['Win chance', '#/live', 'winprob'], ['Projected score', '#/live', 'proj'], ['Games cap', '#/live', 'cap'],
  ['Player luck', '#/league/luck', 'playerluck'], ['Schedule luck', '#/league/luck', null, 'Wins gained or lost from who you happened to face, vs the wins your scores deserved.'], ['Total luck (wins)', '#/league/luck', 'luckhub'], ['Matchup luck', '#/league/luck', 'matchupluck'], ['Bad beat', '#/history/swings', 'badbeat'],
  ['Health luck', '#/league/health', 'health'], ['Injury outlook', '#/league/health', 'healthOutlook'], ['Injury cost', '#/league/health', 'health'],
  ['Week breakdown (expected → scored)', '#/live', 'sofar'], ['Playoff odds', '#/league/race', 'odds'], ['Title odds', '#/league/race', 'odds'], ['Why title odds changed', '#/league/race', 'odds'],
  ['Seed chances', '#/league/race', 'seedgrid'], ['Rooting guide', '#/teams', 'rooting'], ['Power rankings', '#/league/power', 'power'],
  ['Elo rating', '#/league/power', 'elo'], ['Expected wins', '#/league/luck/detail', null, 'Wins a team’s scores would earn against an average schedule.'],
    ['All-play record', '#/league/luck/detail', null, 'Your record if you played every team every week.'],
  ['Decisions vs typical (difficulty)', '#/league/coaching', null, 'Points a week gained or lost vs a typical manager facing the same calls: sit/start (judged only on what was known that day), filling empty cap games, and pickups. Easy / Medium / Hard = thirds of that season’s teams by how many points a typical manager would leave on the table in their weeks.'],
  ['Power score', '#/league/power', 'power'], ['How big is a number (points → wins)', '#/league', 'yardstick'], ['Coaching rating', '#/league/coaching', 'process'], ['Process', '#/league/coaching', 'process'], ['Games cap use', '#/league/coaching', 'cap'],
  ['Variance', '#/league/coaching', 'variance'], ['Depth', '#/league/coaching', 'depth'], ['Report card', '#/teams', 'report'],
  ['Manager tendencies', '#/teams/manager', 'tend'], ['Trade personality', '#/teams/manager', 'offerOwners'], ['Comps (plays most like)', '#/teams/manager', 'comps'],
  ['Game log', '#/teams/history', null, 'Every matchup this team played, with scores and results.'], ['Franchise history', '#/teams/history', null, 'Each season of this franchise: record, finish and points.'],
  ['Luck & skill ranks', '#/league/luck/ranks', 'ranks'], ['When luck matters', '#/league/luck/study', 'playerluck'], ['Stats table', '#/stats', 'explorer'],
  ['Waiver wire', '#/moves/waivers', 'waivers'], ['Injury report', '#/moves/injuries', 'injuries'], ['Projection report card', '#/moves/sources', 'sourcecard'], ['Stream or keep', '#/moves/streaming', 'stream'],
  ['Trade analyzer', '#/moves/trades', 'trades'], ['Trade grades', '#/moves/trades', 'tradeGrades'], ['Draft grades', '#/moves/draft', 'draft'],
  ['Player projections', '#/moves/waivers', 'playerproj'], ['Swings & comebacks', '#/history/swings', 'swings'],
  ['Head-to-head', '#/history', null, 'Every franchise’s record against every other, all time.'], ['Record book', '#/history', null, 'League records: highest scores, biggest wins, longest streaks.'],
  ['Hot and cold players', '#/players', null, 'The five hottest and five coldest players over their last five games, against projection.'], ['Top players', '#/players', null, 'Every NBA player this season, rostered or not, sortable by average, form, projection luck and steadiness.'],
  ['Champions', '#/history', null, 'Every season’s champion and final standings.'],
];
// pages that moved in the 2026-12 reorganization: old link -> new home
const MOVED = { 'history/ranks': 'league/luck/ranks', 'history/luck': 'league/luck/study', 'history/comps': 'teams/comps',
                'history/streaming': 'moves/streaming', 'league/stats': 'stats' };
const LEAGUE_VIEWS = [
  { id: 'standings', label: 'Standings' }, { id: 'luck', label: 'Luck' }, { id: 'expected', label: 'Expected' },
  { id: 'coaching', label: 'Coaching' }, { id: 'cap', label: 'Games cap' }, { id: 'odds', label: 'Playoff odds' },
  { id: 'draft', label: 'Draft & waivers' },
];
// old links keep working
const OLD_PAGES = { week: 'live', matchups: 'live', standings: 'league/standings', luck: 'league/luck', expected: 'league/expected',
                    coaching: 'league/coaching', cap: 'league/cap', franchises: 'history', waivers: 'moves/waivers',
                    injuries: 'moves/injuries', trades: 'moves/trades', power: 'league/power', swings: 'history/swings' };
const SUB_HREF = { standings: '#/league/standings', odds: '#/league/odds', luck: '#/league/luck', expected: '#/league/expected',
                   coaching: '#/league/coaching', cap: '#/league/cap', waivers: '#/moves/waivers', injuries: '#/moves/injuries' };

window.Core = {
  meta: null, history: null, seasons: {}, season: null, live: null, backtest: null,
  section: 'live', page: 'matchups', loading: true, error: null, themeTick: 0, myOwner: null,
  teamSel: null, ownerSel: null, luckTeam: 'all', luckFilter: 'all', includeCurrent: false,
  weekSel: null, weekMid: null, gridView: false, rosterSide: 0, nowTick: Date.now(),
  sections: SECTIONS, teamTabs: TEAM_TABS, teamTab: 'overview', subnavs: SUBNAV, subsubs: SUBSUB, finderOpen: false, finderQ: '', finderSel: 0, subHref: SUB_HREF, leagueViews: LEAGUE_VIEWS, glossary: GLOSSARY, silhouette: SILHOUETTE,
  fmt, tableHtml, grade,

  async init() {
    try { this.myOwner = localStorage.getItem('myOwner') || null; } catch (e) { /* storage blocked */ }
    addEventListener('hashchange', () => this.route());
    addEventListener('keydown', (e) => {  // Ctrl/Cmd+K or "/" opens the finder (not while typing in a field)
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); this.openFinder(); }
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.themeTick++);
    try {
      const get = (f) => fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(f); return r.json().then(rawData); });
      const optional = (f) => get(f).catch(() => null);
      [this.meta, this.history, this.live, this.backtest] = await Promise.all(
        [get('meta.json'), get('history.json'), optional('live.json'), optional('backtest.json')]);
      const cur = this.meta.current_season;
      await this.loadSeason(cur);
      const hasGames = this.seasons[cur].weeks.some((w) => w.result && !w.playoff);
      await this.selectSeason(hasGames || this.live?.active ? cur : Math.max(...this.meta.seasons.filter((s) => s !== cur)));
      const ranked = [...this.history.all_time_complete].sort((a, b) => b.win_pct - a.win_pct);
      this.ownerSel = ranked[0]?.owner_id;
    } catch (e) {
      this.error = `Couldn't load league data (${e.message}). Run python pipeline/build.py first.`;
    }
    this.loading = false;
    await this.loadYard();  // points -> wins yardstick (scale.js); tiny, loads before the first render of numbers
    await this.route();
    this.loadOdds();
    this.loadInjuries();
    this.loadWaivers();
    this.loadLineups();
    this.loadStreamLive();
    this.loadRosters();
    this.plLinkInit();
    // keep "updated X min ago" current, and pick up new refreshes without a reload
    setInterval(() => { this.nowTick = Date.now(); }, 30 * 1000);
    setInterval(() => { if (!document.hidden) this.poll(); }, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.poll(); });
  },

  // A refresh rewrites meta.json; when its timestamp changes, swap in the new live/season/history data.
  async poll() {
    try {
      const get = (f) => fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null));
      const m = await get('meta.json');
      if (!m || m.updated_at === this.meta?.updated_at) return;
      const [live, history, cur] = await Promise.all([get('live.json'), get('history.json'), get(`season_${m.current_season}.json`)]);
      const followLive = this.isLiveWeek;
      if (history) this.history = history;
      if (cur) this.seasons[m.current_season] = cur;
      if (live) this.live = live;
      this._pregame = null;
      this.meta = m;
      this.plRefresh();
      if (followLive && this.live?.active) this.weekSel = this.live.mp;
      this.loadOdds();
      this.loadInjuries();
      this.loadWaivers();
      this.loadLineups();
      this.loadStreamLive();
      this.loadRosters();
    } catch (e) { /* offline or mid-deploy: try again next tick */ }
  },
  ago(iso) {
    void this.nowTick;
    if (!iso) return '';
    const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const h = Math.floor(min / 60);
    return h < 24 ? `${h} hr ${min % 60} min ago` : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  },

  // #/live[/season/mp] · #/matchup/season/mp/id · #/league/{standings,odds,power,deep,luck,...} · #/teams · #/team/owner
  // #/moves/{waivers,injuries,trades,draft} · #/history[/swings]
  async route() {
    let parts = location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
    if (parts.length && OLD_PAGES[parts[0]] && !(parts[0] === 'matchups' && parts.length > 1)) {
      parts = [...OLD_PAGES[parts[0]].split('/'), ...parts.slice(1)];
    }
    const moved = MOVED[parts.slice(0, 2).join('/')];
    if (moved) {  // keep old links working, and show the new address
      parts = [...moved.split('/'), ...parts.slice(2)];
      history.replaceState(null, '', '#/' + parts.join('/'));
    }
    if (parts[0] === 'matchups') parts[0] = 'live';
    if (parts[0] === 'league' && parts[1] === 'draft') parts = ['moves', 'draft'];
    const [sec = 'live', a, b, c] = parts;
    if (sec === 'matchup' && a && b && c) {
      if (+a !== this.season) await this.selectSeason(+a);
      Object.assign(this, { section: 'live', page: 'h2h', weekSel: +b, weekMid: +c });
      this.loadSwings();
      this.loadHealth();
    } else if (sec === 'live') {
      // a bare #/live always means "now": the live week if one is running
      const target = a ? +a : (this.live?.active ? this.live.season : this.season);
      if (target !== this.season) await this.selectSeason(target);
      Object.assign(this, { section: 'live', page: 'matchups', weekSel: b ? +b : this.defaultWeek });
    } else if (sec === 'league') {
      if (a === 'race') {
        await this.seasonWithResults();
        Object.assign(this, { section: 'league', page: 'race' }); this.loadOddsBacktest();
        if (!this.odds) this.loadOdds();
        preloadShareLib();
      } else if (a === 'health') {
        Object.assign(this, { section: 'league', page: 'health' });
        this.loadHealth();
      } else if (a === 'luck') {
        Object.assign(this, { section: 'league', page: 'luck' });
        this.loadExplorer(); this.loadRanks(); this.loadAll(); this.loadLuckStudy(); this.loadHealth();
        const anchor = { study: 'luck-study', ranks: 'luck-ranks', detail: 'luck-detail' }[b];
        if (anchor) setTimeout(() => document.getElementById(anchor)?.scrollIntoView(), 500);  // links to one section of the page
      } else if (a === 'power') {
        Object.assign(this, { section: 'league', page: 'power' });
        this.loadPower();
      } else {
        await this.seasonWithResults();
        this.section = 'league';
        // the old Deep stats tabs: coaching & cap and variance -> Coaching & style; luck & expected -> Luck (in detail)
        const coaching = ['coaching', 'cap'].includes(a) || (a === 'deep' && ['coach', 'variance'].includes(b));
        if (a === 'deep' || a === 'expected') {
          if (!coaching) { location.replace('#/league/luck/detail'); return; }
        }
        this.page = coaching ? 'coaching' : 'standings';
        if (coaching) { this.loadAll(); this.loadRanks(); } else this.loadOddsBacktest();
      }
    } else if (sec === 'moves') {
      // Stream or keep lives at the bottom of Waivers (#/moves/streaming scrolls there)
      const view = ['trades', 'draft'].includes(a) ? a : 'waivers';
      Object.assign(this, { section: 'moves', page: view });
      if (view === 'waivers') this.loadStream();
      if (view === 'waivers') this.wvTab = a === 'streaming' ? 'stream' : a === 'injuries' ? 'injuries' : a === 'sources' ? 'card' : 'pickups';
      if (a === 'injuries') this.injOpen = true;
      if (view === 'draft') { await this.seasonWithResults(); this.loadDraft(); }
    } else if (sec === 'teams' || sec === 'team') {
      await this.seasonWithResults();
      // #/team/<owner>[/manager|/history] · #/teams[/manager|/history] (your team, or the last one viewed) · #/teams/comps -> Manager
      const tabOf = (x) => (x === 'comps' ? 'manager' : TEAM_TABS.some((t) => t.id === x) ? x : 'overview');
      this.teamTab = tabOf(sec === 'team' ? b : a);
      const owner = sec === 'team' && a ? decodeURIComponent(a) : (this.myOwner || this.S?.teams.find((t) => t.team_id === this.teamSel)?.owner_id);
      const t = this.S?.teams.find((x) => x.owner_id === owner);
      Object.assign(this, { section: 'teams', page: 'team', teamOwner: owner, ownerSel: owner });
      if (t) this.teamSel = t.team_id;
      this.loadTend();
      this.loadHealth();
      this.loadOffers();
      this.loadExplorer();
    } else if (sec === 'players') {
      const at = this.page === 'players' && !this.plId ? scrollY : null;
      Object.assign(this, { section: 'players', page: 'players' });
      this.plRoute(a, at, b === 'vs' ? c || '' : null);
    } else if (sec === 'stats') {
      Object.assign(this, { section: 'league', page: 'stats' });
      this.exRoute();
      this.loadExplorer();
    } else if (sec === 'history') {
      Object.assign(this, { section: 'history', page: a === 'swings' ? 'swings' : 'franchises' });
      if (a === 'swings') this.loadSwings();
    } else {
      Object.assign(this, { section: 'live', page: 'matchups', weekSel: this.defaultWeek });
    }
    scrollTo({ top: 0 });
  },
  // the sub-view pills for the current tab, and which one is active
  get subnav() { return SUBNAV[this.section] || []; },
  get subActive() { return this.subnav.find((v) => v.pages.includes(this.page))?.id; },
  get subsub() { return SUBSUB[this.subActive] || []; },
  get subsubActive() { return this.page === 'deep' ? this.deepView : this.page; },
  get pageLede() { return this.page === 'players' && (this.plId || this.plDone) ? '' : PAGE_LEDE[this.page] || ''; },

  // ---------- Ctrl+K finder: pages, teams and stats, each one jump away
  get finderItems() {
    const out = [];
    for (const sec of SECTIONS) {
      const views = SUBNAV[sec.id] || [{ id: sec.id, label: sec.label, href: '#/' + sec.id, pages: [{ teams: 'team', players: 'players' }[sec.id] || 'matchups'] }];
      for (const v of views) {
        out.push({ kind: 'Page', label: v.label, where: sec.label, href: v.href, text: PAGE_LEDE[v.pages[0]] || '' });
        for (const x of SUBSUB[v.id] || []) {
          if (x.id !== v.pages[0]) out.push({ kind: 'Page', label: x.label, where: `${sec.label} › ${v.label}`, href: x.href, text: PAGE_LEDE[x.id] || '' });
        }
      }
    }
    for (const t of this.myTeamChoices) out.push({ kind: 'Team', label: t.name, where: 'Teams', href: `#/team/${encodeURIComponent(t.owner_id)}`, text: '' });
    for (const p of this.plData?.players || []) out.push({ kind: 'Player', label: p.name, where: this.plTeamName(p.tid), href: `#/players/${p.id}`, text: '' });
    for (const [label, href, key, def] of FIND_TERMS) {
      const where = this.finderWhere(href);
      out.push({ kind: 'Stat', label, where, href, text: def || (key && GLOSSARY[key]) || '' });
    }
    return out;
  },
  finderWhere(href) {
    for (const sec of SECTIONS) {
      for (const v of SUBNAV[sec.id] || []) {
        const sub = (SUBSUB[v.id] || []).find((x) => x.href === href);
        if (sub) return `${sec.label} › ${v.label}` + (sub.id !== v.pages[0] ? ` › ${sub.label}` : '');
        if (v.href === href || href.startsWith(v.href + '/')) return `${sec.label} › ${v.label}`;
      }
      if (href === '#/' + sec.id || href.startsWith('#/' + sec.id + '/')) return sec.label;
    }
    return '';
  },
  get finderHits() {
    const q = this.finderQ.trim().toLowerCase();
    const items = this.finderItems;
    if (!q) return items.filter((x) => x.kind !== 'Stat' && x.kind !== 'Player').slice(0, 12);
    const words = q.split(/\s+/);
    const score = (x) => {
      const l = x.label.toLowerCase(), all = `${l} ${x.where.toLowerCase()} ${x.text.toLowerCase()}`;
      if (!words.every((w) => all.includes(w))) return -1;
      return (l.startsWith(q) ? 4 : 0) + (l.includes(q) ? 2 : 0) + (words.every((w) => l.includes(w)) ? 1 : 0);
    };
    return items.map((x) => ({ x, s: score(x) })).filter((h) => h.s >= 0).sort((a, b) => b.s - a.s).slice(0, 12).map((h) => h.x);
  },
  openFinder() { this.plLoad(); this.finderOpen = true; this.finderQ = ''; this.finderSel = 0; this.$nextTick(() => this.$refs.finderInput?.focus()); },
  finderGo(x) { if (!x) return; this.finderOpen = false; location.hash = x.href; },
  finderKey(e) {
    const n = this.finderHits.length;
    if (e.key === 'ArrowDown') { e.preventDefault(); this.finderSel = n ? (this.finderSel + 1) % n : 0; }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.finderSel = n ? (this.finderSel - 1 + n) % n : 0; }
    else if (e.key === 'Enter') { e.preventDefault(); this.finderGo(this.finderHits[this.finderSel]); }
    else if (e.key === 'Escape') { this.finderOpen = false; }
  },

  // ---------- My team (saved in this browser): highlighted everywhere, pinned to the top of Live
  setMyOwner(o) {
    this.myOwner = o || null;
    try { o ? localStorage.setItem('myOwner', o) : localStorage.removeItem('myOwner'); } catch (e) { /* storage blocked */ }
  },
  myTeamId(season = this.season) { return this.seasons[season]?.teams.find((t) => t.owner_id === this.myOwner)?.team_id ?? null; },
  isMine(teamId, season = this.season) { return !!this.myOwner && this.team(teamId, season)?.owner_id === this.myOwner; },
  get myTeamChoices() {
    const cur = this.seasons[this.meta?.current_season]?.teams || this.S?.teams || [];
    return [...cur].sort((a, b) => a.name.localeCompare(b.name));
  },
  go(hash) { location.hash = hash; },
  // stats pages need finished games: before week 1 of a new season ends, show the last season with results
  async seasonWithResults() {
    if (this.hasData) return;
    const prev = [...(this.meta?.seasons || [])].reverse().find((s) => s < this.season);
    if (prev) await this.selectSeason(prev);
  },

  async loadSeason(s) {
    if (!this.seasons[s]) {
      const r = await fetch(`data/season_${s}.json`, { cache: 'no-cache' });
      this.seasons[s] = rawData(await r.json());
    }
    return this.seasons[s];
  },
  loadAll() { return Promise.all((this.meta?.seasons || []).map((s) => this.loadSeason(s))); },
  async selectSeason(s) {
    s = +s;
    await this.loadSeason(s);
    this.season = s;
    const ts = this.seasons[s].teams;
    if (!ts.some((t) => t.team_id === this.teamSel)) {
      this.teamSel = [...ts].sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99))[0]?.team_id;
    }
    this.luckTeam = 'all';
    if (this.section === 'live') this.weekSel = this.defaultWeek;
    // on a team page, follow the same franchise (owner) into the new season
    const mine = this.teamOwner && ts.find((t) => t.owner_id === this.teamOwner);
    if (mine) this.teamSel = mine.team_id;
    if (this.plReady || this.page === 'players') await this.plLoad();
  },
  toggleTheme() {
    document.documentElement.dataset.theme = isDark() ? 'light' : 'dark';
    try { localStorage.setItem('theme', document.documentElement.dataset.theme); } catch (e) { /* storage blocked */ }
    this.themeTick++;
  },
  get dark() { void this.themeTick; return isDark(); },

  // ---------- season accessors
  get S() { return this.seasons[this.season]; },
  get teams() { return this.S ? [...this.S.teams].sort((a, b) => (a.seed ?? 99) - (b.seed ?? 99) || b.w - a.w || b.pf - a.pf) : []; },
  team(id, season = this.season) { return this.seasons[season]?.teams.find((t) => t.team_id === id); },
  tname(id, season) { return this.team(id, season)?.name ?? '—'; },
  get regWeeks() { return this.S ? this.S.weeks.filter((w) => w.result && !w.playoff) : []; },
  get doneMps() { return [...new Set(this.regWeeks.map((w) => w.mp))].sort((a, b) => a - b); },
  // the week in progress gets its own dashed column or row, apart from finished weeks; never in totals or ranks
  soFarCss: '; outline: 2px dashed var(--axis); outline-offset: -3px',
  thruTxt(iso) { return iso ? 'thru ' + new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : 'no games yet'; },
  cap(mp) { return this.S?.caps.find((c) => c.mp === mp); },
  wk(mp) { return `Wk ${mp}`; },
  wkDates(mp) { const c = this.cap(mp); return c ? `${fmt.date(c.start)} – ${fmt.date(c.end)}` : ''; },
  owner(id) { return this.history?.owners[id] ?? 'Unknown'; },
  get hasData() { return this.regWeeks.length > 0; },
  // the one "last updated" shown site-wide: the newest refresh (live forecast when the season is on)
  get updated() {
    const t = [this.live?.updated_at, this.meta?.updated_at].filter(Boolean).sort().pop();
    return t ? this.ago(t) : '';
  },
  get updatedExact() {
    const t = [this.live?.updated_at, this.meta?.updated_at].filter(Boolean).sort().pop();
    return t ? new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  },

  // ---------- identity
  profile(ownerId) { return this.history?.profiles?.[ownerId] || {}; },
  // franchise color: fixed categorical slot for current franchises, neutral for former owners
  colorOf(ownerId) { const s = this.profile(ownerId).color_slot; return s ? `var(--s${s})` : 'var(--muted)'; },
  teamColor(teamId, season = this.season) { return this.colorOf(this.team(teamId, season)?.owner_id); },
  logoOf(teamId, season = this.season) { return this.team(teamId, season)?.logo || this.profile(this.team(teamId, season)?.owner_id).logo || this.avatarOf(teamId, season); },
  // fallback badge: team initials on the franchise color
  avatarOf(teamId, season = this.season) {
    const t = this.team(teamId, season);
    const slot = this.profile(t?.owner_id).color_slot;
    const bg = slot ? TOK(`--s${slot}`) : TOK('--muted');
    const ini = String(t?.name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><rect width='40' height='40' fill='${bg}'/>`
      + `<text x='20' y='25.5' text-anchor='middle' font-family='system-ui,sans-serif' font-size='15' font-weight='700' fill='white'>${ini}</text></svg>`);
  },
  headshot(id) { return id ? `https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${id}.png&w=96&h=70&cb=1` : SILHOUETTE; },
  lastName(name) { const p = String(name || '').split(' '); return p.length > 1 ? `${p[0][0]}. ${p.slice(1).join(' ')}` : name; },
};
