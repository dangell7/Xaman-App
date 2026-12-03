/**
 * Transactions for XRPL key rotation (Xaman issue #293).
 *
 * Migration: two standalone master-signed transactions, SetRegularKey at S (installs key(S)) then
 * AccountSet asfDisableMaster at S+1. An inner AccountSet cannot disable the master: an inner
 * transaction has an empty SigningPubKey, and xrpld then returns tecNEED_MASTER_KEY.
 *
 * Every later transaction: a Batch at T signed by the live key, flag tfIndependent, holding
 *   1. SetRegularKey at T+1 installing key(T+1)
 *   2. the user's transaction at T+2
 * The rotation goes first: under tfIndependent it applies whenever the outer Batch succeeds,
 * whatever the user's transaction returns. Fee: 2x for the Batch plus 1x for each inner.
 *
 * Plain JSON only, no React Native imports.
 */

export const TF_ALL_OR_NOTHING = 0x00010000;
export const TF_INDEPENDENT = 0x00080000;
export const TF_INNER_BATCH_TXN = 0x40000000;
export const ASF_DISABLE_MASTER = 4;
/** NetworkID is required above this value and refused at or below it. */
export const NETWORK_ID_REQUIRED_ABOVE = 1024;
/** 2x for the Batch, 1x for the SetRegularKey, 1x for the user transaction. */
export const ROTATION_BATCH_FEE_MULTIPLIER = 4;

export type TxJson = { [key: string]: any };

const withNetworkId = (tx: TxJson, networkId: number): TxJson =>
    networkId > NETWORK_ID_REQUIRED_ABOVE ? { ...tx, NetworkID: networkId } : tx;

const LEAVES_ROTATION = 'would take the account out of key rotation';
const NOT_INNER = 'is not allowed inside a Batch';

/**
 * Why this transaction cannot be signed by a rotating account, or undefined when it can.
 */
export const rotationRefusal = (tx: TxJson, account: string): string | undefined => {
    const type = tx?.TransactionType;

    if (tx?.Account && tx.Account !== account) {
        return 'The transaction is for another account';
    }
    if (type === 'Batch') {
        return 'A Batch cannot be signed with key rotation: a Batch cannot hold a Batch';
    }
    if (typeof type === 'string' && (type.startsWith('Vault') || type.startsWith('Loan'))) {
        return `${type} ${NOT_INNER}`;
    }
    if (type === 'SetRegularKey' || type === 'SignerListSet') {
        return `${type} ${LEAVES_ROTATION}`;
    }
    if (type === 'AccountSet' && Number(tx.ClearFlag) === ASF_DISABLE_MASTER) {
        return `Enabling the master key ${LEAVES_ROTATION}`;
    }
    if (type === 'AccountDelete') {
        return 'AccountDelete is not supported with key rotation';
    }
    if (type === 'EscrowFinish' && tx.Fulfillment) {
        return 'EscrowFinish with a Fulfillment is not supported with key rotation (higher fee)';
    }
    if (tx?.TicketSequence !== undefined) {
        return 'Tickets are not supported with key rotation: each key is bound to a Sequence';
    }
    if (tx?.AccountTxnID !== undefined) {
        return 'AccountTxnID is not supported with key rotation';
    }
    if (tx?.Signers !== undefined) {
        return 'A multi-sign transaction cannot be signed with key rotation';
    }
    return undefined;
};

export interface MigrationOptions {
    account: string;
    sequence: number;
    fee: string;
    lastLedgerSequence: number;
    networkId: number;
    /** address of key(sequence) */
    firstKeyAddress: string;
}

/** AccountSet asfDisableMaster at `sequence`, to be signed by the master key. */
export const buildDisableMaster = (o: Omit<MigrationOptions, 'firstKeyAddress'>): TxJson =>
    withNetworkId(
        {
            TransactionType: 'AccountSet',
            Account: o.account,
            Fee: o.fee,
            LastLedgerSequence: o.lastLedgerSequence,
            SetFlag: ASF_DISABLE_MASTER,
            Sequence: o.sequence,
        },
        o.networkId,
    );

export const buildMigration = (o: MigrationOptions): [TxJson, TxJson] => [
    withNetworkId(
        {
            TransactionType: 'SetRegularKey',
            Account: o.account,
            Fee: o.fee,
            LastLedgerSequence: o.lastLedgerSequence,
            RegularKey: o.firstKeyAddress,
            Sequence: o.sequence,
        },
        o.networkId,
    ),
    buildDisableMaster({ ...o, sequence: o.sequence + 1 }),
];

export interface RotationBatchOptions {
    account: string;
    /** the account's current Sequence: the outer Batch's */
    sequence: number;
    /** the per-transaction fee the user picked, in drops */
    fee: string;
    lastLedgerSequence: number;
    networkId: number;
    /** address of key(sequence + 1) */
    nextKeyAddress: string;
    userTx: TxJson;
}

const STRIPPED_FROM_USER = ['Fee', 'Sequence', 'SigningPubKey', 'TxnSignature', 'LastLedgerSequence', 'NetworkID'];

export const buildRotationBatch = (o: RotationBatchOptions): TxJson => {
    const refusal = rotationRefusal(o.userTx, o.account);
    if (refusal) {
        throw new Error(refusal);
    }

    let perTxFee: bigint;
    try {
        perTxFee = BigInt(o.fee);
    } catch {
        throw new Error('Invalid fee');
    }
    if (perTxFee <= 0n) {
        throw new Error('The fee must be above zero');
    }

    const inner = (tx: TxJson): TxJson =>
        withNetworkId(
            {
                ...tx,
                Fee: '0',
                SigningPubKey: '',
                Flags: ((Number(tx.Flags) || 0) | TF_INNER_BATCH_TXN) >>> 0,
            },
            o.networkId,
        );

    const user: TxJson = { ...o.userTx, Account: o.account };
    STRIPPED_FROM_USER.forEach((field) => delete user[field]);

    const rekey = inner({
        TransactionType: 'SetRegularKey',
        Account: o.account,
        RegularKey: o.nextKeyAddress,
        Sequence: o.sequence + 1,
    });

    return withNetworkId(
        {
            TransactionType: 'Batch',
            Account: o.account,
            Flags: TF_INDEPENDENT,
            Sequence: o.sequence,
            Fee: (perTxFee * BigInt(ROTATION_BATCH_FEE_MULTIPLIER)).toString(),
            LastLedgerSequence: o.lastLedgerSequence,
            RawTransactions: [{ RawTransaction: rekey }, { RawTransaction: inner({ ...user, Sequence: o.sequence + 2 }) }],
        },
        o.networkId,
    );
};
