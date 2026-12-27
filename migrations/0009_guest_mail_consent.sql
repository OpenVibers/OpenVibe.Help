-- phase: expand
-- When an anon gave their email under the form that says staff's answer is mailed to it once. An address given
-- before (migrations/0007_guest_tickets.sql, under "Nothing is sent to it by itself") keeps NULL here, and Help never
-- mails it (server/tickets/alerts.js).
ALTER TABLE help_tickets ADD COLUMN guest_mail_consent_at text COLLATE "C";
