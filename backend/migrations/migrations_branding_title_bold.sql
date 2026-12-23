-- Whether the hospital title is printed bold (the default, as before) or normal.
ALTER TABLE document_branding ADD COLUMN IF NOT EXISTS title_bold BOOLEAN NOT NULL DEFAULT TRUE;
