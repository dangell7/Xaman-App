/**
 * Turn key rotation on for an XRPL account (Xaman issue #293).
 *
 * 1. The user enters the secret numbers or family seed again; they must derive this account.
 * 2. The entropy is stored in the vault before anything is submitted.
 * 3. SetRegularKey at S installs key(S), signed by the master key, and must validate tesSUCCESS.
 * 4. AccountSet asfDisableMaster at S+1, signed by the master key, must validate tesSUCCESS.
 * If step 4 fails the master key still signs, so nothing is locked. Running again resumes: a
 * RegularKey that is already one of the account's rotation keys skips step 3.
 *
 * No React Native imports: the screen passes the dependencies.
 */
import { buildDisableMaster, buildMigration, TxJson } from './batch';
import { deriveRotationKey, entropyFromFamilySeed } from './derive';
import { findLiveKey, LSF_DISABLE_MASTER, AccountRootFields } from './liveKey';

export type EnableErrorCode =
    | 'unsupported-account'
    | 'secret-mismatch'
    | 'batch-not-enabled'
    | 'regular-key-exists'
    | 'signer-list-exists'
    | 'master-disabled'
    | 'rekey-failed'
    | 'disable-failed';

export class EnableRotationError extends Error {
    constructor(
        readonly code: EnableErrorCode,
        readonly detail?: string,
    ) {
        super(detail ? `${code}: ${detail}` : code);
    }
}

export interface EnableAccount {
    address: string;
    /** 'Regular' or 'Tangem' (AccountTypes) */
    type: string;
}

/** What accountlib's derive.secretNumbers / derive.familySeed returns, reduced to what is used. */
export interface DerivedSecret {
    address: string | null;
    secret: { familySeed?: string | null; mnemonic?: string | null };
}

export interface EnableDependencies {
    networkId: () => number;
    batchEnabled: () => Promise<boolean>;
    root: (address: string) => Promise<AccountRootFields & { hasSignerList?: boolean }>;
    /** the per-transaction fee to pay, in drops */
    fee: () => Promise<string>;
    /** LastLedgerSequence to use for a new transaction */
    lastLedgerSequence: () => Promise<number>;
    storeEntropy: (entropyHex: string) => Promise<void>;
    signWithMaster: (tx: TxJson) => Promise<{ blob: string; hash: string }>;
    submit: (blob: string) => Promise<unknown>;
    /** resolves once the transaction is validated, or its LastLedgerSequence passed */
    outcome: (hash: string) => Promise<{ validated: boolean; result?: string }>;
}

export interface EnableResult {
    keyIndex: number;
    regularKey: string;
    rekeyHash?: string;
    disableHash: string;
}

const submitAndCheck = async (
    deps: EnableDependencies,
    tx: TxJson,
    failure: EnableErrorCode,
): Promise<string> => {
    const { blob, hash } = await deps.signWithMaster(tx);
    await deps.submit(blob);
    const outcome = await deps.outcome(hash);
    if (!outcome.validated || outcome.result !== 'tesSUCCESS') {
        throw new EnableRotationError(failure, `${hash} ${outcome.result ?? 'not validated'}`);
    }
    return hash;
};

export const enableKeyRotation = async (
    account: EnableAccount,
    derived: DerivedSecret,
    deps: EnableDependencies,
): Promise<EnableResult> => {
    if (account.type !== 'Regular') {
        throw new EnableRotationError('unsupported-account', 'Tangem cards cannot export their entropy');
    }
    if (derived.secret.mnemonic || !derived.secret.familySeed) {
        throw new EnableRotationError('unsupported-account', 'Only secret numbers or a family seed are supported');
    }
    if (derived.address !== account.address) {
        throw new EnableRotationError('secret-mismatch');
    }

    const entropy = entropyFromFamilySeed(derived.secret.familySeed);
    const networkId = deps.networkId();

    if (!(await deps.batchEnabled())) {
        throw new EnableRotationError('batch-not-enabled');
    }

    let root = await deps.root(account.address);
    if (root.hasSignerList) {
        throw new EnableRotationError('signer-list-exists');
    }

    // Is the RegularKey already one of this account's rotation keys (an earlier, interrupted run)?
    let installed: number | undefined;
    if (root.RegularKey) {
        try {
            installed = findLiveKey(entropy, networkId, account.address, root.Sequence, root.RegularKey).index;
        } catch {
            throw new EnableRotationError('regular-key-exists');
        }
    }
    if (((root.Flags ?? 0) & LSF_DISABLE_MASTER) !== 0 && installed === undefined) {
        throw new EnableRotationError('master-disabled');
    }

    await deps.storeEntropy(entropy.toString('hex'));

    let rekeyHash: string | undefined;
    if (installed === undefined) {
        const [rekey] = buildMigration({
            account: account.address,
            sequence: root.Sequence,
            fee: await deps.fee(),
            lastLedgerSequence: await deps.lastLedgerSequence(),
            networkId,
            firstKeyAddress: deriveRotationKey(entropy, networkId, account.address, root.Sequence).address,
        });
        rekeyHash = await submitAndCheck(deps, rekey, 'rekey-failed');
        installed = root.Sequence;
        root = await deps.root(account.address);
    }

    const regularKey = deriveRotationKey(entropy, networkId, account.address, installed).address;

    if (((root.Flags ?? 0) & LSF_DISABLE_MASTER) !== 0) {
        // already done: the resume of a run that disabled the master but did not finish
        return { keyIndex: installed, regularKey, rekeyHash, disableHash: '' };
    }

    const disable = buildDisableMaster({
        account: account.address,
        sequence: root.Sequence,
        fee: await deps.fee(),
        lastLedgerSequence: await deps.lastLedgerSequence(),
        networkId,
    });
    const disableHash = await submitAndCheck(deps, disable, 'disable-failed');

    return { keyIndex: installed, regularKey, rekeyHash, disableHash };
};
