/* Where the app is running. inFrame: inside another page (the private preview viewer) or with no address of its own
   (about:srcdoc). Downloads are blocked there, so the chart hides its screenshot button (import { inFrame } from
   '../core/env.js', or in CSS html.t2-framed, which the shell sets). */

function framed() {
  try {
    return window.self !== window.top || location.protocol === 'about:';
  } catch (e) {
    return true;
  }
}

export const inFrame = framed();
