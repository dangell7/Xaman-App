import { SignMixin } from '../Sign.mixin';
import { AccountSet } from '../../transactions/genuine/AccountSet';

jest.mock('@services/NetworkService');

const A = 'rUwaiErsYE5kibUUtaPczXZVVd73VNy4R9';
const D = 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh';

const root = (Account: string, before: string, after: string, seqBefore: number, seqAfter: number) => ({
    ModifiedNode: {
        LedgerEntryType: 'AccountRoot',
        LedgerIndex: Account === A ? 'A'.repeat(64) : 'B'.repeat(64),
        FinalFields: { Account, Balance: after, Sequence: seqAfter, Flags: 0, OwnerCount: 0 },
        PreviousFields: {
            ...(before !== after ? { Balance: before } : {}),
            ...(seqBefore !== seqAfter ? { Sequence: seqBefore } : {}),
        },
    },
});

const Mixed = SignMixin(AccountSet);

describe('service fee: value moved by a no-value transaction', () => {
    it('plain AccountSet from A: no value moved, no service fee', async () => {
        const tx = new Mixed(
            { TransactionType: 'AccountSet', Account: A, Fee: '12', Sequence: 41 } as any,
            {
                TransactionResult: 'tesSUCCESS',
                AffectedNodes: [root(A, '100000000', '99999988', 41, 42)],
            } as any,
        );
        expect(await tx.serviceFeeShouldSubmit()).toBe(false);
    });

    it('delegated AccountSet from A signed by D: no value moved, so no service fee is expected', async () => {
        const tx = new Mixed(
            { TransactionType: 'AccountSet', Account: A, Delegate: D, Fee: '12', Sequence: 41 } as any,
            {
                TransactionResult: 'tesSUCCESS',
                AffectedNodes: [root(A, '100000000', '100000000', 41, 42), root(D, '50000000', '49999988', 7, 7)],
            } as any,
        );
        expect(await tx.serviceFeeShouldSubmit()).toBe(false);
    });
});
