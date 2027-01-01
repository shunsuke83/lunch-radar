-- Apply once to the separate catalog DB before any future promotion.
ALTER TABLE places ADD COLUMN availability TEXT;
ALTER TABLE places ADD COLUMN permit_id TEXT;
ALTER TABLE places ADD COLUMN naver_verified_name TEXT;
ALTER TABLE places ADD COLUMN curated_geo_fixed_from TEXT;
ALTER TABLE places ADD COLUMN curated_restored_from TEXT;
ALTER TABLE places ADD COLUMN walk_validation TEXT;
