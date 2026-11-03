/** Add the home shortcut once, when the bundled extension is first installed. */
export async function installHomeBookmark(): Promise<void> {
  const url = chrome.runtime.getURL('app.html#/home')
  const [root] = await chrome.bookmarks.getTree()
  const folders = root?.children ?? []
  const bookmarkBar =
    folders.find((folder) => folder.folderType === 'bookmarks-bar') ??
    folders.find((folder) => folder.id === '1')

  if (!bookmarkBar) throw new Error('Bookmark bar is unavailable')
  if (bookmarkBar.children?.some((bookmark) => bookmark.url === url)) return

  await chrome.bookmarks.create({
    parentId: bookmarkBar.id,
    index: 0,
    title: 'GensideAI',
    url,
  })
}
