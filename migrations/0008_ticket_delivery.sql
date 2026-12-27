-- phase: expand
ALTER TABLE help_tickets ADD COLUMN probably_spam_at text COLLATE "C";
ALTER TABLE help_tickets ADD COLUMN guest_contact_hash text COLLATE "C";
ALTER TABLE help_tickets ADD COLUMN guest_answer_notified_at text COLLATE "C";
CREATE INDEX help_tickets_spam_expiry ON help_tickets (probably_spam_at) WHERE probably_spam_at IS NOT NULL;
CREATE INDEX help_tickets_contact_recent ON help_tickets (guest_contact_hash, created_at) WHERE guest_contact_hash IS NOT NULL;

CREATE TABLE help_ticket_alerts (
    ticket_id text COLLATE "C" NOT NULL REFERENCES help_tickets(id) ON DELETE CASCADE,
    event_key text COLLATE "C" NOT NULL,
    recipient text COLLATE "C" NOT NULL,
    delivered_at text COLLATE "C" NOT NULL,
    PRIMARY KEY (ticket_id, event_key, recipient)
);
