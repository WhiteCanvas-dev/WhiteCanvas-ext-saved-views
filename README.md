**English** | [日本語](README.ja.md)

# Saved Views

Saves the current tab's state under a name and lets you reopen it in a new tab from the side panel at any time. Useful for the filter combinations you keep coming back to: set them up once, save, and open them with one click.

![The Saved Views side panel, with saved views sorted into folders next to the list they open](docs/screenshot.webp)

## What it does

- Saves the current tab's search text, filter pills, sort order, view (grid / justified / masonry and its sizes), and skin
- Lists your saved views in a side panel, like bookmarks
- Opens a saved view in a new tab with one click
- Lets you rename, reorder by dragging, and organize views into folders

## How to use

1. Set up a tab the way you want it: search, filters, sort order, view, skin.
2. Click the bookmark icon in the icon panel to open the Saved Views panel.
3. Press **Save**. A new item appears with the tab's name, ready to be renamed. Type a name and press Enter.
4. Click an item whenever you want that view again. It always opens in a new tab.

### Organizing

- **Folders**: press the folder button to create one. Click a folder to open or close it.
- **Drag to reorder**: drag an item up or down. Drop it on the middle of a folder to put it inside. Folders can be nested up to 5 levels.
- **Right-click an item** for: Open in new tab / Overwrite with the current tab / Rename / Delete.
- **Right-click a folder** for: Save the current page here / New folder / Rename / Delete.
- If a folder is selected, **Save** and **New folder** add the new item inside it. Click an empty area of the list to clear the selection.

### Keyboard

| Key | What it does |
|---|---|
| ↑ / ↓ | Move the selection |
| Enter | Open the view (or open / close the folder) |
| F2 | Rename |
| Delete | Delete |
| Esc | Cancel renaming or dragging |

## Good to know

- **Overwrite and Delete happen right away**, without a confirmation dialog. An **Undo** button appears for a few seconds afterwards.
- **Deleting a folder keeps its contents.** The items inside move up one level.
- **If the saved skin is not available** (uninstalled or disabled), the view opens in the default layout and a notification tells you why. The saved view itself is not changed, so it opens with the skin again once the skin is back.
- **Tabs that are not a library list** (Settings, URL tabs, extension pages) cannot be saved.
- **A skin's own screen is saved when the skin supports it.** Cinema 0.9.0 or later remembers its "View all" screen (which row, sort, descending / ascending, filter text) and the sort of its search results. A skin that does not support this opens on its first screen.
- **What is not saved**: the scroll position and the selection.
- Hover over an item to see a summary of what it contains.
- Saved views are stored per profile and are included in the settings export (Settings → Backup).

## Source

Start with `manifest.json` and `plugins/main.js` (saving, reading the current tab, opening tabs), then `pages/panel.js` (the list and drag-and-drop). It is an example of a side panel drawn as a page, where the extension's own JavaScript runs inside a sandboxed frame.
