-- Database-level verification of migration 009 (run with tickets-db.mjs probe;
-- the whole script is rolled back, so it can be re-run at any time).
--
-- It proves the scheduling rules with plain SQL only — no application code is
-- involved — so the guarantees hold for any client.
BEGIN;

SET LOCAL search_path = public;

CREATE TEMP TABLE probe_results (name TEXT, outcome TEXT, ok BOOLEAN);

CREATE TEMP TABLE probe_ids (dept INT, staff_a INT, staff_b INT, admin_id INT);
WITH d AS (INSERT INTO departments (name) VALUES ('Probe Department') RETURNING id),
     a AS (INSERT INTO users (name, role, department_id) SELECT 'Probe Staff A', 'labor', id FROM d RETURNING id, department_id),
     b AS (INSERT INTO users (name, role, department_id) SELECT 'Probe Staff B', 'labor', id FROM d RETURNING id),
     ad AS (INSERT INTO users (name, role, email, password_hash, department_id, must_change_password)
            SELECT 'Probe Admin', 'admin', 'probe-admin@example.test', 'x', id, true FROM d RETURNING id)
INSERT INTO probe_ids SELECT (SELECT id FROM d), (SELECT id FROM a), (SELECT id FROM b), (SELECT id FROM ad);

-- A Kuwait calendar day used for every probe: tomorrow, 9:00-23:00 Kuwait time.
CREATE TEMP TABLE probe_day AS
SELECT ((now() AT TIME ZONE 'Asia/Kuwait')::date + 1) AS d;

-- Tickets are inserted with instants built from Kuwait wall-clock time.
-- First statement of each probe records whether the expected error occurred.
DO $$
DECLARE
  dept INT; a INT; b INT; admin_id INT; d DATE;
  t1 INT; t2 INT; t3 INT; cancelled_id INT; overlap_id INT; n INT;
BEGIN
  SELECT * INTO dept, a, b, admin_id FROM probe_ids;
  SELECT probe_day.d INTO STRICT d FROM probe_day;

  -- 1. First ticket of the day is #1, the second #2.
  INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                            original_scheduled_start, original_scheduled_end, request_id, created_by)
  VALUES (a, dept, 1, 'Ticket 1 09:00-11:00',
          (d + TIME '09:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '11:00') AT TIME ZONE 'Asia/Kuwait',
          (d + TIME '09:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '11:00') AT TIME ZONE 'Asia/Kuwait',
          'probe-1', admin_id)
  RETURNING id INTO t1;
  INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                            original_scheduled_start, original_scheduled_end, request_id, created_by)
  VALUES (a, dept, 2, 'Ticket 2 11:00-12:00 (back to back)',
          (d + TIME '11:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '12:00') AT TIME ZONE 'Asia/Kuwait',
          (d + TIME '11:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '12:00') AT TIME ZONE 'Asia/Kuwait',
          'probe-2', admin_id)
  RETURNING id INTO t2;
  INSERT INTO probe_results VALUES ('back-to-back tickets for one member are accepted', 'inserted #' || t2, t2 > t1);

  -- scheduled_date is the Kuwait calendar day.
  INSERT INTO probe_results
  SELECT 'scheduled_date is generated in Asia/Kuwait', 'scheduled_date = ' || scheduled_date::text, scheduled_date = d
  FROM task_tickets WHERE id = t1;

  -- 2. Same member, overlapping: rejected by the exclusion constraint.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 3, 'Overlap 10:30-12:00',
            (d + TIME '10:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '12:00') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '10:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '12:00') AT TIME ZONE 'Asia/Kuwait',
            'probe-3', admin_id);
    INSERT INTO probe_results VALUES ('overlapping ticket for the same member is rejected', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN exclusion_violation THEN
    INSERT INTO probe_results VALUES ('overlapping ticket for the same member is rejected', SQLERRM, true);
  END;

  -- 3. Different member, same slot: allowed.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (b, dept, 1, 'Other member 09:30-10:30',
            (d + TIME '09:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '10:30') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '09:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '10:30') AT TIME ZONE 'Asia/Kuwait',
            'probe-4', admin_id);
    INSERT INTO probe_results VALUES ('overlapping ticket for a different member is accepted', 'inserted', true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('overlapping ticket for a different member is accepted', SQLERRM, false);
  END;

  -- 4. Cross-midnight: rejected by the CHECK constraint.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 3, 'Cross midnight 23:00-00:30',
            (d + TIME '23:00') AT TIME ZONE 'Asia/Kuwait', (d + 1 + TIME '00:30') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '23:00') AT TIME ZONE 'Asia/Kuwait', (d + 1 + TIME '00:30') AT TIME ZONE 'Asia/Kuwait',
            'probe-5', admin_id);
    INSERT INTO probe_results VALUES ('cross-midnight ticket is rejected', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN check_violation THEN
    INSERT INTO probe_results VALUES ('cross-midnight ticket is rejected', SQLERRM, true);
  END;

  -- 5. End before start: rejected.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 3, 'Negative duration 14:00-13:00',
            (d + TIME '14:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '13:00') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '14:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '13:00') AT TIME ZONE 'Asia/Kuwait',
            'probe-6', admin_id);
    INSERT INTO probe_results VALUES ('end before start is rejected', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN check_violation THEN
    INSERT INTO probe_results VALUES ('end before start is rejected', SQLERRM, true);
  END;

  -- 6. Duplicate (member, date, seq): rejected.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 2, 'Duplicate sequence number 14:00-15:00',
            (d + TIME '14:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '15:00') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '14:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '15:00') AT TIME ZONE 'Asia/Kuwait',
            'probe-7', admin_id);
    INSERT INTO probe_results VALUES ('duplicate member/date/number is rejected', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN unique_violation THEN
    INSERT INTO probe_results VALUES ('duplicate member/date/number is rejected', SQLERRM, true);
  END;

  -- 7. C1: a cancelled ticket does not block its slot.
  INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                            original_scheduled_start, original_scheduled_end, request_id, created_by)
  VALUES (a, dept, 3, 'To be cancelled 16:00-17:00',
          (d + TIME '16:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '17:00') AT TIME ZONE 'Asia/Kuwait',
          (d + TIME '16:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '17:00') AT TIME ZONE 'Asia/Kuwait',
          'probe-8', admin_id)
  RETURNING id INTO cancelled_id;
  UPDATE task_tickets SET status = 'cancelled' WHERE id = cancelled_id;

  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 4, 'Over a cancelled ticket 16:30-17:30',
            (d + TIME '16:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '17:30') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '16:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '17:30') AT TIME ZONE 'Asia/Kuwait',
            'probe-9', admin_id)
    RETURNING id INTO overlap_id;
    INSERT INTO probe_results VALUES ('a cancelled ticket does not block its slot (C1)', 'inserted', true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('a cancelled ticket does not block its slot (C1)', SQLERRM, false);
  END;

  -- The cancelled ticket keeps its number.
  INSERT INTO probe_results
  SELECT 'a cancelled ticket keeps its sequence number', 'seq = ' || seq, seq = 3
  FROM task_tickets WHERE id = cancelled_id;

  -- 8. S1: re-activating the cancelled ticket over the new one is rejected.
  BEGIN
    UPDATE task_tickets SET status = 'scheduled' WHERE id = cancelled_id;
    UPDATE task_tickets SET status = 'cancelled' WHERE id = cancelled_id;
    INSERT INTO probe_results VALUES ('re-activating a cancelled ticket into an occupied slot is rejected (S1)', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN exclusion_violation THEN
    INSERT INTO probe_results VALUES ('re-activating a cancelled ticket into an occupied slot is rejected (S1)', SQLERRM, true);
  END;

  -- 9. Once the other ticket is cancelled, re-activation is accepted, and the
  --    slots are in use again: a new overlapping insert is rejected.
  UPDATE task_tickets SET status = 'cancelled' WHERE id = overlap_id;
  BEGIN
    UPDATE task_tickets SET status = 'scheduled' WHERE id = cancelled_id;
    INSERT INTO probe_results VALUES ('re-activation succeeds once the slot is free (S1)', 'status = scheduled', true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('re-activation succeeds once the slot is free (S1)', SQLERRM, false);
  END;
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 5, 'Overlap of re-activated 16:00-16:30',
            (d + TIME '16:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '16:30') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '16:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '16:30') AT TIME ZONE 'Asia/Kuwait',
            'probe-10', admin_id);
    UPDATE task_tickets SET status = 'cancelled' WHERE id = cancelled_id;
    INSERT INTO probe_results VALUES ('a re-activated ticket blocks its slot again', 'ACCEPTED (bug)', false);
  EXCEPTION WHEN exclusion_violation THEN
    UPDATE task_tickets SET status = 'cancelled' WHERE id = cancelled_id;
    INSERT INTO probe_results VALUES ('a re-activated ticket blocks its slot again', SQLERRM, true);
  END;

  -- 10. A completed ticket does not block either.
  BEGIN
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by,
                              status, revision)
    VALUES (a, dept, 5, 'Completed 18:00-19:00',
            (d + TIME '18:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '19:00') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '18:00') AT TIME ZONE 'Asia/Kuwait', (d + TIME '19:00') AT TIME ZONE 'Asia/Kuwait',
            'probe-11', admin_id, 'completed', 3)
    RETURNING id INTO t3;
    INSERT INTO task_tickets (staff_id, department_id, seq, description, scheduled_start, scheduled_end,
                              original_scheduled_start, original_scheduled_end, request_id, created_by)
    VALUES (a, dept, 6, 'Over a completed ticket 18:30-19:30',
            (d + TIME '18:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '19:30') AT TIME ZONE 'Asia/Kuwait',
            (d + TIME '18:30') AT TIME ZONE 'Asia/Kuwait', (d + TIME '19:30') AT TIME ZONE 'Asia/Kuwait',
            'probe-12', admin_id);
    INSERT INTO probe_results VALUES ('a completed ticket does not block its slot', 'inserted', true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('a completed ticket does not block its slot', SQLERRM, false);
  END;

  -- 11. History is append-only.
  INSERT INTO task_ticket_events (ticket_id, event_type, previous, next)
  VALUES (t1, 'created', '{}', '{"seq": 1}');
  BEGIN
    UPDATE task_ticket_events SET next = '{"seq": 99}' WHERE ticket_id = t1;
    INSERT INTO probe_results VALUES ('ticket history rows cannot be updated', 'UPDATED (bug)', false);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('ticket history rows cannot be updated', SQLERRM, true);
  END;
  BEGIN
    DELETE FROM task_ticket_events WHERE ticket_id = t1;
    INSERT INTO probe_results VALUES ('ticket history rows cannot be deleted', 'DELETED (bug)', false);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO probe_results VALUES ('ticket history rows cannot be deleted', SQLERRM, true);
  END;
  SELECT count(*) INTO n FROM task_ticket_events WHERE ticket_id = t1;
  INSERT INTO probe_results VALUES ('ticket history row survived the attempts', 'rows = ' || n, n = 1);

  -- 12. Check-in history: the sign-out is written once; everything else is fixed.
  DECLARE ci INT; cx INT;
  BEGIN
    INSERT INTO staff_checkins (user_id, location, session_expires_at)
    VALUES (a, '{"lat": 29.3, "lng": 47.9}', now() + interval '24 hours')
    RETURNING id INTO ci;
    BEGIN
      UPDATE staff_checkins SET location = '{"lat": 0, "lng": 0}' WHERE id = ci;
      INSERT INTO probe_results VALUES ('check-in location cannot be changed', 'CHANGED (bug)', false);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO probe_results VALUES ('check-in location cannot be changed', SQLERRM, true);
    END;
    BEGIN
      DELETE FROM staff_checkins WHERE id = ci;
      INSERT INTO probe_results VALUES ('check-in rows cannot be deleted', 'DELETED (bug)', false);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO probe_results VALUES ('check-in rows cannot be deleted', SQLERRM, true);
    END;
    UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout' WHERE id = ci;
    INSERT INTO probe_results VALUES ('sign-out is written once', 'signed_out_at set', true);
    BEGIN
      UPDATE staff_checkins SET signed_out_at = now() + interval '1 hour', signout_reason = 'session_expired' WHERE id = ci;
      UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'signout' WHERE id = ci;
      INSERT INTO probe_results VALUES ('sign-out cannot be rewritten', 'REWRITTEN (bug)', false);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO probe_results VALUES ('sign-out cannot be rewritten', SQLERRM, true);
    END;
    BEGIN
      INSERT INTO staff_checkins (user_id, location, session_expires_at)
      VALUES (a, '{"lat": 29.3, "lng": 47.9}', now() - interval '1 hour');
      INSERT INTO probe_results VALUES ('session expiry must be after the check-in', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN check_violation THEN
      INSERT INTO probe_results VALUES ('session expiry must be after the check-in', SQLERRM, true);
    END;
    BEGIN
      INSERT INTO staff_checkins (user_id, location, signed_out_at, session_expires_at)
      VALUES (a, '{"lat": 29.3, "lng": 47.9}', now(), now() + interval '24 hours');
      INSERT INTO probe_results VALUES ('sign-out time needs a reason', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN check_violation THEN
      INSERT INTO probe_results VALUES ('sign-out time needs a reason', SQLERRM, true);
    END;
  END;

  -- 12b. One open check-in per member.
  DECLARE o1 INT;
  BEGIN
    INSERT INTO staff_checkins (user_id, location, session_expires_at)
    VALUES (b, '{"lat": 29.3, "lng": 47.9}', now() + interval '24 hours')
    RETURNING id INTO o1;
    BEGIN
      INSERT INTO staff_checkins (user_id, location, session_expires_at)
      VALUES (b, '{"lat": 29.3, "lng": 47.9}', now() + interval '24 hours');
      INSERT INTO probe_results VALUES ('a second open check-in for one member is rejected', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO probe_results VALUES ('a second open check-in for one member is rejected', SQLERRM, true);
    END;
    UPDATE staff_checkins SET signed_out_at = now(), signout_reason = 'reauthenticated' WHERE id = o1;
    INSERT INTO staff_checkins (user_id, location, session_expires_at)
    VALUES (b, '{"lat": 29.3, "lng": 47.9}', now() + interval '24 hours');
    INSERT INTO probe_results VALUES ('after the sign-out a new check-in is accepted', 'inserted', true);
  END;

  -- 13. tasks: one active execution per member; ticket-based tasks need a number.
  DECLARE k1 INT; k2 INT; k3 INT;
  BEGIN
    INSERT INTO tasks (labor_id, status, start_location, task_number, department_id)
    VALUES (a, 'active', '{"lat": 1, "lng": 1}', '1', dept)
    RETURNING id INTO k1;
    BEGIN
      INSERT INTO tasks (labor_id, status, start_location, task_number, department_id)
      VALUES (a, 'active', '{"lat": 1, "lng": 1}', '2', dept)
      RETURNING id INTO k2;
      INSERT INTO probe_results VALUES ('a second active task for one member is rejected', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO probe_results VALUES ('a second active task for one member is rejected', SQLERRM, true);
    END;
    BEGIN
      INSERT INTO tasks (labor_id, status, start_location, department_id, ticket_id)
      VALUES (b, 'completed', '{"lat": 1, "lng": 1}', dept, t1);
      INSERT INTO probe_results VALUES ('a ticket-based task must carry a number', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN check_violation THEN
      INSERT INTO probe_results VALUES ('a ticket-based task must carry a number', SQLERRM, true);
    END;
    UPDATE tasks SET status = 'completed', end_time = now() WHERE id = k1;
    INSERT INTO probe_results VALUES ('legacy tasks keep working with ticket_id NULL',
                                      'task ' || k1 || ' completed without a ticket', true);

    -- One execution per ticket, even after it has ended.
    INSERT INTO tasks (labor_id, status, start_location, end_time, task_number, department_id, ticket_id)
    VALUES (b, 'completed', '{"lat": 1, "lng": 1}', now(), '2', dept, t2)
    RETURNING id INTO k3;
    BEGIN
      INSERT INTO tasks (labor_id, status, start_location, end_time, task_number, department_id, ticket_id)
      VALUES (b, 'completed', '{"lat": 1, "lng": 1}', now(), '2', dept, t2)
      RETURNING id INTO k2;
      INSERT INTO probe_results VALUES ('a ticket cannot be executed twice', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO probe_results VALUES ('a ticket cannot be executed twice', SQLERRM, true);
    END;
  END;

  -- 14. Duplicate client upload ids are rejected on one task and are not
  -- compared across tasks or when NULL. The first insert of each pair is
  -- outside the guarded block, so a rejection can only come from the repeat.
  DECLARE probe_task INT; other_task INT; n INT;
  BEGIN
    SELECT id INTO STRICT probe_task FROM tasks WHERE ticket_id = t2;
    SELECT id INTO STRICT other_task FROM tasks WHERE labor_id = a AND ticket_id IS NULL ORDER BY id DESC LIMIT 1;
    INSERT INTO attachments (task_id, file_path, file_type, client_upload_id) VALUES (probe_task, '/uploads/p1.jpg', 'photo', 'up-1');
    BEGIN
      INSERT INTO attachments (task_id, file_path, file_type, client_upload_id) VALUES (probe_task, '/uploads/p2.jpg', 'photo', 'up-1');
      INSERT INTO probe_results VALUES ('a repeated client upload id is rejected', 'ACCEPTED (bug)', false);
    EXCEPTION WHEN unique_violation THEN
      INSERT INTO probe_results VALUES ('a repeated client upload id is rejected', SQLERRM, true);
    END;
    INSERT INTO attachments (task_id, file_path, file_type, client_upload_id) VALUES (other_task, '/uploads/p3.jpg', 'photo', 'up-1');
    INSERT INTO probe_results VALUES ('the same upload id on another task is accepted', 'inserted on task ' || other_task, true);
    INSERT INTO attachments (task_id, file_path, file_type, client_upload_id) VALUES (probe_task, '/uploads/p4.jpg', 'photo', NULL);
    INSERT INTO attachments (task_id, file_path, file_type, client_upload_id) VALUES (probe_task, '/uploads/p5.jpg', 'photo', NULL);
    SELECT count(*) INTO n FROM attachments WHERE task_id = probe_task AND client_upload_id IS NULL;
    INSERT INTO probe_results VALUES ('uploads without an id are never compared', 'rows = ' || n, n = 2);
  END;

  INSERT INTO probe_results
  SELECT 'summary', format('%s of %s checks passed', count(*) FILTER (WHERE ok), count(*)), bool_and(ok)
  FROM probe_results;
END $$;

SELECT name, ok, left(outcome, 110) AS outcome FROM probe_results ORDER BY ok, name;

ROLLBACK;
