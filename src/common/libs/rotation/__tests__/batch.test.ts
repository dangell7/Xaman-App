import {
    buildMigration,
    buildRotationBatch,
    rotationRefusal,
    ASF_DISABLE_MASTER,
    TF_ALL_OR_NOTHING,
    TF_INDEPENDENT,
    TF_INNER_BATCH_TXN,
} from '../batch';

const ACCOUNT = 'rNiNSFyhVr5xfp8o8G5Ku81if8rdDrai5z';
const NEXT = 'rNLH1LR1d5uArqP14ikfQoR3gReGWV5x3e';
const DEST = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

const payment = { TransactionType: 'Payment', Account: ACCOUNT, Destination: DEST, Amount: '1000' };

describe('buildMigration', () => {
    it('gives SetRegularKey at S then AccountSet asfDisableMaster at S+1, both master signed', () => {
        const [rekey, disable] = buildMigration({
            account: ACCOUNT,
            sequence: 10,
            fee: '12',
            lastLedgerSequence: 500,
            networkId: 0,
            firstKeyAddress: NEXT,
        });
        expect(rekey).toEqual({
            TransactionType: 'SetRegularKey',
            Account: ACCOUNT,
            RegularKey: NEXT,
            Sequence: 10,
            Fee: '12',
            LastLedgerSequence: 500,
        });
        expect(disable).toEqual({
            TransactionType: 'AccountSet',
            Account: ACCOUNT,
            SetFlag: ASF_DISABLE_MASTER,
            Sequence: 11,
            Fee: '12',
            LastLedgerSequence: 500,
        });
    });

    it('adds NetworkID only above 1024', () => {
        const opts = { account: ACCOUNT, sequence: 1, fee: '12', lastLedgerSequence: 9, firstKeyAddress: NEXT };
        expect(buildMigration({ ...opts, networkId: 1024 })[0]).not.toHaveProperty('NetworkID');
        expect(buildMigration({ ...opts, networkId: 21337 })[1].NetworkID).toBe(21337);
    });
});

describe('buildRotationBatch', () => {
    const base = {
        account: ACCOUNT,
        sequence: 20,
        fee: '15',
        lastLedgerSequence: 700,
        networkId: 0,
        nextKeyAddress: NEXT,
    };

    it('puts the rotation first under tfIndependent and the user tx second', () => {
        const batch = buildRotationBatch({ ...base, userTx: { ...payment, Flags: 131072 } });

        expect(batch.TransactionType).toBe('Batch');
        expect(batch.Account).toBe(ACCOUNT);
        expect(batch.Flags).toBe(TF_INDEPENDENT);
        expect(batch.Flags & TF_ALL_OR_NOTHING).toBe(0);
        expect(batch.Sequence).toBe(20);
        expect(batch.Fee).toBe('60');
        expect(batch.LastLedgerSequence).toBe(700);
        expect(batch).not.toHaveProperty('NetworkID');

        const [rekey, user] = batch.RawTransactions.map((r: any) => r.RawTransaction);
        expect(rekey).toEqual({
            TransactionType: 'SetRegularKey',
            Account: ACCOUNT,
            RegularKey: NEXT,
            Sequence: 21,
            Fee: '0',
            SigningPubKey: '',
            Flags: TF_INNER_BATCH_TXN,
        });
        expect(user).toEqual({
            ...payment,
            Sequence: 22,
            Fee: '0',
            SigningPubKey: '',
            Flags: (131072 | TF_INNER_BATCH_TXN) >>> 0,
        });
        expect(user).not.toHaveProperty('LastLedgerSequence');
    });

    it('replaces the user Fee, Sequence, SigningPubKey and LastLedgerSequence', () => {
        const batch = buildRotationBatch({
            ...base,
            userTx: { ...payment, Fee: '999', Sequence: 1, SigningPubKey: 'AB', LastLedgerSequence: 5 },
        });
        const user = batch.RawTransactions[1].RawTransaction;
        expect(user.Fee).toBe('0');
        expect(user.Sequence).toBe(22);
        expect(user.SigningPubKey).toBe('');
        expect(user).not.toHaveProperty('LastLedgerSequence');
    });

    it('puts NetworkID on the outer and both inner transactions above 1024', () => {
        const batch = buildRotationBatch({ ...base, networkId: 21337, userTx: payment });
        expect(batch.NetworkID).toBe(21337);
        batch.RawTransactions.forEach((r: any) => expect(r.RawTransaction.NetworkID).toBe(21337));
    });

    it('refuses a transaction it may not wrap', () => {
        expect(() => buildRotationBatch({ ...base, userTx: { ...payment, TicketSequence: 3 } })).toThrow('Ticket');
        expect(() => buildRotationBatch({ ...base, userTx: { ...payment, Account: DEST } })).toThrow('account');
        expect(() => buildRotationBatch({ ...base, fee: '0', userTx: payment })).toThrow('fee');
    });
});

describe('rotationRefusal', () => {
    it.each([
        [{ TransactionType: 'Batch' }, 'Batch'],
        [{ TransactionType: 'VaultDeposit' }, 'inside a Batch'],
        [{ TransactionType: 'LoanSet' }, 'inside a Batch'],
        [{ TransactionType: 'LoanBrokerSet' }, 'inside a Batch'],
        [{ TransactionType: 'SetRegularKey' }, 'out of key rotation'],
        [{ TransactionType: 'SignerListSet' }, 'out of key rotation'],
        [{ TransactionType: 'AccountSet', ClearFlag: ASF_DISABLE_MASTER }, 'out of key rotation'],
        [{ TransactionType: 'AccountDelete' }, 'AccountDelete'],
        [{ TransactionType: 'EscrowFinish', Fulfillment: 'A0' }, 'Fulfillment'],
        [{ TransactionType: 'Payment', TicketSequence: 1 }, 'Ticket'],
        [{ TransactionType: 'Payment', AccountTxnID: 'AA' }, 'AccountTxnID'],
        [{ TransactionType: 'Payment', Signers: [] }, 'multi-sign'],
    ])('refuses %j', (tx, reason) => {
        expect(rotationRefusal({ Account: ACCOUNT, ...tx }, ACCOUNT)).toContain(reason);
    });

    it('allows a plain Payment, an AccountSet SetFlag and an EscrowFinish without Fulfillment', () => {
        expect(rotationRefusal(payment, ACCOUNT)).toBeUndefined();
        expect(rotationRefusal({ TransactionType: 'AccountSet', Account: ACCOUNT, SetFlag: 8 }, ACCOUNT)).toBeUndefined();
        expect(rotationRefusal({ TransactionType: 'EscrowFinish', Account: ACCOUNT }, ACCOUNT)).toBeUndefined();
    });
});
