// First in the <head> of the extension's own pages (options, Live log, admin): marks the page as running in the
// browser as the extension. The game takes a single .html as a widget (Settings -> Widgets); a page of ours added
// there has neither this file nor the extension's APIs, and its CSS then shows only a short note (.not-ext) on a
// transparent background instead of a full-screen page over the game.
if (globalThis.chrome && chrome.runtime && chrome.runtime.id) document.documentElement.classList.add('ext');
