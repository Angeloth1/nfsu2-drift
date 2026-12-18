// Settings and their defaults, shared by the service worker and the options page.
globalThis.NFSU2Config = {
  // The crew server (server/crew_server.py), https. tools/build.py --crew-server puts it here; empty, the options
  // page asks for it.
  CREW_SERVER: '',
  DEFAULTS: {
    name: '', crewCode: '', crewServer: '',
    crewShow: true, crewCorner: 'top-right', crewScale: 100, crewPos: null, crewCompact: true,
    shareLog: false,             // the Live log to the crew server's admin: only when the player turns it on
    webhook: '', userId: '',
    postEnd: true, postStart: false, postQuit: false,
    roamBest: true, roamMin: 0, raceDriftMin: 0, attachJson: true,
  },
};
