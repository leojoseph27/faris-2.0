DELETE FROM audio_logs WHERE task_id = 1;
INSERT INTO audio_logs (task_id, audio_file_path, raw_transcript, english_translation, arabic_translation) VALUES
(1, '/uploads/mock-a1.webm',
 'ഇവിടെ റോഡ് ഉഴുമുന്നു. സേഫ്റ്റി ബാരിക്കേഡ് വെച്ചിട്ടുണ്ട്.',
 'Road excavation is going on here. Safety barricades are placed.',
 'حفر الطرق جارٍ هنا. تم وضع حواجز السلامة.'),
(1, '/uploads/mock-a2.webm',
 'ജെസിബി ജോലി ചെയ്യുന്നുണ്ട്. ചില ഭാഗം കവർ ചെയ്തിട്ടില്ല.',
 'The excavator is working. Some sections are still uncovered.',
 'الحفارة تعمل. بعض الأقسام لا تزال غير مغطاة.');
