/**
 * Table names. A deployment can set NEXT_PUBLIC_TABLE_PREFIX (e.g. "dummy_")
 * to run on its own copy of the tables: the rough-work "dummy portal" uses
 * dummy_rm_item / dummy_rm_stock_history and never touches the real ones.
 * Unset on the real portal.
 */
export const TABLE_PREFIX = process.env.NEXT_PUBLIC_TABLE_PREFIX ?? "";
export const ITEM_TABLE = `${TABLE_PREFIX}rm_item`;
export const HISTORY_TABLE = `${TABLE_PREFIX}rm_stock_history`;
export const IS_DUMMY = TABLE_PREFIX !== "";
