// Party helpers: fair turns, a reserved list that survives a restart, and the top singers.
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

/** The best score of each singer. */
export class TopScores {
  constructor(saved) {
    this.list = (Array.isArray(saved) ? saved : []).filter((e) => e && e.score > 0);
  }
  /** Returns what is special about this score: "top", "best" (the singer's own best) or "". */
  add({ singer, score, title }) {
    this.latest = null; // the entry it made, if it is this singer's best
    const name = singer || "Guest";
    const highest = this.list[0]?.score || 0;
    const old = this.list.find((e) => clean(e.singer) === clean(name));
    if (old && old.score >= score) return "";
    this.list = this.list.filter((e) => e !== old);
    this.latest = { singer: name, score, title: title || "", at: Date.now() };
    this.list.push(this.latest);
    this.list.sort((a, b) => b.score - a.score || a.at - b.at);
    this.list.length = Math.min(this.list.length, 50);
    return score > highest ? "top" : old && singer ? "best" : "";
  }
}
