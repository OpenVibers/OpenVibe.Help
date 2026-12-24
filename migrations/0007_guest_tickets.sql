-- phase: expand
-- A ticket without an account. Its requester is guest:gst_<ULID>, and the person reads it through a private link
-- whose key is shown once and never stored: only its SHA-256 is. Every column is NULL on a signed-in person's ticket,
-- so the rows written before this migration are unchanged.

ALTER TABLE help_tickets ADD COLUMN guest_key text COLLATE "C";         -- sha256 hex of the link's key
ALTER TABLE help_tickets ADD COLUMN guest_form text COLLATE "C";        -- sha256 hex of the form's one-time id: a resent form finds its ticket
ALTER TABLE help_tickets ADD COLUMN guest_contact text;                 -- an email the person chose to give, else NULL; erased when the link is stopped
ALTER TABLE help_tickets ADD COLUMN guest_stopped_at text COLLATE "C";  -- when the person turned the link off; the link then opens nothing
CREATE UNIQUE INDEX help_tickets_guest_key ON help_tickets (guest_key) WHERE guest_key IS NOT NULL;
CREATE UNIQUE INDEX help_tickets_guest_form ON help_tickets (guest_form) WHERE guest_form IS NOT NULL;
CREATE INDEX help_tickets_guest_recent ON help_tickets (created_at) WHERE guest_form IS NOT NULL;  -- the hour's guest count
