const crypto = require("crypto");
const bcrypt = require("bcrypt");

const getEncryptionKey = () => {
  const key = process.env.PICK_ME_LATER_PIN_ENCRYPTION_KEY;

  if (!key || !/^[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error(
      "PICK_ME_LATER_PIN_ENCRYPTION_KEY must be a 64-character hex key.",
    );
  }

  return Buffer.from(key, "hex");
};

// Generate a cryptographically secure six-digit PIN.
const generatePickupPin = () => {
  return String(crypto.randomInt(100000, 1000000));
};

// Generate a secure, URL-safe token for the pickup link.
const generatePickerToken = () => {
  return crypto.randomBytes(32).toString("hex");
};

// Hash the picker token before storing it in the database.
const hashPickerToken = (token) => {
  return crypto.createHash("sha256").update(token).digest("hex");
};

// Hash the PIN for secure verification.
const hashPickupPin = async (pin) => {
  return bcrypt.hash(pin, 12);
};

// Encrypt the PIN so the Shop Owner can retrieve it.
const encryptPickupPin = (pin) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);

  const encrypted = Buffer.concat([cipher.update(pin, "utf8"), cipher.final()]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString("hex"),
    authTag.toString("hex"),
    encrypted.toString("hex"),
  ].join(":");
};

// Encrypt the picker token for future SMS delivery.
const encryptPickerToken = (token) => {
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);

  const encrypted = Buffer.concat([
    cipher.update(token, "utf8"),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString("hex"),
    authTag.toString("hex"),
    encrypted.toString("hex"),
  ].join(":");
};

// Decrypt the picker token when preparing the SMS link.
const decryptPickerToken = (encryptedToken) => {
  const [ivHex, authTagHex, encryptedHex] = encryptedToken.split(":");

  if (!ivHex || !authTagHex || !encryptedHex) {
    throw new Error("Invalid encrypted picker token.");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(ivHex, "hex"),
  );

  decipher.setAuthTag(Buffer.from(authTagHex, "hex"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, "hex")),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
};

// Decrypt the PIN when an authorized Shop Owner requests it.
const decryptPickupPin = (encryptedPin) => {
  const [ivHex, authTagHex, encryptedHex] = encryptedPin.split(":");

  if (!ivHex || !authTagHex || !encryptedHex) {
    throw new Error("Invalid encrypted pickup PIN.");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(ivHex, "hex"),
  );

  decipher.setAuthTag(Buffer.from(authTagHex, "hex"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedHex, "hex")),
    decipher.final(),
  ]);

  return decrypted.toString("utf8");
};

module.exports = {
  generatePickupPin,
  hashPickupPin,
  encryptPickupPin,
  decryptPickupPin,
  generatePickerToken,
  hashPickerToken,
  encryptPickerToken,
  decryptPickerToken,
};
