-- The unit / form of a medicine (Tablet, Syrup / Bottle, ...) chosen on the purchase request, carried to the purchase
-- order and pre-filled on the goods receipt line when that order is received.
ALTER TABLE purchase_request_items ADD COLUMN IF NOT EXISTS unit_type TEXT;
ALTER TABLE pharmacy_purchases ADD COLUMN IF NOT EXISTS unit_type TEXT;
