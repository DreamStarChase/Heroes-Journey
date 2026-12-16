//=============================================================================
// VK_SaveEncryption.js
// Veiled Kingdom — Save File Encryption Plugin
// For RPG Maker MZ
// v1.0 — Encrypts save files on write, decrypts on read
//=============================================================================

/*:
 * @target MZ
 * @plugindesc [v1.0] Encrypts save files so they cannot be read or edited
 * directly using a text editor or LZString decoder.
 * @author Veiled Kingdom Dev
 *
 * @param EncryptionKey
 * @text Encryption Key
 * @desc The key used to encrypt and decrypt save files.
 * Change this to something unique for your game.
 * @type string
 * @default VeiledKingdomSave2025
 *
 * @help
 * ============================================================
 * VK_SaveEncryption v1.0
 * ============================================================
 *
 * Encrypts all save files written by RPG Maker MZ so that
 * players cannot open and edit them with a text editor or
 * online LZString decoder.
 *
 * HOW IT WORKS:
 *   - When the game saves, the save data is encrypted using
 *     XOR cipher + base64 before being written to disk.
 *   - When the game loads, the save data is decrypted before
 *     being parsed back into the game state.
 *   - Existing unencrypted saves will be detected and loaded
 *     normally for backward compatibility.
 *
 * ============================================================
 * SETUP
 * ============================================================
 *
 *   1. Add this plugin to your Plugin Manager.
 *   2. Set your Encryption Key (keep it secret).
 *   3. Load order: place this plugin near the top of the list,
 *      after VisuMZ_1_SaveCore if you use it.
 *
 * ============================================================
 * NOTES
 * ============================================================
 *
 *   - Old saves made before this plugin was added will still
 *     load correctly (backward compatible).
 *   - Once a player saves with this plugin active, their save
 *     will be encrypted from that point forward.
 *   - Do not change the Encryption Key after releasing your
 *     game — existing saves will become unreadable.
 *
 * ============================================================
 */

(() => {
  'use strict';

  const pluginName = 'VK_SaveEncryption';
  const params     = PluginManager.parameters(pluginName);

  const ENCRYPTION_KEY = String(params['EncryptionKey'] ?? 'VeiledKingdomSave2025');

  // Magic header to identify encrypted save files
  const SAVE_MAGIC = 'VKSAVE1:';

  //==========================================================================
  // CRYPTO — XOR cipher with base64 wrapping
  //==========================================================================

  /**
   * Encrypts a plain text string using XOR cipher + base64.
   * @param {string} data - Plain text to encrypt
   * @param {string} key  - Encryption key
   * @returns {string}    - Encrypted base64 string with magic header
   */
  function encryptSave(data, key) {
    const keyBytes  = new TextEncoder().encode(key);
    const dataBytes = new TextEncoder().encode(data);
    const encrypted = new Uint8Array(dataBytes.length);

    for (let i = 0; i < dataBytes.length; i++) {
      encrypted[i] = dataBytes[i] ^ keyBytes[i % keyBytes.length];
    }

    return SAVE_MAGIC + btoa(String.fromCharCode(...encrypted));
  }

  /**
   * Decrypts a base64-encoded XOR-encrypted string back to plain text.
   * @param {string} encryptedData - Encrypted string with magic header
   * @param {string} key           - Encryption key
   * @returns {string}             - Decrypted plain text
   */
  function decryptSave(encryptedData, key) {
    const base64 = encryptedData.slice(SAVE_MAGIC.length);
    const encryptedBytes = Uint8Array.from(
      atob(base64),
      c => c.charCodeAt(0)
    );

    const keyBytes  = new TextEncoder().encode(key);
    const decrypted = new Uint8Array(encryptedBytes.length);

    for (let i = 0; i < encryptedBytes.length; i++) {
      decrypted[i] = encryptedBytes[i] ^ keyBytes[i % keyBytes.length];
    }

    return new TextDecoder().decode(decrypted);
  }

  /**
   * Returns true if the data string is an encrypted save file.
   * @param {string} data
   * @returns {boolean}
   */
  function isEncrypted(data) {
    return typeof data === 'string' && data.startsWith(SAVE_MAGIC);
  }

  //==========================================================================
  // PATCH — StorageManager.jsonToZip (save)
  //==========================================================================

  /**
   * Intercepts the save pipeline after JSON serialization.
   * Encrypts the JSON string before it gets written to disk.
   */
  const _StorageManager_jsonToZip = StorageManager.jsonToZip;

  StorageManager.jsonToZip = async function(json) {
    // Encrypt the JSON string first, then pass to normal zip pipeline
    const encrypted = encryptSave(json, ENCRYPTION_KEY);
    return await _StorageManager_jsonToZip.call(this, encrypted);
  };

  //==========================================================================
  // PATCH — StorageManager.zipToJson (load)
  //==========================================================================

  /**
   * Intercepts the load pipeline after unzipping.
   * Decrypts the content before it gets parsed as JSON.
   */
  const _StorageManager_zipToJson = StorageManager.zipToJson;

  StorageManager.zipToJson = async function(zip) {
    const result = await _StorageManager_zipToJson.call(this, zip);

    // If the result is encrypted, decrypt it before returning
    if (isEncrypted(result)) {
      try {
        return decryptSave(result, ENCRYPTION_KEY);
      } catch (e) {
        console.error('[VK_SaveEncryption] Failed to decrypt save file:', e);
        // Return raw result as fallback — will likely fail to parse
        // but prevents a silent data loss
        return result;
      }
    }

    // Not encrypted (old save) — return as-is for backward compatibility
    return result;
  };

})();
