// Fake chrome.* API so the real popup.html/popup.js render outside the extension, with made-up settings.
window.chrome = {
  storage: {
    sync: { get: async () => ({ source: 'naam@werk.nl', dest: 'Werk (kopie)', exclude: 'Lunch\nReistijd', limit: 0, ahead: 3, delay: 1000,
      dryRun: false, slow: false, descMode: 'weekly', updateMoved: true, verbose: false, copyTasks: true, copyOoo: true, copyFocus: true,
      copyWorkloc: false, testMode: false }), set: async () => {} },
    local: { get: async () => ({ running: false, log: [
      '▶️ Start: week 7 – 13 dec 2026, 3 periodes vooruit',
      '➜ Teamoverleg (ma 09:00) → Werk (kopie) ✅',
      '➜ 1-op-1 met Sanne (ma 13:30) → Werk (kopie) ✅',
      '⏭️ Projectupdate (di 10:00): al gekopieerd',
      '🔀 Klantgesprek: verplaatst naar do 14:00, kopie bijgewerkt',
      '🚫 Lunch (wo 12:00): uitgesloten',
      '➜ Planning Q1 (vr 11:00) → Werk (kopie) ✅',
      '✅ Klaar: 9 gekopieerd, 14 al gekopieerd, 1 bijgewerkt · 2:41',
    ] }), set: async () => {} },
    onChanged: { addListener() {} },
  },
  runtime: { getManifest: () => ({ version: '0.36.0' }), sendMessage: async () => {} },
  tabs: { query: async () => [], get: async () => null, sendMessage: async () => ({}) },
  scripting: { executeScript: async () => {} },
};
