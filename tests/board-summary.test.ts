import { describe, it, expect } from 'vitest'
import { summariseBoard, type BoardRow } from '../src/client/board.ts'

/** Read one row by its label; undefined when the row was not produced. */
const row = (rows: BoardRow[], label: string): BoardRow | undefined =>
  rows.find((entry) => entry.label === label)

describe('summariseBoard', () => {
  it('reports the three facts that decide whether to iterate again', () => {
    const rows = summariseBoard({
      team_count: 11644,
      rows: [{ team: 'Sas Pav', score: '1.00000' }],
      user_rank: 10034,
      medal_lines: { gold: 0.9, silver: 0.85 },
      awards_medals: true,
    })
    expect(row(rows, '队伍数')?.value).toBe('11644')
    expect(row(rows, '榜首')?.value).toBe('Sas Pav  1.00000')
    expect(row(rows, '我的名次')?.value).toBe('10034')
    expect(row(rows, '金牌线')?.value).toBe('0.9')
    expect(row(rows, '银牌线')?.value).toBe('0.85')
    // Only the zones that were actually reported.
    expect(row(rows, '铜牌线')).toBeUndefined()
  })

  it('says a competition awards no medals instead of printing an empty table', () => {
    const rows = summariseBoard({
      team_count: 10,
      rows: [],
      user_rank: null,
      medal_lines: {},
      awards_medals: false,
    })
    expect(row(rows, '奖牌')?.value).toBe('这场比赛不发奖牌')
  })

  it('distinguishes "no medal line available" from "no medals"', () => {
    // The CLI fallback cannot report medal lines. Reporting "no medals" there
    // would be a wrong claim about the competition, not a missing field.
    const rows = summariseBoard({ source: 'kaggle-cli', team_count: 7, medal_lines: {} });
    expect(row(rows, '奖牌线')?.value).toContain('需要 skill 桥接');
    expect(row(rows, '奖牌线')?.caveat).toBe(true);
    expect(row(rows, '奖牌')).toBeUndefined()
  })

  it('explains an unranked competition rather than showing null', () => {
    const rows = summariseBoard({ rows: [], user_rank: null });
    expect(row(rows, '我的名次')?.value).toContain('未加入或未提交');
    // A placeholder is not a fact; the panel greys it for the same reason.
    expect(row(rows, '我的名次')?.caveat).toBe(true);
  })

  it('keeps a team name containing two spaces intact', () => {
    // The bug this shape fixes: the old string rows were split on /  +/, so a
    // team called "Sas  Pav" produced the label "Sas" and lost "Pav".
    const rows = summariseBoard({ rows: [{ team: 'Sas  Pav', score: '0.5' }] });
    expect(row(rows, '榜首')?.value).toBe('Sas  Pav  0.5')
  })

  it('shows a team name without a trailing gap when the score is missing', () => {
    const rows = summariseBoard({ rows: [{ TeamName: 'solo' }] });
    expect(row(rows, '榜首')?.value).toBe('solo')
  })

  it('tolerates the CSV-shaped field names the CLI fallback produces', () => {
    const rows = summariseBoard({
      rows: [{ TeamName: 'a', Score: '0.5' }],
      teamCount: 3,
      userRank: 2,
    });
    expect(row(rows, '队伍数')?.value).toBe('3')
    expect(row(rows, '榜首')?.value).toBe('a  0.5')
    expect(row(rows, '我的名次')?.value).toBe('2')
  })

  it('never throws on an empty payload', () => {
    expect(summariseBoard({})).toEqual([{ label: '我的名次', value: '（未加入或未提交）', caveat: true }])
  })

  it('gives every row a distinct label so React keys stay stable', () => {
    const rows = summariseBoard({
      team_count: 1,
      medal_lines: { gold: 1, silver: 2, bronze: 3 },
      deadline: '2030-01-01T00:00:00Z',
    });
    expect(new Set(rows.map((entry) => entry.label)).size).toBe(rows.length)
  })
})

describe('summariseBoard deadline', () => {
  it('shows an upcoming deadline', () => {
    const rows = summariseBoard({ deadline: '2030-01-01T00:00:00Z' });
    expect(row(rows, '截止')?.value).toBe('2030-01-01T00:00:00Z')
  })

  it('says ended when the competition is over', () => {
    const rows = summariseBoard({ deadline: '2020-01-01T00:00:00Z', ended: true });
    expect(row(rows, '已结束')?.value).toBe('2020-01-01T00:00:00Z')
    expect(row(rows, '截止')).toBeUndefined()
  })

  it('omits the line when no deadline was fetched', () => {
    const rows = summariseBoard({});
    expect(row(rows, '截止')).toBeUndefined()
    expect(row(rows, '已结束')).toBeUndefined()
  })
})