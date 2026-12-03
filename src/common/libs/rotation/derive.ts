/**
 * One-time rotation keys for an XRPL account (Xaman issue #293).
 *
 * key(n) is installed by the SetRegularKey whose own Sequence is n. It is the ed25519 family seed of
 *   HMAC-SHA512(key = entropy,
 *               msg = "xaman-rotkey-v1" || 0xED || NetworkID u32 BE || masterAccountID (20) || n u32 BE)[0..16]
 * where entropy is the 16 bytes behind the user's secret numbers or family seed.
 *
 * Imports no React Native code, so it runs in Jest and in Node.
 */
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import { derive, libraries } from 'xrpl-accountlib';

export const ROTATION_KEY_PREFIX = 'xaman-rotkey-v1';
const ED25519_MARKER = 0xed;
const UINT32_MAX = 0xffffffff;

export interface RotationKey {
    index: number;
    keyseed: string;
    familySeed: string;
    publicKey: string;
    privateKey: string;
    address: string;
}

const u32 = (value: number, what: string): Buffer => {
    if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
        throw new Error(`${what} must be an unsigned 32-bit integer`);
    }
    const out = Buffer.alloc(4);
    out.writeUInt32BE(value);
    return out;
};

export const rotationKeyMessage = (networkId: number, masterAddress: string, index: number): Buffer => {
    const accountId = Buffer.from(libraries.rippleAddressCodec.decodeAccountID(masterAddress));
    return Buffer.concat([
        Buffer.from(ROTATION_KEY_PREFIX, 'utf8'),
        Buffer.from([ED25519_MARKER]),
        u32(networkId, 'NetworkID'),
        accountId,
        u32(index, 'Rotation key index'),
    ]);
};

export const deriveRotationKey = (
    entropy: Uint8Array,
    networkId: number,
    masterAddress: string,
    index: number,
): RotationKey => {
    if (entropy.length !== 16) {
        throw new Error('Rotation entropy must be 16 bytes');
    }
    const message = rotationKeyMessage(networkId, masterAddress, index);
    const keyseed = Buffer.from(hmac(sha512, entropy, message)).subarray(0, 16);
    const familySeed = libraries.rippleAddressCodec.encodeSeed(keyseed, 'ed25519');
    const { publicKey, privateKey } = libraries.rippleKeypairs.deriveKeypair(familySeed);
    return {
        index,
        keyseed: keyseed.toString('hex'),
        familySeed,
        publicKey,
        privateKey,
        address: libraries.rippleKeypairs.deriveAddress(publicKey),
    };
};

/** The 16 bytes of entropy behind a family seed (secret numbers encode the same bytes). */
export const entropyFromFamilySeed = (familySeed: string): Buffer => {
    return Buffer.from(libraries.rippleAddressCodec.decodeSeed(familySeed).bytes);
};

/**
 * The accountlib signer for a rotation key. A regular key signs as a single signer on a transaction
 * whose Account is the master address; signAs() would make it a multi-sign signature instead.
 */
export const rotationKeySigner = (key: RotationKey) => derive.familySeed(key.familySeed, { algorithm: 'ed25519' });
