import * as AccountLib from 'xrpl-accountlib';
import { hashBatchInnerTxn } from 'xrpl-accountlib/dist/utils';

import { createNetworkDefinitions } from '@common/libs/ledger/utils/normalizeDefinitions';

import { deriveRotationKey } from '../derive';
import { LSF_DISABLE_MASTER } from '../liveKey';
import { signWithRotation, signRotateNow, RotationSignDependencies } from '../sign';
import { TF_INDEPENDENT } from '../batch';

import vectors from './fixtures/rotkey-vectors.json';

const ENTROPY = Buffer.from(vectors[0].entropy, 'hex');
const MASTER = vectors[0].masterAddress;
const DEST = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';
const definitions = createNetworkDefinitions(AccountLib.binary.DEFAULT_DEFINITIONS as any);

const deps = (sequence = 30, keyIndex = 28, txs: any[] = []): RotationSignDependencies => ({
    accountRoot: jest.fn(async () => ({
        Account: MASTER,
        Sequence: sequence,
        Flags: LSF_DISABLE_MASTER,
        RegularKey: deriveRotationKey(ENTROPY, 0, MASTER, keyIndex).address,
    })),
    accountTx: jest.fn(async () => txs),
    lastLedgerSequence: jest.fn(async () => 1000),
});

const input = (userTx: any = { TransactionType: 'Payment', Account: MASTER, Destination: DEST, Amount: '5' }) => ({
    entropy: ENTROPY,
    networkId: 0,
    masterAddress: MASTER,
    userTx,
    fee: '12',
    definitions,
});

describe('signWithRotation', () => {
    it('signs the rotation Batch with the live key and returns the user inner hash as id', async () => {
        const signed = await signWithRotation(input(), deps());
        const decoded = AccountLib.binary.decode(signed.signedTransaction, definitions) as any;

        expect(decoded.TransactionType).toBe('Batch');
        expect(decoded.Account).toBe(MASTER);
        expect(decoded.Sequence).toBe(30);
        expect(decoded.Flags).toBe(TF_INDEPENDENT);
        expect(decoded.Fee).toBe('48');
        expect(decoded.SigningPubKey).toBe(deriveRotationKey(ENTROPY, 0, MASTER, 28).publicKey);
        expect(decoded.SigningPubKey).toBe(signed.signerPubKey);

        const [rekey, user] = decoded.RawTransactions.map((r: any) => r.RawTransaction);
        expect(rekey.RegularKey).toBe(deriveRotationKey(ENTROPY, 0, MASTER, 31).address);
        expect(user.TransactionType).toBe('Payment');
        expect(signed.id).toBe(hashBatchInnerTxn(user, definitions));
        expect(signed.id).not.toBe(signed.batchId);
        expect(signed.keyIndex).toBe(28);
        expect(signed.nextKeyIndex).toBe(31);
    });

    it('refuses a transaction it cannot wrap, before reading the ledger', async () => {
        const d = deps();
        await expect(signWithRotation(input({ TransactionType: 'SetRegularKey', Account: MASTER }), d)).rejects.toThrow(
            'out of key rotation',
        );
        expect(d.accountRoot).not.toHaveBeenCalled();
    });

    it('still signs, and rotates away, when the live key is already on ledger', async () => {
        const live = deriveRotationKey(ENTROPY, 0, MASTER, 28);
        const signed = await signWithRotation(
            input(),
            deps(30, 28, [{ validated: true, tx_json: { SigningPubKey: live.publicKey } }]),
        );
        expect(signed.exposed).toBe(true);
        expect(signed.nextKeyIndex).toBe(31);
        expect((await signWithRotation(input(), deps())).exposed).toBe(false);
    });

    it('refuses when the ledger does not show a rotating account', async () => {
        const d = deps();
        (d.accountRoot as jest.Mock).mockResolvedValue({ Account: MASTER, Sequence: 30, Flags: 0 });
        await expect(signWithRotation(input(), d)).rejects.toThrow('master-enabled');
    });
});

describe('signRotateNow', () => {
    it('signs a standalone SetRegularKey at Sequence U installing key(U), with the live key', async () => {
        const signed = await signRotateNow({ ...input(), userTx: undefined } as any, deps(30, 28));
        const decoded = AccountLib.binary.decode(signed.signedTransaction, definitions) as any;
        expect(decoded.TransactionType).toBe('SetRegularKey');
        expect(decoded.Sequence).toBe(30);
        expect(decoded.RegularKey).toBe(deriveRotationKey(ENTROPY, 0, MASTER, 30).address);
        expect(decoded.SigningPubKey).toBe(deriveRotationKey(ENTROPY, 0, MASTER, 28).publicKey);
    });
});
