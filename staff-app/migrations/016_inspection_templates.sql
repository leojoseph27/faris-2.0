-- Migration 016: department-specific, versioned inspection report templates.
--
-- Until now every staff member filled in the same Aluminum & Glass Maintenance
-- Inspection Form. From here on each DEPARTMENT owns a template that its
-- Department Admin edits; staff receive the template of their own department.
--
--   inspection_template_default   one row: the original ALU-F-11 form as a
--                                 template (what every department starts with
--                                 and what a new department is given).
--   inspection_templates          one per department: the working DRAFT the
--                                 Admin edits and a pointer to the ACTIVE version.
--   inspection_template_versions  every published version (v1, v2, ...). A
--                                 published version is immutable: a trigger
--                                 refuses every UPDATE and DELETE, so what staff
--                                 answered can always be shown exactly as it was.
--   maintenance_inspections       gains template_version_id + template_snapshot:
--                                 the exact version (and a copy of its definition)
--                                 a report was started with (the snapshot is
--                                 always present once a version is). Reports made before
--                                 this migration keep both NULL and are shown
--                                 exactly as before (the original layout).
--
-- ensure_inspection_template(department_id) creates a department's template
-- and its version 1 from the default. It is run for every existing department
-- below, by a trigger for every NEW department, and by the application as a
-- safety net - so no department is ever without one.
--
-- Additive and idempotent: no existing row of any table is changed, no
-- existing trigger is touched. Requires migration 015.
-- Rollback: 016_inspection_templates_down.sql (drops the template tables and the
-- two new columns - reports answered with a template lose their snapshot).

BEGIN;
SET LOCAL search_path = public;

CREATE TABLE IF NOT EXISTS inspection_template_default (
  id         SMALLINT PRIMARY KEY CHECK (id = 1),
  definition JSONB NOT NULL
);

INSERT INTO inspection_template_default (id, definition)
VALUES (1, $json${"schema":1,"doc":{"title":{"en":"ALUMINUM & GLASS MAINTENANCE INSPECTION FORM","ar":"نموذج فحص وصيانة الألمنيوم والزجاج"},"subtitle":{"en":"","ar":""},"instructions":{"en":"","ar":""},"intro":{"en":"","ar":""},"departmentName":{"en":"","ar":""},"number":"ALU-F-11","revision":"00","date":"Oct/2026","brand":{"en":"Banat Lok for Aluminum & Glass","ar":"بنت لوك للزجاج والألمنيوم"}},"sections":[{"id":"job","title":{"en":"Job Information","ar":"معلومات العمل"},"blocks":[{"type":"question","id":"contractNo","label":{"en":"Contract No.","ar":"رقم العقد"},"help":{"en":"","ar":""},"required":true,"response":"text","options":[],"wide":false,"role":"contractNo","prefill":null},{"type":"question","id":"client","label":{"en":"Client","ar":"العميل"},"help":{"en":"","ar":""},"required":true,"response":"text","options":[],"wide":false,"role":"client","prefill":"client"},{"type":"question","id":"location","label":{"en":"Location","ar":"الموقع"},"help":{"en":"","ar":""},"required":true,"response":"text","options":[],"wide":true,"role":"location","prefill":"location"}]},{"id":"request","title":{"en":"Request & Service Details","ar":"تفاصيل الطلب والخدمة"},"blocks":[{"type":"question","id":"requestReceivedAt","label":{"en":"Request Received Date","ar":"تاريخ ووقت استلام الطلب"},"help":{"en":"","ar":""},"required":true,"response":"datetime","options":[],"wide":false,"role":"requestReceivedAt","prefill":"requestReceivedAt"},{"type":"question","id":"warranty","label":{"en":"Warranty Coverage","ar":"شمول الضمان"},"help":{"en":"","ar":""},"required":true,"response":"yes_no","options":[],"wide":false,"role":null,"prefill":null},{"type":"question","id":"via","label":{"en":"Request Received Via","ar":"طريقة استلام طلب الصيانة"},"help":{"en":"","ar":""},"required":true,"response":"select","options":[{"id":"phone","label":{"en":"Phone Call","ar":"اتصال هاتفي"},"tone":"neutral"},{"id":"email","label":{"en":"Email","ar":"البريد الإلكتروني"},"tone":"neutral"},{"id":"other","label":{"en":"Other","ar":"أخرى"},"tone":"neutral","withText":true}],"wide":false,"role":null,"prefill":null},{"type":"question","id":"technician","label":{"en":"Technician","ar":"الفني"},"help":{"en":"","ar":""},"required":true,"response":"text","options":[],"wide":false,"role":"technician","prefill":"staffName"}]},{"id":"checklist-section","title":{"en":"","ar":""},"blocks":[{"type":"table","id":"checklist","title":{"en":"INSPECTION CHECKLIST","ar":"قائمة الفحص"},"rowHeader":{"en":"DESCRIPTION","ar":"البيان"},"numbered":true,"columns":[{"id":"status","label":{"en":"Result","ar":"النتيجة"},"response":"ok_notok_na","options":[],"required":true,"requiredWhen":null},{"id":"findings","label":{"en":"Condition / Findings","ar":"الحالة / الملاحظات"},"response":"text","options":[],"required":false,"requiredWhen":{"column":"status","option":"not_ok"}}],"rows":[{"id":"1","label":{"en":"General cleaning of aluminum profiles & frames","ar":"التنظيف العام لمقاطع وإطارات الألمنيوم"}},{"id":"2","label":{"en":"Glass cleaning; no residue or staining","ar":"تنظيف الزجاج والتأكد من خلوه من البقع والرواسب"}},{"id":"3","label":{"en":"Aluminum surface: scratches, dents, corrosion or coating damage","ar":"سطح الألمنيوم: خدوش أو انبعاجات أو تآكل أو تلف الطلاء"}},{"id":"4","label":{"en":"Glass: cracks, chips, scratches or breakage","ar":"الزجاج: شروخ أو كسور أو خدوش أو تفتت"}},{"id":"5","label":{"en":"Frame, sash and panel alignment","ar":"محاذاة الإطار والضلفة واللوح"}},{"id":"6","label":{"en":"Hinges: fixing, wear, noise & smooth movement","ar":"المفصلات: التثبيت والتآكل والضوضاء وسلاسة الحركة"}},{"id":"7","label":{"en":"Handles, locks, cylinders and key operation","ar":"المقابض والأقفال والأسطوانات وعمل المفاتيح"}},{"id":"8","label":{"en":"Rollers, wheels, tracks & sliding movement","ar":"البكرات والعجلات والمسارات وسلاسة الانزلاق"}},{"id":"9","label":{"en":"Friction stays, restrictors, pivots & support arms","ar":"أذرع الاحتكاك ومحددات الفتح والمحاور وأذرع الدعم"}},{"id":"10","label":{"en":"Fasteners, screws, brackets & fixing points","ar":"المثبتات والبراغي والزوايا ونقاط التثبيت"}},{"id":"11","label":{"en":"Gaskets, weather-stripping & glazing beads","ar":"الجوانات وشرائط العزل وحليات تثبيت الزجاج"}},{"id":"12","label":{"en":"Silicone, sealant & perimeter weather seals","ar":"السيليكون ومواد السد وعوازل المحيط"}},{"id":"13","label":{"en":"Drainage holes, channels & slots clear","ar":"فتحات وقنوات تصريف المياه خالية من الانسداد"}},{"id":"14","label":{"en":"Water ingress, air leakage or condensation signs","ar":"علامات تسرب المياه أو الهواء أو التكاثف"}},{"id":"15","label":{"en":"Opening, closing, locking & latching function","ar":"كفاءة الفتح والإغلاق والقفل والتعشيق"}},{"id":"16","label":{"en":"Curtain wall: pressure plates, caps & cover trims","ar":"الحائط الساتر: ألواح الضغط والأغطية وشرائح التغطية"}},{"id":"17","label":{"en":"Curtain wall: visible brackets, joints & sealant condition","ar":"الحائط الساتر: حالة الزوايا والوصلات ومواد السد الظاهرة"}},{"id":"18","label":{"en":"Louvers: blades, fixings, alignment & cleanliness","ar":"الشفرات: التثبيت والمحاذاة والنظافة"}},{"id":"19","label":{"en":"Sliding doors/windows: anti-lift blocks, stoppers and guides","ar":"الأبواب والنوافذ المنزلقة: مانعات الرفع والمصدات والموجهات"}},{"id":"20","label":{"en":"Final operational test and area left clean","ar":"الاختبار التشغيلي النهائي وترك المنطقة نظيفة"}}]}]},{"id":"action","title":{"en":"Action Required","ar":"الإجراء المطلوب"},"blocks":[{"type":"question","id":"actionRequired","label":{"en":"Action Required","ar":"الإجراء المطلوب"},"help":{"en":"","ar":""},"required":false,"response":"longtext","options":[],"wide":true,"role":null,"prefill":null},{"type":"question","id":"actionStatus","label":{"en":"Status","ar":"الحالة"},"help":{"en":"","ar":""},"required":false,"response":"select","options":[{"id":"open","label":{"en":"Open","ar":"مفتوح"},"tone":"neutral"},{"id":"in_progress","label":{"en":"In Progress","ar":"قيد التنفيذ"},"tone":"neutral"},{"id":"completed","label":{"en":"Completed / Closed","ar":"مكتمل أو مغلق"},"tone":"neutral"}],"wide":false,"role":null,"prefill":null},{"type":"question","id":"closedDate","label":{"en":"Closed Date","ar":"الإغلاق"},"help":{"en":"","ar":""},"required":false,"response":"date","options":[],"wide":false,"role":null,"prefill":null}]},{"id":"notes-section","title":{"en":"Additional Notes","ar":"ملاحظات إضافية"},"blocks":[{"type":"question","id":"notes","label":{"en":"Additional Notes","ar":"ملاحظات إضافية"},"help":{"en":"","ar":""},"required":false,"response":"longtext","options":[],"wide":true,"role":null,"prefill":null}]}]}$json$::jsonb)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS inspection_templates (
  id                SERIAL PRIMARY KEY,
  department_id     INTEGER NOT NULL UNIQUE REFERENCES departments(id) ON DELETE RESTRICT,
  active_version_id INTEGER,
  draft             JSONB,
  draft_updated_at  TIMESTAMPTZ,
  draft_updated_by  INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inspection_template_versions (
  id           SERIAL PRIMARY KEY,
  template_id  INTEGER NOT NULL REFERENCES inspection_templates(id) ON DELETE RESTRICT,
  version      INTEGER NOT NULL CHECK (version >= 1),
  definition   JSONB NOT NULL,
  note         TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_by INTEGER,
  UNIQUE (template_id, version)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inspection_templates_active_version_fk') THEN
    ALTER TABLE inspection_templates
      ADD CONSTRAINT inspection_templates_active_version_fk
      FOREIGN KEY (active_version_id) REFERENCES inspection_template_versions(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- A published version is final.
CREATE OR REPLACE FUNCTION inspection_template_versions_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A published inspection template version cannot be changed or deleted.'
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;

DROP TRIGGER IF EXISTS inspection_template_versions_immutable ON inspection_template_versions;
CREATE TRIGGER inspection_template_versions_immutable
  BEFORE UPDATE OR DELETE ON inspection_template_versions
  FOR EACH ROW EXECUTE FUNCTION inspection_template_versions_immutable();

-- A department's template (with version 1 = the default), created once.
CREATE OR REPLACE FUNCTION ensure_inspection_template(p_department_id INTEGER)
RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  tid INTEGER;
  vid INTEGER;
BEGIN
  SELECT id INTO tid FROM inspection_templates WHERE department_id = p_department_id;
  IF tid IS NULL THEN
    INSERT INTO inspection_templates (department_id) VALUES (p_department_id)
    ON CONFLICT (department_id) DO NOTHING
    RETURNING id INTO tid;
    IF tid IS NULL THEN
      SELECT id INTO tid FROM inspection_templates WHERE department_id = p_department_id;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM inspection_template_versions WHERE template_id = tid) THEN
    INSERT INTO inspection_template_versions (template_id, version, definition, note)
    SELECT tid, 1, definition, 'default' FROM inspection_template_default WHERE id = 1
    ON CONFLICT (template_id, version) DO NOTHING;
  END IF;
  SELECT id INTO vid FROM inspection_template_versions WHERE template_id = tid ORDER BY version DESC LIMIT 1;
  UPDATE inspection_templates SET active_version_id = vid WHERE id = tid AND active_version_id IS NULL;
  RETURN tid;
END;
$$;

-- Every NEW department receives the default template at once.
CREATE OR REPLACE FUNCTION departments_init_inspection_template()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_inspection_template(NEW.id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS departments_init_inspection_template ON departments;
CREATE TRIGGER departments_init_inspection_template
  AFTER INSERT ON departments
  FOR EACH ROW EXECUTE FUNCTION departments_init_inspection_template();

-- Every EXISTING department gets its own independent copy now.
SELECT ensure_inspection_template(id) FROM departments;

-- The version a report was started with (NULL = a report from before templates).
ALTER TABLE maintenance_inspections
  ADD COLUMN IF NOT EXISTS template_version_id INTEGER REFERENCES inspection_template_versions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS template_snapshot   JSONB;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_inspections_template_pair') THEN
    ALTER TABLE maintenance_inspections
      ADD CONSTRAINT maintenance_inspections_template_pair
      CHECK (template_version_id IS NULL OR template_snapshot IS NOT NULL);
  END IF;
END $$;

COMMIT;
