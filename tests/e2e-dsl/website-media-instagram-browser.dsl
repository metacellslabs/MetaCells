# Website media: browser-side Instagram visual scene.
# Requires local browser network access and any desired Instagram session to already exist locally.
# This does not store credentials and does not publish by itself.

page_open instagram https://www.instagram.com/ desktop
page_use instagram
page_wait 2500
media_screenshot ../website/generated-media/instagram-browser.png page instagram
