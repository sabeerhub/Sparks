-- 0051: Drop two orphan triggers from the unrecorded pre-0050 points attempt.
-- They call the OLD award_sparks(uuid, text, integer, jsonb), dropped before 0050.
-- trg_award_first_conversation_sparks broke EVERY first message in an empty chat
-- (Postgres 42883 undefined_function -> send_message fails -> "Failed to send").
-- trg_award_spark_accepted_sparks would break every NEW Spark Request acceptance.
-- The new 0050 scheme already covers accepts (+25) and has no first-conversation award,
-- so dropping these removes no approved award.
drop trigger if exists trg_award_first_conversation_sparks on public.messages;
drop function if exists public.award_first_conversation_sparks();
drop trigger if exists trg_award_spark_accepted_sparks on public.spark_requests;
drop function if exists public.award_spark_accepted_sparks();
