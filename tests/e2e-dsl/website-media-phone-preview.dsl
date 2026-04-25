# Website media: phone-sized browser preview.
# Start apps/mobile with screenshot fixtures before running, for example:
# VITE_METACELLS_SCREENSHOT_MODE=1 VITE_METACELLS_SCREENSHOT_SCENE=approvals npm run dev

page_open phone http://localhost:5173 mobile
page_use phone
page_wait_selector "#root"
page_wait 1000
media_screenshot ../website/generated-media/mobile-approval-preview.png page phone
