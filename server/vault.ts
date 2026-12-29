/*
 * Encrypts personal data before it goes into the database, so a copy of the database does not reveal it.
 * The key is the DATA_KEY secret. Without it, nobody can read the data again, including the owner of the app.
 */

const IV_BYTES = 12
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export type Vault = {
  /**
   * The context names the place the value belongs to, such as a table and an ID.
   * Decrypting needs the same context, so a value that was moved to another place is rejected.
   */
  encrypt(value: unknown, ...context: (string | number)[]): Promise<string>
  decrypt<T>(encrypted: string, ...context: (string | number)[]): Promise<T>
  /** Always the same for the same values, for finding and comparing what is encrypted. */
  hash(...values: (string | number)[]): Promise<string>
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (character) => character.charCodeAt(0))

function parseKey(dataKey: string | undefined): Uint8Array<ArrayBuffer> {
  try {
    const bytes = fromBase64((dataKey ?? '').trim())
    if (bytes.length === 32) return bytes
  } catch {
    // Not base64. The error below never quotes the key.
  }
  throw new Error('DATA_KEY must be 32 random bytes in base64.')
}

export async function openVault(dataKey: string | undefined): Promise<Vault> {
  const main = await crypto.subtle.importKey('raw', parseKey(dataKey), 'HKDF', false, ['deriveKey'])
  // Encrypting and hashing each get their own key.
  const derive = (purpose: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(purpose) })
  const [encryptionKey, hashKey] = await Promise.all([
    crypto.subtle.deriveKey(derive('encrypt'), main, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    crypto.subtle.deriveKey(derive('hash'), main, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
  ])
  const encode = (values: (string | number)[]) => encoder.encode(JSON.stringify(values))

  return {
    async encrypt(value, ...context) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
      const text = encoder.encode(JSON.stringify(value))
      const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode(context) }, encryptionKey, text)
      const stored = new Uint8Array(IV_BYTES + encrypted.byteLength)
      stored.set(iv)
      stored.set(new Uint8Array(encrypted), IV_BYTES)
      return toBase64(stored)
    },
    async decrypt(encrypted, ...context) {
      const stored = fromBase64(encrypted)
      const algorithm = { name: 'AES-GCM', iv: stored.subarray(0, IV_BYTES), additionalData: encode(context) }
      const text = await crypto.subtle.decrypt(algorithm, encryptionKey, stored.subarray(IV_BYTES))
      return JSON.parse(decoder.decode(text))
    },
    async hash(...values) {
      return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', hashKey, encode(values))))
    },
  }
}

// One function for each kind of value, so that every reader and writer uses the same context.
export const hashEmail = (vault: Vault, email: string) => vault.hash('email', email)
/** IDs that differ only in case count as the same, so they get the same hash. */
export const hashCode = (vault: Vault, userId: number, code: string) => vault.hash('code', userId, code.toLowerCase())
export const emailContext = (emailHash: string) => ['email', emailHash] as const
export const jobContext = (userId: number) => ['job', userId] as const
export const monthContext = (jobId: number, month: string) => ['month', jobId, month] as const
