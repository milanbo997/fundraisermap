// Reading pictures with the language model. One narrow doorway, so that the provider (direct API now,
// an EU route later – the owner's decision) is changed in this file only.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

/**
 * @param {{ apiKey: string, model?: string }} o
 * @returns {{ model: string, readChat(image: { mediaType, base64 }): Promise<Array> }}
 */
export function claudeReader({ apiKey, model }) {
  if (!apiKey) throw new Error('Kein Claude-API-Schlüssel eingerichtet.');
  const { transcribeScreenshot, describeError, modelOrDefault } = require('../../src/main/claude.cjs');
  const id = modelOrDefault(model);
  // the model family that keeps inputs for 30 days at the provider is not used for colleagues' chats
  if (/fable|mythos/i.test(id)) throw new Error(`Das Modell ${id} bewahrt Eingaben 30 Tage auf und wird für das Auslesen nicht verwendet.`);
  return {
    model: id,
    async readChat(image) {
      try { return await transcribeScreenshot(apiKey, image, id); } catch (err) { throw new Error(describeError(err)); }
    },
  };
}

/**
 * For tests: answers recorded earlier instead of the API. `byHash` maps the SHA-1 of the picture
 * bytes to the messages (a checked transcription from test/fixtures).
 */
export function recordedReader(byHash, { delayMs = 0 } = {}) {
  return {
    model: 'aufgezeichnet',
    async readChat(image) {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const hit = byHash.get(crypto.createHash('sha1').update(Buffer.from(image.base64, 'base64')).digest('hex'));
      if (!hit) throw new Error('Auf diesem Bild wurden keine Nachrichten erkannt.');
      return hit;
    },
  };
}
