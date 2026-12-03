/**
 * Sign a user's transaction for a key rotation account (Xaman issue #293).
 *
 * The user reviewed their own transaction. Here it becomes the second inner transaction of a Batch
 * that first rotates the key, and the Batch is signed by the live key read from the ledger.
 *
 * The id returned is the user's inner transaction hash, so the app's verify step and result screen
 * show what happened to the user's transaction, not the Batch's outer tesSUCCESS. The blob returned
 * is the Batch.
 */
import * as AccountLib from 'xrpl-accountlib';
import { hashBatchInnerTxn } from 'xrpl-accountlib/dist/utils';

import { buildRotationBatch, rotationRefusal, TxJson } from './batch';
import { deriveRotationKey, rotationKeySigner } from './derive';
import { rotationState, isLiveKeyExposed, AccountRootFields } from './liveKey';

export type RotationSignErrorCode = 'refused' | 'not-rotating';

export class RotationSignError extends Error {
    constructor(
        readonly code: RotationSignErrorCode,
        message: string,
    ) {
        super(message);
    }
}

export interface RotationSignDependencies {
    accountRoot: (address: string) => Promise<AccountRootFields>;
    /** the account's most recent transactions, as account_tx returns them */
    accountTx: (address: string) => Promise<any[]>;
    lastLedgerSequence: () => Promise<number>;
}

export interface RotationSignInput {
    entropy: Uint8Array;
    networkId: number;
    masterAddress: string;
    userTx: TxJson;
    /** the per-transaction fee the user picked, in drops */
    fee: string;
    definitions: any;
}

export interface RotationSigned {
    /** the signed Batch */
    signedTransaction: string;
    /** the user's inner transaction hash */
    id: string;
    batchId: string;
    signerPubKey: string;
    keyIndex: number;
    nextKeyIndex: number;
    /** the signing key was already on ledger before this transaction */
    exposed: boolean;
}

export const signWithRotation = async (
    input: RotationSignInput,
    deps: RotationSignDependencies,
): Promise<RotationSigned> => {
    const refusal = rotationRefusal(input.userTx, input.masterAddress);
    if (refusal) {
        throw new RotationSignError('refused', refusal);
    }

    const accountRoot = await deps.accountRoot(input.masterAddress);
    const state = rotationState({ entropy: input.entropy, networkId: input.networkId, accountRoot });
    if (!state.rotating) {
        throw new RotationSignError('not-rotating', `This account is not using key rotation (${state.reason})`);
    }
    // An outer Batch that failed with a tec code leaves the live key revealed. Signing is not refused:
    // this Batch rotates away from it, and a standalone rotation would be signed by the same key.
    const exposed = isLiveKeyExposed(state.liveKey.publicKey, await deps.accountTx(input.masterAddress));

    const nextKeyIndex = accountRoot.Sequence + 1;
    const batch = buildRotationBatch({
        account: input.masterAddress,
        sequence: accountRoot.Sequence,
        fee: input.fee,
        lastLedgerSequence: await deps.lastLedgerSequence(),
        networkId: input.networkId,
        nextKeyAddress: deriveRotationKey(input.entropy, input.networkId, input.masterAddress, nextKeyIndex).address,
        userTx: input.userTx,
    });

    const signer = rotationKeySigner(state.liveKey);
    const signed = AccountLib.sign(batch as any, signer, input.definitions) as any;

    return {
        signedTransaction: signed.signedTransaction,
        id: hashBatchInnerTxn(batch.RawTransactions[1].RawTransaction, input.definitions),
        batchId: signed.id,
        signerPubKey: state.liveKey.publicKey,
        keyIndex: state.liveKey.index,
        nextKeyIndex,
        exposed,
    };
};

/**
 * "Rotate now": a standalone SetRegularKey at the current Sequence U, signed by the live key,
 * installing key(U). Used when the live key is already on ledger (an outer Batch failed with tec).
 */
export const signRotateNow = async (
    input: Omit<RotationSignInput, 'userTx'>,
    deps: Omit<RotationSignDependencies, 'accountTx'>,
): Promise<RotationSigned> => {
    const accountRoot = await deps.accountRoot(input.masterAddress);
    const state = rotationState({ entropy: input.entropy, networkId: input.networkId, accountRoot });
    if (!state.rotating) {
        throw new RotationSignError('not-rotating', `This account is not using key rotation (${state.reason})`);
    }
    const index = accountRoot.Sequence;
    const tx: TxJson = {
        TransactionType: 'SetRegularKey',
        Account: input.masterAddress,
        RegularKey: deriveRotationKey(input.entropy, input.networkId, input.masterAddress, index).address,
        Sequence: index,
        Fee: input.fee,
        LastLedgerSequence: await deps.lastLedgerSequence(),
        ...(input.networkId > 1024 ? { NetworkID: input.networkId } : {}),
    };
    const signed = AccountLib.sign(tx as any, rotationKeySigner(state.liveKey), input.definitions) as any;
    return {
        signedTransaction: signed.signedTransaction,
        id: signed.id,
        batchId: signed.id,
        signerPubKey: state.liveKey.publicKey,
        keyIndex: state.liveKey.index,
        nextKeyIndex: index,
        exposed: false,
    };
};
