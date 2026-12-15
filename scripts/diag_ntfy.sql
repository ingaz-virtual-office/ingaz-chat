select net.http_post(
  url := 'https://ntfy.sh/',
  headers := jsonb_build_object('Content-Type', 'application/json'),
  body := jsonb_build_object('topic', 'ingaz-e2e-owner-9f3c1d2b4a5e6f70', 'title', 'اختبار من الداتابيز', 'message', '', 'cache', 'no', 'priority', 4)
) as request_id
