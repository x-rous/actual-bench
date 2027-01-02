/** Text for Actual's `$like` and `$notlike` as it is written: % and ? stand for any text there, and \\ takes that away. */
export const escapeLike = (text: string): string => text.replace(/[\\%?]/g, "\\$&");
