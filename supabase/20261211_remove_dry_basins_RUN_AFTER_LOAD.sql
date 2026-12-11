-- 2026-12-11: remove DNR basins with no open water on current imagery (see pipeline/regions/mn_not_water.json).
-- Run AFTER the Load lakes workflow has loaded the new outlines. A row still referenced by a report or markup is kept.
do $$
declare r record;
begin
  for r in select * from (values
  ('mn:01033200'),
  ('mn:03100200'),
  ('mn:04026400'),
  ('mn:04039700'),
  ('mn:04040100'),
  ('mn:04047700'),
  ('mn:11010800'),
  ('mn:11054600'),
  ('mn:11063900'),
  ('mn:11073900'),
  ('mn:11075200'),
  ('mn:11079700'),
  ('mn:15018000'),
  ('mn:18020100'),
  ('mn:18048600'),
  ('mn:18050600'),
  ('mn:18051500'),
  ('mn:18057400'),
  ('mn:18058600'),
  ('mn:18065300'),
  ('mn:18066500'),
  ('mn:18067200'),
  ('mn:18068200'),
  ('mn:18071100'),
  ('mn:18071200'),
  ('mn:18071900'),
  ('mn:21048300'),
  ('mn:25002700'),
  ('mn:26021200'),
  ('mn:29032600'),
  ('mn:29045700'),
  ('mn:30003100'),
  ('mn:33007600'),
  ('mn:38030600'),
  ('mn:38041600'),
  ('mn:39002100'),
  ('mn:40015300'),
  ('mn:44027000'),
  ('mn:44047300'),
  ('mn:44053500'),
  ('mn:45002600'),
  ('mn:47011500'),
  ('mn:49020200'),
  ('mn:49020400'),
  ('mn:53002300'),
  ('mn:56116700'),
  ('mn:56132400'),
  ('mn:60000200'),
  ('mn:60014800'),
  ('mn:68002600'),
  ('mn:68006000'),
  ('mn:68009500'),
  ('mn:69048200'),
  ('mn:69107000'),
  ('mn:69111100'),
  ('mn:69117400'),
  ('mn:71003800'),
  ('mn:86025800'),
  ('mn:86031300')
  ) v(id) loop
    begin
      delete from public.lakes where id = r.id;
    exception when foreign_key_violation then
      raise notice 'kept % (still referenced)', r.id;
    end;
  end loop;
end $$;
select count(*) as lakes_now from public.lakes;
