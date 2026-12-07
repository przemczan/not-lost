const inRange = (value: number, low: number, high: number): boolean => value >= low && value <= high;

/** The length of the UTF-8 sequence starting at `index`, or 0 when it isn't a valid one (Unicode Table 3-7). */
function validSequenceLength(bytes: Uint8Array, index: number): number {
  const lead = bytes[index] ?? 0;
  const at = (offset: number): number => bytes[index + offset] ?? -1;
  const continuation = (offset: number): boolean => inRange(at(offset), 0x80, 0xbf);
  if (lead <= 0x7f) return 1;
  if (inRange(lead, 0xc2, 0xdf)) return continuation(1) ? 2 : 0;
  if (inRange(lead, 0xe0, 0xef)) {
    const low = lead === 0xe0 ? 0xa0 : 0x80;
    const high = lead === 0xed ? 0x9f : 0xbf;
    return inRange(at(1), low, high) && continuation(2) ? 3 : 0;
  }
  if (inRange(lead, 0xf0, 0xf4)) {
    const low = lead === 0xf0 ? 0x90 : 0x80;
    const high = lead === 0xf4 ? 0x8f : 0xbf;
    return inRange(at(1), low, high) && continuation(2) && continuation(3) ? 4 : 0;
  }
  return 0;
}

/** A name's bytes as text to show: valid UTF-8 sequences as they are, every other byte as `\xNN` (browse 0004). */
export function escapedName(bytes: Uint8Array): string {
  let text = "";
  let index = 0;
  while (index < bytes.length) {
    const length = validSequenceLength(bytes, index);
    if (length === 0) {
      text += `\\x${(bytes[index] ?? 0).toString(16).padStart(2, "0")}`;
      index += 1;
    } else {
      text += Buffer.from(bytes.subarray(index, index + length)).toString("utf8");
      index += length;
    }
  }
  return text;
}
