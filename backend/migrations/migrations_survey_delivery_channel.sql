-- How a survey request is delivered to the patient: a WhatsApp message sent by staff, or the patient portal.
ALTER TABLE reach_survey_requests ADD COLUMN IF NOT EXISTS delivery_channel TEXT NOT NULL DEFAULT 'WHATSAPP';
