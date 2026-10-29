// Opens the settings popup when the summary card's "CopyCal" button is clicked. App windows without a
// toolbar can't show the action popup, so fall back to the popup page in its own small window.
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type !== 'openPopup' || !sender.tab) return;
  chrome.action.openPopup({ windowId: sender.tab.windowId }).catch(() =>
    chrome.windows.create({ url: `popup.html?tab=${sender.tab.id}`, type: 'popup', width: 380, height: 760 }));
});
