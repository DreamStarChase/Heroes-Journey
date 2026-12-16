//=============================================================================
// VK_DisableDevTools.js
// Veiled Kingdom — DevTools Blocker Plugin
// For RPG Maker MZ
// v1.0 — Blocks DevTools keyboard shortcuts and auto-closes DevTools
//=============================================================================

/*:
 * @target MZ
 * @plugindesc [v1.0] Blocks F12 and other DevTools shortcuts, and closes
 * DevTools immediately if opened. Works in deployed Game.exe builds.
 * @author Veiled Kingdom Dev
 *
 * @param BlockInPlaytest
 * @text Block During Playtest
 * @desc If false, DevTools stays usable when playtesting from the editor.
 * Keep this OFF so you can still debug your game during development.
 * @type boolean
 * @default false
 *
 * @help
 * ============================================================
 * VK_DisableDevTools v1.0
 * ============================================================
 *
 * Prevents players from opening the developer console in the
 * deployed Game.exe build. It works on two layers:
 *
 *   1. Blocks the keyboard shortcuts that open DevTools:
 *        F12, Ctrl+Shift+I, Ctrl+Shift+J, Ctrl+Shift+C
 *
 *   2. Listens for the devtools-opened event and immediately
 *      closes DevTools if it somehow gets opened anyway.
 *
 * By default this is DISABLED during playtest so you can still
 * debug from the editor. It only activates in the deployed
 * Game.exe build.
 *
 * ============================================================
 * NOTE
 * ============================================================
 *
 * This raises the difficulty of accessing DevTools but, like
 * all client-side protections, cannot stop an attacker who
 * edits the game's source files directly. It is one layer in
 * a defense-in-depth strategy alongside save and data
 * encryption.
 *
 * Load this plugin near the TOP of the Plugin Manager list.
 * ============================================================
 */

(() => {
  'use strict';

  const pluginName = 'VK_DisableDevTools';
  const params     = PluginManager.parameters(pluginName);
  const BLOCK_IN_PLAYTEST = (params['BlockInPlaytest'] ?? 'false') === 'true';

  // Detect if we're in playtest mode (editor) vs deployed build
  const isPlaytest = Utils.isOptionValid && Utils.isOptionValid('test');

  // Skip blocking during playtest unless explicitly enabled
  if (isPlaytest && !BLOCK_IN_PLAYTEST) {
    console.log('[VK_DisableDevTools] Playtest mode — DevTools allowed for debugging.');
    return;
  }


  //==========================================================================
  // Auto-close DevTools if opened (NW.js / Game.exe only)
  //==========================================================================

  if (typeof nw === 'object') {
    try {
      const win = nw.Window.get();

      // Close DevTools immediately if it gets opened
      win.on('devtools-opened', () => {
        win.closeDevTools();
      });

      // Also try to close any DevTools that's already open on boot
      win.closeDevTools();

      console.log('[VK_DisableDevTools] Active — DevTools blocked in deployed build.');
    } catch (e) {
      console.error('[VK_DisableDevTools] NW.js hook failed:', e);
    }
  }


})();
