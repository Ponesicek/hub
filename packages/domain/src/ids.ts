const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";

/** 16 random characters, about 82 bits. Short enough to sit at the end of a note's line. */
export const newId = (): string => {
  let id = "";
  while (id.length < 16) {
    for (const byte of crypto.getRandomValues(new Uint8Array(24))) {
      // 252 is the largest multiple of 36 in a byte; skipping the rest keeps every letter equally likely.
      if (byte < 252 && id.length < 16) id += alphabet[byte % 36];
    }
  }
  return id;
};

/** A key for a hub: 32 random bytes, in letters that an address can have. */
export const newKey = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
