/**
 * The ledger reads key rotation signing needs, through the app's connection (Xaman issue #293).
 */
import LedgerService from '@services/LedgerService';

import { RotationSignDependencies } from './sign';

/** Batch transactions expire this many ledgers after the last known ledger. */
export const ROTATION_LAST_LEDGER_OFFSET = 20;

export const rotationLedgerDependencies = (): RotationSignDependencies => ({
    accountRoot: async (address: string) => {
        const response: any = await LedgerService.getAccountInfo(address);
        if (!response || 'error' in response || !response.account_data) {
            throw new Error(`Unable to read the account from the ledger: ${response?.error ?? 'no answer'}`);
        }
        return response.account_data;
    },
    accountTx: async (address: string) => {
        const response: any = await LedgerService.getTransactions(address, undefined, 10);
        if (!response || 'error' in response) {
            throw new Error(`Unable to read the account transactions: ${response?.error ?? 'no answer'}`);
        }
        return response.transactions ?? [];
    },
    lastLedgerSequence: async () => LedgerService.getLedgerStatus().LastLedger + ROTATION_LAST_LEDGER_OFFSET,
});
