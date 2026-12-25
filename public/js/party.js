// Party helpers: fair turns, a reserved list that survives a restart, and the top scores.
// Nothing here touches the page, so it is easy to test.

const clean = (s) => String(s ?? "").trim().toLowerCase();

/** Whose turn a reserved song uses: the singer's name, else the phone it came from, else the screen itself. */
export const turnKey = (s) => (s.singer ? `n:${clean(s.singer)}` : s.device ? `d:${s.device}` : "screen");

/** Fair turns: whoever sang longest ago (or not yet) is next. */
export class Turns {
  constructor(saved = []) {
    this.last = new Map(saved); // turnKey → number of the turn; higher = more recent
  }
  now() {
    return Math.max(0, ...this.last.values());
  }
  sang(song) {
    this.last.set(turnKey(song), this.now() + 1);
  }
  /** The queue in fair order. Songs put first by hand (pinned) stay first; each singer's own songs keep their order. */
  order(queue) {
    const last = new Map(this.last), out = [];
    let turn = this.now();
    const take = (s) => (out.push(s), last.set(turnKey(s), ++turn));
    const left = queue.filter((s) => !s.pinned || (take(s), false));
    while (left.length) {
      let next = 0;
      for (let i = 1; i < left.length; i++) {
        if ((last.get(turnKey(left[i])) || 0) < (last.get(turnKey(left[next])) || 0)) next = i;
      }
      take(left.splice(next, 1)[0]);
    }
    return out;
  }
}

const KEEP_MS = 12 * 3600e3; // the next day is a new party

/** What to remember of the reserved songs. `current` is the song that is on now: it comes back first. */
export function packParty(current, queue, turns, at = Date.now()) {
  const pack = (s, pinned) => ({
    ...(s.kind === "youtube" ? { yt: { id: s.video, title: s.title, by: s.artist } } : { n: s.number, t: s.title }),
    s: s.singer || undefined, d: s.device || undefined, p: pinned || undefined,
  });
  const keep = (s) => s && !s.isMedia && (s.kind === "youtube" || s.number != null);
  return {
    at,
    songs: [...(keep(current) ? [pack(current, true)] : []), ...queue.filter(keep).map((s) => pack(s, !!s.pinned))],
    turns: [...turns.last].slice(-200),
  };
}

/** The remembered party, or null when there is none or it is from another day. */
export function readParty(text, at = Date.now()) {
  try {
    const p = JSON.parse(text || "null");
    return p && Array.isArray(p.songs) && at - p.at < KEEP_MS ? { songs: p.songs, turns: Array.isArray(p.turns) ? p.turns : [] } : null;
  } catch {
    return null;
  }
}

/** The same singer with the same song is one entry. `by` is the artist: some songs share a title. */
const entryKey = (e) => JSON.stringify([clean(e.singer), clean(e.title), clean(e.by)]);

/** Every song of every singer with its best score, best first (the servers do the same). */
export function bestScores(list) {
  const best = new Map();
  for (const e of Array.isArray(list) ? list : []) {
    if (e && e.score > 0 && !(best.get(entryKey(e))?.score >= e.score)) best.set(entryKey(e), e);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.at - b.at).slice(0, 50);
}

/** The top scores. The server keeps the list for all screens; this is one screen's copy of it. */
export class TopScores {
  /** unsent: scores that the server doesn't have yet. A list from before 1.20 was never sent (undefined or null). */
  constructor(saved, unsent) {
    this.list = bestScores(saved);
    this.unsent = Array.isArray(unsent) ? bestScores(unsent) : this.list;
    this.latest = null;
  }
  /** The server's list came in. Returns true if there is something new to see. */
  take(list) {
    if (!Array.isArray(list)) this.unsent = this.list; // it never had one (the app was installed again): give it this one
    const next = bestScores([...(list || []), ...this.unsent]), last = this.latest;
    const look = (l) => JSON.stringify(l.map((e) => [e.singer, e.score, e.title, e.by]));
    if (look(next) === look(this.list)) return false;
    this.list = next;
    this.latest = (last && next.find((e) => entryKey(e) === entryKey(last))) || null;
    return true;
  }
  /** Takes out one entry, or all without one. */
  remove(entry) {
    const stays = (e) => !!entry && entryKey(e) !== entryKey(entry);
    this.list = this.list.filter(stays);
    this.unsent = this.unsent.filter(stays);
  }
  sent(entries) {
    this.unsent = this.unsent.filter((e) => !entries.includes(e));
  }
  /** Returns what is special about this score: "top", "best" (the singer's own best) or "". */
  add({ singer, score, title, by }) {
    this.latest = null; // the entry it made, unless this singer had this song better before
    const entry = { singer: singer || "Guest", score, title: title || "", by: by || "", at: Date.now() };
    const highest = this.list[0]?.score || 0;
    const own = this.list.find((e) => clean(e.singer) === clean(entry.singer)); // the best one comes first
    const old = this.list.find((e) => entryKey(e) === entryKey(entry));
    if (old && old.score >= score) return "";
    this.latest = entry;
    this.list = bestScores([...this.list, this.latest]);
    this.unsent = bestScores([...this.unsent, this.latest]);
    return score > highest ? "top" : own && singer && score > own.score ? "best" : "";
  }
}
