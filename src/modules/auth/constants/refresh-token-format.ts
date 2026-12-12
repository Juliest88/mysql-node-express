export const REFRESH_TOKEN_BYTES = 32;

// Unpadded base64url uses ceil(4 * bytes / 3) characters.
const ENCODED_LENGTH = Math.ceil((4 * REFRESH_TOKEN_BYTES) / 3);

export const REFRESH_TOKEN_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${ENCODED_LENGTH}}$`);
