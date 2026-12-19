// Strings of the per-game autosaves, the "Oops" screen (src/ui/crash.js) and the iPhone / iPad hint
// (src/ui/storageHint.js).
export default {
  'saves.rotation': 'Autosaves keep the last {n} games: the one of "{name}" will be replaced by this new game. To keep it, load it and save it to a slot, or export it.',
  'saves.dropped': 'Oldest autosave replaced ({name})',
  'saves.quitGuest': 'Go back to the main menu? Your Multiplayer save is the one from the end of the last week.',

  'saves.crash.title': 'Oops!',
  'saves.crash.loop': 'Something unexpected stopped the resort. The game is paused and your last autosave is safe. To be sure, export the current game, then reload.',
  'saves.crash.global': 'Something unexpected happened. The game is paused and your last autosave is safe. You can export the current game, reload the page, or try to carry on.',
  'saves.crash.start': 'This game could not be opened. Your saves are untouched.',
  'saves.crash.webgl': 'Peakside needs WebGL, the browser\'s 3D, which is not available here. Try an up-to-date browser (Chrome, Firefox, Safari, Edge) or turn on hardware acceleration in its settings, then reload.',
  'saves.webgl.title': '3D is not available',
  'saves.crash.export': 'Export my game',
  'saves.crash.exported': 'Game exported: the file is in your downloads.',
  'saves.crash.exportFailed': 'The export did not work.',
  'saves.crash.reload': 'Reload',
  'saves.crash.back': 'Back to the menu',
  'saves.crash.continue': 'Carry on anyway',
  'saves.crash.details': 'Details to report the problem',
  'saves.crash.copy': 'Copy',
  'saves.crash.report': 'Report the bug',
  'saves.crash.copied': 'Copied',
  'saves.crash.more': 'Then {n} more error(s).',

  'saves.ios.title': 'Keep your games',
  'saves.ios.text': 'On iPhone and iPad, Safari erases the data of a site you do not open for 7 days, saves included.',
  'saves.ios.install': 'To keep them: add Peakside to your Home Screen (Share button, then "Add to Home Screen"), or export your game now and then.',
  'saves.ios.ok': 'Got it',
};
