import { createRotationSecrets, rotationVaultName } from '../rotationSecrets';

const PUBLIC_KEY = '03ABCDEF';
const ENTROPY = '00112233445566778899aabbccddeeff';

const setup = () => {
    const blobs = new Map<string, { data: string; key: string }>();
    const vault = {
        exist: jest.fn(async (name: string) => blobs.has(name)),
        open: jest.fn(async (name: string, key: string) => {
            const item = blobs.get(name);
            return item?.key === key ? item.data : undefined;
        }),
        create: jest.fn(async (name: string, data: string, key: string) => {
            if (blobs.has(name)) throw new Error('exists');
            blobs.set(name, { data, key });
            return true;
        }),
        purge: jest.fn(async (name: string) => blobs.delete(name)),
    };
    return { blobs, vault, secrets: createRotationSecrets({ vault }) };
};

describe('rotation secrets', () => {
    it('stores the entropy under its own name with the account key and reads it back', async () => {
        const { blobs, secrets } = setup();
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        expect(blobs.get(rotationVaultName(PUBLIC_KEY))).toEqual({ data: ENTROPY, key: 'account-key' });
        expect((await secrets.read(PUBLIC_KEY, 'account-key'))?.toString('hex')).toBe(ENTROPY);
    });

    it('reads undefined when there is no entry and throws on a wrong key', async () => {
        const { secrets } = setup();
        expect(await secrets.read(PUBLIC_KEY, 'account-key')).toBeUndefined();
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        await expect(secrets.read(PUBLIC_KEY, 'other-key')).rejects.toThrow('Unable to open');
    });

    it('refuses entropy that is not 16 bytes', async () => {
        const { secrets } = setup();
        await expect(secrets.store(PUBLIC_KEY, 'abcd', 'account-key')).rejects.toThrow('16 bytes');
    });

    it('keeps an identical entry and replaces a different one', async () => {
        const { blobs, vault, secrets } = setup();
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        expect(vault.purge).not.toHaveBeenCalled();
        await secrets.store(PUBLIC_KEY, 'ffeeddccbbaa99887766554433221100', 'account-key');
        expect(blobs.get(rotationVaultName(PUBLIC_KEY))?.data).toBe('ffeeddccbbaa99887766554433221100');
    });

    it('lists the vault names to re-key: the private key, plus the entropy when present', async () => {
        const { secrets } = setup();
        expect(await secrets.vaultNames(PUBLIC_KEY)).toEqual([PUBLIC_KEY]);
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        expect(await secrets.vaultNames(PUBLIC_KEY)).toEqual([PUBLIC_KEY, rotationVaultName(PUBLIC_KEY)]);
    });

    it('discards the entry', async () => {
        const { blobs, secrets } = setup();
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        await secrets.discard(PUBLIC_KEY);
        expect(blobs.has(rotationVaultName(PUBLIC_KEY))).toBe(false);
        await secrets.discard(PUBLIC_KEY);
    });
});

describe('rotation secrets cache', () => {
    it('knows an account after store and load, and forgets it on discard', async () => {
        const { blobs, vault } = setup();
        const secrets = createRotationSecrets({ vault });
        expect(secrets.isKnown(PUBLIC_KEY)).toBe(false);
        await secrets.store(PUBLIC_KEY, ENTROPY, 'account-key');
        expect(secrets.isKnown(PUBLIC_KEY)).toBe(true);
        await secrets.discard(PUBLIC_KEY);
        expect(secrets.isKnown(PUBLIC_KEY)).toBe(false);

        blobs.set(rotationVaultName('03OTHER'), { data: ENTROPY, key: 'k' });
        const fresh = createRotationSecrets({ vault });
        await fresh.load(['03OTHER', PUBLIC_KEY]);
        expect(fresh.isKnown('03OTHER')).toBe(true);
        expect(fresh.isKnown(PUBLIC_KEY)).toBe(false);
    });
});
