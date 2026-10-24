/**
 * Base Ledger transaction
 */

import { TransactionJson, TransactionMetadata } from '@common/libs/ledger/types/transaction';

import { BaseTransaction } from '@common/libs/ledger/transactions/common';
import { TransactionType } from '@common/libs/ledger/parser/fields';

/* Types ==================================================================== */
import { InstanceTypes } from '@common/libs/ledger/types/enums';
import { FieldReturnType } from '@common/libs/ledger/parser/fields/types';

import NetworkService from '@services/NetworkService';

/* Class ==================================================================== */
class BaseGenuineTransaction extends BaseTransaction {
    public static InstanceType = InstanceTypes.GenuineTransaction as const;
    public readonly InstanceType = BaseGenuineTransaction.InstanceType;

    declare TransactionType: FieldReturnType<typeof TransactionType>;

    constructor(tx?: TransactionJson, meta?: TransactionMetadata, txFilter?: Function) {
        super(tx, meta, txFilter);
    }

    /**
     * The fields this transaction may carry: the common fields, the model's fields, and, when the node serves
     * TRANSACTION_FORMATS, every field the ledger's format allows for this type
     */
    private signableKeys(): string[] {
        const keys = [
            ...Object.keys(BaseGenuineTransaction.CommonFields),
            ...Object.keys((this.constructor as typeof BaseGenuineTransaction).Fields),
        ];
        const formats = NetworkService.getTransactionFormats();
        if (formats) {
            const type = this._tx?.TransactionType as string;
            for (const f of [...(formats.common ?? []), ...(formats[type] ?? [])]) keys.push(f.name);
        }
        return keys;
    }

    /**
     * Fields this transaction carries that Xaman must not sign: Delegate (signing on behalf of another account
     * is not built), and any ledger field the node's format does not allow for this type. A field is never
     * removed silently: the signed transaction is the reviewed one, or signing is refused.
     */
    unsignableFields(): string[] {
        const out: string[] = [];
        if (Object.prototype.hasOwnProperty.call(this._tx, 'Delegate')) out.push('Delegate');
        if (NetworkService.getTransactionFormats()) {
            const allowed = this.signableKeys();
            const definitions = NetworkService.getNetworkDefinitions() as any;
            for (const key of Object.getOwnPropertyNames(this._tx)) {
                if (!allowed.includes(key) && definitions?.field?.[key] && !out.includes(key)) out.push(key);
            }
        }
        return out;
    }

    /**
     * serialize transaction object to the ledger tx json for signing
     * Note: keeps the fields signableKeys() allows and removes keys that are not ledger fields
     */
    get JsonForSigning(): TransactionJson {
        // shallow copy and filter the fields
        const tx = { ...this._tx } as TransactionJson;
        const allowed = this.signableKeys();
        Object.getOwnPropertyNames(this._tx).forEach((key: string) => {
            if (!allowed.includes(key)) {
                delete tx[key];
            }
        });

        if (this?._txFilter && typeof this._txFilter === 'function') {
            try {
                // This has the ability to modify the cloned tx object
                // E.g. used in NFTokenModify to remove Owner field if it's the same as Account
                this._txFilter(tx);
            } catch (e) {
                // ignore
            }
        }

        return tx;
    }

    get JsonRaw(): TransactionJson {
        // shallow copy and filter the fields
        const tx = { ...this._tx } as TransactionJson;

        return tx;
    }

    get MetaData() {
        return { ...this._meta };
    }
}

/* Export ==================================================================== */
export default BaseGenuineTransaction;
