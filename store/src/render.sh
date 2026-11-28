#!/bin/zsh
# Renders the store images from the mock pages with headless Chrome. Run from anywhere: ./store/src/render.sh
set -e
cd "${0:A:h}"
CH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
shoot() { "$CH" --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --virtual-time-budget=2000 "$@" 2>/dev/null; }
# Icon: one 512px master, scaled down for the extension and the store.
{ echo '<!doctype html><html><head><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:512px;height:512px}</style></head><body>'; cat icon.svg; echo '</body></html>'; } > icon.html
shoot --default-background-color=00000000 --window-size=512,512 --screenshot=../images/icon512.png "file://$PWD/icon.html"
for s in 16 32 48 128; do sips -z $s $s ../images/icon512.png --out ../../icons/icon$s.png >/dev/null; done
cp ../../icons/icon128.png ../images/store-icon-128.png
# Popup at 2x, used inside screenshot 3.
shoot --force-device-scale-factor=2 --window-size=364,1040 --screenshot=popup.png "file://$PWD/popup-mock.html"
shoot --window-size=1280,800 --screenshot=../images/screenshot-1-bezig.png "file://$PWD/calendar.html?shot=run"
shoot --window-size=1280,800 --screenshot=../images/screenshot-2-klaar.png "file://$PWD/calendar.html?shot=done"
shoot --window-size=1280,800 --screenshot=../images/screenshot-3-instellingen.png "file://$PWD/settings.html"
shoot --window-size=440,280 --screenshot=../images/promo-klein-440x280.png "file://$PWD/promo.html"
rm -f icon.html
ls -la ../images
