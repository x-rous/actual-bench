import { z } from "zod";

/** A text that may only be so long. Checked, but not part of the form a model reads: the length tells it nothing, and would be repeated for every field. */
export const upTo = (most: number, least = 0) => z.string().trim().refine((v) => v.length >= least && v.length <= most, `Use ${least ? "between 1 and" : "up to"} ${most} characters`);
