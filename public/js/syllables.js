// Draws one lyric line as syllables that change color while they are sung.
// Used by the karaoke screen and by the Live view on the phones.

/**
 * Adds the line to `parent` and returns one span per syllable; its --p (0–100%) is how much is sung.
 * Syllables are grouped into words, so a long line can only break between words.
 */
export function drawSyllables(syl, parent) {
  let word = null;
  // Karaoke files put the space between words either after a syllable ("See ") or before the
  // next one (" our"): both end the current word.
  return syl.map((s) => {
    const m = /^(\s*)(.*?)(\s*)$/s.exec(s.text);
    const text = m[2] || s.text;
    if (m[2] && m[1]) { parent.appendChild(document.createTextNode(m[1])); word = null; }
    const span = document.createElement("span");
    span.className = "syl";
    const sung = document.createElement("s");
    span.textContent = text;
    sung.textContent = text;
    span.appendChild(sung);
    if (!word) { word = document.createElement("span"); word.className = "w"; parent.appendChild(word); }
    word.appendChild(span);
    if (m[2] && m[3]) { parent.appendChild(document.createTextNode(m[3])); word = null; }
    return span;
  });
}
