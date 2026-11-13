/**
 * src/client/board.ts — leaderboard payload → a few labelled rows.
 *
 * Extracted from the panel component on purpose: this is the piece with
 * judgement in it (what to show, what to say when a fact is genuinely
 * unavailable), and judgement belongs somewhere a test can reach. The
 * component keeps only the wiring.
 *
 * The rule that matters here: **"no medals" and "no medal line available"
 * are different claims.** The CLI fallback cannot report medal lines, so
 * saying "this competition awards no medals" there would be wrong about the
 * competition rather than merely incomplete.
 *
 * Rows are structured, not formatted strings. They used to be single strings
 * like `队伍数  11644` that the panel split on two spaces to find the label —
 * which silently mislays any label or value that itself contains two spaces
 * (a team called "Sas  Pav" turned the value into its own label). A pair of
 * fields cannot be split wrongly.
 */

export interface BoardPayload extends Record<string, unknown> {
  rows?: Array<Record<string, unknown>>
  medal_lines?: Record<string, unknown>
  team_count?: unknown
  teamCount?: unknown
  user_rank?: unknown
  userRank?: unknown
  awards_medals?: unknown
  source?: unknown
  deadline?: unknown
  ended?: unknown
}

/** One line of the panel's board: what it is, and the value to read. */
export interface BoardRow {
  label: string
  value: string
  /** True when the value is a statement about missing data, not a fact. */
  caveat?: boolean;
}

const zoneLabel = (zone: string): string =>
  zone === 'gold' ? '金牌线' : zone === 'silver' ? '银牌线' : '铜牌线'

export function summariseBoard(payload: BoardPayload): BoardRow[] {
  const rows: BoardRow[] = [];
  const top = payload.rows;
  const medals = payload.medal_lines ?? {};
  const total = payload.team_count ?? payload.teamCount;
  const mine = payload.user_rank ?? payload.userRank;

  if (typeof total === 'number' || typeof total === 'string') {
    rows.push({ label: '队伍数', value: String(total) });
  }
  if (Array.isArray(top) && top.length > 0) {
    const first = top[0] ?? {};
    const team = String(first.team ?? first.TeamName ?? '?');
    const score = String(first.score ?? first.Score ?? '');
    rows.push({ label: '榜首', value: score === '' ? team : `${team}  ${score}` });
  }

  rows.push(
    mine === undefined || mine === null
      ? { label: '我的名次', value: '（未加入或未提交）', caveat: true }
      : { label: '我的名次', value: String(mine) },
  );

  const zones = ['gold', 'silver', 'bronze']
  const present = zones.filter((zone) => medals[zone] !== undefined)
  if (present.length > 0) {
    for (const zone of present) rows.push({ label: zoneLabel(zone), value: String(medals[zone]) });
  } else if (payload.awards_medals === false) {
    rows.push({ label: '奖牌', value: '这场比赛不发奖牌' });
  } else if (payload.source === 'kaggle-cli') {
    // Do not imply "no medals" when the answer simply was not fetched.
    rows.push({ label: '奖牌线', value: '需要 skill 桥接才能读到', caveat: true });
  }

  // Deadline is worth showing: a finished competition means further iteration
  // cannot change anything, which is exactly the decision this panel serves.
  const deadline = payload.deadline;
  if (typeof deadline === 'string' && deadline !== '') {
    rows.push({ label: payload.ended === true ? '已结束' : '截止', value: deadline });
  }

  return rows;
}