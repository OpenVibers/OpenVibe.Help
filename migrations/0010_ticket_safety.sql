-- phase: expand
-- Plan 110: a ticket about safety (server/tickets/safety.js). safety_reason is the reason the person picked (one of
-- Network's report reasons), NULL for every other ticket and for every ticket opened before this; safety_report is
-- what happened to the report sent on to OpenVibe.Network: pending | sent | not_sent | unconfirmed. Additive: an
-- older release reads help_tickets by an explicit column list and never sees these.
ALTER TABLE help_tickets ADD COLUMN IF NOT EXISTS safety_reason text COLLATE "C";
ALTER TABLE help_tickets ADD COLUMN IF NOT EXISTS safety_report text COLLATE "C"
    CHECK (safety_report IN ('pending', 'sent', 'not_sent', 'unconfirmed'));
