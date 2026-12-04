/**
 * Import of an account that already uses key rotation (Xaman issue #293): a new device, or the
 * account removed and imported again. The ledger shows the master disabled and a RegularKey that is
 * one of the account's rotation keys; storing the entropy lets the app sign for it again.
 *
 * No React Native imports: the import screen passes the dependencies.
 */
import { DerivedSecret } from './enable';
import { entropyFromFamilySeed } from './derive';
import { rotationState, AccountRootFields } from './liveKey';

export interface ImportRotationDependencies {
    networkId: () => number;
    accountRoot: (address: string) => Promise<AccountRootFields>;
    storeEntropy: (entropyHex: string) => Promise<void>;
}

/** True when the imported account is rotating and its entropy was stored. Never throws. */
export const recognizeRotatingImport = async (
    derived: DerivedSecret,
    deps: ImportRotationDependencies,
): Promise<boolean> => {
    try {
        if (!derived?.address || !derived.secret?.familySeed || derived.secret.mnemonic) {
            return false;
        }
        const entropy = entropyFromFamilySeed(derived.secret.familySeed);
        const state = rotationState({
            entropy,
            networkId: deps.networkId(),
            accountRoot: await deps.accountRoot(derived.address),
        });
        if (!state.rotating) {
            return false;
        }
        await deps.storeEntropy(entropy.toString('hex'));
        return true;
    } catch {
        return false;
    }
};
