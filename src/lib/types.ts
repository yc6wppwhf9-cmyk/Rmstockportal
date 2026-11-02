export type RmItem = {
  id: number;
  department: string;
  thaily: string;
  sr: number;
  size: string | null;
  colour: string | null;
  character: string | null;
  name: string | null;
  inventory: number | null;
  uom: string | null;
  qty_pcs: number | null;
  photo_path: string | null;
  photo_updated_at: string | null;
  extra: Record<string, string> | null;
  /** Stock per godown when the item is held in more than one; inventory is the total. */
  godown_stock: Record<string, number> | null;
};

/** Item plus its resolved public photo URL, ready for the client. */
export type RmItemView = RmItem & { photoUrl: string | null };
