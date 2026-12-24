// Plays YouTube songs with YouTube's own embedded player (the only way its rules allow).
// The player is made once, at the first YouTube song, and reused for the next ones.

let api = null;
/** YouTube's player script. A failed load (no internet) is tried again next time. */
function loadApi() {
  api ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    const fail = () => { s.remove(); api = null; reject(new Error("no internet connection")); };
    s.onerror = fail;
    setTimeout(() => !window.YT?.Player && fail(), 20000);
    document.head.append(s);
  });
  return api;
}

/** Opened by a number address (http://192.168.1.5:8080)? YouTube refuses many videos there that it plays on localhost. */
export const byAddress = /^[\d.]+$|^\[/.test(location.hostname);

const REFUSED = byAddress ? "YouTube doesn't allow it on this device" : "its owner doesn't allow it in other apps";
const REASON = {
  2: "the video address is wrong",
  5: "this browser can't play it",
  100: "the video was removed",
  101: REFUSED,
  150: REFUSED,
};
const ENDED = 0, PLAYING = 1, PAUSED = 2, CUED = 5;

export class YouTubePlayer {
  /** box: the element the player goes in. */
  constructor(box) {
    this.box = box;
    this.player = null;
    this.state = -1;
    this.blocked = false; // the browser wants a tap before it plays sound
    this.active = false; // a YouTube song is on
    this.onEnded = this.onChange = this.onError = this.onBlocked = () => {};
    // YouTube's rules: a video may not go on playing where nobody sees it.
    document.addEventListener("visibilitychange", () => {
      if (!this.active) return;
      if (document.hidden) {
        this._resumeLater = !this.paused;
        this.player?.pauseVideo();
      } else if (this._resumeLater) {
        this._resumeLater = false;
        this.player?.playVideo();
      }
    });
    // A tap inside the video takes the keyboard with it: take it back, so keys and TV remotes keep working.
    addEventListener("blur", () => setTimeout(() => {
      if (this.active && box.contains(document.activeElement)) { document.activeElement.blur(); window.focus(); }
    }, 250));
  }

  async play(id, volume, rate) {
    this.active = true;
    this.state = -1;
    this.blocked = false;
    this._resumeLater = document.hidden; // its turn came while nobody could see it: it starts when they are back
    const turn = (this._turn = (this._turn || 0) + 1);
    if (!this.player) await (this._making ??= this._make().finally(() => (this._making = null)));
    if (turn !== this._turn) return; // stopped or changed meanwhile
    this._id = id;
    this.volume = volume;
    this.player.loadVideoById(id);
    this.rate = rate;
    // Browsers without the "autoplay blocked" event: still not started after a while means the same.
    clearTimeout(this._startTimer);
    this._startTimer = setTimeout(() => turn === this._turn && this.state === CUED && this._block(), 4000);
  }

  async _make() {
    const YT = await loadApi();
    const spot = document.createElement("div");
    this.box.replaceChildren ? this.box.replaceChildren(spot) : (this.box.innerHTML = "", this.box.append(spot));
    await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("YouTube did not answer")), 20000);
      this.player = new YT.Player(spot, {
        width: "100%", height: "100%",
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, origin: location.origin },
        events: {
          onReady: () => { clearTimeout(late); resolve(); },
          onStateChange: (e) => this._changed(e.data),
          onError: (e) => this.active && this.onError(new Error(REASON[e.data] || "YouTube can't play it here")),
          onAutoplayBlocked: () => this._block(),
        },
      });
    }).catch((e) => {
      this.player?.destroy?.();
      this.player = null;
      throw e;
    });
  }

  _block() {
    if (!this.active || this.state === PLAYING) return;
    this.blocked = true;
    this.onBlocked();
    this.onChange();
  }

  _changed(state) {
    this.state = state;
    if (!this.active) return;
    if (state === PLAYING) {
      this.blocked = false;
      if (this.player.getPlaybackRate?.() !== this._rate) this.rate = this._rate; // a new video starts at normal speed
    }
    if (state === ENDED) this.onEnded();
    else this.onChange();
  }

  stop() {
    this.active = false;
    this._turn = (this._turn || 0) + 1;
    clearTimeout(this._startTimer);
    this.player?.stopVideo?.();
  }
  // The new state is noted at once; the player confirms it a moment later.
  pause() { this.state = PAUSED; this.player?.pauseVideo?.(); }
  resume() { this.state = -1; this.blocked = false; this.player?.playVideo?.(); }
  /** Loading and ads count as playing. */
  get paused() { return this.blocked || this.state === PAUSED || this.state === CUED; }
  get playing() { return this.active && this.state === PLAYING; }
  get time() { return this.player?.getCurrentTime?.() || 0; }
  set time(t) { this.player?.seekTo?.(t, true); }
  get duration() { return this.player?.getDuration?.() || 0; }
  set volume(v) { this.player?.setVolume?.(Math.round(Math.min(1, v) * 100)); }
  set rate(r) { this._rate = r; this.player?.setPlaybackRate?.(r); }
}
