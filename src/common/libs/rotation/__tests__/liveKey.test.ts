import { deriveRotationKey } from '../derive';
import { findLiveKey, rotationState, isLiveKeyExposed, LSF_DISABLE_MASTER, MAX_KEY_WALK } from '../liveKey';

import vectors from './fixtures/rotkey-vectors.json';

const ENTROPY = Buffer.from(vectors[0].entropy, 'hex');
const MASTER = vectors[0].masterAddress;
const NET = 0;

const root = (sequence: number, keyIndex: number, flags = LSF_DISABLE_MASTER) => ({
    Account: MASTER,
    Sequence: sequence,
    Flags: flags,
    RegularKey: deriveRotationKey(ENTROPY, NET, MASTER, keyIndex).address,
});

describe('findLiveKey', () => {
    it.each([1, 2, 5])('finds the key installed at Sequence - %i', (offset) => {
        const key = findLiveKey(ENTROPY, NET, MASTER, 100, root(100, 100 - offset).RegularKey);
        expect(key.index).toBe(100 - offset);
    });

    it(`finds the key at the end of the walk (Sequence - ${MAX_KEY_WALK})`, () => {
        const sequence = MAX_KEY_WALK + 10;
        const key = findLiveKey(ENTROPY, NET, MASTER, sequence, root(sequence, sequence - MAX_KEY_WALK).RegularKey);
        expect(key.index).toBe(10);
    });

    it('errors past the end of the walk', () => {
        const sequence = MAX_KEY_WALK + 10;
        const { RegularKey } = root(sequence, sequence - MAX_KEY_WALK - 1);
        expect(() => findLiveKey(ENTROPY, NET, MASTER, sequence, RegularKey)).toThrow('not one of');
    });

    it('never looks at or above the current Sequence', () => {
        expect(() => findLiveKey(ENTROPY, NET, MASTER, 100, root(100, 100).RegularKey)).toThrow('not one of');
    });
});

describe('rotationState', () => {
    it('is rotating with entropy, master disabled and a matching RegularKey', () => {
        const state = rotationState({ entropy: ENTROPY, networkId: NET, accountRoot: root(50, 48) });
        expect(state.rotating).toBe(true);
        expect(state.rotating && state.liveKey.index).toBe(48);
    });

    it('is not rotating without entropy', () => {
        expect(rotationState({ entropy: undefined, networkId: NET, accountRoot: root(50, 48) })).toEqual({
            rotating: false,
            reason: 'no-entropy',
        });
    });

    it('is not rotating while the master key works', () => {
        expect(rotationState({ entropy: ENTROPY, networkId: NET, accountRoot: root(50, 48, 0) }).rotating).toBe(false);
    });

    it('is not rotating when the RegularKey is not a rotation key', () => {
        const accountRoot = { ...root(50, 48), RegularKey: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe' };
        expect(rotationState({ entropy: ENTROPY, networkId: NET, accountRoot })).toEqual({
            rotating: false,
            reason: 'regular-key-mismatch',
        });
    });
});

describe('isLiveKeyExposed', () => {
    const live = deriveRotationKey(ENTROPY, NET, MASTER, 48);

    it('is true when a validated transaction carries the live public key', () => {
        const txs = [
            { validated: true, tx_json: { SigningPubKey: 'ED00' } },
            { validated: true, tx: { SigningPubKey: live.publicKey.toLowerCase() } },
        ];
        expect(isLiveKeyExposed(live.publicKey, txs)).toBe(true);
    });

    it('is false otherwise', () => {
        expect(isLiveKeyExposed(live.publicKey, [{ validated: true, tx_json: { SigningPubKey: 'ED00' } }])).toBe(false);
        expect(isLiveKeyExposed(live.publicKey, [{ validated: false, tx_json: { SigningPubKey: live.publicKey } }])).toBe(
            false,
        );
    });
});
