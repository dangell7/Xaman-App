/**
 * Which rotation key signs for an account now (Xaman issue #293).
 *
 * key(n) is installed by the SetRegularKey whose own Sequence is n, and that Sequence is always
 * consumed, so the live key's index is below the account's Sequence. The live key is the first key(n),
 * walking n down from Sequence - 1, whose address is the account's RegularKey.
 *
 * Plain functions, no React Native imports.
 */
import { deriveRotationKey, RotationKey } from './derive';

export const LSF_DISABLE_MASTER = 0x00100000;
export const MAX_KEY_WALK = 1000;

export interface AccountRootFields {
    Account: string;
    Sequence: number;
    Flags?: number;
    RegularKey?: string;
}

export const findLiveKey = (
    entropy: Uint8Array,
    networkId: number,
    masterAddress: string,
    sequence: number,
    regularKey?: string,
): RotationKey => {
    const lowest = Math.max(1, sequence - MAX_KEY_WALK);
    if (regularKey) {
        for (let n = sequence - 1; n >= lowest; n--) {
            const key = deriveRotationKey(entropy, networkId, masterAddress, n);
            if (key.address === regularKey) {
                return key;
            }
        }
    }
    throw new Error(
        `The account's RegularKey is not one of its rotation keys (looked at Sequence ${lowest} to ${sequence - 1})`,
    );
};

export type RotationState =
    | { rotating: true; liveKey: RotationKey }
    | { rotating: false; reason: 'no-entropy' | 'master-enabled' | 'no-regular-key' | 'regular-key-mismatch' };

/**
 * An account is rotating only when its entropy is stored, its master key is disabled and its
 * RegularKey is one of its rotation keys. Nothing else is stored, so a crash between the migration
 * transactions or a re-import cannot leave a stale flag behind.
 */
export const rotationState = (o: {
    entropy?: Uint8Array;
    networkId: number;
    accountRoot: AccountRootFields;
}): RotationState => {
    const { accountRoot } = o;
    if (!o.entropy) {
        return { rotating: false, reason: 'no-entropy' };
    }
    if (((accountRoot.Flags ?? 0) & LSF_DISABLE_MASTER) === 0) {
        return { rotating: false, reason: 'master-enabled' };
    }
    if (!accountRoot.RegularKey) {
        return { rotating: false, reason: 'no-regular-key' };
    }
    try {
        return {
            rotating: true,
            liveKey: findLiveKey(o.entropy, o.networkId, accountRoot.Account, accountRoot.Sequence, accountRoot.RegularKey),
        };
    } catch {
        return { rotating: false, reason: 'regular-key-mismatch' };
    }
};

type AccountTxEntry = { validated?: boolean; tx_json?: { SigningPubKey?: string }; tx?: { SigningPubKey?: string } };

/**
 * True when a validated transaction already carries the live key's public key: an outer Batch that
 * failed with a tec code consumes its Sequence, applies no inner transaction and leaves the key revealed.
 */
export const isLiveKeyExposed = (livePublicKey: string, transactions: AccountTxEntry[]): boolean => {
    const wanted = livePublicKey.toUpperCase();
    return transactions.some(
        (entry) =>
            entry?.validated === true &&
            String(entry?.tx_json?.SigningPubKey ?? entry?.tx?.SigningPubKey ?? '').toUpperCase() === wanted,
    );
};
