// The two directions between a page and the server, made for a Wi-Fi that loses things now and then.

/**
 * An EventSource that notices a dead line. The browser reconnects when a line is closed, but not when it just
 * went quiet (another access point, a phone that slept). The server says something every 10 seconds.
 */
export function listen(url, on) {
  let es, timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(open, 25000);
  };
  function open() {
    es?.close();
    es = new EventSource(url);
    es.addEventListener("ping", alive);
    for (const [name, f] of Object.entries(on)) es.addEventListener(name, (e) => (alive(), f(e)));
    alive();
  }
  open();
}

const newest = {};
/** Sends the latest news to `url`, and tries again until it has arrived or there is something newer to send. */
export async function keepPosting(url, body) {
  const me = (newest[url] = (newest[url] || 0) + 1), text = JSON.stringify(body);
  for (let pause = 400; me === newest[url]; pause = Math.min(pause * 2, 6000)) {
    const late = new AbortController(), timer = setTimeout(() => late.abort(), 8000);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: text, signal: late.signal });
      if (r.ok || r.status < 500) return r.ok;
    } catch { /* again */ } finally {
      clearTimeout(timer);
    }
    await new Promise((f) => setTimeout(f, pause));
  }
  return false;
}
