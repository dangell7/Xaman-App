/**
 * Key rotation (Xaman issue #293): turn it on for an XRPL account.
 *
 * The user enters the secret numbers or family seed of this account again. The app checks they derive
 * this account, then signs with the master key: SetRegularKey to the first one-time key, then
 * AccountSet asfDisableMaster. The entropy is stored in the vault with the account's own key when the
 * vault opens for the first signature. After that, every transaction is a Batch that rotates the key.
 */
import React, { Component } from 'react';
import { Alert, Text, View } from 'react-native';
import { derive } from 'xrpl-accountlib';

import LedgerService from '@services/LedgerService';
import NetworkService from '@services/NetworkService';

import { Navigator } from '@common/helpers/navigator';
import { AppScreens } from '@common/constants';
import Vault from '@common/libs/vault';

import TransactionFactory from '@common/libs/ledger/factory/transaction';
import { MixingTypes } from '@common/libs/ledger/mixin/types';
import rotationSecrets from '@common/libs/rotationSecrets';
import { enableKeyRotation, EnableRotationError, DerivedSecret } from '@common/libs/rotation/enable';
import { rotationLedgerDependencies, ROTATION_LAST_LEDGER_OFFSET } from '@common/libs/rotation/ledger';
import { TxJson } from '@common/libs/rotation/batch';
import { signRotateNow } from '@common/libs/rotation/sign';

import { AccountModel } from '@store/models';
import { CoreRepository } from '@store/repositories';
import { EncryptionLevels } from '@store/types';

import { AuthenticateOverlayProps } from '@screens/Overlay/Authenticate';
import { PassphraseAuthenticationOverlayProps } from '@screens/Overlay/PassphraseAuthentication';

import { Button, Header, InfoMessage, TextInput, KeyboardAwareScrollView } from '@components/General';

import Localize from '@locale';

import { AppStyles } from '@theme';
import styles from './styles';

/* types ==================================================================== */
export interface Props {
    account: AccountModel;
}

export interface State {
    secret: string;
    busy: boolean;
    done?: string;
    rotating: boolean;
}

const MIN_FEE_DROPS = 12;

/** Secret numbers (8 rows of 6 digits, with or without spaces) or a family seed. */
export const parseRotationSecret = (input: string): DerivedSecret => {
    const text = (input || '').trim();
    if (text.startsWith('s')) {
        return derive.familySeed(text, text.startsWith('sEd') ? { algorithm: 'ed25519' } : undefined) as DerivedSecret;
    }
    const digits = text.replace(/\D/g, '');
    if (digits.length !== 48) {
        throw new Error(Localize.t('keyRotation.enterSecret'));
    }
    const rows = digits.match(/.{6}/g) as string[];
    return derive.secretNumbers(rows) as DerivedSecret;
};

/* Component ==================================================================== */
class KeyRotationView extends Component<Props, State> {
    static screenName = AppScreens.Account.Edit.KeyRotation;

    static options() {
        return { bottomTabs: { visible: false } };
    }

    constructor(props: Props) {
        super(props);
        this.state = {
            secret: '',
            busy: false,
            rotating: rotationSecrets.isKnown(props.account.publicKey) && !!props.account.flags?.disableMasterKey,
        };
    }

    /** The account's encryption key (passcode or password), checked against its vault entry. */
    private encryptionKey = (): Promise<string> => {
        const { account } = this.props;
        return new Promise((resolve, reject) => {
            const check = async (key: string) => {
                if (!key || !(await Vault.open(account.publicKey, key))) {
                    reject(new Error(Localize.t('global.unexpectedErrorOccurred')));
                    return;
                }
                resolve(key);
            };
            if (account.encryptionLevel === EncryptionLevels.Passphrase) {
                Navigator.showOverlay<PassphraseAuthenticationOverlayProps>(AppScreens.Overlay.PassphraseAuthentication, {
                    account,
                    onSuccess: (passphrase: string) => check(passphrase),
                    onDismissed: () => reject(new Error('cancelled')),
                });
            } else {
                Navigator.showOverlay<AuthenticateOverlayProps>(AppScreens.Overlay.Auth, {
                    canAuthorizeBiometrics: true,
                    onSuccess: () => check(CoreRepository.getSettings().passcode ?? ''),
                    onDismissed: () => reject(new Error('cancelled')),
                });
            }
        });
    };

    private signWithMaster = async (tx: TxJson, signed: Map<string, any>) => {
        const { account } = this.props;
        const instance: any = TransactionFactory.fromJson(tx as any, [MixingTypes.Sign]);
        await instance.sign(account, false);
        signed.set(instance.hash, instance);
        return { blob: instance.SignedBlob as string, hash: instance.hash as string };
    };

    private fee = async (): Promise<string> => {
        const response: any = await NetworkService.send<any, any>({ command: 'fee' });
        return String(Math.max(MIN_FEE_DROPS, Number(response?.drops?.open_ledger_fee ?? MIN_FEE_DROPS)));
    };

    onRotateNowPress = async () => {
        const { account } = this.props;
        this.setState({ busy: true });
        try {
            const key = await this.encryptionKey();
            const entropy = await rotationSecrets.read(account.publicKey, key);
            if (!entropy) {
                throw new Error(Localize.t('global.unexpectedErrorOccurred'));
            }
            const signed = await signRotateNow(
                {
                    entropy,
                    networkId: NetworkService.getNetworkId(),
                    masterAddress: account.address,
                    fee: await this.fee(),
                    definitions: NetworkService.getNetworkDefinitions(),
                },
                rotationLedgerDependencies(),
            );
            const result: any = await LedgerService.submitTransaction(signed.signedTransaction, signed.id, false);
            if (!result?.success) {
                throw new Error(result?.message ?? result?.engineResult ?? Localize.t('global.unexpectedErrorOccurred'));
            }
            Alert.alert(Localize.t('keyRotation.title'), Localize.t('keyRotation.rotated'));
        } catch (error: any) {
            if (error?.message !== 'cancelled') {
                Alert.alert(Localize.t('global.error'), error?.message ?? Localize.t('global.unexpectedErrorOccurred'));
            }
        } finally {
            this.setState({ busy: false });
        }
    };

    onEnablePress = async () => {
        const { account } = this.props;
        const { secret } = this.state;

        let derived: DerivedSecret;
        try {
            derived = parseRotationSecret(secret);
        } catch (error: any) {
            Alert.alert(Localize.t('global.error'), error?.message ?? Localize.t('keyRotation.enterSecret'));
            return;
        }

        this.setState({ busy: true });
        const signed = new Map<string, any>();
        const ledger = rotationLedgerDependencies();

        try {
            // the entropy is kept with the same key as the master key, so ask for it first
            const encryptionKey = await this.encryptionKey();

            const result = await enableKeyRotation({ address: account.address, type: account.type }, derived, {
                networkId: () => NetworkService.getNetworkId(),
                batchEnabled: async () => {
                    const response: any = await NetworkService.send<any, any>({ command: 'feature', feature: 'BatchV1_1' });
                    return Object.values(response || {}).some((entry: any) => entry?.name === 'BatchV1_1' && entry?.enabled === true);
                },
                root: async (address) => ({
                    ...(await ledger.accountRoot(address)),
                    hasSignerList: ((await LedgerService.getAccountSignerList(address)) ?? []).length > 0,
                }),
                fee: this.fee,
                lastLedgerSequence: async () => LedgerService.getLedgerStatus().LastLedger + ROTATION_LAST_LEDGER_OFFSET,
                storeEntropy: (entropyHex) => rotationSecrets.store(account.publicKey, entropyHex, encryptionKey),
                signWithMaster: (tx) => this.signWithMaster(tx, signed),
                submit: async (blob) => {
                    const instance = [...signed.values()].find((item) => item.SignedBlob === blob);
                    return instance.submit();
                },
                outcome: async (hash) => {
                    const instance = signed.get(hash);
                    const verify = await instance.verify();
                    return { validated: !!verify?.success, result: verify?.transaction?.meta?.TransactionResult };
                },
            });
            this.setState({
                done: result.disableHash ? 'enabled' : 'alreadyOn',
                secret: '',
                rotating: rotationSecrets.isKnown(account.publicKey),
            });
        } catch (error: any) {
            if (error?.message === 'cancelled') {
                return;
            }
            const code = error instanceof EnableRotationError ? error.code : undefined;
            Alert.alert(
                Localize.t('global.error'),
                code ? Localize.t(`keyRotation.errors.${code}`) : error?.message ?? Localize.t('global.unexpectedErrorOccurred'),
            );
        } finally {
            this.setState({ busy: false });
        }
    };

    render() {
        const { secret, busy, done, rotating } = this.state;

        return (
            <View testID="key-rotation-screen" style={styles.container}>
                <Header leftComponent={{ icon: 'IconChevronLeft', onPress: Navigator.pop }} centerComponent={{ text: Localize.t('keyRotation.title') }} />
                <KeyboardAwareScrollView style={AppStyles.flex1} contentContainerStyle={styles.content}>
                    <Text style={styles.text}>{Localize.t('keyRotation.explain')}</Text>
                    <InfoMessage type="warning" label={Localize.t('keyRotation.otherWallets')} containerStyle={styles.message} />
                    {!!done && (
                        <InfoMessage type="success" label={Localize.t(`keyRotation.${done}`)} containerStyle={styles.message} />
                    )}
                    {rotating && (
                        <>
                            <Text style={styles.text}>{Localize.t('keyRotation.rotateNowExplain')}</Text>
                            <Button
                                testID="key-rotation-rotate-now"
                                label={Localize.t('keyRotation.rotateNow')}
                                onPress={this.onRotateNowPress}
                                isLoading={busy}
                                isDisabled={busy}
                            />
                        </>
                    )}
                    {!done && !rotating && (
                        <>
                            <TextInput
                                testID="key-rotation-secret"
                                placeholder={Localize.t('keyRotation.enterSecret')}
                                value={secret}
                                onChangeText={(text: string) => this.setState({ secret: text })}
                                autoCapitalize="none"
                                autoCorrect={false}
                                secureTextEntry
                                containerStyle={styles.input}
                            />
                            <Button
                                testID="key-rotation-enable"
                                label={Localize.t('keyRotation.enable')}
                                onPress={this.onEnablePress}
                                isLoading={busy}
                                isDisabled={busy || !secret}
                            />
                        </>
                    )}
                </KeyboardAwareScrollView>
            </View>
        );
    }
}

export default KeyRotationView;
