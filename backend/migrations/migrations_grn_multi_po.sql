-- A goods receipt can cover several purchase orders from the same supplier (received together).
-- purchase_order_id stays as the first/primary order; purchase_order_ids holds every linked order.
ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS purchase_order_ids INTEGER[];
