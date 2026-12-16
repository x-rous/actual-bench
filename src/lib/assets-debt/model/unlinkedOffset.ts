/**
 * A draft loan can hold offset accounts that are not linked to an Actual account yet (scenario testing before any
 * account exists). Such an offset is stored with a placeholder in place of the Actual account id, which also keys its
 * balance assumptions. The placeholder never reaches Actual: the validator accepts it for a draft only, and activating
 * the loan replaces it with a real account.
 */
const PREFIX = "unlinked:";

export const unlinkedOffsetAccount = (key: string): string => `${PREFIX}${key}`;
export const isUnlinkedOffsetAccount = (accountId: string | null | undefined): boolean => !!accountId && accountId.startsWith(PREFIX);
