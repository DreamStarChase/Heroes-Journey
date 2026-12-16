//=============================================================================
// VK_DataEncryption.js
// Veiled Kingdom — Game Data Encryption Plugin
// For RPG Maker MZ v1.8 — Mock XHR approach
//=============================================================================

/*:
 * @target MZ
 * @plugindesc [v1.8] Encrypts game data JSON files so they cannot be read
 * or edited directly. Works with vk_encrypt_data.js post-deploy script.
 * @author Veiled Kingdom Dev
 *
 * @param EncryptionKey
 * @text Encryption Key
 * @desc The key used to encrypt/decrypt data files.
 * MUST match the key used in vk_encrypt_data.js exactly.
 * @type string
 * @default VeiledKingdom2025Key
 *
 * @help
 * ============================================================
 * VK_DataEncryption v1.8
 * ============================================================
 *
 * Reads and decrypts all .vkd files into memory at startup.
 * Serves decrypted data through a mock XHR object that
 * matches exactly what RPG Maker's onXhrLoad expects.
 *
 * SETUP:
 *   1. Add this plugin at the VERY TOP of Plugin Manager.
 *   2. Deploy your game normally.
 *   3. Copy vk_encrypt_data.js to your deployed game root.
 *   4. Run: node vk_encrypt_data.js
 *   5. Launch Game.exe to verify everything loads.
 * ============================================================
 */

(() => {
  'use strict';

  const pluginName     = 'VK_DataEncryption';
  const params         = PluginManager.parameters(pluginName);
  const ENCRYPTION_KEY = String(params['EncryptionKey'] ?? 'VeiledKingdom2025Key');
  const VKD_MAGIC      = 'VKD1:';

  //==========================================================================
  // CRYPTO
  //==========================================================================

  function decryptData(encryptedBase64, key) {
    try {
      const encryptedBytes = Uint8Array.from(
        atob(encryptedBase64),
        c => c.charCodeAt(0)
      );
      const keyBytes  = new TextEncoder().encode(key);
      const decrypted = new Uint8Array(encryptedBytes.length);
      for (let i = 0; i < encryptedBytes.length; i++) {
        decrypted[i] = encryptedBytes[i] ^ keyBytes[i % keyBytes.length];
      }
      return new TextDecoder().decode(decrypted);
    } catch (e) {
      return null;
    }
  }

  //==========================================================================
  // BUILD IN-MEMORY CACHE — synchronous at plugin load time
  //==========================================================================

  const _cache = new Map();

  try {
    if (typeof require !== 'function') return;

    const fs      = require('fs');
    const path    = require('path');
    const dataDir = path.join(process.cwd(), 'data');

    if (!fs.existsSync(dataDir)) return;

    const vkdFiles = fs.readdirSync(dataDir).filter(f => f.endsWith('.vkd'));
    if (vkdFiles.length === 0) return;

    console.log(`[VK_DataEncryption] Loading ${vkdFiles.length} encrypted files into cache...`);

    let ok = 0, fail = 0;
    for (const file of vkdFiles) {
      try {
        const raw = fs.readFileSync(path.join(dataDir, file), 'utf8').trim();
        if (!raw.startsWith(VKD_MAGIC)) { fail++; continue; }
        const decrypted = decryptData(raw.slice(VKD_MAGIC.length), ENCRYPTION_KEY);
        if (!decrypted) { fail++; continue; }
        JSON.parse(decrypted); // validate
        _cache.set(file.replace(/\.vkd$/i, '.json'), decrypted);
        ok++;
      } catch (e) {
        console.error('[VK_DataEncryption] Cache error:', file, e.message);
        fail++;
      }
    }

    console.log(`[VK_DataEncryption] Cache ready: ${ok} loaded, ${fail} failed.`);

  } catch (e) {
    console.error('[VK_DataEncryption] Fatal cache error:', e);
    return;
  }

  if (_cache.size === 0) return;

  //==========================================================================
  // PATCH — DataManager.loadDataFile
  // Uses a mock XHR object so onXhrLoad gets called exactly as normal
  //==========================================================================

  const _DataManager_loadDataFile = DataManager.loadDataFile;

  DataManager.loadDataFile = function(name, src) {
    if (!_cache.has(src)) {
      return _DataManager_loadDataFile.call(this, name, src);
    }

    const json = _cache.get(src);
    const url  = 'data/' + src;

    // Create a mock XHR that looks exactly like a successful real XHR
    const mockXhr = {
      status:       200,
      responseText: json
    };

    // Call onXhrLoad directly — this is the exact same path the real XHR uses
    // and includes all VisuMZ patches to onXhrLoad
    this.onXhrLoad(mockXhr, name, src, url);
  };

})();
