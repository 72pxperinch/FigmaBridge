-- Spike 3: start the dev plugin by clicking Figma's menu (Plugins > Development > Figma Bridge).
-- Needs Accessibility permission for whatever runs this (Terminal / the future menu-bar app).
-- Run:  osascript bridge/spikes/ax-launch.applescript   (repeat ~10x and note the success rate)
-- Verified menu names on Figma 126.11.11: Plugins > Development > "Figma Bridge".
on run argv
	set pluginName to "Figma Bridge"
	if (count of argv) > 0 then set pluginName to item 1 of argv
	tell application "Figma" to activate
	delay 0.4
	tell application "System Events"
		tell process "Figma"
			try
				set pluginsMenu to menu 1 of menu bar item "Plugins" of menu bar 1
				set devItem to menu item "Development" of pluginsMenu
				click devItem
				delay 0.25
				click menu item pluginName of menu 1 of devItem
			on error errMsg number errNum
				error "AX launch failed (" & errNum & "): " & errMsg
			end try
		end tell
	end tell
	return "launched '" & pluginName & "'"
end run
