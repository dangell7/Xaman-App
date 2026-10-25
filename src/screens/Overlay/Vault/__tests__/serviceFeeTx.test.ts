import { binary, derive, sign, XrplDefinitions } from 'xrpl-accountlib';

import LedgerService from '@services/LedgerService';

import { buildServiceFeePayment, getServiceFeeTx } from '../ServiceFee';
import { AuthMethods } from '../types';

describe('service fee signing', () => {
    const account = 'rfajymHqQd4K23NHG3AeEQaqUj5ZqscvWo';

    const batch = {
        ServiceFee: 8,
        NetworkID: 0,
        JsonForSigning: {
            TransactionType: 'Batch',
            Account: account,
            Sequence: 76396596,
            Fee: '48',
            Flags: 65536,
            LastLedgerSequence: 107859757,
            RawTransactions: [
                {
                    RawTransaction: {
                        Account: account,
                        TransactionType: 'Payment',
                        Sequence: 76396597,
                        Fee: '0',
                    },
                },
                {
                    RawTransaction: {
                        Account: account,
                        TransactionType: 'Payment',
                        Sequence: 76396598,
                        Fee: '0',
                    },
                },
            ],
        },
    };

    it('signs the fee one sequence past the inner transactions, with a short last ledger', () => {
        const { feeTrx } = buildServiceFeePayment(batch as any, { id: 'AB'.repeat(32) });
        expect(feeTrx.Sequence).toBe(76396599);
        expect(feeTrx.LastLedgerSequence).toBe(107859777);
        expect(feeTrx.Amount).toBe('8');
        expect(feeTrx.Account).toBe(account);

        const signer = derive.passphrase('masterpassphrase');
        const signed = sign(
            {
                ...feeTrx,
                Account: signer.address,
            },
            signer,
        );

        expect(signed.txJson.Sequence).toBe(76396599);
        expect(signed.txJson.LastLedgerSequence).toBe(107859777);
        expect(signed.signedTransaction).toEqual(expect.any(String));
    });

    it('takes the fee from the Delegate that signs, at its own sequence', () => {
        const delegated = {
            ServiceFee: 8,
            NetworkID: 0,
            JsonForSigning: {
                TransactionType: 'Payment',
                Account: account,
                Delegate: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
                Destination: 'rPJLVD5wBodKz721xk3V3AT7wUJx878ajU',
                Amount: '1000000',
                Sequence: 41,
                Fee: '12',
                LastLedgerSequence: 1020,
            },
        };

        const { feeTrx, sequence } = buildServiceFeePayment(delegated as any, { id: 'AB'.repeat(32) });

        expect(feeTrx.Account).toBe('rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh');
        // the Delegate sequence is read from the ledger: the delegated transaction uses the Account sequence
        expect(sequence).toBeUndefined();
        expect(feeTrx.LastLedgerSequence).toBe(1040);
    });

    it('signs the fee of a delegated transaction from the Delegate at the Delegate sequence', async () => {
        const delegate = derive.passphrase('masterpassphrase');
        const sequence = jest
            .spyOn(LedgerService, 'getAccountSequence')
            .mockImplementation((address: string) => Promise.resolve(address === delegate.address ? 7 : 41));

        const signedFee = await getServiceFeeTx(
            {
                ServiceFee: 8,
                JsonForSigning: {
                    TransactionType: 'Payment',
                    Account: account,
                    Delegate: delegate.address,
                    Destination: 'rPJLVD5wBodKz721xk3V3AT7wUJx878ajU',
                    Amount: '1000000',
                    Sequence: 41,
                    Fee: '12',
                },
            } as any,
            { id: 'AB'.repeat(32) } as any,
            delegate,
            new XrplDefinitions(binary.DEFAULT_DEFINITIONS),
            AuthMethods.PIN,
        );

        expect(sequence).toHaveBeenCalledWith(delegate.address);
        expect(signedFee?.txJson).toEqual(
            expect.objectContaining({ Account: delegate.address, Sequence: 7, Amount: '8' }),
        );
        sequence.mockRestore();
    });
});
