import { formatTypedDate } from "@/lib/dates/typedDate";

/** A sentence with its dates written as the budget writes them. */
export const withDates = (text: string, format: string) => text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) => formatTypedDate(day, format));
