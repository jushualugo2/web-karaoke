// "Are you sure?" on the button itself, instead of a dialog box that looks different on every phone and TV.
const ASK_MS = 4000;
const asking = new WeakMap(); // button → how it was before, and its timer

/** The first touch only asks; true for a second one. */
export function sure(button, question) {
  const a = asking.get(button), at = Date.now();
  if (a && at - a.at < 400) return void (a.at = at); // a double tap, or a key held down
  if (a) return a.calm(), true;
  const text = button.textContent, label = button.getAttribute("aria-label");
  const calm = () => {
    clearTimeout(timer);
    asking.delete(button);
    button.classList.remove("sure");
    button.textContent = text;
    if (label) button.setAttribute("aria-label", label);
  };
  const timer = setTimeout(calm, ASK_MS);
  asking.set(button, { at, calm });
  button.classList.add("sure");
  button.textContent = question;
  if (label) button.setAttribute("aria-label", question);
  return false;
}
