# dmgbuild settings for the macOS release DMG (.github/workflows/release.yml).
# Tauri lays its DMG window out with a Finder AppleScript, which it skips when CI=true, so DMGs built on CI had no
# layout (the Applications link sat outside the window). dmgbuild writes the window's .DS_Store without Finder.
# The layout is Tauri's DMG default: a 660 x 400 window, the app at (180, 170), Applications at (480, 170).
import os.path

application = defines["app"]  # noqa: F821 (given by dmgbuild -D app=<path to the .app>)
appname = os.path.basename(application)

format = "UDZO"
files = [application]
symlinks = {"Applications": "/Applications"}
hide_extensions = [appname]
icon = os.path.join(application, "Contents", "Resources", "icon.icns")

window_rect = ((200, 120), (660, 400))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
icon_size = 128
icon_locations = {appname: (180, 170), "Applications": (480, 170)}
