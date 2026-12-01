-- ops.audit_log: ผู้ใช้ทั่วไปที่ล็อกอินแล้วเขียน audit ปลอมไม่ได้อีก (1 ธ.ค. 2569)
-- เดิม policy insert เป็น with check (true) ผู้ใช้ทุกคนที่มี role authenticated จึงเพิ่มแถวได้ และตาราง append-only ลบออกไม่ได้
-- ยังเก็บ grant insert ให้ authenticated ไว้ เพราะ trigger school_data.log_school_change() ไม่ใช่ security definer
-- มันเขียน audit ด้วยสิทธิ์ของคนที่แก้ข้อมูล ซึ่งแก้ตาราง schools ได้เฉพาะแอดมินอยู่แล้ว (schools_admin_write)
-- backend (DATABASE_URL) ข้าม RLS จึงไม่กระทบ รันซ้ำได้

drop policy if exists audit_insert_only on ops.audit_log;
create policy audit_insert_only on ops.audit_log for insert with check (user_data.is_admin());
