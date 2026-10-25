import { binary, derive, sign as accountLibSign, XrplDefinitions } from 'xrpl-accountlib';

import LedgerService from '@services/LedgerService';
import NetworkService from '@services/NetworkService';
import { Navigator } from '@common/helpers/navigator';

import { SignMixin } from '../Sign.mixin';
import { Batch } from '../../transactions/genuine/Batch';
import { Payment } from '../../transactions/genuine/Payment';
import { PaymentChannelCreate } from '../../transactions/genuine/PaymentChannelCreate';

jest.mock('@services/NetworkService');

const delegateKey = derive.passphrase('masterpassphrase');
const D = delegateKey.address!; // the Delegate: signs on behalf of A
const A = 'rUwaiErsYE5kibUUtaPczXZVVd73VNy4R9'; // the Account the transaction is sent from
const X = 'rhpHaFggC92ELty3n3yDEtuFgWxXWkUFET'; // neither
const Destination = 'rPJLVD5wBodKz721xk3V3AT7wUJx878ajU';

const delegatedPayment = {
    TransactionType: 'Payment',
    Account: A,
    Delegate: D,
    Destination,
    Amount: '1000000',
    Fee: '12',
};

const MixedPayment = SignMixin(Payment);
const MixedBatch = SignMixin(Batch);
const MixedPaymentChannelCreate = SignMixin(PaymentChannelCreate);

describe('Signing a transaction that carries Delegate (PermissionDelegationV1_1)', () => {
    let overlay: jest.SpyInstance;

    beforeEach(() => {
        jest.spyOn(NetworkService, 'getNetworkDefinitions').mockReturnValue(
            new XrplDefinitions(binary.DEFAULT_DEFINITIONS),
        );
        overlay = jest.spyOn(Navigator, 'showOverlay').mockImplementation(() => Promise.resolve() as any);
    });
    afterEach(() => jest.restoreAllMocks());

    describe('signer selection', () => {
        it('requires the Delegate to sign', () => {
            expect(new MixedPayment(delegatedPayment as any).requiredSigners([], false)).toEqual([D]);
        });

        it('requires the Delegate when the payload forced signers include it', () => {
            expect(new MixedPayment(delegatedPayment as any).requiredSigners([X, D], false)).toEqual([D]);
        });

        it('keeps the payload forced signers when they leave the Delegate out, so sign() refuses them', () => {
            expect(new MixedPayment(delegatedPayment as any).requiredSigners([X], false)).toEqual([X]);
        });

        it('keeps the payload forced signers on a multi-sign payload: the Delegate signer list members sign', () => {
            expect(new MixedPayment(delegatedPayment as any).requiredSigners([], true)).toEqual([]);
        });

        it('keeps the payload forced signers when there is no Delegate', () => {
            const payment = { ...delegatedPayment, Delegate: undefined };
            expect(new MixedPayment(payment as any).requiredSigners([X], false)).toEqual([X]);
            expect(new MixedPayment(payment as any).requiredSigners([], false)).toEqual([]);
        });

        it('keeps the Account when the Delegate is selected to sign', () => {
            const tx = new MixedPayment(delegatedPayment as any);
            expect(tx.accountForSource(D)).toBeUndefined();
        });

        it('makes the selected account the Account when there is no Delegate', () => {
            const tx = new MixedPayment({ ...delegatedPayment, Delegate: undefined } as any);
            expect(tx.accountForSource(X)).toBe(X);
        });

        it('keeps the Account of a multi-sign payload and of an Import', () => {
            const tx = new MixedPayment({ ...delegatedPayment, Delegate: undefined } as any);
            expect(tx.accountForSource(X, undefined, true)).toBeUndefined();
        });

        it('refuses to sign with the Account: only the Delegate may sign', async () => {
            await expect(new MixedPayment(delegatedPayment as any).sign({ address: A } as any)).rejects.toThrow(
                `This transaction can only be signed by its Delegate (${D}), on behalf of ${A}.`,
            );
            expect(overlay).not.toHaveBeenCalled();
        });

        it('refuses to sign with an account that is neither', async () => {
            await expect(new MixedPayment(delegatedPayment as any).sign({ address: X } as any)).rejects.toThrow(
                `This transaction can only be signed by its Delegate (${D}), on behalf of ${A}.`,
            );
        });

        it('refuses a Delegate transaction without Account: the Delegate signs on behalf of it', async () => {
            const tx = new MixedPayment({ ...delegatedPayment, Account: undefined } as any);
            await expect(tx.sign({ address: D } as any)).rejects.toThrow(
                'A transaction with a Delegate must set the Account it is sent from.',
            );
        });

        it('refuses a Delegate equal to the Account', async () => {
            const tx = new MixedPayment({ ...delegatedPayment, Account: D } as any);
            await expect(tx.sign({ address: D } as any)).rejects.toThrow(
                'The Delegate of a transaction cannot be its Account.',
            );
        });

        it('refuses a Batch carrying Delegate, which xrpld does not let anyone delegate', async () => {
            const tx = new MixedBatch({
                TransactionType: 'Batch',
                Account: A,
                Delegate: D,
                Fee: '40',
                Sequence: 1,
                Flags: 0x00010000,
                RawTransactions: [],
            } as any);
            await expect(tx.sign({ address: D } as any)).rejects.toThrow('A Batch cannot be signed by a Delegate.');
        });
    });

    describe('autofill', () => {
        it('takes the Sequence of the Account, not of the Delegate', async () => {
            const sequence = jest
                .spyOn(LedgerService, 'getAccountSequence')
                .mockImplementation((address: string) => Promise.resolve(address === A ? 41 : 7));

            const tx = new MixedPayment(delegatedPayment as any);
            await tx.prepare({ address: D } as any);

            expect(sequence).toHaveBeenCalledWith(A);
            expect(tx.Sequence).toBe(41);
        });

        it('does not fill PaymentChannelCreate PublicKey with the Delegate key', async () => {
            jest.spyOn(LedgerService, 'getAccountSequence').mockResolvedValue(41);
            const tx = new MixedPaymentChannelCreate({
                TransactionType: 'PaymentChannelCreate',
                Account: A,
                Delegate: D,
                Destination,
                Amount: '1000000',
                SettleDelay: 86400,
                Fee: '12',
            } as any);

            await expect(tx.prepare({ address: D, publicKey: delegateKey.keypair.publicKey } as any)).rejects.toThrow(
                'A PaymentChannelCreate signed by a Delegate must set PublicKey.',
            );
            expect((tx as any).PublicKey).toBeUndefined();
        });
    });

    describe('the signed transaction', () => {
        it('is the reviewed transaction, sent from the Account and signed with the Delegate key', async () => {
            jest.spyOn(LedgerService, 'getAccountSequence').mockResolvedValue(41);
            jest.spyOn(LedgerService, 'getLedgerStatus').mockReturnValue({ Fee: 12, LastLedger: 1000 } as any);

            const tx = new MixedPayment(delegatedPayment as any);
            const reviewed = { ...tx.JsonForSigning };
            expect(reviewed).toEqual(delegatedPayment);

            tx.sign({ address: D } as any);
            // let sign() reach the vault overlay
            await new Promise((resolve) => {
                setImmediate(resolve);
            });

            expect(overlay).toHaveBeenCalledTimes(1);
            const { account, transaction, multiSign } = overlay.mock.calls[0][1];
            expect(account.address).toBe(D);
            expect(multiSign).toBe(false);

            // as the vault overlay does
            transaction.populateFields();
            const definitions = NetworkService.getNetworkDefinitions();
            const signed = accountLibSign(transaction.JsonForSigning, delegateKey, definitions);
            const decoded = binary.decode(signed.signedTransaction, definitions);

            expect(decoded).toEqual({
                ...reviewed,
                Sequence: 41,
                LastLedgerSequence: 1000 + transaction.DefaultLastLedgerOffset,
                SigningPubKey: delegateKey.keypair.publicKey,
                TxnSignature: expect.any(String),
            });
        });
    });

    describe('a Batch inner transaction carrying Delegate', () => {
        const inner = (Account: string, Sequence: number, extra: Record<string, any> = {}) => ({
            RawTransaction: {
                TransactionType: 'Payment',
                Account,
                Destination,
                Amount: '1000',
                Fee: '0',
                Flags: 0x40000000,
                SigningPubKey: '',
                Sequence,
                ...extra,
            },
        });
        const batch = {
            TransactionType: 'Batch',
            Account: X,
            Fee: '40',
            Sequence: 5,
            Flags: 0x00010000,
            RawTransactions: [inner(X, 6), inner(A, 3, { Delegate: D })],
        };

        it('names no field Xaman cannot sign', () => {
            expect(new MixedBatch(batch as any).unsignableFields()).toEqual([]);
        });

        it('is co-signed by the Delegate, as xrpld requires its BatchSigner', () => {
            const tx = new MixedBatch(batch as any);
            expect(tx.innerBatchSigners(true)).toEqual([D]);
            expect(tx.isBatchCoSigner(D)).toBe(true);
            expect(tx.isBatchCoSigner(A)).toBe(false);
        });

        it('refuses the inner Account as a co-signer', async () => {
            await expect(new MixedBatch(batch as any).sign({ address: A } as any)).rejects.toThrow(
                `This Batch can only be signed by its Account (${X}) or by one of its inner accounts.`,
            );
        });
    });
});
