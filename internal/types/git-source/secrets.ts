import { z } from 'zod';

const Base64LikeSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9+/=_-]+$/, {
    message: 'Encrypted secret fields must be encoded strings',
  });

/** The envelope every secret sealed with an organization key is stored in. */
export const EncryptedSecretValueSchema = z
  .object({
    algorithm: z.literal('aes-256-gcm'),
    keyId: z.string().min(1),
    nonce: Base64LikeSchema,
    ciphertext: Base64LikeSchema,
    tag: Base64LikeSchema,
  })
  .strict();
export type EncryptedSecretValue = z.infer<typeof EncryptedSecretValueSchema>;
