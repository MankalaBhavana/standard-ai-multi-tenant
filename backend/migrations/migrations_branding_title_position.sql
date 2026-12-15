-- Position of the hospital title on documents: alignment inside its slot plus a fine X/Y offset (mm).
ALTER TABLE document_branding ADD COLUMN IF NOT EXISTS title_alignment VARCHAR(10) NOT NULL DEFAULT 'center';
ALTER TABLE document_branding ADD COLUMN IF NOT EXISTS title_offset_x_mm NUMERIC(6,2) NOT NULL DEFAULT 0;
ALTER TABLE document_branding ADD COLUMN IF NOT EXISTS title_offset_y_mm NUMERIC(6,2) NOT NULL DEFAULT 0;
