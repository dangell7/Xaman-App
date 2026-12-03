import { deriveRotationKey, rotationKeyMessage, entropyFromFamilySeed } from '../derive';

// Written by an independent implementation (python3 hmac/hashlib + xrpl-py), not by derive.ts:
// sandbox xaman-key-rotation/harness/vectors.py
import vectors from './fixtures/rotkey-vectors.json';

describe('rotation key derivation (#293)', () => {
    it.each(vectors.map((v) => [`${v.entropy.slice(0, 8)} net ${v.networkId} seq ${v.sequence}`, v]))(
        'matches the independent vector %s',
        (_name, v) => {
            const entropy = Buffer.from(v.entropy, 'hex');

            expect(rotationKeyMessage(v.networkId, v.masterAddress, v.sequence).toString('hex')).toBe(v.msg);

            const key = deriveRotationKey(entropy, v.networkId, v.masterAddress, v.sequence);
            expect(key.keyseed).toBe(v.keyseed);
            expect(key.familySeed).toBe(v.familySeed);
            expect(key.publicKey).toBe(v.publicKey);
            expect(key.address).toBe(v.address);
            expect(key.index).toBe(v.sequence);
        },
    );

    it('gives an ed25519 family seed', () => {
        const v = vectors[0];
        const key = deriveRotationKey(Buffer.from(v.entropy, 'hex'), 0, v.masterAddress, 5);
        expect(key.familySeed.startsWith('sEd')).toBe(true);
        expect(key.publicKey.startsWith('ED')).toBe(true);
    });

    it('recovers the entropy from a secp256k1 family seed', () => {
        const entropy = entropyFromFamilySeed('snoPBrXtMeMyMHUVTgbuqAfg1SUTb');
        expect(entropy).toHaveLength(16);
    });

    it('refuses bad input', () => {
        const v = vectors[0];
        const entropy = Buffer.from(v.entropy, 'hex');
        expect(() => deriveRotationKey(entropy.subarray(0, 15), 0, v.masterAddress, 1)).toThrow('16 bytes');
        expect(() => deriveRotationKey(entropy, -1, v.masterAddress, 1)).toThrow('NetworkID');
        expect(() => deriveRotationKey(entropy, 0, v.masterAddress, 2 ** 32)).toThrow('index');
        expect(() => deriveRotationKey(entropy, 0, 'not-an-address', 1)).toThrow();
    });
});
