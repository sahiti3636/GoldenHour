// Installing GoldenHour on a phone's home screen (a Progressive Web App).
//
// Android and desktop Chrome offer a one-tap install (the beforeinstallprompt event). iPhones have no
// install prompt: people add the app from Safari's Share menu, so the app shows how instead. Once
// installed, the app opens full screen, and the service worker (sw.js) lets it open with no signal.

/** Chrome's install prompt event. Not in TypeScript's own DOM types. */
type InstallPrompt = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

let deferred: InstallPrompt | null = null;

/** Opened from the home screen, not in a browser tab. */
export const installed = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** An iPhone or iPad, including iPads that report themselves as a Mac. */
export const apple = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** A service worker can run only over HTTPS, or on this computer while testing. */
const secure = () => location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';

/** Starts the service worker and listens for the install prompt. `changed` re-draws the screen. */
export function setUpInstall(changed: () => void) {
  if ('serviceWorker' in navigator && secure()) navigator.serviceWorker.register('sw.js').catch(() => {});
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // shown from our own button instead
    deferred = e as InstallPrompt;
    changed();
  });
  addEventListener('appinstalled', () => {
    deferred = null;
    changed();
  });
}

/** What to offer: a one-tap install, the iPhone steps, or nothing (installed, or not possible here). */
export function installOffer(): 'prompt' | 'apple' | null {
  if (installed()) return null;
  if (deferred) return 'prompt';
  if (apple() && secure()) return 'apple';
  return null;
}

/** Shows the browser's own install prompt. True if the person installed. */
export async function promptInstall(): Promise<boolean> {
  const d = deferred;
  if (!d) return false;
  deferred = null;
  await d.prompt();
  return (await d.userChoice).outcome === 'accepted';
}
