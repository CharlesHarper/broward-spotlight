-- Owner-given "in business since" date. The site also adds this column on first save, so this file is for fresh databases.
ALTER TABLE businesses ADD COLUMN owner_since TEXT;
