export type EncryptedEnvelope = {
  ciphertext: string;
  nonce: string;
  tag: string;
  keyVersion: string;
};

export declare function isCredentialEncryptionConfigured(): boolean;
export declare function encryptEnvelope(value: string | Record<string, unknown>): EncryptedEnvelope;
export declare function validateEnvelope(envelope: unknown): envelope is EncryptedEnvelope;
export declare function decryptEnvelope(envelope: EncryptedEnvelope): string;
export declare function decryptObjectEnvelope(envelope: EncryptedEnvelope): Record<string, string>;
export declare function credentialHint(value: unknown): string;
