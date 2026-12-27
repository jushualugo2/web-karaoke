// What this screen is and what it can do. Looked at once when the page opens, so that the best way is chosen
// without asking: not by the browser's version alone, because a new browser can run on a slow TV.
import { cpuBench } from "./engine.js";

const UA = navigator.userAgent;

/** TVs have little memory for a web page, and a 32-bit browser is one on a TV or a small box. */
export const smallDevice = /VIDAA|SmartTV|\bTV\b|Tizen|Web0S|NetCast|\bAFT|CrKey/i.test(UA) || /armv[67]/i.test(navigator.platform);

/** The page is on the phone or computer that runs the app. */
export const ownDevice = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

export function browserName() {
  for (const [name, re] of [["Edge", /Edg\/(\d+)/], ["Firefox", /Firefox\/(\d+)/], ["Chrome", /Chrome\/(\d+)/], ["Safari", /Version\/(\d+).*Safari/]]) {
    const m = UA.match(re);
    if (m) return `${name} ${m[1]}`;
  }
  return "Unknown browser";
}

const SLOW = 4; // cpuBench ms. A laptop needs 1 to 3, a TV or a touch board 5 to 15
const SHARP = 2600; // a screen with more pixels in a row than this gives the graphics chip a lot to do

/** A lighter picture: a smaller background, no blur, half as many steps in the lyrics. Then the rest runs smoothly. */
export function needsLightPicture() {
  if (ownDevice) return false; // its sound doesn't depend on the page, and its screen is small
  const ms = cpuBench(), wide = Math.max(innerWidth, innerHeight) * (devicePixelRatio || 1);
  return smallDevice || ms > SLOW || (wide > SHARP && ms > SLOW / 2) || (navigator.deviceMemory || 8) <= 2;
}
