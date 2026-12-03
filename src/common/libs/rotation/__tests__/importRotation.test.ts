import { derive, generate } from 'xrpl-accountlib';

import { recognizeRotatingImport } from '../importRotation';
import { deriveRotationKey, entropyFromFamilySeed } from '../derive';
import { LSF_DISABLE_MASTER } from '../liveKey';

const account = () => derive.secretNumbers(generate.secretNumbers().secret.secretNumbers!);

describe('recognizeRotatingImport', () => {
    it('stores the entropy of an account whose RegularKey is one of its rotation keys', async () => {
        const derived = account();
        const entropy = entropyFromFamilySeed(derived.secret.familySeed!);
        const storeEntropy = jest.fn(async () => undefined);
        const ok = await recognizeRotatingImport(derived, {
            networkId: () => 0,
            accountRoot: async () => ({
                Account: derived.address!,
                Sequence: 90,
                Flags: LSF_DISABLE_MASTER,
                RegularKey: deriveRotationKey(entropy, 0, derived.address!, 88).address,
            }),
            storeEntropy,
        });
        expect(ok).toBe(true);
        expect(storeEntropy).toHaveBeenCalledWith(entropy.toString('hex'));
    });

    it('stores nothing for an ordinary account, an unknown ledger account or a mnemonic', async () => {
        const derived = account();
        const storeEntropy = jest.fn(async () => undefined);
        const deps = { networkId: () => 0, storeEntropy };

        expect(
            await recognizeRotatingImport(derived, {
                ...deps,
                accountRoot: async () => ({ Account: derived.address!, Sequence: 5, Flags: 0 }),
            }),
        ).toBe(false);
        expect(
            await recognizeRotatingImport(derived, {
                ...deps,
                accountRoot: async () => {
                    throw new Error('actNotFound');
                },
            }),
        ).toBe(false);
        expect(
            await recognizeRotatingImport(
                { ...derived, secret: { mnemonic: 'a b c', familySeed: derived.secret.familySeed } },
                { ...deps, accountRoot: async () => ({ Account: derived.address!, Sequence: 5 }) },
            ),
        ).toBe(false);
        expect(storeEntropy).not.toHaveBeenCalled();
    });
});
