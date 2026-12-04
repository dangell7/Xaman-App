import { derive, generate } from 'xrpl-accountlib';

import { enableKeyRotation, EnableDependencies } from '../enable';
import { deriveRotationKey, entropyFromFamilySeed } from '../derive';
import { ASF_DISABLE_MASTER } from '../batch';
import { LSF_DISABLE_MASTER, rotationState } from '../liveKey';

// a small ledger: applies what is submitted, in order
const setup = (opts: { regularKey?: string; flags?: number; failOn?: string; signerList?: boolean } = {}) => {
    const generated = generate.secretNumbers();
    const derived = derive.secretNumbers(generated.secret.secretNumbers!);
    const address = derived.address!;
    const state = { Account: address, Sequence: 40, Flags: opts.flags ?? 0, RegularKey: opts.regularKey };
    const calls: string[] = [];
    const results = new Map<string, string>();
    let stored: string | undefined;

    const deps: EnableDependencies = {
        networkId: () => 0,
        batchEnabled: jest.fn(async () => true),
        root: jest.fn(async () => ({ ...state, hasSignerList: opts.signerList })),
        fee: jest.fn(async () => '12'),
        lastLedgerSequence: jest.fn(async () => 900),
        storeEntropy: jest.fn(async (hex: string) => {
            calls.push('store');
            stored = hex;
        }),
        signWithMaster: jest.fn(async (tx) => {
            calls.push(`sign ${tx.TransactionType} ${tx.Sequence}`);
            return { blob: JSON.stringify(tx), hash: `${tx.TransactionType}-${tx.Sequence}` };
        }),
        submit: jest.fn(async (blob: string) => {
            const tx = JSON.parse(blob);
            calls.push(`submit ${tx.TransactionType}`);
            const hash = `${tx.TransactionType}-${tx.Sequence}`;
            if (opts.failOn === tx.TransactionType) {
                results.set(hash, 'tecNO_ALTERNATIVE_KEY');
                state.Sequence++;
                return;
            }
            expect(tx.Sequence).toBe(state.Sequence);
            if (tx.TransactionType === 'SetRegularKey') state.RegularKey = tx.RegularKey;
            if (tx.TransactionType === 'AccountSet' && tx.SetFlag === ASF_DISABLE_MASTER) {
                state.Flags |= LSF_DISABLE_MASTER;
            }
            state.Sequence++;
            results.set(hash, 'tesSUCCESS');
        }),
        outcome: jest.fn(async (hash: string) => ({ validated: true, result: results.get(hash) })),
    };
    return { derived, address, state, deps, calls, stored: () => stored };
};

describe('enableKeyRotation', () => {
    it('stores the entropy, then installs key(S) and disables the master, in that order', async () => {
        const { derived, address, state, deps, calls, stored } = setup();
        const result = await enableKeyRotation({ address, type: 'Regular' }, derived, deps);

        expect(calls).toEqual([
            'store',
            'sign SetRegularKey 40',
            'submit SetRegularKey',
            'sign AccountSet 41',
            'submit AccountSet',
        ]);
        const entropy = entropyFromFamilySeed(derived.secret.familySeed!);
        expect(stored()).toBe(entropy.toString('hex'));
        expect(result.keyIndex).toBe(40);
        expect(state.RegularKey).toBe(deriveRotationKey(entropy, 0, address, 40).address);
        expect(state.Flags & LSF_DISABLE_MASTER).not.toBe(0);

        const after = rotationState({ entropy, networkId: 0, accountRoot: state });
        expect(after.rotating && after.liveKey.index).toBe(40);
    });

    it('refuses a Tangem account, a mnemonic and a secret of another account', async () => {
        const { derived, address, deps } = setup();
        await expect(enableKeyRotation({ address, type: 'Tangem' }, derived, deps)).rejects.toThrow(
            'unsupported-account',
        );
        await expect(
            enableKeyRotation({ address, type: 'Regular' }, { ...derived, secret: { mnemonic: 'a b c' } }, deps),
        ).rejects.toThrow('unsupported-account');
        await expect(
            enableKeyRotation({ address: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe', type: 'Regular' }, derived, deps),
        ).rejects.toThrow('secret-mismatch');
    });

    it('refuses without BatchV1_1, with a SignerList, with another RegularKey, with the master disabled', async () => {
        const a = setup();
        (a.deps.batchEnabled as jest.Mock).mockResolvedValue(false);
        await expect(enableKeyRotation({ address: a.address, type: 'Regular' }, a.derived, a.deps)).rejects.toThrow(
            'batch-not-enabled',
        );

        const b = setup({ signerList: true });
        await expect(enableKeyRotation({ address: b.address, type: 'Regular' }, b.derived, b.deps)).rejects.toThrow(
            'signer-list-exists',
        );

        const c = setup({ regularKey: 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe' });
        await expect(enableKeyRotation({ address: c.address, type: 'Regular' }, c.derived, c.deps)).rejects.toThrow(
            'regular-key-exists',
        );

        const d = setup({ flags: LSF_DISABLE_MASTER });
        await expect(enableKeyRotation({ address: d.address, type: 'Regular' }, d.derived, d.deps)).rejects.toThrow(
            'master-disabled',
        );
        [a, b, c, d].forEach((s) => expect(s.deps.submit).not.toHaveBeenCalled());
    });

    it('leaves the master working when disabling it fails, and resumes on the next run', async () => {
        const first = setup({ failOn: 'AccountSet' });
        await expect(
            enableKeyRotation({ address: first.address, type: 'Regular' }, first.derived, first.deps),
        ).rejects.toThrow('disable-failed');
        expect(first.state.Flags & LSF_DISABLE_MASTER).toBe(0);

        // the same ledger, a second run: no second SetRegularKey, only the AccountSet
        const { deps, calls, state } = first;
        calls.length = 0;
        (deps.submit as jest.Mock).mockImplementation(async (blob: string) => {
            const tx = JSON.parse(blob);
            calls.push(`submit ${tx.TransactionType}`);
            state.Flags |= LSF_DISABLE_MASTER;
            state.Sequence++;
        });
        (deps.outcome as jest.Mock).mockResolvedValue({ validated: true, result: 'tesSUCCESS' });
        const result = await enableKeyRotation({ address: first.address, type: 'Regular' }, first.derived, deps);
        expect(calls).toEqual(['store', 'sign AccountSet 42', 'submit AccountSet']);
        expect(result.keyIndex).toBe(40);
        expect(result.rekeyHash).toBeUndefined();
    });

    it('recovers an account that already rotates: stores the entropy and submits nothing', async () => {
        const fresh = setup();
        await enableKeyRotation({ address: fresh.address, type: 'Regular' }, fresh.derived, fresh.deps);
        const { deps, calls, stored } = fresh;
        calls.length = 0;
        const result = await enableKeyRotation({ address: fresh.address, type: 'Regular' }, fresh.derived, deps);
        expect(calls).toEqual(['store']);
        expect(stored()).toBe(entropyFromFamilySeed(fresh.derived.secret.familySeed!).toString('hex'));
        expect(result.keyIndex).toBe(40);
        expect(result.disableHash).toBe('');
    });

    it('stops when the SetRegularKey does not validate, before touching the master', async () => {
        const { derived, address, deps, calls } = setup({ failOn: 'SetRegularKey' });
        await expect(enableKeyRotation({ address, type: 'Regular' }, derived, deps)).rejects.toThrow('rekey-failed');
        expect(calls).not.toContain('sign AccountSet 41');
    });
});
