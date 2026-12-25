// politics-data.js — who held the White House, the House and the Senate since 1928 (ITC Wave 5, W5-02). Typed in by hand;
// checked 24 December 2026 against history.house.gov (House party divisions) and Wikipedia's list of Congresses (Senate).
// Add a line after each inauguration, and after each new Congress. Nothing is assumed beyond KNOWN_TO.

export const KNOWN_TO = '2029-01-02'; // last day of the 120th Congress

// [first day in office, name, party, took over mid-term?]
export const PRESIDENTS = [
  ['1923-08-02', 'Coolidge', 'R', true],
  ['1929-03-04', 'Hoover', 'R'],
  ['1933-03-04', 'Roosevelt', 'D'],
  ['1945-04-12', 'Truman', 'D', true],
  ['1953-01-20', 'Eisenhower', 'R'],
  ['1961-01-20', 'Kennedy', 'D'],
  ['1963-11-22', 'Johnson', 'D', true],
  ['1969-01-20', 'Nixon', 'R'],
  ['1974-08-09', 'Ford', 'R', true],
  ['1977-01-20', 'Carter', 'D'],
  ['1981-01-20', 'Reagan', 'R'],
  ['1989-01-20', 'G. H. W. Bush', 'R'],
  ['1993-01-20', 'Clinton', 'D'],
  ['2001-01-20', 'G. W. Bush', 'R'],
  ['2009-01-20', 'Obama', 'D'],
  ['2017-01-20', 'Trump', 'R'],
  ['2021-01-20', 'Biden', 'D'],
  ['2025-01-20', 'Trump', 'R'],
];

// [from, House, Senate], a line only when one of them changed. Notes: the 72nd House was elected narrowly Republican in
// 1930 and was organised by the Democrats when it met. The Senate was tied in 2001 and 2021 and followed the
// vice-president's party from 20 January; it changed on 6 June 2001 when a senator left his party.
export const CONGRESS = [
  ['1927-03-04', 'R', 'R'],
  ['1931-12-07', 'D', 'R'],
  ['1933-03-04', 'D', 'D'],
  ['1947-01-03', 'R', 'R'],
  ['1949-01-03', 'D', 'D'],
  ['1953-01-03', 'R', 'R'],
  ['1955-01-03', 'D', 'D'],
  ['1981-01-03', 'D', 'R'],
  ['1987-01-03', 'D', 'D'],
  ['1995-01-03', 'R', 'R'],
  ['2001-01-03', 'R', 'D'],
  ['2001-01-20', 'R', 'R'],
  ['2001-06-06', 'R', 'D'],
  ['2003-01-03', 'R', 'R'],
  ['2007-01-03', 'D', 'D'],
  ['2011-01-03', 'R', 'D'],
  ['2015-01-03', 'R', 'R'],
  ['2019-01-03', 'D', 'R'],
  ['2021-01-20', 'D', 'D'],
  ['2023-01-03', 'R', 'D'],
  ['2025-01-03', 'R', 'R'],
  ['2027-01-03', 'D', 'D'],
];

// inauguration day of the term that began in `year` (4 March until 1933, 20 January since)
export const inauguration = (year) => `${year}-${year <= 1933 ? '03-04' : '01-20'}`;

// electionDay: the Tuesday after the first Monday of November.
export function electionDay(year) {
  const w = new Date(Date.UTC(year, 10, 1)).getUTCDay();
  return `${year}-11-${String(((8 - w) % 7) + 2).padStart(2, '0')}`;
}
