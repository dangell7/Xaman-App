/**
 * The 16 bytes of entropy behind a key rotation account's secret numbers (Xaman issue #293).
 *
 * Rotation keys are derived from the entropy, so it is kept in the vault under
 * rotationVaultName(publicKey), next to the private key and with the same encryption key (passcode
 * or passphrase). Every re-key of the account's private key also re-keys this entry, and removing
 * or downgrading the account removes it.
 *
 * Never log or report the entropy.
 */
import Vault from '@common/libs/vault';

export const rotationVaultName = (publicKey: string): string => `${publicKey}_ROTATION`;

type Dependencies = {
    vault: Pick<typeof Vault, 'exist' | 'open' | 'create' | 'purge'>;
};

const ENTROPY_HEX = /^[0-9a-f]{32}$/i;

export const createRotationSecrets = ({ vault }: Dependencies) => {
    // Public keys with a rotation entry. A cache for synchronous checks (the signable accounts list);
    // the vault entry and the ledger stay the source of truth when signing.
    const known = new Set<string>();

    /**
     * Keep the entropy, verified by reading it back. An identical entry is kept.
     */
    const store = async (publicKey: string, entropyHex: string, encryptionKey: string): Promise<void> => {
        if (!publicKey || !ENTROPY_HEX.test(entropyHex ?? '')) {
            throw new Error('Rotation entropy must be 16 bytes');
        }
        if (!encryptionKey) {
            throw new Error('The account encryption key is missing');
        }
        const name = rotationVaultName(publicKey);
        const data = entropyHex.toLowerCase();

        if (await vault.exist(name)) {
            if ((await vault.open(name, encryptionKey)) === data) {
                known.add(publicKey);
                return;
            }
            await vault.purge(name);
        }
        await vault.create(name, data, encryptionKey);
        if ((await vault.open(name, encryptionKey)) !== data) {
            throw new Error('Unable to verify the rotation vault');
        }
        known.add(publicKey);
    };

    /**
     * The entropy, or undefined when the account has no rotation entry.
     */
    const read = async (publicKey: string, encryptionKey: string): Promise<Buffer | undefined> => {
        const name = rotationVaultName(publicKey);
        if (!(await vault.exist(name))) {
            return undefined;
        }
        const data = await vault.open(name, encryptionKey);
        if (!data || !ENTROPY_HEX.test(data)) {
            throw new Error('Unable to open the rotation vault');
        }
        return Buffer.from(data, 'hex');
    };

    /**
     * The vault entries an account's encryption key protects: its private key, and its rotation
     * entropy when it has one. Every re-key must move all of them together.
     */
    const vaultNames = async (publicKey: string): Promise<string[]> => {
        const name = rotationVaultName(publicKey);
        return (await vault.exist(name)) ? [publicKey, name] : [publicKey];
    };

    const discard = async (publicKey: string): Promise<void> => {
        const name = rotationVaultName(publicKey);
        if (await vault.exist(name)) {
            await vault.purge(name);
        }
        known.delete(publicKey);
    };

    /** Fill the cache from the vault, at startup (never throws). */
    const load = async (publicKeys: string[]): Promise<void> => {
        for (const publicKey of publicKeys) {
            try {
                if (publicKey && (await vault.exist(rotationVaultName(publicKey)))) {
                    known.add(publicKey);
                }
            } catch {
                // the account then signs as before; rotation is checked again when signing
            }
        }
    };

    const isKnown = (publicKey?: string): boolean => !!publicKey && known.has(publicKey);

    return { store, read, vaultNames, discard, load, isKnown };
};

const rotationSecrets = createRotationSecrets({ vault: Vault });
export default rotationSecrets;
